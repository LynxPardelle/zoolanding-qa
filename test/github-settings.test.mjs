import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, createHmac } from 'node:crypto';
import { githubSummary, githubWebhook, manageGitHub } from '../src/github-settings.mjs';
const repo = 'Example/Team';
const pem = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ format: 'pem', type: 'pkcs8' })
  .toString();

function fixture() {
  const session = { permanent: true, pk: 's', sub: 'admin', grantVersion: 'grant' };
  const registry = { projects: [{ id: 'demo' }], workRepos: { demo: [repo] }, version: 5 };
  const db = new Map();
  const ctx = {
    session,
    registry,
    site: registry.projects[0],
    auth: { current: async () => session.sub },
    origin: 'https://qa.example.test',
    stage: 'testing',
    store: {
      get: async (k) => (k.sk === 'LANDINGS' ? registry : db.get(k.pk)),
      drop: async (k) => db.delete(k.pk),
      put: async (row) => {
        if (db.has(row.pk)) throw Object.assign(Error(), { name: 'ConditionalCheckFailedException' });
        db.set(row.pk, row);
      },
      manage: async ({ nextRegistry }) => Object.assign(registry, nextRegistry),
    },
    saveGitHub: async (version, value) => db.set(version, value),
    getGitHub: async () => db.get(registry.github.keyVersion),
  };
  const call = (input) => manageGitHub({ ...ctx, input });
  return { ctx, call };
}

async function prepare(ctx, call) {
  const start = await call({ action: 'prepare', visibility: 'private' });
  const secret = randomUUID();
  const result = {
    id: 1234,
    slug: 'example-app',
    name: start.manifest.name,
    permissions: { issues: 'write', pull_requests: 'read', metadata: 'read' },
    events: ['issues', 'pull_request'],
    pem,
    webhook_secret: secret,
  };
  ctx.githubFetch = async (url, options) => {
    assert.match(url, /^https:\/\/api.github.com\/app-manifests\/[\w-]+\/conversions$/);
    assert.equal(options.redirect, 'error');
    return Response.json(result, { status: 201 });
  };
  return { start, result, input: { action: 'finish', state: start.state, code: randomUUID() } };
}
test('registration is permanent-manager only, consent bound, one-use and never projects secrets', async () => {
  const { ctx, call } = fixture();
  ctx.session.permanent = false;
  await assert.rejects(call({ action: 'prepare', visibility: 'private' }), { status: 403 });
  ctx.session.permanent = true;
  const { start, result, input } = await prepare(ctx, call);
  assert.equal(start.manifest.public, false);
  assert.equal(start.manifest.hook_attributes.url, ctx.origin + '/api/github-hook');
  assert.deepEqual(start.manifest.default_permissions, { issues: 'write', pull_requests: 'read' });
  ctx.session.pk = 'other';
  await assert.rejects(call(input), { status: 403 });
  ctx.session.pk = 's';
  const ready = await call(input);
  assert.deepEqual(ready, {
    ok: true,
    connected: true,
    automatic: false,
    installed: [],
    writable: [],
    canRegister: true,
    slug: 'example-app',
  });
  await assert.rejects(call(input), { status: 403 });
  assert.equal((await ctx.getGitHub()).privateKey, pem);
  assert.ok(!JSON.stringify(ctx.registry).includes(result.webhook_secret));
  assert.ok(!JSON.stringify(ctx.registry).includes('PRIVATE KEY'));
  await assert.rejects(call({ action: 'verify', repo: 'Example/Other', registryVersion: 6 }), {
    status: 400,
  });
});
test('registration rejects scope escalation, forged responses and stale settings', async () => {
  const { ctx, call } = fixture();
  for (const mutate of [
    (r) => (r.permissions.contents = 'read'),
    (r) => (r.permissions.pull_requests = 'write'),
    (r) => (r.permissions.issues = 'read'),
    (r) => (r.name = 'other'),
    (r) => (r.events = []),
    (r) => (r.slug = '../other'),
  ]) {
    const { input, result } = await prepare(ctx, call);
    mutate(result);
    await assert.rejects(call(input), { status: 502 });
  }
  assert.equal(ctx.registry.github, undefined);
  await assert.rejects(call({ action: 'automatic', enabled: 'yes', registryVersion: 4 }), { status: 409 });
  await call({ action: 'automatic', enabled: 'yes', registryVersion: 5 });
  assert.equal(githubSummary(ctx.registry, ctx.session).automatic, true);
});
test('webhook signatures cover exact bytes and payloads only schedule installed link lookups once', async () => {
  const { ctx, call } = fixture();
  const { input, result } = await prepare(ctx, call);
  await call(input);
  ctx.registry.github.automatic = true;
  ctx.registry.github.installed = [repo];
  const handled = [];
  const run = async (data) => handled.push(data);
  for (const [type, field] of [
    ['issues', 'issue'],
    ['pull_request', 'pull_request'],
  ]) {
    const raw = JSON.stringify({
      repository: { full_name: repo },
      [field]: { number: 42, state: 'closed', body: 'Private text' },
    });
    const event = {
      requestContext: { http: { method: 'POST' } },
      headers: {
        'x-github-event': type,
        'x-hub-signature-256':
          'sha256=' + createHmac('sha256', result.webhook_secret).update(raw).digest('hex'),
      },
      body: raw,
    };
    assert.equal(await githubWebhook(ctx, { ...event, body: raw + ' ' }, run), 403);
    assert.equal(await githubWebhook({ ...ctx, stage: 'development' }, event, run), 403);
    ctx.registry.github.installed = [];
    assert.equal(await githubWebhook(ctx, event, run), 204);
    ctx.registry.github.installed = [repo];
    assert.equal(
      await githubWebhook(
        ctx,
        { ...event, isBase64Encoded: true, body: Buffer.from(raw).toString('base64') },
        run,
      ),
      204,
    );
    assert.equal(await githubWebhook(ctx, event, run), 204);
  }
  assert.deepEqual(handled, [
    { kind: 'issue', repo, number: 42 },
    { kind: 'pr', repo, number: 42 },
  ]);
});
