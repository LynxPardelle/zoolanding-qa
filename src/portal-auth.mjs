import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { ensure, exact, hash, nonce, Refusal } from './validation.mjs';
import { compiled } from './landings.mjs';
import { usableAddress } from './invitation.mjs';

const now = () => Math.floor(Date.now() / 1000);
const unavailable = 'Revisa el código o solicita otro para entrar.';
const uuid = (value) =>
  typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const hex = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const proofKey = (challenge) => ({ pk: 'PORTALPROOF#' + hash(challenge), sk: 'OTP' });
// The random salt stays with the browser. Neither it nor the code is in the record.
const digest = (challenge, code) => hash('portal-code:v1:' + challenge + ':' + code);

export function addressKey(email) {
  ensure(usableAddress(email), 'Revisa tu correo.');
  const [local, host] = email.split('@');
  return { pk: 'PORTAL#' + hash('portal:v1:' + local + '@' + host.toLowerCase()), sk: 'ACCESS' };
}

function currentLink(link, timestamp) {
  return (
    uuid(link?.binding) &&
    uuid(link.grantVersion) &&
    typeof link.project === 'string' &&
    /^[a-z][a-z0-9-]{0,49}$/.test(link.project) &&
    typeof link.sub === 'string' &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(link.sub) &&
    Number.isSafeInteger(link.ttl) &&
    link.ttl > timestamp
  );
}

export function validLink(link, member, timestamp) {
  return (
    currentLink(link, timestamp) &&
    member?.role === 'reporter' &&
    member.sk === 'MEMBER#' + link.sub &&
    member.active === true &&
    member.grantVersion === link.grantVersion &&
    member.ttl === link.ttl
  );
}

async function eligibleUntil(store, registry, directory) {
  if (
    !uuid(directory?.version) ||
    !Number.isSafeInteger(directory.ttl) ||
    directory.ttl <= now() ||
    !Array.isArray(directory.links) ||
    !directory.links.length ||
    directory.links.length > 100
  )
    return 0;
  async function projectEnd(link) {
    if (!currentLink(link, now())) return 0;
    const site = registry.projects.find((p) => p.id === link.project && p.enabled === true);
    if (!site) return 0;
    const { pk } = compiled(site);
    const [member, slot] = await Promise.all([
      store.get({ pk, sk: 'MEMBER#' + link.sub }),
      store.get({ pk, sk: 'PILOT_WINDOW' }),
    ]);
    if (!validLink(link, member, now()) || (slot && !Number.isSafeInteger(slot.endsAt))) return 0;
    return Math.min(directory.ttl, member.ttl, slot?.endsAt ?? Infinity);
  }
  // A closed project must not block another live project. Bound concurrent reads for large directories.
  let end = 0;
  for (let i = 0; i < directory.links.length; i += 4) {
    const ends = await Promise.all(directory.links.slice(i, i + 4).map(projectEnd));
    end = Math.max(end, ...ends);
    if (end >= now() + 1800) break;
  }
  return end;
}

// Smooth the common lookup, conditional write and mail-delivery timing differences.
async function waitUntil(deadline) {
  const remaining = deadline - performance.now();
  if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
}

export async function requestPortal({ store, registry, notify, source, input }) {
  exact(input, ['email']);
  const { email } = input;
  const address = addressKey(email);
  const challenge = nonce();
  await store.limit('PORTAL#IP#' + hash(source), 10);
  await store.limit('PORTAL#TOTAL', 100, 3600);
  const deadline = performance.now() + 1200 + randomInt(250);
  try {
    // Case-fold only the abuse counter. Ownership always uses the exact local part.
    await store.limit('PORTAL#MAIL#' + hash(email.toLowerCase()), 5, 3600);
    const directory = await store.get(address);
    const end = await eligibleUntil(store, registry, directory);
    if (end > now() + 60) {
      const code = String(randomInt(100000000)).padStart(8, '0');
      await store.put({
        ...proofKey(challenge),
        version: randomUUID(),
        address: address.pk,
        directoryVersion: directory.version,
        digest: digest(challenge, code),
        ttl: Math.min(end, now() + 600),
        attempts: 0,
      });
      await notify({ kind: 'portal', email, code, scope: 'client' });
    }
  } catch {
    // An address-specific limit, outage or ambiguous SES response must not disclose membership.
  }
  await waitUntil(deadline);
  return { challenge };
}

export async function confirmPortal({ store, registry, input, source, previous }) {
  exact(input, ['challenge', 'code']);
  const { challenge, code } = input;
  ensure(hex(challenge) && typeof code === 'string' && /^\d{8}$/.test(code), 'Escribe los ocho dígitos.');
  await store.limit('PORTALCONFIRM#IP#' + hash(source), 30);
  const deadline = performance.now() + 300 + randomInt(100);
  try {
    // Bound parallel guesses before reading. The transaction also guards the exact
    // attempt count and version across rate-window boundaries and competing devices.
    await store.limit('PORTALCONFIRM#CODE#' + hash(challenge), 5, 3600);
    const proof = await store.get(proofKey(challenge));
    ensure(
      uuid(proof?.version) &&
        hex(proof.digest) &&
        uuid(proof.directoryVersion) &&
        typeof proof.address === 'string' &&
        /^PORTAL#[a-f0-9]{64}$/.test(proof.address) &&
        Number.isSafeInteger(proof.ttl) &&
        proof.ttl > now() &&
        Number.isSafeInteger(proof.attempts) &&
        proof.attempts >= 0 &&
        proof.attempts < 5,
    );
    if (!timingSafeEqual(Buffer.from(proof.digest, 'hex'), Buffer.from(digest(challenge, code), 'hex'))) {
      await store.portalAuth({ version: registry.version, proof, attempts: proof.attempts + 1 });
      throw new Refusal(403, unavailable);
    }
    const directory = await store.get({ pk: proof.address, sk: 'ACCESS' });
    ensure(directory?.version === proof.directoryVersion);
    const end = await eligibleUntil(store, registry, directory);
    const issued = now();
    const ttl = Math.min(end, issued + 1800);
    ensure(ttl > issued && proof.ttl > issued);
    const key = nonce();
    const session = {
      pk: 'PORTALSESSION#' + hash(key),
      sk: 'AUTH',
      role: 'reporter',
      address: directory.pk,
      links: directory.links,
      csrf: nonce(),
      ttl,
    };
    await store.portalAuth({ version: registry.version, proof, directory, session, previous });
    return { key, seconds: ttl - issued };
  } catch {
    await waitUntil(deadline);
    throw new Refusal(403, unavailable);
  }
}
