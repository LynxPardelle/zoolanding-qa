import assert from 'node:assert/strict';
import test from 'node:test';
import { createSolicitudesBridge, readPilotOutbox } from '../src/integrations/solicitudes.mjs';

const source = { tenantId: 'fixture', projectId: 'demo-bike', recipientPolicyId: 'pilot-owner' };
const mapping = { ...source, qaProjectId: 'qa-demo' };
const event = Object.freeze({
  ...source,
  version: 1,
  type: 'proposal.review_requested.v1',
  eventId: 'event-1',
  requestId: 'proposal-1',
  textCount: 1,
  imageCount: 1,
  scopeCount: 1,
});
const bridge = (overrides = {}) =>
  createSolicitudesBridge({
    mappings: [mapping],
    authorize: () => true,
    readOutbox: () => [event],
    ...overrides,
  });
const summary = 'Verificar el nuevo encabezado en móvil.';
const selection = (ref) => ({ ref, qaProjectId: mapping.qaProjectId, summary });

test('only mapped review requests reach QA, never internal IDs, other notifications or proposal contents', async () => {
  const events = [
    { ...event, type: 'proposal.delivery_blocked.v1' },
    { ...event, type: 'awaiting_confirmation' },
    { ...event, tenantId: 'elsewhere' },
    { ...event, projectId: 'elsewhere' },
    { ...event, recipientPolicyId: 'elsewhere' },
    event,
    { ...event, eventId: 'redelivery' },
  ];
  const adapter = bridge({ readOutbox: async () => events });
  const rows = await adapter.list();
  assert.equal(rows.length, 1);
  const { ref } = rows[0];
  assert.match(ref, /^[0-9a-f]{64}$/);
  assert.deepEqual(rows[0], {
    ref,
    qaProjectId: mapping.qaProjectId,
    textCount: 1,
    imageCount: 1,
    scopeCount: 1,
  });
  assert.deepEqual(await adapter.prepare({ ...selection(ref), summary: '  ' + summary }), selection(ref));
  assert.deepEqual(await bridge().prepare(selection(ref)), selection(ref));
  events.pop();
  events.pop();
  await assert.rejects(adapter.prepare(selection(ref)), { status: 404 });
});

test('no default permission, no read when denied and no result after revocation during a read', async () => {
  const denied = bridge({ authorize: () => 'yes', readOutbox: () => assert.fail('unauthorized read') });
  assert.deepEqual(await denied.list(), []);
  const [row] = await bridge().list();
  await assert.rejects(denied.prepare(selection(row.ref)), { status: 404 });
  let granted = true;
  const revoked = bridge({
    authorize: async () => granted,
    readOutbox: async () => {
      granted = false;
      return [event];
    },
  });
  assert.deepEqual(await revoked.list(), []);
  granted = true;
  await assert.rejects(revoked.prepare(selection(row.ref)), { status: 404 });
  const listOnly = bridge({
    authorize: (route, action) => action === 'list' && route.qaProjectId === mapping.qaProjectId,
  });
  assert.deepEqual(await listOnly.list(), [row]);
  await assert.rejects(listOnly.prepare(selection(row.ref)), { status: 404 });
  const broken = bridge({
    readOutbox: () => {
      throw Error('private provider error');
    },
  });
  await assert.rejects(broken.list(), (error) => error.status === 503 && !error.message.includes('private'));
});

test('a selected revision stays bound to the server mapping and needs a separate plain summary', async () => {
  const other = { ...mapping, tenantId: 'second', qaProjectId: 'qa-second' };
  const adapter = bridge({
    mappings: [mapping, other],
    readOutbox: (route) => [{ ...event, tenantId: route.tenantId }],
  });
  const [first, second] = await adapter.list();
  assert.notEqual(first.ref, second.ref);
  await assert.rejects(adapter.prepare(selection(second.ref)), { status: 404 });
  await assert.rejects(adapter.prepare({ ...selection(first.ref), qaProjectId: 'qa-second' }), {
    status: 404,
  });
  const choice = selection(first.ref);
  for (const patch of [
    { summary: '' },
    { summary: '  ' },
    { summary: 's'.repeat(501) },
    { summary: 'https://example.invalid' },
    { summary: '<code>' },
    { summary: 'demo@example.invalid' },
    { summary: '000 000 0000' },
    { summary: 'token=' },
    { summary: null },
    { ref: event.requestId },
    { privateNote: 'omitir' },
  ])
    await assert.rejects(adapter.prepare({ ...choice, ...patch }), { status: 400 });
  assert.equal((await adapter.prepare({ ...choice, summary: 's'.repeat(500) })).summary.length, 500);
});

test('ambiguous mappings, unexpected fields, invalid totals and contradictory redeliveries fail closed', async () => {
  assert.throws(() => bridge({ mappings: [mapping, { ...mapping, qaProjectId: 'elsewhere' }] }), {
    status: 409,
  });
  assert.throws(() => bridge({ mappings: [{ ...mapping, account: 'x' }] }), { status: 503 });
  assert.throws(() => bridge({ authorize: undefined }), { status: 503 });
  for (const patch of [
    { version: 2 },
    { privateNote: 'omit' },
    { eventId: '' },
    { requestId: 'invalid id' },
    { textCount: -1 },
    { textCount: 4 },
    { imageCount: 0.5 },
    { scopeCount: '2' },
    { textCount: 0, scopeCount: 0, imageCount: 0 },
  ])
    await assert.rejects(bridge({ readOutbox: () => [{ ...event, ...patch }] }).list(), { status: 503 });
  for (const patch of [{ requestId: 'different' }, { scopeCount: 0 }]) {
    await assert.rejects(bridge({ readOutbox: () => [event, { ...event, ...patch }] }).list(), {
      status: 409,
    });
  }
});

test('pilot callback checks both owner permission and project availability without exporting context', async () => {
  const pilot = {
    outbox: () => [event],
    context: () => ({ title: 'private' }),
    snapshot: () => assert.fail('full snapshots are unnecessary'),
  };
  assert.deepEqual(readPilotOutbox(pilot), [event]);
  for (const method of ['outbox', 'context']) {
    const unavailable = {
      ...pilot,
      [method]() {
        throw new Error('suspended');
      },
    };
    await assert.rejects(bridge({ readOutbox: () => readPilotOutbox(unavailable) }).list(), { status: 503 });
  }
});
