import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { parseDeliveryInput, runDelivery } from '../scripts/delivery.mjs';

const credential = () =>
  ['loc', randomBytes(16).toString('hex'), randomBytes(32).toString('base64url')].join('_');

function fixture() {
  const input = {
    tenant: 'demo',
    project: 'site',
    environment: 'testing',
    batchId: randomUUID(),
    ids: ['QA-001'],
    title: 'Reserva',
    summary: 'Revisión de interfaz',
    changes: ['Botón más visible en móvil.'],
  };
  const board = {
    ttl: Math.floor(Date.now() / 1000) + 3600,
    tickets: [
      { id: 'QA-002', revision: 3, status: 'doing' },
      { id: 'QA-001', revision: 4, status: 'done', note: 'Internal only', actual: 'Raw report' },
    ],
  };
  const route = { orgId: 'demo-org', projectId: 'demo-destination', active: true };
  const release = { ...route, status: 'draft', id: randomUUID(), revision: 1 };
  const calls = { reads: [], reservations: [], completions: [], sends: [] };
  const store = {
    async describe({ StackName }) {
      return { Stacks: [{ StackName, Outputs: [{ OutputKey: 'TableName', OutputValue: 'demo-qa' }] }] };
    },
    async get(query) {
      calls.reads.push(query);
      const row = { BOARD: board, DELIVERY: route }[query.Key.sk] ?? store.receipt;
      return { Item: structuredClone(row) };
    },
    async reserve(transaction) {
      calls.reservations.push(transaction);
      if (store.conflict) throw new Error('Conditional write failed');
      store.receipt = structuredClone(transaction.TransactItems[2].Put.Item);
    },
    async complete(update) {
      calls.completions.push(update);
      if (store.unavailable) throw new Error('Receipt write failed');
      Object.assign(store.receipt, {
        state: 'draft',
        releaseId: update.ExpressionAttributeValues[':id'],
        revision: 1,
      });
    },
  };
  const services = {
    store,
    apiKey: credential(),
    fetchImpl: async (url, options) => {
      calls.sends.push({ url, body: JSON.parse(options.body), batch: options.headers['idempotency-key'] });
      if (store.timeout) throw new Error('Transport unavailable');
      return Response.json({ release }, { status: 201 });
    },
  };
  const preview = () => runDelivery(input, [], { store });
  const submit = (reviewedDigest) => runDelivery({ ...input, reviewedDigest }, ['--send'], services);
  return { input, board, route, store, services, calls, preview, submit, release };
}

test('stdin accepts UTF-8 JSON and rejects malformed input or duplicate scope keys', () => {
  const { input } = fixture();
  assert.deepEqual(parseDeliveryInput(Buffer.from(JSON.stringify(input))), input);
  assert.throws(() => parseDeliveryInput(Buffer.from('{"project":"a","project":"b"}')));
  assert.throws(() => parseDeliveryInput(Buffer.from([255])));
  assert.throws(() => parseDeliveryInput(Buffer.from('{')));
});

