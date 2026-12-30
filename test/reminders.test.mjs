import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingFor, scheduledSlot, slotFor } from '../src/reminders.mjs';
import { noticeMessage } from '../src/mail.mjs';

test('TEST schedule checks event source, time, rule, function and HTTP isolation', () => {
  const account = '0'.repeat(12);
  const event = {
    version: '0',
    'detail-type': 'Scheduled Event',
    account,
    source: 'aws.events',
    region: 'us-east-1',
    time: '2026-06-01T16:00:04Z',
    resources: ['arn:aws:events:us-east-1:' + account + ':rule/zoolanding-qa-testing-reminders'],
  };
  const context = {
    invokedFunctionArn: 'arn:aws:lambda:us-east-1:' + account + ':function:zoolanding-qa-testing',
  };
  const when = Date.parse(event.time) / 1000;
  const call = (e = {}, now = when, c = context, stage = 'testing') =>
    scheduledSlot({ ...event, ...e }, c, stage, now);
  assert.deepEqual(call(), { index: 0, date: '2026-06-01' });
  const time = '2026-06-01T23:45:35Z';
  assert.equal(call({ time }, Date.parse(time) / 1000).index, 31);
  for (const change of [
    { source: 'other' },
    { region: 'other' },
    { requestContext: {} },
    { resources: [] },
    { time: 'invalid' },
    { account: 'wrong' },
  ])
    assert.equal(call(change), undefined);
  for (const r of [
    call({}, when - 90),
    call({}, when + 301),
    call({}, when, {}),
    call({}, when, context, 'production'),
  ])
    assert.equal(r, undefined);
  assert.equal(new Set(Array.from({ length: 1000 }, (_, i) => slotFor(String(i)))).size, 32);
});

test('only outstanding questions and approvals for this owner in the active round count', () => {
  const now = Date.now() / 1000;
  const t = {
    status: 'awaiting',
    roundId: 'current',
    updatedAt: new Date((now - 86401) * 1000).toISOString(),
  };
  const q = { ...t, status: 'blocked', clarifications: [{ question: 'Pending' }] };
  const tickets = [
    t,
    q,
    { ...q, clarifications: [{ question: 'Resolved', answer: 'Done' }] },
    { ...q, status: 'done' },
    { ...t, roundId: 'past' },
    { ...t, updatedAt: new Date().toISOString() },
    t,
  ].map((ticket, id) => ({ ...ticket, id }));
  const board = {
    tickets,
    rounds: { items: [{ id: 'current', phase: 'open' }] },
    owners: Object.fromEntries(tickets.map(({ id }) => [id, id === 6 ? 'else' : 'mine'])),
  };
  assert.deepEqual(pendingFor(board, 'mine', now, now + 86401), {
    questions: 1,
    approvals: 1,
    finalDay: false,
  });
  assert.deepEqual(pendingFor(board, 'mine', now, now + 200), { questions: 1, approvals: 2, finalDay: true });
  board.rounds.items[0].phase = 'closed';
  assert.deepEqual(pendingFor(board, 'mine', now, now + 200), { questions: 0, approvals: 0, finalDay: true });
});

test('portal emails contain a plain destination, without report contents or access material', () => {
  const origin = 'https://qa-test.example.test';
  for (const kind of ['portal-reminder', 'portal-invite']) {
    const input = {
      kind,
      email: 'client@example.test',
      scope: 'client',
      domain: 'site.example.test',
      code: '00000000',
      project: 'internal',
      questions: 1,
      approvals: 2,
      finalDay: true,
    };
    const { Text, Html } = noticeMessage(origin, input).Content.Simple.Body;
    for (const value of [Text.Data, Html.Data]) {
      assert.ok(value.includes(origin + '/portal'));
      assert.doesNotMatch(value, /internal|00000000|client@|\?project|#ticket/);
      if (kind === 'portal-reminder') assert.match(value, /1 pregunta por responder y 2 cambios/);
    }
    assert.throws(() => noticeMessage(origin, { ...input, scope: 'team' }));
    if (kind === 'portal-reminder')
      assert.throws(() => noticeMessage(origin, { ...input, questions: 0, approvals: 0 }));
  }
});
