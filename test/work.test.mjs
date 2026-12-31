import test from 'node:test';
import assert from 'node:assert/strict';
import { assigneeOf } from '../src/board.mjs';
import { fitWorkResponse, workIdentity } from '../src/work.mjs';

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
