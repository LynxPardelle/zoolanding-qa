import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { ensure } from './validation.mjs';

const maxClients = 50;
const seconds = () => Math.floor(Date.now() / 1000);
const uuid4 = (value) =>
  typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const subject = (value) =>
  typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const rowFields = new Set([
  'id',
  'alias',
  'sub',
  'active',
  'expires',
  'grantVersion',
  'digest',
  'portalBinding',
]);
const invalid = 'No se pudo verificar el registro de clientes.';
const slug = (value) =>
  typeof value === 'string' &&
  value.length >= 2 &&
  value.length <= 31 &&
  /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value) &&
  !/(?:\d-*){7}/.test(value);
const timestamp = (value) => Number.isSafeInteger(value) && value >= 0;

// These are 176 random bits, never a user-chosen password. Bind the verifier to this grant
// so moving the stored digest to another subject, project or generation does not grant access.
function digest(pk, row, code) {
  return createHash('sha256')
    .update(JSON.stringify(['qa-client:v1', pk, row.id, row.sub, row.grantVersion, code]))
    .digest();
}

function validRoster(roster) {
  if (
    !roster ||
    typeof roster.pk !== 'string' ||
    !roster.pk ||
    roster.sk !== 'ROSTER' ||
    !Number.isSafeInteger(roster.version) ||
    roster.version < 0 ||
    !Array.isArray(roster.clients) ||
    roster.clients.length > maxClients
  )
    return false;
  const ids = new Set(),
    aliases = new Set(),
    subjects = new Set();
  for (const row of roster.clients) {
    if (
      !row ||
      !Object.keys(row).every((key) => rowFields.has(key)) ||
      !uuid4(row.id) ||
      !subject(row.sub) ||
      !uuid4(row.grantVersion) ||
      (row.portalBinding !== undefined && !uuid4(row.portalBinding)) ||
      typeof row.active !== 'boolean' ||
      !timestamp(row.expires) ||
      !slug(row.alias) ||
      (row.digest !== undefined && (typeof row.digest !== 'string' || !/^[0-9a-f]{64}$/.test(row.digest))) ||
      ids.has(row.id.toLowerCase()) ||
      aliases.has(row.alias) ||
      subjects.has(row.sub.toLowerCase())
    )
      return false;
    ids.add(row.id.toLowerCase());
    aliases.add(row.alias);
    subjects.add(row.sub.toLowerCase());
  }
  return true;
}

export function publicClients(roster) {
  if (!roster) return [];
  ensure(validRoster(roster), invalid, 503);
  // Keep explicit revocation distinct from automatic expiry in the operator's list.
  return roster.clients.map(({ id, alias, active, expires, portalBinding }) => ({
    id,
    alias,
    active,
    expires,
    ...(portalBinding && { portalLinked: true }),
  }));
}

export function lookupClient(roster, username, password) {
  if (
    !validRoster(roster) ||
    typeof username !== 'string' ||
    !/^round-[0-9a-f]{12}$/.test(username) ||
    typeof password !== 'string' ||
    !/^Az1![0-9a-f]{32}$/.test(password)
  )
    return;
  const code = username.slice(6) + password.slice(4);
  const now = seconds();
  for (const row of roster.clients) {
    if (!row.active || row.expires <= now || !row.digest) continue;
    if (timingSafeEqual(digest(roster.pk, row, code), Buffer.from(row.digest, 'hex'))) {
      return { sub: row.sub, grantVersion: row.grantVersion };
    }
  }
}

// The caller must authenticate the operator and atomically persist both records with
// a condition on the original roster version. Release the code only after that commit.
export function changeClient({ roster, pk, action, id, alias, days, endsAt, now = seconds() }) {
  ensure(validRoster(roster) && roster.pk === pk && roster.version < Number.MAX_SAFE_INTEGER, invalid, 503);
  ensure(['create', 'renew', 'revoke'].includes(action), 'Acción de cliente no válida.');
  ensure(timestamp(now) && (endsAt == null || timestamp(endsAt)), 'Revisa el plazo de acceso.');
  const next = structuredClone(roster);
  let row;
  if (action === 'create') {
    ensure(id === undefined && typeof alias === 'string', 'Indica un alias de cliente.');
    const normalized = alias.trim().toLowerCase();
    ensure(slug(normalized), 'Usa un alias corto como cliente-01, sin datos personales.');
    ensure(!next.clients.some((c) => c.alias === normalized), 'Ese alias ya está en uso.', 409);
    ensure(next.clients.length < maxClients, 'El proyecto admite hasta 50 clientes.', 429);
    const sub = randomUUID();
    row = { id: sub, sub, alias: normalized };
    next.clients.push(row);
  } else {
    ensure(uuid4(id) && alias === undefined, 'Revisa el identificador de cliente.');
    row = next.clients.find((c) => c.id === id);
    ensure(row, 'Cliente no disponible.', 404);
  }
  row.grantVersion = randomUUID();
  delete row.portalBinding;
  row.active = action !== 'revoke';
  let code;
  if (row.active) {
    ensure(Number.isInteger(days) && days >= 1 && days <= 14, 'Elige entre 1 y 14 días de acceso.');
    row.expires = Math.min(now + days * 86400, endsAt ?? Infinity);
    ensure(timestamp(row.expires) && row.expires > now, 'El plazo de pruebas del proyecto terminó.', 410);
    code = randomBytes(22).toString('hex');
    row.digest = digest(pk, row, code).toString('hex');
  } else {
    row.expires = Math.min(now, row.expires);
    delete row.digest;
  }
  next.version++;
  const member = {
    pk,
    sk: 'MEMBER#' + row.sub,
    role: 'reporter',
    webOnly: true,
    active: row.active,
    grantVersion: row.grantVersion,
    ttl: row.expires,
  };
  return { roster: next, member, id: row.id, ...(code && { code }) };
}
