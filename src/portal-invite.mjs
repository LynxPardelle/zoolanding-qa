import { randomUUID } from 'node:crypto';
import { permanentAdmin } from './administrator.mjs';
import { publicClients } from './clients.mjs';
import { compiled, REGISTRY, rootPk } from './landings.mjs';
import { addressKey, validLink } from './portal-auth.mjs';
import { denied, ensure, exact, hash, Refusal } from './validation.mjs';

const now = () => Math.floor(Date.now() / 1000);
const unavailable = 'Verifica el correo vinculado y la vigencia del acceso.';
const cooldown = 'Revisa si llegó el correo y espera diez minutos antes de volver a invitar.';
const interval = 600;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const open = (window, timestamp) =>
  !window || (Number.isSafeInteger(window.endsAt) && window.endsAt > timestamp + 60);

// Reserve a send attempt with a conditional, create-only audit entry. Even a timeout
// keeps its reservation. Reading the preceding slot also covers retries over a boundary.
async function reserve(store, event, pk) {
  const timestamp = now();
  const slot = Math.floor(timestamp / interval);
  const key = (bucket) => ({
    pk: REGISTRY.pk,
    sk: 'AUDIT#PORTAL-INVITE#' + hash(pk + '#' + event.client) + '#' + bucket,
  });
  const prior = await store.get(key(slot - 1));
  ensure(!prior || prior.reservedAt + interval <= timestamp, cooldown, 429);
  try {
    await store.put({
      ...key(slot),
      ...event,
      action: 'portal-invite-request',
      reservedAt: timestamp,
    });
  } catch (error) {
    if (error?.name === 'ConditionalCheckFailedException') throw new Refusal(429, cooldown);
    throw error;
  }
  // If our write straddled a slot boundary, never race the next reservation.
  ensure(Math.floor(now() / interval) === slot, cooldown, 429);
}

export async function invitePortal({
  input,
  site,
  pk,
  window,
  registry,
  store,
  session,
  grant,
  audit,
  notify,
  auth,
}) {
  exact(input, ['id', 'version', 'email']);
  const { id, version, email } = input;
  const address = addressKey(email);
  ensure(
    registry.clientPortal === true &&
      registry.invitations === true &&
      typeof notify === 'function' &&
      session.manager === true &&
      session.role === 'operator' &&
      !session.invitation &&
      session.grantVersion &&
      grant.pk === rootPk &&
      grant.sk === 'MEMBER#' + session.sub,
    denied,
    403,
  );
  ensure(site.enabled === true && compiled(site).pk === pk && open(window, now()), unavailable, 409);
  await store.limit('MAIL#' + hash(session.sub), 4);
  await store.limit('MAIL#SITE#' + hash(pk), 8);
  const rosterKey = { pk, sk: 'ROSTER' };
  const roster = await store.get(rosterKey);
  publicClients(roster);
  ensure(roster?.pk === pk && roster.version === version, unavailable, 409);
  const row = roster.clients.find((client) => client.id === id);
  ensure(row?.active && row.portalBinding && row.expires > now() + 60, unavailable, 409);
  const pointerKey = { pk, sk: 'LINK#' + row.portalBinding };
  const matches = (pointer) => pointer?.address === address.pk && pointer.ttl === row.expires;
  ensure(matches(await store.get(pointerKey)), unavailable, 409);
  await store.limit('MAIL#CLIENT#' + hash(pk + row.sub), 2);
  await store.limit('PORTALINVITE#MAIL#' + hash(email.toLowerCase()), 4, 3600);
  const event = {
    actor: audit.actor,
    at: audit.at,
    ttl: audit.ttl,
    project: site.id,
    client: id,
    revision: randomUUID(),
  };
  await reserve(store, event, pk);

  // The public portal URL confers no grant. Revalidate the manager and current
  // binding immediately before SES without writing a credential or changing access.
  if (session.permanent) ensure((await auth.current(session.username)) === session.sub, denied, 403);
  const [current, operator, sites, latest, pointer, directory, member, deadline] = await Promise.all([
    store.get({ pk: session.pk, sk: session.sk }),
    store.get(grant),
    store.get(REGISTRY),
    store.get(rosterKey),
    store.get(pointerKey),
    store.get(address),
    store.get({ pk, sk: 'MEMBER#' + row.sub }),
    store.get({ pk, sk: 'PILOT_WINDOW' }),
  ]);
  const timestamp = now();
  ensure(
    current?.manager === true &&
      current.role === 'operator' &&
      current.sub === session.sub &&
      current.grantVersion === session.grantVersion &&
      current.csrf === session.csrf &&
      current.permanent === session.permanent &&
      current.username === session.username &&
      !current.invitation &&
      Number.isSafeInteger(current.ttl) &&
      current.ttl === session.ttl &&
      current.ttl > timestamp &&
      operator?.manageLandings === true &&
      operator.active === true &&
      operator.role === 'operator' &&
      operator.grantVersion === session.grantVersion &&
      (session.permanent
        ? permanentAdmin(operator, 'testing', session.sub, session.username)
        : !Object.hasOwn(operator, 'permanent') &&
          Number.isSafeInteger(operator.ttl) &&
          operator.ttl > timestamp),
    denied,
    403,
  );
  const project = sites?.projects?.find((p) => p.id === site.id);
  publicClients(latest);
  const client = latest?.clients.find((candidate) => candidate.id === id);
  ensure(
    uuid.test(directory?.version) &&
      Number.isSafeInteger(directory.ttl) &&
      directory.ttl >= row.expires &&
      Array.isArray(directory.links) &&
      directory.links.length <= 100,
    unavailable,
    409,
  );
  const link = directory.links.find((l) => l?.project === site.id && l.binding === row.portalBinding);
  ensure(
    sites?.version === registry.version &&
      sites.clientPortal === true &&
      sites.invitations === true &&
      project?.enabled === true &&
      project.domain === site.domain &&
      project.version === site.version &&
      latest?.pk === pk &&
      latest.version === version &&
      client?.active &&
      client.sub === row.sub &&
      client.grantVersion === row.grantVersion &&
      client.portalBinding === row.portalBinding &&
      client.expires === row.expires &&
      matches(pointer) &&
      link?.sub === row.sub &&
      link.grantVersion === row.grantVersion &&
      link.ttl === row.expires &&
      validLink(link, member, timestamp + 60) &&
      open(deadline, timestamp) &&
      deadline?.endsAt === window?.endsAt,
    unavailable,
    409,
  );
  try {
    await notify({ kind: 'portal-invite', scope: 'client', email, domain: site.domain });
  } catch {
    throw new Refusal(502, 'No se confirmó el envío. ' + cooldown);
  }
  await store.put({
    ...event,
    pk: REGISTRY.pk,
    sk: 'AUDIT#' + randomUUID(),
    action: 'portal-invite-accepted',
    at: new Date().toISOString(),
  });
  return { ok: true };
}
