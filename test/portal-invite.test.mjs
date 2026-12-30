import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { invitePortal } from '../src/portal-invite.mjs';
import { changeClient } from '../src/clients.mjs';
import { addressKey } from '../src/portal-auth.mjs';
import { compiled, REGISTRY, rootPk } from '../src/landings.mjs';
import { createService } from '../src/service.mjs';
import { hash, nonce, Refusal } from '../src/validation.mjs';

const email = 'Qa+fixture@example.invalid';
const now = () => Math.floor(Date.now() / 1000);
const key = ({ pk, sk }) => JSON.stringify([pk, sk]);
function fixture(permanent = false) {
  const site = {
    id: 'demo-site',
    title: 'Prueba',
    domain: 'demo.example',
    enabled: true,
    version: 1,
    pages: [
      {
        id: 'home',
        title: 'Inicio',
        path: '/',
        controls: [{ id: 'book', type: 'link', label: 'Reservar' }],
      },
    ],
  };
  const pk = compiled(site).pk;
  const registry = { ...REGISTRY, version: 1, projects: [site], invitations: true, clientPortal: true };
  const { roster, member, id } = changeClient({
    pk,
    roster: { pk, sk: 'ROSTER', clients: [], version: 0 },
    action: 'create',
    alias: 'fixture',
    days: 2,
  });
  const row = roster.clients[0];
  row.portalBinding = randomUUID();
  const { sub, grantVersion, expires: ttl, portalBinding: binding } = row;
  const pointer = { pk, sk: 'LINK#' + binding, address: addressKey(email).pk, ttl };
  const link = { project: site.id, sub, grantVersion, binding, ttl };
  const directory = { ...addressKey(email), version: randomUUID(), ttl, links: [link] };
  const token = nonce();
  const session = {
    pk: 'SESSION#' + hash(token),
    sk: 'AUTH',
    sub: randomUUID(),
    role: 'operator',
    manager: true,
    csrf: randomUUID(),
    grantVersion: randomUUID(),
    ttl: now() + 1800,
    ...(permanent && { permanent: true, username: 'qa-reviewer' }),
  };
  const grant = { pk: rootPk, sk: 'MEMBER#' + session.sub };
  const operator = {
    ...grant,
    role: 'operator',
    active: true,
    manageLandings: true,
    grantVersion: session.grantVersion,
    ...(permanent ? { permanent: true, username: session.username } : { ttl: now() + 86400 }),
  };
  const window = { pk, sk: 'PILOT_WINDOW', endsAt: ttl };
  const sent = [],
    limits = [],
    events = [];
  const records = new Map(
    [registry, window, session, operator, roster, member, pointer, directory].map((r) => [key(r), r]),
  );
  const store = {
    async get(k) {
      return structuredClone(records.get(key(k)));
    },
    async put(item) {
      if (records.has(key(item)))
        throw Object.assign(new Error(), { name: 'ConditionalCheckFailedException' });
      records.set(key(item), item);
      events.push(item);
    },
    async limit(...args) {
      limits.push(args);
    },
  };
  const args = {
    pk,
    site: structuredClone(site),
    window: structuredClone(window),
    registry: structuredClone(registry),
    store,
    session: structuredClone(session),
    grant,
    auth: { current: async () => session.sub },
    audit: { actor: hash(pk + '#' + session.sub), at: new Date().toISOString(), ttl: now() + 30 * 86400 },
    input: { id, email, version: roster.version },
    notify: async (mail) => sent.push(mail),
  };
  return {
    token,
    args,
    events,
    sent,
    limits,
    records,
    session,
    operator,
    site,
    window,
    registry,
    roster,
    row,
    directory,
    pointer,
    link,
    member,
  };
}

test('portal invitation only sends the public destination, with expiring audit records and no grant changes', async () => {
  const { args, events, sent, limits, records, row, directory } = fixture(true);
  const before = structuredClone(records);
  args.input.email = 'Qa+fixture@EXAMPLE.invalid';
  assert.deepEqual(await invitePortal(args), { ok: true });
  assert.deepEqual(sent, [
    { kind: 'portal-invite', scope: 'client', domain: args.site.domain, email: args.input.email },
  ]);
  assert.deepEqual(
    events.map((e) => e.action),
    ['portal-invite-request', 'portal-invite-accepted'],
  );
  assert.equal(events[0].revision, events[1].revision);
  for (const e of events) {
    assert.equal(e.actor, args.audit.actor);
    assert.equal(e.ttl, args.audit.ttl);
    assert.equal(e.project, args.site.id);
    assert.equal(e.client, row.id);
    assert.equal(e.pk, REGISTRY.pk);
    assert.ok(e.sk.startsWith('AUDIT#'));
    records.delete(key(e));
  }
  assert.deepEqual(records, before);
  for (const privateValue of [
    '@',
    directory.pk.slice(7),
    row.alias,
    row.digest,
    row.grantVersion,
    row.portalBinding,
    args.session.csrf,
  ])
    assert.ok(!JSON.stringify(events).includes(privateValue));
  assert.deepEqual(limits, [
    ['MAIL#' + hash(args.session.sub), 4],
    ['MAIL#SITE#' + hash(args.pk), 8],
    ['MAIL#CLIENT#' + hash(args.pk + row.sub), 2],
    ['PORTALINVITE#MAIL#' + hash(email.toLowerCase()), 4, 3600],
  ]);
});

