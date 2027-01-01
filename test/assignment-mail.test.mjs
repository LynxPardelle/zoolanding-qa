import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assignmentMail, notifyAssignment } from '../src/assignment-mail.mjs';
import { workIdentity } from '../src/work.mjs';
import { noticeMessage } from '../src/mail.mjs';
import { preferencesTransaction } from '../src/aws.mjs';
import { REGISTRY, rootPk } from '../src/landings.mjs';
import { keys } from '../src/alerts.mjs';

const now = () => Math.floor(Date.now() / 1000);
const email = 'assignment@example.test';
const origin = 'https://qa-test.example.test';
const site = { id: 'sample', domain: 'sample.example.test', enabled: true };

function fixture(permanent = false) {
  const pk = 'PROJECT#sample';
  const sub = randomUUID();
  const grantVersion = randomUUID();
  const session = {
    manager: true,
    sub,
    grantVersion,
    role: 'operator',
    pk: 'SESSION#synthetic',
    sk: 'AUTH',
    ttl: now() + 900,
    ...(permanent && { permanent: true, username: 'qa-sample' }),
  };
  const grant = { pk: rootPk, sk: 'MEMBER#' + sub };
  const member = {
    ...grant,
    active: true,
    manageLandings: true,
    role: 'operator',
    grantVersion,
    ...(permanent ? { permanent: true, username: session.username } : { ttl: now() + 3600 }),
  };
  const alias = workIdentity(session, now()).me;
  const registry = {
    ...REGISTRY,
    followup: true,
    invitations: true,
    version: 4,
    projects: [site],
    collaborators: [{ alias, name: 'Team', active: true }],
  };
  const assignmentId = randomUUID();
  const ticket = {
    id: 'QA-001',
    revision: 3,
    status: 'doing',
    assignee: alias,
    expected: 'Synthetic private report',
  };
  const ttl = now() + 3600;
  const board = { pk, sk: 'BOARD', ttl, tickets: [ticket], work: { [ticket.id]: { assignmentId } } };
  const rows = new Map(),
    calls = [],
    events = [];
  const key = (x) => x.pk + '/' + x.sk;
  const set = (x) => rows.set(key(x), structuredClone(x));
  const value = (x) => rows.get(key(x));
  const store = {
    async get(k) {
      return structuredClone(value(k));
    },
    async limit() {},
    async put(item) {
      if (value(item)) throw new Error('Duplicate');
      set(item);
    },
    async delivery(k, v, unconfirmed) {
      const row = value(k);
      if (row.version === v) row.unconfirmed = unconfirmed;
    },
    async preferences(args) {
      const tx = preferencesTransaction('fixture', args);
      assert.ok(tx.TransactItems.some((x) => x.ConditionCheck?.Key.pk === rootPk));
      assert.ok(tx.TransactItems.some((x) => x.ConditionCheck?.Key.sk === REGISTRY.sk));
      assert.ok(args.pk.startsWith('ASSIGNMAIL#'));
      assert.equal(args.window, null);
      events.push(args.event);
      for (const { key: k, prior } of args.changes) assert.equal(value(k)?.version, prior);
      for (const { key: k, item } of args.changes) item ? set(item) : rows.delete(key(k));
    },
  };
  const notify = async (msg) => {
    noticeMessage(origin, msg);
    calls.push(msg);
  };
  const ctx = {
    pk,
    source: 'local',
    store,
    session,
    member,
    grant,
    registry,
    notify,
    site,
    auth: { current: async () => sub },
    assignmentId,
  };
  for (const row of [member, registry, board, { pk, sk: 'PILOT_WINDOW', endsAt: ttl }]) set(row);
  const request = (action, data = {}) => assignmentMail(ctx, { action, ...data });
  const verify = async () => {
    const res = await request('request', { email });
    assert.equal(res.pending, true);
    assert.equal(res.active, false);
    const { kind, code } = calls.pop();
    assert.equal(kind, 'assignment-verify');
    assert.match(code, /^\d{8}$/);
    assert.ok(!JSON.stringify([...rows.values()]).includes('"' + code + '"'));
    const verified = await request('confirm', { code });
    assert.equal(verified.active, true);
    assert.equal(verified.pending, false);
    assert.ok(!JSON.stringify([verified, res, events]).includes(email));
  };
  const consent = () =>
    [...rows.values()].find((row) => row.pk.startsWith('ASSIGNMAIL#') && row.sk === 'ALERT#team');
  return {
    ctx,
    request,
    verify,
    calls,
    ticket,
    consent,
    config: value(registry),
    board: value(board),
    grant: value(grant),
    set,
    value,
  };
}

test('assignment consent is personal across projects, isolated from shared team mail and removable', async () => {
  const f = fixture();
  const [team] = keys(f.ctx.pk, 'team');
  f.set({
    ...team,
    sub: f.ctx.session.sub,
    grantVersion: f.ctx.session.grantVersion,
    email,
    ttl: now() + 900,
  });
  assert.equal((await f.request('status')).active, false);
  await notifyAssignment(f.ctx, f.ticket);
  assert.deepEqual(f.calls, []);
  await f.verify();
  assert.ok(f.consent().ttl <= f.ctx.member.ttl);
  const other = { ...f.ctx, pk: 'OTHER', site: { id: 'other' } };
  assert.equal((await assignmentMail(other, { action: 'status' })).active, true);
  assert.equal((await assignmentMail(other, { action: 'disable' })).active, false);
  assert.equal((await f.request('status')).active, false);
  assert.ok(f.value(team));
});

