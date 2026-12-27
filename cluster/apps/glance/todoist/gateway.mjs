import http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPanelHandler } from './server.mjs';
import { realpathSync } from 'node:fs';

const hopByHop = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

function endToEndHeaders(headers) {
  const excluded = new Set(hopByHop);
  for (const name of String(headers.connection || '').split(',')) {
    excluded.add(name.trim().toLowerCase());
  }
  return Object.fromEntries(Object.entries(headers).filter(([key]) => !excluded.has(key)));
}

function plainResponse(res, status, message) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(message);
}

export function createGatewayServer({ panelHandler, glanceOrigin = 'http://127.0.0.1:8080' }) {
  const upstream = new URL(glanceOrigin);
  if (upstream.protocol !== 'http:' || upstream.username || upstream.password) {
    throw new Error('GLANCE_ORIGIN must be an HTTP origin without credentials.');
  }

  const server = http.createServer(async (req, res) => {
    // Accept only origin-form paths; never use a browser-supplied proxy target.
    if (!req.url.startsWith('/') || req.url.startsWith('//')) {
      plainResponse(res, 400, 'Invalid request path.');
      return;
    }
    const pathname = req.url.split('?')[0];
    if (pathname === '/todoist/healthz') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        plainResponse(res, 405, 'Method not allowed.');
        return;
      }
      plainResponse(res, 200, 'ok');
      return;
    }
    if (pathname === '/todoist' || pathname.startsWith('/todoist/')) {
      try {
        await panelHandler(req, res);
      } catch {
        plainResponse(res, 500, 'The tasks panel could not handle this request.');
      }
      return;
    }

    const proxy = http.request({
      hostname: upstream.hostname,
      port: upstream.port || 80,
      method: req.method,
      path: req.url,
      // Preserve the public Host and authentication headers for Glance.
      headers: endToEndHeaders(req.headers),
    }, (response) => {
      res.writeHead(response.statusCode, endToEndHeaders(response.headers));
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    proxy.setTimeout(15_000, () => proxy.destroy());
    proxy.on('error', () => plainResponse(res, 502, 'Glance is temporarily unavailable.'));
    req.on('aborted', () => proxy.destroy());
    res.on('close', () => {
      if (!res.writableFinished) proxy.destroy();
    });
    req.pipe(proxy);
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const apiKey = process.env.TODOIST_API_KEY?.trim();
  if (!apiKey) throw new Error('TODOIST_API_KEY is required.');
  const port = Number(process.env.PORT || 8081);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.');
  const server = createGatewayServer({
    panelHandler: createPanelHandler({
      apiKey,
      staticDir: process.env.STATIC_DIR || fileURLToPath(new URL('./public/', import.meta.url)),
      projectId: process.env.TODOIST_PROJECT_ID || undefined,
    }),
    glanceOrigin: process.env.GLANCE_ORIGIN || 'http://127.0.0.1:8080',
  });
  server.listen(port, '0.0.0.0', () => console.log(`Dashboard gateway listening on port ${port}.`));
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(1), 20_000).unref();
    });
  }
}
