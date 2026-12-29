import { ensure, exact } from './validation.mjs';

const changed = 'La ronda cambió. Pulsa Actualizar para revisar la versión vigente.';
const paused = 'La recepción de reportes está en pausa. Puedes seguir revisando tus solicitudes.';

function label(value, limit, optional = false) {
  ensure(
    typeof value === 'string' &&
      value.trim() === value &&
      value.length <= limit &&
      ((optional && !value) ||
        (/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._()+-]*$/u.test(value) &&
          !/[\p{L}]\.[\p{L}]|[a-f0-9]{24}|(?:\d[ .()-]*){9}/iu.test(value))),
    'Usa un nombre y una versión breves, sin enlaces, datos personales ni claves.',
  );
  return value;
}

// The board transaction is the concurrency boundary for phases, intake and decisions.
export function changeRound(current, input, at = new Date().toISOString()) {
  const { action, version } = input;
  const rounds = current.rounds ?? { version: 0, items: [] };
  let last = rounds.items.at(-1);
  ensure(version === rounds.version, changed, 409);
  if (action === 'open') {
    exact(input, ['action', 'version', 'name', 'release']);
    ensure(!last || last.phase === 'closed', changed, 409);
    ensure(rounds.items.length < 100, 'Se alcanzó el límite de rondas de este proyecto.', 409);
    last = {
      id: rounds.items.length + 1,
      name: label(input.name, 60),
      release: label(input.release, 30, true),
      phase: 'open',
      openedAt: at,
    };
    rounds.items.push(last);
  } else {
    exact(input, ['action', 'version', 'id']);
    ensure(['review', 'resume', 'close'].includes(action));
    ensure(
      last && last.id === input.id && last.phase === (action === 'review' ? 'open' : 'review'),
      changed,
      409,
    );
    if (action === 'close') {
      ensure(
        current.tickets.every(
          (t) =>
            t.roundId !== last.id || (t.status === 'done' && t.decisions?.at(-1)?.decision === 'approve'),
        ),
        'Falta la aprobación del cliente en uno o más reportes de esta ronda.',
        409,
      );
      last.closedAt = at;
      last.phase = 'closed';
    } else last.phase = action === 'review' ? 'review' : 'open';
  }
  rounds.version++;
  current.rounds = rounds;
  return { id: 'ROUND-' + last.id, revision: rounds.version, status: last.phase };
}

export function roundView(current, tickets, operator, manage) {
  const { version, items } = current.rounds ?? { version: 0, items: [] };
  const visible = new Set(tickets.map((t) => t.roundId));
  return {
    version,
    manage,
    items: items
      .filter((r) => operator || r === items.at(-1) || visible.has(r.id))
      .map(({ id, name, release, phase, openedAt, closedAt }) => ({
        id,
        name,
        release,
        phase,
        openedAt,
        ...(closedAt && { closedAt }),
      })),
  };
}

export function intakeRound(current, submitted) {
  const last = current.rounds?.items.at(-1);
  ensure(!last || last.phase === 'open', paused, 409);
  const id = last?.id ?? 0;
  ensure(submitted === id || (!last && submitted === undefined), changed, 409);
  return id;
}

export function writable(current, ticket) {
  if (!ticket?.roundId) return;
  const last = current.rounds?.items.at(-1);
  ensure(
    last?.id === ticket.roundId && last.phase !== 'closed',
    'La ronda está cerrada y es de solo lectura.',
    409,
  );
}
