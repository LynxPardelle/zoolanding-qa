import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Board } from '../src/board.mjs';

const pages = [{ id: 'home', targets: [{ id: 'page' }] }];
const report = {
  page: 'home',
  target: 'page',
  width: 390,
  kind: 'change',
  impact: 'low',
  actual: '',
  expected: 'Ampliar el texto.',
};
const ticket = new Board(pages).report(report, randomUUID());

test('rehydration uses explicit reporter fields, including nested clarification data', () => {
  const question = '¿En qué página?';
  const persisted = {
    ...ticket,
    status: 'blocked',
    assignee: 'Equipo A',
    note: 'Nota interna',
    evidence: 'Prueba interna',
    hiddenMetadata: 'internal',
    clarifications: [{ question, note: 'internal', privateAttachment: {} }],
  };
  const board = new Board(pages, [persisted]);
  assert.deepEqual(board.list(false), [{ ...ticket, status: 'blocked', clarifications: [{ question }] }]);
  const answer = 'En la portada.';
  const receipt = board.answer({ id: ticket.id, revision: ticket.revision, answer });
  assert.deepEqual(receipt.clarifications, [{ question, answer }]);
  assert.deepEqual(board.list(false), [receipt]);
  assert.doesNotMatch(JSON.stringify(receipt), /internal|interna|Equipo/);
  assert.equal(board.list(true)[0].note, persisted.note);
  for (const patch of [
    { actual: { internal: true } },
    { clarifications: [{ question, answer: { note: 'internal' } }] },
  ])
    assert.throws(() => new Board(pages, [{ ...persisted, ...patch }]), { status: 503 });
});

test('ticket numbers stay monotonic across gaps, reordering, archival and legacy board recovery', () => {
  const legacy = new Board(pages, [{ ...ticket, id: 'QA-003' }, ticket]);
  assert.equal(legacy.report(report, randomUUID()).id, 'QA-004');
  const restored = new Board(pages, [ticket], legacy.lastTicket);
  assert.equal(restored.report(report, randomUUID()).id, 'QA-005');
  assert.equal(new Board(pages, [], restored.lastTicket).report(report, randomUUID()).id, 'QA-006');
  assert.throws(() => new Board(pages, [ticket, ticket]), { status: 503 });
  assert.throws(() => new Board(pages, [{ ...ticket, id: 'QA-000' }]), { status: 503 });
  assert.throws(() => new Board(pages, [], -1), { status: 503 });
  assert.throws(() => new Board(pages, [], 999).report(report, randomUUID()), { status: 429 });
});