test('delivery defaults to a read-only private preview from the exact stage and QA project', async () => {
  const { input, preview, calls, store, services } = fixture();
  const result = await preview();
  assert.equal(result.mode, 'preview');
  assert.match(result.reviewDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(result.refs, [{ id: 'QA-001', revision: 4, status: 'done' }]);
  assert.doesNotMatch(JSON.stringify(result), /Internal only|Raw report/);
  assert.deepEqual(
    calls.reads,
    ['BOARD', 'DELIVERY'].map((sk) => ({
      TableName: 'demo-qa',
      Key: { pk: 'PROJECT#demo#site', sk },
      ConsistentRead: true,
    })),
  );
  assert.equal(
    (await runDelivery({ ...input, reviewedDigest: result.reviewDigest }, [], services)).mode,
    'preview',
  );
  assert.equal(calls.reservations.length + calls.completions.length + calls.sends.length, 0);
  store.describe = async () => ({ Stacks: [{ StackName: 'zoolanding-qa-production', Outputs: [] }] });
  await assert.rejects(preview(), /table/);
});

test('approval, trusted destination and current done revisions are mandatory before reservation', async () => {
  const { input, submit, preview, route, board, calls, services } = fixture();
  const { reviewDigest } = await preview();
  await assert.rejects(submit(undefined));
  await assert.rejects(runDelivery(input, ['--send', '--send'], services));
  await assert.rejects(runDelivery({ ...input, orgId: 'other' }, [], services));
  await assert.rejects(runDelivery({ ...input, project: 'site#foreign' }, [], services));
  await assert.rejects(runDelivery({ ...input, ids: ['QA-002'] }, [], services));
  await assert.rejects(runDelivery({ ...input, ids: ['QA-003'] }, [], services));
  route.active = false;
  await assert.rejects(submit(reviewDigest));
  delete route.active;
  await assert.rejects(submit(reviewDigest));
  route.active = true;
  route.projectId = 'new-target';
  await assert.rejects(submit(reviewDigest), /changed/);
  route.projectId = 'demo-destination';
  input.project = 'other';
  await assert.rejects(submit(reviewDigest), /changed/);
  input.project = 'site';
  board.tickets[1].revision++;
  await assert.rejects(submit(reviewDigest), /changed/);
  assert.equal(calls.reservations.length + calls.sends.length, 0);
});

test('a closed testing board cannot prepare a draft', async () => {
  const { board, preview } = fixture();
  board.ttl = 1;
  await assert.rejects(preview(), /window unavailable/);
  delete board.ttl;
  await assert.rejects(preview(), /window unavailable/);
});

test('reservation checks board and mapping atomically before sending only reviewed text', async () => {
  const { input, submit, preview, calls, services, store, release } = fixture();
  const { reviewDigest, body } = await preview();
  const result = await submit(reviewDigest);
  assert.deepEqual(result, { environment: 'testing', releaseId: release.id, revision: 1, status: 'draft' });
  assert.deepEqual(calls.sends[0].body, body);
  assert.equal(calls.sends[0].batch, 'qa-' + input.batchId);
  const [boardCheck, routeCheck, reservation] = calls.reservations[0].TransactItems;
  assert.equal(boardCheck.ConditionCheck.Key.sk, 'BOARD');
  assert.match(boardCheck.ConditionCheck.ConditionExpression, /#t\[1\].#r/);
  assert.match(boardCheck.ConditionCheck.ConditionExpression, /#ttl > :now/);
  const { ':end': end, ':now': now, ...values } = boardCheck.ConditionCheck.ExpressionAttributeValues;
  assert.ok(now > 0 && now < end);
  assert.deepEqual(values, {
    ':done': 'done',
    ':i0': 'QA-001',
    ':r0': 4,
  });
  assert.equal(routeCheck.ConditionCheck.Key.sk, 'DELIVERY');
  assert.equal(routeCheck.ConditionCheck.ExpressionAttributeValues[':p'], 'demo-destination');
  assert.equal(reservation.Put.Item.sk, 'DELIVERY#' + input.batchId);
  assert.match(reservation.Put.ConditionExpression, /attribute_not_exists\(pk\)/);
  assert.match(reservation.Put.ConditionExpression, /#a = :actor AND reviewDigest = :d/);
  assert.match(calls.completions[0].ConditionExpression, /#s = :pending/);
  assert.deepEqual(Object.keys(store.receipt).sort(), [
    'actor',
    'pk',
    'releaseId',
    'reviewDigest',
    'revision',
    'sk',
    'state',
  ]);
  assert.ok(!JSON.stringify(calls).includes(services.apiKey));
  services.apiKey = credential();
  assert.deepEqual(await submit(reviewDigest), result);
  assert.equal(calls.sends.length, 1);
  input.summary = 'Otros cambios';
  await assert.rejects(submit((await preview()).reviewDigest), /different content/);
  assert.equal(calls.sends.length, 1);
});

test('a failed transaction prevents delivery including a concurrent reservation', async () => {
  const { preview, submit, store, calls } = fixture();
  store.conflict = true;
  await assert.rejects(submit((await preview()).reviewDigest), /reserve/);
  assert.equal(calls.sends.length + calls.completions.length, 0);
});

test('unknown provider or receipt outcome can only retry with the original actor and batch', async () => {
  for (const failure of ['timeout', 'unavailable']) {
    const { preview, submit, store, services, calls } = fixture();
    const { reviewDigest } = await preview();
    const original = services.apiKey;
    store[failure] = true;
    await assert.rejects(submit(reviewDigest), /uncertain/);
    assert.equal(store.receipt.state, 'pending');
    store[failure] = false;
    services.apiKey = credential();
    await assert.rejects(submit(reviewDigest), /another integration actor/);
    assert.equal(calls.sends.length, 1);
    services.apiKey = original;
    assert.equal((await submit(reviewDigest)).status, 'draft');
    assert.equal(calls.sends.length, 2);
    assert.deepEqual(calls.sends[0], calls.sends[1]);
  }
});
