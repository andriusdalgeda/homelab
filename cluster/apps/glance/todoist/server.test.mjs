import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createPanelHandler } from './server.mjs';

const TOKEN = 'test-secret-never-send-to-browser';
const task = (id = '6XGgmFVcrG5RRjVr', fields = {}) => ({
  id, content: 'Check backups', description: 'Offsite\nRestore one file',
  project_id: '6XGgm6PHrGgMpCFX', priority: 2, due: null, ...fields,
});
const headers = { 'Content-Type': 'application/json', 'X-Glance-Request': '1' };
const upstreamJson = (value, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'Content-Type': 'application/json' },
});

async function serve(t, options = {}) {
  const calls = [];
  const fetchImpl = options.fetchImpl || (async (url, init) => {
    calls.push({ url: new URL(url), ...init });
    return upstreamJson({ results: [task()], next_cursor: null });
  });
  const server = createServer(createPanelHandler({ apiKey: TOKEN, ...options, fetchImpl }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  return { base: `http://127.0.0.1:${server.address().port}`, calls };
}

async function mutation(base, path, method, body = {}, extraHeaders = {}) {
  return fetch(`${base}/todoist/api/${path}`, {
    method, headers: { ...headers, ...extraHeaders }, body: JSON.stringify(body),
  });
}

test('lists every API v1 page, deduplicates tasks, forwards authorization only upstream', async (t) => {
  const requests = [];
  const { base } = await serve(t, {
    fetchImpl: async (url, init) => {
      requests.push({ url: new URL(url), ...init });
      return upstreamJson(requests.length === 1
        ? { results: [task('a1')], next_cursor: 'page.2' }
        : { results: [task('a1'), task('b2', { api_key: TOKEN })], next_cursor: null });
    },
  });
  const response = await fetch(`${base}/todoist/api/tasks`);
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.equal(text.includes(TOKEN), false);
  assert.deepEqual(JSON.parse(text).tasks.map((item) => item.id), ['a1', 'b2']);
  assert.equal(requests[0].url.origin, 'https://api.todoist.com');
  assert.equal(requests[0].url.pathname, '/api/v1/tasks');
  assert.equal(requests[0].url.searchParams.get('limit'), '200');
  assert.equal(requests[1].url.searchParams.get('cursor'), 'page.2');
  assert.equal(requests[0].headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(requests[0].redirect, 'error');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('access-control-allow-origin'), null);
});

test('creates title and multiline notes in Inbox by default', async (t) => {
  let received;
  const { base } = await serve(t, { fetchImpl: async (url, init) => {
    received = { url: new URL(url), ...init };
    return upstreamJson(task('new1', JSON.parse(init.body)));
  } });
  const response = await mutation(base, 'tasks', 'POST', { content: '  New note  ', description: 'Line one\nLine two' });
  assert.equal(response.status, 201);
  assert.equal(received.url.pathname, '/api/v1/tasks');
  assert.equal(received.method, 'POST');
  assert.deepEqual(JSON.parse(received.body), { content: 'New note', description: 'Line one\nLine two' });
  assert.equal((await response.json()).task.description, 'Line one\nLine two');
});

test('updates notes, completes using /close, and deletes without retries', async (t) => {
  const calls = [];
  const { base } = await serve(t, { fetchImpl: async (url, init) => {
    calls.push({ url: new URL(url), ...init });
    if (calls.length === 1) return upstreamJson(task('a1', JSON.parse(init.body)));
    return new Response(null, { status: 204 });
  } });
  const updated = await mutation(base, 'tasks/a1', 'POST', { content: 'Edited', description: '' });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).task.description, '');
  assert.equal((await mutation(base, 'tasks/a1/complete', 'POST')).status, 204);
  assert.equal((await mutation(base, 'tasks/a1', 'DELETE')).status, 204);
  assert.deepEqual(calls.map((call) => [call.method, call.url.pathname]), [
    ['POST', '/api/v1/tasks/a1'], ['POST', '/api/v1/tasks/a1/close'], ['DELETE', '/api/v1/tasks/a1'],
  ]);
});

test('project scope applies to listing, creation, and mutation authorization', async (t) => {
  const calls = [];
  const { base } = await serve(t, { projectId: 'project1', fetchImpl: async (url, init) => {
    const parsed = new URL(url);
    calls.push({ url: parsed, ...init });
    if (init.method === 'GET' && parsed.pathname.endsWith('/tasks')) {
      return upstreamJson({ results: [task('a1', { project_id: 'project1' }), task('b2')], next_cursor: null });
    }
    if (init.method === 'POST') return upstreamJson(task('new1', JSON.parse(init.body)));
    return upstreamJson(task('a1', { project_id: 'anotherProject' }));
  } });
  const listed = await (await fetch(`${base}/todoist/api/tasks`)).json();
  assert.deepEqual(listed.tasks.map((item) => item.id), ['a1']);
  assert.equal(calls[0].url.searchParams.get('project_id'), 'project1');
  assert.equal((await mutation(base, 'tasks', 'POST', { content: 'New' })).status, 201);
  assert.equal(JSON.parse(calls[1].body).project_id, 'project1');
  for (const [path, method, body] of [
    ['tasks/a1', 'POST', { content: 'Edit' }],
    ['tasks/a1/complete', 'POST', {}], ['tasks/a1', 'DELETE', {}],
  ]) {
    assert.equal((await mutation(base, path, method, body)).status, 404);
  }
  assert.deepEqual(calls.slice(2).map((call) => call.method), ['GET', 'GET', 'GET']);
});

