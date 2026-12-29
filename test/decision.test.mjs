import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Board } from '../src/board.mjs';

const pages = [{ id: 'home', targets: [{ id: 'title' }] }];
const report = {
  page: 'home',
  target: 'title',
  width: 390,
  kind: 'change',
  impact: 'low',
  actual: '',
  expected: 'Ampliar el título.',
};
const review = {
  assignee: 'Equipo interno',
  note: 'Nota interna',
  evidence: 'Prueba interna',
};
const summary = 'Aumentamos el tamaño del título.';
const ref = (board) => {
  const [{ id, revision }] = board.list(false);
  return { id, revision };
};
const move = (board, status, fields = {}) => board.update({ ...ref(board), ...review, status, ...fields });
const restored = (board) => new Board(pages, JSON.parse(JSON.stringify(board.list(true))));
const verified = (roundId) => {
  const board = new Board(pages);
  board.report(report, randomUUID(), roundId);
  move(board, 'doing');
  move(board, 'verify');
  return board;
};

test('the server assigns the round once, including zero, without changing legacy receipts or closure', () => {
  const board = new Board(pages);
  for (const roundId of [null, '1', false, 1.5, NaN, -1, 101, {}, []])
    assert.throws(() => board.report(report, randomUUID(), roundId), { status: 400 });
  for (const fields of [{ roundId: 1 }, { decisions: [] }, { summary }])
    assert.throws(() => board.report({ ...report, ...fields }, randomUUID(), 1), { status: 400 });
  assert.equal(board.lastTicket, 0);
  for (const roundId of [undefined, 0, 1, 100]) {
    const key = randomUUID();
    const first = board.report(report, key, roundId);
    assert.equal(first.roundId, roundId);
    assert.equal(Object.hasOwn(first, 'roundId'), roundId !== undefined);
    assert.deepEqual(first.decisions, roundId === undefined ? undefined : []);
    assert.deepEqual(board.report(report, key, roundId), first);
    assert.throws(() => board.report(report, key, 2), { status: 409 });
    assert.throws(() => board.report({ ...report, width: 400 }, key, roundId), { status: 409 });
  }
  assert.deepEqual(restored(board).list(false), board.list(false));
  const legacy = verified();
  assert.throws(() => move(legacy, 'awaiting', { summary }));
  assert.throws(() => legacy.decide({ ...ref(legacy), decision: 'approve' }), { status: 409 });
  assert.equal(move(legacy, 'done').status, 'done');
  assert.equal(move(legacy, 'done', { note: 'Actualizado' }).note, 'Actualizado');
});

test('only verified work with complete private fields and a safe public summary can be proposed', () => {
  const board = new Board(pages);
  board.report(report, randomUUID(), 0);
  assert.throws(() => move(board, 'awaiting', { summary }), { status: 409 });
  move(board, 'doing');
  assert.throws(() => move(board, 'awaiting', { summary }), { status: 409 });
  assert.throws(() => move(board, 'verify', { summary }), { status: 400 });
  move(board, 'verify');
  assert.throws(() => move(board, 'done'), { status: 409 });
  assert.throws(() => move(board, 'awaiting'), { status: 400 });
  for (const key of Object.keys(review))
    assert.throws(() => move(board, 'awaiting', { summary, [key]: '  ' }), { status: 400 });
  for (const value of [
    '',
    '  ',
    'x'.repeat(501),
    '\u0344'.repeat(500),
    null,
    {},
    'https://example.invalid',
    '<i>',
    'token:',
  ])
    assert.throws(() => move(board, 'awaiting', { summary: value }), { status: 400 });
  const proposed = move(board, 'awaiting', { summary: '  ' + summary + '  ' });
  assert.equal(proposed.revision, 4);
  assert.equal(proposed.summary, summary);
  for (const status of ['blocked', 'verify', 'done', 'awaiting'])
    assert.throws(() => move(board, status, status === 'awaiting' ? { summary } : {}), { status: 409 });
  assert.throws(() => board.ask({ ...ref(board), question: '¿Listo?' }), { status: 409 });
  assert.doesNotMatch(JSON.stringify(board.list(false)), /intern/);
  const before = ref(board);
  const withdrawn = move(board, 'doing', { evidence: 'Otra prueba' });
  assert.equal(withdrawn.evidence, '');
  assert.ok(!Object.hasOwn(withdrawn, 'summary'));
  assert.throws(() => board.decide({ ...before, decision: 'approve' }), { status: 409 });
  assert.throws(() => board.decide({ ...ref(board), decision: 'approve' }), { status: 409 });
});

