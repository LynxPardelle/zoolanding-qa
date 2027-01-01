import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import { Refusal } from '../src/validation.mjs';
import { appState, verifyInstallation } from '../src/integrations/github-app.mjs';
import { githubState } from '../src/integrations/github.mjs';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const config = {
  appId: '17',
  privateKey: privateKey.export({ format: 'pem', type: 'pkcs1' }),
  installationId: '',
};
const permissions = { metadata: 'read', issues: 'read', pull_requests: 'read' };
const repo = 'Sample-Team/Example';
const endpoint = 'https://api.github.com/repos/' + repo;
const site = 'https://github.com/' + repo;
const installation = {
  app_id: 17,
  id: 42,
  account: { login: 'sample-team' },
  suspended_at: null,
  permissions,
  repository_selection: 'all',
};
const issue = {
  url: endpoint + '/issues/5',
  html_url: site + '/issues/5',
  number: 5,
  repository_url: endpoint,
  state: 'closed',
};
const pr = {
  url: endpoint + '/pulls/8',
  html_url: site + '/pull/8',
  number: 8,
  state: 'open',
  draft: true,
  merged: false,
  base: { repo: { full_name: repo, private: true } },
};

function mock({ app, grant, item = issue, override } = {}) {
  const calls = [];
  const token = randomBytes(24).toString('base64url') + '.' + randomBytes(48).toString('base64url');
  const fetcher = async (url, options) => {
    const step = calls.length;
    calls.push({ url, ...options });
    if (override?.step === step) return override.response();
    if (step === 0) return Response.json({ ...installation, ...app });
    if (step === 1)
      return Response.json(
        {
          token,
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          permissions,
          repositories: [{ full_name: repo.toUpperCase() }],
          repository_selection: 'selected',
          ...grant,
        },
        { status: 201 },
      );
    return Response.json({ ...item, title: 'Ignored', body: 'Never retained' });
  };
  return { fetcher, calls, token };
}

const rejected =
  (status = 502) =>
  (e) =>
    e instanceof Refusal &&
    e.status === status &&
    e.cause === undefined &&
    !/Ignored|Sample-Team|Authorization|Bearer|PRIVATE|Never retained|Error: private/.test(e.message);

test('App JWT discovers the installation, scopes a fresh token and reads the exact private resource', async () => {
  for (const [kind, item, expected] of [
    ['issue', issue, 'closed'],
    ['pr', pr, 'draft'],
    ['pr', { ...pr, merged: true, draft: false, state: 'closed' }, 'merged'],
  ]) {
    const { fetcher, calls, token } = mock({ item });
    const status = await appState(item.html_url.toLowerCase(), kind, [repo], config, fetcher);
    assert.equal(status, expected);
    assert.deepEqual(
      calls.map((c) => [c.method, c.url]),
      [
        ['GET', endpoint + '/installation'],
        ['POST', 'https://api.github.com/app/installations/42/access_tokens'],
        ['GET', item.url],
      ],
    );
    for (const c of calls) {
      assert.equal(c.credentials, 'omit');
      assert.equal(c.redirect, 'error');
      assert.equal(c.cache, 'no-store');
      assert.equal(c.referrerPolicy, 'no-referrer');
      assert.ok(c.signal instanceof AbortSignal);
      assert.equal(c.headers['x-github-api-version'], '2026-03-10');
      assert.ok(c.headers.authorization.startsWith('Bearer '));
      assert.ok(!JSON.stringify(c).includes('PRIVATE KEY'));
    }
    const [discovery, mint, query] = calls;
    const jwt = discovery.headers.authorization.slice(7);
    const [header, payload, signature] = jwt.split('.');
    const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString());
    const claims = decode(payload);
    const now = Math.floor(Date.now() / 1000);
    assert.equal(decode(header).alg, 'RS256');
    assert.equal(claims.iss, config.appId);
    assert.ok(claims.iat <= now - 60 && claims.iat >= now - 70);
    assert.ok(claims.exp > now && claims.exp <= now + 600);
    assert.ok(
      verify(
        'RSA-SHA256',
        Buffer.from(header + '.' + payload),
        publicKey,
        Buffer.from(signature, 'base64url'),
      ),
    );
    assert.equal(discovery.body, undefined);
    assert.ok(mint.headers.authorization === discovery.headers.authorization);
    assert.deepEqual(JSON.parse(mint.body), {
      repositories: ['Example'],
      permissions: { issues: 'read', pull_requests: 'read' },
    });
    assert.ok(query.headers.authorization === 'Bearer ' + token);
    assert.equal(query.body, undefined);
  }
  await assert.rejects(
    githubState(pr.html_url, 'pr', [repo], async () => Response.json(pr)),
    rejected(),
  );
});

test('verification returns only installation ID and capability for different owners', async () => {
  const first = mock();
  const second = mock({
    app: { id: 55, account: { login: 'another' } },
    grant: { repositories: [{ full_name: 'Another/Tool' }] },
  });
  assert.deepEqual(await verifyInstallation(config, repo, first.fetcher), {
    installationId: '42',
    writable: false,
  });
  assert.deepEqual(await verifyInstallation(config, 'Another/Tool', second.fetcher), {
    installationId: '55',
    writable: false,
  });
  assert.equal(first.calls.length, 2);
  assert.equal(second.calls.length, 2);
  assert.equal(second.calls[1].url, 'https://api.github.com/app/installations/55/access_tokens');
  assert.ok(first.token !== second.token);
  const pinned = mock();
  await assert.rejects(
    verifyInstallation({ ...config, installationId: '55' }, repo, pinned.fetcher),
    rejected(),
  );
  assert.equal(pinned.calls.length, 1);
});

