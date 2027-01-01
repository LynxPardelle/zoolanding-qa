import { keys, preferences } from './alerts.mjs';
import { permanentAdmin } from './administrator.mjs';
import { usableAddress } from './invitation.mjs';
import { REGISTRY, rootPk } from './landings.mjs';
import { denied, ensure, exact, hash } from './validation.mjs';
import { workIdentity } from './work.mjs';

const now = () => Math.floor(Date.now() / 1000);
const box = (alias) => 'ASSIGNMAIL#' + hash(alias);
const registered = (registry, alias) =>
  registry?.collaborators?.some((c) => c.alias === alias && c.active === true) === true;
const available = (registry, notify) =>
  registry?.followup === true && registry.invitations === true && typeof notify === 'function';
const current = (row, session) =>
  row?.sub === session.sub && row.grantVersion === session.grantVersion && row.ttl > now();

// An isolated partition lets the existing verification and consent transaction protect
// one manager's mailbox across projects without sharing project-level team preferences.
export async function assignmentMail(ctx, input) {
  const { registry, session, store, notify } = ctx;
  ensure(
    session.manager === true &&
      session.role === 'operator' &&
      session.grantVersion &&
      !session.connector &&
      !session.portal &&
      !session.invitation,
    denied,
    403,
  );
  const { me } = workIdentity(session, now());
  const pk = box(me);
  const action = input.action;
  const enabled = available(registry, notify);
  const listed = registered(registry, me);
  const status = async () => {
    const [recipient, challenge] = await Promise.all(keys(pk, 'team').map((key) => store.get(key)));
    const active = current(recipient, session);
    return {
      ok: true,
      available: enabled,
      registered: listed,
      active,
      pending: current(challenge, session) && challenge.attempts < 5,
      unconfirmed: active && recipient.unconfirmed === true,
    };
  };
  if (action === 'status') {
    exact(input, ['action']);
    return status();
  }
  if (action !== 'disable') {
    ensure(enabled, 'Los avisos por correo están en pausa.', 409);
    ensure(listed, 'Registra o activa tu alias en el directorio de colaboradores.', 409);
  }
  await preferences(
    {
      ...ctx,
      pk,
      who: hash(pk + '#' + session.sub),
      window: null,
      site: { enabled: listed },
      notify: ({ code, email }) => notify({ kind: 'assignment-verify', scope: 'team', code, email }),
    },
    input,
  );
  return status();
}

async function recipientValid(ctx, row, alias) {
  if (!row?.sub || !row.grantVersion || !(row.ttl > now()) || !usableAddress(row.email)) return false;
  const grant = await ctx.store.get({ pk: rootPk, sk: 'MEMBER#' + row.sub });
  if (
    !grant?.active ||
    grant.role !== 'operator' ||
    grant.manageLandings !== true ||
    grant.grantVersion !== row.grantVersion
  )
    return false;
  if (grant.permanent === true) {
    if (
      !permanentAdmin(grant, 'testing', row.sub, grant.username) ||
      (await ctx.auth.current(grant.username)) !== row.sub
    )
      return false;
  } else if (Object.hasOwn(grant, 'permanent') || !Number.isSafeInteger(grant.ttl) || grant.ttl <= now())
    return false;
  return (
    workIdentity({ sub: row.sub, permanent: grant.permanent, username: grant.username }, now()).me === alias
  );
}

// Called after a committed assignment only. A failed or ambiguous SES call cannot
// change the assignment or cause a second attempt for the same assignment ID.
export async function notifyAssignment(ctx, ticket) {
  const { site, registry, pk, session, store, notify, assignmentId } = ctx;
  const alias = ticket.assignee;
  if (
    !assignmentId ||
    !alias ||
    ticket.status === 'done' ||
    !site?.enabled ||
    session?.connector ||
    !available(registry, notify) ||
    !registered(registry, alias)
  )
    return;
  const [key] = keys(box(alias), 'team');
  try {
    const first = await store.get(key);
    if (!first?.version || !(first.ttl > now()) || !usableAddress(first.email)) return;
    await store.limit('EVENT#SITE#' + hash(pk), 90);
    await store.limit('EVENT#MAIL#' + hash(first.email.toLowerCase()), 60, 3600);
    const [latest, config, window, board, recipientEnabled] = await Promise.all([
      store.get(key),
      store.get(REGISTRY),
      store.get({ pk, sk: 'PILOT_WINDOW' }),
      store.get({ pk, sk: 'BOARD' }),
      recipientValid(ctx, first, alias),
    ]);
    const persisted = board?.tickets?.find((t) => t.id === ticket.id);
    if (
      !recipientEnabled ||
      config?.version !== registry.version ||
      !available(config, notify) ||
      !config.projects?.some((p) => p.id === site.id && p.enabled && p.domain === site.domain) ||
      !registered(config, alias) ||
      latest?.version !== first.version ||
      latest.email !== first.email ||
      latest.grantVersion !== first.grantVersion ||
      latest.sub !== first.sub ||
      latest.ttl <= now() ||
      !window ||
      !(window.endsAt > now()) ||
      board?.ttl !== window.endsAt ||
      board?.work?.[ticket.id]?.assignmentId !== assignmentId ||
      persisted?.assignee !== alias ||
      persisted.revision !== ticket.revision ||
      persisted.status === 'done'
    )
      return;
    await store.put({ pk, sk: 'ASSIGNMAIL#' + hash(assignmentId), ttl: board.ttl });
    let unconfirmed = true;
    try {
      await notify({
        kind: 'assignment',
        scope: 'team',
        email: latest.email,
        project: site.id,
        id: ticket.id,
      });
      unconfirmed = false;
    } finally {
      if (unconfirmed || latest.unconfirmed) await store.delivery(key, latest.version, unconfirmed);
    }
  } catch {
    // Best effort only. Never log the recipient or ticket.
  }
}