test('a decision concerns one exact proposal, preserves feedback and requires fresh evidence after changes', () => {
  let board = verified(3);
  move(board, 'awaiting', { summary });
  board = restored(board);
  const first = ref(board);
  const decline = { ...first, decision: 'changes' };
  assert.throws(() => board.decide(decline), { status: 400 });
  for (const comment of [null, 1, [], '  ', 'x'.repeat(501), 'www.example.invalid', '<b>'])
    assert.throws(() => board.decide({ ...decline, comment }), { status: 400 });
  for (const patch of [
    { decision: 'approve', comment: null },
    { decision: 'approve', comment: 'token:' },
    { decision: 'done' },
    { decision: ['changes'] },
    { summary },
    { note: 'privado' },
    { revision: '4' },
  ])
    assert.throws(() => board.decide({ ...decline, comment: 'Revisar', ...patch }), { status: 400 });
  assert.throws(() => board.decide({ ...decline, id: 'QA-002', comment: 'Revisar' }), { status: 404 });
  const comment = 'Más grande, por favor.';
  const returned = board.decide({ ...decline, comment: ' ' + comment + ' ' });
  assert.equal(returned.status, 'doing');
  assert.equal(returned.revision, first.revision + 1);
  assert.ok(!Object.hasOwn(returned, 'summary'));
  const previous = {
    revision: first.revision,
    decision: 'changes',
    comment,
    summary,
    at: returned.updatedAt,
  };
  assert.deepEqual(returned.decisions, [previous]);
  assert.equal(new Date(previous.at).toISOString(), previous.at);
  assert.doesNotMatch(JSON.stringify(returned), /intern/);
  assert.equal(board.list(true)[0].evidence, '');
  assert.equal(board.list(true)[0].note, review.note);
  returned.decisions[0].comment = 'Otra indicación';
  move(board, 'verify');
  const next = 'Aumentamos el título otra vez.';
  move(board, 'awaiting', { summary: next });
  assert.throws(() => board.decide({ ...first, decision: 'approve' }), { status: 409 });
  const second = ref(board);
  const approve = { ...second, decision: 'approve' };
  const done = board.decide(approve);
  assert.equal(done.status, 'done');
  assert.equal(done.revision, second.revision + 1);
  assert.ok(!Object.hasOwn(done, 'summary'));
  assert.deepEqual(done.decisions, [
    previous,
    { revision: second.revision, decision: 'approve', comment: '', summary: next, at: done.updatedAt },
  ]);
  assert.doesNotMatch(JSON.stringify(done), /intern/);
  assert.throws(() => board.decide(approve), { status: 409 });
  board = restored(board);
  assert.deepEqual(board.list(false), [done]);
  assert.equal(board.list(true)[0].evidence, review.evidence);
  assert.throws(() => move(board, 'done'), { status: 409 });
  assert.throws(() => board.ask({ ...ref(board), question: '¿Listo?' }), { status: 409 });
  const reopened = move(board, 'doing');
  assert.equal(reopened.evidence, '');
  assert.deepEqual(reopened.decisions, done.decisions);
  move(board, 'verify');
  assert.throws(() => move(board, 'done'), { status: 409 });
  move(board, 'awaiting', { summary });
  const latest = board.decide({ ...ref(board), decision: 'approve', comment: ' Listo. ' });
  assert.equal(latest.decisions.at(-1).comment, 'Listo.');
});

test('rehydration projects only approved fields and refuses malformed proposals and approvals', () => {
  const board = verified(1);
  move(board, 'awaiting', { summary });
  const [pending] = board.list(true);
  for (const patch of [
    { roundId: '1' },
    { roundId: 101 },
    { summary: {} },
    { summary: ' ' },
    { decisions: {} },
    { evidence: '' },
    { clarifications: [{ question: '¿Qué falta?' }] },
  ])
    assert.throws(() => new Board(pages, [{ ...pending, ...patch }]), { status: 503 });
  const expected = board.decide({ ...ref(board), decision: 'approve' });
  const [stored] = board.list(true);
  const [record] = stored.decisions;
  stored.decisions[0].note = 'Dato interno';
  stored.extra = 'Privado';
  assert.deepEqual(new Board(pages, [stored]).list(false), [expected]);
  for (const patch of [
    { revision: '4' },
    { revision: 3 },
    { revision: 5 },
    { decision: 'changes', comment: 'Otra vez' },
    { decision: 'approved' },
    { summary: {} },
    { comment: [] },
    { at: 'ayer' },
  ])
    assert.throws(() => new Board(pages, [{ ...stored, decisions: [{ ...record, ...patch }] }]), {
      status: 503,
    });
  for (const decisions of [[], [null], [record, record]])
    assert.throws(() => new Board(pages, [{ ...stored, decisions }]), { status: 503 });
});

test('several requests for changes retain their history and allow a final approval', () => {
  const board = verified(0);
  for (let i = 1; i <= 10; i++) {
    move(board, 'awaiting', { summary: 'x'.repeat(500) });
    const answer = board.decide({ ...ref(board), decision: 'changes', comment: 'y'.repeat(500) });
    assert.equal(answer.decisions.length, i);
    move(board, 'verify');
  }
  move(board, 'awaiting', { summary });
  const done = board.decide({ ...ref(board), decision: 'approve' });
  assert.equal(done.decisions.length, 11);
  assert.deepEqual(restored(board).list(false), [done]);
});

test('clarifications preserve past decisions and keep a new proposal blocked until answered', () => {
  const board = verified(1);
  move(board, 'awaiting', { summary: ' Aumentamos el ti\u0301tulo.\r\nOtra línea. ' });
  const { decisions } = board.decide({ ...ref(board), decision: 'changes', comment: 'Revisar en móvil.' });
  assert.equal(decisions[0].summary, 'Aumentamos el título.\nOtra línea.');
  board.ask({ ...ref(board), question: '¿En qué pantalla?' });
  assert.throws(() => move(board, 'awaiting', { summary }), { status: 409 });
  const current = restored(board);
  const reply = current.answer({ ...ref(current), answer: 'En la portada.' });
  assert.deepEqual(reply.decisions, decisions);
  assert.equal(reply.status, 'new');
  assert.equal(reply.roundId, 1);
  assert.ok(!Object.hasOwn(reply, 'summary'));
});
