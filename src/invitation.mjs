import { randomUUID } from 'node:crypto';
import { ensure, exact, denied, nonce, hash, Refusal } from './validation.mjs';
import { compiled } from './landings.mjs';
import { publicClients } from './clients.mjs';

const now = () => Math.floor(Date.now() / 1000);
export const openings = 5;
export const unavailable = 'La invitación ya no está disponible. Solicita otra al equipo.';
const issuedKey = (token) => ({ pk: 'INVITE#' + hash(token), sk: 'ENTRY' });
export const latestKey = (pk, sub) => ({ pk, sk: 'INVITED#' + sub });
export function usableAddress(email) {
  if (typeof email !== 'string' || email.length > 254 || email.includes('..')) return false;
  const [name, host, extra] = email.split('@');
  return (
    extra === undefined &&
    !!name &&
    name.length <= 64 &&
    /^[a-zA-Z0-9_+%-]+(?:\.[a-zA-Z0-9_+%-]+)*$/.test(name) &&
    typeof host === 'string' &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host)
  );
}

export async function invite({ input, site, slot, registry, session, grant, store, origin, send, audit }) {
  exact(input, ['id', 'email', 'page', 'version']);
  const { email, id, page, version } = input;
  ensure(site.enabled, 'Activa QA para este sitio antes de invitar.', 409);
  ensure(usableAddress(email), 'Revisa el correo del destinatario.');
  ensure(
    site.pages.some((p) => p.id === page),
    'Selecciona una página registrada.',
  );
  const pk = compiled(site).pk;
  const roster = await store.get({ pk, sk: 'ROSTER' });
  publicClients(roster);
  ensure(roster && roster.version === version, 'Actualiza la lista de clientes.', 409);
  const client = roster.clients.find((c) => c.id === id);
  ensure(client?.active && client.expires > now(), 'Primero renueva el acceso del cliente.', 409);
  const member = await store.get({ pk, sk: 'MEMBER#' + client.sub });
  ensure(
    member?.active === true &&
      member.role === 'reporter' &&
      member.grantVersion === client.grantVersion &&
      member.ttl === client.expires,
    'Revisa el acceso del cliente.',
    409,
  );
  const ttl = Math.min(client.expires, slot?.endsAt ?? Infinity, now() + 86400);
  ensure(Number.isSafeInteger(ttl) && ttl > now() + 60, 'El tiempo de revisión está por terminar.', 410);
  await store.limit('MAIL#' + hash(session.sub), 4);
  await store.limit('MAIL#SITE#' + hash(pk), 8);
  await store.limit('MAIL#CLIENT#' + hash(pk + client.sub), 2);
  const token = nonce();
  const entry = {
    ...issuedKey(token),
    project: site.id,
    page,
    grantVersion: member.grantVersion,
    sub: client.sub,
    ttl,
    uses: 0,
  };
  const revision = randomUUID();
  const stage = (activate) =>
    store.manage({
      registry,
      session,
      grant,
      invitation: { pk, entry, version, activate },
      event: {
        ...audit,
        action: activate ? 'invitation-accepted' : 'invitation-request',
        project: site.id,
        client: id,
        revision,
      },
    });
  // Validate the initiating session and target in one transaction before contacting SES.
  await stage(false);
  try {
    await send({ email, domain: site.domain, url: origin + '/invite#' + token, ttl });
  } catch {
    throw new Refusal(502, 'No se confirmó el envío. Revisa el correo antes de volver a intentar.');
  }
  // Only activate the link after acceptance. Recheck both grants, the roster, and the catalog.
  try {
    await stage(true);
  } catch {
    throw new Refusal(409, 'No se confirmó la activación. Actualiza el tablero antes de volver a invitar.');
  }
  return { ok: true, expires: ttl };
}

export async function redeem({ store, body, registry, previous }) {
  exact(body, ['entry']);
  const token = body.entry;
  ensure(typeof token === 'string' && /^[a-f0-9]{64}$/.test(token), unavailable, 403);
  const entry = await store.get(issuedKey(token));
  ensure(entry && entry.ttl > now() && entry.uses < openings, unavailable, 403);
  const site = registry.projects.find((p) => p.id === entry.project && p.enabled);
  const page = site?.pages.find((p) => p.id === entry.page);
  ensure(page, unavailable, 403);
  const { pk } = compiled(site);
  const [member, slot, latest] = await Promise.all([
    store.get({ pk, sk: 'MEMBER#' + entry.sub }),
    store.get({ pk, sk: 'PILOT_WINDOW' }),
    store.get(latestKey(pk, entry.sub)),
  ]);
  ensure(
    member?.role === 'reporter' &&
      member.active === true &&
      member.grantVersion === entry.grantVersion &&
      latest?.entry === entry.pk &&
      Number.isSafeInteger(member.ttl),
    unavailable,
    403,
  );
  const ttl = Math.min(now() + 1800, member.ttl, entry.ttl, slot?.endsAt ?? Infinity);
  ensure(Number.isSafeInteger(ttl) && ttl > now(), unavailable, 403);
  const key = nonce();
  const session = {
    pk: 'SESSION#' + hash(key),
    sk: 'AUTH',
    sub: entry.sub,
    project: site.id,
    role: 'reporter',
    grantVersion: entry.grantVersion,
    invitation: entry.pk,
    csrf: nonce(),
    ttl,
  };
  const target = new URL(page.path, registry.landingOrigin);
  ensure(target.protocol === 'https:' && target.origin === registry.landingOrigin, denied, 403);
  target.search = new URLSearchParams({ draftDomain: site.domain, qa: 'send' }).toString();
  try {
    await store.accept({ entry, pk, session, previous, registry });
  } catch (e) {
    if (e?.name === 'TransactionCanceledException') throw new Refusal(403, unavailable);
    throw e;
  }
  return { target: target.href, key, seconds: ttl - now() };
}
