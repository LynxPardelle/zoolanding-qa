import assert from 'node:assert/strict';
import test from 'node:test';
import { githubRef, githubState, reposOf } from '../src/integrations/github.mjs';
import { Refusal } from '../src/validation.mjs';

const sample = 'Sample-Team/Example_app';
const repos = [sample, 'Team/Other'];
const root = 'https://github.com/' + sample;
const api = 'https://api.github.com/repos/' + sample;
const issue = {
  number: 36,
  url: api + '/issues/36',
  html_url: root + '/issues/36',
  repository_url: api,
  state: 'open',
  title: 'Ignored title',
  body: 'Ignored description',
};
const pr = {
  number: 45,
  url: api + '/pulls/45',
  html_url: root + '/pull/45',
  base: { repo: { full_name: sample, private: false } },
  head: { repo: { full_name: 'Other/Fork' } },
  state: 'open',
  draft: false,
  merged: false,
};
const refusal = (status) => (error) =>
  error instanceof Refusal &&
  error.status === status &&
  !/Ignored|Sample-Team|private\.test/.test(error.message);

test('a project can register zero to three unambiguous GitHub repositories', () => {
  assert.deepEqual(reposOf('  '), []);
  assert.deepEqual(reposOf(sample + ', Team/Other , example/.github'), [...repos, 'example/.github']);
  for (const raw of [
    null,
    ['a/b'],
    'a/b,',
    'a/b,,c/d',
    'a/b,A/B',
    'a/b,c/d,e/f,g/h',
    '-a/b',
    'a-/b',
    'a--b/c',
    'a/' + 'x'.repeat(101),
    'x'.repeat(40) + '/b',
    'a/..',
    'a/.',
    'a/repo.git',
    'a/other/team',
    'a/Repo\n',
    'a /b',
    'example/a?b',
    root,
    'a/b#19',
    'a/%2f',
    'a/ä',
    'a\\b',
  ])
    assert.throws(() => reposOf(raw), refusal(400));
});

test('links use the registered spelling and allow explicit removal only with an empty string', () => {
  assert.equal(githubRef(issue.html_url.toLowerCase(), 'issue', repos), issue.html_url);
  assert.equal(
    githubRef('https://github.com/TEAM/other/pull/56', 'pr', repos),
    'https://github.com/Team/Other/pull/56',
  );
  assert.equal(githubRef('', 'issue', []), '');
  assert.equal(githubRef('', 'pr', repos), '');
  assert.throws(() => githubRef('', 'pull', repos), refusal(400));
});

test('unregistered or malformed links fail before any HTTP request', async () => {
  let calls = 0;
  const fetcher = () => {
    calls++;
    throw Error();
  };
  for (const link of [
    '',
    null,
    {},
    ' ' + issue.html_url,
    issue.html_url + '\n',
    issue.html_url + '?extra=value',
    issue.html_url + '#fragment',
    issue.html_url + '/',
    issue.html_url + '/comments',
    root + '/issues/0',
    root + '/issues/01',
    root + '/issues/-9',
    root + '/issues/9007199254740992',
    root + '/other/../issues/36',
    root + '/%69ssues/36',
    pr.html_url,
    'https://github.com/Other/App/issues/36',
    ...[
      'http://github.com',
      'https://github.com:443',
      'https://github.com.private.test',
      'https://private.test@github.com',
      'https://github.com@private.test',
      '//github.com',
    ].map((host) => host + '/' + sample + '/issues/36'),
  ])
    await assert.rejects(githubState(link, 'issue', repos, fetcher), refusal(400));
  await assert.rejects(githubState(pr.html_url, 'pr', [], fetcher), refusal(400));
  await assert.rejects(githubState(issue.html_url, 'pr', repos, fetcher), refusal(400));
  await assert.rejects(githubState(pr.html_url, 'pull', repos, fetcher), refusal(400));
  assert.equal(calls, 0);
});

test('a public status lookup sends only a fixed GitHub request and returns a status string', async () => {
  for (const [kind, data, expected] of [
    ['issue', issue, 'open'],
    ['issue', { ...issue, state: 'closed' }, 'closed'],
    ['pr', pr, 'open'],
    ['pr', { ...pr, draft: true }, 'draft'],
    ['pr', { ...pr, draft: true, state: 'closed' }, 'closed'],
    ['pr', { ...pr, state: 'closed', merged: true }, 'merged'],
  ]) {
    let count = 0;
    const status = await githubState(data.html_url, kind, repos, async (endpoint, options) => {
      count++;
      assert.equal(endpoint, data.url);
      assert.equal(options.method, 'GET');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      assert.equal(options.referrerPolicy, 'no-referrer');
      assert.equal(options.cache, 'no-store');
      assert.equal(options.body, undefined);
      assert.ok(options.signal instanceof AbortSignal);
      assert.deepEqual(Object.keys(options.headers).sort(), ['accept', 'user-agent', 'x-github-api-version']);
      return Response.json({ ...data, url: data.url.toLowerCase(), html_url: data.html_url.toLowerCase() });
    });
    assert.equal(status, expected);
    assert.equal(count, 1);
  }
});

test('GitHub numbers, repository identity, object type and PR state must agree', async () => {
  for (const changes of [
    { number: '36' },
    { number: 35 },
    { html_url: pr.html_url },
    { url: pr.url },
    { repository_url: api + '2' },
    { state: 'resolved' },
    { pull_request: {} },
    { pull_request: null },
  ]) {
    await assert.rejects(
      githubState(issue.html_url, 'issue', repos, async () => Response.json({ ...issue, ...changes })),
      refusal(502),
    );
  }
  for (const changes of [
    { base: null },
    { base: pr.head },
    { base: { repo: { full_name: sample, private: true } } },
    { merged: true },
    { merged: null },
    { draft: 0 },
    { draft: true, state: 'closed', merged: true },
    { number: 46 },
    { url: issue.url },
    { html_url: issue.html_url },
  ]) {
    await assert.rejects(
      githubState(pr.html_url, 'pr', repos, async () => Response.json({ ...pr, ...changes })),
      refusal(502),
    );
  }
});

test('rate limits, redirects, oversize replies and upstream failures are bounded and sanitized', async () => {
  const check = async (fetcher, status = 502) =>
    assert.rejects(githubState(issue.html_url, 'issue', repos, fetcher), refusal(status));
  await check(async () => new Response('Ignored', { status: 429 }), 429);
  for (const headers of [{ 'retry-after': '90' }, { 'x-ratelimit-remaining': '0' }])
    await check(async () => new Response('Ignored', { status: 403, headers }), 429);
  for (const status of [301, 403, 404, 500]) await check(async () => Response.json(issue, { status }));
  await check(async () => Object.defineProperty(Response.json(issue), 'redirected', { value: true }));
  await check(async () =>
    Object.defineProperty(Response.json(issue), 'url', { value: 'https://private.test/' }),
  );
  await check(async () => new Response(JSON.stringify(issue)));
  await check(async () => new Response('Ignored', { headers: { 'content-type': 'application/json' } }));
  await check(async () => Response.json(issue, { headers: { 'content-length': '9999999' } }));
  await check(async () => Response.json({ ...issue, body: 'x'.repeat(512 * 1024) }));
  await check(async () => {
    throw new DOMException('Ignored', 'TimeoutError');
  });
  await check(async () => {
    throw new Error('Ignored private.test');
  });
});
