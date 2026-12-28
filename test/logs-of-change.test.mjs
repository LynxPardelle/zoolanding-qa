import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { prepareDraft, sendDraft } from '../src/integrations/logs-of-change.mjs';

function fixture() {
  const scope = {
    environment: 'testing',
    orgId: 'agency-demo',
    projectId: 'site-demo',
    batchId: randomUUID(),
  };
  const copy = {
    title: 'Ajustes de navegación',
    summary: 'Se verificó la navegación en pantallas pequeñas.',
    changes: ['El botón de reserva se muestra completo.'],
  };
  const refs = [{ id: 'QA-001', revision: 4, status: 'done' }];
  const draft = prepareDraft(scope, copy, refs);
  const release = {
    id: randomUUID(),
    orgId: scope.orgId,
    projectId: scope.projectId,
    revision: 1,
    status: 'draft',
  };
  // Generated for the local stub only. No environment access or network transport.
  const apiKey = ['loc', randomBytes(16).toString('hex'), randomBytes(32).toString('base64url')].join('_');
  const send = (fetchImpl, overrides = {}) =>
    sendDraft(draft, { reviewedDigest: draft.reviewDigest, apiKey, fetchImpl, ...overrides });
  return { scope, copy, refs, draft, apiKey, release, send };
}

test('only reviewed copy goes to the selected private ingestion route', async () => {
  for (const [environment, prefix] of [
    ['development', 'dev.'],
    ['testing', 'test.'],
    ['production', ''],
  ]) {
    const { scope, copy, refs, apiKey, release } = fixture();
    const draft = prepareDraft({ ...scope, environment }, copy, refs);
    let observed;
    const receipt = await sendDraft(draft, {
      reviewedDigest: draft.reviewDigest,
      apiKey,
      fetchImpl: async (url, options) => {
        observed = { url, options };
        return Response.json({ release: { ...release, createdBy: 'integration' } }, { status: 201 });
      },
    });
    const { url, options } = observed;
    assert.equal(
      url,
      'https://' +
        prefix +
        'logsofchange.lynxpardelle.com/api/v1/ingestions/orgs/agency-demo/projects/site-demo/releases',
    );
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.ok(options.signal instanceof AbortSignal);
    assert.deepEqual(Object.keys(options.headers).sort(), [
      'content-type',
      'idempotency-key',
      'x-logsofchange-key',
    ]);
    assert.ok(options.headers['x-logsofchange-key'] === apiKey);
    assert.equal(options.headers['idempotency-key'], 'qa-' + scope.batchId);
    assert.deepEqual(JSON.parse(options.body), copy);
    assert.deepEqual(receipt, { environment, releaseId: release.id, revision: 1, status: 'draft' });
  }
});

test('accept only an explicit destination, a closed public copy and matching verified references', () => {
  const { scope, copy, refs, apiKey } = fixture();
  for (const patch of [
    { environment: 'prod' },
    { environment: 'constructor' },
    { environment: undefined },
    { orgId: '../other' },
    { projectId: 'site?x=1' },
    { batchId: 'QA-001' },
    { origin: 'other' },
  ])
    assert.throws(() => prepareDraft({ ...scope, ...patch }, copy, refs));
  for (const patch of [
    { status: 'verify' },
    { revision: 0 },
    { id: '' },
    { note: 'Internal' },
    { expected: 'Ticket text' },
  ])
    assert.throws(() => prepareDraft(scope, copy, [{ ...refs[0], ...patch }]));
  assert.throws(() => prepareDraft(scope, copy, []));
  assert.throws(() => prepareDraft(scope, copy, Array(1)));
  assert.throws(() => prepareDraft(scope, { ...copy, changes: ['A', 'B'] }, [refs[0], refs[0]]));
  for (const patch of [
    { source: {} },
    { attachments: [] },
    { title: '' },
    { title: 'A'.repeat(161) },
    { summary: 'A'.repeat(8001) },
    { changes: ['A'.repeat(701)] },
    { changes: ['  '] },
    { summary: 'QA-001' },
    { title: 'https://example.invalid' },
    { summary: apiKey },
    { changes: [refs[0]] },
    { changes: Array(1) },
  ])
    assert.throws(() => prepareDraft(scope, { ...copy, ...patch }, refs));
});

