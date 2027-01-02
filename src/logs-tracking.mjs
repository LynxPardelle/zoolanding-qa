import { Board } from './board.mjs';
import { permanentAdmin } from './administrator.mjs';
import { REGISTRY, compiled, rootPk } from './landings.mjs';
import { deliveryView, sync, validateReceipt } from './deliveries.mjs';
import { boardCapacity } from './work.mjs';
import { ensure, denied, exact, hash, parseBody, Refusal } from './validation.mjs';

const now = () => Math.floor(Date.now() / 1000);
const scope = ['orgId', 'projectId', 'releaseId'];
function parse(raw) {
  const message = parseBody(raw, 2048, 'publication');
  const { kind, ...data } = message;
  if (kind === 'release') {
    ensure(!Object.hasOwn(data, 'published'));
    validateReceipt({ ...data, published: null });
  } else {
    ensure(kind === 'publication');
    exact(data, [...scope, 'revision', 'publicationVersion', 'published']);
    ensure(
      Number.isSafeInteger(data.revision) &&
        data.revision > 0 &&
        typeof data.published === 'boolean' &&
        Number.isSafeInteger(data.publicationVersion) &&
        data.publicationVersion >= (data.published ? 1 : 0),
    );
  }
  return { kind, data };
}

// Publications have their own version counter. A notice may race ahead of
// acceptance. Keep it private until its exact revision can be shown.
function applyNotice(board, d, kind, data, at) {
  const w = d.watch,
    r = d.receipt;
  ensure(
    scope.every((k) => data[k] === r[k]),
    denied,
    403,
  );
  if (kind === 'release') {
    if (data.version < r.version) return false;
    const notice = w.notice;
    const published =
      notice &&
      notice.revision === data.revision &&
      data.status === 'accepted' &&
      (r.status !== 'accepted' || r.revision !== data.revision)
        ? notice.published
        : null;
    const changed = sync(board, d, { ...data, published }, at, true);
    if (!changed && w.releaseAt) return false;
    w.releaseAt = at;
  } else {
    const { revision, publicationVersion: version, published } = data;
    if (revision < r.revision || version < w.notice?.version) return false;
    if (w.notice?.version === version) {
      ensure(w.notice.revision === revision && w.notice.published === published, denied, 409);
      // A manual refresh may have observed acceptance before the release hook.
      if (r.revision !== revision || r.status !== 'accepted' || r.published === published) return false;
      // A duplicate notice must not undo a newer manual observation.
      if (r.published !== null) return false;
    }
    ensure(!w.notice || revision >= w.notice.revision, denied, 409);
    w.notice = { revision, version, published };
    w.publicationAt = at;
    if (revision === r.revision && (r.status === 'accepted' || !published))
      sync(board, d, { ...r, published }, at, true);
  }
  return true;
}

async function receive({ store, auth }, digest, { kind, data }) {
  const row = await store.get({ pk: 'LOC-WATCH#' + digest, sk: 'HOOK' });
  ensure(
    row?.watch === kind &&
      row.manager === true &&
      row.role === 'operator' &&
      row.grantVersion &&
      row.ttl > now(),
    denied,
    403,
  );
  const grant = { pk: rootPk, sk: 'MEMBER#' + row.sub };
  const [member, registry] = await Promise.all([store.get(grant), store.get(REGISTRY)]);
  ensure(
    member?.active === true &&
      member.role === 'operator' &&
      !member.webOnly &&
      member.manageLandings === true &&
      member.grantVersion === row.grantVersion,
    denied,
    403,
  );
  if (row.permanent)
    ensure(
      permanentAdmin(member, 'testing', row.sub, row.username) &&
        (await auth.current(row.username)) === row.sub,
      denied,
      403,
    );
  else
    ensure(
      !Object.hasOwn(member, 'permanent') && Number.isSafeInteger(member.ttl) && member.ttl > now(),
      denied,
      403,
    );
  const site = registry?.projects.find((p) => p.id === row.project);
  ensure(site && registry.version !== undefined, denied, 403);
  // A pause is temporary. The source discards credentials on a permanent denial.
  ensure(site.enabled, denied, 409);
  const { pk, pages } = compiled(site);
  ensure(pk === row.boardPk, denied, 403);
  const [board, window] = await Promise.all([
    store.get({ pk, sk: 'BOARD' }),
    store.get({ pk, sk: 'PILOT_WINDOW' }),
  ]);
  ensure(board?.ttl > now() && board.ttl === window?.endsAt, denied, 410);
  const d = board.deliveries?.find((item) => item.id === row.deliveryId);
  ensure(d?.receipt && d.watch?.[kind] === digest && d.watch.expiresAt === row.ttl, denied, 403);
  const tickets = new Board(pages, board.tickets, board.lastTicket).list(true);
  ensure(!deliveryView(board, tickets, d).stale, denied, 409);
  const at = new Date().toISOString();
  if (!applyNotice(board, d, kind, data, at)) return;
  boardCapacity(board);
  await store.save(
    board,
    row,
    grant,
    {
      action: 'delivery-hook',
      deliveryId: d.id,
      actor: hash('logs-of-change#' + row.sub),
      kind,
      at,
      ttl: board.ttl,
    },
    registry.version,
  );
}

export async function logsWebhook(deps, e) {
  try {
    const h = e.headers ?? {};
    ensure(deps.stage === 'testing' && e.requestContext?.http?.method === 'POST', denied, 404);
    ensure(
      !e.isBase64Encoded &&
        !e.rawQueryString &&
        !e.cookies?.length &&
        !h.origin &&
        !h.cookie &&
        !h.authorization &&
        !h['sec-fetch-site'] &&
        /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h['content-type'] ?? ''),
      denied,
      400,
    );
    const key = h['x-qa-watch'];
    ensure(typeof key === 'string' && /^[a-f0-9]{64}$/.test(key), denied, 403);
    const event = parse(e.body);
    await deps.store.limit('LOC-HOOK#' + hash(e.requestContext.http.sourceIp ?? ''), 60);
    const digest = hash(key);
    try {
      await receive(deps, digest, event);
    } catch (e) {
      if (e.name !== 'TransactionCanceledException') throw e;
      await receive(deps, digest, event);
    }
    return 200;
  } catch (err) {
    return err instanceof Refusal ? err.status : 503;
  }
}
