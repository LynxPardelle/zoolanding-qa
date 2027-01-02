import { randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { hash, denied, ensure, exact, Refusal } from './validation.mjs';
import { REGISTRY, rootPk } from './landings.mjs';
import { permanentAdmin } from './administrator.mjs';
import { usableAddress } from './invitation.mjs';
import { addressKey, validLink } from './portal-auth.mjs';

const now = () => Math.floor(Date.now() / 1000);
const expired = 'El código venció o ya no está disponible. Solicita otro.';
export function keys(pk, owner) {
  return [
    { pk, sk: 'ALERT#' + owner },
    { pk, sk: 'PROOF#' + owner },
  ];
}
const current = (row, session) =>
  !!row && row.sub === session.sub && row.grantVersion === session.grantVersion && row.ttl > now();
const proof = (id, code) => Buffer.from(hash(id + ':' + code), 'hex');

// Reuse the single per-author subscription. The portal already proved this
// mailbox at login. A new binding never inherits consent from an old one.
export async function portalAlerts({ store, session, pk, who, grant, registry, window }, input) {
  ensure(
    session.role === 'reporter' && session.portal?.binding && !session.manager && registry.followup === true,
    denied,
    403,
  );
  const [key, challenge] = keys(pk, who);
  const prior = await store.get(key);
  const { binding, address } = session.portal;
  const active = !!(
    current(prior, session) &&
    (!prior.binding || prior.binding === binding) &&
    addressKey(prior.email).pk === address
  );
  if (!input) return { active, ...(active && prior.unconfirmed && { unconfirmed: true }) };
  const enable = input.action === 'enable';
  ensure(enable || input.action === 'disable');
  exact(input, enable ? ['action', 'email'] : ['action']);
  if (enable) ensure(addressKey(input.email).pk === address, 'Usa el correo de esta sesión.');
  else ensure(active, denied, 409);
  await store.limit('ALERT#' + who, 20);
  const pending = await store.get(challenge);
  const ttl = Math.min(session.portal.ttl, window?.endsAt ?? Infinity, now() + 2592000);
  ensure(ttl > now() + 60 || !enable, 'El acceso está por terminar.', 409);
  const item = enable
    ? {
        ...key,
        sub: session.sub,
        grantVersion: session.grantVersion,
        binding,
        email: input.email,
        ttl,
        version: randomUUID(),
      }
    : undefined;
  await store.preferences({
    session,
    grant,
    pk,
    window,
    version: registry.version,
    changes: [
      { key, prior: prior?.version, item },
      { key: challenge, prior: pending?.version },
    ],
    event: {
      actor: who,
      action: enable ? 'portal-alerts-on' : 'portal-alerts-off',
      at: new Date().toISOString(),
      ttl: now() + 2592000,
    },
  });
  return { active: enable };
}

export async function preferences(ctx, input) {
  const { store, session, grant, registry, window, pk, who, member, site, notify, source, auth } = ctx;
  const manager = session.manager === true;
  ensure(manager || session.role === 'reporter', denied, 403);
  const scope = manager ? 'team' : 'client',
    owner = manager ? 'team' : who;
  const [address, challenge] = keys(pk, owner);
  const [active, pending] = await Promise.all([store.get(address), store.get(challenge)]);
  const canConfirm = current(pending, session) && pending.attempts < 5;
  if (!input) {
    let enabled = manager ? !!(await recipientGrant(ctx, active, 'team')) : current(active, session);
    if (enabled && !manager && active.binding) {
      const directory = registry.clientPortal === true && (await store.get(addressKey(active.email)));
      enabled = !!(
        directory?.ttl > now() &&
        directory.links?.some(
          (link) =>
            link.project === site.id && link.binding === active.binding && validLink(link, member, now()),
        )
      );
    }
    return {
      scope,
      active: enabled,
      pending: canConfirm,
      ...(enabled && active.unconfirmed && { unconfirmed: true }),
    };
  }
  const { action } = input;
  ensure(['request', 'confirm', 'disable'].includes(action));
  const change = (key, prior, item) => ({ key, prior: prior?.version, item });
  const commit = async (op, changes) =>
    store.preferences({
      pk,
      grant,
      session,
      window,
      version: registry.version,
      changes,
      event: {
        action: 'alerts-' + op,
        actor: who,
        scope,
        at: new Date().toISOString(),
        ttl: now() + 2592000,
      },
    });
  const old = change(address, active);
  const check = change(challenge, pending);
  if (action === 'disable') {
    exact(input, ['action']);
    await commit('disable', [old, check]);
    return { ok: true };
  }
  ensure(site.enabled, 'El sitio está en pausa.', 409);
  const ttl = Math.min(member.ttl ?? Infinity, window?.endsAt ?? Infinity, now() + 2592000);
  ensure(ttl > now() + 60, 'El acceso está por terminar.', 409);
  if (action === 'request') {
    exact(input, ['action', 'email']);
    const { email } = input;
    ensure(usableAddress(email), 'Revisa tu correo.');
    await store.limit('PROOF#USER#' + who, 2);
    await store.limit('PROOF#SITE#' + hash(pk), 8);
    await store.limit('PROOF#IP#' + hash(source), 10);
    await store.limit('PROOF#MAIL#' + hash(email.toLowerCase()), 5, 3600);
    await store.limit('PROOF#TOTAL', 100, 3600);
    const code = String(randomInt(100000000)).padStart(8, '0');
    const version = randomUUID();
    const next = {
      ...challenge,
      sub: session.sub,
      grantVersion: session.grantVersion,
      version,
      email,
      attempts: 0,
      challenge: version,
      digest: proof(version, code).toString('hex'),
      ttl: Math.min(ttl, now() + 600),
    };
    await commit('request', [change(challenge, pending, next)]);
    try {
      await notify({ kind: 'verify', code, email, scope, domain: site.domain });
    } catch {
      throw new Refusal(502, 'No se confirmó el envío del código. Revisa el correo o inténtalo más tarde.');
    }
    return { ok: true };
  }
  exact(input, ['action', 'code']);
  ensure(typeof input.code === 'string' && /^\d{8}$/.test(input.code), 'Escribe los ocho dígitos.');
  ensure(canConfirm, expired, 409);
  if (!timingSafeEqual(proof(pending.challenge, input.code), Buffer.from(pending.digest, 'hex'))) {
    const attempts = pending.attempts + 1;
    await commit('incorrect', [
      attempts >= 5 ? check : change(challenge, pending, { ...pending, version: randomUUID(), attempts }),
    ]);
    throw new Refusal(attempts >= 5 ? 409 : 400, attempts >= 5 ? expired : 'Revisa el código que recibiste.');
  }
  const next = {
    ...address,
    sub: session.sub,
    grantVersion: session.grantVersion,
    version: randomUUID(),
    email: pending.email,
    ttl,
  };
  await commit('enable', [change(address, active, next), check]);
  return { ok: true };
}

async function recipientGrant({ store, pk, auth }, row, owner) {
  if (!row || !usableAddress(row.email) || !row.sub || !row.grantVersion || !(row.ttl > now())) return false;
  const team = owner === 'team';
  if (!team && hash(pk + '#' + row.sub) !== owner) return false;
  const grant = await store.get({ pk: team ? rootPk : pk, sk: 'MEMBER#' + row.sub });
  if (
    !grant?.active ||
    grant.grantVersion !== row.grantVersion ||
    grant.role !== (team ? 'operator' : 'reporter')
  )
    return false;
  if (team && grant.manageLandings !== true) return false;
  if (grant.permanent === true)
    return (
      team &&
      permanentAdmin(grant, 'testing', row.sub, grant.username) &&
      (await auth.current(grant.username)) === row.sub &&
      grant
    );
  return Number.isSafeInteger(grant.ttl) && grant.ttl > now() && grant;
}

// Only the commit winner reaches this path. Never forward ticket content or attempt
// a second send after an ambiguous SES result.
export async function deliver(ctx, { action, id, status, owner, priorStatus, revision }) {
  const approval = action === 'update' && status === 'awaiting';
  if (owner === 'integration' || !ctx.site.enabled || !ctx.notify) return approval ? 'skipped' : undefined;
  if (approval && (owner === 'team' || !Number.isSafeInteger(revision) || revision < 1)) return 'skipped';
  const recipients = [];
  if (action === 'report') recipients.push(['team', 'report'], [owner, 'receipt']);
  if (action === 'decision') recipients.push(['team', status === 'done' ? 'approved' : 'changes']);
  if (action === 'answer') recipients.push(['team', 'answer']);
  if (action === 'ask') recipients.push([owner, 'ask']);
  if (action === 'update' && status !== priorStatus) recipients.push([owner, 'status']);
  const results = await Promise.allSettled(
    recipients.map(async ([recipient, kind]) => {
      const { store, registry, site, pk, notify } = ctx;
      const [key] = keys(pk, recipient);
      const first = await store.get(key);
      if (!first) return;
      let unconfirmed = true;
      try {
        const scope = recipient === 'team' ? 'team' : 'client';
        await store.limit('EVENT#SITE#' + hash(pk), 90);
        await store.limit('EVENT#MAIL#' + hash(first.email.toLowerCase()), 60, 3600);
        const [latest, config, window, board, directory] = await Promise.all([
          store.get(key),
          store.get(REGISTRY),
          store.get({ pk, sk: 'PILOT_WINDOW' }),
          approval && store.get({ pk, sk: 'BOARD' }),
          (approval || first.binding) && registry.clientPortal === true && store.get(addressKey(first.email)),
        ]);
        const member = await recipientGrant(ctx, latest, recipient);
        if (
          !member ||
          !window ||
          !(window.endsAt > now()) ||
          latest?.version !== first.version ||
          config?.version !== registry.version ||
          config?.followup !== true ||
          (approval &&
            (config.invitations !== true ||
              latest.email !== first.email ||
              latest.sub !== first.sub ||
              board?.ttl !== window.endsAt ||
              board?.owners?.[id] !== owner ||
              !board.tickets.some((t) => t.id === id && t.status === status && t.revision === revision)))
        ) {
          unconfirmed = undefined;
          return;
        }
        const linked =
          config.clientPortal === true &&
          directory?.ttl > now() &&
          Array.isArray(directory.links) &&
          directory.links.some(
            (link) =>
              link?.project === site.id &&
              (!latest.binding || link.binding === latest.binding) &&
              validLink(link, member, now()),
          );
        if (latest.binding && !linked) {
          unconfirmed = undefined;
          return;
        }
        await notify({
          kind,
          scope,
          email: latest.email,
          domain: site.domain,
          project: site.id,
          id,
          status,
          ...(linked && approval && { reviewRevision: revision }),
          ...(linked && latest.binding && { portalAlert: true }),
        });
        unconfirmed = false;
        return 'sent';
      } finally {
        if (unconfirmed !== undefined && (unconfirmed || first.unconfirmed))
          await store.delivery(key, first.version, unconfirmed).catch(() => {});
      }
    }),
  );
  if (approval) return results[0]?.status === 'rejected' ? 'unconfirmed' : (results[0]?.value ?? 'skipped');
}
