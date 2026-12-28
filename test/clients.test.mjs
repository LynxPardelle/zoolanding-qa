import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { credentials } from '../scripts/testing-access.mjs';
import { changeClient, lookupClient, publicClients } from '../src/clients.mjs';
import { Refusal } from '../src/validation.mjs';

const pk = 'PROJECT#fixture#site';
const empty = Object.freeze({ pk, sk: 'ROSTER', version: 0, clients: Object.freeze([]) });
const now = Math.floor(Date.now() / 1000);
const grant = (input = {}) =>
  changeClient({ pk, roster: empty, action: 'create', alias: 'cliente-01', days: 3, now, ...input });
const update = (result, action, patch = {}) =>
  changeClient({
    pk,
    roster: result.roster,
    id: result.id,
    action,
    now,
    ...(action === 'renew' && { days: 2 }),
    ...patch,
  });
const find = (roster, code) => {
  const { username, password } = credentials(code);
  return lookupClient(roster, username, password);
};
const refuses = (fn, status = 400) =>
  assert.throws(fn, (error) => error instanceof Refusal && error.status === status);

test('create generates one compatible code and projects only the four public fields', () => {
  const result = grant({ alias: ' Cliente-01 ' });
  const { id, code, roster, member } = result;
  const [row] = roster.clients;
  assert.match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.match(row.grantVersion, /-4[a-f0-9]{3}-[89ab]/);
  assert.equal(row.sub, id);
  assert.equal(roster.version, 1);
  assert.equal(empty.clients.length, 0);
  assert.ok(/^[a-f0-9]{44}$/.test(code));
  assert.ok(/^[a-f0-9]{64}$/.test(row.digest));
  const saved = JSON.stringify({ roster, member });
  for (const secret of [code, ...Object.values(credentials(code))]) assert.ok(!saved.includes(secret));
  assert.deepEqual(member, {
    pk,
    sk: 'MEMBER#' + id,
    role: 'reporter',
    active: true,
    webOnly: true,
    grantVersion: row.grantVersion,
    ttl: now + 3 * 86400,
  });
  assert.deepEqual(publicClients(roster), [{ id, alias: 'cliente-01', active: true, expires: member.ttl }]);
  assert.deepEqual(find(roster, code), { sub: id, grantVersion: member.grantVersion });
  const view = publicClients(roster);
  view[0].active = false;
  assert.equal(publicClients(roster)[0].active, true);
  assert.deepEqual(publicClients(undefined), []);
});

test('renew and revoke preserve identity and unrelated clients, rotate grants and invalidate old codes', () => {
  const first = grant();
  const second = grant({ roster: first.roster, alias: 'cliente-02' });
  const snapshot = structuredClone(second.roster);
  const renewed = update(first, 'renew', { roster: second.roster });
  assert.deepEqual(second.roster, snapshot);
  assert.deepEqual(renewed.roster.clients[1], snapshot.clients[1]);
  assert.equal(renewed.id, first.id);
  assert.equal(renewed.member.sk, first.member.sk);
  assert.notEqual(renewed.member.grantVersion, first.member.grantVersion);
  assert.equal(find(renewed.roster, first.code), undefined);
  assert.equal(find(renewed.roster, second.code).sub, second.id);
  assert.equal(find(renewed.roster, renewed.code).sub, first.id);
  const revoked = update(renewed, 'revoke');
  assert.equal(revoked.member.active, false);
  assert.equal(revoked.member.ttl, now);
  assert.equal(Object.hasOwn(revoked, 'code'), false);
  assert.equal(Object.hasOwn(revoked.roster.clients[0], 'digest'), false);
  assert.equal(find(revoked.roster, renewed.code), undefined);
  assert.notEqual(revoked.member.grantVersion, renewed.member.grantVersion);
  const again = update(revoked, 'renew');
  assert.equal(again.roster.version, 5);
  assert.equal(again.member.sk, first.member.sk);
  assert.notEqual(again.member.grantVersion, revoked.member.grantVersion);
  for (const prior of [first.code, renewed.code]) assert.equal(find(again.roster, prior), undefined);
  assert.equal(find(again.roster, again.code).sub, first.id);
});

