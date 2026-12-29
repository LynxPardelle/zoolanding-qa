import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { addressKey, confirmPortal, requestPortal } from '../src/portal-auth.mjs';
import { compiled } from '../src/landings.mjs';
import { noticeMessage } from '../src/mail.mjs';
import { hash, nonce, Refusal } from '../src/validation.mjs';

const email = 'Review+Portal@Example.test';
const source = 'synthetic';
const now = () => Math.floor(Date.now() / 1000);
const invalid = (error) => error instanceof Refusal && error.status === 403 && /código/.test(error.message);
const id = ({ pk, sk }) => pk + '/' + sk;

function fixture(t) {
  const clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(globalThis, 'setTimeout', (callback) => callback());
  const site = {
    id: 'sample',
    title: 'Demo',
    enabled: true,
    pages: [{ id: 'home', title: 'Inicio', path: '/', controls: [] }],
  };
  const registry = { version: 4, projects: [site] };
  const { pk } = compiled(site);
  const link = {
    project: site.id,
    sub: randomUUID(),
    grantVersion: randomUUID(),
    binding: randomUUID(),
    ttl: now() + 3600,
  };
  const directory = { ...addressKey(email), version: randomUUID(), ttl: link.ttl, links: [link] };
  const member = {
    pk,
    sk: 'MEMBER#' + link.sub,
    role: 'reporter',
    active: true,
    grantVersion: link.grantVersion,
    ttl: link.ttl,
  };
  const slot = { pk, sk: 'PILOT_WINDOW', endsAt: link.ttl };
  const data = new Map([directory, member, slot].map((item) => [id(item), item]));
  const sent = [],
    limits = [],
    calls = [];
  const rates = new Map();
  const store = {
    async get(key) {
      return structuredClone(data.get(id(key)));
    },
    async put(item) {
      if (data.has(id(item))) throw Error();
      data.set(id(item), item);
    },
    async limit(key, cap, duration = 60) {
      limits.push([key, cap, duration]);
      const n = (rates.get(key) ?? 0) + 1;
      if (n > cap) throw new Refusal(429, 'Límite');
      rates.set(key, n);
    },
    async portalAuth(input) {
      calls.push(input);
      const { proof, session, attempts, previous } = input;
      const saved = data.get(id(proof));
      if (!saved || saved.attempts !== proof.attempts || saved.version !== proof.version) throw Error();
      if (session) {
        data.delete(id(proof));
        if (previous) data.delete(id(previous));
        data.set(id(session), session);
      } else saved.attempts = attempts;
    },
  };
  const request = (options = {}) =>
    requestPortal({
      store,
      registry,
      source,
      input: { email },
      notify: async (m) => sent.push(m),
      ...options,
    });
  const confirm = (input, previous) => confirmPortal({ store, registry, source, input, previous });
  const start = async () => {
    const { challenge } = await request();
    return { challenge, code: sent.at(-1).code };
  };
  const proofFor = (challenge) => data.get('PORTALPROOF#' + hash(challenge) + '/OTP');
  return {
    request,
    confirm,
    start,
    proofFor,
    site,
    registry,
    member,
    slot,
    directory,
    sent,
    limits,
    calls,
    data,
    store,
  };
}

test('the directory preserves the exact mailbox and normalizes only the host', () => {
  assert.deepEqual(addressKey(email), {
    pk: 'PORTAL#' + hash('portal:v1:Review+Portal@example.test'),
    sk: 'ACCESS',
  });
  assert.notDeepEqual(addressKey(email), addressKey(email.toLowerCase()));
  for (const value of [null, ' ' + email, email + ' ', email + '\n', email + ',' + email])
    assert.throws(() => addressKey(value));
});

