import { ensure, exact, denied, hash } from './validation.mjs';
import { recordAssignment } from './directory.mjs';
import { appState } from './integrations/github-app.mjs';
import { issueWithPull } from './integrations/github-discovery.mjs';
import { deploymentView, installedPull } from './integrations/github-deployment.mjs';
import { assigneeOf } from './board.mjs';
import { githubRef, githubState, reposOf } from './integrations/github.mjs';

const central = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
export function workIdentity(session, timestamp) {
  // Long numeric runs also match the board's phone-number guard. Keep that guard intact.
  const tag = hash('work#' + session.sub).slice(0, 12);
  const alias = 'equipo-' + tag.slice(0, 6) + 'x' + tag.slice(6);
  const me = session.permanent && !/(?:\d-*){10}/.test(session.username) ? session.username : alias;
  return {
    me,
    today: central.format(timestamp * 1000),
  };
}

export function workRepos(registry, id) {
  const list = registry.workRepos;
  if (!list || !Object.hasOwn(list, id)) return [];
  const repos = list[id];
  ensure(Array.isArray(repos) && repos.every((r) => typeof r === 'string' && !r.includes(',')), denied, 503);
  return reposOf(repos.join(','));
}

const conflict = 'Otra persona actualizó esta tarea. Actualiza la vista antes de volver a guardar.';
export const workAssistants = Object.freeze(['Claude', 'ChatGPT', 'Gemini', 'Gemini CLI']);
const assistantModes = ['investigate', 'implement', 'review'];

// The routing choice lives in the manager's plan. It grants no connection or permission.
export function assistantFields({ assistant, assistantMode }) {
  if (assistant === undefined && assistantMode === undefined) return {};
  ensure(workAssistants.includes(assistant) && assistantModes.includes(assistantMode), denied, 503);
  return { assistant, assistantMode };
}

export function actionable(p, t) {
  return (
    p.enabled === true &&
    ['new', 'doing'].includes(t.status) &&
    t.waiting === false &&
    !t.issuePending &&
    !['open', 'merged'].includes(t.prState)
  );
}

function assignAssistant(site, ticket, prior, w, input) {
  const { assistant, assistantMode } = input;
  if (assistant === '' && assistantMode === '') {
    delete w.assistant;
    delete w.assistantMode;
    return;
  }
  ensure(
    workAssistants.includes(assistant) && assistantModes.includes(assistantMode),
    'Selecciona un asistente y el tipo de tarea.',
  );
  if (prior.assistant === assistant && prior.assistantMode === assistantMode) return;
  ensure(
    actionable(site, {
      ...prior,
      status: ticket.status,
      waiting: ticket.clarifications?.some((pair) => !pair.answer) ?? false,
    }),
    'Solo puedes asignar una IA a tareas disponibles en Para implementar.',
    409,
  );
  Object.assign(w, { assistant, assistantMode });
}

function dueDate(value) {
  if (value === '') return '';
  ensure(
    typeof value === 'string' &&
      /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value,
    'Indica una fecha de compromiso válida.',
  );
  return value;
}
function priorityOf(value) {
  ensure(['', 'high', 'medium', 'low'].includes(value), 'Elige una prioridad de la lista.');
  return value;
}

// Derived technical progress can move backwards on a reopen. Never infer a
// customer decision, deployment or sign-off from a GitHub change.
export function developmentState({ issue, pr, issueState, prState }) {
  if (pr && prState === 'merged') return 'validation';
  if (pr && prState === 'closed') return 'attention';
  if (pr && prState === 'open') return 'review';
  if (pr && prState === 'draft') return 'development';
  if (issue && issueState === 'closed') return 'attention';
  if (issue && issueState === 'open') return 'todo';
  return '';
}

// Planning fields live alongside the private board, never inside its client-facing ticket projection.
function executionFields(run, ticket, work) {
  if (!run) return {};
  // The connector fingerprint is a write lock and must stay out of all projections.
  const snapshot = ({ sequence, status, passed, failed, skipped, summary }) => ({
    sequence,
    status,
    passed,
    failed,
    skipped,
    summary,
  });
  const { executionId, revision, workVersion, assistant, assistantMode, startedAt, updatedAt } = run;
  return {
    execution: {
      executionId,
      revision,
      workVersion,
      assistant,
      assistantMode,
      startedAt,
      updatedAt,
      ...snapshot(run),
      stale:
        revision !== ticket.revision ||
        workVersion !== work.workVersion ||
        assistant !== work.assistant ||
        assistantMode !== work.assistantMode,
      history: run.history.map((event) => ({ ...snapshot(event), at: event.at })),
    },
  };
}