test('imported accounts without a verifier keep their original subject on conversion or revocation', () => {
  const id = randomUUID();
  const sub = randomUUID();
  const row = { id, sub, alias: 'cliente-04', expires: now + 3600, active: true, grantVersion: randomUUID() };
  const imported = { id, roster: { ...empty, version: 9, clients: [row] } };
  assert.equal(find(imported.roster, grant().code), undefined);
  const renewed = update(imported, 'renew');
  assert.equal(renewed.member.sk, 'MEMBER#' + sub);
  assert.equal(renewed.id, id);
  assert.equal(find(renewed.roster, renewed.code).sub, sub);
  const revoked = update(imported, 'revoke');
  assert.equal(revoked.member.active, false);
  assert.equal(revoked.member.sk, 'MEMBER#' + sub);
  assert.equal(revoked.roster.version, 10);
});

test('credential lookup rejects invalid formats, mixed codes, disabled accounts and moved digests', () => {
  const { roster, code } = grant();
  const { username, password } = credentials(code);
  const other = credentials(grant().code);
  for (const [u, p] of [
    [null, password],
    [username, undefined],
    [username.toUpperCase(), password],
    [username, password.toLowerCase()],
    [username, password.slice(1)],
    [username, other.password],
    [other.username, password],
    [username + ' ', password],
    [username, password + '0'],
  ])
    assert.equal(lookupClient(roster, u, p), undefined);
  for (const patch of [
    { active: false },
    { digest: 'bad' },
    { sub: randomUUID() },
    { id: randomUUID() },
    { grantVersion: randomUUID() },
    { role: 'operator' },
  ])
    assert.equal(find({ ...roster, clients: [{ ...roster.clients[0], ...patch }] }, code), undefined);
  assert.equal(find({ ...roster, pk: 'PROJECT#fixture#other' }, code), undefined);
  assert.equal(find(undefined, code), undefined);
});

test('expiry is exact, respects the testing cutoff and permits revocation after the round', (t) => {
  let instant = now;
  t.mock.method(Date, 'now', () => instant * 1000);
  const endsAt = now + 42;
  const result = grant({ endsAt, days: 14 });
  assert.equal(result.member.ttl, endsAt);
  assert.equal(update(result, 'renew', { endsAt }).member.ttl, endsAt);
  instant = endsAt;
  assert.equal(find(result.roster, result.code), undefined);
  assert.equal(publicClients(result.roster)[0].active, true);
  assert.equal(publicClients(result.roster)[0].expires, instant);
  refuses(() => grant({ now: instant, endsAt }), 410);
  refuses(() => update(result, 'renew', { now: instant, endsAt }), 410);
  assert.equal(update(result, 'revoke', { now: instant, endsAt }).member.active, false);
  for (const days of [0, -1, 15, '1', 1.2, undefined]) refuses(() => grant({ days }));
  for (const endsAt of ['123', NaN, -1, 2.1]) refuses(() => grant({ endsAt }));
});

test('reject aliases containing identifiers, repeated normalized aliases and ambiguous rosters', () => {
  for (const alias of [
    '',
    'a',
    '--abc',
    'abc-',
    'a--b',
    '1a',
    'x'.repeat(32),
    'demo@example.invalid',
    'equipo uno',
    'cliente-555-000-0000',
    'https://example.invalid',
    'cliente/<b>',
    19,
  ])
    refuses(() => grant({ alias }));
  const first = grant();
  refuses(() => grant({ roster: first.roster, alias: ' CLIENTE-01 ' }), 409);
  refuses(() => grant({ pk: 'PROJECT#other#alias' }), 503);
  refuses(() => grant({ id: first.id }));
  refuses(() => update(first, 'delete'));
  refuses(() => update(first, 'renew', { id: randomUUID() }), 404);
  const row = first.roster.clients[0];
  for (const field of ['id', 'alias', 'sub']) {
    const second = grant({ alias: 'cliente-02' }).roster.clients[0];
    const bad = { ...first.roster, clients: [row, { ...second, [field]: row[field] }] };
    refuses(() => publicClients(bad), 503);
    refuses(() => grant({ roster: bad }), 503);
    assert.equal(find(bad, first.code), undefined);
  }
});

test('at capacity, existing identities can still be revoked and renewed', () => {
  let current = { roster: empty };
  for (let i = 1; i <= 50; i++) current = grant({ roster: current.roster, alias: 'cliente-' + i });
  refuses(() => grant({ roster: current.roster, alias: 'cliente-51' }), 429);
  assert.equal(update(update(current, 'revoke'), 'renew').roster.clients.length, 50);
});
