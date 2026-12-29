import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Board } from '../src/board.mjs';
import { compiled } from '../src/landings.mjs';
import { overview } from '../src/overview.mjs';

const now = 2_000_000_000;
const end = now + 60;
const site = (id) => ({
  id,
  title: 'Proyecto ' + id,
  domain: id + '.example.test',
  enabled: true,
  version: 1,
  pages: [{ id: 'home', title: 'Inicio', path: '/', controls: [] }],
});
const read = (projects, get) => overview({ store: { get }, registry: { projects }, now });
const at = new Date(now * 1000).toISOString();
const approval = { decision: 'approve', revision: 4, comment: 'Privado', summary: 'Privado', at };
const internal = { assignee: 'Privado', note: 'Privado', evidence: 'Privado' };
const ticket = (id, values = {}) => ({
  id: 'QA-' + String(id).padStart(3, '0'),
  status: 'new',
  impact: 'high',
  updatedAt: at,
  actual: 'Privado',
  expected: 'Privado',
  revision: 1,
  ...values,
});
const named = { id: 1, phase: 'review', name: 'Navegación', release: 'v1' };
const rosterRow = (alias, active, expires) => ({
  alias,
  active,
  expires,
  id: randomUUID(),
  sub: randomUUID(),
  grantVersion: randomUUID(),
});
const stored =
  (rows) =>
  ({ pk, sk }) =>
    rows[sk] && { pk, sk, ...rows[sk] };

test('a paused project exposes progress, never private ticket fields or client names', async () => {
  const paused = { ...site('alpha'), enabled: false, secret: 'Privado' };
  const board = new Board(compiled(paused).pages);
  const { id } = board.report(
    {
      page: 'home',
      target: 'page',
      kind: 'change',
      width: 400,
      impact: 'medium',
      actual: '',
      expected: 'Privado',
    },
    randomUUID(),
    1,
  );
  board.ask({ id, revision: 1, question: 'Privado' });
  const rows = {
    PILOT_WINDOW: { endsAt: end },
    ROSTER: {
      version: 1,
      clients: [
        rosterRow('privado', true, end),
        rosterRow('inactive', false, end),
        rosterRow('past', true, now),
      ],
    },
    BOARD: {
      ttl: end,
      tickets: board.list(true),
      owners: { [id]: 'Privado' },
      shots: [id],
      rounds: { items: [{ ...named, secret: 'Privado' }] },
    },
  };
  const [summary] = await read([paused], stored(rows));
  assert.deepEqual(summary, {
    id: paused.id,
    title: paused.title,
    domain: paused.domain,
    enabled: false,
    pages: 1,
    endsAt: end,
    unreadable: false,
    clients: { total: 3, active: 1 },
    round: { ...named, total: 1, approved: 0 },
    tickets: [
      {
        id,
        status: 'blocked',
        impact: 'medium',
        waiting: true,
        adjustments: false,
        approved: false,
        roundId: 1,
        updatedAt: rows.BOARD.tickets[0].updatedAt,
        assigned: false,
      },
    ],
  });
  assert.doesNotMatch(JSON.stringify(summary), /privado/i);
});

test('a decision counts only for a completed revision in the correct round', async () => {
  const first = { ...named, phase: 'closed' };
  const last = { ...named, id: 2, name: 'Contenido' };
  const changes = { ...approval, decision: 'changes' };
  const accepted = { status: 'done', revision: 5, decisions: [approval], ...internal };
  const work = { roundId: 2, revision: 5, status: 'doing', decisions: [changes] };
  const tickets = [
    ticket(1, { status: 'done', ...internal }),
    ticket(2, { ...accepted, roundId: 0 }),
    ticket(3, { ...accepted, roundId: 1 }),
    ticket(4, { ...accepted, roundId: 2 }),
    ticket(5, { ...work, ...internal }),
    ticket(6, { ...work, ...internal, revision: 7, status: 'awaiting', summary: 'Privado' }),
    ticket(7, { ...work, decisions: [approval], revision: 6 }),
    ticket(8, {
      ...work,
      clarifications: [{ question: 'Privado', answer: 'Privado' }],
      revision: 7,
      status: 'new',
    }),
  ];
  const [result] = await read(
    [site('beta')],
    stored({
      PILOT_WINDOW: { endsAt: end },
      BOARD: { ttl: end, tickets, rounds: { items: [first, last] } },
    }),
  );
  assert.deepEqual(result.round, { ...last, total: 5, approved: 1 });
  assert.deepEqual(
    result.tickets.map((t) => t.approved),
    [false, true, true, true, false, false, false, false],
  );
  assert.deepEqual(
    result.tickets.map((t) => t.adjustments),
    [false, false, false, false, true, false, false, true],
  );
  assert.equal(result.tickets[0].roundId, undefined);
  assert.equal(result.tickets[1].roundId, 0);
  assert.equal(result.tickets[4].assigned, true);
  assert.equal(result.tickets[7].waiting, false);
  assert.doesNotMatch(JSON.stringify(result), /Privado/);
});

