import { ensure } from './validation.mjs';

const reportFields = ['page', 'target', 'kind', 'impact', 'actual', 'expected', 'width'];
const statuses = ['new', 'doing', 'blocked', 'verify', 'done'];

const moves = {
  new: ['doing', 'blocked'],
  doing: ['verify', 'blocked'],
  blocked: ['doing'],
  verify: ['done', 'doing', 'blocked'],
  done: ['doing'],
};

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

// A guard against common accidental disclosures in synthetic copy, not a detector for all private data.
function plain(input, limit = 500) {
  ensure(typeof input === 'string' && input.length <= limit, 'Usa texto de hasta ' + limit + ' caracteres.');
  const value = input.replaceAll('\r\n', '\n').normalize('NFC');
  const check = value.normalize('NFKC');
  ensure(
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

// Pure board operations. Persistence and requester isolation belong to the authenticated service.
export class Board {
  #catalog = new Map();
  #cards = new Map();
  #receipts = new Map();

  constructor(pages, stored = []) {
    for (const { assignee, note, evidence, ...ticket } of stored)
      this.#cards.set(ticket.id, { ticket, internal: { assignee, note, evidence } });
    for (const page of pages) {
      const targets = new Set(page.targets.map((t) => t.id));
      ensure(!this.#catalog.has(page.id) && targets.size === page.targets.length, 'Catálogo duplicado.');
      this.#catalog.set(page.id, targets);
    }
  }

  list(owner) {
    return Array.from(this.#cards.values(), ({ ticket, internal }) =>
      structuredClone(owner === true ? { ...ticket, ...internal } : ticket),
    );
  }

  report(input, key) {
    exact(input, reportFields);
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
      kind: choice(input.kind, ['change', 'bug', 'idea']),
      impact: choice(input.impact, ['low', 'medium', 'high']),
      actual: plain(input.actual),
      expected: plain(input.expected),
    };
    ensure(fields.expected, 'Describe el resultado que esperas.');
    const receipt = this.#receipts.get(key.toLowerCase());
    if (receipt) {
      ensure(
        reportFields.every((k) => receipt[k] === fields[k]),
        'Este envío ya tiene otro contenido.',
        409,
      );
      return structuredClone(receipt);
    }
    ensure(this.#cards.size < 100, 'Llegaste al límite de 100 reportes de esta sesión.', 429);
    const id = 'QA-' + String(this.#cards.size + 1).padStart(3, '0');
    const now = new Date().toISOString();
    const ticket = {
      id,
      ...fields,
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

  update(input) {
    exact(input, ['id', 'revision', 'status', 'assignee', 'note', 'evidence']);
    const card = this.#current(input);
    const { status: before, revision, clarifications = [] } = card.ticket;
    const status = choice(input.status, statuses);
    const pending = clarifications.some((c) => !c.answer);
    ensure(!pending || status === 'blocked', 'Espera la respuesta del cliente antes de avanzar.', 409);
    ensure(status === before || moves[before].includes(status), 'Movimiento de estado no permitido.', 409);
    const assignee = plain(input.assignee, 60);
    const note = plain(input.note);
    const supplied = plain(input.evidence);
    const evidence =
      status === 'doing' && before !== 'doing' && supplied === card.internal.evidence ? '' : supplied;
    ensure(!/[\n\u2028\u2029]/u.test(assignee), 'Indica el responsable en una línea.');
    if (status === 'blocked' && !pending) ensure(note, 'Anota el motivo del bloqueo.');
    if (status === 'done')
      ensure(assignee && note && evidence, 'Para cerrar, indica responsable, nota y evidencia.');
    // Replace the snapshot so a retry always returns the original public receipt.
    card.ticket = { ...card.ticket, status, revision: revision + 1, updatedAt: new Date().toISOString() };
    card.internal = { assignee, note, evidence };
    return structuredClone({ ...card.ticket, ...card.internal });
  }
}
