import { randomUUID } from 'node:crypto';
import { ensure, exact, denied, hash } from './validation.mjs';
import { actionable, boardCapacity, workFields, workRepos } from './work.mjs';

const conflict = 'La tarea o ejecución cambió. Actualiza el tablero antes de continuar.';
const targetFields = ['id', 'revision', 'workVersion'];
const runFields = [...targetFields, 'executionId', 'sequence'];
const counters = ['passed', 'failed', 'skipped'];
export const executionCountLimit = 100000;
export const executionStatuses = ['running', 'testing', 'review', 'blocked'];
// A closed vocabulary prevents reports from becoming a channel for prompts,
// stack traces, URLs, credentials or personal data.
const summaries = {
  reproduced: 'Se reprodujo el problema.',
  cause_found: 'Se identificó la causa.',
  changes_prepared: 'Cambios preparados para revisión.',
  tests_run: 'Se ejecutaron pruebas.',
  test_failure: 'Se detectaron fallos en las pruebas.',
  needs_context: 'Falta confirmar el alcance con el equipo.',
  needs_access: 'Se requiere acceso al entorno de trabajo.',
  needs_review: 'Se solicita revisión del equipo.',
};
export const executionSummaries = Object.keys(summaries);

function current({ site, registry, window }, board, input) {
  ensure(site.enabled === true, denied, 403);
  ensure(board.ttl > Math.floor(Date.now() / 1000) && board.ttl === window?.endsAt, denied, 410);
  ensure(typeof input.id === 'string' && /^QA-\d{3}$/.test(input.id));
  const tickets = board.tickets.filter((t) => t.id === input.id);
  ensure(tickets.length === 1, denied, 404);
  const [ticket] = tickets;
  const plan = workFields(board, ticket, workRepos(registry, site.id));
  ensure(plan.revision === input.revision && plan.workVersion === input.workVersion, conflict, 409);
  return { ticket, plan, run: !plan.execution?.stale && board.executions?.[ticket.id] };
}

const active = (run) => ['running', 'testing'].includes(run.status);
function next(run, patch) {
  const at = new Date().toISOString();
  const event = { ...patch, sequence: run.sequence + 1, at };
  return {
    ...run,
    ...patch,
    sequence: event.sequence,
    updatedAt: at,
    history: [...run.history.slice(-7), event],
  };
}

async function save({ store, session, grant, registry, who }, board, ticket, run, action) {
  await store.limit('EXECUTION#' + hash(session.sub), 45);
  (board.executions ??= {})[ticket.id] = run;
  boardCapacity(board);
  const { revision, workVersion, executionId, sequence, status, passed, failed, skipped, updatedAt } = run;
  await store.save(
    board,
    session,
    grant,
    {
      actor: session.connector ? hash(session.sub) : who,
      action,
      ticket: ticket.id,
      revision,
      workVersion,
      executionId,
      sequence,
      assistant: run.assistant,
      assistantMode: run.assistantMode,
      status,
      passed,
      failed,
      skipped,
      at: updatedAt,
      ttl: board.ttl,
    },
    registry.version,
  );
}

// The authenticated connection owns the run, independent of access token rotation.
// Reconnecting as the same provider or a different manager cannot adopt it.
export async function recordExecution(ctx, board, input, start) {
  const { session, site, canExecute } = ctx;
  const connector = session.connector;
  ensure(
    canExecute === true &&
      session.sk === 'ACCESS' &&
      session.manager === true &&
      session.role === 'operator' &&
      session.allowed.includes('qa.manage') &&
      connector?.pk === 'CONNECT#' + hash(session.sub) &&
      connector.sk === connector.provider &&
      typeof connector.version === 'string' &&
      connector.version.length > 0,
    denied,
    403,
  );
  exact(
    input,
    start
      ? targetFields
      : [...runFields, 'status', ...counters, ...(Object.hasOwn(input, 'summary') ? ['summary'] : [])],
  );
  const { plan, ticket, run } = current(ctx, board, input);
  const { revision, workVersion, assistant, assistantMode } = plan;
  ensure(assistant && assistant === connector.sk, denied, 403);
  ensure(
    actionable(site, {
      ...plan,
      status: ticket.status,
      waiting: ticket.clarifications?.some((pair) => !pair.answer) ?? false,
    }),
    conflict,
    409,
  );
  const owner = hash(JSON.stringify([connector.pk, connector.sk, connector.version]));
  if (run) ensure(run.owner === owner, conflict, 409);
  if (start) {
    // A terminal run cannot be restarted by replaying a claim. Saving a new
    // plan or changing the ticket revision creates a fresh assignment.
    if (run) {
      ensure(active(run), conflict, 409);
      return plan.execution;
    }
    const fresh = next(
      {
        executionId: randomUUID(),
        sequence: 0,
        owner,
        assistant,
        assistantMode,
        revision,
        workVersion,
        history: [],
      },
      { status: 'running', passed: 0, failed: 0, skipped: 0, summary: '' },
    );
    fresh.startedAt = fresh.updatedAt;
    await save(ctx, board, ticket, fresh, 'execution-start');
  } else {
    const { executionId, sequence, status, passed, failed, skipped, summary } = input;
    ensure(run && run.executionId === executionId, conflict, 409);
    ensure(Number.isSafeInteger(sequence) && sequence > 0 && executionStatuses.includes(status));
    ensure(
      counters.every(
        (k) => Number.isSafeInteger(input[k]) && input[k] >= 0 && input[k] <= executionCountLimit,
      ),
    );
    ensure(summary === undefined || executionSummaries.includes(summary));
    ensure(summary !== 'test_failure' || failed > 0);
    ensure(summary !== 'tests_run' || passed + failed > 0);
    ensure(status !== 'review' || (failed === 0 && (assistantMode !== 'implement' || passed > 0)));
    const patch = { status, passed, failed, skipped, summary: summaries[summary] ?? '' };
    // Only the immediately preceding, identical report is a safe retry.
    if (sequence === run.sequence - 1 && Object.keys(patch).every((k) => patch[k] === run[k]))
      return plan.execution;
    ensure(sequence === run.sequence && active(run), conflict, 409);
    await save(ctx, board, ticket, next(run, patch), 'execution-report');
  }
  return workFields(board, ticket, workRepos(ctx.registry, site.id)).execution;
}

export async function cancelExecution(ctx, board, input) {
  exact(input, runFields);
  const { session } = ctx;
  ensure(
    session.manager === true &&
      session.role === 'operator' &&
      !session.connector &&
      !session.invitation &&
      !session.portal,
    denied,
    403,
  );
  const { ticket, run } = current(ctx, board, input);
  ensure(run && run.executionId === input.executionId, conflict, 409);
  if (run.status === 'cancelled' && input.sequence === run.sequence - 1) return { ok: true };
  ensure(input.sequence === run.sequence && active(run), conflict, 409);
  const { passed, failed, skipped } = run;
  const cancelled = next(run, {
    status: 'cancelled',
    passed,
    failed,
    skipped,
    summary: 'Cancelada por el equipo.',
  });
  await save(ctx, board, ticket, cancelled, 'execution-cancel');
  return { ok: true };
}
