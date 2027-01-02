import { randomUUID } from 'node:crypto';
import { ensure, exact, hash, denied } from './validation.mjs';
import { boardCapacity } from './work.mjs';
import { releaseDraft, eligibleDraft } from './release-draft.mjs';
import { releaseCopy } from './integrations/logs-of-change.mjs';

export const deliveryPaths = new Set(
  ['delivery-preview', 'delivery-prepare', 'delivery-copy', 'delivery-sync', 'delivery-cancel'].map(
    (name) => '/api/' + name,
  ),
);
const obsolete = 'La aprobación o la planificación cambió. Actualiza las entregas y revisa los folios.';
const duplicate = 'Algún folio ya pertenece a otra entrega. Actualiza el historial antes de continuar.';
const different = 'El destino o la entrega no coinciden con el historial del proyecto.';
const binding = (r) => hash(JSON.stringify([r.orgId, r.projectId, r.releaseId]));
const fingerprint = (c) => hash(JSON.stringify([c.title, c.summary, c.changes]));
const sameTarget = (a, b) => a.orgId === b.orgId && a.projectId === b.projectId;

export function reserved(board, ticket) {
  return (
    board.deliveries?.some((d) =>
      d.refs.some((ref) => ref.id === ticket.id && ref.revision === ticket.revision),
    ) ?? false
  );
}
function current(tickets, board, ref, checkWork = true) {
  const ticket = tickets.find((t) => t.id === ref.id);
  return (
    !!ticket &&
    eligibleDraft(ticket) &&
    ticket.revision === ref.revision &&
    (!checkWork || (board.work?.[ref.id]?.workVersion ?? 0) === ref.workVersion)
  );
}
// Only the human work view receives this projection. The reviewed copy is
// separate from its history and is discarded on the first successful link.
export function deliveryView(board, tickets, d) {
  const { id, title, createdAt, refs, receipt, history } = d;
  return {
    id,
    title,
    createdAt,
    refs,
    receipt,
    history,
    changed: !!receipt && d.digest !== receipt.digest,
    stale: !refs.every((ref) => current(tickets, board, ref, !receipt)),
  };
}

function selected(board, tickets, refs) {
  ensure(
    Array.isArray(refs) && refs.length && refs.length <= 30,
    'Selecciona de 1 a 30 cambios de un proyecto.',
  );
  const ids = new Set();
  for (const ref of refs) {
    exact(ref, ['id', 'revision', 'workVersion']);
    ensure(
      typeof ref.id === 'string' &&
        /^QA-\d{3}$/.test(ref.id) &&
        !ids.has(ref.id) &&
        Number.isSafeInteger(ref.revision) &&
        ref.revision > 0 &&
        Number.isSafeInteger(ref.workVersion) &&
        ref.workVersion >= 0,
    );
    ids.add(ref.id);
    ensure(current(tickets, board, ref), obsolete, 409);
    ensure(!reserved(board, ref), duplicate, 409);
  }
}
function reviewed(input) {
  ensure(
    input.reviewed === 'yes' && Array.isArray(input.changes) && input.changes.length === input.refs.length,
    'Revisa un cambio por cada folio seleccionado.',
  );
  try {
    const copy = { type: 'qa-draft-v1', ...releaseCopy(input) };
    ensure(JSON.stringify(copy).length <= 32000);
    return copy;
  } catch {
    ensure(
      false,
      'Revisa el título, el alcance y cada cambio. Evita datos privados, enlaces y líneas adicionales.',
    );
  }
}
function preview(board, tickets, site, refs) {
  const suggestions = refs.map((ref) => releaseDraft(ref, tickets, site, board));
  if (refs.length === 1) return suggestions[0];
  return {
    type: 'qa-draft-v1',
    title: 'Actualizaciones de la interfaz',
    summary: refs.length + ' cambios comprobados en pruebas y aprobados por el cliente.',
    changes: suggestions.map((copy) => copy.changes[0].slice(0, 500).trim()),
  };
}

function validateReceipt(r) {
  exact(r, ['orgId', 'projectId', 'releaseId', 'revision', 'version', 'status', 'digest', 'published']);
  for (const v of [r.orgId, r.projectId, r.releaseId])
    ensure(typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v) && !/^loc_/i.test(v));
  ensure(
    Number.isSafeInteger(r.revision) &&
      r.revision > 0 &&
      Number.isSafeInteger(r.version) &&
      r.version >= r.revision &&
      typeof r.digest === 'string' &&
      /^[a-f0-9]{64}$/.test(r.digest) &&
      ['draft', 'pending_review', 'changes_requested', 'accepted'].includes(r.status) &&
      [true, false, null].includes(r.published) &&
      (r.published !== true || r.status === 'accepted'),
  );
}

