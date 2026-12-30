import { REGISTRY, compiled } from './landings.mjs';
import { addressKey, validLink } from './portal-auth.mjs';
import { ensure, exact, denied, hash } from './validation.mjs';

const seconds = () => Math.floor(Date.now() / 1000);
const day = 86400;
const keyFor = (pk, binding) => ({ pk, sk: 'REMINDER#' + binding });
export const reminderEnabled = (registry) =>
  registry?.clientReminders === true &&
  registry.clientPortal === true &&
  registry.followup === true &&
  registry.invitations === true;

// Enrollment is separate from immediate alerts. The signed-in client must supply
// the mailbox they just proved they control. Never return an email to the browser.
export async function reminderSettings({ pk, store, session, window, grant, registry, who }, input) {
  ensure(session.portal?.binding && session.role === 'reporter' && reminderEnabled(registry), denied, 403);
  const key = keyFor(pk, session.portal.binding);
  const old = await store.get(key);
  const now = seconds();
  const active = !!(
    old &&
    old.ttl > now &&
    old.sub === session.sub &&
    old.grantVersion === session.grantVersion
  );
  if (!input) return { active };
  const enable = input.action === 'enable';
  ensure(enable || input.action === 'disable');
  exact(input, enable ? ['action', 'email'] : ['action']);
  if (enable) ensure(addressKey(input.email).pk === session.portal.address, 'Usa el correo de esta sesión.');
  await store.limit('REMINDER-PREF#' + who, 10);
  const ttl = Math.min(session.portal.ttl, window?.endsAt ?? Infinity);
  ensure(ttl > now, denied, 410);
  const item = enable
    ? {
        ...key,
        sub: session.sub,
        grantVersion: session.grantVersion,
        email: input.email,
        version: crypto.randomUUID(),
        ttl,
      }
    : undefined;
  await store.preferences({
    session,
    grant,
    pk,
    window,
    version: registry.version,
    changes: [{ key, prior: old?.version, item }],
    event: {
      actor: who,
      action: enable ? 'reminders-on' : 'reminders-off',
      at: new Date().toISOString(),
      ttl: now + 30 * day,
    },
  });
  return { active: enable };
}

// One summary per project and mailbox per day. Only overdue client decisions
// and unanswered questions qualify. During the final day include newer requests.
export function pendingFor(board, who, now, expires) {
  const finalDay = expires - now <= day;
  const round = board.rounds?.items.at(-1);
  let questions = 0,
    approvals = 0;
  for (const t of board.tickets) {
    if (board.owners[t.id] !== who || (t.roundId && (t.roundId !== round?.id || round.phase === 'closed')))
      continue;
    const timestamp = Date.parse(t.updatedAt) / 1000;
    if (!Number.isFinite(timestamp) || timestamp > now + 1 || (!finalDay && timestamp > now - day)) continue;
    if (t.status === 'awaiting') approvals++;
    else if (t.status === 'blocked' && t.clarifications?.some((pair) => !pair.answer)) questions++;
  }
  return { questions, approvals, finalDay };
}

// EventBridge sends scheduled events every 15 minutes from 16:00 to 23:45 UTC.
// Distribute lookups across 32 slots. A slot is stable across retries and roster changes.
export function scheduledSlot(event, context, stage, now = seconds()) {
  if (
    stage !== 'testing' ||
    event?.requestContext ||
    event?.source !== 'aws.events' ||
    event['detail-type'] !== 'Scheduled Event' ||
    event.version !== '0' ||
    event.region !== 'us-east-1' ||
    !/^\d{12}$/.test(event.account) ||
    !Array.isArray(event.resources) ||
    event.resources.length !== 1 ||
    event.resources[0] !==
      'arn:aws:events:us-east-1:' + event.account + ':rule/zoolanding-qa-testing-reminders' ||
    context?.invokedFunctionArn !==
      'arn:aws:lambda:us-east-1:' + event.account + ':function:zoolanding-qa-testing'
  )
    return;
  const time = new Date(event.time);
  const at = time.valueOf() / 1000;
  if (
    !Number.isFinite(at) ||
    at > now + 30 ||
    now - at > 300 ||
    time.getUTCHours() < 16 ||
    time.getUTCMinutes() % 15 !== 0
  )
    return;
  return {
    index: (time.getUTCHours() - 16) * 4 + time.getUTCMinutes() / 15,
    date: time.toISOString().slice(0, 10),
  };
}
export const slotFor = (binding) => Number.parseInt(hash(binding).slice(0, 6), 16) % 32;

