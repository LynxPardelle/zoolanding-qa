import { ensure } from './validation.mjs';

const reportFields = ['page', 'target', 'kind', 'impact', 'actual', 'expected', 'width'];
const pinFields = ['pinX', 'pinY', 'pinWidth', 'pinHeight'];
const markedFields = [...reportFields, ...pinFields];
const publicFields = ['id', ...reportFields, 'createdAt', 'updatedAt', 'status', 'revision'];
const updateFields = ['id', 'revision', 'status', 'assignee', 'note', 'evidence'];
const decisionFields = ['id', 'revision', 'decision'];
const decisions = ['approve', 'changes'];
const validRound = (id) => Number.isInteger(id) && id >= 0 && id <= 100;

const moves = {
  new: ['doing', 'blocked'],
  doing: ['verify', 'blocked'],
  blocked: ['doing'],
  verify: ['done', 'doing', 'blocked'],
  done: ['doing'],
};

const reviewMoves = {
  ...moves,
  verify: ['awaiting', 'doing', 'blocked'],
  awaiting: ['doing'],
};
const statuses = Object.keys(reviewMoves);

function exact(input, fields) {
  ensure(
    input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      Object.keys(input).length === fields.length &&
      fields.every((k) => Object.hasOwn(input, k)),
    'Revisa los campos de la solicitud.',
  );
}

function choice(input, options) {
  const option = options.find((item) => item === input);
  ensure(option, 'Selecciona una opción válida.');
  return option;
}

// Coordinates are in ten-thousandths of the original page or selected control.
function readPin(input, status) {
  if (!pinFields.some((k) => Object.hasOwn(input ?? {}, k))) return;
  const { pinX, pinY, pinWidth, pinHeight } = input;
  ensure(
    pinFields.every((k) => Object.hasOwn(input, k) && Number.isInteger(input[k])) &&
      pinX >= 0 &&
      pinX <= 10000 &&
      pinY >= 0 &&
      pinY <= 10000 &&
      pinWidth >= 1 &&
      pinWidth <= 10000 &&
      pinHeight >= 1 &&
      pinHeight <= 200000,
    'Revisa el punto marcado y las dimensiones del área.',
    status,
  );
  return { pinX, pinY, pinWidth, pinHeight };
}

// A guard against common accidental disclosures in synthetic copy, not a detector for all private data.
export function plain(input, limit = 500) {
  ensure(typeof input === 'string' && input.length <= limit, 'Usa texto de hasta ' + limit + ' caracteres.');
  const value = input.replaceAll('\r\n', '\n').normalize('NFC');
  const check = value.normalize('NFKC');
  ensure(
    !/(?:^|[^a-f0-9])(?:[a-f0-9][ -]?){43}(?:(?:[a-f0-9][ -]?){20})?[a-f0-9](?![a-f0-9])/iu.test(check) &&
      !/[\p{Cc}\p{Cf}\p{Cs}<>{}]/u.test(check.replaceAll('\n', '')) &&
      !/(?:https?:|javascript:|data:|mailto:|\/\/|www\.|\b[\w-]+\.(?:com|org|net|io|mx|dev|app|test)\b|\S+@\S+|(?:\d[ .()-]*){10})/iu.test(
        check,
      ) &&
      !/(?:\b(?:password|contraseña|api[_ -]?key|(?:(?:access|id|refresh)[_ -]?)?token|cookie|secret|authorization)\s*[:=]|\bbearer\s+\S+)/iu.test(
        check,
      ),
    'Usa texto sin código, enlaces, datos personales ni credenciales.',
  );
  return value.trim();
}

export function assigneeOf(value) {
  const assignee = plain(value, 60);
  ensure(!/[\n\u2028\u2029]/u.test(assignee), 'Indica el responsable en una línea.');
  return assignee;
}

function reviewText(input) {
  const text = plain(input);
  // NFC can expand a few characters. Keep stored values within the same bound.
  ensure(text.length <= 500, 'Usa texto de hasta 500 caracteres.');
  return text;
}

function validStoredText(value, required) {
  try {
    return reviewText(value) === value && (!required || value.length > 0);
  } catch {
    return false;
  }
}

