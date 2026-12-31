import { ensure, exact, denied, hash } from './validation.mjs';

const seconds = () => Math.floor(Date.now() / 1000);
const keyFor = (pk, sub) => ({ pk, sk: 'TEAMREAD#' + hash(pk + '#' + sub) });

export async function personalIndex(store, pk, session) {
  const row = await store.get(keyFor(pk, session.sub));
  return row && row.ttl > seconds() && row.sub === session.sub && row.grantVersion === session.grantVersion
    ? row.revisions
    : {};
}

export function activityOf(t) {
  const last = t.decisions?.at(-1);
  if (t.status === 'done') return last?.decision === 'approve' ? 'approved' : 'done';
  if (t.status === 'awaiting') return 'approval';
  if (last?.decision === 'changes' && last.revision === t.revision - 1) return 'adjustments';
  const clarification = t.clarifications?.at(-1);
  if (clarification && !clarification.answer) return 'question';
  if (t.status === 'new') return clarification?.answer ? 'reply' : t.revision === 1 ? 'new' : 'updated';
  return ['doing', 'blocked', 'verify'].includes(t.status) ? t.status : 'updated';
}

export async function markTeam({ store, pk, session, grant, registry, window }, board, input) {
  exact(input, ['id', 'revision', 'read']);
  ensure(
    session.manager && session.role === 'operator' && !session.invitation && !session.portal,
    denied,
    403,
  );
  const { id, revision, read } = input;
  ensure(
    typeof id === 'string' &&
      /^QA-\d{3}$/.test(id) &&
      Number.isSafeInteger(revision) &&
      revision > 0 &&
      typeof read === 'boolean',
  );
  const t = board?.tickets.find((t) => t.id === id);
  ensure(t, denied, 404);
  ensure(t.revision === revision, 'El reporte cambió. Actualiza la bandeja.', 409);
  ensure(board.ttl > seconds() && board.ttl === window?.endsAt, denied, 410);
  const key = keyFor(pk, session.sub);
  await store.limit(key.sk, 60);
  const old = await store.get(key);
  const revisions =
    old && old.ttl > seconds() && old.sub === session.sub && old.grantVersion === session.grantVersion
      ? { ...old.revisions }
      : {};
  if (read) revisions[id] = revision;
  else delete revisions[id];
  const item = {
    ...key,
    revisions,
    sub: session.sub,
    grantVersion: session.grantVersion,
    version: crypto.randomUUID(),
    ttl: board.ttl,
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
      actor: hash(pk + '#' + session.sub),
      action: read ? 'team-read' : 'team-unread',
      ticket: id,
      revision,
      at: new Date().toISOString(),
      ttl: board.ttl,
      ...(session.connector && { provider: session.connector.provider }),
    },
  });
  return { ok: true };
}
