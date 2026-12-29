import { readFileSync } from 'node:fs';
import { createService } from './service.mjs';
import { aws } from './aws.mjs';
const service = createService(aws(process.env));
const headers = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy':
    "default-src 'none'; script-src 'self'; img-src data: blob:; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'permissions-policy':
    'microphone=(),camera=(),geolocation=(),display-capture=' +
    (process.env.QA_STAGE === 'testing' ? '(self)' : '()'),
  'x-robots-tag': 'noindex,nofollow',
};
const files = new Map([
  ['/', 'index.html'],
  ['/report', 'index.html'],
  ['/board', 'index.html'],
  ['/projects', 'index.html'],
  ['/portal', 'portal.html'],
  ['/portal.js', 'portal.js'],
  ['/portal.css', 'portal.css'],
  ['/overview.js', 'overview.js'],
  ['/overview.css', 'overview.css'],
  ['/queue.js', 'queue.js'],
  ['/queue.css', 'queue.css'],
  ['/invite', 'invite.html'],
  ['/invite.js', 'invite.js'],
  ['/app.js', 'app.js'],
  ['/rounds.js', 'rounds.js'],
  ['/rounds.css', 'rounds.css'],
  ['/decision.js', 'decision.js'],
  ['/decision.css', 'decision.css'],
  ['/screenshot.js', 'screenshot.js'],
  ['/screenshot.css', 'screenshot.css'],
  ['/alerts.js', 'alerts.js'],
  ['/alerts.css', 'alerts.css'],
  ['/admin.js', 'admin.js'],
  ['/admin.css', 'admin.css'],
  ['/qa.css', 'qa.css'],
]);
const types = { html: 'text/html', css: 'text/css', js: 'text/javascript' };
export async function handler(e) {
  const method = e.requestContext.http.method,
    path = e.rawPath;
  if ('https://' + e.requestContext.domainName !== process.env.QA_ORIGIN)
    return { statusCode: 403, headers, body: '' };
  if (
    [
      '/invite',
      '/invite.js',
      '/projects',
      '/portal',
      '/portal.js',
      '/portal.css',
      '/overview.js',
      '/overview.css',
      '/queue.js',
      '/queue.css',
    ].includes(path) &&
    process.env.QA_STAGE !== 'testing'
  )
    return { statusCode: 404, headers, body: '' };
  if (method === 'GET' && files.has(path)) {
    const file = files.get(path);
    return {
      statusCode: 200,
      headers: { ...headers, 'content-type': types[file.split('.')[1]] + '; charset=utf-8' },
      body: readFileSync('web/' + file, 'utf8').replace('__QA_STAGE__', process.env.QA_STAGE),
    };
  }
  if (method === 'GET' && path === '/health')
    return {
      statusCode: 200,
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ service: 'zoolanding-qa', stage: process.env.QA_STAGE }),
    };
  if (path === '/favicon.ico') return { statusCode: 204, headers, body: '' };
  if (!path.startsWith('/api/')) return { statusCode: 404, headers, body: '' };
  const response = await service({
    method,
    path,
    headers: e.headers || {},
    cookies: e.cookies || [],
    raw: e.isBase64Encoded ? '' : e.body,
    query: e.rawQueryString,
    source: e.requestContext.http.sourceIp,
  });
  return {
    ...response,
    headers: { ...headers, ...response.headers, 'content-type': 'application/json; charset=utf-8' },
  };
}