function publicReview(ticket, invalid) {
  const { roundId, status, revision, summary } = ticket;
  if (!Object.hasOwn(ticket, 'roundId')) {
    ensure(status !== 'awaiting', invalid, 503);
    return {};
  }
  ensure(
    validRound(roundId) &&
      statuses.includes(status) &&
      Number.isSafeInteger(revision) &&
      revision > 0 &&
      Array.isArray(ticket.decisions),
    invalid,
    503,
  );
  const history = [];
  for (const entry of ticket.decisions) {
    const { revision: proposal, decision, comment, summary, at } = entry ?? {};
    ensure(
      Number.isSafeInteger(proposal) &&
        proposal > (history.at(-1)?.revision ?? 0) &&
        proposal < revision &&
        decisions.includes(decision) &&
        validStoredText(comment, decision === 'changes') &&
        validStoredText(summary, true) &&
        typeof at === 'string' &&
        Number.isFinite(Date.parse(at)) &&
        new Date(at).toISOString() === at,
      invalid,
      503,
    );
    history.push({ revision: proposal, decision, comment, summary, at });
  }
  const result = { roundId, decisions: history };
  if (status === 'awaiting' || status === 'done') {
    ensure(
      [ticket.assignee, ticket.note, ticket.evidence].every((v) => typeof v === 'string' && v.trim()) &&
        (ticket.clarifications === undefined ||
          (Array.isArray(ticket.clarifications) && ticket.clarifications.every((c) => c.answer))),
      invalid,
      503,
    );
    if (status === 'awaiting') {
      ensure(validStoredText(summary, true), invalid, 503);
      result.summary = summary;
    } else {
      const last = history.at(-1);
      ensure(last?.decision === 'approve' && last.revision + 1 === revision, invalid, 503);
    }
  }
  return result;
}

// Never project an arbitrary stored property to a reporter, including nested conversation metadata.
function publicTicket(ticket) {
  const invalid = 'No se pudo verificar la información del reporte.';
  const result = { ...readPin(ticket, 503) };
  for (const field of publicFields) {
    const value = ticket[field];
    ensure(value == null || typeof value === 'string' || Number.isFinite(value), invalid, 503);
    if (value !== undefined) result[field] = value;
  }
  if (ticket.clarifications) {
    ensure(Array.isArray(ticket.clarifications), invalid, 503);
    result.clarifications = ticket.clarifications.map((pair) => {
      ensure(
        typeof pair?.question === 'string' && (pair.answer === undefined || typeof pair.answer === 'string'),
        invalid,
        503,
      );
      return pair.answer === undefined
        ? { question: pair.question }
        : { question: pair.question, answer: pair.answer };
    });
  }
  return { ...result, ...publicReview(ticket, invalid) };
}

// Pure board operations. Persistence and requester isolation belong to the authenticated service.
export class Board {
  #catalog = new Map();
  #cards = new Map();
  #receipts = new Map();
  #last;

