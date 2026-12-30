import { readIndex } from './inbox.mjs';
import { Board } from './board.mjs';
import { publicClients } from './clients.mjs';
import { REGISTRY, compiled } from './landings.mjs';
import { ticketSummary } from './overview.mjs';
import { addressKey, validLink } from './portal-auth.mjs';
import { roundView } from './rounds.mjs';
import { ensure, exact, hash, denied } from './validation.mjs';

const now = () => Math.floor(Date.now() / 1000);
const stale = 'Los accesos cambiaron. Actualiza antes de continuar.';
const pointerKey = (pk, binding) => ({ pk, sk: 'LINK#' + binding });
function change(key, previous, links, pointer, link) {
  const next = links.length
    ? { ...key, version: crypto.randomUUID(), links, ttl: Math.max(...links.map((l) => l.ttl)) }
    : null;
  return { key, version: previous?.version, next, pointer, link };
}

// A random binding in the roster points to a short-lived reverse index. No mailbox
// or stable mailbox identifier is retained in the permanent roster or audit history.
export async function removeBinding(store, pk, project, prior) {
  if (!prior?.portalBinding) return;
  const pointer = pointerKey(pk, prior.portalBinding);
  const reverse = await store.get(pointer);
  // TTL deletion may already have removed the reverse index of an expired grant.
  if (!reverse && prior.expires <= now()) return;
  ensure(/^PORTAL#[a-f0-9]{64}$/.test(reverse?.address), stale, 409);
  const key = { pk: reverse.address, sk: 'ACCESS' };
  const previous = await store.get(key);
  const matches = (l) => l.binding === prior.portalBinding && l.project === project && l.sub === prior.sub;
  ensure(prior.expires <= now() || previous?.links.some(matches), stale, 409);
  return change(key, previous, previous?.links.filter((l) => !matches(l) && l.ttl > now()) ?? [], pointer);
}

export async function linkPortal({ input, site, pk, window, registry, store, session, grant, audit }) {
  const { action, id, version } = input;
  ensure(action === 'link' || action === 'unlink');
  exact(input, action === 'link' ? ['action', 'id', 'version', 'email'] : ['action', 'id', 'version']);
  const roster = await store.get({ pk, sk: 'ROSTER' });
  publicClients(roster);
  ensure(roster && roster.version === version && version < Number.MAX_SAFE_INTEGER, stale, 409);
  const row = roster.clients.find((c) => c.id === id);
  ensure(row, 'Cliente no disponible.', 404);
  let portalChange;
  if (action === 'link') {
    ensure(
      site.enabled && row.active && row.expires > now() && (!window || window.endsAt >= row.expires),
      'El acceso al proyecto no está vigente.',
      409,
    );
    ensure(!row.portalBinding, 'Desvincula primero el correo anterior.', 409);
    const key = addressKey(input.email);
    const previous = await store.get(key);
    const links = previous?.links.filter((l) => l.ttl > now()) ?? [];
    ensure(
      links.length < 100 && !links.some((l) => l.project === site.id),
      'Ese correo ya está vinculado a este proyecto.',
      409,
    );
    row.portalBinding = crypto.randomUUID();
    const link = {
      project: site.id,
      sub: row.sub,
      grantVersion: row.grantVersion,
      binding: row.portalBinding,
      ttl: row.expires,
    };
    const member = await store.get({ pk, sk: 'MEMBER#' + row.sub });
    ensure(validLink(link, member, now()), stale, 409);
    const pointer = { ...pointerKey(pk, link.binding), address: key.pk, ttl: link.ttl };
    portalChange = change(key, previous, [...links, link], pointer, link);
  } else {
    ensure(row.portalBinding, stale, 409);
    portalChange = await removeBinding(store, pk, site.id, row);
    delete row.portalBinding;
  }
  roster.version++;
  await store.manage({
    session,
    grant,
    registry,
    roster,
    portalChange,
    event: { ...audit, action: 'portal-' + action, client: id, project: site.id, version: roster.version },
  });
  return { ok: true };
}

export async function portalContext(store, registry, key, session) {
  const directory = await store.get({ pk: session.address, sk: 'ACCESS' });
  const timestamp = now();
  // Intersect with the original login. A subsequent grant, even to the same alias,
  // requires a fresh proof of mailbox possession.
  const links =
    directory?.ttl > timestamp
      ? directory.links.filter(
          (l) =>
            l.ttl > timestamp &&
            session.links.some(
              (s) =>
                s.binding === l.binding &&
                s.project === l.project &&
                s.sub === l.sub &&
                s.grantVersion === l.grantVersion &&
                s.ttl === l.ttl,
            ),
        )
      : [];
  async function recheck(deadline = Infinity, grant, project) {
    const [current, access, sites, member] = await Promise.all([
      store.get(key),
      store.get({ pk: session.address, sk: 'ACCESS' }),
      store.get(REGISTRY),
      grant && store.get(grant),
    ]);
    const end = now();
    ensure(
      current?.csrf === session.csrf &&
        current.address === session.address &&
        current.ttl > end &&
        current.role === 'reporter',
      denied,
      401,
    );
    ensure(access?.version === directory?.version && registry.version === sites?.version, stale, 409);
    if (grant)
      ensure(
        validLink(
          links.find((l) => l.project === project),
          member,
          end,
        ),
        denied,
        403,
      );
    ensure(deadline > end, denied, 410);
    return end;
  }
  function forProject(project) {
    const link = links.find((l) => l.project === project);
    ensure(link, denied, 403);
    return {
      ...key,
      role: 'reporter',
      csrf: session.csrf,
      ttl: session.ttl,
      project,
      sub: link.sub,
      grantVersion: link.grantVersion,
      portal: { address: directory.pk, version: directory.version, ttl: link.ttl, binding: link.binding },
    };
  }
  return { links, forProject, recheck };
}

async function summary(store, site, link) {
  if (site?.enabled !== true) return;
  const { pk, pages, title } = compiled(site);
  const member = await store.get({ pk, sk: 'MEMBER#' + link.sub });
  if (!validLink(link, member, now())) return;
  let window = await store.get({ pk, sk: 'PILOT_WINDOW' });
  if (window && !(window.endsAt > now())) return;
  const current = await store.get({ pk, sk: 'BOARD' });
  if (!window && current) window = await store.get({ pk, sk: 'PILOT_WINDOW' });
  if (window || current)
    ensure(current && window && current.ttl === window.endsAt && Number.isSafeInteger(current.ttl));
  const who = hash(pk + '#' + link.sub);
  const mine = current
    ? new Board(pages, current.tickets, current.lastTicket)
        .list(false)
        .filter((t) => current.owners[t.id] === who)
    : [];
  const last = current && roundView(current, mine, false, false).items.at(-1);
  const revisions = mine.length ? await readIndex(store, pk, link) : {};
  const tickets = mine.map((t) => {
    const { id, status, updatedAt, waiting, adjustments, approved } = ticketSummary(t);
    return {
      id,
      status,
      updatedAt,
      waiting,
      adjustments,
      approved,
      revision: t.revision,
      read: revisions[id] === t.revision,
    };
  });
  return {
    id: site.id,
    domain: site.domain,
    title,
    expires: 1000 * Math.min(link.ttl, window?.endsAt ?? Infinity),
    round: last ? { id: last.id, name: last.name, phase: last.phase, release: last.release } : null,
    tickets,
  };
}

export async function portalList(store, registry, context, session) {
  await store.limit('PORTALVIEW#' + hash(session.address), 30);
  const projects = [];
  let partial = false;
  async function visit(refresh) {
    const jobs = context.links.entries();
    async function worker() {
      for (const [index, link] of jobs) {
        try {
          const sites = registry.projects.filter((site) => site.id === link.project);
          if (sites.length !== 1) continue;
          if (!refresh) projects[index] = await summary(store, sites[0], link);
          else if (projects[index]) {
            const { pk } = compiled(sites[0]);
            const member = await store.get({ pk, sk: 'MEMBER#' + link.sub });
            if (!validLink(link, member, now())) projects[index] = undefined;
          }
        } catch {
          projects[index] = undefined;
          partial = true;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, context.links.length) }, worker));
  }
  await visit(false);
  // Some imported grants can be revoked independently of the dashboard roster.
  await visit(true);
  const end = await context.recheck();
  return {
    inbox: true,
    csrf: session.csrf,
    expires: session.ttl * 1000,
    ...(partial && { partial: true }),
    projects: projects.filter((p) => p?.expires > end * 1000),
  };
}