test('enforce both the provider field bounds and its 64 KiB UTF-8 request limit', () => {
  const { scope } = fixture();
  const refs = Array.from({ length: 31 }, (_, i) => ({ id: 'QA-' + (100 + i), revision: 1, status: 'done' }));
  const copy = {
    title: 'A'.repeat(160),
    summary: 'B'.repeat(8000),
    changes: Array(30).fill('C'.repeat(700)),
  };
  assert.doesNotThrow(() => prepareDraft(scope, copy, refs.slice(0, 30)));
  assert.throws(() => prepareDraft(scope, { ...copy, changes: [...copy.changes, 'D'] }, refs));
  const oversized = { ...copy, changes: Array(30).fill('語'.repeat(700)) };
  assert.throws(() => prepareDraft(scope, oversized, refs.slice(0, 30)), /64 KiB/);
});

test('review binds scope, batch, revisions and copy and cannot be replayed on a modified draft', async () => {
  const { scope, copy, refs, draft, apiKey, send } = fixture();
  let attempts = 0;
  const fetchImpl = async () => {
    attempts++;
  };
  const options = { reviewedDigest: draft.reviewDigest, apiKey, fetchImpl };
  for (const changed of [
    { ...draft },
    prepareDraft({ ...scope, projectId: 'other' }, copy, refs),
    prepareDraft({ ...scope, batchId: randomUUID() }, copy, refs),
    prepareDraft(scope, { ...copy, summary: 'Texto revisado' }, refs),
    prepareDraft(scope, copy, [{ ...refs[0], revision: 5 }]),
  ])
    await assert.rejects(sendDraft(changed, options));
  await assert.rejects(send(fetchImpl, { reviewedDigest: undefined }));
  await assert.rejects(send(fetchImpl, { apiKey: '' }));
  await assert.rejects(send(undefined));
  assert.equal(attempts, 0);
  assert.throws(() => {
    draft.body.changes[0] = 'Other';
  });
  copy.changes[0] = 'Other';
  assert.notEqual(draft.body.changes[0], copy.changes[0]);
});

test('uncertain delivery retains the same batch on an explicit retry and suppresses transport errors', async () => {
  const { scope, copy, refs, draft, apiKey, release, send } = fixture();
  const requests = [];
  const transport = async (_url, options) => {
    requests.push([options.headers['idempotency-key'], options.body]);
    if (requests.length === 1) throw new Error(apiKey);
    return Response.json({ release }, { status: 201 });
  };
  await assert.rejects(
    send(transport),
    (error) => !error.message.includes(apiKey) && /uncertain/.test(error.message),
  );
  assert.equal(requests.length, 1);
  const retry = prepareDraft(scope, copy, refs);
  await sendDraft(retry, { reviewedDigest: draft.reviewDigest, apiKey, fetchImpl: transport });
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
});

test('fail closed on refusals, redirects, unreadable responses, unexpected scope and non-draft receipts', async () => {
  const { apiKey, release, send } = fixture();
  for (const status of [200, 302, 401, 403, 409, 413, 423, 500]) {
    await assert.rejects(
      send(async () => new Response(apiKey, { status })),
      (error) => error.message.includes('HTTP ' + status) && !error.message.includes(apiKey),
    );
  }
  await assert.rejects(
    send(async () => new Response('invalid', { status: 201 })),
    /unreadable/,
  );
  for (const patch of [
    { orgId: 'other' },
    { projectId: 'other' },
    { id: apiKey },
    { id: null },
    { revision: 2 },
    { status: 'accepted' },
    { status: 'pending_review' },
  ]) {
    await assert.rejects(
      send(async () => Response.json({ release: { ...release, ...patch } }, { status: 201 })),
      /private first-revision draft/,
    );
  }
});
