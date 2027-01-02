// Stateless JSON-RPC over Streamable HTTP. The caller verifies the audience,
// grant, scopes, HTTP method, origin and media types before invoking this module.
import { visit } from 'jsonc-parser';
import { githubReference } from './github.mjs';
import { actionable, assistantFields, workAssistants } from '../work.mjs';
import { executionStatuses, executionSummaries, executionCountLimit } from '../executions.mjs';

const modern = '2026-07-28';
const legacy = ['2025-11-25', '2025-06-18', '2025-03-26'];
const supported = [modern, ...legacy];
const serverInfo = { name: 'zooberiah-qa', version: '1.0.0', title: 'ZooBeriah QA · Equipo' };
const capabilities = { tools: {} };
const instructions =
  'Consulta pendientes por proyecto y folio. Usa qa_list_implementation para priorizar y qa_get_work_context para comprobar la revisión y el plan. Pide el objetivo y los criterios al equipo. No infieras contenido privado, despliegues ni aprobaciones. El equipo confirma los cambios de estado en el tablero.';
const statuses = ['new', 'doing', 'blocked', 'verify', 'awaiting', 'done'];
const impacts = ['high', 'medium', 'low'];
const activities = [
  'new',
  'reply',
  'adjustments',
  'approved',
  'question',
  'approval',
  'blocked',
  'doing',
  'verify',
  'done',
  'updated',
];
const moves = {
  new: ['doing', 'blocked'],
  doing: ['verify', 'blocked'],
  blocked: ['doing'],
  verify: ['doing', 'blocked'],
};
const project = { type: 'string', pattern: '^[a-z][a-z0-9-]{0,49}$' };
const id = { type: 'string', pattern: '^QA-[0-9]{3}$' };
const revision = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const workVersion = { ...revision, minimum: 0 };
const executionId = {
  type: 'string',
  pattern: '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$',
};
const count = { type: 'integer', minimum: 0, maximum: executionCountLimit };
const target = { project, id, revision, workVersion };
const report = {
  ...target,
  executionId,
  sequence: revision,
  status: { type: 'string', enum: executionStatuses },
  passed: count,
  failed: count,
  skipped: count,
};
const read = { type: 'boolean' };
const page = {
  offset: {
    type: 'integer',
    minimum: 0,
    maximum: 10000,
    description: 'Usa nextOffset de la página anterior.',
  },
  limit: { type: 'integer', minimum: 1, maximum: 25, description: 'Hasta 25 resultados. Por defecto, 12.' },
};
const tools = [
  {
    name: 'qa_list_projects',
    description:
      'Lista los proyectos autorizados, incluso en pausa o sin tareas, con totales de reportes, pendientes y avisos sin leer. Los recuentos nulos indican datos no disponibles.',
    properties: page,
  },
  {
    name: 'qa_list_tickets',
    description:
      'Consulta tareas por prioridad y actividad sin texto privado. Distingue folios repetidos por proyecto. Por defecto busca pendientes, o todos los estados si filtras por folio, lectura o actividad. Si partial es verdadero faltan datos.',
    properties: {
      project,
      id,
      status: { type: 'string', enum: ['all', 'pending', ...statuses] },
      impact: { type: 'string', enum: impacts },
      activity: { type: 'string', enum: activities },
      read,
      ...page,
    },
  },
  {
    name: 'qa_get_work_context',
    description:
      'Consulta una tarea por proyecto y folio. Para validar la vigencia de una tarea, incluye juntos revision y workVersion. Devuelve prioridad, fecha, referencias por posición y despliegue registrado. No consulta GitHub en vivo ni ejecuta cambios.',
    properties: { project, id, revision, workVersion },
    required: ['project', 'id'],
  },
  {
    name: 'qa_list_implementation',
    description:
      'Bandeja de implementación por prioridad y fecha. Usa assistant current para las tareas de este asistente y assignment mine para las de tu cuenta. Consulta assistantMode. Investigar o revisar no implica editar. Revalida la tarea con qa_get_work_context y pide al equipo objetivo, criterios y autorización. Si partial es verdadero faltan datos.',
    properties: {
      project,
      assignment: { type: 'string', enum: ['all', 'mine', 'unassigned'] },
      assistant: { type: 'string', enum: ['current', 'unassigned', ...workAssistants] },
      priority: { type: 'string', enum: [...impacts, 'none'] },
      ...page,
    },
  },
  {
    name: 'qa_mark_read',
    description:
      'Marca como leída o sin leer una notificación de la cuenta vinculada solo si sigue vigente esa revisión. No cambia el estado del reporte.',
    properties: { project, id, revision, read },
    manage: true,
    mutation: true,
  },
  {
    name: 'qa_prepare_status',
    description:
      'Genera un enlace para revisar un cambio de estado en el tablero. El usuario deberá abrirlo y confirmar. Esta herramienta no guarda cambios ni envía avisos.',
    properties: { project, id, revision, status: { type: 'string', enum: ['doing', 'blocked', 'verify'] } },
    manage: true,
  },
  {
    name: 'qa_start_execution',
    description:
      'Registra el inicio de la tarea asignada a este asistente. Antes confirma el objetivo y los permisos con el equipo y revalida revision y workVersion con qa_get_work_context. Devuelve executionId y sequence. Una ejecución terminada requiere otro plan o revisión. No ejecuta código ni cambia el reporte.',
    properties: target,
    manage: true,
    mutation: true,
    execution: true,
  },
  {
    name: 'qa_report_execution',
    description:
      'Informa el avance de tu ejecución con la última sequence recibida. Envía totales actuales de pruebas, sin inventar resultados. Usa running o testing para avances, blocked si necesitas ayuda, review para revisión humana sin fallos y con al menos una prueba correcta al implementar. summary es un código opcional. No publica ni cambia el reporte.',
    properties: { ...report, summary: { type: 'string', enum: executionSummaries } },
    required: Object.keys(report),
    manage: true,
    mutation: true,
    execution: true,
  },
];

