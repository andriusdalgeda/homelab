import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createGatewayServer } from './gateway.mjs';

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('routes panel and health locally, preserving Glance request paths and bodies', async (t) => {
  const seen = [];
  const glance = await listen(t, http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    seen.push({ path: req.url, method: req.method, body: Buffer.concat(chunks).toString(), headers: req.headers });
    res.writeHead(201, { 'Content-Type': 'text/plain', 'Set-Cookie': 'glance-session=test; HttpOnly' });
    res.end('glance response');
  }));
  const gateway = await listen(t, createGatewayServer({
    glanceOrigin: glance,
    panelHandler: (req, res) => res.end(`panel ${req.url}`),
  }));
  assert.equal(await (await fetch(`${gateway}/todoist/`)).text(), 'panel /todoist/');
  assert.equal(await (await fetch(`${gateway}/todoist/api/tasks?cursor=abc`)).text(), 'panel /todoist/api/tasks?cursor=abc');
  assert.equal(await (await fetch(`${gateway}/todoist/healthz`)).text(), 'ok');
  assert.equal(seen.length, 0);

  const response = await fetch(`${gateway}/api/example?foo=bar`, {
    method: 'POST', body: 'test-body',
    headers: { Cookie: 'glance-session=test', 'X-Forwarded-Proto': 'https' },
  });
  assert.equal(response.status, 201);
  assert.equal(await response.text(), 'glance response');
  assert.match(response.headers.get('set-cookie'), /glance-session=test/);
  assert.equal(seen[0].path, '/api/example?foo=bar');
  assert.equal(seen[0].method, 'POST');
  assert.equal(seen[0].body, 'test-body');
  assert.equal(seen[0].headers.cookie, 'glance-session=test');
  assert.equal(seen[0].headers['x-forwarded-proto'], 'https');
});

test('panel failures do not expose internals or take down Glance proxy', async (t) => {
  const glance = await listen(t, http.createServer((req, res) => res.end('dashboard')));
  const gateway = await listen(t, createGatewayServer({
    glanceOrigin: glance,
    panelHandler: () => { throw new Error('secret-value'); },
  }));
  const failure = await fetch(`${gateway}/todoist/api/tasks`);
  assert.equal(failure.status, 500);
  assert.doesNotMatch(await failure.text(), /secret-value/);
  assert.equal(await (await fetch(gateway)).text(), 'dashboard');
});

test('upstream failures have a bounded safe response', async (t) => {
  const gateway = await listen(t, createGatewayServer({
    glanceOrigin: 'http://127.0.0.1:1', panelHandler: () => {},
  }));
  const response = await fetch(gateway);
  assert.equal(response.status, 502);
  assert.equal(await response.text(), 'Glance is temporarily unavailable.');
  assert.equal(response.headers.get('cache-control'), 'no-store');
});