export function workFields(board, ticket, repos) {
  const w = board.work?.[ticket.id] ?? {};
  const issue = githubRef(w.issue ?? '', 'issue', repos),
    pr = githubRef(w.pr ?? '', 'pr', repos);
  const { issueState = '', prState = '', checkedAt = '', workVersion = 0 } = w;
  const deployment = pr && prState === 'merged' && deploymentView(w.deployment);
  ensure(
    Number.isSafeInteger(workVersion) &&
      workVersion >= 0 &&
      Number.isSafeInteger(ticket.revision) &&
      ticket.revision > 0,
    denied,
    503,
  );
  ensure(
    ['', 'open', 'closed'].includes(issueState) &&
      ['', 'open', 'closed', 'draft', 'merged'].includes(prState),
    denied,
    503,
  );
  ensure(
    checkedAt === '' ||
      (typeof checkedAt === 'string' &&
        Number.isFinite(Date.parse(checkedAt)) &&
        new Date(checkedAt).toISOString() === checkedAt),
    denied,
    503,
  );
  return {
    revision: ticket.revision,
    workVersion,
    ...assistantFields(w),
    ...executionFields(board.executions?.[ticket.id], ticket, w),
    assignee: assigneeOf(ticket.assignee ?? ''),
    due: dueDate(w.due ?? ''),
    priority: priorityOf(w.priority ?? ''),
    issue,
    pr,
    issueState,
    prState,
    checkedAt,
    ...(deployment && { deployment }),
    ...(w.issuePending && { issuePending: true, issuePendingRepo: w.issuePending.repo }),
    ...(issue && !pr && w.prAuto === false && { prSuppressed: true }),
    ...(pr && w.prAuto === true && { prAuto: true }),
    ...((issue || pr) && { developmentState: developmentState({ issue, pr, issueState, prState }) }),
  };
}

// A fresh board version and registry version are checked together when detaching a repository.
export async function configureRepos({ store, session, grant, registry, pk, site, input, audit }) {
  exact(input, ['registryVersion', 'repos']);
  ensure(
    input.registryVersion === registry.version,
    'Se actualizó el catálogo de proyectos. Actualiza la vista.',
    409,
  );
  const repos = reposOf(input.repos);
  let repoBoard;
  const names = repos.map((repo) => repo.toLowerCase());
  if (workRepos(registry, site.id).some((r) => !names.includes(r.toLowerCase()))) {
    const board = await store.get({ pk, sk: 'BOARD' });
    repoBoard = { pk, version: board?.version ?? 0 };
    if (board?.ttl > Math.floor(Date.now() / 1000)) {
      for (const w of Object.values(board.work ?? {})) {
        ensure(
          !w.issuePending || names.includes(w.issuePending.repo.toLowerCase()),
          'Resuelve la publicación pendiente antes de quitar el repositorio.',
          409,
        );
        for (const type of ['issue', 'pr'])
          if (w[type]) {
            ensure(
              names.some((repo) => w[type].toLowerCase().startsWith('https://github.com/' + repo + '/')),
              'Hay tareas vinculadas a ese repositorio. Quita sus enlaces primero.',
              409,
            );
          }
      }
    }
  }
  const workReposMap = { ...registry.workRepos, [site.id]: repos };
  if (!repos.length) delete workReposMap[site.id];
  const nextRegistry = { ...registry, workRepos: workReposMap, version: registry.version + 1 };
  if (registry.github?.installed) {
    const linked = new Set(
      registry.projects.flatMap((p) => workReposMap[p.id] ?? []).map((repo) => repo.toLowerCase()),
    );
    nextRegistry.github = {
      ...registry.github,
      installed: registry.github.installed.filter((repo) => linked.has(repo.toLowerCase())),
      ...(registry.github.writable && {
        writable: registry.github.writable.filter((repo) => linked.has(repo.toLowerCase())),
      }),
    };
  }
  ensure(Buffer.byteLength(JSON.stringify(nextRegistry)) < 295000, 'Capacidad del catálogo alcanzada.', 409);
  await store.manage({
    session,
    grant,
    registry,
    nextRegistry,
    repoBoard,
    event: { ...audit, action: 'work-repo', project: site.id, version: nextRegistry.version },
  });
  return { ok: true };
}

// Leave room for the API Gateway proxy envelope, including escaped JSON.
export function fitWorkResponse(projects, entry) {
  let remaining = 5_500_000;
  const ordered = [...projects].sort((a, b) => Number(b.id === entry) - Number(a.id === entry));
  for (const row of ordered) {
    const bytes = Buffer.byteLength(JSON.stringify(JSON.stringify(row)));
    if (bytes > remaining && (row.tickets.length || row.deliveries?.length)) {
      row.deferred = true;
      row.unreadable = true;
      row.tickets = [];
      delete row.deliveries;
      row.clients = row.round = null;
    } else remaining -= bytes;
  }
}

export function boardCapacity(current) {
  // Reserve the maximum encoded decision for each outstanding proposal.
  ensure(
    Buffer.byteLength(JSON.stringify(current)) +
      current.tickets.filter((t) => t.status === 'awaiting').length * 1800 <
      330000,
    'Límite del piloto alcanzado. Contacta al equipo.',
    409,
  );
}

