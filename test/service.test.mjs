import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createService } from '../src/service.mjs';
import { boardTransaction } from '../src/aws.mjs';
import { resolveProject } from '../src/catalog.mjs';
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

function fixture(stage = 'development') {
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
    async save(record, session, grant, event) {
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
        active.grantVersion !== session.grantVersion ||
        membership.ttl <= seconds() ||
        active.ttl <= seconds() ||
        (stage === 'testing' &&
          (!(record.ttl > seconds()) ||
            record.ttl !== event.ttl ||
            (version === 0 ? !!window : window?.endsAt !== record.ttl))) ||
        version !== record.version
      ) {
        throw Object.assign(new Error(), { name: 'TransactionCanceledException' });
      }
      if (stage === 'testing' && version === 0)
        rows.set(key(windowKey), { ...windowKey, endsAt: record.ttl });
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
  const api = createService({ store, auth, origin, stage });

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
  return { call, login, post, list, first, store, events, grant };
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
