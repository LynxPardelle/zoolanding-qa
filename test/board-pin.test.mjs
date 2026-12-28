import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Board } from '../src/board.mjs';

const pages = [{ id: 'home', targets: [{ id: 'page' }, { id: 'heroTitle' }] }];
const report = {
  page: 'home',
  target: 'page',
  width: 390,
  kind: 'change',
  impact: 'medium',
  actual: '',
  expected: 'Revisar el título en móvil.',
};
const pin = { pinX: 0, pinY: 10000, pinWidth: 390, pinHeight: 200000 };

test('page and element pins stay flat and survive storage, private work and public conversation', () => {
  for (const [target, spot] of [
    ['page', pin],
    ['heroTitle', { pinX: 10000, pinY: 0, pinWidth: 1, pinHeight: 1 }],
    ['page', { ...pin, pinWidth: 10000 }],
  ]) {
    const ticket = new Board(pages).report({ ...report, target, ...spot }, randomUUID());
    const { id } = ticket;
    const board = new Board(pages, [{ ...ticket, pinUrl: 'internal', pinMetadata: {} }]);
    const changed = board.update({
      id,
      revision: 1,
      status: 'doing',
      note: 'Dato interno',
      evidence: '',
      assignee: '',
    });
    const question = board.ask({ id, revision: 2, question: '¿En qué pantalla?' });
    const answer = board.answer({ id, revision: 3, answer: 'En móvil.' });
    const restored = new Board(pages, JSON.parse(JSON.stringify(board.list(true))));
    const publicCopy = restored.list(false)[0];
    assert.deepEqual(answer, publicCopy);
    assert.equal(restored.list(true)[0].note, 'Dato interno');
    for (const row of [ticket, changed, question, publicCopy, restored.list(true)[0]]) {
      assert.equal(row.width, 390);
      assert.equal(row.target, target);
      assert.deepEqual(
        Object.fromEntries(Object.entries(row).filter(([key]) => key.startsWith('pin'))),
        spot,
      );
    }
  }
});

test('invalid, partial and unapproved points fail before numbering or projecting an unsafe ticket', () => {
  const board = new Board(pages);
  const input = { ...report, ...pin };
  for (const field of Object.keys(pin)) {
    const bad = field === 'pinWidth' || field === 'pinHeight' ? 0 : -1;
    const incomplete = { ...input };
    delete incomplete[field];
    const invalid = [
      null,
      undefined,
      1.5,
      Infinity,
      NaN,
      '1',
      false,
      {},
      [],
      bad,
      field === 'pinHeight' ? 200001 : 10001,
    ];
    for (const row of [incomplete, ...invalid.map((value) => ({ ...input, [field]: value }))]) {
      assert.throws(() => board.report(row, randomUUID()), { status: 400 });
      assert.throws(() => new Board(pages, [{ ...row, id: 'QA-001' }]), { status: 503 });
    }
  }
  for (const patch of [
    { target: 'missing' },
    { page: 'missing' },
    { pinText: 'sample' },
    { pin: { ...pin } },
  ]) {
    assert.throws(() => board.report({ ...input, ...patch }, randomUUID()), { status: 400 });
  }
  assert.equal(board.lastTicket, 0);
  const legacy = board.report(report, randomUUID());
  assert.equal(legacy.id, 'QA-001');
  assert.deepEqual(new Board(pages, [legacy]).list(false), [legacy]);
  assert.ok(!Object.keys(legacy).some((k) => k.startsWith('pin')));
});

test('idempotency covers exact pin position, original area and switching to or from an unmarked report', () => {
  const board = new Board(pages);
  const plainKey = randomUUID(),
    pinKey = randomUUID();
  const input = { ...report, ...pin };
  board.report(report, plainKey);
  const original = board.report(input, pinKey);
  original.pinX = 20;
  assert.equal(board.report(input, pinKey).pinX, 0);
  assert.throws(() => board.report(input, plainKey), { status: 409 });
  assert.throws(() => board.report(report, pinKey), { status: 409 });
  for (const field of Object.keys(pin)) {
    assert.throws(() => board.report({ ...input, [field]: 42 }, pinKey), { status: 409 });
  }
  assert.equal(board.lastTicket, 2);
});
