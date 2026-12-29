const perPage = 12;
const orderByRoot = new WeakMap();
const states = {
  new: 'Nuevo',
  doing: 'En curso',
  blocked: 'Bloqueado',
  verify: 'En pruebas',
  awaiting: 'Por aprobar',
  done: 'Verificado',
};
const impacts = { high: 'Alto', medium: 'Medio', low: 'Bajo' };
const updated = new Intl.DateTimeFormat('es-MX', {
  timeZone: 'America/Chicago',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function el(tag, value, css) {
  const node = document.createElement(tag);
  if (value != null) node.textContent = value;
  if (css) node.className = css;
  return node;
}

// Prioritize work the team can act on over replies and approvals in the client's hands.
function priority(t) {
  if (t.status === 'done') return 5;
  if (t.waiting || t.status === 'awaiting') return 4;
  if (t.adjustments) return 0;
  if (t.status === 'blocked') return 1;
  if (t.status === 'new') return 2;
  return 3;
}

function sortTasks(rows, mode) {
  const rank = (t) => priority(t) * 3 + (t.impact === 'high' ? 0 : t.impact === 'medium' ? 1 : 2);
  return rows
    .map((row) => ({
      row,
      rank: mode === 'priority' ? rank(row.ticket) : 0,
      time: Date.parse(row.ticket.updatedAt) || 0,
    }))
    .sort((a, b) => a.rank - b.rank || (mode === 'oldest' ? a.time - b.time : b.time - a.time))
    .map(({ row }) => row);
}

function nextStep(t, enabled) {
  if (t.status === 'done') return 'Sin pendientes';
  if (!enabled && (t.waiting || t.status === 'awaiting')) return 'Revisar acceso del cliente';
  if (t.waiting) return 'Esperar respuesta del cliente';
  if (t.status === 'blocked') return t.adjustments ? 'Desbloquear ajustes' : 'Resolver bloqueo';
  if (t.status === 'awaiting') return 'Esperar aprobación';
  if (t.status === 'verify') return t.adjustments ? 'Verificar ajustes' : 'Verificar solución';
  if (t.adjustments) return 'Revisar ajustes del cliente';
  if (t.status === 'new') return 'Revisar solicitud';
  return t.assigned ? 'Continuar el trabajo' : 'Asignar responsable';
}

function taskRow({ project, ticket: t }) {
  const tr = el('tr');
  const item = el('th', null, 'oq-project');
  item.scope = 'row';
  const link = el('a', t.id, 'oq-link');
  if (/^[a-z][a-z0-9-]{0,49}$/.test(project.id) && /^QA-\d{3}$/.test(t.id)) {
    link.href = '/board?project=' + project.id + '#ticket=' + t.id;
    link.setAttribute('aria-label', 'Abrir ' + t.id + ' de ' + project.title + ' · ' + project.domain);
  }
  const title = el('span', project.title, 'oq-name');
  title.append(el('span', project.domain, 'oq-detail'));
  const identity = el('div', null, 'oq-identity');
  identity.append(link, title);
  if (!project.enabled) title.append(el('span', 'Sitio en pausa', 'oq-paused'));
  item.append(identity);

  const workflow = el('td', null, 'oq-workflow');
  const approved = t.status === 'done' && Number.isInteger(t.roundId) && t.approved;
  const status = Object.hasOwn(states, t.status) ? t.status : '';
  workflow.append(
    el('span', approved ? 'Aprobado' : states[status] || 'Sin estado', 'oq-status oq-' + status),
  );
  const scope = t.roundId === undefined ? 'Anterior' : t.roundId ? 'Ronda ' + t.roundId : 'Sin agrupar';
  workflow.append(el('span', scope, 'oq-detail'));

  const impact = el('td', null, 'oq-impact');
  const level = Object.hasOwn(impacts, t.impact) ? t.impact : '';
  impact.append(
    el('span', 'Impacto ', 'oq-mobile'),
    el('span', impacts[level] || 'Sin definir', 'oq-' + level),
  );
  const action = el('td', null, 'oq-action');
  action.append(
    el('span', nextStep(t, project.enabled)),
    el('span', t.assigned ? 'Asignada' : 'Sin asignar', 'oq-detail'),
  );
  const activity = el('td', null, 'oq-activity');
  const time = el('time', 'Sin fecha');
  if (Number.isFinite(Date.parse(t.updatedAt))) {
    time.dateTime = t.updatedAt;
    time.textContent = updated.format(new Date(t.updatedAt)) + ' CT';
  }
  activity.append(el('span', 'Actualización · ', 'oq-mobile'), time);
  tr.append(item, workflow, impact, action, activity);
  return tr;
}

export function mountQueue({ root, rows }) {
  const queue = el('div', null, 'oq-queue');
  root.replaceChildren(queue);
  if (!rows.length) {
    const empty = el('div', 'Sin tareas para esta selección.', 'oq-empty');
    empty.setAttribute('role', 'status');
    queue.append(empty);
    return;
  }

  const controls = el('div', null, 'oq-controls');
  const count = el('span');
  count.setAttribute('role', 'status');
  const label = el('label', 'Ordenar tareas');
  const order = el('select');
  order.setAttribute('aria-label', 'Ordenar tareas');
  order.add(new Option('Prioridad e impacto', 'priority'));
  order.add(new Option('Más recientes', 'recent'));
  order.add(new Option('Más antiguas', 'oldest'));
  order.value = orderByRoot.get(root) || 'priority';
  label.append(order);
  controls.append(count, label);

  const table = el('table', null, 'oq-table');
  table.setAttribute('aria-label', 'Tareas de los proyectos');
  const headings = table.createTHead().insertRow();
  for (const name of ['Folio y proyecto', 'Estado', 'Impacto', 'Siguiente paso', 'Actualización']) {
    const head = el('th', name);
    head.scope = 'col';
    headings.append(head);
  }
  const body = table.createTBody();
  const nav = el('nav', null, 'oq-pages');
  nav.setAttribute('aria-label', 'Páginas de tareas');
  const previous = el('button', 'Anterior', 'secondary');
  const next = el('button', 'Siguiente', 'secondary');
  previous.type = next.type = 'button';
  const pageCount = Math.ceil(rows.length / perPage);
  const position = el('span');
  nav.append(previous, position, next);
  nav.hidden = pageCount === 1;

  // Large projects can have hundreds of pages. Avoid a large list of page buttons.
  const jump = el('form');
  const number = el('input');
  if (pageCount > 5) {
    number.type = 'number';
    number.inputMode = 'numeric';
    number.required = true;
    number.min = 1;
    number.max = pageCount;
    number.setAttribute('aria-label', 'Número de página');
    jump.append(number, el('button', 'Ir'));
    nav.append(jump);
  }
  queue.append(controls, table, nav);

  let tasks = sortTasks(rows, order.value);
  let page;
  function show(target, focus = true) {
    page = target;
    const start = (page - 1) * perPage;
    const visible = tasks.slice(start, start + perPage);
    body.replaceChildren(...visible.map(taskRow));
    const range = visible.length === 1 ? String(start + 1) : start + 1 + '–' + (start + visible.length);
    count.textContent =
      pageCount === 1 ? 'Abre el folio para consultar la tarea.' : range + ' de ' + rows.length + ' tareas';
    position.textContent = 'Página ' + page + ' de ' + pageCount;
    number.value = page;
    previous.disabled = page === 1;
    next.disabled = page === pageCount;
    if (focus) {
      body.querySelector('a[href]')?.focus({ preventScroll: true });
      controls.scrollIntoView({ block: 'start' });
    }
  }
  order.onchange = () => {
    orderByRoot.set(root, order.value);
    tasks = sortTasks(rows, order.value);
    show(1, false);
  };
  previous.onclick = () => show(page - 1);
  next.onclick = () => show(page + 1);
  jump.onsubmit = (event) => {
    event.preventDefault();
    if (number.checkValidity()) show(number.valueAsNumber);
  };
  show(1, false);
}
