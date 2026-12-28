import { createHash } from 'node:crypto';

const routeFields = ['tenantId', 'projectId', 'recipientPolicyId', 'qaProjectId'];
const eventFields = [
  'type',
  'version',
  'eventId',
  'tenantId',
  'projectId',
  'requestId',
  'recipientPolicyId',
  'textCount',
  'imageCount',
  'scopeCount',
];
const validId = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value);
const exact = (value, fields) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).length === fields.length &&
  fields.every((key) => Object.hasOwn(value, key));

function fail(status) {
  const messages = {
    400: 'Revisa el destino y escribe un resumen sin enlaces ni datos privados, de hasta 500 caracteres.',
    404: 'La solicitud no está disponible para este proyecto.',
    409: 'Hay referencias incompatibles. Revisa la configuración de solicitudes.',
    503: 'No se pudo verificar el origen de las solicitudes.',
  };
  throw Object.assign(new Error(messages[status]), { status });
}

// Invoke only inside the pilot's existing, authenticated owner callback. Opening its local
// store or constructing a reviewer identity from QA would bypass the pilot's authority.
export function readPilotOutbox(project) {
  const events = project.outbox(); // Owner-only in the pilot.
  project.context(); // Also fails for a suspended project. Discard all context.
  return events;
}

function summaryText(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) fail(400);
  const text = value.normalize('NFC');
  const check = text.normalize('NFKC');
  if (
    /[\p{Cc}\p{Cf}\p{Cs}<>{}@]/u.test(check) ||
    /\/\/|\b(?:https?|mailto|javascript|data):|www\.|\.(?:com|org|net|io|mx|dev|app|test)\b/iu.test(check) ||
    /(?:\d[ .()-]*){10}|(?:token|secret|cookie|authorization|contraseña|password|api[_ -]?key)\s*[:=]|\bbearer\s+\S+/iu.test(
      check,
    )
  )
    fail(400);
  return text.trim();
}

function candidates(events, route) {
  if (!Array.isArray(events)) fail(503);
  const requests = new Map();
  const deliveries = new Map();
  for (const event of events) {
    if (
      event?.type !== 'proposal.review_requested.v1' ||
      event.tenantId !== route.tenantId ||
      event.projectId !== route.projectId ||
      event.recipientPolicyId !== route.recipientPolicyId
    )
      continue;
    if (
      !exact(event, eventFields) ||
      event.version !== 1 ||
      !validId(event.requestId) ||
      !validId(event.eventId)
    )
      fail(503);
    const { textCount, imageCount, scopeCount } = event;
    if (![textCount, imageCount, scopeCount].every((n) => Number.isInteger(n) && n >= 0 && n <= 5)) fail(503);
    const total = textCount + imageCount + scopeCount;
    if (total < 1 || total > 5) fail(503);

    // One immutable source revision can be redelivered with another envelope ID.
    const ref = createHash('sha256')
      .update(JSON.stringify(['solicitudes:v1', event.tenantId, event.projectId, event.requestId]))
      .digest('hex');
    if (deliveries.has(event.eventId) && deliveries.get(event.eventId) !== ref) fail(409);
    deliveries.set(event.eventId, ref);
    const previous = requests.get(ref);
    if (
      previous &&
      (previous.textCount !== textCount ||
        previous.imageCount !== imageCount ||
        previous.scopeCount !== scopeCount)
    )
      fail(409);
    requests.set(ref, { ref, qaProjectId: route.qaProjectId, textCount, imageCount, scopeCount });
  }
  return [...requests.values()];
}

// Bind both callbacks to verified server sessions. A browser-supplied event is never proof
// of a confirmation. Nothing in this adapter opens a database, posts an event or grants access.
export function createSolicitudesBridge({ readOutbox, authorize, mappings } = {}) {
  if (typeof authorize !== 'function' || typeof readOutbox !== 'function' || !Array.isArray(mappings))
    fail(503);
  const sources = new Set();
  const routes = mappings.map((mapping) => {
    if (!exact(mapping, routeFields) || !routeFields.every((key) => validId(mapping[key]))) fail(503);
    const source = JSON.stringify([mapping.tenantId, mapping.projectId]);
    if (sources.has(source)) fail(409);
    sources.add(source);
    return Object.freeze({ ...mapping });
  });

  async function read(route, action) {
    let events;
    try {
      if ((await authorize(route, action)) !== true) return [];
      events = await readOutbox(route);
      if ((await authorize(route, action)) !== true) return [];
    } catch {
      // Do not propagate provider messages, identifiers or account material.
      fail(503);
    }
    return candidates(events, route);
  }
  return Object.freeze({
    async list() {
      return (await Promise.all(routes.map((route) => read(route, 'list')))).flat();
    },
    async prepare(input) {
      if (!exact(input, ['ref', 'qaProjectId', 'summary'])) fail(400);
      const { ref, qaProjectId } = input;
      if (!validId(qaProjectId) || typeof ref !== 'string' || !/^[0-9a-f]{64}$/.test(ref)) fail(400);
      const summary = summaryText(input.summary);
      for (const route of routes) {
        if (route.qaProjectId !== qaProjectId) continue;
        const rows = await read(route, 'prepare');
        if (rows.some((row) => row.ref === ref)) return { ref, qaProjectId, summary };
      }
      fail(404);
    },
  });
}