test('an expired window hides the entire board independently of TTL cleanup', async () => {
  for (const endsAt of [now - 1, now]) {
    const calls = [];
    const [expired] = await read([site('expired')], (key) => {
      calls.push(key.sk);
      return stored({ PILOT_WINDOW: { endsAt }, BOARD: { ttl: endsAt, tickets: [ticket(1)] } })(key);
    });
    assert.equal(expired.unreadable, false);
    assert.equal(expired.endsAt, endsAt);
    assert.deepEqual(expired.tickets, []);
    assert.equal(expired.round, null);
    assert.ok(!calls.includes('BOARD'));
  }
  const [fresh] = await read([site('fresh')], stored({}));
  assert.equal(fresh.unreadable, false);
  assert.equal(fresh.endsAt, null);
  assert.deepEqual(fresh.clients, { total: 0, active: 0 });
});

test('a racing first write is eligible only after checking the permanent deadline marker', async () => {
  let probes = 0;
  const [summary] = await read([site('racing')], (key) => {
    if (key.sk === 'PILOT_WINDOW' && ++probes === 1) return;
    return stored({ PILOT_WINDOW: { endsAt: end }, BOARD: { ttl: end, tickets: [ticket(1)] } })(key);
  });
  assert.equal(summary.tickets.length, 1);
  assert.equal(probes, 2);
  assert.equal(summary.endsAt, end);
});

test('storage errors, broken deadlines and malformed data are isolated, never presented as zero counts', async () => {
  const alpha = site('alpha'),
    beta = site('beta');
  const good = stored({ PILOT_WINDOW: { endsAt: end }, BOARD: { ttl: end, tickets: [ticket(1)] } });
  const broken = (board) =>
    stored({ PILOT_WINDOW: { endsAt: end }, BOARD: { ttl: end, tickets: [ticket(1)], ...board } });
  for (const problem of [
    () => {
      throw Error('Privado');
    },
    (key) => ({ ...key, pk: compiled(beta).pk }),
    stored({ BOARD: { ttl: end, tickets: [ticket(1)] } }),
    stored({ PILOT_WINDOW: { endsAt: end } }),
    stored({ PILOT_WINDOW: { endsAt: 'Privado' } }),
    stored({ ROSTER: { version: 1, clients: [{ alias: 'Privado' }] } }),
    broken({ ttl: end + 1 }),
    broken({ tickets: null }),
    broken({ tickets: [ticket(1), ticket(1)] }),
    broken({ tickets: [ticket(1, { impact: 'Privado' })] }),
    broken({ tickets: [ticket(1, { updatedAt: 'Privado' })] }),
    broken({ tickets: [ticket(1, { status: 'Privado' })] }),
    broken({ rounds: { items: [{ ...named, name: { private: true } }] } }),
    broken({ tickets: Array.from({ length: 101 }, (_, i) => ticket(i + 1)) }),
  ]) {
    const [bad, other] = await read([alpha, beta], (key) =>
      key.pk === compiled(alpha).pk ? problem(key) : good(key),
    );
    assert.equal(bad.unreadable, true);
    assert.equal(bad.clients, null);
    assert.deepEqual(bad.tickets, []);
    assert.equal(bad.round, null);
    assert.equal(other.unreadable, false);
    assert.equal(other.tickets.length, 1);
    assert.doesNotMatch(JSON.stringify(bad), /Privado/);
  }
});

test('unsafe or ambiguous registry entries never generate links or reads for the wrong site', async () => {
  const duplicate = site('duplicate');
  const good = site('safe');
  const calls = [];
  const result = await read(
    [null, duplicate, { ...site('bad'), title: { secret: 'Privado' } }, duplicate, good],
    (key) => {
      calls.push(key);
    },
  );
  assert.ok(calls.length === 3 && calls.every((key) => key.pk === compiled(good).pk));
  assert.ok(
    result
      .slice(0, -1)
      .every((row) => row.unreadable && !row.id && !row.domain && row.title === 'Proyecto no disponible'),
  );
  assert.equal(result.at(-1).id, 'safe');
  assert.doesNotMatch(JSON.stringify(result), /Privado|duplicate/);
});

test('the largest registry preserves order and limits concurrent reads to four known projects', async () => {
  const projects = Array.from({ length: 100 }, (_, i) => site('p' + i));
  const calls = [];
  const expectedKeys = new Set(projects.map((p) => compiled(p).pk));
  let running = 0,
    peak = 0;
  const rows = {
    PILOT_WINDOW: { endsAt: end },
    BOARD: { ttl: end, tickets: Array.from({ length: 100 }, (_, i) => ticket(i + 1)) },
  };
  const list = await read(projects, async (key) => {
    running++;
    peak = Math.max(peak, running);
    calls.push(key);
    await new Promise((resolve) => setImmediate(resolve));
    running--;
    return stored(rows)(key);
  });
  assert.equal(calls.length, 300);
  assert.ok(
    calls.every(({ pk, sk }) => expectedKeys.has(pk) && ['PILOT_WINDOW', 'ROSTER', 'BOARD'].includes(sk)),
  );
  assert.equal(peak, 4);
  assert.deepEqual(
    list.map((row) => row.id),
    projects.map((p) => p.id),
  );
  assert.ok(list.every((row) => row.tickets.length === 100));
  assert.ok(Buffer.byteLength(JSON.stringify(list)) < 3_000_000);
  await assert.rejects(read([...projects, site('overflow')], stored({})));
  assert.deepEqual(await read([], stored({})), []);
});