function describe({ name, description, properties, manage, mutation, required }) {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties,
      required: required ?? (manage ? Object.keys(properties) : []),
      additionalProperties: false,
    },
    _meta: { securitySchemes: [{ type: 'oauth2', scopes: manage ? ['qa.read', 'qa.manage'] : ['qa.read'] }] },
    annotations: {
      readOnlyHint: !mutation,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  };
}

const record = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const matches = (x, schema) => {
  if (schema.type === 'integer') return Number.isSafeInteger(x) && x >= schema.minimum && x <= schema.maximum;
  if (schema.type === 'boolean') return typeof x === 'boolean';
  return (
    typeof x === 'string' && (schema.enum ? schema.enum.includes(x) : new RegExp(schema.pattern).test(x))
  );
};

function validArguments({ properties, manage, required, name }, args) {
  return (
    record(args) &&
    (required ?? (manage ? Object.keys(properties) : [])).every((key) => Object.hasOwn(args, key)) &&
    (name !== 'qa_get_work_context' ||
      Object.hasOwn(args, 'revision') === Object.hasOwn(args, 'workVersion')) &&
    Object.entries(args).every(
      ([key, value]) => Object.hasOwn(properties, key) && matches(value, properties[key]),
    )
  );
}

// Return only typed metadata, never stored strings such as title, comments,
// assignee, domain or a URL supplied by a client. Invalid boards fail closed.
function validTicket(t) {
  return (
    record(t) &&
    matches(t.id, id) &&
    matches(t.revision, revision) &&
    statuses.includes(t.status) &&
    impacts.includes(t.impact) &&
    activities.includes(t.activity) &&
    [t.read, t.assigned, t.waiting, t.adjustments, t.approved].every((v) => typeof v === 'boolean') &&
    typeof t.updatedAt === 'string' &&
    Number.isFinite(Date.parse(t.updatedAt)) &&
    new Date(t.updatedAt).toISOString() === t.updatedAt
  );
}

function projectRows(source, origin) {
  if (!Array.isArray(source) || source.length > 100) throw Error();
  const ids = new Set();
  let unavailable = 0;
  const projects = [],
    tickets = [];
  const now = Math.floor(Date.now() / 1000);
  for (const p of source) {
    if (!matches(p?.id, project)) {
      unavailable++;
      continue;
    }
    if (ids.has(p.id)) throw Error();
    ids.add(p.id);
    const url = origin + '/board?project=' + p.id;
    const rows = p.tickets;
    const available =
      !p.unreadable &&
      (p.endsAt == null || (Number.isSafeInteger(p.endsAt) && p.endsAt > now)) &&
      Array.isArray(rows) &&
      rows.length <= 100 &&
      rows.every(validTicket) &&
      new Set(rows.map((t) => t.id)).size === rows.length;
    if (!available) unavailable++;
    projects.push({
      project: p.id,
      enabled: p.enabled === true,
      available,
      url,
      total: available ? rows.length : null,
      pending: available ? rows.filter((t) => t.status !== 'done').length : null,
      unread: available ? rows.filter((t) => !t.read).length : null,
    });
    if (available)
      for (const t of rows) {
        const {
          id,
          revision,
          status,
          impact,
          activity,
          read,
          assigned,
          waiting,
          adjustments,
          approved,
          updatedAt,
        } = t;
        tickets.push({
          project: p.id,
          id,
          revision,
          status,
          impact,
          activity,
          read,
          assigned,
          waiting,
          adjustments,
          approved,
          updatedAt,
          url: url + '#ticket=' + id,
        });
      }
  }
  return { projects, tickets, unavailable };
}

