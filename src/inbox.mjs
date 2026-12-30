import { ensure, exact, denied } from './validation.mjs';

const now = () => Math.floor(Date.now() / 1000);
const keyFor = (pk, binding) => ({ pk, sk: 'INBOX#' + binding });

// Each mailbox binding sees only its own latest ticket revisions. A new grant
// starts fresh. No text, address or image is copied to the read index.
export async function readIndex(store, pk, link) {
  const item = await store.get(keyFor(pk, link.binding));
  return item?.ttl > now() && item.sub === link.sub && item.grantVersion === link.grantVersion
    ? item.revisions
    : {};
}

export async function markRead({ store, pk, session, grant, registry, window, who }, board, input) {
  exact(input, ['id', 'revision', 'read']);
  ensure(session.portal?.binding && session.role === 'reporter' && !session.manager, denied, 403);
  const { id, revision, read } = input;
  ensure(
    typeof id === 'string' &&
      /^QA-\d{3}$/.test(id) &&
      Number.isSafeInteger(revision) &&
      typeof read === 'boolean',
  );
  const ticket = board.tickets.find((t) => t.id === id);
  ensure(ticket && board.owners[id] === who, denied, 404);
  ensure(ticket.revision === revision, 'Este reporte cambió. Actualiza tus notificaciones.', 409);
  await store.limit('INBOX#' + who, 60);
  const key = keyFor(pk, session.portal.binding);
  const old = await store.get(key);
  const ttl = Math.min(session.portal.ttl, board.ttl);
  ensure(ttl > now() && window?.endsAt === board.ttl, denied, 410);
  const revisions = {
    ...(old?.sub === session.sub && old.grantVersion === session.grantVersion ? old.revisions : {}),
  };
  if (read) revisions[id] = revision;
  else delete revisions[id];
  const item = {
    ...key,
    revisions,
    sub: session.sub,
    grantVersion: session.grantVersion,
    version: crypto.randomUUID(),
    ttl,
  };
  await store.preferences({
    session,
    grant,
    pk,
    window,
    version: registry.version,
    boardVersion: board.version,
    changes: [{ key, prior: old?.version, item }],
    event: {
      actor: who,
      action: read ? 'inbox-read' : 'inbox-unread',
      ticket: id,
      revision,
      at: new Date().toISOString(),
      ttl,
    },
  });
  return { ok: true };
}
