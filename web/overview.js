import { mountQueue } from './queue.js';

const phases = { open: 'En recepción', review: 'En revisión', closed: 'Cerrada' };
const timeZone = 'America/Chicago';
const date = new Intl.DateTimeFormat('es-MX', { timeZone, year: 'numeric', month: 'short', day: 'numeric' });
const clock = new Intl.DateTimeFormat('es-MX', {
  timeZone,
  dateStyle: 'medium',
  timeStyle: 'short',
  hourCycle: 'h23',
});
const day = 86400;
const open = (t) => t.status !== 'done';
const metrics = [
  ['pending', 'Pendientes', open, 'M4 4h16v16H4z M8 9h8 M8 14h5'],
  [
    'unassigned',
    'Sin asignar',
    (t) => open(t) && !t.assigned,
    'M16 20v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2 M13 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0 M16 10h6 M19 7v6',
  ],
  ['blocked', 'Bloqueadas', (t) => t.status === 'blocked', 'M9 3h6l6 6v6l-6 6H9l-6-6V9z M12 8v5 M12 16h.01'],
  ['adjustments', 'Con ajustes', (t) => t.adjustments, 'M4 9h10a6 6 0 0 1 0 12h-4 M10 3 4 9l6 6'],
  ['waiting', 'Por responder', (t) => t.waiting, 'M4 4h16v13H9l-5 4z M8 9h8 M8 12h5'],
  [
    'awaiting',
    'Por aprobar',
    (t) => t.status === 'awaiting',
    'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2',
  ],
];
const choices = [
  ['all', 'Todas las tareas', () => true],
  ...metrics,
  ['new', 'Nuevas', (t) => t.status === 'new'],
  ['doing', 'En curso', (t) => t.status === 'doing'],
  ['verify', 'En pruebas', (t) => t.status === 'verify'],
  ['done', 'Finalizadas', (t) => !open(t)],
  ['approved', 'Aprobadas por el cliente', (t) => t.approved],
  ['technical', 'Verificación interna', (t) => !open(t) && !t.approved],
];