test('invalid input and malformed App keys make no network requests', async () => {
  const { calls, fetcher } = mock();
  for (const bad of [' bad/name', 'a/b,c/d', 'a/..', 'a/b?c', 'a/b#x', 'a/b/', '']) {
    await assert.rejects(verifyInstallation(config, bad, fetcher), rejected(400));
  }
  for (const bad of [issue.html_url + '?bad', '', 'https://example.test/Other/Repo/issues/1', pr.html_url]) {
    await assert.rejects(appState(bad, 'issue', [repo], config, fetcher), rejected(400));
  }
  await assert.rejects(appState(issue.html_url, 'issue', ['Other/Repo'], config, fetcher), rejected(400));
  for (const bad of [
    { appId: '017' },
    { appId: '9007199254740992' },
    { installationId: '42/other' },
    { privateKey: 'Ignored' },
    { privateKey: publicKey.export({ format: 'pem', type: 'spki' }) },
  ])
    await assert.rejects(verifyInstallation({ ...config, ...bad }, repo, fetcher), rejected());
  assert.equal(calls.length, 0);
});

test('wrong owner, wrong App, suspended installation or excessive permissions never mint a token', async () => {
  for (const app of [
    { account: { login: 'Other' } },
    { id: '42' },
    { id: 0 },
    { app_id: 11 },
    { suspended_at: new Date().toISOString() },
    { permissions: {} },
    { permissions: { ...permissions, pull_requests: 'write' } },
    { permissions: { ...permissions, contents: 'read' } },
  ]) {
    const { calls, fetcher } = mock({ app });
    await assert.rejects(appState(issue.html_url, 'issue', [repo], config, fetcher), rejected());
    assert.equal(calls.length, 1);
  }
});

test('unscoped or expired credentials are discarded before any resource read', async () => {
  for (const grant of [
    { token: '' },
    { token: 'Ignored\n' },
    { expires_at: new Date(Date.now() - 1000).toISOString() },
    { expires_at: new Date(Date.now() + 86400000).toISOString() },
    { repository_selection: 'all' },
    { repositories: [] },
    { repositories: [{ full_name: 'Other/Example' }] },
    { repositories: [{ full_name: repo }, { full_name: 'Other/Repo' }] },
    { permissions: { issues: 'read' } },
    { permissions: { ...permissions, pull_requests: 'write' } },
    { permissions: { ...permissions, actions: 'write' } },
  ]) {
    const { calls, fetcher } = mock({ grant });
    await assert.rejects(appState(issue.html_url, 'issue', [repo], config, fetcher), rejected());
    assert.equal(calls.length, 2);
  }
});

test('a failed App call is sanitized and never silently retried without authentication', async () => {
  for (const step of [0, 1, 2]) {
    for (const [response, status] of [
      [() => new Response('Ignored', { status: 403, headers: { 'retry-after': '60' } }), 429],
      [() => new Response('Ignored', { status: 404 }), 502],
      [
        () => {
          throw Error('Ignored private Authorization Bearer');
        },
        502,
      ],
      [() => Object.defineProperty(Response.json(issue), 'redirected', { value: true }), 502],
      [() => Response.json({ text: 'x'.repeat(512 * 1024) }, { status: step === 1 ? 201 : 200 }), 502],
    ]) {
      const { calls, fetcher } = mock({ override: { step, response } });
      await assert.rejects(appState(issue.html_url, 'issue', [repo], config, fetcher), rejected(status));
      assert.equal(calls.length, step + 1);
    }
  }
});

test('Issues write on an installation does not elevate ordinary checks or expose the token', async () => {
  const app = { permissions: { ...permissions, issues: 'write' } };
  const first = mock({ app });
  assert.deepEqual(await verifyInstallation(config, repo, first.fetcher), {
    installationId: '42',
    writable: true,
  });
  const reader = mock({ app });
  assert.equal(await appState(issue.html_url, 'issue', [repo], config, reader.fetcher), 'closed');
  for (const current of [first, reader])
    assert.deepEqual(JSON.parse(current.calls[1].body).permissions, {
      issues: 'read',
      pull_requests: 'read',
    });
  const broad = mock({ app, grant: { permissions: app.permissions } });
  await assert.rejects(appState(issue.html_url, 'issue', [repo], config, broad.fetcher), rejected());
  assert.equal(broad.calls.length, 2);
});

test('technical progression handles reopen, pending validation and closed-without-merge independently', async () => {
  const { developmentState } = await import('../src/work.mjs');
  for (const [i, p, expected] of [
    ['open', '', 'todo'],
    ['open', 'draft', 'development'],
    ['open', 'open', 'review'],
    ['closed', 'merged', 'validation'],
    ['open', 'closed', 'attention'],
    ['closed', '', 'attention'],
    ['open', '', 'todo'],
  ])
    assert.equal(
      developmentState({ issue: issue.html_url, pr: p ? pr.html_url : '', issueState: i, prState: p }),
      expected,
    );
});
