import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { deliver, keys } from '../src/alerts.mjs';
import { REGISTRY } from '../src/landings.mjs';
import { noticeMessage, notifier } from '../src/mail.mjs';
import { addressKey } from '../src/portal-auth.mjs';
import { hash } from '../src/validation.mjs';

const origin = 'https://qa-test.example.test';
function fixture() {
  const pk = 'TEST#amber',
    sub = randomUUID(),
    owner = hash(pk + '#' + sub);
  const id = 'QA-003',
    ttl = Math.floor(Date.now() / 1000) + 3600;
  const site = { enabled: true, id: 'amber', domain: 'amber.example.test' };
  const registry = { ...REGISTRY, version: 1, followup: true, invitations: true, clientPortal: true };
  const member = { pk, sk: 'MEMBER#' + sub, role: 'reporter', active: true, grantVersion: randomUUID(), ttl };
  const link = { project: site.id, binding: randomUUID(), grantVersion: member.grantVersion, sub, ttl };
  const email = 'review@example.test';
  const directory = { ...addressKey(email), links: [link], version: randomUUID(), ttl };
  const [key] = keys(pk, owner);
  const alert = { ...key, version: randomUUID(), sub, grantVersion: member.grantVersion, email, ttl };
  const window = { pk, sk: 'PILOT_WINDOW', endsAt: ttl };
  const ticket = { id, status: 'awaiting', revision: 4, summary: 'Private change' };
  const board = { pk, sk: 'BOARD', tickets: [ticket], owners: { [id]: owner }, ttl };
  const event = { action: 'update', id, owner, status: 'awaiting', priorStatus: 'verify', revision: 4 };
  const sent = [],
    flags = [];
  const store = {
    async get({ pk, sk }) {
      return [registry, member, directory, alert, window, board].find((r) => r.pk === pk && r.sk === sk);
    },
    async limit() {},
    async delivery(key, version, unconfirmed) {
      flags.push(unconfirmed);
    },
  };
  const client = {
    async send(command) {
      sent.push(command.input);
      return { MessageId: randomUUID() };
    },
  };
  const ctx = { store, pk, registry, site, notify: notifier(origin, client) };
  return {
    send: () => deliver(ctx, event),
    ctx,
    event,
    alert,
    member,
    link,
    registry,
    window,
    ticket,
    board,
    sent,
    flags,
  };
}

test('one confirmed owner alert points to the committed approval revision without granting access', async () => {
  const f = fixture();
  assert.equal(await f.send(), 'sent');
  assert.equal(f.sent.length, 1);
  const mail = f.sent[0];
  assert.deepEqual(mail.Destination, { ToAddresses: [f.alert.email] });
  const url = origin + '/portal#review=amber/QA-003/4';
  for (const { Data } of Object.values(mail.Content.Simple.Body)) {
    assert.ok(Data.includes(url));
    assert.match(Data, /Aprobar cambio.*Pedir ajustes/);
    for (const secret of [f.alert.email, f.link.binding, f.link.sub, f.link.grantVersion, f.ticket.summary])
      assert.ok(!Data.includes(secret));
  }
  assert.match(mail.Content.Simple.Body.Html.Data, /Revisar cambio/);
  assert.deepEqual(f.flags, []);
});

test('the verified subscription keeps its classic review link without a matching portal grant', async () => {
  for (const remove of [
    (f) => (f.registry.clientPortal = false),
    (f) => (f.link.sub = randomUUID()),
    (f) => (f.link.grantVersion = randomUUID()),
    (f) => (f.link.project = 'other'),
    (f) => (f.link.ttl = 1),
    (f) => (f.alert.email = 'another@example.test'),
  ]) {
    const f = fixture();
    remove(f);
    assert.equal(await f.send(), 'sent');
    assert.equal(f.sent.length, 1);
    assert.deepEqual(f.sent[0].Destination, { ToAddresses: [f.alert.email] });
    assert.match(f.sent[0].Content.Simple.Body.Text.Data, /\/report\?project=amber#ticket=QA-003/);
  }
});

test('a missing opt-in, stale approval, revoked recipient or closed pilot sends nothing', async () => {
  for (const invalidate of [
    (f) => (f.event.priorStatus = 'awaiting'),
    (f) => (f.event.owner = 'integration'),
    (f) => (f.ticket.status = 'done'),
    (f) => f.ticket.revision++,
    (f) => delete f.board.owners[f.ticket.id],
    (f) => (f.alert.sk = 'PROOF'),
    (f) => (f.alert.ttl = 1),
    (f) => (f.window.endsAt = 1),
    (f) => (f.board.ttl = 1),
    (f) => (f.member.active = false),
    (f) => (f.member.grantVersion = randomUUID()),
    (f) => (f.registry.followup = false),
    (f) => (f.registry.invitations = false),
    (f) => (f.ctx.site.enabled = false),
  ]) {
    const f = fixture();
    invalidate(f);
    assert.equal(await f.send(), 'skipped');
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.flags, []);
  }
});

test('SES ambiguity is signalled without attempting another delivery', async () => {
  const f = fixture();
  let calls = 0;
  f.ctx.notify = notifier(origin, {
    async send() {
      calls++;
      return {};
    },
  });
  assert.equal(await f.send(), 'unconfirmed');
  assert.equal(calls, 1);
  assert.deepEqual(f.flags, [true]);
});

test('review mail accepts only bounded project, ticket and revision references for an approval', () => {
  const base = {
    project: 'amber',
    domain: 'amber.example.test',
    email: 'review@example.test',
    id: 'QA-003',
    reviewRevision: 4,
    kind: 'status',
    scope: 'client',
    status: 'awaiting',
  };
  for (const change of [
    { project: '//example.test' },
    { project: 'amber?x' },
    { id: 'QA-000' },
    { reviewRevision: '4' },
    { reviewRevision: Number.MAX_SAFE_INTEGER + 1 },
    { reviewRevision: 0 },
    { kind: 'ask' },
    { status: 'verify' },
    { scope: 'team' },
  ])
    assert.throws(() => noticeMessage(origin, { ...base, ...change }));
});