function el(tag, value, style) {
  const node = document.createElement(tag);
  if (value != null) node.textContent = value;
  if (style) node.className = style;
  return node;
}
function icon(d) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}
function action(title, fn, style) {
  const b = el('button', title, style);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
function link(title, project, panel = '', style = 'op-link') {
  const a = el('a', title, style);
  if (/^[a-z][a-z0-9-]{0,49}$/.test(project))
    a.href = '/board?project=' + encodeURIComponent(project) + (panel ? '#panel=' + panel : '');
  return a;
}
function dropdown(label, pairs, fn) {
  const s = el('select');
  s.setAttribute('aria-label', label);
  for (const [key, name] of pairs) s.add(new Option(name, key));
  s.onchange = () => fn(s.value);
  return s;
}
const key = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const expired = (p, now) => p.endsAt != null && p.endsAt <= now;
const soon = (p, now) => p.endsAt > now && p.endsAt - now <= 7 * day;
const active = (p, now) => p.enabled && !expired(p, now) && !p.unreadable;
const count = (n, one, many) => n + ' ' + (n === 1 ? one : many);

function projectRow(p, now, openTasks) {
  const row = el('article', null, 'op-row');
  const name = el('div', null, 'op-name');
  const heading = el('h3');
  heading.append(p.id ? link(p.title, p.id, '', 'op-title') : el('span', p.title));
  name.append(heading, el('span', p.domain, 'op-muted'));
  const past = expired(p, now);
  const badge = p.unreadable ? 'Sin datos' : past ? 'Vencido' : p.enabled ? 'Activo' : 'En pausa';
  name.append(
    el('span', badge, 'op-badge ' + (active(p, now) ? 'op-live' : p.unreadable ? 'op-warning' : '')),
  );
  const round = el('div', null, 'op-round');
  const tasks = el('div', null, 'op-tasks');
  const access = el('div', null, 'op-access');
  const actions = el('div', null, 'op-actions');
  row.append(name, round, tasks, access, actions);
  if (p.unreadable) {
    round.append(
      el('strong', 'Resumen no disponible'),
      el('span', 'Pulsa Actualizar para reintentar.', 'op-muted'),
    );
    tasks.textContent = access.textContent = '—';
  } else {
    if (p.round) {
      const r = p.round;
      round.append(
        el('strong', 'Ronda ' + r.id + ' · ' + r.name),
        el('span', [r.release, phases[r.phase]].filter(Boolean).join(' · '), 'op-muted'),
      );
      if (r.total) {
        const bar = el('progress');
        bar.max = r.total;
        bar.value = r.approved;
        bar.setAttribute('aria-label', 'Aprobaciones de la ronda de ' + p.title);
        round.append(bar, el('span', r.approved + ' de ' + r.total + ' aprobados', 'op-muted'));
      } else round.append(el('span', 'Sin reportes en esta ronda', 'op-muted'));
    } else
      round.append(
        el('strong', past ? 'Plazo terminado' : 'Sin ronda'),
        el('span', count(p.pages, 'página registrada', 'páginas registradas'), 'op-muted'),
      );
    if (past) tasks.append(el('span', 'Reportes vencidos', 'op-muted'));
    else {
      const todo = p.tickets.filter(open);
      const high = todo.filter((t) => t.impact === 'high').length;
      const pending = action(
        count(todo.length, 'pendiente', 'pendientes'),
        () => openTasks(p.id, 'pending'),
        'op-text',
      );
      pending.setAttribute('aria-label', pending.textContent + ' de ' + p.title);
      tasks.append(pending);
      if (high) tasks.append(el('span', high + ' de impacto alto', 'op-high'));
      const total = action(
        'Ver ' + count(p.tickets.length, 'tarea', 'tareas'),
        () => openTasks(p.id, 'all'),
        'op-all',
      );
      total.setAttribute('aria-label', total.textContent + ' de ' + p.title);
      tasks.append(total);
    }
    access.append(
      el(
        'strong',
        past
          ? 'Acceso vencido'
          : !p.enabled
            ? 'Acceso en pausa'
            : p.clients.active + ' de ' + count(p.clients.total, 'acceso vigente', 'accesos vigentes'),
      ),
    );
    if (!p.enabled || past)
      access.append(
        el('span', count(p.clients.total, 'cliente registrado', 'clientes registrados'), 'op-muted'),
      );
    const due = p.endsAt
      ? (past ? 'Venció el ' : 'Vence el ') + date.format(p.endsAt * 1000)
      : 'Plazo sin iniciar';
    access.append(el('span', due, soon(p, now) ? 'op-high' : 'op-muted'));
    if (soon(p, now)) access.append(el('span', 'Quedan 7 días o menos', 'op-high'));
  }
  if (p.id) {
    actions.append(
      link('Tablero', p.id, '', 'op-board'),
      link('Clientes', p.id, 'clients'),
      link('Configuración', p.id, 'settings'),
    );
    for (const a of actions.children) a.setAttribute('aria-label', a.textContent + ' de ' + p.title);
  }
  return row;
}

export function mountOverview({ root, state, filters }) {
  const { projects, now, project } = state;
  const defaults = { view: 'projects', site: 'all', query: '', task: 'all', impact: 'all', selected: '' };
  const f = filters ?? { ...defaults };
  if (!projects.some((p) => p.id === f.selected)) f.selected = '';
  const readable = projects.filter((p) => !p.unreadable);
  const missing = projects.length - readable.length;
  const rows = readable.flatMap((project) => project.tickets.map((ticket) => ({ project, ticket })));
  const intro = el('div', null, 'op-intro');
  const title = el('div');
  title.append(
    el('small', 'Administración · TEST'),
    el('h1', 'Proyectos de QA'),
    el(
      'p',
      count(projects.length, 'proyecto', 'proyectos') +
        ' · ' +
        count(projects.filter((p) => active(p, now)).length, 'activo', 'activos') +
        ' · Actualizado el ' +
        clock.format(now * 1000) +
        '\u00a0CT',
      'op-muted',
    ),
  );
  const shortcuts = el('div', null, 'op-actions');
  const notifications = el('a', 'Notificaciones', 'op-board');
  notifications.href = '#notifications';
  notifications.prepend(icon('M18 8a6 6 0 0 0-12 0c0 6-2 7-3 9h18c-1-2-3-3-3-9 M10 21h4'));
  const work = el('a', 'Mi trabajo', 'op-board');
  work.href = '#work';
  work.prepend(icon('M9 6H5v15h14V6h-4 M9 3h6v5H9z M8 14l3 3 5-6'));
  shortcuts.append(work, notifications, link('+ Agregar sitio', project, 'new', 'op-create'));
  intro.append(title, shortcuts);
  const summary = el('div', null, 'op-metrics');
  function tasks(selected, task) {
    Object.assign(f, defaults, { selected, task, view: 'tasks' });
    paint();
    byTicket.focus({ preventScroll: true });
    tabs.scrollIntoView({ block: 'start' });
  }
  for (const [id, label, match, path] of metrics) {
    const card = action('', () => tasks('', id), 'op-metric op-' + id);
    card.dataset.metric = id;
    card.append(icon(path), el('span', label), el('strong', rows.filter((r) => match(r.ticket)).length));
    summary.append(card);
  }
  const note = el('div', null, 'op-caption');
  const done = action(
    count(rows.filter((r) => !open(r.ticket)).length, 'finalizada', 'finalizadas'),
    () => tasks('', 'done'),
    'op-inline',
  );
  const approved = action(
    count(
      rows.filter((r) => r.ticket.approved).length,
      'aprobada por el cliente',
      'aprobadas por el cliente',
    ),
    () => tasks('', 'approved'),
    'op-inline',
  );
  note.append(
    el('span', count(rows.length, 'tarea', 'tareas') + ' en total'),
    done,
    approved,
    el('span', 'Incluye sitios en pausa. Una tarea puede aparecer en varios indicadores.'),
  );
  const tabs = el('div', null, 'op-tabs');
  const list = el('div', null, 'op-list'),
    queue = el('div');
  const results = el('div', null, 'op-results');
  const toolbar = el('div', null, 'op-toolbar');
  const query = el('input');
  query.type = 'search';
  query.autocomplete = 'off';
  query.oninput = () => {
    f.query = query.value;
    paint();
  };
  const projectFilter = dropdown(
    'Estado del proyecto',
    [
      ['all', 'Todos los estados'],
      ['active', 'Activos'],
      ['paused', 'En pausa'],
      ['soon', 'Vencen en 7 días o menos'],
      ['expired', 'Vencidos'],
      ['missing', 'Sin datos'],
    ],
    (v) => {
      f.site = v;
      paint();
    },
  );
  const siteSelect = dropdown(
    'Proyecto de la tarea',
    [
      ['', 'Todos los proyectos'],
      ...readable.map((p) => [
        p.id,
        readable.some((other) => other.id !== p.id && other.title === p.title)
          ? p.title + ' · ' + p.domain
          : p.title,
      ]),
    ],
    (v) => {
      f.selected = v;
      paint();
    },
  );
  const taskFilter = dropdown('Estado de la tarea', choices, (v) => {
    f.task = v;
    paint();
  });
  const impact = dropdown(
    'Impacto de la tarea',
    [
      ['all', 'Todo impacto'],
      ['high', 'Alto'],
      ['medium', 'Medio'],
      ['low', 'Bajo'],
    ],
    (v) => {
      f.impact = v;
      paint();
    },
  );
  const clear = action(
    'Limpiar filtros',
    () => {
      Object.assign(f, defaults, { view: f.view });
      paint();
      query.focus();
    },
    'op-reset',
  );
  toolbar.append(query, projectFilter, siteSelect, taskFilter, impact, clear);
  const tab = (view, text) =>
    action(
      text,
      () => {
        if (f.view === view) return;
        Object.assign(f, defaults, { view });
        paint();
      },
      'op-tab',
    );
  const bySite = tab('projects', 'Proyectos'),
    byTicket = tab('tasks', 'Tareas');
  tabs.append(bySite, byTicket);
  const status = el('span', null, 'op-muted');
  status.setAttribute('role', 'status');
  results.append(tabs, status);
  root.replaceChildren(intro);
  if (missing) {
    const warning = el(
      'p',
      count(missing, 'proyecto sin datos', 'proyectos sin datos') +
        '. Sus tareas no se incluyen en los totales. Actualiza para volver a consultar.',
      'op-partial',
    );
    warning.setAttribute('role', 'alert');
    root.append(warning);
  }
  root.append(summary, note, results, toolbar, list, queue);
  function paint() {
    const show = f.view === 'projects';
    bySite.setAttribute('aria-pressed', String(show));
    byTicket.setAttribute('aria-pressed', String(!show));
    for (const card of summary.children)
      card.setAttribute('aria-pressed', String(!show && card.dataset.metric === f.task && !f.selected));
    list.hidden = projectFilter.hidden = !show;
    queue.hidden = taskFilter.hidden = siteSelect.hidden = impact.hidden = show;
    query.placeholder = show ? 'Buscar proyecto o dominio' : 'Buscar folio, proyecto o dominio';
    query.setAttribute('aria-label', query.placeholder);
    if (query.value !== f.query) query.value = f.query;
    projectFilter.value = f.site;
    siteSelect.value = f.selected;
    taskFilter.value = f.task;
    impact.value = f.impact;
    const term = key(f.query);
    const hit = (p) => key(p.title + ' ' + p.domain).includes(term);
    if (!show) {
      list.replaceChildren();
      const match = choices.find(([id]) => id === f.task)[2];
      const filtered = rows.filter(
        ({ project: p, ticket: t }) =>
          (!f.selected || p.id === f.selected) &&
          match(t) &&
          (f.impact === 'all' || t.impact === f.impact) &&
          (hit(p) || key(t.id).includes(term)),
      );
      status.textContent = filtered.length + ' de ' + count(rows.length, 'tarea', 'tareas');
      mountQueue({ root: queue, rows: filtered });
      return;
    }
    queue.replaceChildren();
    const found = projects.filter(
      (p) =>
        hit(p) &&
        {
          all: true,
          active: active(p, now),
          paused: !p.unreadable && !p.enabled && !expired(p, now),
          expired: !p.unreadable && expired(p, now),
          soon: !p.unreadable && soon(p, now),
          missing: p.unreadable,
        }[f.site],
    );
    status.textContent = found.length + ' de ' + count(projects.length, 'proyecto', 'proyectos');
    const headings = el('div', null, 'op-columns');
    for (const h of ['Proyecto', 'Última ronda', 'Tareas', 'Accesos y plazo', 'Administrar'])
      headings.append(el('span', h));
    list.replaceChildren(headings, ...found.map((p) => projectRow(p, now, tasks)));
    if (!found.length)
      list.replaceChildren(
        el(
          'p',
          projects.length ? 'No hay proyectos con estos filtros.' : 'Todavía no hay sitios registrados.',
          'op-empty',
        ),
      );
  }
  paint();
  return f;
}
