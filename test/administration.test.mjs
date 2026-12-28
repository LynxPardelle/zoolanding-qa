import test from 'node:test';
import assert from 'node:assert/strict';
import { initialRegistry } from '../scripts/initial-registry.mjs';
import { configure, compiled, REGISTRY, rootPk } from '../src/landings.mjs';
import { adminTransaction, boardTransaction } from '../src/aws.mjs';
import { changeClient } from '../src/clients.mjs';
const registry = initialRegistry('https://preview.example.org', 'website.example.org');
const root = registry.projects[0];
const now = Math.floor(Date.now() / 1000);
const session = {
  pk: 'SESSION#synthetic',
  sk: 'AUTH',
  role: 'operator',
  manager: true,
  sub: crypto.randomUUID(),
  grantVersion: crypto.randomUUID(),
  ttl: now + 600,
};
const grant = { pk: rootPk, sk: 'MEMBER#' + session.sub };
const change = (site) => configure(registry, JSON.stringify(site), root.id);

test('the seed preserves public page identifiers and the original project key', () => {
  assert.equal(compiled(root).pk, rootPk);
  assert.deepEqual(
    root.pages.map((p) => p.id),
    ['home', 'sites'],
  );
  assert.equal(root.pages[0].controls[1].type, 'link');
  assert.equal(root.pages[1].controls[0].type, 'interaction-scope');
  for (const value of ['https://preview.example.org/path', 'http://preview.example.org', 'https://localhost'])
    assert.throws(() => initialRegistry(value, root.domain));
});

test('reject reserved, sensitive or malformed site metadata and preserve stable projects', () => {
  const page = root.pages[0],
    control = page.controls[0];
  for (const path of [
    '//external',
    '/perfil',
    '/a/pagos',
    '/account',
    '/cuenta/reset',
    '/:id',
    '/s?utm=1',
    '/index#section',
    '/abc123456789',
  ]) {
    assert.throws(() => change({ ...root, pages: [...root.pages, { ...page, id: 'extra', path }] }));
  }
  for (const controls of [
    [{ ...control, id: 'page' }],
    [{ ...control, type: 'unknown' }],
    [{ ...control, label: '<html>' }],
    [control, control],
    null,
  ]) {
    assert.throws(() => change({ ...root, pages: [{ ...page, controls }, root.pages[1]] }));
  }
  for (const patch of [
    { version: 0 },
    { pages: [page] },
    { enabled: 'true' },
    { id: '' },
    { extra: 1 },
    { domain: 'other.example.org' },
    { title: 'https://example.org' },
  ]) {
    assert.throws(() => change({ ...root, ...patch }));
  }
  assert.equal(change({ ...root, enabled: false }).site.version, 2);
  assert.equal(root.enabled, true);
});

test('configuration and issue transactions recheck active root manager, session, version and project window', () => {
  const options = { session, grant, registry, event: { action: 'configure' } };
  const nextRegistry = change({ ...root, enabled: false }).registry;
  const build = (values) => adminTransaction('Test', { ...options, ...values }).TransactItems;
  assert.throws(() => build({ nextRegistry, session: { ...session, manager: false } }));
  assert.throws(() => build({ nextRegistry, grant: { ...grant, pk: 'other' } }));
  const settings = build({ nextRegistry });
  assert.equal(settings[0].ConditionCheck.ExpressionAttributeNames['#m'], 'manager');
  assert.equal(settings[1].ConditionCheck.ExpressionAttributeNames['#m'], 'manageLandings');
  assert.equal(settings[3].Put.ExpressionAttributeValues[':v'], registry.version);
  const roster = { pk: rootPk, sk: 'ROSTER', clients: [], version: 0 };
  const first = changeClient({ pk: rootPk, roster, action: 'create', alias: 'client-01', days: 1 });
  const issued = build(first);
  assert.equal(issued.length, 7);
  assert.deepEqual(issued[3].ConditionCheck.Key, REGISTRY);
  assert.equal(issued[4].Put.ConditionExpression, 'attribute_not_exists(pk)');
  assert.equal(issued[5].Put.ConditionExpression, 'attribute_not_exists(pk)');
  assert.equal(issued[6].ConditionCheck.Key.sk, 'PILOT_WINDOW');
  assert.ok(!JSON.stringify(issued).includes(first.code));
  const prior = first.roster.clients[0];
  const second = changeClient({ ...first, pk: rootPk, action: 'renew', days: 2 });
  const renewed = build({ ...second, prior, window: { endsAt: now + 600 } });
  assert.equal(renewed[5].Put.ExpressionAttributeValues[':g'], prior.grantVersion);
  assert.match(renewed[6].ConditionCheck.ConditionExpression, /#e > :now/);
  const items = boardTransaction(
    'Test',
    { version: 0, pk: rootPk, sk: 'BOARD' },
    session,
    grant,
    { ticket: 'QA-001', revision: 1 },
    registry.version,
  ).TransactItems;
  assert.deepEqual(items.at(-1).ConditionCheck.Key, REGISTRY);
  assert.equal(items[1].ConditionCheck.ExpressionAttributeNames['#m'], 'manageLandings');
});
