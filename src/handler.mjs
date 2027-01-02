import { readFileSync } from 'node:fs';
import { createService } from './service.mjs';
import { externalPaths, assistantHttp } from './assistants.mjs';
import { aws } from './aws.mjs';
import { REGISTRY, domainName } from './landings.mjs';
import { githubWebhook } from './github-settings.mjs';
import { logsWebhook } from './logs-tracking.mjs';
import { scheduledGithub, runGithub } from './github-sync.mjs';
import { scheduledSlot, runReminders } from './reminders.mjs';
const deps = aws(process.env);
const service = createService(deps);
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
  ['/assistants', 'assistants.html'],
  ['/oauth/authorize', 'assistants.html'],
  ['/assistants.js', 'assistants.js'],
  ['/assistants.css', 'assistants.css'],
  ['/team.js', 'team.js'],
  ['/team.css', 'team.css'],
  ['/work.js', 'work.js'],
  ['/executions.js', 'executions.js'],
  ['/executions.css', 'executions.css'],
  ['/deliveries.js', 'deliveries.js'],
  ['/deliveries.css', 'deliveries.css'],
  ['/assignment-mail.js', 'assignment-mail.js'],
  ['/github-settings.js', 'github-settings.js'],
  ['/github-return', 'github-return.html'],
  ['/github-return.js', 'github-return.js'],
  ['/work.css', 'work.css'],
  ['/portal', 'portal.html'],
  ['/portal.js', 'portal.js'],
  ...['inbox.js', 'inbox.css', 'compare.js', 'compare.css'].map((file) => ['/' + file, file]),
  ['/map.js', 'map.js'],
  ['/map.css', 'map.css'],
  ['/reminders.js', 'reminders.js'],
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
export async function handler(e, context) {
  if (!e.requestContext?.http) {
    if (scheduledGithub(e, context, process.env.QA_STAGE))
      return runGithub(deps, () => context.getRemainingTimeInMillis());
    const slot = scheduledSlot(e, context, process.env.QA_STAGE);
    if (!slot) return { statusCode: 403, headers, body: '' };
    return runReminders(deps, slot, () => context.getRemainingTimeInMillis());
  }
  const method = e.requestContext.http.method,
    path = e.rawPath;
  if ('https://' + e.requestContext.domainName !== process.env.QA_ORIGIN)
    return { statusCode: 403, headers, body: '' };
  if (
    [
      '/invite',
      '/invite.js',
      '/projects',
      '/assistants',
      '/oauth/authorize',
      '/assistants.js',
      '/assistants.css',
      '/team.js',
      '/team.css',
      '/work.js',
      '/executions.js',
      '/executions.css',
      '/deliveries.js',
      '/deliveries.css',
      '/assignment-mail.js',
      '/github-settings.js',
      '/github-return',
      '/github-return.js',
      '/work.css',
      '/portal',
      '/portal.js',
      '/inbox.js',
      '/inbox.css',
      '/compare.js',
      '/compare.css',
      '/map.js',
      '/map.css',
      '/reminders.js',
      '/portal.css',
      '/overview.js',
      '/overview.css',
      '/queue.js',
      '/queue.css',
    ].includes(path) &&
    process.env.QA_STAGE !== 'testing'
  )
    return { statusCode: 404, headers, body: '' };
  if (path === '/api/github-hook') {
    const statusCode = await githubWebhook(deps, e, (trigger) =>
      runGithub(deps, () => context.getRemainingTimeInMillis(), trigger),
    );
    return { statusCode, headers, body: '' };
  }
  if (path === '/api/logs-hook') {
    const statusCode = await logsWebhook(deps, e);
    return {
      statusCode,
      headers: { ...headers, 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ ok: statusCode === 200 }),
    };
  }
  if (method === 'GET' && files.has(path)) {
    const file = files.get(path);
    let mapOrigin = '';
    if (path === '/portal') {
      const reg = await deps.store.get(REGISTRY);
      if (
        reg?.clientPortal === true &&
        typeof reg.landingOrigin === 'string' &&
        reg.landingOrigin.startsWith('https://test.') &&
        domainName(reg.landingOrigin.slice(8))
      )
        mapOrigin = reg.landingOrigin;
    }
    const pageHeaders = mapOrigin
      ? {
          ...headers,
          'content-security-policy': headers['content-security-policy'] + '; frame-src ' + mapOrigin,
        }
      : path === '/projects' && process.env.QA_STAGE === 'testing'
        ? {
            ...headers,
            'content-security-policy': headers['content-security-policy'].replace(
              "form-action 'none'",
              'form-action https://github.com/settings/apps/new',
            ),
          }
        : headers;
    return {
      statusCode: 200,
      headers: { ...pageHeaders, 'content-type': types[file.split('.')[1]] + '; charset=utf-8' },
      body: readFileSync('web/' + file, 'utf8')
        .replace('__QA_STAGE__', process.env.QA_STAGE)
        .replace('__QA_MAP_ORIGIN__', mapOrigin),
    };
  }
  if (method === 'GET' && path === '/health')
    return {
      statusCode: 200,
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ service: 'zoolanding-qa', stage: process.env.QA_STAGE }),
    };
  if (path === '/favicon.ico') return { statusCode: 204, headers, body: '' };
  if (externalPaths.has(path)) {
    const response = await assistantHttp(deps, {
      method,
      path,
      headers: e.headers || {},
      source: e.requestContext.http.sourceIp,
      query: e.rawQueryString,
      raw: e.body,
      isBase64Encoded: e.isBase64Encoded,
    });
    return { ...response, headers: { ...headers, ...response.headers } };
  }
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
