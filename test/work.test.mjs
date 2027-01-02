import test from 'node:test';
import assert from 'node:assert/strict';
import { assigneeOf } from '../src/board.mjs';
import { changeWork, fitWorkResponse, workFields, workIdentity } from '../src/work.mjs';

function aiTask() {
  const ticket = { id: 'QA-001', revision: 3, status: 'doing', assignee: 'qa-equipo' };
  const board = { tickets: [ticket], ttl: Math.floor(Date.now() / 1000) + 3600 };
  const plan = {
    id: ticket.id,
    revision: 3,
    assignee: ticket.assignee,
    priority: 'high',
    issue: '',
    pr: '',
    due: '',
  };
  const saves = [];
  const context = {
    registry: { version: 7 },
    window: { endsAt: board.ttl },
    session: { sub: 'synthetic' },
    site: { id: 'taller', enabled: true },
    store: { limit: async () => {}, save: async (...args) => saves.push(args) },
  };
  const save = (workVersion, changes) =>
    changeWork(context, board, { ...plan, workVersion, ...changes }, false);
  const fields = () => workFields(board, ticket, []);
  return { board, ticket, context, save, fields, saves };
}

test('a planning assignment preserves the human, survives legacy edits and clears independently', async () => {
  const { save, fields, ticket, board, saves } = aiTask();
  const before = structuredClone(ticket);
  assert.ok(!('assistant' in fields()));
  await save(0, { assistant: 'Claude', assistantMode: 'investigate' });
  assert.equal(fields().assistant, 'Claude');
  assert.equal(fields().assistantMode, 'investigate');
  assert.equal(fields().workVersion, 1);
  assert.equal(board.work[ticket.id].assignmentId, undefined);
  await save(1, { priority: 'low' });
  assert.equal(fields().assistant, 'Claude');
  assert.equal(fields().priority, 'low');
  await save(2, { assistant: 'Gemini CLI', assistantMode: 'review' });
  assert.equal(fields().assistantMode, 'review');
  assert.equal(fields().assistant, 'Gemini CLI');
  ticket.status = 'verify';
  await save(3, { assistant: '', assistantMode: '' });
  assert.ok(!('assistant' in fields()) && !('assistantMode' in fields()));
  assert.equal(fields().workVersion, 4);
  assert.deepEqual(ticket, { ...before, status: 'verify' });
  assert.equal(saves.length, 4);
  for (const [, , , audit, registry] of saves) {
    assert.equal(registry, 7);
    assert.equal(audit.action, 'work-save');
    assert.ok(!('assistant' in audit));
  }
});

test('assistant assignments require paired enums, exact revisions and actionable work', async () => {
  const { save, ticket, context, board, saves } = aiTask();
  const valid = { assistant: 'ChatGPT', assistantMode: 'implement' };
  for (const bad of [
    { assistant: 'ChatGPT' },
    { assistantMode: 'implement' },
    { ...valid, assistant: '' },
    { ...valid, assistantMode: '' },
    { ...valid, assistant: 'unknown' },
    { ...valid, assistantMode: 'publish' },
    { ...valid, assistant: [] },
    { ...valid, freeText: 'Hidden' },
  ])
    await assert.rejects(save(0, bad), { status: 400 });
  await assert.rejects(save(1, valid), { status: 409 });
  await assert.rejects(save(0, { ...valid, revision: 2 }), { status: 409 });
  context.site.enabled = false;
  await assert.rejects(save(0, valid), { status: 409 });
  context.site.enabled = true;
  ticket.clarifications = [{ question: 'Pending' }];
  await assert.rejects(save(0, valid), { status: 409 });
  ticket.clarifications = [];
  for (const status of ['blocked', 'verify', 'awaiting', 'done']) {
    ticket.status = status;
    await assert.rejects(save(0, valid), { status: 409 });
  }
  ticket.status = 'new';
  for (const prState of ['open', 'merged']) {
    board.work = { [ticket.id]: { prState } };
    await assert.rejects(save(0, valid), { status: 409 });
  }
  assert.equal(saves.length, 0);
});

test('work uses the Central calendar, including both daylight and standard time', () => {
  const session = { permanent: true, username: 'qa-manager' };
  const identify = (at) => workIdentity(session, Date.parse(at) / 1000);
  assert.deepEqual(identify('2027-01-01T05:59:59Z'), { me: 'qa-manager', today: '2026-12-31' });
  assert.equal(identify('2027-01-01T06:00:00Z').today, '2027-01-01');
  assert.equal(identify('2027-07-01T04:59:59Z').today, '2027-06-30');
  assert.equal(identify('2027-07-01T05:00:00Z').today, '2027-07-01');
});

test('the self-assignment alias stays valid even when a username or generated tag looks like a phone', () => {
  for (const session of [
    { sub: 'synthetic-11' },
    { permanent: true, username: 'qa-a1234-567890', sub: 'example' },
  ]) {
    const { me } = workIdentity(session, 12345678);
    assert.equal(assigneeOf(me), me);
    assert.equal(workIdentity(session, 12345999).me, me);
  }
});

test('deferred boards remove delivery history even without tickets', () => {
  const projects = [
    { id: 'entry', tickets: [], deliveries: [{ id: 'demo' }] },
    { id: 'other', tickets: [], deliveries: [{ data: 'X'.repeat(5_500_000) }] },
  ];
  fitWorkResponse(projects, 'entry');
  assert.equal(projects[0].deliveries[0].id, 'demo');
  assert.equal(projects[1].deferred, true);
  assert.equal(projects[1].unreadable, true);
  assert.ok(!Object.hasOwn(projects[1], 'deliveries'));
});

test('a large work list keeps the entry project and explicitly marks deferred rows', () => {
  const projects = Array.from({ length: 100 }, (_, index) => ({
    id: 'site-' + index,
    tickets: Array.from({ length: 100 }, () => ({ context: 'Página "Iniciar" '.repeat(40) })),
    clients: { active: 2 },
    round: { id: 'R-01' },
  }));
  const size = () => Buffer.byteLength(JSON.stringify({ body: JSON.stringify({ projects }) }));
  assert.ok(size() > 6_000_000);
  fitWorkResponse(projects, 'site-99');
  assert.ok(size() < 6_000_000);
  assert.equal(projects[99].tickets.length, 100);
  assert.ok(projects.some((p) => p.deferred));
  for (const p of projects.filter((row) => row.deferred)) {
    assert.equal(p.unreadable, true);
    assert.equal(p.tickets.length, 0);
    assert.equal(p.clients, null);
    assert.equal(p.round, null);
  }
});