test('the portal mail contains only sign-in instructions and the one-time code', () => {
  const origin = 'https://qa-test.example.test';
  const input = {
    email,
    kind: 'portal',
    scope: 'client',
    code: '01234567',
    project: 'private-project',
    domain: 'private.test',
  };
  const out = noticeMessage(origin, input);
  assert.deepEqual(out.Destination, { ToAddresses: [email] });
  const { Subject, Body } = out.Content.Simple;
  assert.match(Subject.Data, /portal/);
  assert.ok(!Subject.Data.includes(input.code));
  for (const { Data } of [Body.Text, Body.Html]) {
    assert.match(Data, /01234567/);
    assert.match(Data, /10 minutos/);
    assert.doesNotMatch(Data, /https?:|href=|@|private|avisos/i);
  }
  for (const edits of [{ scope: 'team' }, { code: 12345678 }, { code: '<script>' }, { code: '1234567' }])
    assert.throws(() => noticeMessage(origin, { ...input, ...edits }));
  assert.throws(() => noticeMessage(origin, { ...input, kind: 'verify', domain: undefined }));
});

test('a valid proof is private, bound to its initiating browser, and consumed once', async (t) => {
  const f = fixture(t);
  const input = await f.start();
  assert.match(input.challenge, /^[0-9a-f]{64}$/);
  assert.match(input.code, /^\d{8}$/);
  assert.deepEqual(f.sent, [{ kind: 'portal', scope: 'client', email, code: input.code }]);
  const proof = f.proofFor(input.challenge);
  assert.equal(proof.directoryVersion, f.directory.version);
  assert.equal(proof.address, f.directory.pk);
  assert.equal(proof.ttl, now() + 600);
  assert.equal(proof.attempts, 0);
  assert.match(proof.digest, /^[a-f0-9]{64}$/);
  for (const secret of [input.challenge, email]) assert.ok(!JSON.stringify(proof).includes(secret));
  assert.ok(!Object.values(proof).includes(input.code));
  await assert.rejects(f.confirm({ ...input, challenge: nonce() }), invalid);
  const previous = { pk: 'PORTALSESSION#' + hash(nonce()), sk: 'AUTH' };
  const results = await Promise.allSettled([f.confirm(input, previous), f.confirm(input, previous)]);
  const successes = results.filter((r) => r.status === 'fulfilled');
  assert.equal(successes.length, 1);
  const { key, seconds } = successes[0].value;
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(seconds, 1800);
  const session = f.data.get('PORTALSESSION#' + hash(key) + '/AUTH');
  assert.equal(session.role, 'reporter');
  assert.equal(session.address, f.directory.pk);
  assert.deepEqual(session.links, f.directory.links);
  assert.match(session.csrf, /^[a-f0-9]{64}$/);
  assert.equal(session.ttl, now() + seconds);
  assert.deepEqual(f.calls[0].previous, previous);
  assert.deepEqual(f.calls[0].directory, f.directory);
  assert.equal(f.calls[0].version, f.registry.version);
  assert.equal(f.proofFor(input.challenge), undefined);
  await assert.rejects(f.confirm(input), invalid);
});

test('uniform challenge even for disabled, expired, unknown, rate-limited or undeliverable accounts', async (t) => {
  const f = fixture(t);
  const checks = [];
  checks.push(await f.request({ input: { email: email.toLowerCase() } }));
  f.site.enabled = false;
  checks.push(await f.request());
  f.site.enabled = true;
  f.member.active = false;
  checks.push(await f.request());
  f.member.active = true;
  f.slot.endsAt = now();
  checks.push(await f.request());
  f.slot.endsAt = f.member.ttl;
  checks.push(
    await f.request({
      notify: async () => {
        throw Error();
      },
    }),
  );
  checks.push(await f.request());
  assert.equal(f.sent.length, 0);
  assert.equal(new Set(checks.map((r) => r.challenge)).size, checks.length);
  for (const response of checks) {
    assert.deepEqual(Object.keys(response), ['challenge']);
    assert.match(response.challenge, /^[a-f0-9]{64}$/);
  }
  assert.ok(f.limits.some(([k, n, s]) => k === 'PORTAL#TOTAL' && n === 100 && s === 3600));
  assert.ok(f.limits.some(([k, n]) => k === 'PORTAL#IP#' + hash(source) && n === 10));
  assert.equal(
    f.limits.filter(([k]) => k === 'PORTAL#MAIL#' + hash(email.toLowerCase())).length,
    checks.length,
  );
  assert.equal(globalThis.setTimeout.mock.callCount(), checks.length);
});

