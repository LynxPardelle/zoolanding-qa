import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { cancelExecution, recordExecution } from '../src/executions.mjs';
import { hash } from '../src/validation.mjs';
import { workFields } from '../src/work.mjs';

const id = 'QA-016';
const target = { id, revision: 2, workVersion: 4 };
const human = { role: 'operator', manager: true, sub: 'reviewer' };
function connector(provider = 'Claude', sub = 'manager') {
  return {
    ...human,
    sub,
    sk: 'ACCESS',
    allowed: ['qa.read', 'qa.manage'],
    connector: { provider, sk: provider, pk: 'CONNECT#' + hash(sub), version: randomUUID() },
  };
}
function fixture() {
  const events = [];
  let saved = {
    version: 1,
    ttl: Math.floor(Date.now() / 1000) + 900,
    tickets: [{ id, revision: 2, status: 'new' }],
    work: { [id]: { workVersion: 4, assistant: 'Claude', assistantMode: 'implement' } },
  };
  const ctx = {
    session: connector(),
    canExecute: true,
    site: { id: 'studio', enabled: true },
    window: { endsAt: saved.ttl },
    registry: { version: 2 },
    store: {
      async limit() {},
      async save(board, session, grant, event, registryVersion) {
        assert.equal(registryVersion, ctx.registry.version);
        assert.equal(board.ttl, event.ttl);
        if (board.version !== saved.version) throw Object.assign(new Error(), { status: 409 });
        events.push(structuredClone(event));
        saved = structuredClone({ ...board, version: board.version + 1 });
      },
    },
  };
  const send = (payload, start, auth = {}) =>
    recordExecution({ ...ctx, ...auth }, structuredClone(saved), payload, start);
  const begin = (patch = {}, auth) => send({ ...target, ...patch }, true, auth);
  const progress = (run, patch = {}, auth) =>
    send(
      {
        ...target,
        executionId: run.executionId,
        sequence: run.sequence,
        status: 'testing',
        passed: 2,
        failed: 1,
        skipped: 0,
        ...patch,
      },
      false,
      auth,
    );
  const cancel = (run, patch = {}) =>
    cancelExecution({ ...ctx, session: human, who: hash(human.sub) }, structuredClone(saved), {
      ...target,
      executionId: run.executionId,
      sequence: run.sequence,
      ...patch,
    });
  const view = () => workFields(saved, saved.tickets[0], []);
  return { ctx, events, begin, progress, cancel, view, board: () => saved };
}

test('only an assigned provider with fresh consent can claim an actionable task, with a lock per connector', async () => {
  const { ctx, events, begin, progress, board } = fixture();
  for (const auth of [
    { session: connector('Gemini') },
    { session: human },
    { canExecute: false },
    { session: { ...ctx.session, allowed: ['qa.read'] } },
    { session: { ...ctx.session, sub: 'changed' } },
    { site: { ...ctx.site, enabled: false } },
  ])
    await assert.rejects(begin({}, auth), { status: 403 });
  await assert.rejects(begin({}, { window: { endsAt: 1 } }), { status: 410 });
  for (const patch of [{ revision: 1 }, { workVersion: 3 }])
    await assert.rejects(begin(patch), { status: 409 });
  const t = board().tickets[0],
    plan = board().work[id];
  for (const status of ['done', 'awaiting', 'blocked', 'verify']) {
    t.status = status;
    await assert.rejects(begin(), { status: 409 });
  }
  t.status = 'new';
  t.clarifications = [{ question: 'waiting' }];
  await assert.rejects(begin(), { status: 409 });
  delete t.clarifications;
  plan.issuePending = { repo: 'Team/Studio' };
  await assert.rejects(begin(), { status: 409 });
  delete plan.issuePending;
  plan.prState = 'open';
  await assert.rejects(begin(), { status: 409 });
  delete plan.prState;
  assert.equal(events.length, 0);
  const run = await begin();
  for (const session of [connector('Claude', 'other'), connector()]) {
    await assert.rejects(begin({}, { session }), { status: 409 });
    await assert.rejects(progress(run, {}, { session }), { status: 409 });
  }
  await assert.rejects(progress(run, { executionId: randomUUID() }), { status: 409 });
  assert.equal(events.length, 1);
});