test('assignment verification requires the signed-in manager, consent and a single-use code', async () => {
  const f = fixture();
  for (const patch of [
    { role: 'reporter' },
    { manager: false },
    { connector: {} },
    { portal: {} },
    { invitation: 'link' },
  ])
    await assert.rejects(
      assignmentMail({ ...f.ctx, session: { ...f.ctx.session, ...patch } }, { action: 'request', email }),
      { status: 403 },
    );
  await assert.rejects(f.request('request', { email, alias: 'other' }), { status: 400 });
  await assert.rejects(f.request('request', { email: 'bad' }), { status: 400 });
  f.ctx.registry.collaborators[0].active = false;
  await assert.rejects(f.request('request', { email }), { status: 409 });
  f.ctx.registry.collaborators[0].active = true;
  await f.request('request', { email });
  const { code } = f.calls.pop();
  const wrong = code === '00000000' ? '99999999' : '00000000';
  for (let i = 0; i < 5; i++)
    await assert.rejects(f.request('confirm', { code: wrong }), { status: i === 4 ? 409 : 400 });
  await assert.rejects(f.request('confirm', { code }), { status: 409 });
  await f.verify();
  await assert.rejects(f.request('confirm', { code }), { status: 409 });
  f.ctx.registry.invitations = false;
  assert.equal((await f.request('status')).available, false);
  assert.equal((await f.request('disable')).active, false);
});

test('only one notification is sent after a committed assignment, without report or client content', async () => {
  for (const permanent of [true, false]) {
    const f = fixture(permanent);
    await f.verify();
    const dispatch = () =>
      notifyAssignment(
        { ...f.ctx, session: { role: 'operator', sub: 'other-manager', manager: true } },
        f.ticket,
      );
    await Promise.all([dispatch(), dispatch()]);
    assert.deepEqual(f.calls, [
      { kind: 'assignment', scope: 'team', email, project: site.id, id: f.ticket.id },
    ]);
    const letter = noticeMessage(origin, { ...f.calls[0], domain: site.domain, expected: f.ticket.expected });
    const body = letter.Content.Simple.Body;
    for (const part of [body.Html, body.Text]) {
      assert.ok(part.Data.includes(origin + '/projects?project=sample#work/QA-001'));
      for (const excluded of [site.domain, email, f.ticket.expected, f.ctx.session.sub])
        assert.ok(!part.Data.includes(excluded));
    }
  }
});

test('delivery rechecks subject and grant, project, alias, assignment, revision, expiry and switches', async () => {
  for (const mutate of [
    (f) => {
      f.grant.active = false;
    },
    (f) => {
      f.grant.manageLandings = false;
    },
    (f) => {
      f.grant.role = 'reporter';
    },
    (f) => {
      f.grant.grantVersion = randomUUID();
    },
    (f) => {
      f.ctx.auth.current = async () => randomUUID();
    },
    (f) => {
      f.consent().ttl = now() - 1;
    },
    (f) => {
      f.consent().sub = randomUUID();
    },
    (f) => {
      f.config.collaborators[0].active = false;
    },
    (f) => {
      f.config.collaborators[0].alias = 'other';
    },
    (f) => {
      f.config.projects[0].enabled = false;
    },
    (f) => {
      f.config.invitations = false;
    },
    (f) => {
      f.config.followup = false;
    },
    (f) => {
      f.config.version++;
    },
    (f) => {
      f.ctx.session.connector = {};
    },
    (f) => {
      f.board.tickets[0].assignee = 'different';
    },
    (f) => {
      f.board.tickets[0].revision++;
    },
    (f) => {
      f.board.tickets[0].status = 'done';
    },
    (f) => {
      f.board.work[f.ticket.id].assignmentId = randomUUID();
    },
    (f) => {
      f.board.ttl = now() - 1;
    },
    (f) => {
      f.ctx.store.limit = async () => {
        f.consent().version = randomUUID();
      };
    },
    (f) => {
      f.ctx.store.limit = async () => {
        f.grant.active = false;
      };
    },
  ]) {
    const f = fixture(true);
    await f.verify();
    mutate(f);
    await notifyAssignment(f.ctx, f.ticket);
    assert.equal(f.calls.length, 0, String(mutate));
  }
});

test('ambiguous delivery records a private warning without re-sending or failing the work save', async () => {
  const f = fixture();
  await f.verify();
  let tries = 0;
  f.ctx.notify = async () => {
    tries++;
    throw new Error('ambiguous');
  };
  await notifyAssignment(f.ctx, f.ticket);
  await notifyAssignment(f.ctx, f.ticket);
  assert.equal(tries, 1);
  assert.equal((await f.request('status')).unconfirmed, true);
});

test('assignment templates validate scope, project, ticket and verification format', () => {
  const input = { email, scope: 'team', kind: 'assignment', project: 'sample', id: 'QA-001' };
  for (const change of [
    { scope: 'client' },
    { id: '<tag>' },
    { project: '?other' },
    { kind: 'assignment-verify', code: 'bad' },
  ])
    assert.throws(() => noticeMessage(origin, { ...input, ...change }));
});