test('requires the precise linked mailbox, live project, manager and current roster', async () => {
  for (const [status, patch] of [
    [400, ({ input }) => (input.email = 'later..a@example.invalid')],
    [400, ({ input }) => (input.page = 'home')],
    [409, ({ input }) => (input.email = email.toLowerCase())],
    [409, ({ input }) => (input.email = 'other@example.invalid')],
    [409, ({ input }) => input.version++],
    [409, ({ input }) => (input.id = randomUUID())],
    [409, ({ site }) => (site.enabled = false)],
    [409, ({ window }) => (window.endsAt = now() + 30)],
    [409, (args) => (args.pk = 'other')],
    [403, ({ session }) => (session.manager = false)],
    [403, ({ registry }) => (registry.clientPortal = false)],
    [403, ({ registry }) => (registry.invitations = false)],
    [403, (args) => delete args.notify],
  ]) {
    const { args, sent, events } = fixture();
    patch(args);
    await assert.rejects(invitePortal(args), { status });
    assert.deepEqual(sent, []);
    assert.deepEqual(events, []);
  }
});

test('fails closed if any authorization or portal binding changes during the reservation', async () => {
  for (const revoke of [
    ({ session }) => (session.csrf = randomUUID()),
    ({ session }) => (session.ttl = now() - 1),
    ({ operator }) => (operator.manageLandings = false),
    ({ operator }) => (operator.active = false),
    ({ operator }) => (operator.grantVersion = randomUUID()),
    ({ window }) => (window.endsAt = now() + 5),
    ({ registry }) => (registry.clientPortal = false),
    ({ registry }) => (registry.invitations = false),
    ({ registry }) => registry.version++,
    ({ site }) => (site.enabled = false),
    ({ site }) => (site.domain = 'different.example'),
    ({ roster }) => roster.version++,
    ({ row }) => delete row.portalBinding,
    ({ row }) => (row.active = false),
    ({ member }) => (member.active = false),
    ({ member }) => (member.role = 'operator'),
    ({ member }) => (member.grantVersion = randomUUID()),
    ({ member }) => member.ttl--,
    ({ pointer }) => (pointer.address = addressKey('other@example.invalid').pk),
    ({ pointer }) => pointer.ttl--,
    ({ directory }) => (directory.ttl = now() - 1),
    ({ directory }) => (directory.links = []),
    ({ directory }) => delete directory.version,
    ({ link }) => (link.binding = randomUUID()),
    ({ link }) => (link.sub = randomUUID()),
    ({ link }) => link.ttl--,
    ({ link }) => (link.project = 'other'),
    ({ link }) => (link.grantVersion = randomUUID()),
  ]) {
    const f = fixture();
    const { args, sent, events } = f;
    const reserve = args.store.put;
    args.store.put = async (item) => {
      await reserve(item);
      revoke(f);
    };
    await assert.rejects(invitePortal(args), Refusal, revoke.toString());
    assert.equal(events.length, 1);
    assert.deepEqual(sent, []);
  }
  const { args, sent } = fixture(true);
  args.auth.current = async () => randomUUID();
  await assert.rejects(invitePortal(args), { status: 403 });
  assert.deepEqual(sent, []);
});

test('the invitation endpoint only accepts a CSRF-protected manager session on the QA origin', async () => {
  const { token, args, operator, events, sent } = fixture(true);
  const origin = 'https://qa.example.invalid';
  const service = createService({ ...args, origin, stage: 'testing' });
  const headers = { origin, 'content-type': 'application/json', 'x-qa-csrf': args.session.csrf };
  const request = {
    method: 'POST',
    path: '/api/portal-invite',
    headers,
    raw: JSON.stringify({ project: args.site.id, ...args.input }),
    cookies: ['__Host-qa=' + token],
  };
  for (const patch of [
    { cookies: ['__Host-qa-portal=' + token] },
    { headers: { ...headers, origin: 'https://other.example.invalid' } },
    { headers: { ...headers, 'x-qa-csrf': nonce() } },
    { method: 'GET' },
  ]) {
    const response = await service({ ...request, ...patch });
    assert.ok([401, 403, 405].includes(response.statusCode));
    assert.ok(!response.body.includes(email));
  }
  operator.manageLandings = false;
  assert.equal((await service(request)).statusCode, 403);
  operator.manageLandings = true;
  assert.deepEqual(events, []);
  assert.deepEqual(sent, []);
  const response = await service(request);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), { ok: true });
  assert.equal(response.cookies, undefined);
  assert.equal((await service(request)).statusCode, 429);
  assert.equal(sent.length, 1);
});

test('concurrent requests send only one portal invitation', async () => {
  const { args, sent } = fixture();
  const results = await Promise.allSettled([invitePortal(args), invitePortal(args)]);
  assert.equal(results.filter((r) => r.value?.ok).length, 1);
  assert.equal(results.filter((r) => r.reason?.status === 429).length, 1);
  assert.equal(sent.length, 1);
});

test('ambiguous mail responses keep the reservation across the time bucket boundary', async (t) => {
  const time = (Math.floor(now() / 600) * 600 + 599) * 1000;
  t.mock.timers.enable({ apis: ['Date'], now: time });
  const { args, sent, events } = fixture();
  const notify = args.notify;
  args.notify = async (mail) => {
    await notify(mail);
    throw new Error(mail.email);
  };
  await assert.rejects(invitePortal(args), (e) => e.status === 502 && !e.message.includes(email));
  assert.equal(events.length, 1);
  await assert.rejects(invitePortal(args), { status: 429 });
  t.mock.timers.tick(2000);
  await assert.rejects(invitePortal(args), { status: 429 });
  assert.equal(sent.length, 1);
  t.mock.timers.tick(598000);
  args.notify = notify;
  assert.deepEqual(await invitePortal(args), { ok: true });
  assert.equal(sent.length, 2);
});
