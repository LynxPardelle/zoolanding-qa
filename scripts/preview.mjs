// This disposable operator utility is excluded from Lambda. Loopback on a trusted, single-user computer only.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { provisionPilot } from './pilot-accounts.mjs';
import { parseBody } from '../src/validation.mjs';
const local = 'http://127.0.0.1:4330';
const host = new URL(local).host;
const allowed = new Set([
  '/',
  '/report',
  '/board',
  '/qa.css',
  '/app.js',
  '/alerts.js',
  '/alerts.css',
  '/rounds.js',
  '/rounds.css',
  '/decision.js',
  '/decision.css',
  '/screenshot.js',
  '/screenshot.css',
  '/admin.js',
  '/admin.css',
  '/favicon.ico',
  '/health',
  '/api/state',
  '/api/logout',
  '/api/login',
  '/api/report',
  '/api/update',
  '/api/answer',
  '/api/ask',
]);
async function run() {
  const server = createServer({ requestTimeout: 20000, headersTimeout: 10000 });
  server.listen(4330, '127.0.0.1');
  await once(server, 'listening');
  server.on('request', proxy);
  let pilot,
    closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    server.close();
    server.closeAllConnections();
    try {
      await pilot?.close();
    } catch {
      console.error('Revisa la limpieza de las cuentas de desarrollo.');
      process.exitCode = 1;
    }
  }
  try {
    pilot = await provisionPilot();
  } catch (e) {
    server.close();
    await e.close?.();
    throw e;
  }
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, close);
  setTimeout(close, 4 * 3600_000).unref();
  console.log(
    'QA de desarrollo disponible en ' +
      local +
      '/report?project=zooberiah. Usa datos de prueba. Ctrl+C revoca las cuentas.',
  );
  async function proxy(req, res) {
    const fail = (code) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ error: 'Acceso de prueba no disponible.' }));
    };
    if (!pilot || closing) return fail(503);
    try {
      if (
        req.headers.host !== host ||
        req.socket.remoteAddress !== '127.0.0.1' ||
        !req.url.startsWith('/') ||
        req.url.startsWith('//') ||
        req.url.includes('\\')
      )
        return fail(403);
      const url = new URL(req.url, local),
        path = url.pathname,
        post = req.method === 'POST',
        isApi = path.startsWith('/api/');
      if (!allowed.has(path) || url.origin !== local || (!post && req.method !== 'GET')) return fail(404);
      if (isApi && req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')
        return fail(403);
      if (
        post &&
        (!isApi ||
          url.search ||
          req.headers.origin !== local ||
          req.headers['content-type'] !== 'application/json')
      )
        return fail(403);
      const headers = {};
      const match = req.headers.cookie?.match(/(?:^|;\s*)qa_dev=([a-f0-9]{64})(?:;|$)/);
      if (isApi && match) headers.cookie = '__Host-qa=' + match[1];
      let body;
      if (post) {
        headers.origin = pilot.origin;
        headers['content-type'] = 'application/json';
        for (const key of ['idempotency-key', 'x-qa-csrf'])
          if (req.headers[key]) headers[key] = req.headers[key];
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 12288) return fail(413);
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks).toString();
        const parsed = parseBody(body);
        if (parsed.project !== 'zooberiah') return fail(403);
        if (path === '/api/login') {
          if (!['operator', 'reporter'].includes(parsed.role) || Object.keys(parsed).length !== 2)
            return fail(403);
          const { username, password } = pilot[parsed.role];
          body = JSON.stringify({ project: parsed.project, username, password });
        }
      } else if (isApi && (path !== '/api/state' || url.search !== '?project=zooberiah')) return fail(403);
      const out = await fetch(pilot.origin + path + (isApi ? url.search : ''), {
        method: req.method,
        body,
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(18000),
      });
      const safe = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };
      for (const key of [
        'content-type',
        'content-security-policy',
        'x-content-type-options',
        'permissions-policy',
        'x-robots-tag',
      ])
        if (out.headers.has(key)) safe[key] = out.headers.get(key);
      const cookie = out.headers.get('set-cookie')?.match(/^__Host-qa=([a-f0-9]{64}|);/);
      if (cookie)
        safe['set-cookie'] =
          'qa_dev=' +
          cookie[1] +
          '; Path=/api/; HttpOnly; SameSite=Strict; Max-Age=' +
          (cookie[1] ? 1800 : 0);
      const bytes = Buffer.from(await out.arrayBuffer());
      res.writeHead(out.status, safe);
      res.end(bytes);
    } catch {
      if (!res.headersSent) fail(502);
      else res.end();
    }
  }
}
run().catch(() => {
  console.error('Comprueba AWS, el entorno development y el puerto 4330.');
  process.exitCode = 1;
});
