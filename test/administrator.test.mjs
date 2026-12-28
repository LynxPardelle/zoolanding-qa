import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { adminTransaction, boardTransaction } from '../src/aws.mjs';
import { permanentAdmin, validPassword } from '../src/administrator.mjs';
import { initialRegistry } from '../scripts/initial-registry.mjs';
import { REGISTRY, rootPk } from '../src/landings.mjs';
import { createService } from '../src/service.mjs';

const username = 'qa-example';
const origin = 'https://portal.example.org';
const password = () => 'Ex1!' + randomUUID();
const seconds = () => Math.floor(Date.now() / 1000);
function environment() {
  const sub = randomUUID();
  let pass = password(),
    enabled = true;
  const registry = {
    ...initialRegistry('https://test.example.org', 'site.example.org'),
    runtimeBase: 'server-only',
  };
  const member = {
    pk: rootPk,
    sk: 'MEMBER#' + sub,
    role: 'operator',
    active: true,
    manageLandings: true,
    permanent: true,
    username,
    grantVersion: randomUUID(),
  };
  const rows = new Map();
  const key = (k) => k.pk + '|' + k.sk;
  for (const value of [member, registry]) rows.set(key(value), value);
  let last,
    request,
    during = () => {};
  const store = {
    get: async (k) => structuredClone(rows.get(key(k))),
    put: async (r) => rows.set(key(r), r),
    drop: async (k) => rows.delete(key(k)),
    limit: async () => {},
    endPassword: async () => {},
    manage: async (o) => {
      last = adminTransaction('test', o).TransactItems;
      if (o.rotate) member.grantVersion = o.rotate;
    },
  };
  const auth = {
    current: async (name) => (enabled && name === username ? sub : undefined),
    login: async (name, p, change) =>
      p === pass && name === username && enabled
        ? change
          ? {
              sub,
              change: async (next) => {
                pass = next;
              },
            }
          : sub
        : undefined,
  };
  const api = createService({
    origin,
    store,
    auth,
    stage: 'testing',
    discovery: async (args) => {
      request = args;
      during();
      return { pages: [{ path: '/', title: 'Home' }] };
    },
  });
  async function call(path, input = {}, actor, expect = 200) {
    const r = await api({
      method: path === 'state' ? 'GET' : 'POST',
      path: '/api/' + path,
      raw: JSON.stringify({ project: 'zooberiah', ...input }),
      query: path === 'state' ? 'project=zooberiah' : '',
      headers: { origin, 'content-type': 'application/json', 'x-qa-csrf': actor?.csrf },
      cookies: actor ? [actor.cookie] : [],
    });
    assert.equal(r.statusCode, expect);
    const body = JSON.parse(r.body);
    if (r.cookies) body.cookie = r.cookies[0].split(';')[0];
    return body;
  }
  return {
    member,
    sub,
    registry,
    rows,
    call,
    credential: () => pass,
    login: () => call('administrator', { username, password: pass }),
    disable() {
      enabled = false;
    },
    get args() {
      return request;
    },
    get last() {
      return last;
    },
    during(f) {
      during = f;
    },
  };
}
test('permanent access requires an explicitly named testing operator in the root project', async () => {
  const f = environment(),
    { member, sub } = f;
  assert.ok(permanentAdmin(member, 'testing', sub, username));
  for (const stage of ['development', 'production']) assert.ok(!permanentAdmin(member, stage, sub, username));
  for (const fields of [
    { role: 'reporter' },
    { active: false },
    { webOnly: true },
    { manageLandings: false },
    { permanent: false },
    { grantVersion: 'bad' },
    { username: 'other' },
    { ttl: seconds() + 100 },
    { pk: 'other' },
  ])
    assert.ok(!permanentAdmin({ ...member, ...fields }, 'testing', sub, username));
  assert.ok(!validPassword('a'.repeat(50)));
  await f.call('login', { username, password: f.credential() }, undefined, 401);
  const user = await f.login();
  const s = await f.call('state', {}, user);
  assert.equal(s.admin.username, username);
  assert.ok(!JSON.stringify(s).includes('server-only'));
  assert.ok(Number.isFinite(s.expires) && s.expires / 1000 <= seconds() + 1800);
  f.disable();
  await f.call('state', {}, user, 403);
});
test('grant guard allows a permanent membership but keeps both session deadlines and operator checks', async () => {
  const f = environment();
  const user = await f.login();
  const session = [...f.rows.values()].find((r) => r.sk === 'AUTH');
  const grant = { pk: rootPk, sk: f.member.sk };
  const board = boardTransaction(
    'test',
    { version: 0, pk: rootPk, sk: 'BOARD' },
    session,
    grant,
    { ticket: 'QA-001', revision: 1 },
    1,
  ).TransactItems;
  await f.call('configure', { config: JSON.stringify({ ...f.registry.projects[0], enabled: false }) }, user);
  for (const checks of [board, f.last]) {
    assert.match(checks[0].ConditionCheck.ConditionExpression, /#t > :now/);
    const check = checks[1].ConditionCheck;
    assert.match(check.ConditionExpression, /attribute_not_exists\(#t\)/);
    assert.match(check.ConditionExpression, /#perm = :perm/);
    assert.equal(check.ExpressionAttributeValues[':user'], username);
    assert.equal(check.ExpressionAttributeNames['#m'], 'manageLandings');
    assert.ok(!(':now' in check.ExpressionAttributeValues));
  }
  session.ttl = seconds() - 1;
  await f.call('state', {}, user, 401);
});
test('password changes require reauthentication and revoke all earlier sessions', async () => {
  const f = environment(),
    a = await f.login(),
    b = await f.login(),
    current = f.credential(),
    next = password();
  await f.call('password', { current: password(), password: next }, a, 400);
  await f.call('password', { current, password: current }, a, 400);
  await f.call('password', { current, password: next }, a);
  assert.ok(f.last[1].Update);
  assert.ok(!JSON.stringify(f.last).includes(next));
  await f.call('state', {}, b, 403);
  await f.call('state', {}, a, 403);
  await f.call('administrator', { username, password: current }, undefined, 401);
  await f.call('administrator', { username, password: next });
});
test('discovery uses stored domains and only saved pages, rechecks concurrent changes', async () => {
  const f = environment(),
    me = await f.login();
  await f.call('discover', {}, me);
  assert.deepEqual(f.args, {
    landingOrigin: f.registry.landingOrigin,
    runtimeBase: 'server-only',
    domain: 'site.example.org',
    path: undefined,
  });
  await f.call('discover', { path: '/' }, me);
  assert.equal(f.args.path, '/');
  for (const input of [
    { path: '/unregistered' },
    { domain: 'other.example.org' },
    { runtimeBase: 'invalid' },
    { path: '/', url: 'invalid' },
  ])
    await f.call('discover', input, me, 400);
  await f.call('discover', {}, undefined, 401);
  f.during(() => f.registry.version++);
  await f.call('discover', {}, me, 409);
  f.during(() => {
    f.member.active = false;
  });
  await f.call('discover', {}, me, 403);
});