// An editor shares a last-observed status. It cannot approve, publish or
// modify any ticket, and never authorizes a subsequent operation.
function sync(board, d, r, at) {
  validateReceipt(r);
  const previous = d.receipt;
  if (!previous) {
    ensure(r.digest === d.digest, 'El texto guardado no coincide con el borrador revisado en QA.', 409);
    for (const other of board.deliveries)
      if (other.receipt) {
        ensure(sameTarget(r, other.receipt) && r.releaseId !== other.receipt.releaseId, different, 409);
      }
  } else {
    ensure(binding(previous) === binding(r), different, 409);
    ensure(
      r.version >= previous.version &&
        r.revision >= previous.revision &&
        (r.version !== previous.version ||
          (previous.revision === r.revision &&
            previous.status === r.status &&
            previous.digest === r.digest)) &&
        (r.revision !== previous.revision || previous.digest === r.digest) &&
        (previous.status !== 'accepted' || (r.status === 'accepted' && previous.revision === r.revision)),
      'El estado recibido está desactualizado o contradice el historial.',
      409,
    );
    // Missing publication access must not clear a previously confirmed status.
    if (r.revision === previous.revision && r.published === null) r.published = previous.published;
    if (previous.version === r.version && previous.published === r.published) return false;
  }
  const { status, revision, version, published } = r;
  d.history.push({ status, revision, version, published, at });
  d.receipt = r;
  delete d.copy;
  return true;
}

export async function deliveryAction(
  { store, session, grant, registry, site, window, who },
  board,
  tickets,
  action,
  input,
) {
  ensure(
    session.manager &&
      session.role === 'operator' &&
      !session.connector &&
      !session.portal &&
      !session.invitation &&
      site.enabled,
    denied,
    403,
  );
  await store.limit('DELIVERY#' + hash(session.sub), 45);
  const at = new Date().toISOString();
  let d, releaseClaim;
  if (action === 'delivery-preview' || action === 'delivery-prepare') {
    const { refs } = input;
    exact(
      input,
      action === 'delivery-preview' ? ['refs'] : ['refs', 'title', 'summary', 'changes', 'reviewed'],
    );
    selected(board, tickets, refs);
    if (action === 'delivery-preview') return { copy: preview(board, tickets, site, refs) };
    const copy = reviewed(input);
    d = {
      id: randomUUID(),
      title: copy.title,
      refs,
      createdAt: at,
      copy,
      digest: fingerprint(copy),
      receipt: null,
      history: [],
    };
    (board.deliveries ??= []).unshift(d);
  } else {
    exact(input, action === 'delivery-sync' ? ['id', 'receipt'] : ['id']);
    d = board.deliveries?.find((entry) => entry.id === input.id);
    ensure(d, 'La entrega no está disponible. Actualiza el historial.', 404);
    if (action === 'delivery-cancel') {
      ensure(!d.receipt, 'No puedes descartar una entrega vinculada.', 409);
      board.deliveries = board.deliveries.filter((entry) => entry !== d);
    } else {
      ensure(!deliveryView(board, tickets, d).stale, obsolete, 409);
      if (action === 'delivery-copy') {
        ensure(
          !d.receipt && d.copy && fingerprint(d.copy) === d.digest,
          'La entrega ya no está disponible para copiar.',
          409,
        );
        return { copy: d.copy };
      }
      ensure(action === 'delivery-sync', denied, 404);
      const first = !d.receipt;
      if (!sync(board, d, input.receipt, at)) return { delivery: deliveryView(board, tickets, d) };
      if (first) releaseClaim = binding(d.receipt);
    }
  }
  ensure(board.ttl > Math.floor(Date.now() / 1000) && board.ttl === window?.endsAt, denied, 410);
  boardCapacity(board);
  await store.save(
    board,
    session,
    grant,
    {
      actor: who,
      action,
      deliveryId: d.id,
      count: d.refs.length,
      at,
      ttl: board.ttl,
      ...(releaseClaim && { releaseClaim }),
    },
    registry.version,
  );
  return action === 'delivery-cancel' ? { ok: true } : { delivery: deliveryView(board, tickets, d) };
}