test('execution progress preserves the task and keeps eight latest events through terminal retries', async () => {
  const { board, events, begin, progress, cancel, view } = fixture();
  const original = structuredClone(board());
  let run = await begin();
  for (const patch of [
    { status: 'review' },
    { status: 'review', failed: 0, passed: 0 },
    { status: 'done' },
    { status: 'cancelled' },
    { summary: 'unstructured input' },
    { summary: 'test_failure', failed: 0 },
    { summary: 'tests_run', failed: 0, passed: 0 },
    { skipped: -1 },
  ])
    await assert.rejects(progress(run, patch), { status: 400 });
  for (let i = 0; i < 10; i++) {
    const prev = run;
    run = await progress(prev, { passed: i, summary: 'tests_run' });
    assert.deepEqual(await progress(prev, { passed: i, summary: 'tests_run' }), run);
    await assert.rejects(progress(prev, { passed: i + 1 }), { status: 409 });
  }
  const review = { status: 'review', passed: 10, failed: 0, summary: 'needs_review' };
  const final = await progress(run, review);
  assert.deepEqual(await progress(run, review), final);
  assert.equal(final.status, 'review');
  assert.deepEqual(
    final.history.map((event) => event.sequence),
    [5, 6, 7, 8, 9, 10, 11, 12],
  );
  assert.deepEqual(view().execution, final);
  await assert.rejects(cancel(final), { status: 409 });
  await assert.rejects(progress(final), { status: 409 });
  await assert.rejects(begin(), { status: 409 });
  assert.equal(events.length, 12);
  assert.deepEqual(board().tickets, original.tickets);
  assert.deepEqual(board().work, original.work);
});

test('reassignment, plan changes and new revisions isolate past execution attempts', async () => {
  const { begin, progress, cancel, board, view } = fixture();
  const old = await begin();
  const blocked = await progress(old, { status: 'blocked', summary: 'needs_context' });
  assert.equal(blocked.status, 'blocked');
  await assert.rejects(begin(), { status: 409 });
  await assert.rejects(progress(blocked), { status: 409 });
  board().work[id].workVersion++;
  board().work[id].assistant = 'ChatGPT';
  assert.ok(view().execution.stale);
  await assert.rejects(begin({ workVersion: 5 }), { status: 403 });
  const auth = { session: connector('ChatGPT') };
  const fresh = await begin({ workVersion: 5 }, auth);
  assert.notEqual(fresh.executionId, old.executionId);
  assert.equal(fresh.history.length, 1);
  assert.equal(fresh.stale, false);
  await assert.rejects(progress(old, { workVersion: 5 }, auth), { status: 409 });
  await assert.rejects(cancel(old, { workVersion: 5 }), { status: 409 });
  board().tickets[0].revision++;
  assert.ok(view().execution.stale);
  await assert.rejects(progress(fresh, { workVersion: 5 }, auth), { status: 409 });
  const current = await begin({ workVersion: 5, revision: 3 }, auth);
  assert.notEqual(current.executionId, fresh.executionId);
});

test('concurrent claims and progress retain one winner and respect board capacity', async () => {
  const { begin, progress, cancel, board, events, view } = fixture();
  const oneWinner = async (writes) => {
    const results = await Promise.allSettled(writes);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(results.find((r) => r.status === 'rejected').reason.status, 409);
  };
  board().padding = 'x'.repeat(330000);
  await assert.rejects(begin(), { status: 409 });
  delete board().padding;
  await oneWinner([begin(), begin()]);
  const run = view().execution;
  await oneWinner([progress(run), cancel(run)]);
  assert.equal(events.length, 2);
});
