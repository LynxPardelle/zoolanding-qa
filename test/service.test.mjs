import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { assistantHttp } from '../src/assistants.mjs';
import { logsWebhook } from '../src/logs-tracking.mjs';
import { connectionTransaction, exchangeTransaction } from '../src/aws.mjs';
import { createService } from '../src/service.mjs';
import { sample, encode } from './jpeg-fixture.mjs';
import { noticeMessage } from '../src/mail.mjs';
import { keys } from '../src/alerts.mjs';
import { hash } from '../src/validation.mjs';
import {
  adminTransaction,
  portalAuthTransaction,
  boardTransaction,
  acceptTransaction,
  preferencesTransaction,
} from '../src/aws.mjs';
import { resolveProject } from '../src/catalog.mjs';
import { REGISTRY, rootPk } from '../src/landings.mjs';
import { credentials } from '../scripts/testing-access.mjs';
import { Refusal, nonce } from '../src/validation.mjs';

const origin = 'https://qa.example.invalid';
const project = 'zooberiah';
const report = {
  page: 'home',
  target: 'heroTitle',
  kind: 'change',
  impact: 'medium',
  actual: '',
  expected: 'Acortar el título en móvil.',
  width: 390,
};
const internal = { assignee: 'Equipo B', note: 'Revisión interna', evidence: 'Vista móvil verificada' };
const seconds = () => Math.floor(Date.now() / 1000);

function fixture(
  stage = 'development',
  send,
  notify,
  githubFetch = async () => assert.fail('Unexpected GitHub call'),
  readPage = async () => assert.fail('Unexpected TEST request'),
) {
  const rows = new Map();
  const counters = new Map();
  const events = [];
  const key = ({ pk, sk }) => JSON.stringify([pk, sk]);
  const password = randomUUID();
  const auth = {
    async login(name, supplied) {
      if (password === supplied) return name;
    },
  };
  const store = {
    async get(k) {
      return structuredClone(rows.get(key(k)));
    },
    async put(row) {
      rows.set(key(row), structuredClone(row));
    },
    async drop(k) {
      rows.delete(key(k));
    },
    async limit(id, max) {
      const bucket = id + ':' + Math.floor(seconds() / 60);
      const count = counters.get(bucket) ?? 0;
      if (count >= max) throw new Refusal(429, 'Límite de prueba.');
      counters.set(bucket, count + 1);
    },
    async connect(options) {
      const { TransactItems } = connectionTransaction('fixture', options);
      assert.equal(rows.get(key(options.link))?.version, options.prior);
      for (const { Put } of TransactItems) if (Put) await this.put(Put.Item);
    },
    async exchange(options) {
      const { TransactItems } = exchangeTransaction('fixture', options);
      assert.equal(rows.get(key(options.proof))?.version, options.proof.version);
      for (const { Put, Delete } of TransactItems) {
        if (Delete) await this.drop(Delete.Key);
        if (Put) await this.put(Put.Item);
      }
    },
    async preferences(options) {
      const { TransactItems } = preferencesTransaction('fixture', options);
      const checks = TransactItems.filter((x) => x.ConditionCheck);
      assert.ok(
        checks.some((x) => x.ConditionCheck.Key.sk === (options.session.connector ? 'ACCESS' : 'AUTH')),
      );
      if (options.session.connector)
        assert.ok(checks.some((x) => x.ConditionCheck.Key.sk === options.session.connector.provider));
      assert.ok(checks.some((x) => x.ConditionCheck.Key.sk === 'PILOT_WINDOW'));
      assert.ok(checks.some((x) => x.ConditionCheck.Key.sk === REGISTRY.sk));
      for (const { key: target, prior } of options.changes)
        if (rows.get(key(target))?.version !== prior)
          throw Object.assign(new Error(), { name: 'TransactionCanceledException' });
      for (const { Put, Delete } of TransactItems) {
        if (Put) rows.set(key(Put.Item), structuredClone(Put.Item));
        if (Delete) rows.delete(key(Delete.Key));
      }
      events.push(structuredClone(options.event));
    },
    async delivery(k, v, unconfirmed) {
      const item = rows.get(key(k));
      if (item?.version === v) item.unconfirmed = unconfirmed;
    },
    async accept(options) {
      const { TransactItems } = acceptTransaction('fixture', options);
      const update = TransactItems.find((item) => item.Update).Update;
      const entry = rows.get(key(update.Key));
      assert.equal(update.ExpressionAttributeValues[':max'], 5);
      assert.ok(entry.uses < 5);
      entry.uses++;
      await this.put(options.session);
      if (options.previous) await this.drop(options.previous);
    },
    async portalAuth(options) {
      const { TransactItems } = portalAuthTransaction('fixture', options);
      const saved = rows.get(key(options.proof));
      assert.ok(saved && saved.attempts === options.proof.attempts);
      assert.equal(
        TransactItems[1][options.session ? 'Delete' : 'Update'].ExpressionAttributeValues[':old'],
        saved.attempts,
      );
      if (options.session) {
        assert.equal(
          TransactItems[2].ConditionCheck.ExpressionAttributeValues[':v'],
          options.directory.version,
        );
        await this.drop(options.proof);
        await this.put(options.session);
        if (options.previous) await this.drop(options.previous);
      } else saved.attempts = options.attempts;
    },
    async manage(options) {
      const { session, grant, registry, roster, member, prior, window, event } = options;
      const { TransactItems } = adminTransaction('fixture', options);
      const active = rows.get(key(session));
      const membership = rows.get(key(grant));
      const current = member && rows.get(key(member));
      const round = roster && rows.get(key({ pk: roster.pk, sk: 'PILOT_WINDOW' }));
      if (
        !active?.manager ||
        !membership?.manageLandings ||
        !membership.active ||
        [active, membership].some(
          (r) => r.role !== 'operator' || r.ttl <= seconds() || r.grantVersion !== session.grantVersion,
        ) ||
        rows.get(key(REGISTRY))?.version !== registry.version ||
        (roster && (rows.get(key(roster))?.version ?? 0) !== roster.version - 1) ||
        (current && (current.role !== 'reporter' || current.grantVersion !== prior?.grantVersion)) ||
        (member?.active && (round?.endsAt !== window?.endsAt || round?.endsAt <= seconds()))
      ) {
        throw Object.assign(new Error(), { name: 'TransactionCanceledException' });
      }
      for (const { Put, Delete } of TransactItems) {
        if (Delete) rows.delete(key(Delete.Key));
        if (Put) rows.set(key(Put.Item), structuredClone(Put.Item));
      }
      events.push(structuredClone(event));
    },
    async save(record, session, grant, event, registryVersion, shot, tracking) {
      const membership = rows.get(key(grant));
      const active = rows.get(key(session));
      const version = rows.get(key(record))?.version ?? 0;
      const windowKey = { pk: record.pk, sk: 'PILOT_WINDOW' };
      const window = rows.get(key(windowKey));
      if (
        !membership?.active ||
        membership.role !== session.role ||
        membership.grantVersion !== session.grantVersion ||
        !active ||
        (session.portal
          ? active.address !== session.portal.address ||
            rows.get(key({ pk: active.address, sk: 'ACCESS' }))?.version !== session.portal.version
          : active.grantVersion !== session.grantVersion) ||
        membership.ttl <= seconds() ||
        active.ttl <= seconds() ||
        (registryVersion !== undefined && rows.get(key(REGISTRY))?.version !== registryVersion) ||
        (stage === 'testing' &&
          (!(record.ttl > seconds()) ||
            record.ttl !== event.ttl ||
            (version === 0 ? !!window : window?.endsAt !== record.ttl))) ||
        version !== record.version
      ) {
        throw Object.assign(new Error(), { name: 'TransactionCanceledException' });
      }
      if (session.portal) {
        const { TransactItems } = boardTransaction(
          'fixture',
          record,
          session,
          grant,
          event,
          registryVersion,
          shot,
        );
        assert.equal(TransactItems[0].ConditionCheck.ExpressionAttributeValues[':csrf'], active.csrf);
        assert.equal(TransactItems[2].ConditionCheck.ExpressionAttributeValues[':v'], session.portal.version);
      }
      if (stage === 'testing' && version === 0)
        rows.set(key(windowKey), { ...windowKey, endsAt: record.ttl });
      if (shot) {
        const tx = boardTransaction('fixture', record, session, grant, event, registryVersion, shot);
        assert.ok(tx.TransactItems.some((r) => r.Put?.Item === shot));
        rows.set(key(shot), structuredClone(shot));
      }
      if (tracking || session.watch) {
        const { TransactItems } = boardTransaction(
          'fixture',
          record,
          session,
          grant,
          event,
          registryVersion,
          shot,
          tracking,
        );
        assert.ok(TransactItems.some((item) => item.ConditionCheck?.Key.sk === 'PILOT_WINDOW'));
        assert.ok(TransactItems.some((item) => item.ConditionCheck?.Key.sk === REGISTRY.sk));
        for (const { Put, Delete } of TransactItems) {
          if (Put?.Item.sk === 'HOOK') await store.put(Put.Item);
          if (Delete?.Key.sk === 'HOOK') await store.drop(Delete.Key);
        }
      }
      rows.set(key(record), structuredClone({ ...record, version: version + 1 }));
      events.push(structuredClone(event));
    },
  };
  function grant(sub, role, id = project, ttl = seconds() + 7200) {
    const row = { pk: resolveProject(id, 'development').pk, sk: 'MEMBER#' + sub, active: true, role, ttl };
    if (stage === 'testing') row.grantVersion = randomUUID();
    rows.set(key(row), row);
    return row;
  }
  const first = grant('one', 'reporter');
  grant('two', 'reporter');
  grant('ops', 'operator');
  grant('one', 'reporter', 'example');
  grant('ops', 'operator', 'example');
  const api = createService({ store, auth, origin, stage, send, notify, githubFetch, readPage });

  async function call(name, user, input = {}, options = {}) {
    const { code = 200, headers, ...rest } = options;
    const id = user?.project ?? project;
    const read = name === 'state';
    const response = await api({
      method: read ? 'GET' : 'POST',
      path: '/api/' + name,
      raw: JSON.stringify({ project: id, ...input }),
      query: read ? 'project=' + id : '',
      cookies: user?.cookie ? [user.cookie] : [],
      headers: { origin, 'content-type': 'application/json', 'x-qa-csrf': user?.csrf, ...headers },
      source: 'local',
      ...rest,
    });
    assert.equal(response.statusCode, code, name + ' returned ' + response.statusCode);
    const value = JSON.parse(response.body);
    if (code !== 200) {
      assert.deepEqual(Object.keys(value), ['error']);
      assert.ok(!response.body.includes(password) && !response.cookies);
    }
    if (name === 'login' && code === 200) {
      const [cookie] = response.cookies;
      assert.ok(
        cookie.startsWith('__Host-qa=') &&
          cookie.includes('Path=/') &&
          cookie.includes('Secure') &&
          cookie.includes('HttpOnly') &&
          cookie.includes('SameSite=Strict'),
      );
      return { ...value, project: input.project, cookie: cookie.split(';')[0] };
    }
    if (name === 'logout' && code === 200) assert.ok(response.cookies[0].includes('Max-Age=0'));
    return value;
  }
  const login = (username, id = project, previous, code = 200) =>
    call('login', previous, { username, password, project: id }, { code });
  const post = (user, data = report, id = randomUUID(), code = 200) =>
    call('report', user, data, { headers: { 'idempotency-key': id }, code });
  const list = async (user) => (await call('state', user)).tickets;
  return { api, call, login, post, list, first, store, events, grant };
}

test('fail closed on inaccessible projects, inactive grants, missing sessions and ambiguous requests', async () => {
  const { call, login, post, first, list } = fixture();
  for (const stage of ['production', 'unknown']) {
    await fixture(stage).login('one', project, undefined, 403);
  }
  await fixture('testing').login('one', 'example', undefined, 403);
  await login('one', 'absent', undefined, 403);
  await login('two', 'example', undefined, 403);
  await call('login', null, { username: 'one', password: randomUUID() }, { code: 401 });
  await call('state', null, {}, { code: 401 });
  first.active = false;
  await login('one', project, undefined, 403);
  first.active = true;
  const user = await login('one');
  await call('state', user, {}, { cookies: [user.cookie, user.cookie], code: 401 });
  await call('state', user, {}, { query: 'project=zooberiah&project=example', code: 400 });
  await call('state', user, {}, { headers: { 'sec-fetch-site': 'cross-site' }, code: 403 });
  await call('report', user, report, { method: 'GET', code: 405 });
  await call('report', user, report, { query: 'op=submit', code: 403 });
  await call('report', user, report, { headers: { origin: 'https://other.invalid' }, code: 403 });
  await call('report', user, report, { headers: { 'x-qa-csrf': '' }, code: 403 });
  await call('report', user, report, { headers: { 'content-type': 'text/plain' }, code: 415 });
  await call('report', user, report, { raw: '{"project":"zooberiah","project":"example"}', code: 400 });
  await call('report', user, report, { raw: 'x'.repeat(12289), code: 413 });
  await call('report', user, report, { code: 400 });
  await post(user, report, '00000000-0000-0000-0000-000000000000', 400);
  await call('publish', user, {}, { code: 404 });
  await post(user, { ...report, page: 'intake', target: 'confirmed' }, undefined, 403);
  await post(user, { ...report, target: 'save' }, undefined, 400);
  await post(user, { ...report, role: 'operator' }, undefined, 400);
  assert.equal((await list(user)).length, 0);
});

test('independent sessions, login rotation, logout and revocation recheck the current membership', async () => {
  const { login, call, first, list, post } = fixture();
  const a = await login('one');
  const b = await login('one');
  assert.ok(a.csrf !== b.csrf && a.cookie !== b.cookie);
  await call('report', a, report, { headers: { 'x-qa-csrf': b.csrf }, code: 403 });
  const replacement = await login('one', project, a);
  await call('state', a, {}, { code: 401 });
  await post(replacement);
  assert.equal((await list(b)).length, 1);
  await call('logout', b);
  await call('state', b, {}, { code: 401 });
  assert.equal((await list(replacement)).length, 1);
  first.role = 'operator';
  await call('state', replacement, {}, { code: 403 });
  first.role = 'reporter';
  first.active = false;
  await post(replacement, report, undefined, 403);
  await call('state', replacement, {}, { code: 403 });
});

test('session life is capped at 30 minutes and cannot exceed membership expiry', async (t) => {
  let clock = 2_000_000_000_000;
  t.mock.method(Date, 'now', () => clock);
  const { first, login, call, post } = fixture();
  first.ttl = seconds() + 12;
  const short = await login('one');
  const normal = await login('two');
  assert.equal(short.expires, clock + 12_000);
  assert.equal(normal.expires, clock + 1_800_000);
  clock = short.expires;
  await call('state', short, {}, { code: 401 });
  await login('one', project, undefined, 403);
  clock = normal.expires;
  await post(normal, report, undefined, 401);
});

test('reporters see only their own cards, scoped retries and independent project boards', async () => {
  const { login, call, post, list, events } = fixture();
  const a = await login('one');
  const b = await login('two');
  const op = await login('ops');
  const second = await login('one', 'example');
  const otherOp = await login('ops', 'example');
  const key = randomUUID();
  const receipt = await post(a, report, key);
  assert.deepEqual(receipt, { id: 'QA-001', status: 'new' });
  assert.deepEqual(await post(a, report, key), receipt);
  assert.deepEqual(await post(a, report, key.toUpperCase()), receipt);
  await post(a, { ...report, width: 1200 }, key, 409);
  const other = await post(b, { ...report, expected: 'Cambiar el título.' }, key);
  assert.equal(other.id, 'QA-002');
  assert.deepEqual(
    (await list(a)).map((t) => t.id),
    [receipt.id],
  );
  assert.deepEqual(
    (await list(b)).map((t) => t.id),
    [other.id],
  );
  assert.equal((await list(op)).length, 2);
  await call('state', a, {}, { query: 'project=example', code: 401 });
  await post(a, { ...report, project: 'example', target: 'save' }, key, 401);
  assert.equal((await list(otherOp)).length, 0);
  await post(second, { ...report, target: 'save' }, key);
  assert.deepEqual(
    (await list(otherOp)).map((t) => t.target),
    ['save'],
  );
  assert.equal((await list(a))[0].target, report.target);
  assert.equal(events.length, 3);
});

