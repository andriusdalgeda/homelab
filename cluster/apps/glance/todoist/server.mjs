import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const PREFIX = '/todoist';
const ID = /^[A-Za-z0-9]{1,64}$/;
const CONTENT_LIMIT = 500;
const DESCRIPTION_LIMIT = 16383;
const BODY_LIMIT = 128 * 1024;
const RESPONSE_LIMIT = 16 * 1024 * 1024;
const MAX_PAGES = 50;
const STATIC_FILES = new Map([
  [`${PREFIX}/`, ['index.html', 'text/html; charset=utf-8']],
  [`${PREFIX}/index.html`, ['index.html', 'text/html; charset=utf-8']],
  [`${PREFIX}/app.js`, ['app.js', 'text/javascript; charset=utf-8']],
  [`${PREFIX}/styles.css`, ['styles.css', 'text/css; charset=utf-8']],
]);

class PanelError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function setSecurityHeaders(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', [
    "default-src 'none'", "script-src 'self'", "style-src 'self'",
    "connect-src 'self'", "img-src 'self' data:", "frame-ancestors 'self'",
    "base-uri 'none'", "form-action 'self'",
  ].join('; '));
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const timer = setTimeout(() => finish(new PanelError(408, 'Request timed out.')), 10000);
    timer.unref();
    const finish = (error) => {
      clearTimeout(timer);
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
      if (error) {
        req.once('error', () => {});
        req.resume();
        reject(error);
      } else {
        resolve(Buffer.concat(chunks).toString('utf8'));
      }
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) finish(new PanelError(413, 'Request is too large.'));
      else chunks.push(chunk);
    };
    const onEnd = () => finish();
    const onError = () => finish(new PanelError(400, 'Could not read request.'));
    const onAborted = () => finish(new PanelError(400, 'Request was interrupted.'));
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });
}

async function readJson(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    throw new PanelError(415, 'Send an application/json request.');
  }
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch (error) {
    if (error instanceof PanelError) throw error;
    throw new PanelError(400, 'Request must contain valid JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new PanelError(400, 'Request must contain a JSON object.');
  }
  return body;
}

function taskInput(body) {
  if (Object.keys(body).some((key) => !['content', 'description'].includes(key))) {
    throw new PanelError(400, 'Only title and notes can be changed here.');
  }
  if (typeof body.content !== 'string' || !body.content.trim()
      || [...body.content].length > CONTENT_LIMIT) {
    throw new PanelError(400, `Title must contain 1–${CONTENT_LIMIT} characters.`);
  }
  if (body.description !== undefined && (typeof body.description !== 'string'
      || [...body.description].length > DESCRIPTION_LIMIT)) {
    throw new PanelError(400, `Notes must be text of at most ${DESCRIPTION_LIMIT} characters.`);
  }
  return {
    content: body.content.trim(),
    ...(body.description !== undefined ? { description: body.description } : {}),
  };
}

function publicTask(task) {
  if (!task || typeof task.id !== 'string' || !ID.test(task.id) || typeof task.content !== 'string') {
    throw new PanelError(502, 'Todoist returned an unexpected task.');
  }
  return {
    id: task.id,
    content: task.content,
    description: typeof task.description === 'string' ? task.description : '',
    project_id: typeof task.project_id === 'string' ? task.project_id : null,
    priority: Number.isInteger(task.priority) ? task.priority : 1,
    due: task.due && typeof task.due.date === 'string' ? {
      date: task.due.date,
      is_recurring: task.due.is_recurring === true,
    } : null,
  };
}

async function responseJson(response) {
  const chunks = [];
  let size = 0;
  if (!response.body) throw new PanelError(502, 'Todoist returned an empty response.');
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > RESPONSE_LIMIT) throw new PanelError(502, 'Todoist returned too much data.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new PanelError(502, 'Todoist returned an invalid response.');
  }
}