export async function changeWork(
  { store, session, grant, registry, site, window, who, auth, getGitHub },
  board,
  input,
  sync,
  githubFetch,
) {
  const target = ['id', 'revision', 'workVersion'];
  const route = Object.hasOwn(input, 'assistant');
  const plan = [...target, 'assignee', 'priority', 'due', 'issue', 'pr'];
  if (route) plan.push('assistant', 'assistantMode');
  exact(input, sync ? target : plan);
  ensure(typeof input.id === 'string' && /^QA-\d{3}$/.test(input.id), denied, 404);
  const ticket = board.tickets.find((t) => t.id === input.id);
  ensure(ticket, 'No se encontró la tarea.', 404);
  ensure(board.ttl > Math.floor(Date.now() / 1000) && board.ttl === window?.endsAt, denied, 410);
  const repos = workRepos(registry, site.id);
  const prior = workFields(board, ticket, repos);
  ensure(prior.revision === input.revision && prior.workVersion === input.workVersion, conflict, 409);
  const {
    revision,
    assignee,
    workVersion,
    priority,
    due,
    issue: priorIssue,
    pr: priorPr,
    issueState,
    prState,
    checkedAt,
  } = prior;
  const w = {
    ...board.work?.[ticket.id],
    workVersion,
    priority,
    due,
    issue: priorIssue,
    pr: priorPr,
    issueState,
    prState,
    checkedAt,
  };
  if (w.issuePending) {
    ensure(
      !sync &&
        session.permanent &&
        typeof input.issue === 'string' &&
        Date.now() - w.issuePending.at >= 30000 &&
        input.issue
          .toLowerCase()
          .startsWith('https://github.com/' + w.issuePending.repo.toLowerCase() + '/issues/'),
      'Publicación pendiente. Revisa el repositorio y vincula el Issue creado o confirma que no existe.',
      409,
    );
    delete w.issuePending;
  }
  await store.limit('WORK#' + hash(session.sub), 30);
  if (sync) {
    ensure(w.issue || w.pr, 'Vincula primero un Issue o Pull Request.');
    await store.limit('WORK-GITHUB#' + hash(session.sub), 10);
    delete w.deployment;
    const lookup = async (type) => {
      if (!w[type]) return '';
      const authenticated = registry.github?.installed?.some((repo) =>
        w[type].toLowerCase().startsWith('https://github.com/' + repo.toLowerCase() + '/'),
      );
      if (!authenticated) return githubState(w[type], type, repos, githubFetch);
      const app = await getGitHub();
      if (type === 'pr') {
        const result = await installedPull(w.pr, repos, app, githubFetch);
        if (result.deployment) w.deployment = result.deployment;
        return result.prState;
      }
      return appState(w[type], type, repos, app, githubFetch);
    };
    if (
      w.issue &&
      !w.pr &&
      w.prAuto !== false &&
      registry.github?.installed?.some((r) =>
        w.issue.toLowerCase().startsWith('https://github.com/' + r.toLowerCase() + '/'),
      )
    ) {
      const state = await issueWithPull(w.issue, repos, await getGitHub(), githubFetch);
      w.issueState = state.issueState;
      if (state.pr) Object.assign(w, { pr: state.pr, prState: state.prState, prAuto: true });
      if (state.deployment) w.deployment = state.deployment;
    } else {
      [w.issueState, w.prState] = await Promise.all(['issue', 'pr'].map(lookup));
    }
    delete w.githubPoll;
    w.checkedAt = new Date().toISOString();
    if (session.permanent) ensure((await auth.current(session.username)) === session.sub, denied, 403);
  } else {
    if (route) assignAssistant(site, ticket, prior, w, input);
    ticket.assignee = assigneeOf(input.assignee);
    ensure(
      ticket.assignee || !['awaiting', 'done'].includes(ticket.status),
      'Mantén un responsable para el trabajo entregado.',
    );
    recordAssignment(registry, assignee, ticket, w);
    w.priority = priorityOf(input.priority);
    w.due = dueDate(input.due);
    const issue = githubRef(input.issue, 'issue', repos),
      pr = githubRef(input.pr, 'pr', repos);
    if (issue !== w.issue || pr !== w.pr) {
      if (issue !== w.issue) {
        ensure(!(w.prAuto === true && w.pr && pr === w.pr), 'Quita el PR detectado al cambiar el Issue.');
        delete w.prAuto;
      } else if (pr !== w.pr) w.prAuto = false;
      delete w.deployment;
      delete w.githubPoll;
      Object.assign(w, { issue, pr, issueState: '', prState: '', checkedAt: '' });
    }
  }
  w.workVersion++;
  (board.work ??= {})[ticket.id] = w;
  boardCapacity(board);
  await store.save(
    board,
    session,
    grant,
    {
      actor: who,
      action: sync ? 'work-sync' : 'work-save',
      ticket: ticket.id,
      revision,
      workVersion: w.workVersion,
      status: ticket.status,
      at: new Date().toISOString(),
      ttl: board.ttl,
    },
    registry.version,
  );
  return { ok: true };
}