test('a valid code cannot outlive a binding, enabled project, pilot, membership or proof', async (t) => {
  const f = fixture(t);
  const input = await f.start();
  const proof = f.proofFor(input.challenge);
  for (const [obj, field, value] of [
    [f.directory, 'version', randomUUID()],
    [f.directory, 'ttl', now()],
    [f.site, 'enabled', false],
    [f.slot, 'endsAt', now()],
    [f.member, 'role', 'manager'],
    [f.member, 'active', false],
    [f.member, 'grantVersion', randomUUID()],
    [f.member, 'ttl', now()],
    [proof, 'ttl', now()],
    [proof, 'attempts', 5],
  ]) {
    const prior = obj[field];
    obj[field] = value;
    await assert.rejects(f.confirm(input), invalid);
    obj[field] = prior;
    // Isolate each check from the parallel-guess throttle.
    f.store.limit = async () => {};
  }
  assert.equal(f.calls.length, 0);
  f.slot.endsAt = now() + 120;
  assert.equal((await f.confirm(input)).seconds, 120);
});

test('five failures burn the proof, and concurrent guesses are limited before comparison', async (t) => {
  const f = fixture(t);
  const input = await f.start();
  const wrong = { ...input, code: input.code === '00000000' ? '11111111' : '00000000' };
  for (let n = 1; n <= 5; n++) {
    await assert.rejects(f.confirm(wrong), invalid);
    assert.equal(f.calls.at(-1).attempts, n);
    assert.equal(f.calls.at(-1).proof.attempts, n - 1);
    assert.ok(!f.calls.at(-1).session);
  }
  await assert.rejects(f.confirm(input), invalid);
  const another = await f.start();
  const attempts = Array.from({ length: 9 }, () =>
    f.confirm({ ...another, code: another.code === '00000000' ? '11111111' : '00000000' }),
  );
  await Promise.all(attempts.map((p) => assert.rejects(p, invalid)));
  await assert.rejects(f.confirm(another), invalid);
  assert.equal(f.calls.length, 10);
});

test('a closed project does not block access to a second, shorter review', async (t) => {
  const f = fixture(t);
  f.slot.endsAt = now();
  const site = { ...f.site, id: 'another' };
  f.registry.projects.push(site);
  const link = {
    project: site.id,
    sub: randomUUID(),
    grantVersion: randomUUID(),
    binding: randomUUID(),
    ttl: now() + 320,
  };
  f.directory.links.push(link);
  await f.store.put({
    ...f.member,
    pk: compiled(site).pk,
    sk: 'MEMBER#' + link.sub,
    grantVersion: link.grantVersion,
    ttl: link.ttl,
  });
  const input = await f.start();
  assert.equal(f.proofFor(input.challenge).ttl, link.ttl);
  assert.equal((await f.confirm(input)).seconds, 320);
  assert.deepEqual(f.calls.at(-1).session.links, f.directory.links);
});

test('no extra identity, project or role fields in login requests', async (t) => {
  const f = fixture(t);
  await assert.rejects(f.request({ input: { email, project: f.site.id } }), { status: 400 });
  await assert.rejects(f.confirm({ challenge: nonce(), code: '00000000', role: 'admin' }), { status: 400 });
  await assert.rejects(f.confirm({ challenge: nonce(), code: 12345678 }), { status: 400 });
  assert.equal(f.calls.length + f.sent.length, 0);
});