  constructor(pages, stored = [], lastTicket = 0) {
    const invalid = 'No se pudo verificar la numeración del tablero.';
    ensure(Number.isInteger(lastTicket) && lastTicket >= 0 && lastTicket <= 999, invalid, 503);
    this.#last = lastTicket;
    for (const row of stored) {
      const { id, assignee, note, evidence } = row;
      ensure(
        typeof id === 'string' && /^QA-\d{3}$/.test(id) && id !== 'QA-000' && !this.#cards.has(id),
        invalid,
        503,
      );
      this.#last = Math.max(this.#last, Number(id.slice(3)));
      this.#cards.set(id, { ticket: publicTicket(row), internal: { assignee, note, evidence } });
    }
    for (const page of pages) {
      const targets = new Set(page.targets.map((t) => t.id));
      ensure(!this.#catalog.has(page.id) && targets.size === page.targets.length, 'Catálogo duplicado.');
      this.#catalog.set(page.id, targets);
    }
  }

  get lastTicket() {
    return this.#last;
  }

  list(owner) {
    return Array.from(this.#cards.values(), ({ ticket, internal }) =>
      structuredClone(owner === true ? { ...ticket, ...internal } : ticket),
    );
  }

  report(input, key, roundId) {
    ensure(roundId === undefined || validRound(roundId), 'Revisa la ronda del reporte.');
    const pin = readPin(input, 400);
    exact(input, pin ? markedFields : reportFields);
    ensure(
      typeof key === 'string' &&
        /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(key),
      'Falta un identificador de envío válido.',
    );
    const { page, target, width } = input;
    ensure(
      typeof page === 'string' && typeof target === 'string' && this.#catalog.get(page)?.has(target),
      'Selecciona un elemento disponible en la página.',
    );
    ensure(
      typeof width === 'number' && Number.isInteger(width) && width >= 200 && width <= 10000,
      'Revisa el ancho de la pantalla.',
    );
    const fields = {
      page,
      target,
      width,
      ...pin,
      kind: choice(input.kind, ['change', 'bug', 'idea']),
      impact: choice(input.impact, ['low', 'medium', 'high']),
      actual: plain(input.actual),
      expected: plain(input.expected),
    };
    ensure(fields.expected, 'Describe el resultado que esperas.');
    const receipt = this.#receipts.get(key.toLowerCase());
    if (receipt) {
      ensure(
        receipt.roundId === roundId && markedFields.every((k) => receipt[k] === fields[k]),
        'Este envío ya tiene otro contenido.',
        409,
      );
      return structuredClone(receipt);
    }
    ensure(this.#cards.size < 100 && this.#last < 999, 'Llegaste al límite de reportes del tablero.', 429);
    const id = 'QA-' + String(++this.#last).padStart(3, '0');
    const now = new Date().toISOString();
    const ticket = {
      id,
      ...fields,
      ...(roundId === undefined ? {} : { roundId, decisions: [] }),
      createdAt: now,
      updatedAt: now,
      status: 'new',
      revision: 1,
    };
    this.#cards.set(id, { ticket, internal: { assignee: '', note: '', evidence: '' } });
    this.#receipts.set(key.toLowerCase(), structuredClone(ticket));
    return structuredClone(ticket);
  }

  #current(input) {
    ensure(
      typeof input.id === 'string' && Number.isSafeInteger(input.revision),
      'Revisa el folio y la revisión.',
    );
    const card = this.#cards.get(input.id);
    ensure(card, 'Reporte no disponible.', 404);
    ensure(
      input.revision === card.ticket.revision,
      'El reporte cambió. Actualiza el tablero antes de guardar.',
      409,
    );
    return card;
  }

  ask(input) {
    exact(input, ['id', 'revision', 'question']);
    const card = this.#current(input);
    const { status, revision, clarifications = [] } = card.ticket;
    ensure(status !== 'done', 'Reabre el reporte antes de preguntar.', 409);
    ensure(status !== 'awaiting', 'Retira la propuesta antes de preguntar.', 409);
    ensure(!clarifications.some((c) => !c.answer), 'Ya hay una pregunta pendiente.', 409);
    ensure(clarifications.length < 5, 'Se permiten cinco preguntas por reporte.', 409);
    const question = plain(input.question);
    ensure(question, 'Escribe una pregunta para el cliente.');
    card.ticket = {
      ...card.ticket,
      status: 'blocked',
      revision: revision + 1,
      updatedAt: new Date().toISOString(),
      clarifications: [...clarifications, { question }],
    };
    return structuredClone(card.ticket);
  }

  answer(input) {
    exact(input, ['id', 'revision', 'answer']);
    const card = this.#current(input);
    const { revision, clarifications = [] } = card.ticket;
    const pending = clarifications.at(-1);
    ensure(pending && !pending.answer, 'No hay una pregunta pendiente.', 409);
    const answer = plain(input.answer);
    ensure(answer, 'Escribe tu respuesta.');
    card.ticket = {
      ...card.ticket,
      status: 'new',
      revision: revision + 1,
      updatedAt: new Date().toISOString(),
      clarifications: [...clarifications.slice(0, -1), { ...pending, answer }],
    };
    card.internal.evidence = '';
    return structuredClone(card.ticket);
  }

  decide(input) {
    const hasComment = Object.hasOwn(input ?? {}, 'comment');
    exact(input, hasComment ? [...decisionFields, 'comment'] : decisionFields);
    const card = this.#current(input);
    const { status, revision, summary, ...ticket } = card.ticket;
    ensure(status === 'awaiting', 'No hay una propuesta pendiente de revisión.', 409);
    const decision = choice(input.decision, decisions);
    const comment = hasComment ? reviewText(input.comment) : '';
    ensure(decision === 'approve' || comment, 'Indica qué ajustes faltan.');
    const at = new Date().toISOString();
    card.ticket = {
      ...ticket,
      status: decision === 'approve' ? 'done' : 'doing',
      revision: revision + 1,
      updatedAt: at,
      decisions: [...ticket.decisions, { revision, decision, comment, summary, at }],
    };
    if (decision === 'changes') card.internal.evidence = '';
    return structuredClone(card.ticket);
  }

  update(input) {
    exact(input, input?.status === 'awaiting' ? [...updateFields, 'summary'] : updateFields);
    const card = this.#current(input);
    const { status: before, revision, clarifications = [] } = card.ticket;
    const status = choice(input.status, statuses);
    const requiresReview = card.ticket.roundId !== undefined;
    const allowed = requiresReview ? reviewMoves : moves;
    const locked = requiresReview && (before === 'awaiting' || before === 'done');
    const pending = clarifications.some((c) => !c.answer);
    ensure(!pending || status === 'blocked', 'Espera la respuesta del cliente antes de avanzar.', 409);
    ensure(
      (!locked && status === before) || allowed[before]?.includes(status),
      'Movimiento de estado no permitido.',
      409,
    );
    const assignee = assigneeOf(input.assignee);
    const note = plain(input.note);
    const supplied = plain(input.evidence);
    const evidence =
      locked || (status === 'doing' && before !== 'doing' && supplied === card.internal.evidence)
        ? ''
        : supplied;
    if (status === 'blocked' && !pending) ensure(note, 'Anota el motivo del bloqueo.');
    if (status === 'done')
      ensure(assignee && note && evidence, 'Para cerrar, indica responsable, nota y evidencia.');
    // An operator may withdraw a proposal, never rewrite the revision under review.
    const next = { ...card.ticket, status, revision: revision + 1, updatedAt: new Date().toISOString() };
    delete next.summary;
    if (status === 'awaiting') {
      ensure(assignee && note && evidence, 'Para solicitar revisión, indica responsable, nota y evidencia.');
      next.summary = reviewText(input.summary);
      ensure(next.summary, 'Resume el cambio para el cliente.');
    }
    card.ticket = next;
    card.internal = { assignee, note, evidence };
    return structuredClone({ ...card.ticket, ...card.internal });
  }
}