async function remind({ store, notify, registry, site, pk, row, slot, now, remaining }) {
  const binding = row.portalBinding;
  const setting = await store.get(keyFor(pk, binding));
  if (!setting || setting.ttl <= now || setting.sub !== row.sub || setting.grantVersion !== row.grantVersion)
    return;
  const address = addressKey(setting.email);
  const [directory, member, window, board] = await Promise.all([
    store.get(address),
    store.get({ pk, sk: 'MEMBER#' + row.sub }),
    store.get({ pk, sk: 'PILOT_WINDOW' }),
    store.get({ pk, sk: 'BOARD' }),
  ]);
  const link = directory?.links.find(
    (l) => l.project === site.id && l.binding === binding && l.sub === row.sub,
  );
  if (
    !validLink(link, member, now) ||
    directory.ttl <= now ||
    setting.grantVersion !== link.grantVersion ||
    !window ||
    !board ||
    board.ttl !== window.endsAt ||
    !(board.ttl > now)
  )
    return;
  const expires = Math.min(link.ttl, board.ttl, setting.ttl);
  if (expires <= now + 60) return;
  const counts = pendingFor(board, hash(pk + '#' + row.sub), now, expires);
  if (!counts.questions && !counts.approvals) return;
  if (remaining() < 4500) return;
  // Reserve before SES and never retry an ambiguous delivery on the same date.
  const receipt = { pk, sk: 'REMIND-SENT#' + slot.date + '#' + hash(address.pk), ttl: now + 3 * day };
  await store.claimReminder({ receipt, setting, link, directory, board, version: registry.version });
  if (remaining() < 3400) return;
  const current = await store.get({ pk, sk: setting.sk });
  if (current?.version !== setting.version || expires <= seconds() + 60) return;
  await notify({
    kind: 'portal-reminder',
    scope: 'client',
    email: setting.email,
    domain: site.domain,
    ...counts,
  });
  return true;
}

export async function runReminders({ store, notify }, slot, remaining = () => Infinity) {
  const registry = await store.get(REGISTRY);
  const result = { sent: 0, skipped: 0, failed: 0 };
  if (!reminderEnabled(registry) || !slot || !notify) return result;
  const now = seconds(),
    sites = registry.projects.filter((site) => site.enabled === true);
  const offset = sites.length ? Math.floor(Date.parse(slot.date) / 86400000) % sites.length : 0;
  const jobs = sites.slice(offset).concat(sites.slice(0, offset)).values();
  async function worker() {
    for (const site of jobs) {
      if (remaining() < 4500) break;
      try {
        const { pk } = compiled(site);
        const roster = await store.get({ pk, sk: 'ROSTER' });
        for (const row of roster?.clients ?? []) {
          if (remaining() < 4500) break;
          if (
            !row.active ||
            !row.portalBinding ||
            !(row.expires > now) ||
            slotFor(row.portalBinding) !== slot.index
          )
            continue;
          try {
            const sent = await remind({ store, notify, registry, site, pk, row, slot, now, remaining });
            if (sent) result.sent++;
            else result.skipped++;
          } catch (e) {
            if (e?.name === 'TransactionCanceledException') result.skipped++;
            else result.failed++;
          }
        }
      } catch {
        result.failed++;
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  return result;
}
