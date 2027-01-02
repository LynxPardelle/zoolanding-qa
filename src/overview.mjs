import { personalIndex, activityOf } from './team.mjs';
import { assignmentReader } from './directory.mjs';
import { workFields, workRepos } from './work.mjs';
import { Board } from './board.mjs';
import { deliveryView, reserved } from './deliveries.mjs';
import { eligibleDraft } from './release-draft.mjs';
import { publicClients } from './clients.mjs';
import { compiled, domainName } from './landings.mjs';
import { ensure } from './validation.mjs';

const valid = (condition) => ensure(condition, 'No se pudo verificar el resumen del proyecto.', 503);

function safeLabel(text) {
  return (
    typeof text === 'string' &&
    text.trim() === text &&
    !/[\p{Cc}\p{Cf}\p{Cs}<>@{}\\]|https?:|www\.|[a-f0-9]{40}|(?:\d[ .()-]*){9}/iu.test(text)
  );
}

export function ticketSummary(ticket) {
  const { id, status, impact, updatedAt, roundId } = ticket;
  // Older board rows have a more permissive shape. Never send arbitrary strings as metadata.
  valid(['new', 'doing', 'blocked', 'verify', 'awaiting', 'done'].includes(status));
  valid(['low', 'medium', 'high'].includes(impact));
  valid(
    typeof updatedAt === 'string' &&
      Number.isFinite(Date.parse(updatedAt)) &&
      new Date(updatedAt).toISOString() === updatedAt,
  );
  const decision = ticket.decisions?.at(-1)?.decision;
  return {
    id,
    status,
    impact,
    updatedAt,
    waiting: ticket.clarifications?.some((pair) => !pair.answer) ?? false,
    adjustments: decision === 'changes' && status !== 'awaiting' && status !== 'done',
    approved: status === 'done' && decision === 'approve',
    ...(roundId !== undefined && { roundId }),
    assigned: !!ticket.assignee?.trim(),
  };
}

function latestRound(rounds, tickets) {
  if (!rounds) {
    valid(!tickets.some((t) => t.roundId));
    return null;
  }
  const items = rounds.items;
  valid(Array.isArray(items) && items.length > 0 && items.length <= 100);
  const { id, name, release, phase } = items.at(-1);
  valid(id === items.length && ['open', 'review', 'closed'].includes(phase));
  valid(safeLabel(name) && name.length > 0 && name.length <= 60);
  valid(safeLabel(release) && release.length <= 30);
  valid(tickets.every((t) => !t.roundId || t.roundId <= id));
  const members = tickets.filter((t) => t.roundId === id);
  const approved = members.filter((t) => t.approved).length;
  valid(phase !== 'closed' || approved === members.length);
  return { id, name, release, phase, total: members.length, approved };
}

async function summarize(store, site, now, team, workRegistry, identity) {
  const result = {
    id: '',
    title: 'Proyecto no disponible',
    domain: '',
    enabled: false,
    pages: 0,
    endsAt: null,
    unreadable: false,
    clients: null,
    round: null,
    tickets: [],
  };
  try {
    const { id, title, domain, enabled } = site;
    valid(typeof id === 'string' && /^[a-z][a-z0-9-]{0,49}$/.test(id));
    valid(safeLabel(title) && title.length > 0 && title.length <= 80 && domainName(domain));
    valid(
      typeof enabled === 'boolean' &&
        Array.isArray(site.pages) &&
        site.pages.length > 0 &&
        site.pages.length <= 25,
    );
    Object.assign(result, { id, title, domain, enabled, pages: site.pages.length });
    if (workRegistry) result.repos = workRepos(workRegistry, id);
    const { pk, pages } = compiled(site);
    async function get(sk) {
      const row = await store.get({ pk, sk });
      valid(row == null || (row.pk === pk && row.sk === sk));
      return row;
    }
    const window = await get('PILOT_WINDOW');
    if (window) {
      valid(Number.isSafeInteger(window.endsAt) && window.endsAt > 0);
      result.endsAt = window.endsAt;
    }
    const clients = publicClients(await get('ROSTER'));
    result.clients = {
      total: clients.length,
      active: clients.filter((c) => c.active && c.expires > now).length,
    };
    // The marker outlives TTL deletion. Never fetch an expired board, even if it still exists.
    if (window && window.endsAt <= now) return result;

    const board = await get('BOARD');
    if (!window && !board) return result;
    // A concurrent first write can commit between reads. Resolve the missing marker once.
    if (!window) {
      const marker = await get('PILOT_WINDOW');
      valid(Number.isSafeInteger(marker?.endsAt) && marker.endsAt > now);
      result.endsAt = marker.endsAt;
    }
    valid(
      board && board.ttl === result.endsAt && Array.isArray(board.tickets) && board.tickets.length <= 100,
    );
    const seen = team ? await personalIndex(store, pk, team) : null;
    const assigned = identity ? await assignmentReader(store, pk, identity) : undefined;
    const cards = new Board(pages, board.tickets, board.lastTicket).list(true);
    const tickets = cards.map((t) => {
      const summary = ticketSummary(t);
      if (workRegistry) {
        const page = pages.find((p) => p.id === t.page);
        const target = page?.targets.find((c) => c.id === t.target);
        const context = [page?.title, target?.label].filter(Boolean).join(' · ');
        return {
          ...summary,
          ...workFields(board, t, result.repos),
          ...(identity && enabled && eligibleDraft(t) && !reserved(board, t) && { deliveryReady: true }),
          context,
          ...assigned?.(t, board.work?.[t.id]),
        };
      }
      if (!team) return summary;
      valid(Number.isSafeInteger(t.revision) && t.revision > 0);
      return { ...summary, revision: t.revision, read: seen[t.id] === t.revision, activity: activityOf(t) };
    });
    const round = latestRound(board.rounds, tickets);
    return {
      ...result,
      tickets,
      round,
      ...(identity &&
        board.deliveries?.length && {
          deliveries: board.deliveries.map((d) => deliveryView(board, cards, d)),
        }),
    };
  } catch {
    return { ...result, unreadable: true, clients: null };
  }
}

// The caller supplies the freshly authorized testing registry. Never accept project keys from request data.
export async function overview({ store, registry, now, team, work }) {
  valid(Number.isSafeInteger(now) && now >= 0);
  const projects = registry.projects;
  valid(Array.isArray(projects) && projects.length <= 100);
  // A duplicated project key cannot safely identify a destination. Keep both rows unavailable.
  const ids = new Map();
  for (const site of projects) ids.set(site?.id, (ids.get(site?.id) ?? 0) + 1);
  const results = [];
  const jobs = projects.entries();
  async function worker() {
    for (const [index, site] of jobs)
      results[index] = await summarize(
        store,
        ids.get(site?.id) === 1 ? site : null,
        now,
        team,
        work ? registry : null,
        work?.session ? work : undefined,
      );
  }
  await Promise.all(Array.from({ length: Math.min(projects.length, 4) }, worker));
  return results;
}