test('operator clarifies, verifies and reopens work without exposing notes or evidence', async () => {
  const { login, call, post, list, events } = fixture();
  const a = await login('one');
  const b = await login('two');
  const op = await login('ops');
  const key = randomUUID();
  const { id } = await post(a, report, key);
  const edit = (revision, status) => ({ ...internal, id, revision, status });
  const ask = { id, revision: 2, question: '¿También en escritorio?' };
  const answer = { id, revision: 3, answer: 'Sí, en ambos tamaños.' };
  await post(op, report, undefined, 403);
  await call('update', a, edit(1, 'doing'), { code: 403 });
  await call('ask', a, ask, { code: 403 });
  await call('update', op, edit(1, 'done'), { code: 409 });
  await call('update', op, edit(1, 'doing'));
  await call('update', op, edit(1, 'doing'), { code: 409 });
  await call('ask', op, ask);
  await call('update', op, edit(3, 'doing'), { code: 409 });
  await call('answer', b, answer, { code: 403 });
  await call('answer', op, answer, { code: 403 });
  await call('answer', a, answer);
  await call('answer', a, answer, { code: 409 });
  await call('update', op, edit(4, 'doing'));
  await call('update', op, edit(5, 'verify'));
  await call('update', op, { ...edit(6, 'done'), evidence: '' }, { code: 400 });
  assert.deepEqual(await call('update', op, edit(6, 'done')), { id, status: 'done' });
  const [visible] = await list(a);
  assert.deepEqual(visible.clarifications, [{ question: ask.question, answer: answer.answer }]);
  assert.equal(visible.status, 'done');
  for (const field of Object.keys(internal)) assert.ok(!Object.hasOwn(visible, field));
  assert.equal((await list(op))[0].note, internal.note);
  assert.deepEqual(await post(a, report, key), { id, status: 'new' });
  assert.equal((await list(a))[0].revision, 7);
  await call('update', op, edit(7, 'doing'));
  assert.equal((await list(op))[0].evidence, '');
  assert.deepEqual(
    events.map((e) => e.revision),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  for (const e of events) {
    assert.deepEqual(Object.keys(e).sort(), ['action', 'actor', 'at', 'revision', 'status', 'ticket']);
    assert.ok(/^[a-f0-9]{64}$/.test(e.actor));
  }
});

test('confirmed intake is operator-only, idempotent and never routed to a reporter', async () => {
  const { login, call, list, events } = fixture();
  const a = await login('one');
  const op = await login('ops');
  const input = { ref: nonce(), summary: 'Ajustar espaciado superior.' };
  await call('import', a, input, { code: 403 });
  await call('import', op, { ...input, note: 'Raw' }, { code: 400 });
  const receipt = await call('import', op, input);
  assert.deepEqual(await call('import', op, input), receipt);
  await call('import', op, { ...input, summary: 'Otra propuesta.' }, { code: 409 });
  const [ticket] = await list(op);
  assert.equal(ticket.page, 'intake');
  assert.equal(ticket.width, null);
  assert.ok(!JSON.stringify(ticket).includes(input.ref));
  const state = await call('state', a);
  assert.equal(state.tickets.length, 0);
  assert.ok(!state.pages.some((p) => p.id === 'intake'));
  await call('ask', op, { id: ticket.id, revision: 1, question: '¿Qué tamaño?' }, { code: 409 });
  await call('answer', a, { id: ticket.id, revision: 1, answer: 'Grande.' }, { code: 403 });
  await call('update', op, { ...internal, status: 'doing', id: ticket.id, revision: 1 });
  assert.equal(events.length, 2);
});

test('rate windows cap logins per source and writes per reporter, including retries', async (t) => {
  let clock = 2_000_000_000_000;
  t.mock.method(Date, 'now', () => clock);
  const { login, post, list } = fixture();
  const a = await login('one');
  const b = await login('two');
  for (let i = 2; i < 20; i++) await login('one');
  await login('one', project, undefined, 429);
  const key = randomUUID();
  for (let i = 0; i < 45; i++) await post(a, report, key);
  await post(a, report, key, 429);
  await post(b, report, key);
  clock += 60_000;
  await login('one');
  await post(a, report, key);
  assert.equal((await list(a)).length, 1);
});

test('board capacity and serialized UTF-8 size limits leave existing records untouched', async () => {
  for (const [count, expected] of [
    [100, 429],
    [99, 409],
  ]) {
    const { store, login, post, events } = fixture();
    const user = await login('one');
    const text = count === 100 ? 'Texto' : '語'.repeat(500);
    const tickets = Array.from({ length: count }, (_, n) => ({
      ...report,
      id: 'QA-' + String(n + 1).padStart(3, '0'),
      status: 'done',
      revision: 4,
      ...internal,
      actual: text,
      expected: text,
      evidence: text,
    }));
    const k = { pk: resolveProject(project, 'development').pk, sk: 'BOARD' };
    await store.put({ ...k, tickets, version: 4, owners: {}, receipts: {} });
    await post(user, report, undefined, expected);
    assert.equal((await store.get(k)).tickets.length, count);
    assert.equal(events.length, 0);
  }
});

test('transaction conflicts and unexpected errors never leak diagnostics or partial writes', async () => {
  const { login, post, store, list, events } = fixture();
  const a = await login('one');
  const key = randomUUID();
  const save = store.save;
  store.save = async (record, session, grant, event) => {
    await store.drop(session);
    await save(record, session, grant, event);
  };
  const conflict = await post(a, report, key, 409);
  assert.doesNotMatch(conflict.error, /internal diagnostic/);
  const next = await login('one');
  store.save = async () => {
    throw new Error('internal diagnostic');
  };
  const failed = await post(next, report, key, 503);
  assert.doesNotMatch(failed.error, /internal diagnostic/);
  assert.equal(events.length, 0);
  assert.equal((await list(next)).length, 0);
  store.save = save;
  assert.equal((await post(next, report, key)).id, 'QA-001');
});

test('testing rejects unversioned grants and rotated grants never reactivate old browser sessions', async () => {
  const { login, post, call, first, list } = fixture('testing');
  delete first.grantVersion;
  await login('one', project, undefined, 403);
  for (const value of [null, 'v4', '00000000-0000-1000-8000-000000000000']) {
    first.grantVersion = value;
    await login('one', project, undefined, 403);
  }
  first.grantVersion = randomUUID();
  const old = await login('one');
  const other = await login('two');
  const operator = await login('ops');
  const one = await post(old);
  const two = await post(other);
  first.active = false;
  await call('state', old, {}, { code: 403 });
  first.grantVersion = randomUUID();
  first.active = true;
  await post(old, report, undefined, 403);
  await call('state', old, {}, { code: 403 });
  const renewed = await login('one');
  const state = await call('state', renewed);
  assert.equal(state.stage, 'testing');
  assert.deepEqual(
    state.tickets.map((t) => t.id),
    [one.id],
  );
  assert.equal(JSON.stringify(state).includes(first.grantVersion), false);
  assert.deepEqual(
    (await list(other)).map((t) => t.id),
    [two.id],
  );
  assert.equal((await list(operator)).length, 2);
  await call('ask', operator, { id: one.id, revision: 1, question: '¿Dónde?' });
  await call('answer', other, { id: one.id, revision: 2, answer: 'Aquí.' }, { code: 403 });
  await call('answer', renewed, { id: one.id, revision: 2, answer: 'En inicio.' });
  delete first.grantVersion;
  await call('state', renewed, {}, { code: 403 });
});

test('a grant rotated during a write cannot commit, including a legacy development upgrade', async () => {
  for (const stage of ['development', 'testing']) {
    const { login, post, list, first, store, events } = fixture(stage);
    const user = await login('one');
    const save = store.save;
    store.save = async (...args) => {
      first.grantVersion = randomUUID();
      return save(...args);
    };
    await post(user, report, undefined, 409);
    assert.equal(events.length, 0);
    await post(user, report, undefined, 403);
    store.save = save;
    const replacement = await login('one');
    assert.deepEqual(await list(replacement), []);
    assert.equal((await post(replacement)).id, 'QA-001');
    const saved = await store.get({ pk: first.pk, sk: 'BOARD' });
    assert.equal(Object.hasOwn(saved, 'ttl'), stage === 'testing');
    assert.equal(Object.hasOwn(events[0], 'ttl'), stage === 'testing');
  }
});

test('the first testing write fixes the 30-day deadline, even across expiry and asynchronous cleanup', async (t) => {
  let clock = 2_000_000_000_000;
  t.mock.method(Date, 'now', () => clock);
  const { login, post, call, first, grant, events, store } = fixture('testing');
  const k = { pk: first.pk, sk: 'BOARD' };
  const marker = { pk: first.pk, sk: 'PILOT_WINDOW' };
  const user = await login('one');
  assert.equal((await call('state', user)).endsAt, undefined);
  await post(user, { ...report, expected: '' }, undefined, 400);
  assert.equal(await store.get(k), undefined);
  assert.equal(await store.get(marker), undefined);
  clock += 120_000;
  const endsAt = seconds() + 30 * 86400;
  const idempotency = randomUUID();
  const { id } = await post(user, report, idempotency);
  assert.equal((await store.get(k)).ttl, endsAt);
  assert.deepEqual(await store.get(marker), { ...marker, endsAt });
  clock = (endsAt - 60) * 1000;
  grant('ops', 'operator');
  grant('one', 'reporter');
  const op = await login('ops');
  const renewed = await login('one');
  await call('update', op, { id, revision: 1, status: 'doing', ...internal });
  assert.equal((await call('state', renewed)).expires, endsAt * 1000);
  assert.equal((await call('state', renewed)).endsAt, endsAt);
  assert.equal((await store.get(k)).ttl, endsAt);
  assert.deepEqual(
    events.map((e) => e.ttl),
    [endsAt, endsAt],
  );
  clock = endsAt * 1000;
  assert.match((await call('state', op, {}, { code: 410 })).error, /Contacta al equipo/);
  await post(renewed, report, idempotency, 410);
  await store.drop(k);
  await call('state', renewed, {}, { code: 410 });
  await post(renewed, report, undefined, 410);
  assert.equal(events.length, 2);
  assert.equal(await store.get(k), undefined);
  await call('logout', renewed);
});

test('the DynamoDB transaction pins the session, grant, initial window and immutable event deadline', () => {
  const pk = 'PROJECT#demo#demo';
  const session = { pk: 'SESSION#fixture', sk: 'AUTH', role: 'operator' };
  const member = { pk, sk: 'MEMBER#fixture' };
  const board = { pk, sk: 'BOARD', version: 0 };
  const event = { ticket: 'QA-001', revision: 1 };
  const run = () => boardTransaction('fixture', board, session, member, event).TransactItems;
  const legacy = run();
  assert.equal(legacy.length, 4);
  for (const row of legacy.slice(0, 2))
    assert.match(row.ConditionCheck.ConditionExpression, /attribute_not_exists\(#g\)/);
  session.grantVersion = randomUUID();
  board.ttl = event.ttl = seconds() + 30 * 86400;
  const created = run();
  for (const row of created.slice(0, 2)) {
    assert.match(row.ConditionCheck.ConditionExpression, /#g = :grant/);
    assert.equal(row.ConditionCheck.ExpressionAttributeNames['#g'], 'grantVersion');
    assert.equal(row.ConditionCheck.ExpressionAttributeValues[':grant'], session.grantVersion);
  }
  assert.equal(created[4].Put.ConditionExpression, 'attribute_not_exists(pk)');
  assert.deepEqual(created[4].Put.Item, { pk, sk: 'PILOT_WINDOW', endsAt: board.ttl });
  board.version = 1;
  const changed = run();
  assert.match(changed[2].Put.ConditionExpression, /#t = :end AND #t > :now/);
  assert.equal(changed[3].Put.Item.ttl, board.ttl);
  assert.equal(changed[4].ConditionCheck.ExpressionAttributeValues[':end'], board.ttl);
  event.ttl++;
  assert.throws(run, { status: 410 });
  board.ttl = event.ttl = seconds();
  assert.throws(run, { status: 410 });
});

test('testing refuses a mismatched or missing project window even when the board still exists', async () => {
  const { login, post, call, first, store } = fixture('testing');
  const user = await login('one');
  await post(user);
  const marker = { pk: first.pk, sk: 'PILOT_WINDOW' };
  await store.put({ ...marker, endsAt: seconds() + 120 });
  await call('state', user, {}, { code: 410 });
  await store.drop(marker);
  await post(user, report, undefined, 410);
});

test('the service saves a monotonic counter independently of the retained tickets', async () => {
  const { login, post, first, store } = fixture();
  const user = await login('one');
  await post(user);
  const key = { pk: first.pk, sk: 'BOARD' };
  const existing = await store.get(key);
  assert.equal(existing.lastTicket, 1);
  await store.put({ ...existing, tickets: [], owners: {}, receipts: {} });
  assert.equal((await post(user)).id, 'QA-002');
  assert.equal((await store.get(key)).lastTicket, 2);
});

const landingOrigin = 'https://review.example.test';
const landing = {
  id: project,
  title: 'Ejemplo',
  domain: 'example.test',
  enabled: true,
  pages: [
    {
      id: 'home',
      title: 'Inicio',
      path: '/',
      controls: [{ id: 'heroTitle', type: 'text', label: 'Título principal' }],
    },
    { id: 'contact', title: 'Contacto', path: '/contacto', controls: [] },
  ],
  version: 1,
};
const create = { action: 'create', alias: 'Cliente-01', days: 7, version: 0 };
const config = (site) => ({ config: JSON.stringify(site) });

async function administration(send, notify, githubFetch, readPage) {
  const f = fixture('testing', send, notify, githubFetch, readPage);
  await f.store.put({ ...REGISTRY, landingOrigin, projects: [landing], version: 1 });
  const managerGrant = f.grant('admin', 'operator');
  managerGrant.manageLandings = true;
  const manager = await f.login('admin');
  const client = (access, id = project, code = 200) =>
    f.call('login', null, { project: id, ...credentials(access.code) }, { code });
  return { ...f, manager, managerGrant, client };
}

test('only an explicitly authorized testing operator can administer projects and clients', async () => {
  const { call, manager, managerGrant, login, events, first } = await administration();
  const initial = await call('state', manager);
  assert.deepEqual(initial.admin, { projects: [landing], clients: [], clientVersion: 0, landingOrigin });
  first.manageLandings = true;
  for (const user of [await login('ops'), await login('one')]) {
    assert.ok(!Object.hasOwn(await call('state', user), 'admin'));
    await call('clients', user, create, { code: 403 });
    await call('configure', user, config(landing), { code: 403 });
  }
  await call('clients', manager, create, { code: 403, headers: { 'x-qa-csrf': nonce() } });
  await call('configure', manager, config(landing), { code: 403, headers: { origin: landingOrigin } });
  await call('clients', manager, create, { code: 403, headers: { 'sec-fetch-site': 'cross-site' } });
  for (const args of [{ days: 15 }, { alias: 'no@valid.test' }, { role: 'operator' }, { days: '7' }]) {
    await call('clients', manager, { ...create, ...args }, { code: 400 });
  }
  for (const site of [
    { ...landing, extra: 'ignored' },
    { ...landing, pages: [{ ...landing.pages[0], path: '/login' }] },
    { ...landing, pages: [landing.pages[0]] },
  ])
    await call('configure', manager, config(site), { code: 400 });
  await call('configure', manager, config({ ...landing, domain: 'other.test' }), { code: 403 });
  managerGrant.manageLandings = false;
  await call('state', manager, {}, { code: 403 });
  await call('clients', manager, create, { code: 403 });
  assert.equal(events.length, 0);
  const dev = fixture();
  dev.grant('admin', 'operator').manageLandings = true;
  await dev.call('clients', await dev.login('admin'), create, { code: 403 });
});

test('client rotation invalidates prior sessions and preserves ticket ownership and private aliases', async () => {
  const { call, post, list, login, manager, client, events, store } = await administration();
  const first = await call('clients', manager, create);
  const { id } = first;
  const a = await client(first);
  assert.equal(a.role, 'reporter');
  await login(id, project, undefined, 403);
  await call('clients', a, { action: 'revoke', id, version: 1 }, { code: 403 });
  await call('clients', manager, create, { code: 409 });
  await call('clients', manager, { ...create, alias: 'cliente-01', version: 1 }, { code: 409 });
  const second = await call('clients', manager, { ...create, alias: 'cliente-02', version: 1 });
  const b = await client(second);
  const one = await post(a);
  const two = await post(b);
  await call('ask', manager, { id: one.id, revision: 1, question: '¿Qué texto prefieres?' });
  const state = await call('state', manager);
  assert.deepEqual(state.admin.clients, [
    { id, alias: 'cliente-01', expires: first.expires, active: true },
    { id: second.id, alias: 'cliente-02', expires: second.expires, active: true },
  ]);
  assert.equal(state.admin.clientVersion, 2);
  for (const [ticket, alias] of [
    [one, 'cliente-01'],
    [two, 'cliente-02'],
  ]) {
    assert.equal(state.tickets.find((t) => t.id === ticket.id).clientAlias, alias);
  }
  for (const user of [a, b, await login('ops')]) {
    const publicState = await call('state', user);
    assert.ok(!Object.hasOwn(publicState, 'admin'));
    assert.ok(!JSON.stringify(publicState).includes('cliente-'));
  }
  const roster = await store.get({ pk: rootPk, sk: 'ROSTER' });
  assert.ok(!JSON.stringify([state, roster, events]).includes(first.code));
  assert.doesNotMatch(JSON.stringify([state, events]), /"digest"|"grantVersion"|"sub"/);
  const renew = { action: 'renew', id, days: 2, version: 2 };
  const replacement = await call('clients', manager, renew);
  assert.equal(replacement.id, id);
  await client(first, project, 401);
  await call('state', a, {}, { code: 403 });
  const renewed = await client(replacement);
  assert.deepEqual(
    (await list(renewed)).map((t) => t.id),
    [one.id],
  );
  await call('answer', renewed, { id: one.id, revision: 2, answer: 'Título corto.' });
  const revoked = await call('clients', manager, { action: 'revoke', id, version: 3 });
  assert.ok(!Object.hasOwn(revoked, 'code'));
  assert.equal((await call('state', manager)).admin.clients[0].active, false);
  await client(replacement, project, 401);
  await post(renewed, report, undefined, 403);
  const reactivated = await client(await call('clients', manager, { ...renew, version: 4 }));
  await call('state', renewed, {}, { code: 403 });
  const history = await list(reactivated);
  assert.equal(history.length, 1);
  assert.equal(history[0].clarifications[0].answer, 'Título corto.');
  assert.deepEqual(
    (await list(b)).map((t) => t.id),
    [two.id],
  );
  assert.deepEqual(
    events.filter((e) => e.client === id).map((e) => e.action),
    ['create', 'renew', 'revoke', 'renew'],
  );
});

test('new landing has its own accounts and board, and a pause blocks new and existing client access', async () => {
  const { call, manager, login, client, post, list } = await administration();
  const first = await call('clients', manager, create);
  const other = { ...landing, domain: 'other.test', id: '', version: 0 };
  const { project: id } = await call('configure', manager, config(other));
  assert.match(id, /^site-/);
  await call('configure', manager, config(other), { code: 409 });
  const admin = { ...manager, project: id };
  const state = await call('state', admin);
  assert.deepEqual(state.admin.clients, []);
  assert.equal(state.admin.projects.length, 2);
  const access = await call('clients', admin, create);
  const user = await client(access, id);
  await client(first, id, 401);
  await client(access, project, 401);
  await call('state', { ...user, project }, {}, { code: 401 });
  await call('state', { ...(await login('ops')), project: id }, {}, { code: 401 });
  await call('clients', admin, { action: 'revoke', id: first.id, version: 1 }, { code: 404 });
  await post(user);
  assert.equal((await list(admin)).length, 1);
  assert.deepEqual(await list(manager), []);
  const paused = { ...other, id, version: 1, enabled: false };
  await call('configure', manager, config(paused), { code: 403 });
  await call('configure', admin, config(paused));
  await call('configure', admin, config(paused), { code: 409 });
  await client(access, id, 403);
  await call('state', user, {}, { code: 403 });
  await post(user, report, undefined, 403);
  await call('clients', admin, { ...create, alias: 'other', version: 1 }, { code: 409 });
  await call('clients', admin, { action: 'renew', id: access.id, days: 2, version: 1 }, { code: 409 });
  await call('clients', admin, { action: 'revoke', id: access.id, version: 1 });
  await post(await client(first));
  assert.equal((await list(admin)).length, 1);
  await call('configure', admin, config({ ...paused, enabled: true, version: 2 }));
  await client(access, id, 401);
  const next = await call('clients', admin, { action: 'renew', id: access.id, days: 2, version: 2 });
  assert.equal((await list(await client(next, id))).length, 1);
  await call('state', user, {}, { code: 403 });
});

test('public context is limited to a credential-free CORS request from the registered preview origin', async () => {
  const { api, manager, call, store } = await administration();
  const headers = { origin: landingOrigin, 'sec-fetch-site': 'cross-site' };
  const query = 'domain=example.test&path=%2F';
  const context = (options = {}) => api({ method: 'GET', path: '/api/landing', headers, query, ...options });
  await call('clients', manager, create);
  const response = await context();
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.headers, { 'access-control-allow-origin': landingOrigin, vary: 'Origin' });
  assert.deepEqual(JSON.parse(response.body), {
    project,
    domain: landing.domain,
    page: landing.pages[0],
    pages: landing.pages.map(({ id, title, path }) => ({ id, title, path })),
  });
  for (const options of [
    { headers: {} },
    { headers: { origin: landingOrigin + '.other.test' } },
    { headers: { ...headers, authorization: nonce() } },
    { cookies: [manager.cookie] },
  ]) {
    const refused = await context(options);
    assert.equal(refused.statusCode, 403);
    assert.ok(!refused.headers?.['access-control-allow-origin']);
  }
  for (const bad of [query + '&debug=1', 'domain=other.test&path=/', 'domain=example.test&path=/account']) {
    assert.equal((await context({ query: bad })).statusCode, 404);
  }
  const privateState = await api({
    method: 'GET',
    path: '/api/state',
    headers,
    query: 'project=' + project,
    cookies: [manager.cookie],
  });
  assert.equal(privateState.statusCode, 403);
  assert.ok(!privateState.headers?.['access-control-allow-origin']);
  await store.put({ pk: rootPk, sk: 'PILOT_WINDOW', endsAt: seconds() });
  assert.equal((await context()).statusCode, 404);
  await store.drop({ pk: rootPk, sk: 'PILOT_WINDOW' });
  await call('configure', manager, config({ ...landing, enabled: false }));
  assert.equal((await context()).statusCode, 404);
});

test('manager edits fail atomically on a concurrent change and issue no code or partial grants', async () => {
  const { manager, managerGrant, call, events, store } = await administration();
  const manage = store.manage;
  let target;
  store.manage = async (options) => {
    target = { pk: options.member.pk, sk: options.member.sk };
    managerGrant.manageLandings = false;
    return manage(options);
  };
  await call('clients', manager, create, { code: 409 });
  assert.equal(await store.get(target), undefined);
  assert.equal(await store.get({ pk: rootPk, sk: 'ROSTER' }), undefined);
  assert.equal(events.length, 0);
});

test('access cannot outlive the testing window, and administrators can revoke but cannot reopen an expired round', async (t) => {
  let clock = 2_000_000_000_000;
  t.mock.method(Date, 'now', () => clock);
  const { manager, call, post, login, store } = await administration();
  await post(await login('one'));
  const end = seconds() + 60;
  const board = await store.get({ pk: rootPk, sk: 'BOARD' });
  await store.put({ ...board, ttl: end });
  await store.put({ pk: rootPk, sk: 'PILOT_WINDOW', endsAt: end });
  const access = await call('clients', manager, create);
  assert.equal(access.expires, end);
  clock = end * 1000;
  const state = await call('state', manager);
  assert.equal(state.admin.endsAt, end);
  assert.deepEqual(state.tickets, []);
  await call('clients', manager, { action: 'renew', id: access.id, days: 2, version: 1 }, { code: 410 });
  await call('clients', manager, { action: 'revoke', id: access.id, version: 1 });
});

async function invitations() {
  const mails = [];
  const f = await administration(async (mail) => {
    if (f.fail) throw Error();
    mails.push(mail);
  });
  const { store, manager, call, api } = f;
  const access = await call('clients', manager, create);
  const args = { page: 'contact', version: 1, id: access.id, email: 'recipient@example.invalid' };
  const send = (edits = {}, code = 200, user = manager) =>
    call('invite', user, { ...args, ...edits }, { code });
  await send({}, 503);
  const catalog = await store.get(REGISTRY);
  await store.put({ ...catalog, invitations: true, version: 2 });
  const open = async (index = 0, code = 200, headers = {}, previous) => {
    const entry = new URL(mails[index].url).hash.slice(1);
    const response = await api({
      method: 'POST',
      path: '/api/open-invite',
      raw: JSON.stringify({ entry }),
      source: 'local',
      cookies: previous ? [previous.cookie] : [],
      headers: { origin, 'content-type': 'application/json', ...headers },
    });
    assert.equal(response.statusCode, code);
    assert.ok(!response.body.includes(entry));
    if (code !== 200) {
      assert.ok(!response.cookies);
      return;
    }
    assert.deepEqual(JSON.parse(response.body), {
      target: landingOrigin + '/contacto?draftDomain=example.test&qa=send',
    });
    const cookie = response.cookies[0].split(';')[0];
    const state = await call('state', { cookie });
    assert.equal(state.role, 'reporter');
    assert.ok(!state.admin && state.expires <= Date.now() + 1800000);
    return { cookie, csrf: state.csrf };
  };
  return Object.assign(f, { send, open, args, mails, access });
}

test('manager only, current roster, no email or private link in audit, explicit same-origin five-use opening', async () => {
  const { call, manager, send, open, mails, events, login, post, list, client, access, args } =
    await invitations();
  assert.equal((await call('state', manager)).admin.invitations, true);
  await send({}, 403, await login('ops'));
  await send({}, 403, await client(access));
  await send({ version: 2 }, 409);
  await send({ page: 'unknown' }, 400);
  await send({ id: randomUUID() }, 409);
  await send({ email: 'a@example.invalid\nBcc:other' }, 400);
  await send({ extra: 'test' }, 400);
  assert.equal(mails.length, 0);
  const data = await send();
  assert.deepEqual(Object.keys(data).sort(), ['expires', 'ok']);
  assert.ok(data.expires <= seconds() + 86400 && data.expires > seconds() + 86350);
  const entry = new URL(mails[0].url).hash.slice(1);
  assert.ok(![entry, args.email, access.code].some((value) => JSON.stringify(events).includes(value)));
  await open(0, 403, { origin: 'https://other.invalid' });
  const user = await open();
  await post(user, { ...report, expected: 'contenido ' + entry }, randomUUID(), 400);
  const ticket = await post(user);
  assert.equal((await list(await client(access)))[0].id, ticket.id);
  for (let n = 1; n < 5; n++) await open();
  await open(0, 403);
  assert.equal((await list(user)).length, 1);
});

test('a replacement invalidates earlier invitations and sessions, rotation invalidates both and preserves code independence', async () => {
  const { send, open, call, manager, args, access, client } = await invitations();
  await send();
  const user = await open();
  await send();
  await send({}, 429);
  await open(0, 403);
  await call('state', user, {}, { code: 403 });
  const next = await open(1);
  await client(access);
  await call('clients', manager, { action: 'renew', id: args.id, version: 1, days: 1 });
  await open(1, 403);
  await call('state', next, {}, { code: 403 });
});

test('provider failure preserves previous link, explicit revocation invalidates it', async () => {
  const f = await invitations();
  await f.send();
  f.fail = true;
  await f.send({}, 502);
  const user = await f.open();
  await f.call('clients', f.manager, { action: 'revoke', id: f.args.id, version: 1 });
  await f.open(0, 403);
  await f.call('state', user, {}, { code: 403 });
});

test('pausing a landing blocks use, session replacement deletes previous login, and the deadline bounds access', async () => {
  const { send, store, call, manager, first, open, client, access, post } = await invitations();
  await post(await client(access));
  const board = await store.get({ pk: first.pk, sk: 'BOARD' });
  const endsAt = seconds() + 900;
  await store.put({ ...board, ttl: endsAt });
  await store.put({ pk: first.pk, sk: 'PILOT_WINDOW', endsAt });
  assert.equal((await send()).expires, endsAt);
  const original = await client(access);
  const invited = await open(0, 200, {}, original);
  await call('state', original, {}, { code: 401 });
  assert.ok((await call('state', invited)).expires <= endsAt * 1000);
  await call('configure', manager, config({ ...landing, enabled: false }));
  await open(0, 403);
  await send({}, 409);
  await call('state', invited, {}, { code: 403 });
});

async function followup(send = async () => {}, readPage) {
  const sent = [];
  const f = await administration(
    send,
    async (input) => {
      if (f.fail) throw Error();
      noticeMessage('https://qa-test.example.test', input);
      sent.push(input);
    },
    undefined,
    readPage,
  );
  const { store, login, call, manager } = f;
  const reporter = await login('one');
  const edit = (user, action, input = {}, code = 200) => call('alerts', user, { action, ...input }, { code });
  await edit(reporter, 'request', { email: 'test@example.test' }, 403);
  await store.put({ ...(await store.get(REGISTRY)), followup: true, invitations: true, version: 2 });
  const activate = async (user) => {
    await edit(user, 'request', { email: (user === manager ? 'team' : 'client') + '@example.test' });
    const proof = sent.at(-1);
    assert.equal(proof.kind, 'verify');
    await edit(user, 'confirm', { code: proof.code });
    assert.ok((await call('state', user)).alerts.active);
  };
  return Object.assign(f, { sent, edit, reporter, activate });
}

test('an optional screenshot is scoped, metadata-free, outside the board and saved with the receipt and deadline', async () => {
  const { call, login, reporter, post, manager, store, first, events } = await followup();
  const screenshot = encode(sample());
  const data = { ...report, screenshot },
    key = randomUUID();
  const { id } = await post(reporter, data, key);
  assert.equal((await post(reporter, data, key)).id, id);
  await post(reporter, report, key, 409);
  await post(reporter, { ...report, screenshot: 'bad' }, undefined, 400);
  await post(reporter, { ...report, screenshot: 'a'.repeat(340000) }, undefined, 413);
  const publicView = await call('state', reporter);
  assert.ok(publicView.screenshots && publicView.tickets[0].hasScreenshot);
  for (const user of [reporter, manager, await login('ops')]) {
    assert.ok((await call('screenshot', user, { id })).screenshot === screenshot);
  }
  const second = await login('two');
  await call('screenshot', second, { id }, { code: 404 });
  await call('screenshot', manager, { id, owner: 'fake' }, { code: 400 });
  assert.equal((await call('state', second)).tickets.length, 0);
  const board = await store.get({ pk: first.pk, sk: 'BOARD' });
  const shot = await store.get({ pk: first.pk, sk: 'SHOT#' + id });
  assert.ok(shot.bytes instanceof Uint8Array && shot.ttl === board.ttl);
  assert.ok(!JSON.stringify([publicView, events, board]).includes(screenshot));
  await store.put({ ...shot, ttl: seconds() - 1 });
  await call('screenshot', reporter, { id }, { code: 404 });
});

test('only confirmed per-project inboxes receive content-free alerts, never duplicates, imports or notes', async () => {
  const { call, reporter, post, manager, activate, sent, events, edit, login } = await followup();
  await activate(reporter);
  await activate(manager);
  const user = await login('two');
  await activate(user);
  const other = await post(user);
  const key = randomUUID();
  const { id } = await post(reporter, report, key);
  await post(reporter, report, key);
  const update = { id, revision: 1, status: 'new', ...internal };
  await call('update', manager, update);
  await call('ask', manager, { id, revision: 2, question: '¿Qué botón?' });
  await call('answer', reporter, { id, revision: 3, answer: 'El de servicios.' });
  await call('update', manager, { ...update, revision: 4, status: 'doing' });
  await call('import', manager, { ref: nonce(), summary: 'Solicitud de ensayo' });
  const notices = sent.filter((m) => m.kind !== 'verify');
  assert.ok(notices.some((m) => m.id === other.id));
  assert.deepEqual(
    notices.filter((m) => m.id === id).map((x) => [x.kind, x.scope]),
    [
      ['report', 'team'],
      ['receipt', 'client'],
      ['ask', 'client'],
      ['answer', 'team'],
      ['status', 'client'],
    ],
  );
  assert.equal(notices.length, 7);
  for (const msg of notices) {
    const content = JSON.stringify(noticeMessage('https://qa-test.example.test', msg).Content);
    assert.ok(content.includes('#ticket=' + msg.id));
    for (const secret of [internal.note, report.expected, '¿Qué botón?', 'El de servicios.', msg.email])
      assert.ok(!content.includes(secret));
  }
  const state = await call('state', manager);
  assert.ok(!JSON.stringify([events, state]).includes('@example.test'));
  await edit(manager, 'disable');
  await edit(reporter, 'disable');
  await post(reporter);
  assert.equal(sent.length, 10);
});

test('proof is grant-specific, one-time, bounded and cannot be used by a different member or operator', async () => {
  const { edit, manager, call, reporter, login, sent, first, store } = await followup();
  const address = { email: 'test@example.test' };
  await edit(await login('ops'), 'request', address, 403);
  await edit(reporter, 'request', { email: 'not-an-address' }, 400);
  await edit(reporter, 'request', address);
  const code = sent.at(-1).code;
  await edit(manager, 'confirm', { code }, 409);
  await edit(await login('two'), 'confirm', { code }, 409);
  const invalid = code === '00000000' ? '00000001' : '00000000';
  for (let n = 0; n < 5; n++) await edit(reporter, 'confirm', { code: invalid }, n === 4 ? 409 : 400);
  await edit(reporter, 'confirm', { code }, 409);
  await edit(reporter, 'request', address);
  const valid = { code: sent.at(-1).code };
  await edit(reporter, 'confirm', valid);
  await edit(reporter, 'confirm', valid, 409);
  await edit(reporter, 'request', address, 429);
  const [key] = keys(first.pk, hash(first.pk + '#one'));
  const active = await store.get(key);
  assert.equal(active.ttl, first.ttl);
  first.grantVersion = randomUUID();
  assert.equal((await call('state', await login('one'))).alerts.active, false);
});

test('failed mail does not discard a report or send twice on retry, and expired proofs fail closed', async () => {
  const f = await followup();
  const { activate, manager, reporter, call, edit, post, store, first, sent } = f;
  await activate(manager);
  await edit(reporter, 'request', { email: 'client@example.test' });
  const [, key] = keys(first.pk, hash(first.pk + '#one'));
  const proof = await store.get(key);
  await store.put({ ...proof, ttl: seconds() - 1 });
  await edit(reporter, 'confirm', { code: sent.at(-1).code }, 409);
  f.fail = true;
  const nonceId = randomUUID();
  const { id } = await post(reporter, report, nonceId);
  assert.ok((await call('state', manager)).alerts.unconfirmed);
  f.fail = false;
  await post(reporter, report, nonceId);
  assert.equal(sent.length, 2);
  assert.notEqual((await post(reporter)).id, id);
  assert.equal(sent.length, 3);
  assert.ok(!(await call('state', manager)).alerts.unconfirmed);
});

const opening = { action: 'open', version: 0, name: 'Ajustes de portada', release: 'v2' };
const proposal = 'Ajustamos el título para pantallas pequeñas.';

async function enableRounds(store, roundsEnabled = true) {
  const registry = await store.get(REGISTRY);
  await store.put({ ...registry, roundsEnabled, version: registry.version + 1 });
}

async function propose(call, operator, id) {
  await call('update', operator, { ...internal, id, revision: 1, status: 'doing' });
  await call('update', operator, { ...internal, id, revision: 2, status: 'verify' });
  await call('update', operator, { ...internal, id, revision: 3, status: 'awaiting', summary: proposal });
}

test('only a fresh human TEST check can request one review of this published route', async () => {
  let release = 'demo-a';
  const f = await followup(undefined, async ({ domain, path }) => {
    assert.equal(domain, landing.domain);
    assert.equal(path, '/');
    return { version: release, rendered: true };
  });
  const { manager, reporter, store, post, call, list, sent, events, activate, login } = f;
  await enableRounds(store);
  await store.put({
    ...(await store.get(REGISTRY)),
    landingOrigin: 'https://test.example.test',
    runtimeBase: 'demo',
  });
  await activate(reporter);
  const { id } = await post(reporter);
  await call('update', manager, { ...internal, id, status: 'doing', revision: 1 });
  await call('update', manager, { ...internal, id, status: 'verify', revision: 2 });
  const key = { id, revision: 3, workVersion: 0 };
  assert.equal((await list(manager))[0].testingCheck, true);
  assert.equal((await list(reporter))[0].testingCheck, undefined);
  const previous = sent.length;
  const request = { ...key, ...internal, status: 'awaiting', summary: proposal };
  await call('testing-check', reporter, key, { code: 403 });
  await call('testing-check', manager, { ...key, path: '/' }, { code: 400 });
  await call('testing-check', manager, { ...key, workVersion: 1 }, { code: 409 });
  await call('testing-check', manager, { ...key, revision: 2 }, { code: 409 });
  await call('update', manager, request, { code: 409 });
  const check = await call('testing-check', manager, key);
  assert.deepEqual(Object.keys(check).sort(), ['checkedAt', 'kind', 'stamp']);
  assert.equal(check.kind, 'published');
  const proof = { ...request, testingStamp: check.stamp, reviewed: 'yes' };
  await call('update', manager, { ...proof, reviewed: 'no' }, { code: 409 });
  await call('update', await login('admin'), proof, { code: 409 });
  release = 'demo-b';
  await call('update', manager, proof, { code: 409 });
  assert.equal(sent.length, previous);
  const retry = { ...proof, testingStamp: (await call('testing-check', manager, key)).stamp };
  assert.equal((await call('update', manager, retry)).delivery, 'sent');
  await call('update', manager, retry, { code: 409 });
  assert.equal(sent.length, previous + 1);
  assert.equal(sent.at(-1).status, 'awaiting');
  assert.equal(events.at(-1).testingKind, 'published');
  assert.ok(!JSON.stringify([events, await list(reporter)]).includes(retry.testingStamp));
  await call('decision', reporter, { id, decision: 'approve', revision: 4 });
  assert.equal((await list(manager))[0].status, 'done');
});

test('review delivery distinguishes opt-out and an ambiguous mail result after the commit', async () => {
  for (const verified of [false, true]) {
    const f = await followup();
    await enableRounds(f.store);
    if (verified) await f.activate(f.reporter);
    const { id } = await f.post(f.reporter);
    await f.call('update', f.manager, { ...internal, id, status: 'doing', revision: 1 });
    await f.call('update', f.manager, { ...internal, id, status: 'verify', revision: 2 });
    f.fail = true;
    const result = await f.call('update', f.manager, {
      ...internal,
      id,
      status: 'awaiting',
      revision: 3,
      summary: proposal,
    });
    assert.equal(result.delivery, verified ? 'unconfirmed' : 'skipped');
    assert.equal((await f.list(f.reporter))[0].status, 'awaiting');
  }
});

test('rounds are opt-in for testing, preserve legacy and imported reports, and protect ungrouped reviews', async () => {
  const { manager, reporter, call, list, post, store } = await followup();
  assert.equal((await call('state', manager)).rounds, undefined);
  await call('rounds', manager, opening, { code: 403 });
  await post(reporter, { ...report, roundId: 0 }, undefined, 400);
  const legacy = await post(reporter);
  await enableRounds(store);
  const ungrouped = await post(reporter);
  const imported = await call('import', manager, { ref: nonce(), summary: 'Cambio del menú' });
  await enableRounds(store, false);
  const [old, current, external] = await list(manager);
  assert.equal(old.roundId, undefined);
  assert.equal(external.roundId, undefined);
  assert.equal(current.roundId, 0);
  assert.deepEqual(current.decisions, []);
  assert.equal((await list(reporter)).length, 2);
  for (const { id } of [legacy, imported]) {
    await call('update', manager, { ...internal, id, revision: 1, status: 'doing' });
    await call('update', manager, { ...internal, id, revision: 2, status: 'verify' });
    await call('update', manager, { ...internal, id, revision: 3, status: 'done' });
  }
  await propose(call, manager, ungrouped.id);
  const { id } = ungrouped;
  await call('decision', reporter, { id, revision: 4, decision: 'approve' });
  assert.equal((await list(reporter))[1].status, 'done');
  await call('update', manager, { ...internal, id, revision: 5, status: 'doing' });
  await call('update', manager, { ...internal, id, revision: 6, status: 'verify' });
  await call('update', manager, { ...internal, id, revision: 7, status: 'done' }, { code: 409 });
  assert.equal((await list(reporter))[1].decisions[0].revision, 4);
});

test('a manager opens, pauses, resumes and closes one reviewed round with immutable deadlines and private notifications', async () => {
  const { login, manager, reporter, call, list, post, store, first, activate, events, sent } =
    await followup();
  await enableRounds(store);
  await activate(manager);
  await activate(reporter);
  const operator = await login('ops');
  const other = await login('two');
  const initial = events.length;
  const control = (action, version, code = 200) =>
    call('rounds', manager, { action, version, id: 1 }, { code });
  for (const user of [operator, reporter]) {
    assert.equal((await call('state', user)).rounds.manage, false);
    await call('rounds', user, opening, { code: 403 });
  }
  await call('rounds', manager, opening, { code: 403, headers: { 'x-qa-csrf': nonce() } });
  await call('rounds', manager, { ...opening, name: 'https://example.invalid' }, { code: 400 });
  await call('rounds', manager, opening);
  const windowKey = { pk: first.pk, sk: 'PILOT_WINDOW' };
  const { endsAt } = await store.get(windowKey);
  const started = await call('state', manager);
  assert.equal(started.rounds.manage, true);
  assert.equal(started.rounds.items[0].phase, 'open');
  assert.equal(started.endsAt, endsAt);
  assert.equal(started.reviewSite, undefined);
  assert.deepEqual((await call('state', reporter)).reviewSite, {
    domain: landing.domain,
    origin: landingOrigin,
  });
  await call('rounds', manager, opening, { code: 409 });
  await control('close', 1, 409);
  await post(reporter, report, undefined, 409);
  await post(reporter, { ...report, roundId: 0 }, undefined, 409);
  const screenshot = encode(sample());
  const data = { ...report, roundId: 1, screenshot };
  const key = randomUUID();
  const receipt = await post(reporter, data, key);
  const { id } = receipt;
  await control('review', 1);
  await post(reporter, data, undefined, 409);
  assert.deepEqual(await post(reporter, data, key), receipt);
  await post(reporter, { ...data, roundId: 2 }, key, 409);
  await control('resume', 1, 409);
  await control('resume', 2);
  assert.equal((await call('state', reporter)).rounds.items[0].phase, 'open');
  await control('review', 3);
  await control('close', 4, 409);
  await propose(call, operator, id);
  const [pending] = await list(reporter);
  assert.equal(pending.hasScreenshot, true);
  assert.equal(pending.summary, proposal);
  assert.equal(pending.roundId, 1);
  for (const field of Object.keys(internal)) assert.equal(pending[field], undefined);
  assert.deepEqual(await list(other), []);
  const approve = { id, revision: 4, decision: 'approve' };
  for (const who of [operator, manager, other]) await call('decision', who, approve, { code: 403 });
  await call('decision', reporter, approve, { code: 403, headers: { origin: landingOrigin } });
  await call('decision', reporter, { ...approve, decision: 'changes' }, { code: 400 });
  await control('close', 4, 409);
  const comment = 'Falta ajustar el margen izquierdo.';
  await call('decision', reporter, { ...approve, decision: 'changes', comment });
  assert.equal((await list(operator))[0].evidence, '');
  await control('close', 4, 409);
  await call('update', operator, { ...internal, id, revision: 5, status: 'verify' });
  const summary = 'Ajustamos el margen.';
  await call('update', operator, { ...internal, id, revision: 6, status: 'awaiting', summary });
  await call('decision', reporter, approve, { code: 409 });
  const decision = { ...approve, revision: 7 };
  assert.deepEqual(await call('decision', reporter, decision), { id, status: 'done' });
  await call('decision', reporter, decision, { code: 409 });
  await control('close', 4);
  await control('resume', 5, 409);
  await call('update', manager, { ...internal, id, revision: 8, status: 'doing' }, { code: 409 });
  await call('ask', operator, { id, revision: 8, question: '¿Algo más?' }, { code: 409 });
  assert.deepEqual(await post(reporter, data, key), receipt);
  await post(reporter, data, undefined, 409);
  await call('rounds', manager, { ...opening, name: 'Segunda revisión', version: 5 });
  assert.deepEqual(
    (await call('state', other)).rounds.items.map((r) => r.id),
    [2],
  );
  const state = await call('state', reporter);
  assert.deepEqual(
    state.rounds.items.map((r) => r.phase),
    ['closed', 'open'],
  );
  assert.deepEqual(
    state.tickets[0].decisions.map((d) => [d.revision, d.decision]),
    [
      [4, 'changes'],
      [7, 'approve'],
    ],
  );
  assert.equal(state.endsAt, endsAt);
  assert.equal((await store.get(windowKey)).endsAt, endsAt);
  const audit = events.slice(initial);
  assert.ok(audit.every((e) => e.ttl === endsAt));
  assert.deepEqual(
    audit.filter((e) => e.action === 'rounds').map((e) => [e.revision, e.status]),
    [
      [1, 'open'],
      [2, 'review'],
      [3, 'open'],
      [4, 'review'],
      [5, 'closed'],
      [6, 'open'],
    ],
  );
  assert.deepEqual(
    audit.filter((e) => e.ticket === id).map((e) => [e.action, e.revision, e.status]),
    [
      ['report', 1, 'new'],
      ['update', 2, 'doing'],
      ['update', 3, 'verify'],
      ['update', 4, 'awaiting'],
      ['decision', 5, 'doing'],
      ['update', 6, 'verify'],
      ['update', 7, 'awaiting'],
      ['decision', 8, 'done'],
    ],
  );
  const notices = sent.filter((m) => m.kind !== 'verify');
  assert.deepEqual(
    notices.map((m) => [m.scope, m.kind, m.status]),
    [
      ['team', 'report', 'new'],
      ['client', 'receipt', 'new'],
      ['client', 'status', 'doing'],
      ['client', 'status', 'verify'],
      ['client', 'status', 'awaiting'],
      ['team', 'changes', 'doing'],
      ['client', 'status', 'verify'],
      ['client', 'status', 'awaiting'],
      ['team', 'approved', 'done'],
    ],
  );
  for (const msg of notices) {
    const text = noticeMessage('https://qa-test.example.test', msg).Content;
    const page = msg.scope === 'team' ? '/board' : '/report';
    assert.ok(text.Simple.Body.Text.Data.includes(page + '?project=' + project + '#ticket=' + id));
    const rendered = JSON.stringify([text, audit]);
    for (const value of [
      proposal,
      comment,
      summary,
      screenshot,
      msg.email,
      ...Object.values(internal),
      report.expected,
      opening.name,
    ])
      assert.ok(!rendered.includes(value));
  }
});

test('rotating a grant during approval leaves the proposal pending, with no event or notification', async () => {
  const { manager, reporter, call, list, login, post, store, first, activate, sent, events } =
    await followup();
  await enableRounds(store);
  await activate(manager);
  const { id } = await post(reporter, { ...report, roundId: 0 });
  await propose(call, manager, id);
  const approve = { id, revision: 4, decision: 'approve' };
  const previous = [events.length, sent.length];
  const save = store.save;
  store.save = async (...args) => {
    first.grantVersion = randomUUID();
    return save(...args);
  };
  await call('decision', reporter, approve, { code: 409 });
  store.save = save;
  await call('decision', reporter, approve, { code: 403 });
  assert.deepEqual([events.length, sent.length], previous);
  assert.equal((await list(manager))[0].status, 'awaiting');
  await call('decision', await login('one'), approve);
  assert.equal(sent.at(-1).kind, 'approved');
  assert.equal((await list(manager))[0].status, 'done');
});

test('a concurrent reopening wins over a stale close and expiry cannot start a replacement window', async (t) => {
  let clock = 2_000_000_000_000;
  t.mock.method(Date, 'now', () => clock);
  const { manager, reporter, call, post, store, first, events, login, grant } = await followup();
  await enableRounds(store);
  await call('rounds', manager, opening);
  const key = { pk: first.pk, sk: 'BOARD' };
  const marker = { pk: first.pk, sk: 'PILOT_WINDOW' };
  const endsAt = seconds() + 30 * 86400;
  assert.equal((await store.get(marker)).endsAt, endsAt);
  clock += 300_000;
  const { id } = await post(reporter, { ...report, roundId: 1 });
  await call('rounds', manager, { action: 'review', version: 1, id: 1 });
  await propose(call, manager, id);
  await call('decision', reporter, { id, revision: 4, decision: 'approve' });
  const save = store.save;
  store.save = async (...args) => {
    store.save = save;
    await call('update', manager, { ...internal, id, revision: 5, status: 'doing' });
    return save(...args);
  };
  const close = { action: 'close', version: 2, id: 1 };
  await call('rounds', manager, close, { code: 409 });
  await call('rounds', manager, close, { code: 409 });
  const current = await store.get(key);
  assert.equal(current.rounds.items[0].phase, 'review');
  assert.equal(current.tickets[0].status, 'doing');
  assert.equal(current.ttl, endsAt);
  assert.ok(events.every((e) => e.ttl === endsAt && e.status !== 'closed'));
  const count = events.length;
  clock = endsAt * 1000;
  grant('admin', 'operator').manageLandings = true;
  const renewed = await login('admin');
  assert.equal((await call('state', renewed)).rounds.manage, false);
  await call('rounds', renewed, close, { code: 410 });
  await store.drop(key);
  await call('rounds', renewed, opening, { code: 410 });
  assert.equal(await store.get(key), undefined);
  assert.equal((await store.get(marker)).endsAt, endsAt);
  assert.equal(events.length, count);
});

test('pending reviews reserve room for a maximum-length UTF-8 reply before the board reaches its limit', async () => {
  const { manager, reporter, call, post, store, first, events } = await followup();
  await enableRounds(store);
  const { id } = await post(reporter);
  await call('update', manager, { ...internal, id, revision: 1, status: 'doing' });
  await call('update', manager, { ...internal, id, revision: 2, status: 'verify' });
  const key = { pk: first.pk, sk: 'BOARD' };
  const verified = { ...(await store.get(key)), padding: '' };
  const remaining = 330000 - Buffer.byteLength(JSON.stringify(verified));
  const reserve = (bytes) => store.put({ ...verified, padding: 'x'.repeat(remaining - bytes) });
  const request = { ...internal, id, revision: 3, status: 'awaiting', summary: proposal };
  await reserve(1200);
  await call('update', manager, request, { code: 409 });
  assert.equal((await store.get(key)).tickets[0].status, 'verify');
  await reserve(2000);
  await call('update', manager, request);
  await post(reporter, report, undefined, 409);
  const comment = '語'.repeat(500);
  await call('decision', reporter, { id, revision: 4, decision: 'approve', comment });
  const committed = await store.get(key);
  assert.equal(committed.tickets[0].decisions[0].comment, comment);
  assert.equal(committed.tickets.length, 1);
  assert.equal(events.length, 5);
});

const readOverview = (call, user, options = {}) =>
  call(
    'overview',
    user,
    {},
    {
      method: 'GET',
      query: 'project=' + (user?.project ?? project),
      raw: undefined,
      ...options,
    },
  );

test('only a testing manager may request the project overview, before any board is read', async () => {
  const { manager, login, call, store, managerGrant } = await administration();
  const reporter = await login('one');
  const operator = await login('ops');
  const get = store.get;
  const reads = [];
  store.get = async (key) => {
    if (['BOARD', 'ROSTER', 'PILOT_WINDOW'].includes(key.sk)) reads.push(key.sk);
    return get(key);
  };
  await readOverview(call, null, { code: 401 });
  for (const user of [reporter, operator]) await readOverview(call, user, { code: 403 });
  for (const headers of [{ origin: landingOrigin }, { 'sec-fetch-site': 'cross-site' }]) {
    await readOverview(call, manager, { code: 403, headers });
  }
  for (const query of [
    '',
    'project=' + project + '&project=' + project,
    'project=' + project + '&key=extra',
  ]) {
    await readOverview(call, manager, { code: 400, query });
  }
  await readOverview(call, manager, { code: 403, query: 'project=unknown' });
  await call('overview', manager, {}, { code: 405 });
  await readOverview(call, manager, { method: 'PUT', code: 405 });
  managerGrant.manageLandings = false;
  await readOverview(call, manager, { code: 403 });
  assert.deepEqual(reads, []);

  const dev = fixture();
  dev.grant('admin', 'operator').manageLandings = true;
  await readOverview(dev.call, await dev.login('admin'), { code: 403 });
});

test('overview keeps same-number tickets separate across active and paused sites and returns only metadata', async () => {
  const { manager, store, call, client, post, events, sent } = await followup();
  await enableRounds(store);
  const registry = await store.get(REGISTRY);
  await store.put({ ...registry, version: registry.version + 1, runtimeBase: 'server-only' });
  const first = await call('clients', manager, create);
  const reporter = await client(first);
  await call('rounds', manager, opening);
  const { id } = await post(reporter, { ...report, roundId: 1, screenshot: encode(sample()) });
  await propose(call, manager, id);
  const comment = 'Falta la corrección de ortografía.';
  await call('decision', reporter, { id, revision: 4, decision: 'changes', comment });

  const other = { ...landing, title: 'Segundo sitio', domain: 'second.example.test', id: '', version: 0 };
  const { project: secondId } = await call('configure', manager, config(other));
  const second = { ...manager, project: secondId };
  const access = await call('clients', second, create);
  const duplicate = await post(await client(access, secondId));
  assert.equal(duplicate.id, id);
  const question = '¿Cuál es el texto final?';
  await call('ask', second, { id, revision: 1, question });
  await call('configure', second, config({ ...other, id: secondId, enabled: false, version: 1 }));

  const count = events.length;
  const start = seconds();
  const data = await readOverview(call, second, { headers: { 'sec-fetch-site': 'same-origin' } });
  assert.equal(data.stage, 'testing');
  assert.equal(data.role, 'operator');
  assert.equal(data.project, secondId);
  assert.ok(data.csrf === manager.csrf && data.expires === manager.expires);
  assert.ok(data.now >= start && data.now <= seconds());
  assert.deepEqual(Object.keys(data).sort(), [
    'csrf',
    'expires',
    'now',
    'project',
    'projects',
    'role',
    'stage',
  ]);
  assert.equal(data.projects.length, 2);
  const primary = data.projects.find((site) => site.id === project);
  const paused = data.projects.find((site) => site.id === secondId);
  assert.ok(primary.enabled && !paused.enabled);
  for (const site of [primary, paused]) {
    assert.deepEqual(Object.keys(site).sort(), [
      'clients',
      'domain',
      'enabled',
      'endsAt',
      'id',
      'pages',
      'round',
      'tickets',
      'title',
      'unreadable',
    ]);
    assert.equal(site.unreadable, false);
    assert.equal(site.pages, landing.pages.length);
    assert.deepEqual(site.clients, { total: 1, active: 1 });
    assert.ok(site.endsAt > start);
    assert.equal(site.tickets.length, 1);
    const [ticket] = site.tickets;
    assert.deepEqual(Object.keys(ticket).sort(), [
      'adjustments',
      'approved',
      'assigned',
      'id',
      'impact',
      'roundId',
      'status',
      'updatedAt',
      'waiting',
    ]);
    assert.equal(ticket.id, id);
    assert.equal(ticket.impact, report.impact);
    assert.ok(Number.isFinite(Date.parse(ticket.updatedAt)));
    assert.equal(ticket.approved, false);
  }
  assert.deepEqual(primary.round, {
    id: 1,
    name: opening.name,
    release: opening.release,
    phase: 'open',
    total: 1,
    approved: 0,
  });
  assert.equal(paused.round, null);
  const [returned] = primary.tickets;
  const [pending] = paused.tickets;
  assert.equal(returned.status, 'doing');
  assert.equal(returned.roundId, 1);
  assert.ok(returned.adjustments && returned.assigned && !returned.waiting);
  assert.equal(pending.status, 'blocked');
  assert.equal(pending.roundId, 0);
  assert.ok(!pending.adjustments && !pending.assigned && pending.waiting);

  const json = JSON.stringify(data);
  for (const secret of [
    first.id,
    access.id,
    first.code,
    access.code,
    create.alias.toLowerCase(),
    manager.cookie,
    landingOrigin,
    'server-only',
    report.expected,
    question,
    proposal,
    comment,
    ...Object.values(internal),
  ])
    assert.ok(!json.includes(secret));
  assert.equal(events.length, count);
  assert.equal(sent.length, 0);
});

// Simulate an authorization or project change after authenticated fan-out starts.
function duringOverview(store, change) {
  const get = store.get;
  store.get = async (key) => {
    const row = await get(key);
    if (key.sk === 'BOARD') {
      store.get = get;
      await change();
    }
    return row;
  };
}

test('overview discards collected rows after a lost session, revoked manager or changed registry', async () => {
  const { call, login, post, manager, managerGrant, store } = await administration();
  await post(await login('one'));
  const registry = await store.get(REGISTRY);
  duringOverview(store, () => store.put({ ...registry, version: registry.version + 1 }));
  await readOverview(call, manager, { code: 409 });

  duringOverview(store, () =>
    store.drop({ pk: 'SESSION#' + hash(manager.cookie.split('=')[1]), sk: 'AUTH' }),
  );
  await readOverview(call, manager, { code: 401 });

  const renewed = await login('admin');
  duringOverview(store, () => {
    managerGrant.manageLandings = false;
  });
  await readOverview(call, renewed, { code: 403 });
});

test('a project expiring mid-overview loses its round and reports while the manager session stays valid', async (t) => {
  let clock = 2_000_000_000_000;
  t.mock.method(Date, 'now', () => clock);
  const { call, manager, login, post, store } = await administration();
  await enableRounds(store);
  await call('rounds', manager, opening);
  await post(await login('one'), { ...report, roundId: 1 });
  const key = { pk: rootPk, sk: 'BOARD' };
  const endsAt = seconds() + 15;
  await store.put({ ...(await store.get(key)), ttl: endsAt });
  await store.put({ pk: rootPk, sk: 'PILOT_WINDOW', endsAt });
  const before = await readOverview(call, manager);
  assert.equal(before.projects[0].round.total, 1);
  duringOverview(store, () => {
    clock = endsAt * 1000;
  });
  const { projects, expires } = await readOverview(call, manager);
  assert.equal(projects[0].endsAt, endsAt);
  assert.equal(projects[0].round, null);
  assert.deepEqual(projects[0].tickets, []);
  assert.ok(expires > clock);
});

test('overview rechecks the permanent manager identity after reading the boards', async () => {
  const { store } = await administration();
  const username = 'qa-example';
  const sub = randomUUID();
  const password = randomUUID();
  await store.put({
    pk: rootPk,
    sk: 'MEMBER#' + sub,
    role: 'operator',
    active: true,
    manageLandings: true,
    permanent: true,
    username,
    grantVersion: randomUUID(),
  });
  let enabled = true;
  const auth = {
    current: async (name) => (enabled && name === username ? sub : undefined),
    login: async (name, supplied) => (name === username && supplied === password ? sub : undefined),
  };
  const api = createService({ store, auth, origin, stage: 'testing' });
  const login = await api({
    method: 'POST',
    path: '/api/administrator',
    raw: JSON.stringify({ project, username, password }),
    headers: { origin, 'content-type': 'application/json' },
  });
  assert.equal(login.statusCode, 200);
  const read = (path = '/api/overview') =>
    api({
      method: 'GET',
      path,
      query: 'project=' + project,
      headers: {},
      cookies: [login.cookies[0].split(';')[0]],
    });
  const allowed = await read();
  assert.equal(allowed.statusCode, 200);
  assert.equal(JSON.parse(allowed.body).projects.length, 1);
  assert.ok(!allowed.body.includes(sub) && !allowed.body.includes(username));
  const work = await read('/api/work');
  assert.equal(work.statusCode, 200);
  assert.equal(JSON.parse(work.body).me, username);
  assert.ok(!work.body.includes(sub));
  duringOverview(store, () => {
    enabled = false;
  });
  const denied = await read();
  assert.equal(denied.statusCode, 403);
  assert.deepEqual(Object.keys(JSON.parse(denied.body)), ['error']);
});

test('overview throttles repeated scans per manager across sessions without blocking individual boards', async (t) => {
  t.mock.method(Date, 'now', () => 2_000_000_000_000);
  const { call, login, manager } = await administration();
  const second = await login('admin');
  for (let i = 0; i < 12; i++) await readOverview(call, manager);
  await readOverview(call, second, { code: 429 });
  assert.equal((await call('state', second)).project, project);
});

async function portalFixture(send) {
  const f = await followup(send);
  const { api, call, store, manager, sent } = f;
  const email = 'client@example.test';
  const home = (user, code = 200, extra = {}) => call('portal', user, {}, { method: 'GET', code, ...extra });
  const link = (admin, id, version, code = 200, address = email) =>
    call('portal-link', admin, { action: 'link', id, email: address, version }, { code });
  const unlink = (admin, id, version) => call('portal-link', admin, { action: 'unlink', id, version });
  const request = async (address = email, code = 200) =>
    call('portal-request', null, {}, { raw: JSON.stringify({ email: address }), code });
  const state = (user, code = 200) =>
    call('portal-state', user, {}, { method: 'GET', query: 'project=' + user.project, code });
  const enter = async () => {
    const { challenge } = await request();
    assert.equal(sent.at(-1)?.kind, 'portal');
    const raw = JSON.stringify({ challenge, code: sent.at(-1).code });
    const response = await api({
      method: 'POST',
      path: '/api/portal-confirm',
      headers: { origin, 'content-type': 'application/json' },
      raw,
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(JSON.parse(response.body), { ok: true });
    assert.match(
      response.cookies[0],
      /^__Host-qa-portal=[a-f0-9]{64}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=\d+$/,
    );
    const user = { cookie: response.cookies[0].split(';')[0], project };
    user.csrf = (await home(user)).csrf;
    await call('portal-confirm', null, {}, { raw, code: 403 });
    return user;
  };
  await home(manager, 403);
  await request(email, 403);
  await store.put({ ...(await store.get(REGISTRY)), clientPortal: true, roundsEnabled: true, version: 3 });
  await home(manager, 401);
  assert.equal((await call('state', manager)).admin.portal, true);
  return { ...f, home, link, unlink, state, enter, request, email };
}

test('portal distinguishes the same ticket number across projects, scopes history, images, answers and approvals', async () => {
  const { home, link, state, enter, call, email, manager, client, post, events, store, sent, first } =
    await portalFixture();
  const a = await call('clients', manager, create);
  const b = await call('clients', manager, { ...create, alias: 'two', version: 1 });
  const reporter = await client(a);
  const one = await post(reporter, { ...report, screenshot: encode(sample()) });
  const hidden = await post(await client(b), {
    ...report,
    expected: 'Otro cliente',
    screenshot: encode(sample()),
  });
  await call('ask', manager, { id: one.id, revision: 1, question: '¿Qué texto prefieres?' });
  const other = { ...landing, title: 'Segundo sitio', domain: 'second.example.test', id: '', version: 0 };
  const { project: otherId } = await call('configure', manager, config(other));
  const second = { ...manager, project: otherId };
  const c = await call('clients', second, create);
  const two = await post(await client(c, otherId));
  assert.equal(two.id, one.id);
  await propose(call, second, two.id);
  await link(reporter, a.id, 2, 403);
  await link(manager, a.id, 2);
  await link(manager, b.id, 3, 409);
  await link(second, c.id, 1, 200, 'client@EXAMPLE.TEST');
  assert.equal(sent.length, 0);
  const admin = (await call('state', manager)).admin;
  assert.equal(admin.clients[0].portalLinked, true);
  assert.ok(
    !JSON.stringify([events, admin, await store.get({ pk: first.pk, sk: 'ROSTER' })]).includes(email),
  );
  const user = await enter();
  const both = await home(user);
  assert.deepEqual(
    both.projects.map((p) => [p.id, p.tickets.length, p.tickets[0].waiting, p.tickets[0].status]),
    [
      [project, 1, true, 'blocked'],
      [otherId, 1, false, 'awaiting'],
    ],
  );
  const read = store.get;
  store.get = async (k) => {
    if (k.pk === first.pk && k.sk === 'BOARD') throw Error('Transient read error');
    return read(k);
  };
  const partial = await home(user);
  assert.equal(partial.partial, true);
  assert.deepEqual(
    partial.projects.map((p) => p.id),
    [otherId],
  );
  store.get = read;
  const alt = { ...user, project: otherId };
  assert.ok(!JSON.stringify(both).includes('prefieres'));
  const detail = await state(user);
  assert.equal(detail.tickets.length, 1);
  assert.ok(!detail.admin && !detail.alerts && !JSON.stringify(detail).includes('Otro cliente'));
  assert.ok(!JSON.stringify(await state(alt)).includes(internal.note));
  assert.ok((await call('portal-screenshot', user, { id: one.id })).screenshot);
  await call('portal-screenshot', user, { id: hidden.id }, { code: 404 });
  await call('portal-answer', user, { id: hidden.id, revision: 1, answer: 'Cambio' }, { code: 403 });
  const answer = { id: one.id, revision: 2, answer: 'Prefiero el corto.' };
  await call('portal-answer', { ...user, csrf: nonce() }, answer, { code: 403 });
  await call('portal-answer', user, answer);
  const approval = { id: two.id, revision: 4, decision: 'approve' };
  await call('portal-decision', alt, { ...approval, revision: 3 }, { code: 409 });
  await call('portal-decision', alt, approval);
  assert.equal((await state(user)).tickets[0].clarifications[0].answer, answer.answer);
  assert.ok((await home(user)).projects[1].tickets[0].approved);
  assert.equal((await state(alt)).tickets[0].status, 'done');
  await call('portal-update', user, {}, { code: 404 });
  await call('state', user, {}, { code: 401 });
  await home(user, 403, { headers: { origin: landingOrigin } });
  await home(user, 400, { query: 'project=' + project });
  let checked = false;
  store.get = async (k) => {
    const row = await read(k);
    if (k.pk === first.pk && k.sk === 'MEMBER#' + a.id) {
      if (checked) return { ...row, active: false };
      checked = true;
    }
    return row;
  };
  await state(user, 403);
  checked = false;
  await call('portal-screenshot', user, { id: one.id }, { code: 403 });
  checked = false;
  assert.deepEqual(
    (await home(user)).projects.map((p) => p.id),
    [otherId],
  );
  store.get = read;
  await call('portal-logout', user, {}, { raw: '{}' });
  await home(user, 401);
  await call('state', manager);
});

test('portal requires explicit access even for subscribers, fences old sessions and revokes on rotation', async () => {
  const { request, home, link, unlink, enter, state, call, activate, sent, manager, reporter, store, first } =
    await portalFixture();
  await activate(reporter);
  await request();
  assert.equal(sent.length, 1);
  const a = await call('clients', manager, create);
  await link(manager, a.id, 1);
  const user = await enter();
  const { project: otherId } = await call(
    'configure',
    manager,
    config({ ...landing, title: 'Segundo sitio', domain: 'second.example.test', id: '', version: 0 }),
  );
  const second = { ...manager, project: otherId };
  const c = await call('clients', second, create);
  await link(second, c.id, 1);
  assert.equal((await home(user)).projects.length, 1);
  await state({ ...user, project: otherId }, 403);
  const newer = await enter();
  assert.equal((await home(newer)).projects.length, 2);
  await call('configure', manager, config({ ...landing, enabled: false }));
  assert.deepEqual(
    (await home(newer)).projects.map((p) => p.id),
    [otherId],
  );
  await state(user, 403);
  await unlink(manager, a.id, 2);
  await call('configure', manager, config({ ...landing, enabled: true, version: 2 }));
  await link(manager, a.id, 3);
  await state(user, 403);
  assert.equal((await home(user)).projects.length, 0);
  await call('clients', manager, { action: 'renew', id: a.id, days: 1, version: 4 });
  assert.ok(!(await store.get({ pk: first.pk, sk: 'ROSTER' })).clients[0].portalBinding);
  await call('clients', second, { action: 'revoke', id: c.id, version: 2 });
  assert.deepEqual((await home(newer)).projects, []);
  await state({ ...newer, project: otherId }, 403);
});

const landingEntry = { 'x-qa-entry': 'landing' };

function submitPortal(call, user, data = report, key = randomUUID(), code = 200, headers = {}) {
  return call('portal-report', user, data, { headers: { 'idempotency-key': key, ...headers }, code });
}

test('landing entry exposes only a choice and never switches the reporting identity', async () => {
  const { manager, reporter, call, client, link, enter, state, list, post, store } = await portalFixture();
  const access = await call('clients', manager, create);
  const owner = await client(access);
  await link(manager, access.id, 1);
  const portal = await enter();
  const both = { ...portal, cookie: reporter.cookie + '; ' + portal.cookie };
  const entry = (user, options = {}) => call('state', user, {}, { headers: landingEntry, ...options });
  const direct = { portalEntry: true, choice: false };
  assert.deepEqual(await entry(portal), direct);
  assert.deepEqual(await entry(portal, { cookies: [portal.cookie, manager.cookie] }), direct);
  assert.deepEqual(await entry(both), { portalEntry: true, choice: true });
  assert.deepEqual(await entry(reporter), await call('state', reporter));
  await entry(portal, { code: 403, headers: { ...landingEntry, 'sec-fetch-site': 'cross-site' } });
  await entry(portal, { code: 403, headers: { ...landingEntry, origin: landingOrigin } });
  await entry(portal, { code: 400, query: 'project=' + project + '&project=' + project });
  await call('state', portal, {}, { code: 401 });
  await post(portal, report, undefined, 401);
  await submitPortal(call, reporter, report, undefined, 401);
  await submitPortal(call, { ...both, cookie: both.cookie + '; ' + portal.cookie }, report, undefined, 401);
  await submitPortal(call, { ...both, csrf: reporter.csrf }, report, undefined, 403);
  await submitPortal(call, both, report, undefined, 403, { origin: landingOrigin });
  await submitPortal(call, both, report, undefined, 403, { 'x-qa-csrf': undefined });
  await submitPortal(call, both, report, 'invalid', 400);
  await call('portal-report', both, report, { code: 400 });
  assert.deepEqual(await list(manager), []);
  const key = randomUUID();
  const first = await submitPortal(call, both, report, key);
  const second = await post({ ...both, csrf: reporter.csrf }, { ...report, expected: 'Otro acceso.' }, key);
  assert.notEqual(first.id, second.id);
  assert.deepEqual((await state(both)).tickets, await list(owner));
  assert.deepEqual(
    (await list(owner)).map((t) => t.id),
    [first.id],
  );
  assert.deepEqual(
    (await list(both)).map((t) => t.id),
    [second.id],
  );
  await call('logout', reporter);
  assert.deepEqual(await entry(both), direct);
  assert.equal((await state(both)).tickets.length, 1);
  await call('portal-logout', portal, {}, { raw: '{}' });
  await submitPortal(
    call,
    { ...portal, cookie: owner.cookie + '; ' + portal.cookie },
    report,
    undefined,
    401,
  );
  assert.equal((await list(owner)).length, 1);
  const registry = await store.get(REGISTRY);
  await store.put({ ...registry, clientPortal: false, version: registry.version + 1 });
  await submitPortal(call, portal, report, undefined, 403);
  assert.deepEqual(
    await entry(owner, { cookies: [portal.cookie, owner.cookie] }),
    await call('state', owner),
  );
  const dev = fixture();
  const user = await dev.login('one');
  assert.deepEqual(
    await dev.call('state', user, {}, { headers: landingEntry, cookies: [user.cookie, portal.cookie] }),
    await dev.call('state', user),
  );
});

test('landing entry preserves the choice of a valid project invitation, even for the same alias', async () => {
  let entry;
  const { manager, call, client, link, enter, api, email } = await portalFixture(async ({ url }) => {
    entry = new URL(url).hash.slice(1);
  });
  const access = await call('clients', manager, create);
  const owner = await client(access);
  await link(manager, access.id, 1);
  const portal = await enter();
  const choice = async (cookie, expected) => {
    const result = await call(
      'state',
      portal,
      {},
      {
        headers: landingEntry,
        cookies: [portal.cookie, cookie],
      },
    );
    assert.deepEqual(result, { portalEntry: true, choice: expected });
  };
  const invite = () => call('invite', manager, { page: 'home', version: 2, id: access.id, email });
  const redeem = async () => {
    const response = await api({
      method: 'POST',
      path: '/api/open-invite',
      raw: JSON.stringify({ entry }),
      cookies: [portal.cookie],
      headers: { origin, 'content-type': 'application/json' },
      source: 'local',
    });
    assert.equal(response.statusCode, 200);
    return response.cookies[0].split(';')[0];
  };
  await choice(owner.cookie, true);
  await invite();
  const first = await redeem();
  await choice(first, true);
  await invite();
  await choice(first, false);
  await choice(owner.cookie, true);
  const current = await redeem();
  await choice(current, true);
  await call('clients', manager, { action: 'revoke', id: access.id, version: 2 });
  await choice(current, false);
  await choice(owner.cookie, false);
  await submitPortal(call, portal, report, undefined, 403);
});

test('portal intake keeps point, screenshot and receipts scoped across projects and retries', async () => {
  const { manager, reporter, call, client, link, enter, state, list, post, activate, sent, events, home } =
    await portalFixture();
  const access = await call('clients', manager, create);
  const owner = await client(access);
  await link(manager, access.id, 1);
  const other = { ...landing, title: 'Segundo sitio', domain: 'second.example.test', id: '', version: 0 };
  const { project: otherId } = await call('configure', manager, config(other));
  const second = { ...manager, project: otherId };
  const another = await call('clients', second, create);
  await link(second, another.id, 1);
  const third = await call('configure', manager, config({ ...other, domain: 'third.example.test' }));
  await activate(owner);
  await activate(manager);
  const user = await enter();
  const alt = { ...user, project: otherId };
  const standalone = await client(another, otherId);
  assert.deepEqual(
    await call('state', user, {}, { headers: landingEntry, cookies: [user.cookie, standalone.cookie] }),
    { portalEntry: true, choice: false },
  );
  const key = randomUUID();
  const pin = { pinX: 5050, pinY: 7180, pinWidth: 320, pinHeight: 92 };
  // Six bits per 8-by-8 unit in this synthetic JPEG, beyond the normal 12 KiB JSON limit.
  const screenshot = encode(sample({ width: 960, height: 960, entropy: Buffer.alloc((120 * 120 * 6) / 8) }));
  const data = { ...report, ...pin, screenshot };
  await submitPortal(call, { ...user, project: third.project }, data, key, 403);
  await submitPortal(call, user, { ...report, target: 'unknown' }, key, 400);
  await submitPortal(call, user, { ...report, page: 'intake', target: 'confirmed' }, key, 403);
  await submitPortal(call, user, { ...report, owner: 'other' }, key, 400);
  await submitPortal(call, user, { ...report, pinX: 42 }, key, 400);
  await submitPortal(call, user, { ...data, pinY: 10001 }, key, 400);
  await submitPortal(call, user, { ...report, screenshot: 'invalid' }, key, 400);
  const receipt = await submitPortal(call, user, data, key);
  assert.deepEqual(receipt, { id: 'QA-001', status: 'new' });
  assert.deepEqual(await submitPortal(call, user, data, key), receipt);
  assert.deepEqual(await post(owner, data, key), receipt);
  await submitPortal(call, user, { ...data, pinX: 20 }, key, 409);
  const otherData = { ...report, page: 'contact', target: 'page', expected: 'Revisar el formulario.' };
  assert.deepEqual(await submitPortal(call, alt, otherData, key), receipt);
  assert.equal(events.filter((event) => event.action === 'report').length, 2);
  assert.deepEqual(
    sent
      .filter((m) => m.id)
      .map((m) => [m.kind, m.scope, m.project])
      .sort(),
    [
      ['receipt', 'client', project],
      ['report', 'team', project],
    ],
  );
  const summary = await home(user);
  assert.deepEqual(
    summary.projects.map((p) => p.tickets.length),
    [1, 1],
  );
  assert.ok(!JSON.stringify(summary).includes(report.expected));
  const [ticket] = (await state(user)).tickets;
  for (const [field, value] of Object.entries({ ...report, ...pin, hasScreenshot: true }))
    assert.equal(ticket[field], value);
  assert.equal((await state(alt)).tickets[0].expected, otherData.expected);
  assert.equal((await list(manager))[0].clientAlias, create.alias.toLowerCase());
  assert.deepEqual(await list(reporter), []);
  const image = await call('portal-screenshot', user, { id: receipt.id });
  assert.ok(image.screenshot === screenshot);
  await call('portal-screenshot', alt, { id: receipt.id }, { code: 404 });
  await call('screenshot', reporter, { id: receipt.id }, { code: 404 });
  await call('ask', manager, { id: receipt.id, revision: 1, question: '¿Qué título prefieres?' });
  assert.ok((await home(user)).projects.find((p) => p.id === project).tickets[0].waiting);
  await call('portal-answer', user, { id: receipt.id, revision: 2, answer: 'El título más breve.' });
  assert.equal((await list(manager))[0].clarifications[0].answer, 'El título más breve.');
});

test('portal intake honors the current round and fences loss of access through the write', async () => {
  const { manager, call, link, enter, list, store, unlink, state } = await portalFixture();
  const access = await call('clients', manager, create);
  await link(manager, access.id, 1);
  const user = await enter();
  const data = { ...report, roundId: 1 };
  const key = randomUUID();
  await call('rounds', manager, opening);
  await submitPortal(call, user, { ...report, roundId: 0 }, key, 409);
  const receipt = await submitPortal(call, user, data, key);
  const { id } = receipt;
  assert.equal((await state(user)).tickets[0].roundId, 1);
  await call('rounds', manager, { action: 'review', id: 1, version: 1 });
  await submitPortal(call, user, data, undefined, 409);
  assert.deepEqual(await submitPortal(call, user, data, key), receipt);
  await propose(call, manager, id);
  await call('portal-decision', user, { id, revision: 4, decision: 'approve' });
  await call('rounds', manager, { action: 'close', id: 1, version: 2 });
  await submitPortal(call, user, data, undefined, 409);
  await call('rounds', manager, { ...opening, version: 3, name: 'Segunda ronda' });
  const next = { ...report, roundId: 2 };
  await submitPortal(call, user, data, undefined, 409);
  const save = store.save;
  store.save = async (...args) => {
    await unlink(manager, access.id, 2);
    return save.apply(store, args);
  };
  await submitPortal(call, user, next, undefined, 409);
  store.save = save;
  await submitPortal(call, user, next, undefined, 403);
  await submitPortal(call, user, data, key, 403);
  await link(manager, access.id, 3);
  await submitPortal(call, user, next, undefined, 403);
  const fresh = await enter();
  await call('clients', manager, { action: 'revoke', id: access.id, version: 4 });
  await submitPortal(call, fresh, next, undefined, 403);
  assert.equal((await list(manager)).length, 1);
});

test('portal instant alerts are opt-in, scoped to the verified mailbox and independent of reminders', async () => {
  const { manager, call, client, post, link, unlink, enter, email, sent, state } = await portalFixture();
  const access = await call('clients', manager, create);
  const reporter = await client(access);
  const { id } = await post(reporter);
  await link(manager, access.id, 1);
  const portal = await enter();
  const change = (fields, code = 200, user = portal) => call('portal-alerts', user, fields, { code });
  const enable = { action: 'enable', email };
  const before = sent.length;
  const initial = await state(portal);
  assert.deepEqual(initial.instantAlerts, { active: false });
  assert.equal(initial.reminders, undefined);
  await change({ ...enable, email: 'elsewhere@example.test' }, 400);
  await change(enable, 401, manager);
  await change(enable, 403, { ...portal, csrf: manager.csrf });
  await change({ ...enable, project: 'missing' }, 403);
  assert.deepEqual(await change(enable), { active: true });
  assert.deepEqual((await state(portal)).instantAlerts, { active: true });
  assert.equal(sent.length, before);
  await call('update', manager, { ...internal, id, revision: 1, status: 'doing' });
  assert.ok(sent.at(-1).portalAlert);
  assert.equal(sent.at(-1).reviewRevision, undefined);
  await change({ action: 'disable' });
  await call('update', manager, { ...internal, id, revision: 2, status: 'verify' });
  assert.equal(sent.length, before + 1);
  await change(enable);
  const proposalResult = await call('update', manager, {
    ...internal,
    id,
    status: 'awaiting',
    summary: proposal,
    revision: 3,
  });
  assert.equal(proposalResult.delivery, 'sent');
  assert.equal(sent.length, before + 2);
  const notice = sent.at(-1);
  assert.equal(notice.email, email);
  assert.equal(notice.reviewRevision, 4);
  const body = noticeMessage('https://qa-test.example.test', notice).Content.Simple.Body;
  assert.ok(body.Html.Data.includes('/portal#review=' + project + '/' + id + '/4'));
  assert.ok(!JSON.stringify(body).includes(proposal));
  await unlink(manager, access.id, 2);
  assert.equal((await call('state', reporter)).alerts.active, false);
  await call('update', manager, { ...internal, id, revision: 4, status: 'doing' });
  assert.equal(sent.length, before + 2);
  await link(manager, access.id, 3);
  const second = await enter();
  assert.deepEqual((await state(second)).instantAlerts, { active: false });
  assert.ok(!JSON.stringify(await state(second)).includes(email));
  const count = sent.length;
  await call('update', manager, { ...internal, id, revision: 5, status: 'verify' });
  assert.equal(sent.length, count);
});

test('portal reminder consent is project-bound and withdrawn on unlink, including in-flight dispatch', async () => {
  const { runReminders, slotFor } = await import('../src/reminders.mjs');
  const { reminderTransaction } = await import('../src/aws.mjs');
  const { manager, call, store, client, link, unlink, enter, post, state, first, email } =
    await portalFixture();
  const access = await call('clients', manager, create);
  const one = await post(await client(access));
  await call('ask', manager, { id: one.id, revision: 1, question: '¿Qué título prefieres?' });
  await link(manager, access.id, 1);
  const portal = await enter(),
    pk = first.pk;
  const enable = { action: 'enable', email };
  const change = (data, code = 200, user = portal) => call('portal-reminders', user, data, { code });
  await change(enable, 403);
  await store.put({ ...(await store.get(REGISTRY)), clientReminders: true, version: 4 });
  assert.deepEqual((await state(portal)).reminders, { active: false });
  await change({ ...enable, email: 'other@example.test' }, 400);
  await change(enable, 403, { ...portal, csrf: manager.csrf });
  await change(enable, 401, manager);
  await change(enable);
  const detail = await state(portal);
  assert.deepEqual(detail.reminders, { active: true });
  assert.ok(!JSON.stringify(detail).includes(email));
  const row = (await store.get({ pk, sk: 'ROSTER' })).clients[0];
  const key = { pk, sk: 'REMINDER#' + row.portalBinding };
  const setting = await store.get(key);
  assert.equal(setting.email, email);
  const board = await store.get({ pk, sk: 'BOARD' });
  assert.ok(setting.ttl <= board.ttl);
  const slot = { index: slotFor(row.portalBinding), date: new Date().toISOString().slice(0, 10) };
  const deliveries = [];
  const deps = {
    store,
    notify: async (input) => {
      deliveries.push(input);
      noticeMessage('https://qa-test.example.test', input);
    },
  };
  let reserved;
  store.claimReminder = async (options) => {
    const { TransactItems: items } = reminderTransaction('fixture', options);
    assert.deepEqual(
      items.slice(0, -1).map((x) => x.ConditionCheck.Key.sk),
      [REGISTRY.sk, 'ACCESS', 'MEMBER#' + row.sub, 'PILOT_WINDOW', 'BOARD', key.sk],
    );
    if (reserved === options.receipt.sk)
      throw Object.assign(Error(), { name: 'TransactionCanceledException' });
    reserved = options.receipt.sk;
    await store.put(options.receipt);
  };
  assert.equal((await runReminders(deps, slot)).sent, 0);
  board.tickets[0].updatedAt = new Date(Date.now() - 86401000).toISOString();
  await store.put(board);
  assert.equal((await runReminders(deps, { ...slot, index: (slot.index + 1) % 32 })).sent, 0);
  assert.equal((await runReminders(deps, slot, () => 100)).sent, 0);
  assert.deepEqual(await runReminders(deps, slot), { sent: 1, skipped: 0, failed: 0 });
  assert.equal(deliveries[0].questions, 1);
  assert.equal((await runReminders(deps, slot)).sent, 0);
  assert.equal(deliveries.length, 1);
  await change({ action: 'disable' });
  assert.equal(await store.get(key), undefined);
  reserved = undefined;
  assert.equal((await runReminders(deps, slot)).sent, 0);
  await change(enable);
  const failure = {
    ...deps,
    notify: async () => {
      throw Error();
    },
  };
  assert.equal((await runReminders(failure, slot)).failed, 1);
  assert.equal((await runReminders(deps, slot)).sent, 0);
  reserved = undefined;
  const claim = store.claimReminder;
  store.claimReminder = async (args) => {
    await claim(args);
    await unlink(manager, access.id, 2);
  };
  assert.equal((await runReminders(deps, slot)).sent, 0);
  assert.equal(await store.get(key), undefined);
  assert.equal(deliveries.length, 1);
});

test('inbox is per authenticated binding, survives login, and reopens only changed revisions', async () => {
  const { call, client, post, manager, link, enter, home, unlink, store, first } = await portalFixture();
  const a = await call('clients', manager, create);
  const b = await call('clients', manager, { ...create, alias: 'second', version: 1 });
  const mine = await post(await client(a));
  const other = await post(await client(b));
  await link(manager, a.id, 2);
  const user = await enter();
  const mark = (data = {}, code = 200, actor = user) =>
    call('portal-read', actor, { id: mine.id, revision: 1, read: true, ...data }, { code });
  const current = async (u) => (await home(u)).projects.find((p) => p.id === project).tickets;
  assert.equal((await home(user)).inbox, true);
  assert.equal((await current(user)).length, 1);
  assert.equal((await current(user))[0].read, false);
  await mark({ id: other.id }, 404);
  await mark({ revision: 2 }, 409);
  await mark({ read: 'yes' }, 400);
  await mark({}, 403, { ...user, csrf: nonce() });
  await mark({}, 401, manager);
  await mark();
  const again = await enter();
  assert.equal((await current(again))[0].read, true);
  await mark({ read: false });
  assert.equal((await current(again))[0].read, false);
  await mark();
  await call('ask', manager, { id: mine.id, revision: 1, question: '¿Cuál opción?' });
  await mark({}, 409);
  const changed = (await current(again))[0];
  assert.ok(!changed.read && changed.waiting && changed.revision === 2);
  const roster = await store.get({ pk: first.pk, sk: 'ROSTER' });
  const key = { pk: first.pk, sk: 'INBOX#' + roster.clients[0].portalBinding };
  assert.ok((await store.get(key)).ttl > seconds());
  await unlink(manager, a.id, 3);
  assert.equal(await store.get(key), undefined);
  await mark({ revision: 2 }, 403);
});

test('result screenshots belong to one proposal, survive approval, never carry across adjustments', async () => {
  const { call, store, manager, client, post, link, enter, state, first, reporter } = await portalFixture();
  const a = await call('clients', manager, create);
  const sender = await client(a);
  await link(manager, a.id, 1);
  const user = await enter(),
    image = encode(sample());
  await call('rounds', manager, opening);
  const { id } = await post(sender, { ...report, screenshot: image, roundId: 1 });
  const update = (status, revision, fields = {}, code = 200, actor = manager) =>
    call('update', actor, { ...internal, id, status, revision, ...fields }, { code });
  const read = (revision, code = 200) =>
    call('portal-screenshot', user, { id, side: 'after', revision }, { code });
  await update('doing', 1, { afterScreenshot: image }, 403);
  await update('doing', 1);
  await update('verify', 2);
  const proposed = { summary: proposal, afterScreenshot: image };
  await update('awaiting', 3, proposed, 403, sender);
  await update('awaiting', 3, { ...proposed, afterScreenshot: 'bad' }, 400);
  await update('awaiting', 3, proposed);
  const detail = await state(user);
  assert.ok(detail.comparison && detail.tickets[0].hasAfterScreenshot && detail.tickets[0].hasScreenshot);
  assert.equal((await read(4)).screenshot, image);
  assert.equal((await call('portal-screenshot', user, { id })).screenshot, image);
  await read(3, 404);
  await call('screenshot', reporter, { id, side: 'after', revision: 4 }, { code: 404 });
  await call('portal-decision', user, { id, decision: 'changes', revision: 4, comment: 'Otra versión.' });
  await read(5, 404);
  await update('verify', 5);
  await update('awaiting', 6, { summary: proposal });
  await read(7, 404);
  assert.equal((await state(user)).tickets[0].hasAfterScreenshot, undefined);
  await update('doing', 7);
  await update('verify', 8);
  await update('awaiting', 9, proposed);
  await call('portal-decision', user, { id, decision: 'approve', revision: 10 });
  assert.equal((await read(11)).screenshot, image);
  const record = await store.get({ pk: first.pk, sk: 'BOARD' });
  assert.equal(record.after[id], 10);
  assert.ok(!JSON.stringify([record, detail]).includes(image));
  const file = await store.get({ pk: first.pk, sk: 'AFTER#' + id + '#10' });
  assert.equal(file.owner, record.owners[id]);
  assert.equal(file.ttl, record.ttl);
  await store.put({ ...file, ttl: seconds() - 1 });
  await read(11, 404);
});

const teamGet = (f, name, user = f.manager, code = 200) =>
  f.call(name, user, {}, { method: 'GET', query: 'project=' + project, raw: undefined, code });
test('manager notifications are personal, revision-bound and separate from the client inbox', async () => {
  const f = await administration();
  const reader = await f.login('one'),
    op = await f.login('ops');
  const { id } = await f.post(reader);
  f.grant('second', 'operator').manageLandings = true;
  const second = await f.login('second');
  const item = async (user = f.manager) => (await teamGet(f, 'team', user)).projects[0].tickets[0];
  for (const user of [reader, op]) {
    await teamGet(f, 'team', user, 403);
    await teamGet(f, 'assistants', user, 403);
    await f.call('team-read', user, { id, revision: 1, read: true }, { code: 403 });
  }
  assert.equal((await item()).activity, 'new');
  assert.equal((await item()).read, false);
  assert.equal((await item()).revision, 1);
  assert.ok(!JSON.stringify(await item()).includes(report.expected));
  await f.call('team-read', f.manager, { id, revision: 1, read: 'true' }, { code: 400 });
  await f.call(
    'team-read',
    f.manager,
    { id, revision: 1, read: true },
    { headers: { 'x-qa-csrf': 'bad' }, code: 403 },
  );
  await f.call('team-read', f.manager, { id, revision: 1, read: true });
  assert.equal((await item(second)).read, false);
  assert.equal((await item(await f.login('admin'))).read, true);
  await f.call('ask', op, { id, revision: 1, question: '¿Cuál eliges?' });
  assert.equal((await item()).activity, 'question');
  assert.equal((await item()).read, false);
  await f.call('team-read', f.manager, { id, revision: 1, read: true }, { code: 409 });
  await f.call('answer', reader, { id, revision: 2, answer: 'Primero' });
  assert.equal((await item()).activity, 'reply');
  assert.equal(Object.hasOwn((await readOverview(f.call, f.manager)).projects[0].tickets[0], 'read'), false);
  await f.call('team-read', f.manager, { id, revision: 3, read: true });
  await f.call('team-read', f.manager, { id, revision: 3, read: false });
  assert.equal((await item()).read, false);
});

const workKey = { id: 'QA-001', revision: 1, workVersion: 0 };
const workFields = {
  assignee: 'Coordinación web',
  due: '2028-02-29',
  priority: 'high',
  issue: 'https://github.com/Team/Repo/issues/42',
  pr: 'https://github.com/Team/API/pull/43',
};
const workInput = { ...workKey, ...workFields };
const repos = 'Team/Repo,Team/API';
const workItem = async (f, id = project) =>
  (await teamGet(f, 'work')).projects.find((p) => p.id === id).tickets[0];
async function workRepos(f, manager = f.manager) {
  const { registryVersion } = await teamGet(f, 'work');
  const input = { registryVersion, repos };
  assert.deepEqual(await f.call('work-repo', manager, input), { ok: true });
  return input;
}

test('work access requires a current testing manager, the correct origin and CSRF protection', async () => {
  const f = await administration();
  const reporter = await f.login('one');
  await f.post(reporter);
  await teamGet(f, 'work', null, 401);
  await teamGet(fixture(), 'work', null, 403);
  const writes = [
    ['work-repo', { registryVersion: 1, repos }],
    ['work-save', workInput],
    ['work-sync', workKey],
  ];
  for (const user of [reporter, await f.login('ops')]) {
    await teamGet(f, 'work', user, 403);
    for (const [route, input] of writes) await f.call(route, user, input, { code: 403 });
  }
  for (const [route, input] of writes) {
    for (const headers of [{ origin: landingOrigin }, { 'x-qa-csrf': 'invalid' }])
      await f.call(route, f.manager, input, { headers, code: 403 });
  }
  duringOverview(f.store, () => {
    f.managerGrant.manageLandings = false;
  });
  await teamGet(f, 'work', f.manager, 403);
  for (const [route, input] of writes) await f.call(route, f.manager, input, { code: 403 });
});

test('work is scoped by project, independent of customer impact and dated in Central Time', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2027-05-01T04:30:00Z'));
  const f = await administration();
  await f.post(await f.login('one'));
  const other = { ...landing, domain: 'other.test', id: '', version: 0 };
  const { project: id } = await f.call('configure', f.manager, config(other));
  const second = { ...f.manager, project: id };
  const access = await f.call('clients', second, create);
  await f.post(await f.client(access, id));
  const start = await teamGet(f, 'work');
  assert.equal(start.today, '2027-04-30');
  assert.ok(start.me && typeof start.me === 'string');
  assert.equal((await teamGet(f, 'work', await f.login('admin'))).me, start.me);
  f.grant('other-manager', 'operator').manageLandings = true;
  assert.notEqual((await teamGet(f, 'work', await f.login('other-manager'))).me, start.me);
  for (const p of start.projects) {
    assert.deepEqual(p.repos, []);
    const [ticket] = p.tickets;
    assert.equal(ticket.id, workKey.id);
    assert.equal(ticket.revision, 1);
    assert.equal(ticket.workVersion, 0);
    for (const key of [...Object.keys(workFields), 'issueState', 'prState', 'checkedAt'])
      assert.equal(ticket[key], '', key);
  }
  const firstConfig = await workRepos(f, second);
  await f.call('work-repo', second, firstConfig, { code: 409 });
  const input = { ...workInput, assignee: start.me };
  await f.call('work-save', f.manager, input, { code: 400 });
  assert.deepEqual(await f.call('work-save', second, input), { ok: true });
  const next = await teamGet(f, 'work');
  assert.deepEqual(next.projects[0], start.projects[0]);
  const selected = next.projects.find((p) => p.id === id);
  assert.deepEqual(selected.repos, repos.split(','));
  const [item] = selected.tickets;
  for (const [key, value] of Object.entries(input)) if (key !== 'workVersion') assert.equal(item[key], value);
  assert.equal(item.workVersion, 1);
  assert.equal(item.status, 'new');
  assert.equal(item.impact, report.impact);
  assert.equal(item.updatedAt, start.projects[1].tickets[0].updatedAt);
  const [card] = await f.list(second);
  assert.equal(card.assignee, next.me);
  assert.deepEqual(card.plan, { due: input.due, priority: 'high', hasIssue: true, hasPr: true });
  assert.ok(!JSON.stringify(next).includes(report.expected));
});

test('work updates reject invalid dates, priorities, links and stale board or planning versions', async () => {
  const f = await administration();
  await f.post(await f.login('one'));
  await workRepos(f);
  const save = (patch, code = 200) => f.call('work-save', f.manager, { ...workInput, ...patch }, { code });
  for (const patch of [
    { due: '2027-02-29' },
    { due: '2028-04-31' },
    { due: '2028-04-01T00:00:00Z' },
    { assignee: 'a\nb' },
    { assignee: 'a'.repeat(61) },
    { priority: 'urgent' },
    { issue: 'https://github.com/Team/Other/issues/42' },
    { issue: workFields.pr },
    { pr: workFields.issue },
    { status: 'done' },
    { prState: 'merged' },
  ])
    await save(patch, 400);
  await save({});
  await save({ assignee: '' }, 409);
  const update = { ...internal, id: workKey.id, revision: 1, status: 'doing' };
  await f.call('update', f.manager, update, { code: 409 });
  const operator = await f.login('ops');
  const [scoped] = await f.list(operator);
  assert.equal(scoped.workVersion, 1);
  assert.ok(!Object.hasOwn(scoped, 'plan'));
  assert.equal(scoped.assignee, workFields.assignee);
  assert.ok(!Object.hasOwn(scoped, 'issue'));
  await f.call('update', operator, { ...update, workVersion: scoped.workVersion });
  const updated = await workItem(f);
  assert.equal(updated.assignee, internal.assignee);
  assert.equal(updated.revision, 2);
  assert.equal(updated.due, workFields.due);
  assert.equal(updated.issue, workFields.issue);
  await save({ workVersion: updated.workVersion }, 409);
  await save({
    revision: 2,
    workVersion: updated.workVersion,
    assignee: '',
    due: '',
    priority: '',
    issue: '',
    pr: '',
  });
  const cleared = await workItem(f);
  for (const key of Object.keys(workFields)) assert.equal(cleared[key], '');
  assert.equal(cleared.assigned, false);
  assert.equal(cleared.status, 'doing');
});

test('only managers can prepare a current approved draft with separate reviewed release copy', async () => {
  const f = await followup();
  await enableRounds(f.store);
  const { id } = await f.post(f.reporter);
  const ask = (revision, extra = {}, code = 200, actor = f.manager) =>
    f.call('release-draft', actor, { id, revision, workVersion: 0, ...extra }, { code });
  await ask(1, {}, 409);
  await propose(f.call, f.manager, id);
  await ask(4, {}, 409);
  await f.call('decision', f.reporter, { id, revision: 4, decision: 'approve' });
  const before = f.events.length,
    mail = f.sent.length;
  assert.equal((await f.list(f.manager))[0].releaseDraft, true);
  assert.equal((await f.list(f.reporter))[0].releaseDraft, undefined);
  const draft = await ask(5);
  assert.deepEqual(Object.keys(draft).sort(), ['changes', 'summary', 'title', 'type']);
  assert.equal(draft.type, 'qa-draft-v1');
  for (const s of [id, internal.note, internal.evidence, proposal, report.expected])
    assert.ok(!JSON.stringify(draft).includes(s));
  await ask(5, {}, 403, f.reporter);
  await ask(5, {}, 403, await f.login('ops'));
  await ask(4, {}, 409);
  await ask(5, { workVersion: 1 }, 409);
  const copy = { title: 'Menú', summary: 'Mejora de navegación', change: 'Más contraste', reviewed: 'yes' };
  await ask(5, { ...copy, reviewed: 'no' }, 400);
  await ask(5, { ...copy, change: 'Escribe a demo@example.test' }, 400);
  await ask(5, { ...copy, change: 'Revisar QA-002' }, 400);
  const multiline = await ask(5, { ...copy, summary: 'Menú móvil\r\n\r\nMejor contraste' });
  assert.equal(multiline.summary, 'Menú móvil\n\nMejor contraste');
  await ask(5, { ...copy, summary: 'Menú\nPR\n#12' }, 400);
  await ask(5, { ...copy, summary: 'Menú\n\u0000' }, 400);
  await ask(5, { ...copy, title: 'Menú\nInicio' }, 400);
  await ask(5, { ...copy, change: 'Menú\nInicio' }, 400);
  await ask(5, { ...copy, change: 'Menú\u2028Inicio' }, 400);
  await ask(5, { ...copy, location: 'otra aplicación' }, 400);
  assert.deepEqual((await ask(5, copy)).changes, [copy.change]);
  assert.equal(f.events.length, before);
  assert.equal(f.sent.length, mail);
  await f.call('update', f.manager, { ...internal, id, status: 'doing', revision: 5 });
  await ask(5, copy, 409);
  await ask(6, copy, 409);
  await teamGet(f, 'app-releases', f.reporter, 403);
  assert.deepEqual((await teamGet(f, 'app-releases')).releases, []);
});

test('internal planning on an approved change leaves the customer history, inbox and email unchanged', async () => {
  const f = await portalFixture();
  const access = await f.call('clients', f.manager, create);
  const user = await f.client(access);
  await f.link(f.manager, access.id, 1);
  const viewer = await f.enter();
  await f.activate(f.manager);
  await f.activate(user);
  const { id } = await f.post(user);
  await propose(f.call, f.manager, id);
  await f.call('decision', user, { id, revision: 4, decision: 'approve' });
  const customer = await f.list(user),
    portal = await f.state(viewer);
  const inbox = await teamGet(f, 'team');
  const sent = f.sent.length;
  await workRepos(f);
  await f.call('work-save', f.manager, { ...workInput, revision: 5, assignee: '' }, { code: 400 });
  await f.call('work-save', f.manager, { ...workInput, revision: 5 });
  assert.deepEqual(await f.list(user), customer);
  assert.deepEqual((await f.state(viewer)).tickets, portal.tickets);
  assert.deepEqual((await teamGet(f, 'team')).projects, inbox.projects);
  assert.equal(f.sent.length, sent);
  const edited = await workItem(f);
  assert.equal(edited.assignee, workFields.assignee);
  assert.ok(edited.approved && edited.status === 'done' && edited.revision === 5);
  for (const data of [
    await f.home(viewer),
    await f.state(viewer),
    await readOverview(f.call, f.manager),
    f.events,
  ])
    for (const value of [workFields.assignee, workFields.due, 'Team/Repo', 'Team/API'])
      assert.ok(!JSON.stringify(data).includes(value));
});

test('work entries disappear at the project deadline and cannot be edited through a valid manager session', async (t) => {
  let clock = 2_000_000_000_000;
  t.mock.method(Date, 'now', () => clock);
  const f = await administration();
  await f.post(await f.login('one'));
  await workRepos(f);
  await f.call('work-save', f.manager, workInput);
  const key = { pk: rootPk, sk: 'BOARD' };
  const endsAt = seconds() + 10;
  await f.store.put({ ...(await f.store.get(key)), ttl: endsAt });
  await f.store.put({ pk: rootPk, sk: 'PILOT_WINDOW', endsAt });
  duringOverview(f.store, () => {
    clock = endsAt * 1000;
  });
  assert.deepEqual((await teamGet(f, 'work')).projects[0].tickets, []);
  for (const [route, input] of [
    ['work-save', workInput],
    ['work-sync', workKey],
  ])
    await f.call(route, f.manager, { ...input, workVersion: 1 }, { code: 410 });
});

test('GitHub refresh is explicit, versioned, cannot close a task, and clears stale states after relinking', async () => {
  const requests = [];
  let fail = false;
  const githubFetch = async (url, options) => {
    requests.push({ url, options });
    if (fail) return Response.json({}, { status: 404 });
    return Response.json(
      url.endsWith('/issues/42')
        ? {
            url,
            html_url: workFields.issue,
            repository_url: 'https://api.github.com/repos/Team/Repo',
            number: 42,
            state: 'open',
            title: 'Not stored',
          }
        : {
            url,
            html_url: workFields.pr,
            number: 43,
            state: 'closed',
            draft: false,
            merged: true,
            base: { repo: { full_name: 'Team/API', private: false } },
            body: 'Not stored',
          },
    );
  };
  const f = await administration(undefined, undefined, githubFetch);
  const keys = [];
  const save = f.store.save;
  f.store.save = async (...args) => {
    const { TransactItems } = boardTransaction('fixture', ...args);
    const { Put } = TransactItems.find((row) => row.Put?.Item.ticket === workKey.id);
    assert.equal(Put.ConditionExpression, 'attribute_not_exists(pk)');
    keys.push(Put.Item.sk);
    return save(...args);
  };
  const user = await f.login('one');
  await f.post(user);
  await workRepos(f);
  await f.call('work-save', f.manager, workInput);
  const sync = (workVersion, code = 200) =>
    f.call('work-sync', f.manager, { ...workKey, workVersion }, { code });
  await sync(0, 409);
  const initial = await workItem(f);
  assert.equal(initial.issueState, '');
  assert.equal(initial.prState, '');
  assert.equal(requests.length, 0);
  assert.deepEqual(await sync(1), { ok: true });
  assert.deepEqual(requests.map((r) => r.url).sort(), [
    'https://api.github.com/repos/Team/API/pulls/43',
    'https://api.github.com/repos/Team/Repo/issues/42',
  ]);
  for (const { options } of requests) {
    assert.equal(options.method ?? 'GET', 'GET');
    assert.equal(options.body, undefined);
    for (const header of ['authorization', 'cookie'])
      assert.equal(new Headers(options.headers).has(header), false);
  }
  const updated = await workItem(f);
  assert.equal(updated.workVersion, 2);
  assert.equal(updated.issueState, 'open');
  assert.equal(updated.prState, 'merged');
  assert.ok(Number.isFinite(Date.parse(updated.checkedAt)));
  assert.equal(updated.status, 'new');
  assert.equal(updated.revision, 1);
  assert.ok(!JSON.stringify(await f.store.get({ pk: rootPk, sk: 'BOARD' })).includes('Not stored'));
  fail = true;
  await sync(2, 502);
  assert.deepEqual(await workItem(f), updated);
  await f.call('work-save', f.manager, { ...workInput, workVersion: 2, issue: '', pr: workFields.pr + '1' });
  const relinked = await workItem(f);
  assert.equal(relinked.issueState, '');
  assert.equal(relinked.prState, '');
  assert.equal(relinked.checkedAt, '');
  assert.deepEqual(keys, ['EVENT#QA-001#1', 'WORK#QA-001#1', 'WORK#QA-001#2', 'WORK#QA-001#3']);
});

test('removing a repository checks linked work and the board version even before the first report', async () => {
  const f = await administration();
  const conditions = [];
  const manage = f.store.manage;
  f.store.manage = async (options) => {
    const { TransactItems } = adminTransaction('fixture', options);
    const guard = TransactItems.find((row) => row.ConditionCheck?.Key.sk === 'BOARD');
    if (guard) conditions.push(guard.ConditionCheck);
    return manage(options);
  };
  const detach = async (code = 200) => {
    const { registryVersion } = await teamGet(f, 'work');
    return f.call('work-repo', f.manager, { registryVersion, repos: 'Team/API' }, { code });
  };
  await workRepos(f);
  await detach();
  assert.equal(conditions.length, 1);
  assert.deepEqual(conditions[0].Key, { pk: rootPk, sk: 'BOARD' });
  assert.equal(conditions[0].ConditionExpression, 'attribute_not_exists(pk)');
  await f.post(await f.login('one'));
  await workRepos(f);
  await f.call('work-save', f.manager, workInput);
  await detach(409);
  assert.equal(conditions.length, 1);
  await f.call('work-save', f.manager, { ...workInput, workVersion: 1, issue: '' });
  await detach();
  assert.equal(conditions.length, 2);
  const current = await f.store.get({ pk: rootPk, sk: 'BOARD' });
  const guard = conditions[1];
  assert.deepEqual(guard.Key, { pk: rootPk, sk: 'BOARD' });
  assert.equal(guard.ConditionExpression, '#v = :v');
  assert.equal(guard.ExpressionAttributeNames['#v'], 'version');
  assert.equal(guard.ExpressionAttributeValues[':v'], current.version);
  assert.equal((await workItem(f)).pr, workFields.pr);
});

test('a changed manager grant cannot commit an in-flight work edit', async () => {
  const f = await administration();
  const user = await f.login('one');
  await f.post(user);
  await workRepos(f);
  const before = await f.list(f.manager);
  const save = f.store.save;
  f.store.save = async (...args) => {
    f.managerGrant.grantVersion = randomUUID();
    return save(...args);
  };
  await f.call('work-save', f.manager, workInput, { code: 409 });
  assert.deepEqual(await f.list(await f.login('admin')), before);
});

function external(f, options) {
  return assistantHttp(
    { origin, stage: 'testing', store: f.store },
    { path: '/team-tools', method: 'POST', ...options },
  );
}
test('gateway payloads require canonical base64, valid UTF-8 and the same 16 KiB bound', async () => {
  const f = await administration();
  const body = JSON.stringify({
    redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
    token_endpoint_auth_method: 'none',
  });
  const register = (raw) =>
    external(f, {
      path: '/oauth/register',
      headers: { 'content-type': 'application/json' },
      isBase64Encoded: true,
      raw,
    });
  const encoded = Buffer.from(body.padEnd(16384)).toString('base64');
  assert.equal((await register(encoded)).statusCode, 201);
  for (const raw of [
    encoded + '!',
    encoded.slice(0, -1),
    Buffer.from(body.padEnd(16385)).toString('base64'),
    Buffer.from([0xff]).toString('base64'),
    body,
  ]) {
    assert.equal((await register(raw)).statusCode, 400);
  }
});
for (const [provider, uri, mode] of [
  ['ChatGPT', 'https://chatgpt.com/connector_platform_oauth_redirect', 'manage'],
  ['Claude', 'https://claude.ai/api/mcp/auth_callback', 'manage'],
  ['Claude', 'https://claude.ai/api/mcp/auth_callback', 'execute'],
  ['Gemini', 'https://oauth-redirect.googleusercontent.com/r/example-project', 'read'],
  ['Gemini CLI', 'http://localhost:57003/oauth/callback', 'manage'],
])
  test(
    provider +
      ' ' +
      mode +
      ' authorization is bounded by subject, permissions, issuer, resource and current grant',
    async () => {
      const f = await administration();
      const { id } = await f.post(await f.login('one'));
      const client = async (redirect) =>
        external(f, {
          path: '/oauth/register',
          headers: { 'content-type': 'application/json' },
          raw: JSON.stringify({ redirect_uris: [redirect], token_endpoint_auth_method: 'none' }),
        });
      assert.equal((await client(uri + '?nested=bad')).statusCode, 400);
      const c = await client(uri);
      assert.equal(c.statusCode, 201);
      const client_id = JSON.parse(c.body).client_id;
      const verifier = nonce(),
        challenge = createHash('sha256').update(verifier).digest('base64url');
      const params = {
        response_type: 'code',
        redirect_uri: uri,
        client_id,
        state: nonce(),
        code_challenge_method: 'S256',
        code_challenge: challenge,
        resource: origin + '/team-tools',
        scope: 'qa.read qa.manage offline_access',
      };
      const request = new URLSearchParams(params).toString();
      const inspect = (options, code) =>
        f.call(
          'assistant-inspect',
          f.manager,
          { request: new URLSearchParams({ ...params, ...options }).toString() },
          { code },
        );
      for (const bad of [
        { redirect_uri: 'https://invalid.example.test' },
        { resource: origin + '/api' },
        { code_challenge_method: 'plain' },
        { scope: 'qa.admin' },
      ])
        await inspect(bad, 400);
      await f.call('assistant-inspect', await f.login('one'), { request }, { code: 403 });
      const data = await inspect({}, 200);
      assert.equal(data.provider, provider);
      await f.call(
        'assistant-authorize',
        f.manager,
        {
          request: new URLSearchParams({ ...params, scope: 'qa.read' }).toString(),
          version: data.version,
          mode: 'execute',
        },
        { code: 400 },
      );
      const allow = async (mode) =>
        new URL(
          (await f.call('assistant-authorize', f.manager, { request, version: data.version, mode })).redirect,
        );
      assert.equal((await allow('deny')).searchParams.get('error'), 'access_denied');
      assert.equal((await teamGet(f, 'assistants')).connections.length, 0);
      const dest = await allow(mode);
      assert.equal(dest.searchParams.get('iss'), origin);
      assert.equal(dest.searchParams.get('state'), params.state);
      const exchange = async (input, expected = 200) => {
        const r = await external(f, {
          path: '/oauth/token',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          isBase64Encoded: provider === 'Claude',
          raw: Buffer.from(new URLSearchParams({ client_id, ...input }).toString()).toString(
            provider === 'Claude' ? 'base64' : 'utf8',
          ),
        });
        assert.equal(r.statusCode, expected);
        return JSON.parse(r.body);
      };
      const tokenReq = {
        grant_type: 'authorization_code',
        code: dest.searchParams.get('code'),
        code_verifier: verifier,
        redirect_uri: uri,
      };
      await exchange({ ...tokenReq, code_verifier: nonce() }, 400);
      const token = await exchange(tokenReq);
      await exchange(tokenReq, 400);
      const tools = async (access, name, args, expected = 200) => {
        const r = await external(f, {
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + access },
          raw: JSON.stringify({
            id: 1,
            jsonrpc: '2.0',
            method: name ? 'tools/call' : 'tools/list',
            ...(name && { params: { name, arguments: args } }),
          }),
        });
        assert.equal(r.statusCode, expected);
        assert.ok(!r.body.includes(report.expected));
        return JSON.parse(r.body).result;
      };
      const toolCount = mode === 'read' ? 4 : mode === 'execute' ? 8 : 6;
      assert.equal((await tools(token.access_token)).tools.length, toolCount);
      await workRepos(f);
      await f.call('work-save', f.manager, {
        ...workInput,
        assistant: provider,
        assistantMode: 'investigate',
      });
      const list = await tools(token.access_token, 'qa_list_tickets', {});
      assert.equal(list.structuredContent.tickets[0].id, id);
      assert.equal(list.structuredContent.tickets[0].assigned, true);
      for (const value of [workFields.assignee, workFields.due, 'Team/Repo', 'Team/API'])
        assert.ok(!JSON.stringify(list).includes(value));
      const work = await tools(token.access_token, 'qa_get_work_context', { project, id });
      assert.equal(work.isError, false);
      assert.equal(work.structuredContent.priority, workFields.priority);
      assert.equal(work.structuredContent.due, workFields.due);
      assert.deepEqual(work.structuredContent.issue, { repositorySlot: 1, number: 42, state: null });
      assert.deepEqual(work.structuredContent.pr, { repositorySlot: 2, number: 43, state: null });
      assert.equal(work.structuredContent.deployment, null);
      assert.equal(work.structuredContent.url, origin + '/projects?project=' + project + '#work/' + id);
      const inbox = await tools(token.access_token, 'qa_list_implementation', {});
      const mine = await tools(token.access_token, 'qa_list_implementation', { assistant: 'current' });
      assert.equal(mine.structuredContent.tasks[0].assistant, provider);
      assert.equal(work.structuredContent.assistantMode, 'investigate');
      assert.equal(
        (await tools(token.access_token, 'qa_list_implementation', { assistant: 'unassigned' }))
          .structuredContent.total,
        0,
      );
      assert.equal(inbox.structuredContent.total, 1);
      const [task] = inbox.structuredContent.tasks;
      assert.equal(task.id, id);
      assert.equal(task.workVersion, 1);
      assert.equal(task.implementationReady, true);
      assert.equal(task.priority, workFields.priority);
      assert.deepEqual(task.pr, work.structuredContent.pr);
      assert.equal(
        (await tools(token.access_token, 'qa_get_work_context', { project, id, revision: 1, workVersion: 0 }))
          .isError,
        true,
      );
      for (const value of [workFields.assignee, 'Team/Repo', 'Team/API', 'github.com'])
        assert.ok(!JSON.stringify([work, inbox]).includes(value));
      assert.equal((await teamGet(f, 'team')).projects[0].tickets[0].read, false);
      const missing = await tools(token.access_token, 'qa_get_work_context', { project: 'absent', id });
      assert.equal(missing.isError, true);
      const inputs = { project, id, revision: 1 };
      if (mode !== 'read') {
        const mark = await tools(token.access_token, 'qa_mark_read', { ...inputs, read: true });
        assert.equal(mark.structuredContent.ok, true);
        assert.equal((await teamGet(f, 'team')).projects[0].tickets[0].read, true);
        const proposal = await tools(token.access_token, 'qa_prepare_status', { ...inputs, status: 'doing' });
        assert.match(JSON.stringify(proposal), /assistants#project=/);
        assert.equal((await f.list(f.manager))[0].status, 'new');
      } else {
        await tools(token.access_token, 'qa_mark_read', { ...inputs, read: true });
        assert.equal((await teamGet(f, 'team')).projects[0].tickets[0].read, false);
      }
      const renewal = { grant_type: 'refresh_token', refresh_token: token.refresh_token };
      const target = { ...inputs, workVersion: 1 };
      const transactions = [];
      const save = f.store.save;
      f.store.save = async (...args) => {
        if (args[3].executionId) transactions.push(boardTransaction('fixture', ...args).TransactItems);
        return save(...args);
      };
      const start = await tools(token.access_token, 'qa_start_execution', target);
      if (mode !== 'execute') {
        assert.equal(start, undefined);
        assert.equal((await workItem(f)).execution, undefined);
      }
      const next = await exchange(renewal);
      await exchange(renewal, 400);
      assert.equal((await tools(next.access_token)).tools.length, toolCount);
      const [link] = (await teamGet(f, 'assistants')).connections;
      assert.equal(link.canExecute === true, mode === 'execute');
      if (mode === 'execute') {
        assert.equal(start.isError, false);
        const { executionId, sequence } = start.structuredContent;
        assert.equal(sequence, 1);
        assert.equal(start.structuredContent.status, 'running');
        const again = await tools(next.access_token, 'qa_start_execution', target);
        assert.deepEqual(start, again);
        const reportInput = {
          ...target,
          executionId,
          sequence,
          status: 'testing',
          passed: 3,
          failed: 1,
          skipped: 2,
          summary: 'test_failure',
        };
        const progress = (patch) =>
          tools(next.access_token, 'qa_report_execution', { ...reportInput, ...patch });
        assert.equal((await progress({ summary: 'Private details' })).isError, true);
        assert.equal((await progress({ workVersion: 0 })).isError, true);
        const testing = await progress();
        assert.equal(testing.structuredContent.sequence, 2);
        assert.deepEqual(await progress(), testing);
        assert.equal((await progress({ passed: 5 })).isError, true);
        const { execution } = await workItem(f);
        assert.equal(execution.sequence, 2);
        assert.equal(execution.assistant, provider);
        assert.equal(execution.failed, 1);
        assert.equal(execution.history.length, 2);
        assert.match(execution.summary, /fallos/);
        assert.ok(!Object.hasOwn(execution, 'owner'));
        const context = await tools(next.access_token, 'qa_get_work_context', target);
        const tasks = await tools(next.access_token, 'qa_list_implementation', { assistant: 'current' });
        for (const projection of [
          context.structuredContent.execution,
          tasks.structuredContent.tasks[0].execution,
        ]) {
          assert.equal(projection.status, 'testing');
          assert.equal(projection.sequence, 2);
          for (const name of ['history', 'owner', 'summary']) assert.ok(!Object.hasOwn(projection, name));
        }
        const reporter = await f.login('one');
        assert.equal((await f.list(reporter))[0].execution, undefined);
        assert.equal((await teamGet(f, 'team')).projects[0].tickets[0].execution, undefined);
        assert.equal((await f.list(f.manager))[0].status, 'new');
        const cancel = { ...target, executionId, sequence: 2 };
        for (const other of [reporter, await f.login('ops')])
          await f.call('execution-cancel', other, cancel, { code: 403 });
        await f.call('execution-cancel', f.manager, cancel, { headers: { 'x-qa-csrf': 'wrong' }, code: 403 });
        await f.call('execution-cancel', f.manager, { ...cancel, sequence: 1 }, { code: 409 });
        assert.deepEqual(await f.call('execution-cancel', f.manager, cancel), { ok: true });
        assert.deepEqual(await f.call('execution-cancel', f.manager, cancel), { ok: true });
        assert.equal((await workItem(f)).execution.status, 'cancelled');
        assert.equal((await progress({ sequence: 2 })).isError, true);
        assert.equal((await tools(next.access_token, 'qa_start_execution', target)).isError, true);
        assert.equal(transactions.length, 3);
        const [access, member, connection] = transactions[0].map((x) => x.ConditionCheck);
        assert.equal(access.Key.sk, 'ACCESS');
        assert.match(access.ConditionExpression, /contains/);
        assert.ok(Object.values(access.ExpressionAttributeValues).includes('qa.manage'));
        assert.ok(Object.values(member.ExpressionAttributeNames).includes('manageLandings'));
        assert.equal(connection.Key.sk, provider);
        assert.ok(Object.values(connection.ExpressionAttributeNames).includes('canExecute'));
        for (const [i, tx] of transactions.entries()) {
          const event = tx.find((op) => op.Put?.Item.executionId)?.Put;
          assert.equal(event.Item.sk, 'EXECUTION#' + executionId + '#' + (i + 1));
          assert.ok(event.Item.ttl > seconds());
          assert.ok(!Object.hasOwn(event.Item, 'summary'));
          assert.match(event.ConditionExpression, /attribute_not_exists/);
        }
        const restricted = await exchange({
          grant_type: 'refresh_token',
          refresh_token: next.refresh_token,
          scope: 'qa.read',
        });
        assert.equal((await tools(restricted.access_token)).tools.length, 4);
        assert.equal(await tools(restricted.access_token, 'qa_start_execution', target), undefined);
      }
      await f.call('assistant-revoke', f.manager, { provider, version: link.version });
      await tools(next.access_token, 'qa_start_execution', target, 401);
      await tools(next.access_token, 'qa_get_work_context', { project, id }, 401);
      await tools(next.access_token, 'qa_list_implementation', {}, 401);
      await tools(next.access_token, null, null, 401);
      await tools(token.access_token, null, null, 401);
      await exchange({ ...renewal, refresh_token: next.refresh_token }, 400);
    },
  );

async function assignmentFixture() {
  const messages = [];
  const github = async (url) =>
    Response.json({
      url,
      html_url: workFields.issue,
      repository_url: 'https://api.github.com/repos/Team/Repo',
      number: 42,
      state: 'open',
    });
  const f = await administration(undefined, async (m) => messages.push(m), github);
  await f.store.put({ ...(await f.store.get(REGISTRY)), followup: true, invitations: true });
  const reader = await f.login('one');
  const operator = await f.login('ops');
  f.grant('recipient', 'operator').manageLandings = true;
  const owner = await f.login('recipient');
  const mine = () => teamGet(f, 'work', owner);
  const item = async () => (await mine()).projects[0].tickets[0];
  const alias = (await mine()).me;
  const edit = async (values = {}, code = 200) => {
    const registryVersion = (await f.store.get(REGISTRY)).version;
    const body = { alias, name: 'Equipo web', active: 'yes', registryVersion, ...values };
    await f.call('work-collaborator', f.manager, body, { code });
    return body;
  };
  const mail = (action, extra = {}, code = 200) =>
    f.call('assignment-mail', owner, { action, ...extra }, { code });
  const subscribe = async () => {
    await edit();
    const sent = await mail('request', { email: 'team@example.test' });
    assert.equal(sent.pending, true);
    const proof = messages.pop();
    assert.equal(proof.kind, 'assignment-verify');
    assert.equal((await mail('confirm', { code: proof.code })).active, true);
    assert.equal((await mail('status')).active, true);
  };
  return { ...f, reader, operator, owner, mine, item, alias, edit, mail, subscribe, messages };
}

test('directory edits are scoped, versioned and independent of membership or client data', async () => {
  const f = await assignmentFixture();
  const draft = { alias: f.alias, name: 'Coordinación', active: 'yes', registryVersion: 1 };
  const plan = { ...workInput, assignee: f.alias, issue: '', pr: '' };
  assert.deepEqual((await f.mine()).collaborators, []);
  const initial = await f.mail('status');
  assert.equal(initial.registered, false);
  assert.equal(initial.active, false);
  await f.mail('request', { email: 'team@example.test' }, 409);
  for (const user of [f.operator, f.reader]) {
    await f.call('work-collaborator', user, draft, { code: 403 });
    await f.call('work-ack', user, workKey, { code: 403 });
    await f.call('assignment-mail', user, { action: 'status' }, { code: 403 });
  }
  await f.call('work-collaborator', f.manager, draft, { headers: { 'x-qa-csrf': 'wrong' }, code: 403 });
  await f.call(
    'assignment-mail',
    f.owner,
    { action: 'disable' },
    { headers: { 'x-qa-csrf': 'wrong' }, code: 403 },
  );
  for (const patch of [
    { alias: '' },
    { name: '' },
    { active: 'maybe' },
    { role: 'operator' },
    { name: 'person@example.test' },
  ])
    await f.edit(patch, 400);
  const first = await f.edit();
  await f.edit(first, 409);
  const name = 'Diseño web';
  await f.edit({ alias: f.alias.toUpperCase(), name });
  assert.deepEqual((await f.mine()).collaborators, [{ alias: f.alias, name, active: true }]);
  assert.equal((await f.mail('status')).registered, true);
  await f.post(f.reader);
  await f.edit({ name, active: 'no' });
  assert.equal((await f.mail('status')).registered, false);
  await f.call('work-save', f.manager, plan, { code: 409 });
  await f.call(
    'update',
    f.manager,
    { ...internal, id: workKey.id, revision: 1, status: 'doing', assignee: f.alias },
    { code: 409 },
  );
  await f.edit({ name });
  await f.call('work-save', f.manager, plan);
  await f.edit({ name, active: 'no' });
  await f.call('work-save', f.manager, { ...plan, workVersion: 1, priority: 'low' });
  assert.equal((await f.item()).assignee, f.alias);
  for (const user of [f.reader, f.operator]) {
    const response = await f.call('state', user);
    assert.ok(!JSON.stringify(response).includes(name));
    assert.ok(!Object.hasOwn(response, 'collaborators'));
  }
  assert.ok(!JSON.stringify(await f.list(f.reader)).includes(f.alias));
  assert.deepEqual(f.messages, []);
});

test('recipient-only work acknowledgements and mail survive priority changes and GitHub refresh', async () => {
  const f = await assignmentFixture();
  await f.subscribe();
  await f.post(f.reader);
  await workRepos(f);
  const plan = { ...workInput, assignee: f.alias.toUpperCase(), pr: '' };
  await f.call('work-save', f.manager, plan);
  const assigned = await f.item();
  assert.equal(assigned.assignee, f.alias);
  assert.equal(assigned.assignmentUnread, true);
  assert.ok(Number.isFinite(Date.parse(assigned.assignmentAt)));
  assert.ok(!Object.hasOwn(assigned, 'assignmentId'));
  const overview = await teamGet(f, 'work');
  const [other] = overview.projects[0].tickets;
  assert.equal(other.assignmentAt, '');
  assert.equal(other.assignmentUnread, false);
  assert.ok(!JSON.stringify(overview).includes('team@example.test'));
  assert.ok(!JSON.stringify(f.events).includes('team@example.test'));
  assert.equal((await f.call('assignment-mail', f.manager, { action: 'status' })).active, false);
  assert.deepEqual(
    f.messages.map((x) => x.kind),
    ['assignment'],
  );
  const first = { ...workKey, workVersion: assigned.workVersion };
  await f.call('work-ack', f.manager, first, { code: 403 });
  await f.call('work-save', f.manager, { ...plan, ...first, priority: 'medium' });
  await f.call('work-ack', f.owner, first, { code: 409 });
  const pending = await f.item();
  assert.equal(pending.assignmentUnread, true);
  assert.equal(pending.assignmentAt, assigned.assignmentAt);
  await f.call('work-sync', f.manager, { ...first, workVersion: pending.workVersion });
  const synced = await f.item();
  assert.equal(synced.issueState, 'open');
  assert.equal(synced.assignmentAt, assigned.assignmentAt);
  assert.equal(synced.assignmentUnread, true);
  const current = { ...first, workVersion: synced.workVersion };
  await f.call('work-ack', f.owner, current);
  assert.equal((await f.item()).assignmentUnread, false);
  await f.call('work-save', f.manager, { ...plan, ...current, priority: 'low' });
  const latest = await f.item();
  assert.equal(latest.assignmentUnread, false);
  assert.equal(latest.assignmentAt, assigned.assignmentAt);
  assert.deepEqual(
    f.messages.map((x) => x.kind),
    ['assignment'],
  );
  assert.equal((await teamGet(f, 'team', f.owner)).projects[0].tickets[0].read, false);
  assert.equal((await f.list(f.reader))[0].revision, 1);
});

test('board updates create new assignment notices only when the assignee changes', async () => {
  const f = await assignmentFixture();
  await f.subscribe();
  await f.post(f.reader);
  const change = async (assignee, status) => {
    const [card] = await f.list(f.manager);
    await f.call('update', f.manager, {
      ...internal,
      id: card.id,
      revision: card.revision,
      workVersion: card.workVersion ?? 0,
      status,
      assignee,
    });
    return f.item();
  };
  const assigned = await change(f.alias, 'doing');
  assert.equal(assigned.assignmentUnread, true);
  assert.equal(assigned.assignee, f.alias);
  await f.call('work-ack', f.owner, {
    id: assigned.id,
    revision: assigned.revision,
    workVersion: assigned.workVersion,
  });
  assert.equal((await change(f.alias, 'verify')).assignmentUnread, false);
  assert.deepEqual(
    f.messages.map((x) => x.kind),
    ['assignment'],
  );
  const reassigned = await change('Otro equipo', 'doing');
  assert.equal(reassigned.assignmentAt, '');
  assert.equal(reassigned.assignmentUnread, false);
  await f.call(
    'work-ack',
    f.owner,
    { id: reassigned.id, revision: reassigned.revision, workVersion: reassigned.workVersion },
    { code: 403 },
  );
  assert.equal((await change(f.alias, 'verify')).assignmentUnread, true);
  assert.deepEqual(
    f.messages.map((x) => x.kind),
    ['assignment', 'assignment'],
  );
  await f.mail('disable');
  await change('Otro equipo', 'doing');
  assert.equal((await change(f.alias, 'verify')).assignmentUnread, true);
  assert.equal(f.messages.length, 2);
});

// The only public write path is a direct, explicit permanent-manager submission.
test('Issue publication rejects temporary sessions and cross-origin writes before any GitHub access', async () => {
  const f = await administration(undefined, undefined, () => assert.fail());
  const client = await f.login('one');
  await f.post(client);
  for (const route of ['work-issue', 'work-issue-reset']) {
    for (const user of [f.manager, client, await f.login('ops')])
      await f.call(route, user, workKey, { code: 403 });
    await f.call(route, f.manager, workKey, { headers: { 'x-qa-csrf': 'wrong' }, code: 403 });
    await f.call(route, f.manager, workKey, { headers: { origin: landingOrigin }, code: 403 });
  }
});
test('a permanent manager publishes the preview exactly once, recovers uncertain creates and never sends QA text', async (t) => {
  const { generateKeyPairSync } = await import('node:crypto');
  const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    format: 'pem',
    type: 'pkcs1',
  });
  const f = await administration();
  const user = await f.login('one');
  await f.post(user);
  await workRepos(f);
  const username = 'qa-preview',
    sub = randomUUID(),
    password = randomUUID(),
    repo = 'Team/Repo';
  const registry = await f.store.get(REGISTRY);
  const gh = {
    slug: 'qa-example',
    keyVersion: randomUUID(),
    installed: [repo],
    writable: [repo],
    automatic: true,
  };
  await f.store.put({ ...registry, github: gh });
  await f.store.put({
    pk: rootPk,
    sk: 'MEMBER#' + sub,
    role: 'operator',
    active: true,
    manageLandings: true,
    permanent: true,
    username,
    grantVersion: randomUUID(),
  });
  const auth = {
    current: async (name) => (name === username ? sub : undefined),
    login: async (name, p) => (name === username && p === password ? sub : undefined),
  };
  let posts = 0,
    grants = 0,
    fail = false;
  const issue = 'https://github.com/Team/Repo/issues/84',
    base = 'https://api.github.com/repos/Team/Repo';
  const token = randomUUID();
  const draft = { title: 'Ajustar el botón principal', body: 'Alinear con el título.' };
  const permissions = { issues: 'write', metadata: 'read' };
  const githubFetch = async (endpoint, opts) => {
    if (endpoint === base + '/installation')
      return Response.json({
        id: 19,
        app_id: 27,
        account: { login: 'Team' },
        permissions: { ...permissions, pull_requests: 'read' },
        suspended_at: null,
      });
    if (endpoint === 'https://api.github.com/app/installations/19/access_tokens') {
      grants++;
      assert.deepEqual(JSON.parse(opts.body), { repositories: ['Repo'], permissions: { issues: 'write' } });
      return Response.json(
        {
          token,
          permissions,
          expires_at: new Date(Date.now() + 300000).toISOString(),
          repositories: [{ full_name: repo }],
        },
        { status: 201 },
      );
    }
    assert.equal(endpoint, base + '/issues');
    assert.equal(opts.method, 'POST');
    assert.equal(opts.headers.authorization, 'Bearer ' + token);
    assert.deepEqual(JSON.parse(opts.body), draft);
    posts++;
    if (fail) throw Error('synthetic outage');
    return Response.json(
      { number: 84, state: 'open', url: base + '/issues/84', html_url: issue, repository_url: base },
      { status: 201 },
    );
  };
  const api = createService({
    store: f.store,
    auth,
    origin,
    stage: 'testing',
    githubFetch,
    getGitHub: async () => ({ appId: '27', privateKey }),
  });
  const headers = { origin, 'content-type': 'application/json' };
  const login = await api({
    method: 'POST',
    path: '/api/administrator',
    headers,
    raw: JSON.stringify({ project, username, password }),
  });
  assert.equal(login.statusCode, 200);
  const cookies = [login.cookies[0].split(';')[0]];
  headers['x-qa-csrf'] = JSON.parse(login.body).csrf;
  const request = (action, input) =>
    api({
      method: 'POST',
      path: '/api/' + action,
      headers,
      cookies,
      raw: JSON.stringify({ project, ...input }),
    });
  const send = (overrides = {}) =>
    request('work-issue', { ...workKey, repo, confirm: 'publish', ...draft, ...overrides });
  const before = await f.list(user);
  for (const patch of [
    { confirm: 'no' },
    { repo: 'Other/Repo' },
    { title: 'abc' },
    { body: '@account' },
    { body: 'https://example.test/path' },
    { body: '<a>' },
    { body: 'mail@example.test' },
    { body: 'token: text' },
    { note: 'private' },
    { workVersion: 5 },
    { revision: 4 },
  ]) {
    const response = await send(patch);
    assert.ok(
      [400, 403, 409].includes(response.statusCode),
      JSON.stringify([Object.keys(patch), response.statusCode, response.body]),
    );
  }
  assert.equal(grants, 0);
  let at = Date.now();
  t.mock.method(Date, 'now', () => at);
  fail = true;
  const ambiguous = await send();
  assert.equal(ambiguous.statusCode, 409);
  assert.ok(!ambiguous.body.includes('outage'));
  assert.equal(posts, 1);
  const waiting = await workItem(f);
  assert.equal(waiting.issuePending, true);
  assert.equal(waiting.issuePendingRepo, repo);
  assert.equal((await send({ workVersion: 1 })).statusCode, 409);
  const reset = () => request('work-issue-reset', { ...workKey, workVersion: 1, confirm: 'checked' });
  assert.equal((await reset()).statusCode, 409);
  at += 31000;
  assert.equal((await reset()).statusCode, 200);
  fail = false;
  const create = () => send({ workVersion: 2 });
  const responses = await Promise.all([create(), create()]);
  assert.deepEqual(responses.map((r) => r.statusCode).sort(), [200, 409]);
  assert.deepEqual(JSON.parse(responses.find((r) => r.statusCode === 200).body), { ok: true, issue });
  assert.equal((await create()).statusCode, 409);
  assert.equal(posts, 2);
  const result = await workItem(f);
  assert.equal(result.issue, issue);
  assert.equal(result.issueState, 'open');
  assert.equal(result.developmentState, 'todo');
  assert.equal(result.workVersion, 4);
  assert.equal(result.issuePending, undefined);
  assert.deepEqual(await f.list(user), before);
  assert.ok(!JSON.stringify(f.events).includes(draft.title));
});

async function approvedGroup() {
  const f = await followup();
  await enableRounds(f.store);
  const refs = [];
  for (let i = 0; i < 2; i++) {
    const { id } = await f.post(f.reporter);
    await propose(f.call, f.manager, id);
    await f.call('decision', f.reporter, { id, revision: 4, decision: 'approve' });
    refs.push({ id, revision: 5, workVersion: 0 });
  }
  const title = 'Ajustes de navegación',
    summary = 'Navegación en móvil\n\nMás contraste',
    changes = ['Menú más legible', 'Mejor contraste'];
  const prepare = { refs, title, summary, changes, reviewed: 'yes' };
  const receipt = {
    orgId: 'studio',
    projectId: 'app',
    releaseId: randomUUID(),
    revision: 1,
    version: 1,
    digest: hash(JSON.stringify([title, summary, changes])),
    status: 'draft',
    published: null,
  };
  const request = (name, body, code = 200, user = f.manager) =>
    f.call('delivery-' + name, user, body, { code });
  const projectRow = async () => (await teamGet(f, 'work')).projects.find((p) => p.id === project);
  return { f, refs, request, prepare, receipt, projectRow };
}

test('a reviewed delivery reserves current approvals atomically and synchronizes only its own release', async () => {
  const { f, refs, request, prepare, receipt, projectRow } = await approvedGroup();
  const mails = f.sent.length;
  const baseline = await f.list(f.reporter);
  const transactions = [];
  const save = f.store.save;
  f.store.save = async (...args) => {
    const { TransactItems } = boardTransaction('fixture', ...args);
    const audit = TransactItems.find((row) => row.Put?.Item.deliveryId)?.Put.Item;
    assert.ok(audit.sk.startsWith('DELIVERY#'));
    assert.ok(!JSON.stringify(audit).includes(prepare.title));
    transactions.push(TransactItems);
    return save(...args);
  };
  assert.ok((await projectRow()).tickets.every((t) => t.deliveryReady));
  const suggestion = (await request('preview', { refs })).copy;
  assert.equal(suggestion.changes.length, 2);
  for (const forbidden of [refs[0].id, report.expected, proposal, internal.evidence, internal.note])
    assert.ok(!JSON.stringify(suggestion).includes(forbidden));
  assert.equal(transactions.length, 0);
  const { delivery } = await request('prepare', prepare);
  const { id } = delivery;
  assert.deepEqual(delivery.refs, refs);
  assert.equal(delivery.receipt, null);
  assert.equal(delivery.stale, false);
  const row = await projectRow();
  assert.deepEqual(row.deliveries, [delivery]);
  assert.equal(
    row.tickets.some((t) => t.deliveryReady),
    false,
  );
  assert.equal(JSON.stringify(row).includes(prepare.changes[0]), false);
  assert.equal((await teamGet(f, 'team')).projects[0].deliveries, undefined);
  assert.equal((await teamGet(f, 'overview')).projects[0].deliveries, undefined);
  assert.ok((await f.list(f.manager)).every((t) => !t.releaseDraft));
  await f.call('release-draft', f.manager, refs[0], { code: 409 });
  await request('prepare', prepare, 409);
  const { copy } = await request('copy', { id });
  assert.deepEqual(copy, {
    type: 'qa-draft-v1',
    title: prepare.title,
    summary: prepare.summary,
    changes: prepare.changes,
  });
  const sync = (extra = {}, code = 200) => request('sync', { id, receipt: { ...receipt, ...extra } }, code);
  await sync({ digest: hash('wrong') }, 409);
  await sync({ published: true }, 400);
  await sync({ releaseId: 'bad/id' }, 400);
  await sync({ title: 'untrusted' }, 400);
  assert.equal((await sync()).delivery.history.length, 1);
  const claim = transactions.at(-1).find((t) => t.Put?.Item.sk === 'LINK')?.Put;
  assert.ok(claim.Item.pk.startsWith('QA-RELEASE#') && claim.Item.ttl > seconds());
  assert.ok(!claim.Item.pk.includes(receipt.releaseId));
  await sync();
  assert.equal(transactions.length, 2);
  await request('copy', { id }, 409);
  await request('cancel', { id }, 409);
  await sync({ releaseId: randomUUID() }, 409);
  await sync({ projectId: 'other' }, 409);
  await sync({ status: 'accepted' }, 409);
  await sync({ status: 'pending_review', version: 2 });
  await sync({}, 409);
  await sync({ version: 3, status: 'changes_requested' });
  const revised = { revision: 2, version: 4, digest: hash('revised') };
  assert.ok((await sync(revised)).delivery.changed);
  const accepted = { ...revised, status: 'accepted', version: 6 };
  await sync(accepted);
  const published = (await sync({ ...accepted, published: true })).delivery;
  assert.equal(published.history.length, 6);
  assert.equal(published.receipt.published, true);
  await sync(accepted);
  assert.equal((await projectRow()).deliveries[0].receipt.published, true);
  await sync({ ...accepted, published: false });
  await sync({ ...accepted, version: 7, status: 'draft' }, 409);
  assert.equal((await projectRow()).deliveries[0].receipt.published, false);
  assert.deepEqual(await f.list(f.reporter), baseline);
  assert.equal(f.sent.length, mails);
});

test('delivery operations enforce roles, project boundaries, current revisions, copy limits and safe cancellation', async () => {
  const { f, refs, request, prepare, receipt, projectRow } = await approvedGroup();
  for (const user of [f.reporter, await f.login('ops')])
    for (const op of ['preview', 'prepare', 'copy', 'cancel', 'sync']) await request(op, {}, 403, user);
  await f.call('delivery-prepare', f.manager, prepare, { headers: { 'x-qa-csrf': 'bad' }, code: 403 });
  await f.call(
    'delivery-preview',
    f.manager,
    {},
    {
      raw: JSON.stringify({ project, refs }).replace('"revision":5', '"revision":4,"revision":5'),
      code: 400,
    },
  );
  for (const invalid of [
    [],
    [refs[0], refs[0]],
    [{ ...refs[0], project: 'elsewhere' }],
    Array(31).fill(refs[0]),
    ['wrong'],
  ])
    await request('preview', { refs: invalid }, 400);
  for (const invalid of [{ revision: 3 }, { workVersion: 3 }, { id: 'QA-099' }])
    await request('preview', { refs: [refs[0], { ...refs[1], ...invalid }] }, 409);
  for (const invalid of [
    { reviewed: 'no' },
    { changes: ['one'] },
    { changes: ['one', 'QA-003'] },
    { changes: ['a\nb', 'ok'] },
    { summary: 'demo@example.test' },
  ])
    await request('prepare', { ...prepare, ...invalid }, 400);
  const {
    delivery: { id },
  } = await request('prepare', prepare);
  await f.call('update', f.manager, { ...internal, id: refs[0].id, status: 'doing', revision: 5 });
  assert.ok((await projectRow()).deliveries[0].stale);
  await request('copy', { id }, 409);
  await request('sync', { id, receipt }, 409);
  await request('cancel', { id });
  await request('copy', { id }, 404);
  const remaining = (await projectRow()).tickets.filter((t) => t.deliveryReady);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, refs[1].id);
  const long = { ...prepare, refs: [refs[1]], summary: '漢'.repeat(4500), changes: ['Legibilidad'] };
  const group = (await request('prepare', long)).delivery;
  assert.equal((await request('copy', { id: group.id })).copy.summary, long.summary);
});

async function trackedDelivery(mode = 'both') {
  const context = await approvedGroup();
  const { prepare, request, receipt, f } = context;
  const {
    delivery: { id },
  } = await request('prepare', prepare);
  const { watch, delivery } = await request('sync', { id, receipt, automatic: mode, watchId: '' });
  const hook = (key, body, extra = {}, deps = {}) =>
    logsWebhook(
      { stage: 'testing', store: f.store, ...deps },
      {
        headers: { 'content-type': 'application/json', 'x-qa-watch': key },
        requestContext: { http: { method: 'POST', sourceIp: 'local' } },
        body: typeof body === 'string' ? body : JSON.stringify(body),
        ...extra,
      },
    );
  const { published, ...data } = receipt;
  const release = { kind: 'release', ...data };
  const publication = {
    kind: 'publication',
    orgId: receipt.orgId,
    projectId: receipt.projectId,
    releaseId: receipt.releaseId,
    revision: 1,
    publicationVersion: 1,
    published: true,
  };
  const current = async () => (await context.projectRow()).deliveries.find((d) => d.id === id);
  return { ...context, hook, watch, delivery, id, release, publication, current };
}

test('automatic delivery notices are scoped, deduplicated and joined by accepted revision', async () => {
  const { f, current, hook, watch, delivery, release, publication } = await trackedDelivery();
  const { publicationKey: p, releaseKey: r } = watch;
  const before = await f.list(f.reporter);
  const mails = f.sent.length;
  assert.notEqual(p, r);
  assert.ok(watch.expiresAt <= seconds() + 7200);
  assert.equal(delivery.tracking.publication, true);
  assert.equal(await hook(p, release), 403);
  assert.equal(await hook(r, publication), 403);
  assert.equal(await hook(r, { ...release, orgId: 'another' }), 403);
  assert.equal(await hook(p, { ...publication, releaseId: 'another' }), 403);
  assert.equal(await hook(r, { ...release, published: null }), 400);
  assert.equal(await hook(r, { ...release, published: true }), 400);
  assert.equal(await hook(r, { ...release, summary: 'unwanted' }), 400);
  assert.equal(await hook(r, JSON.stringify(release).replace('{', '{"kind":"release",')), 400);
  assert.equal(await hook(p, { ...publication, publicationVersion: 0 }), 400);
  assert.equal(await hook(p, publication, { cookies: ['a=b'] }), 400);
  assert.equal(await hook(p, publication, { rawQueryString: 'x=1' }), 400);
  assert.equal(await hook(p, publication, {}, { stage: 'development' }), 404);
  assert.equal(await hook(r, release), 200);
  assert.equal(await hook(p, publication), 200);
  const captured = await current();
  assert.ok(captured.tracking.releaseAt && captured.tracking.publicationAt);
  assert.equal(captured.receipt.published, null);
  assert.equal(captured.history.length, 1);
  const accepted = { ...release, status: 'accepted', version: 3 };
  const save = f.store.save;
  let races = 0;
  f.store.save = async (...args) => {
    if (races++ === 0) throw Object.assign(new Error(), { name: 'TransactionCanceledException' });
    return save(...args);
  };
  assert.equal(await hook(r, accepted), 200);
  assert.equal(races, 2);
  assert.equal((await current()).receipt.published, true);
  const count = f.events.length;
  assert.equal(await hook(r, accepted), 200);
  assert.equal(await hook(p, publication), 200);
  assert.equal(await hook(r, release), 200);
  assert.equal(await hook(p, { ...publication, publicationVersion: 0, published: false }), 200);
  assert.equal(f.events.length, count);
  assert.equal(await hook(r, { ...accepted, status: 'draft' }), 409);
  assert.equal(await hook(p, { ...publication, published: false }), 409);
  assert.equal(await hook(p, { ...publication, publicationVersion: 2, published: false }), 200);
  const final = await current();
  assert.equal(final.receipt.published, false);
  assert.equal(final.history.length, 3);
  assert.equal(final.history.at(-1).automatic, true);
  for (const secret of [p, r, hash(p), hash(r)])
    assert.ok(!JSON.stringify([final, f.events]).includes(secret));
  assert.equal(f.sent.length, mails);
  assert.deepEqual(await f.list(f.reporter), before);
});

test('rotation, pause and stop fence old automatic credentials independently of the editor', async () => {
  const { f, hook, watch, delivery, id, receipt, request, release, current } = await trackedDelivery();
  const { releaseKey: r, publicationKey: p } = watch;
  await request('sync', { id, receipt, automatic: 'both', watchId: '' }, 409);
  const watchId = delivery.tracking.id;
  const replacement = await request('sync', { id, receipt, automatic: 'release', watchId });
  assert.equal(replacement.watch.publicationKey, undefined);
  await request('stop', { id, watchId }, 409);
  for (const key of [r, p])
    assert.equal(await f.store.get({ pk: 'LOC-WATCH#' + hash(key), sk: 'HOOK' }), undefined);
  assert.equal(await hook(r, release), 403);
  const fresh = replacement.watch.releaseKey;
  const registry = await f.store.get(REGISTRY);
  registry.projects.find((p) => p.id === project).enabled = false;
  await f.store.put(registry);
  assert.equal(await hook(fresh, release), 409);
  await request('stop', { id, watchId: replacement.delivery.tracking.id });
  registry.projects.find((p) => p.id === project).enabled = true;
  await f.store.put(registry);
  assert.equal(await hook(fresh, release), 403);
  assert.equal((await current()).tracking, undefined);
  assert.equal((await current()).history.length, 1);
});
test('manager authorization, expiration and ticket revision are rechecked on every notice', async () => {
  const { f, hook, watch, release } = await trackedDelivery('release');
  const key = watch.releaseKey;
  const row = await f.store.get({ pk: 'LOC-WATCH#' + hash(key), sk: 'HOOK' });
  const grant = await f.store.get({ pk: rootPk, sk: 'MEMBER#' + row.sub });
  for (const patch of [
    { webOnly: true },
    { active: false },
    { manageLandings: false },
    { grantVersion: randomUUID() },
    { ttl: seconds() },
  ]) {
    await f.store.put({ ...grant, ...patch });
    assert.equal(await hook(key, release), 403);
  }
  await f.store.put(grant);
  await f.store.put({ ...row, ttl: seconds() });
  assert.equal(await hook(key, release), 403);
  await f.store.put(row);
  const board = await f.store.get({ pk: row.boardPk, sk: 'BOARD' });
  await f.call('update', f.manager, { ...internal, id: board.tickets[0].id, status: 'doing', revision: 5 });
  assert.equal(await hook(key, release), 409);
});

test('a hook granted by a permanent manager still requires the active Cognito identity', async () => {
  const { f, hook, watch, release } = await trackedDelivery('release');
  const key = watch.releaseKey;
  const row = await f.store.get({ pk: 'LOC-WATCH#' + hash(key), sk: 'HOOK' });
  const grant = await f.store.get({ pk: rootPk, sk: 'MEMBER#' + row.sub });
  const permanent = { permanent: true, username: 'qa-demo' };
  delete grant.ttl;
  await f.store.put({ ...grant, ...permanent });
  await f.store.put({ ...row, ...permanent });
  assert.equal(await hook(key, release, {}, { auth: { current: async () => undefined } }), 403);
  assert.equal(
    await hook(
      key,
      release,
      {},
      { auth: { current: async (name) => (name === permanent.username ? row.sub : null) } },
    ),
    200,
  );
});

test('manual acceptance consumes an early publication and a later release hook respects explicit withdrawal', async () => {
  const { id, receipt, request, current, watch, hook, publication, release } = await trackedDelivery();
  const released = { ...release, version: 3, status: 'accepted' };
  const accepted = { ...receipt, version: 3, status: 'accepted' };
  assert.equal(await hook(watch.publicationKey, publication), 200);
  assert.equal((await current()).receipt.published, null);
  await request('sync', { id, receipt: accepted });
  assert.equal((await current()).receipt.published, true);
  assert.equal(await hook(watch.releaseKey, released), 200);
  assert.equal((await current()).receipt.published, true);
  await request('sync', { id, receipt: { ...accepted, published: false } });
  assert.equal(await hook(watch.releaseKey, released), 200);
  assert.equal(await hook(watch.publicationKey, publication), 200);
  const final = await current();
  assert.equal(final.receipt.published, false);
  assert.equal(final.history.length, 3);
});
test('early publication stays private until the correct release revision is accepted', async () => {
  const { id, receipt, request, current, watch, hook, publication } = await trackedDelivery();
  assert.equal(await hook(watch.publicationKey, { ...publication, revision: 2 }), 200);
  await request('sync', { id, receipt: { ...receipt, version: 2, status: 'pending_review' } });
  assert.equal((await current()).receipt.published, null);
  const next = { ...receipt, revision: 2, version: 3, digest: hash('new revision') };
  await request('sync', { id, receipt: next });
  assert.equal((await current()).receipt.published, null);
  await request('sync', { id, receipt: { ...next, version: 4, status: 'accepted' } });
  assert.equal((await current()).receipt.published, true);
});
