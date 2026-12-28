import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Board } from '../src/board.mjs';
import { Refusal } from '../src/validation.mjs';

const pages = [
  {
    id: 'home',
    project: 'demo',
    path: '/',
    version: 'v1',
    title: 'Inicio',
    targets: [
      { id: 'page', label: 'Página', kind: 'page' },
      { id: 'go', label: 'Ir', kind: 'button' },
    ],
  },
  {
    id: 'list',
    project: 'demo-app',
    path: '/lista',
    version: 'v1',
    title: 'Lista',
    targets: [
      { id: 'page', label: 'Página', kind: 'page' },
      { id: 'add', label: 'Agregar', kind: 'form' },
    ],
  },
];
const report = {
  page: 'home',
  target: 'go',
  kind: 'change',
  impact: 'medium',
  actual: '',
  expected: 'Mostrar el botón en móvil.',
  width: 390,
};
const review = {
  id: 'QA-001',
  revision: 1,
  status: 'doing',
  assignee: 'Equipo A',
  note: 'Se revisó el componente.',
  evidence: 'Simulación en móvil y escritorio.',
};
function rejects(action, status = 400) {
  assert.throws(action, (e) => e instanceof Refusal && e.status === status);
}

test('catalog targets are scoped to a page, report IDs and idempotency are local to one workspace', () => {
  const a = new Board(pages);
  const b = new Board(pages);
  const key = randomUUID();
  rejects(() => a.report({ ...report, page: 'list' }, key));
  rejects(() => a.report({ ...report, target: 'add' }, key));
  rejects(() => a.report({ ...report, page: 'missing' }, key));
  rejects(() => new Board([pages[0], pages[0]]));
  rejects(() => new Board([{ ...pages[0], targets: [...pages[0].targets, pages[0].targets[0]] }]));
  const ticket = a.report(report, key);
  assert.equal(ticket.id, 'QA-001');
  assert.equal(ticket.status, 'new');
  assert.equal(ticket.revision, 1);
  assert.equal(new Date(ticket.createdAt).toISOString(), ticket.updatedAt);
  assert.deepEqual(a.list(false), [ticket]);
  assert.deepEqual(b.list(true), []);
  rejects(() => b.update(review), 404);
  assert.equal(b.report({ ...report, page: 'list', target: 'add' }, key).id, 'QA-001');
  assert.equal(a.report({ ...report, target: 'page' }, randomUUID()).id, 'QA-002');
  assert.equal(b.list(false).length, 1);
});

test('replays retain the original public receipt and neither projection can mutate the board', () => {
  const board = new Board(pages);
  const key = randomUUID();
  const first = board.report(report, key);
  const original = { ...first };
  first.expected = 'Modificado';
  const updated = board.update(review);
  assert.equal(updated.revision, 2);
  assert.equal(updated.expected, report.expected);
  assert.equal(updated.note, review.note);
  updated.note = '';
  const [privateCopy] = board.list(true);
  assert.equal(privateCopy.note, review.note);
  privateCopy.status = 'done';
  const [client] = board.list(false);
  assert.equal(client.status, 'doing');
  for (const field of ['assignee', 'note', 'evidence']) assert.equal(Object.hasOwn(client, field), false);
  client.width = 200;
  assert.equal(board.list(false)[0].width, report.width);
  assert.deepEqual(
    board.report({ ...report, expected: '  ' + report.expected }, key.toUpperCase()),
    original,
  );
  rejects(() => board.report({ ...report, width: 900 }, key), 409);
  assert.equal(board.list(false).length, 1);
});

test('closed inputs and synthetic text reject malformed data without echoing it', () => {
  const board = new Board(pages);
  const key = randomUUID();
  for (const patch of [
    { ssr: true },
    { actual: null },
    { kind: 'other' },
    { impact: ['high'] },
    { width: 199 },
    { width: 10001 },
    { width: 390.5 },
    { width: '390' },
    { width: NaN },
    { target: {} },
    { expected: '   ' },
    { actual: 'a'.repeat(501) },
    { expected: 'a'.repeat(501) },
  ])
    rejects(() => board.report({ ...report, ...patch }, key));
  const { expected, ...missing } = report;
  rejects(() => board.report(missing, key));
  rejects(() => board.report(report, 'not-a-uuid'));
  for (const bad of [
    'https://example.invalid',
    'www.example.invalid',
    'ｗｗｗ.example.invalid',
    '//example.invalid',
    'demo@example.invalid',
    '000 000 0000',
    'contraseña=',
    'token:',
    'access_token=',
    '<img>',
    'texto\u202E',
    'texto\u0000',
  ]) {
    assert.throws(
      () => board.report({ ...report, expected: bad }, key),
      (e) => e instanceof Refusal && e.status === 400 && !e.message.includes(bad),
    );
  }
  assert.deepEqual(board.list(true), []);
  board.report({ ...report, width: 200, expected: 'a'.repeat(500), actual: 'A\r\nB' }, key);
  assert.equal(board.list(false)[0].actual, 'A\nB');
  for (const patch of [
    { expected },
    { revision: '1' },
    { status: 'closed' },
    { note: [] },
    { evidence: 'https://example.invalid' },
    { note: 'a'.repeat(501) },
    { evidence: 'a'.repeat(501) },
    { assignee: 'a'.repeat(61) },
    { assignee: 'A\nB' },
    { assignee: 'A\u2028B' },
  ])
    rejects(() => board.update({ ...review, ...patch }));
  assert.equal(board.list(true)[0].revision, 1);
  assert.equal(board.update({ ...review, assignee: 'a'.repeat(60), evidence: 'a'.repeat(500) }).revision, 2);
});