// Keep the work queue's ordering (web/queue.js). A notification being unread
// is independent of whether the next action belongs to a client.
function rank(t) {
  const bucket =
    t.status === 'done'
      ? 5
      : t.waiting || t.status === 'awaiting'
        ? 4
        : t.adjustments
          ? 0
          : t.status === 'blocked'
            ? 1
            : t.status === 'new'
              ? 2
              : 3;
  return bucket * impacts.length + impacts.indexOf(t.impact);
}

function list(result, args, key) {
  const {
    offset = 0,
    limit = 12,
    status = args.id || args.activity || args.read !== undefined ? 'all' : 'pending',
    ...filters
  } = args;
  let rows = result.projects;
  if (key === 'tickets') {
    rows = result.tickets
      .filter(
        (t) =>
          (status === 'all' || (status === 'pending' ? t.status !== 'done' : status === t.status)) &&
          Object.entries(filters).every(([k, v]) => t[k] === v),
      )
      .sort(
        (a, b) =>
          rank(a) - rank(b) ||
          b.updatedAt.localeCompare(a.updatedAt) ||
          a.project.localeCompare(b.project) ||
          a.id.localeCompare(b.id),
      );
  }
  return {
    [key]: rows.slice(offset, offset + limit),
    total: rows.length,
    nextOffset: offset + limit < rows.length ? offset + limit : null,
    partial: result.unavailable > 0,
    unavailable: result.unavailable,
  };
}

const instant = (value) =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

function deploymentOf(value) {
  if (value == null) return null;
  const { environment, state, checkedAt } = value;
  if (
    !['development', 'testing', 'production'].includes(environment) ||
    !['success', 'failure', 'pending'].includes(state) ||
    !instant(checkedAt)
  )
    throw Error();
  return { environment, state, checkedAt };
}

// Keep the private timeline, connector lock, actor and all text inside QA.
function executionOf(value) {
  const {
    executionId: run,
    sequence,
    revision: rev,
    workVersion: plan,
    status,
    passed,
    failed,
    skipped,
    stale,
    startedAt,
    updatedAt,
  } = value;
  if (
    !matches(run, executionId) ||
    !matches(sequence, revision) ||
    !matches(rev, revision) ||
    !matches(plan, workVersion) ||
    ![...executionStatuses, 'cancelled'].includes(status) ||
    ![passed, failed, skipped].every((n) => matches(n, count)) ||
    typeof stale !== 'boolean' ||
    !instant(startedAt) ||
    !instant(updatedAt)
  )
    throw Error();
  return {
    executionId: run,
    sequence,
    revision: rev,
    workVersion: plan,
    ...assistantFields(value),
    status,
    passed,
    failed,
    skipped,
    stale,
    startedAt,
    updatedAt,
  };
}

function nextStep(t, enabled, deployment) {
  if (!enabled) return 'Proyecto en pausa. Consulta al equipo antes de continuar.';
  if (t.status === 'done') return 'Tarea cerrada. Consulta el historial en QA.';
  if (t.status === 'awaiting' || t.waiting) return 'Espera la respuesta del cliente en QA.';
  if (t.status === 'blocked') return 'Revisa el bloqueo con el equipo en QA.';
  if (t.issuePending) return 'Revisa la publicación pendiente en QA antes de crear otro Issue.';
  if (deployment?.state === 'failure') return 'Revisa el fallo del despliegue con el equipo.';
  if (deployment?.state === 'pending') return 'Espera el resultado del despliegue.';
  if (deployment?.state === 'success')
    return 'Comprueba el cambio en el ambiente indicado. La aprobación sigue en QA.';
  if (t.prState === 'merged') return 'Confirma el despliegue antes de validar el cambio.';
  if (t.execution && actionable({ enabled }, t)) {
    if (t.execution.stale)
      return 'La ejecución corresponde a una versión anterior. Revisa la nueva asignación.';
    if (t.execution.status === 'review') return 'El equipo debe revisar los cambios y comprobar las pruebas.';
    if (['cancelled', 'blocked'].includes(t.execution.status))
      return 'Coordina el siguiente paso con el equipo. Otra ejecución requiere actualizar el plan.';
    return 'Hay una ejecución activa. Solo la conexión que la inició puede informar avances.';
  }
  if (t.developmentState === 'attention') return 'Revisa en QA el cierre sin integración confirmada.';
  if (t.pr) return 'Revisa el PR vinculado con el equipo.';
  if (t.issue) return 'Confirma el repositorio en QA y vincula el PR al Issue.';
  return 'Revisa la tarea en QA antes de preparar un Issue.';
}

