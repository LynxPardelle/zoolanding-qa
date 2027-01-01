import { randomUUID } from 'node:crypto';
import { assigneeOf } from './board.mjs';
import { denied, ensure, exact, hash } from './validation.mjs';

const clock = () => Math.floor(Date.now() / 1000);
const match = (a, b) => a.toLowerCase() === b.toLowerCase();

export function collaborators(registry) {
  const rows = registry.collaborators ?? [];
  ensure(Array.isArray(rows) && rows.length <= 100, denied, 503);
  const aliases = new Set();
  return rows.map(({ alias, name, active }) => {
    ensure(
      assigneeOf(alias) === alias &&
        alias &&
        assigneeOf(name) === name &&
        name &&
        typeof active === 'boolean' &&
        !aliases.has(alias.toLowerCase()),
      denied,
      503,
    );
    aliases.add(alias.toLowerCase());
    return { alias, name, active };
  });
}

export async function configureCollaborator({ store, grant, registry, session, site, input, audit }) {
  exact(input, ['registryVersion', 'alias', 'name', 'active']);
  ensure(input.registryVersion === registry.version, 'El directorio cambió. Actualiza la vista.', 409);
  const initial = assigneeOf(input.alias),
    name = assigneeOf(input.name);
  const alias = /^(qa-|equipo-)/i.test(initial) ? initial.toLowerCase() : initial;
  ensure(alias && name && ['yes', 'no'].includes(input.active), 'Indica un nombre, alias y disponibilidad.');
  const people = collaborators(registry);
  const existing = people.find((c) => match(c.alias, alias));
  if (existing) Object.assign(existing, { name, active: input.active === 'yes' });
  else {
    ensure(people.length < 100, 'El directorio admite hasta 100 personas.', 409);
    people.push({ alias, name, active: input.active === 'yes' });
  }
  const nextRegistry = { ...registry, collaborators: people, version: registry.version + 1 };
  ensure(Buffer.byteLength(JSON.stringify(nextRegistry)) < 295000, 'Capacidad del catálogo alcanzada.', 409);
  await store.manage({
    session,
    grant,
    registry,
    nextRegistry,
    event: { ...audit, action: 'work-collaborator', project: site.id, version: nextRegistry.version },
  });
  return { ok: true };
}

// Keep an existing assignment valid while its owner is paused. Every reassignment is a new notification.
export function recordAssignment(registry, prior, ticket, work) {
  if (match(prior || '', ticket.assignee)) {
    ticket.assignee = prior || '';
    return;
  }
  const person = collaborators(registry).find((c) => match(c.alias, ticket.assignee));
  ensure(!person || person.active, 'Ese responsable está en pausa. Elige otra persona.', 409);
  if (person) ticket.assignee = person.alias;
  delete work.assignmentId;
  delete work.assignmentAt;
  if (ticket.assignee && ticket.status !== 'done') {
    work.assignmentId = randomUUID();
    work.assignmentAt = new Date().toISOString();
    return work.assignmentId;
  }
}

const keyFor = (pk, sub) => ({ pk, sk: 'ASSIGNED#' + hash(pk + '#' + sub) });
const seenBy = (row, s) =>
  row && row.grantVersion === s.grantVersion && row.sub === s.sub && row.ttl > clock() ? row.seen : {};
export async function assignmentReader(store, pk, { session, me }) {
  const seen = seenBy(await store.get(keyFor(pk, session.sub)), session);
  return (ticket, w) => {
    const mine = w?.assignmentId && ticket.status !== 'done' && match(me, ticket.assignee);
    return {
      assignmentAt: mine ? w.assignmentAt : '',
      assignmentUnread: !!mine && seen?.[ticket.id] !== w.assignmentId,
    };
  };
}

export async function acknowledge(ctx, board, input, me) {
  const { session, grant, pk, window, registry, store, who } = ctx;
  exact(input, ['id', 'revision', 'workVersion']);
  const t = board.tickets.find((t) => t.id === input.id);
  const work = board.work?.[input.id];
  ensure(t && t.status !== 'done' && work?.assignmentId && match(me, t.assignee), denied, 403);
  ensure(board.ttl === window?.endsAt && board.ttl > clock(), denied, 410);
  ensure(
    input.revision === t.revision && input.workVersion === work.workVersion,
    'La asignación cambió. Actualiza la vista.',
    409,
  );
  await store.limit('ASSIGNMENT#' + hash(session.sub), 60);
  const key = keyFor(pk, session.sub);
  const prior = await store.get(key);
  const seen = { ...seenBy(prior, session), [input.id]: work.assignmentId };
  const item = {
    ...key,
    seen,
    sub: session.sub,
    grantVersion: session.grantVersion,
    version: randomUUID(),
    ttl: board.ttl,
  };
  await store.preferences({
    session,
    grant,
    pk,
    window,
    version: registry.version,
    boardVersion: board.version,
    changes: [{ key, prior: prior?.version, item }],
    event: {
      actor: who,
      action: 'work-ack',
      ticket: t.id,
      revision: t.revision,
      at: new Date().toISOString(),
      ttl: board.ttl,
    },
  });
  return { ok: true };
}