test('validates input, IDs, method, and unknown fields before any Todoist write', async (t) => {
  const { base, calls } = await serve(t);
  for (const body of [
    null, [], { content: '' }, { content: '   ' }, { content: 1 },
    { content: 'x'.repeat(501) }, { content: 'Valid', description: 1 },
    { content: 'Valid', description: 'x'.repeat(16384) },
    { content: 'Valid', project_id: 'injected' },
  ]) {
    const response = await mutation(base, 'tasks', 'POST', body);
    assert.equal(response.status, 400, JSON.stringify(body)?.slice(0, 100));
  }
  assert.equal((await mutation(base, 'tasks/tmp-bad', 'POST', { content: 'Bad ID' })).status, 404);
  assert.equal((await mutation(base, 'tasks/a1/complete', 'DELETE')).status, 405);
  assert.equal((await mutation(base, 'tasks/a1/complete', 'POST', { content: 'Ignored?' })).status, 400);
  assert.equal((await mutation(base, 'tasks/a1', 'DELETE', { content: 'Ignored?' })).status, 400);
  assert.equal(calls.length, 0);
});

test('rejects unsafe browser requests and malformed payloads', async (t) => {
  const { base, calls } = await serve(t);
  const noHeader = await fetch(`${base}/todoist/api/tasks`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"content":"test"}',
  });
  assert.equal(noHeader.status, 403);
  for (const site of ['cross-site', 'same-site']) {
    assert.equal((await fetch(`${base}/todoist/api/tasks`, { headers: { 'Sec-Fetch-Site': site } })).status, 403);
    assert.equal((await mutation(base, 'tasks', 'POST', { content: 'Blocked' }, { 'Sec-Fetch-Site': site })).status, 403);
  }
  assert.equal((await mutation(base, 'tasks', 'POST', { content: 'Blocked' }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await fetch(`${base}/todoist/api/tasks`, { method: 'POST', headers, body: '{' })).status, 400);
  const large = await fetch(`${base}/todoist/api/tasks`, {
    method: 'POST', headers, body: JSON.stringify({ content: 'x', description: 'x'.repeat(150000) }),
  });
  assert.equal(large.status, 413);
  assert.equal(calls.length, 0);
});

test('sanitizes upstream failures and does not retry uncertain writes', async (t) => {
  for (const [status, expected] of [[401, 502], [403, 502], [404, 404], [429, 429], [500, 502]]) {
    await t.test(`upstream ${status}`, async (t) => {
      let count = 0;
      const { base } = await serve(t, { fetchImpl: async () => {
        count++;
        return upstreamJson({ error: `secret ${TOKEN}` }, status);
      } });
      const response = await mutation(base, 'tasks', 'POST', { content: 'Write once' });
      assert.equal(response.status, expected);
      assert.equal((await response.text()).includes(TOKEN), false);
      assert.equal(count, 1);
    });
  }
  for (const [error, status] of [[new Error(TOKEN), 502], [new DOMException(TOKEN, 'TimeoutError'), 504]]) {
    await t.test(`network error ${status}`, async (t) => {
      const { base } = await serve(t, { fetchImpl: async () => { throw error; } });
      const response = await mutation(base, 'tasks', 'POST', { content: 'Write once' });
      assert.equal(response.status, status);
      assert.equal((await response.text()).includes(TOKEN), false);
    });
  }
});

test('detects invalid upstream bodies and repeated pagination cursors', async (t) => {
  const { base } = await serve(t, { fetchImpl: async () => upstreamJson({ results: [task()], next_cursor: 'same.cursor' }) });
  assert.equal((await fetch(`${base}/todoist/api/tasks`)).status, 502);
  await t.test('malformed JSON', async (t) => {
    const { base } = await serve(t, { fetchImpl: async () => new Response('not-json') });
    assert.equal((await fetch(`${base}/todoist/api/tasks`)).status, 502);
  });
  await t.test('missing task identifier', async (t) => {
    const { base } = await serve(t, { fetchImpl: async () => upstreamJson({ results: [{ content: 'no id' }], next_cursor: null }) });
    assert.equal((await fetch(`${base}/todoist/api/tasks`)).status, 502);
  });
});

test('serves only allowlisted assets and denies traversal or config disclosure', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'glance-panel-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'index.html'), '<!doctype html><p>Panel</p>');
  await writeFile(join(directory, 'server.mjs'), TOKEN);
  const { base } = await serve(t, { staticDir: directory });
  const response = await fetch(`${base}/todoist/`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.match(await response.text(), /Panel/);
  for (const path of ['/todoist/server.mjs', '/todoist/%2e%2e/server.mjs', '/todoist/../server.mjs', '/todoist/api/tasks/%2fsecret']) {
    // Node fetch normalizes dot segments; use an HTTP request to test the raw path.
    const result = await new Promise((resolve, reject) => {
      const req = httpRequest(`${base}/`, { path }, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body }));
      });
      req.on('error', reject);
      req.end();
    });
    assert.ok([404, 405].includes(result.status));
    assert.equal(result.body.includes(TOKEN), false);
  }
  const config = await (await fetch(`${base}/todoist/api/config`)).json();
  assert.deepEqual(config, { project_id: null, content_max_length: 500, description_max_length: 16383 });
  const redirected = await fetch(`${base}/todoist`, { redirect: 'manual' });
  assert.equal(redirected.status, 308);
  assert.equal(redirected.headers.get('location'), '/todoist/');
});

test('rejects missing credentials and unsafe API destinations at startup', () => {
  assert.throws(() => createPanelHandler(), /TODOIST_API_KEY/);
  assert.throws(() => createPanelHandler({ apiKey: TOKEN, projectId: '../other' }), /PROJECT_ID/);
  assert.throws(() => createPanelHandler({ apiKey: TOKEN, apiBaseUrl: 'http://example.com/api/v1' }), /HTTPS/);
});