// Never pass the full dashboard, repository names, URLs or free-form strings to a model.
function workContext(rows, { project, id, revision: expected, workVersion: plan }, origin) {
  const p = rows[0];
  if (
    rows.length !== 1 ||
    p?.id !== project ||
    p.unreadable ||
    typeof p.enabled !== 'boolean' ||
    !Number.isSafeInteger(p.endsAt) ||
    p.endsAt <= Math.floor(Date.now() / 1000)
  )
    return failed(stale);
  const matchesId = p.tickets.filter((ticket) => ticket.id === id);
  if (matchesId.length !== 1) return failed(stale);
  const [t] = matchesId;
  if (expected !== undefined && (t.revision !== expected || t.workVersion !== plan)) return failed(stale);
  return complete(technical(p, t, origin));
}

function technical(p, t, origin) {
  if (
    !matches(t.id, id) ||
    !matches(t.revision, revision) ||
    !matches(t.workVersion, workVersion) ||
    !statuses.includes(t.status) ||
    !['', ...impacts].includes(t.priority) ||
    !(
      t.due === '' ||
      (typeof t.due === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(t.due) && instant(t.due + 'T00:00:00.000Z'))
    ) ||
    !(t.checkedAt === '' || instant(t.checkedAt)) ||
    !['', 'todo', 'development', 'review', 'validation', 'attention'].includes(t.developmentState ?? '') ||
    !['', 'open', 'closed'].includes(t.issueState) ||
    !['', 'draft', 'open', 'closed', 'merged'].includes(t.prState)
  )
    throw Error();
  const reference = (kind) => {
    if (!t[kind]) return null;
    const { repo, number } = githubReference(t[kind], kind, p.repos);
    return { repositorySlot: p.repos.indexOf(repo) + 1, number, state: t[kind + 'State'] || null };
  };
  const deployment = deploymentOf(t.deployment);
  return {
    project: p.id,
    id: t.id,
    revision: t.revision,
    workVersion: t.workVersion,
    implementationReady: actionable(p, t),
    ...assistantFields(t),
    ...(t.execution && { execution: executionOf(t.execution) }),
    enabled: p.enabled,
    status: t.status,
    priority: t.priority || null,
    due: t.due || null,
    issue: reference('issue'),
    pr: reference('pr'),
    developmentState: t.developmentState || null,
    checkedAt: t.checkedAt || null,
    deployment,
    nextStep: nextStep(t, p.enabled, deployment),
    url: origin + '/projects?project=' + p.id + '#work/' + t.id,
  };
}