/** The dashboard's ingress authenticates visitors; this handler enforces browser request isolation. */
export function createPanelHandler({
  apiKey,
  apiBaseUrl = 'https://api.todoist.com/api/v1',
  fetchImpl = globalThis.fetch,
  staticDir = fileURLToPath(new URL('./public/', import.meta.url)),
  projectId = '',
} = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim() || /[\r\n]/.test(apiKey)) {
    throw new Error('TODOIST_API_KEY must be set.');
  }
  if (projectId && !ID.test(projectId)) throw new Error('TODOIST_PROJECT_ID is invalid.');
  const base = new URL(`${apiBaseUrl.replace(/\/+$/, '')}/`);
  if (base.username || base.password || base.search || base.hash
      || (base.protocol !== 'https:' && !(base.protocol === 'http:'
        && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)))) {
    throw new Error('Todoist API URL must use HTTPS (or loopback HTTP for tests).');
  }

  async function todoist(path, { method = 'GET', body, signal } = {}) {
    try {
      const response = await fetchImpl(new URL(path, base), {
        method,
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.any([AbortSignal.timeout(10000), ...(signal ? [signal] : [])]),
        redirect: 'error',
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 404) throw new PanelError(404, 'Task was not found. Refresh the list.');
        if (response.status === 429) throw new PanelError(429, 'Todoist is rate limiting requests. Try again later.');
        if (response.status === 401 || response.status === 403) {
          throw new PanelError(502, 'Todoist denied access. Check the server API key and permissions.');
        }
        if (response.status === 400) throw new PanelError(400, 'Todoist could not accept this change. Check the task and try again.');
        throw new PanelError(502, 'Todoist is unavailable. Refresh before retrying a change.');
      }
      if (response.status === 204) return null;
      return await responseJson(response);
    } catch (error) {
      if (error instanceof PanelError) throw error;
      if (error.name === 'TimeoutError' || error.name === 'AbortError') {
        throw new PanelError(504, 'Todoist timed out. Refresh before retrying a change.');
      }
      throw new PanelError(502, 'Could not reach Todoist. Refresh before retrying a change.');
    }
  }

  async function listTasks() {
    const tasks = new Map();
    const seenCursors = new Set();
    const signal = AbortSignal.timeout(20000);
    let cursor = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({ limit: '200' });
      if (projectId) params.set('project_id', projectId);
      if (cursor) params.set('cursor', cursor);
      const data = await todoist(`tasks?${params}`, { signal });
      if (!data || !Array.isArray(data.results)) {
        throw new PanelError(502, 'Todoist returned an invalid task list.');
      }
      for (const task of data.results) {
        if (projectId && task.project_id !== projectId) continue;
        const item = publicTask(task);
        tasks.set(item.id, item);
      }
      cursor = data.next_cursor;
      if (cursor == null) return [...tasks.values()];
      if (typeof cursor !== 'string' || !cursor || cursor.length > 4096 || seenCursors.has(cursor)) {
        throw new PanelError(502, 'Todoist returned an invalid pagination cursor.');
      }
      seenCursors.add(cursor);
    }
    throw new PanelError(502, 'Too many tasks to display. Configure a Todoist project for this panel.');
  }

  async function requireProjectTask(id) {
    if (projectId) {
      const task = await todoist(`tasks/${id}`);
      if (task?.project_id !== projectId) throw new PanelError(404, 'Task is outside this panel’s project.');
    }
  }

  return async function panelHandler(req, res) {
    setSecurityHeaders(res);
    try {
      // Match the raw path, without URL dot-segment normalization or decoding.
      const path = (req.url || '').split('?')[0];
      if (path === PREFIX && (req.method === 'GET' || req.method === 'HEAD')) {
        res.writeHead(308, { Location: `${PREFIX}/` });
        return res.end();
      }
      if (STATIC_FILES.has(path) && (req.method === 'GET' || req.method === 'HEAD')) {
        const [filename, contentType] = STATIC_FILES.get(path);
        const content = await readFile(join(staticDir, filename));
        res.writeHead(200, { 'Content-Type': contentType });
        return res.end(req.method === 'HEAD' ? undefined : content);
      }
      if (!path.startsWith(`${PREFIX}/api/`)) throw new PanelError(404, 'Not found.');
      const site = req.headers['sec-fetch-site'];
      if (site && !['same-origin', 'none'].includes(site)) {
        throw new PanelError(403, 'Open this panel from your dashboard.');
      }
      if (req.method === 'GET' && path === `${PREFIX}/api/config`) {
        return json(res, 200, {
          project_id: projectId || null,
          content_max_length: CONTENT_LIMIT,
          description_max_length: DESCRIPTION_LIMIT,
        });
      }
      if (req.method === 'GET' && path === `${PREFIX}/api/tasks`) {
        return json(res, 200, { tasks: await listTasks() });
      }
      if (!['POST', 'DELETE'].includes(req.method)) throw new PanelError(405, 'Method not allowed.');
      if (req.headers['x-glance-request'] !== '1') {
        throw new PanelError(403, 'Open this panel from your dashboard.');
      }
      const body = await readJson(req);
      if (req.method === 'POST' && path === `${PREFIX}/api/tasks`) {
        const fields = taskInput(body);
        if (projectId) fields.project_id = projectId;
        const task = await todoist('tasks', { method: 'POST', body: fields });
        return json(res, 201, { task: publicTask(task) });
      }
      const match = path.match(/^\/todoist\/api\/tasks\/([A-Za-z0-9]{1,64})(\/complete)?$/);
      if (!match) throw new PanelError(404, 'Not found.');
      const [, id, complete] = match;
      if (complete && req.method !== 'POST') throw new PanelError(405, 'Method not allowed.');
      if (complete || req.method === 'DELETE') {
        if (Object.keys(body).length) throw new PanelError(400, 'This action expects an empty JSON object.');
        await requireProjectTask(id);
        await todoist(`tasks/${id}${complete ? '/close' : ''}`, { method: complete ? 'POST' : 'DELETE' });
        res.writeHead(204);
        return res.end();
      }
      const fields = taskInput(body);
      await requireProjectTask(id);
      const task = await todoist(`tasks/${id}`, { method: 'POST', body: fields });
      return json(res, 200, { task: publicTask(task) });
    } catch (error) {
      if (!res.destroyed && !res.writableEnded) {
        const status = error instanceof PanelError ? error.status : 500;
        json(res, status, { error: error instanceof PanelError ? error.message : 'The panel could not handle this request.' });
      }
    }
  };
}