test('transitions require a fresh revision, a blocker reason and all three internal fields at closure', () => {
  const board = new Board(pages);
  board.report(report, randomUUID());
  const move = (status, patch = {}) =>
    board.update({ ...review, revision: board.list(true)[0].revision, status, ...patch });
  rejects(() => move('done'), 409);
  rejects(() => move('verify'), 409);
  rejects(() => move('blocked', { note: ' ' }));
  assert.equal(move('blocked').revision, 2);
  rejects(() => board.update(review), 409);
  rejects(() => move('verify'), 409);
  move('doing');
  move('blocked');
  move('doing');
  rejects(() => move('done'), 409);
  move('verify');
  move('blocked');
  move('doing');
  move('verify');
  move('doing');
  move('verify');
  for (const field of ['assignee', 'note', 'evidence']) rejects(() => move('done', { [field]: '  ' }));
  assert.equal(board.list(false)[0].status, 'verify');
  assert.equal(move('done').status, 'done');
  rejects(() => move('done', { evidence: '' }));
  assert.equal(move('done', { note: 'Nota corregida' }).note, 'Nota corregida');
  rejects(() => move('blocked'), 409);
  assert.equal(move('doing').status, 'doing');
});

test('bounded workspace permits retries at capacity and rejects new records', () => {
  const board = new Board(pages);
  const key = randomUUID();
  const first = board.report(report, key);
  for (let i = 2; i <= 100; i++) {
    board.report({ ...report, width: 10000, impact: 'high', kind: 'bug' }, randomUUID());
  }
  assert.equal(board.list(false).at(-1)?.id, 'QA-100');
  rejects(() => board.report(report, randomUUID()), 429);
  assert.deepEqual(board.report(report, key), first);
});

test('a clarification blocks work until the requester answers and invalidates earlier evidence', () => {
  const board = new Board(pages);
  const key = randomUUID();
  const first = board.report(report, key);
  const { id } = first;
  const question = '¿En qué vista?';
  const answer = 'En la portada.';
  board.update(review);
  board.update({ ...review, status: 'verify', revision: 2 });
  const asked = board.ask({ id, revision: 3, question });
  assert.equal(asked.status, 'blocked');
  assert.equal(asked.revision, 4);
  assert.deepEqual(asked.clarifications, [{ question }]);
  assert.equal(board.list(true)[0].note, review.note);
  assert.equal(board.list(true)[0].evidence, review.evidence);
  asked.clarifications[0].answer = 'Otro texto';
  rejects(() => board.ask({ id, revision: 4, question }), 409);
  rejects(() => board.update({ ...review, revision: 4 }), 409);
  const saved = board.update({ ...review, revision: 4, status: 'blocked', note: '' });
  saved.clarifications[0].question = '';
  assert.deepEqual(board.list(false)[0].clarifications, [{ question }]);
  rejects(() => board.answer({ id, revision: 4, answer }), 409);
  const answered = board.answer({ id, revision: 5, answer });
  assert.equal(answered.status, 'new');
  assert.equal(answered.revision, 6);
  assert.deepEqual(answered.clarifications, [{ question, answer }]);
  answered.clarifications.pop();
  const owner = board.list(true)[0];
  assert.equal(owner.evidence, '');
  assert.equal(owner.assignee, review.assignee);
  owner.clarifications[0].question = '';
  const client = board.list(false)[0];
  assert.deepEqual(client.clarifications, [{ question, answer }]);
  client.clarifications[0].answer = '';
  assert.deepEqual(board.list(true)[0].clarifications, [{ question, answer }]);
  for (const view of [asked, answered, client]) {
    for (const field of ['assignee', 'note', 'evidence']) assert.equal(Object.hasOwn(view, field), false);
  }
  rejects(() => board.answer({ id, revision: 6, answer }), 409);
  assert.deepEqual(board.report(report, key), first);
});

test('clarifications require closed inputs, safe text, current revision, open status and at most five rounds', () => {
  const board = new Board(pages);
  const { id } = board.report(report, randomUUID());
  const question = 'q'.repeat(500);
  const answer = 'a'.repeat(500);
  const invalid = ['', '   ', 'a'.repeat(501), 'https://example.invalid', null, []];
  rejects(() => board.ask({ id, question, revision: 1, note: '' }));
  rejects(() => board.ask({ id, question, revision: 0 }), 409);
  for (const value of invalid) rejects(() => board.ask({ id, question: value, revision: 1 }));
  board.ask({ id, question, revision: 1 });
  rejects(() => board.answer({ id, answer, revision: 2, evidence: '' }));
  for (const value of invalid) rejects(() => board.answer({ id, answer: value, revision: 2 }));
  board.answer({ id, answer, revision: 2 });
  board.update({ ...review, revision: 3, status: 'blocked' });
  for (let revision = 4; revision <= 10; revision += 2) {
    board.ask({ id, revision, question });
    board.answer({ id, revision: revision + 1, answer });
  }
  rejects(() => board.ask({ id, question, revision: 12 }), 409);
  assert.equal(board.list(false)[0].clarifications?.length, 5);
  const second = board.report(report, randomUUID());
  board.update({ ...review, id: second.id });
  board.update({ ...review, id: second.id, revision: 2, status: 'verify' });
  board.update({ ...review, id: second.id, revision: 3, status: 'done' });
  rejects(() => board.ask({ id: second.id, revision: 4, question }), 409);
  board.update({ ...review, id: second.id, revision: 4, status: 'doing' });
  assert.equal(board.ask({ id: second.id, revision: 5, question }).status, 'blocked');
});