const alias = (value) => value.trim().normalize('NFC').toLowerCase();
function implementation(
  rows,
  { project: scope, assignment = 'all', assistant, priority, offset = 0, limit = 12 },
  origin,
  me,
  provider,
) {
  if (!Array.isArray(rows) || rows.length > 100 || typeof me !== 'string' || !alias(me)) throw Error();
  if (assistant === 'current' && !workAssistants.includes(provider)) throw Error();
  const requested = assistant === 'current' ? provider : assistant;
  const seen = new Set();
  const tasks = [];
  let unavailable = 0;
  const now = Math.floor(Date.now() / 1000);
  for (const p of rows) {
    if (!matches(p?.id, project)) {
      unavailable++;
      continue;
    }
    if (seen.has(p.id)) throw Error();
    seen.add(p.id);
    if (scope && scope !== p.id) continue;
    if (
      p.unreadable ||
      p.deferred ||
      (p.endsAt != null && (!Number.isSafeInteger(p.endsAt) || p.endsAt <= now))
    ) {
      unavailable++;
      continue;
    }
    if (p.enabled !== true) continue;
    if (
      !Array.isArray(p.tickets) ||
      p.tickets.length > 100 ||
      new Set(p.tickets.map((t) => t.id)).size !== p.tickets.length ||
      (p.tickets.length && p.endsAt == null)
    )
      throw Error();
    for (const t of p.tickets) {
      if (!actionable(p, t)) continue;
      if (requested && requested !== (assistantFields(t).assistant ?? 'unassigned')) continue;
      if (!instant(t.updatedAt) || !impacts.includes(t.impact) || typeof t.assignee !== 'string')
        throw Error();
      const assigned = alias(t.assignee);
      const owner = !assigned ? 'unassigned' : assigned === alias(me) ? 'mine' : 'other';
      if ((assignment !== 'all' && assignment !== owner) || (priority && priority !== (t.priority || 'none')))
        continue;
      tasks.push({ p, t, owner });
    }
  }
  if (scope && !seen.has(scope)) return failed(stale);
  const rank = ['high', 'medium', 'low', ''];
  tasks.sort(
    (a, b) =>
      rank.indexOf(a.t.priority) - rank.indexOf(b.t.priority) ||
      (a.t.due || 'z').localeCompare(b.t.due || 'z') ||
      b.t.updatedAt.localeCompare(a.t.updatedAt) ||
      a.p.id.localeCompare(b.p.id) ||
      a.t.id.localeCompare(b.t.id),
  );
  return complete({
    tasks: tasks.slice(offset, offset + limit).map(({ p, t, owner }) => ({
      ...technical(p, t, origin),
      assignment: owner,
      impact: t.impact,
      adjustments: t.adjustments === true,
    })),
    total: tasks.length,
    nextOffset: offset + limit < tasks.length ? offset + limit : null,
    partial: unavailable > 0,
    unavailable,
  });
}

function failed(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}
function complete(data) {
  return { isError: false, structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
}
const stale = 'El reporte cambió o ya no está disponible. Actualiza los pendientes antes de continuar.';
async function execute(tool, args, { origin, snapshot, mark, prepare, execution, me, provider }) {
  if (!validArguments(tool, args))
    return failed('Revisa los campos y los valores indicados para esta herramienta.');
  try {
    const url = new URL(origin);
    if (url.origin !== origin || url.protocol !== 'https:') throw Error();
    if (tool.name === 'qa_get_work_context') return workContext(await snapshot(args.project), args, origin);
    if (tool.name === 'qa_list_implementation')
      return implementation(await snapshot(args.project, true), args, origin, me, provider);
    if (tool.execution) {
      const data = executionOf(await execution(args, tool.name === 'qa_start_execution'));
      return complete({ project: args.project, id: args.id, ...data });
    }
    const result = projectRows(await snapshot(), origin);
    if (!tool.manage)
      return complete(list(result, args, tool.name === 'qa_list_projects' ? 'projects' : 'tickets'));
    const ticket = result.tickets.find((t) => t.project === args.project && t.id === args.id);
    if (!ticket || ticket.revision !== args.revision) return failed(stale);
    if (tool.name === 'qa_mark_read') {
      if ((await mark(args))?.ok !== true) throw Error();
      return complete({ ...args, ok: true });
    }
    if (ticket.waiting || !moves[ticket.status]?.includes(args.status))
      return failed(
        'Esta transición no está disponible. Revisa el estado y las preguntas pendientes en el tablero.',
      );
    const review =
      origin +
      '/assistants#project=' +
      args.project +
      '&ticket=' +
      args.id +
      '&revision=' +
      args.revision +
      '&status=' +
      args.status;
    if ((await prepare(args))?.url !== review) throw Error();
    return complete({ ...args, url: review, requiresConfirmation: true, applied: false });
  } catch (e) {
    if (tool.execution && e?.status === 400)
      return failed(
        'Revisa los totales y el resumen. Para solicitar revisión deben quedar cero fallos y, al implementar, al menos una prueba aprobada.',
      );
    if (tool.execution && (e?.status === 409 || e?.name === 'TransactionCanceledException'))
      return failed(
        'La ejecución cambió, terminó o pertenece a otra conexión. Consulta qa_get_work_context y coordina el siguiente paso con el equipo.',
      );
    if (e?.status === 409) return failed(stale);
    if (e?.status === 429)
      return failed('Demasiadas consultas. Espera un minuto antes de volver a intentar.');
    return failed('No se pudo verificar la operación. Comprueba tu acceso y actualiza el tablero.');
  }
}

// JSON.parse alone silently keeps the last duplicate key. Reject ambiguous
// requests before checking a tool name, revision, status or permission.
function parse(raw) {
  const value = JSON.parse(raw);
  const fields = [];
  visit(raw, {
    onObjectBegin() {
      fields.push(new Set());
    },
    onObjectProperty(name) {
      const keys = fields.at(-1);
      if (keys.has(name) || ['__proto__', 'constructor', 'prototype'].includes(name)) throw Error();
      keys.add(name);
    },
    onObjectEnd() {
      fields.pop();
    },
  });
  return value;
}

function json(statusCode, body) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  };
}

function sameHeader(value, expected) {
  if (typeof expected !== 'string' || typeof value !== 'string') return false;
  // Streamable HTTP permits an ASCII sentinel around base64-encoded names.
  const encoded = /^=\?base64\?([A-Za-z0-9+/]+=*)\?=$/.exec(value);
  return encoded ? Buffer.from(expected, 'utf8').toString('base64') === encoded[1] : value === expected;
}

export async function teamMcp(context) {
  const { raw, headers = {}, canWrite } = context;
  let message;
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 32768)
    return json(413, { jsonrpc: '2.0', error: { code: -32600, message: 'Invalid request' } });
  try {
    message = parse(raw);
  } catch {
    return json(400, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' } });
  }
  const { id, method, params = {} } = message ?? {};
  const validId = Number.isSafeInteger(id) || (typeof id === 'string' && id.length <= 256);
  const envelope = { jsonrpc: '2.0', ...(validId && { id }) };
  const error = (code, message, status = 200, data) =>
    json(status, { ...envelope, error: { code, message, ...(data && { data }) } });
  if (
    !record(message) ||
    message.jsonrpc !== '2.0' ||
    typeof method !== 'string' ||
    !record(params) ||
    !Object.keys(message).every((k) => ['jsonrpc', 'id', 'method', 'params'].includes(k)) ||
    (!validId && !(id === undefined && method.startsWith('notifications/')))
  )
    return error(-32600, 'Invalid Request', 400);
  const version = headers['mcp-protocol-version'];
  const declared = params._meta?.['io.modelcontextprotocol/protocolVersion'];
  const mismatch = () => error(-32020, 'Header mismatch', 400);
  const current = version === modern;
  if ((declared !== undefined || current) && version !== declared) return mismatch();
  if (version !== undefined && !supported.includes(version)) {
    const requested = typeof version === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(version) ? version : '';
    return error(-32022, 'Unsupported protocol version', 400, { supported, requested });
  }
  if ((current || headers['mcp-method'] !== undefined) && method !== headers['mcp-method']) return mismatch();
  if ((current && method === 'tools/call') || headers['mcp-name'] !== undefined)
    if (!sameHeader(headers['mcp-name'], params.name)) return mismatch();
  if (current && !record(params._meta?.['io.modelcontextprotocol/clientCapabilities']))
    return error(-32602, 'Invalid params', 400);
  if (!validId) return { statusCode: 202, body: '' };
  const result = (value, cacheable = false) =>
    json(200, {
      ...envelope,
      result: current
        ? {
            resultType: 'complete',
            _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
            ...(cacheable && { cacheScope: 'private', ttlMs: 0 }),
            ...value,
          }
        : value,
    });
  const unknown = () => error(-32601, 'Method not found', current ? 404 : 200);
  if (method === 'initialize' && !current) {
    if (typeof params.protocolVersion !== 'string') return error(-32602, 'Invalid params');
    const protocolVersion = legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0];
    return result({ protocolVersion, capabilities, serverInfo, instructions });
  }
  if (method === 'server/discover' && current)
    return result({ supportedVersions: supported, capabilities, instructions }, true);
  if (method === 'ping') return result({});
  const allowed = tools.filter(
    (tool) => !tool.manage || (canWrite === true && (!tool.execution || context.canExecute === true)),
  );
  if (method === 'tools/list') return result({ tools: allowed.map(describe) }, true);
  if (method !== 'tools/call') return unknown();
  const tool = allowed.find((t) => t.name === params.name);
  if (!tool || !Object.keys(params).every((k) => ['name', 'arguments', '_meta'].includes(k)))
    return error(-32602, 'Invalid params');
  return result(await execute(tool, params.arguments === undefined ? {} : params.arguments, context));
}
