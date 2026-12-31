// One item per report. Never embed messages or private board details in this feed.
const events = {
  new: 'Nuevo reporte',
  reply: 'El cliente respondió',
  adjustments: 'El cliente pidió ajustes',
  approved: 'El cliente aprobó el cambio',
  question: 'Pregunta enviada al cliente',
  approval: 'En espera de aprobación',
  blocked: 'Trabajo bloqueado',
  doing: 'Trabajo en curso',
  verify: 'Cambio en pruebas',
  done: 'Trabajo finalizado',
  updated: 'Reporte actualizado',
};
const impact = { high: 'Alto', medium: 'Medio', low: 'Bajo' };
const priority = { high: 0, medium: 1, low: 2 };
const clock = new Intl.DateTimeFormat('es-MX', {
  timeZone: 'America/Chicago',
  dateStyle: 'medium',
  timeStyle: 'short',
  hourCycle: 'h23',
});
const pageSize = 12;
const normalized = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const recent = (a, b) => b.ticket.updatedAt.localeCompare(a.ticket.updatedAt);
const sort = {
  recent,
  unread: (a, b) => Number(a.ticket.read) - Number(b.ticket.read) || recent(a, b),
  impact: (a, b) => priority[a.ticket.impact] - priority[b.ticket.impact] || recent(a, b),
  oldest: (a, b) => recent(b, a),
};

function el(tag, text, style) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (style) node.className = style;
  return node;
}
function action(text, click, style) {
  const button = el('button', text, style);
  button.type = 'button';
  button.onclick = click;
  return button;
}

export function mountTeam({ root, state, filters, mark }) {
  const rows = [],
    available = [];
  let missing = 0;
  for (const project of state.projects) {
    if (project.unreadable) {
      missing++;
      continue;
    }
    if (project.endsAt !== null && project.endsAt <= state.now) continue;
    available.push(project);
    for (const ticket of project.tickets) rows.push({ project, ticket });
  }
  const defaults = { query: '', project: '', activity: '', read: 'all', order: 'recent', offset: 0 };
  const f = filters ?? { ...defaults };
  if (f.project && !available.some((p) => p.id === f.project)) f.project = '';

  const panel = el('section', null, 'team');
  panel.setAttribute('aria-labelledby', 'team-title');
  const nav = el('nav');
  nav.setAttribute('aria-label', 'Administración de QA');
  const back = el('a', '← Todos los proyectos', 'op-link');
  back.href = location.pathname + location.search;
  const assistants = el('a', 'Conectar asistentes', 'op-board');
  assistants.href = '/assistants';
  const work = el('a', 'Mi trabajo', 'op-board');
  work.href = '#work';
  nav.append(back, work, assistants);
  const title = el('h1', 'Notificaciones del equipo');
  title.id = 'team-title';
  const intro = el(
    'p',
    'La última actualización de cada reporte. Solo tú ves tus marcas de lectura.',
    'op-muted',
  );
  const at = el('span', 'Actualizado el ' + clock.format(state.now * 1000) + ' CT', 'op-muted');
  panel.append(nav, title, intro);
  if (missing) {
    const warning = el(
      'p',
      (missing === 1 ? '1 proyecto sin datos.' : missing + ' proyectos sin datos.') +
        ' Sus reportes no se incluyen en los totales. Pulsa Actualizar para volver a consultar.',
      'op-partial',
    );
    warning.setAttribute('role', 'alert');
    panel.append(warning);
  }
  const top = el('div', null, 'op-results');
  const tabs = el('div', null, 'op-tabs');
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', 'Estado de lectura');
  const modes = [
    ['all', 'Todas'],
    ['unread', 'Sin leer'],
    ['read', 'Leídas'],
  ];
  for (const [mode, label] of modes) {
    const tab = action(
      null,
      () => {
        f.read = mode;
        update();
      },
      'op-tab',
    );
    tab.dataset.read = mode;
    tab.append(el('span', label), el('b'));
    tabs.append(tab);
  }
  top.append(tabs, at);
  const toolbar = el('div', null, 'team-filters');
  toolbar.id = 'team-filters';
  const expand = action(
    '',
    () => {
      f.expanded = !f.expanded;
      expand.setAttribute('aria-expanded', String(f.expanded));
    },
    'team-expand',
  );
  expand.setAttribute('aria-expanded', String(!!f.expanded));
  expand.setAttribute('aria-controls', toolbar.id);
  function field(control, name, key) {
    const label = el('label', name);
    label.append(control);
    toolbar.append(label);
    control.value = f[key];
    control.oninput = () => {
      f[key] = control.value;
      update();
    };
    return control;
  }
  function select(name, key, options) {
    const control = el('select');
    for (const [value, text] of options) control.add(new Option(text, value));
    return field(control, name, key);
  }
  const lookup = el('input');
  lookup.type = 'search';
  lookup.placeholder = 'Folio, proyecto o dominio';
  lookup.autocomplete = 'off';
  field(lookup, 'Buscar', 'query');
  const site = select('Proyecto', 'project', [
    ['', 'Todos los proyectos'],
    ...available.map((p) => [
      p.id,
      available.some((other) => other.id !== p.id && other.title === p.title)
        ? p.title + ' · ' + p.domain
        : p.title,
    ]),
  ]);
  const event = select('Actividad', 'activity', [
    ['', 'Toda la actividad'],
    ['client', 'Respuestas, ajustes y aprobaciones'],
    ...Object.entries(events),
  ]);
  const order = select('Orden', 'order', [
    ['recent', 'Más recientes'],
    ['unread', 'Sin leer primero'],
    ['impact', 'Mayor impacto'],
    ['oldest', 'Más antiguas'],
  ]);
  const clear = action(
    'Limpiar filtros',
    () => {
      Object.assign(f, defaults);
      lookup.value = site.value = event.value = '';
      order.value = defaults.order;
      update();
      lookup.focus();
    },
    'op-reset',
  );
  toolbar.append(clear);
  const status = el('p', null, 'team-status');
  status.setAttribute('role', 'status');
  status.tabIndex = -1;
  const list = el('ul', null, 'team-list');
  list.setAttribute('aria-label', 'Reportes actualizados');
  const empty = el('p', null, 'op-empty');
  const pager = el('div', null, 'team-pager');
  const move = (delta) => {
    f.offset += delta;
    paint();
    status.focus();
  };
  const prev = action('Anterior', () => move(-pageSize), 'secondary');
  const next = action('Siguiente', () => move(pageSize), 'secondary');
  pager.append(prev, next);
  panel.append(top, expand, toolbar, status, list, empty, pager);
  root.replaceChildren(panel);

  function row({ project: p, ticket: t }, index) {
    const item = el('li');
    item.dataset.read = String(t.read);
    const identity = el('div', null, 'team-identity');
    const meta = el('div', null, 'team-meta');
    const read = el('span', t.read ? 'Leída' : 'Sin leer', 'team-read');
    const when = el('time', clock.format(new Date(t.updatedAt)) + ' CT');
    when.dateTime = t.updatedAt;
    meta.append(read, el('strong', t.id), when);
    const activity = el('h2', Object.hasOwn(events, t.activity) ? events[t.activity] : events.updated);
    const project = el('span', p.title + ' · ' + p.domain, 'op-muted');
    identity.append(meta, activity, project);

    const details = el('div', null, 'team-details');
    if (!p.enabled) details.append(el('span', 'En pausa', 'op-badge'));
    if (t.roundId) details.append(el('span', 'Ronda ' + t.roundId));
    details.append(
      el('span', 'Impacto ' + impact[t.impact].toLowerCase(), t.impact === 'high' ? 'op-high' : ''),
    );
    if (t.status !== 'done') details.append(el('span', t.assigned ? 'Asignado' : 'Sin asignar'));
    const controls = el('div', null, 'team-actions');
    if (
      /^[a-z][a-z0-9-]{0,49}$/.test(p.id) &&
      /^QA-\d{3}$/.test(t.id) &&
      Number.isSafeInteger(t.revision) &&
      t.revision > 0 &&
      typeof t.read === 'boolean'
    ) {
      const open = el('a', 'Abrir reporte', 'op-board');
      open.href = '/board?project=' + p.id + '#ticket=' + t.id;
      const scope = ' · ' + t.id + ' de ' + p.title + ' · ' + p.domain;
      open.setAttribute('aria-label', open.textContent + scope);
      const toggle = action(
        t.read ? 'Marcar como no leída' : 'Marcar como leída',
        () => {
          const input = { project: p.id, id: t.id, revision: t.revision, read: !t.read };
          mark(input, () => {
            if (!panel.isConnected) return;
            t.read = input.read;
            const focused = toggle === document.activeElement || document.activeElement === document.body;
            paint(t.id + ' de ' + p.title + ' · ' + (t.read ? 'Leída' : 'Sin leer') + '. ');
            if (focused) {
              const toggles = list.querySelectorAll('button');
              (toggles[Math.min(index, toggles.length - 1)] ?? status).focus({ preventScroll: true });
            }
          });
        },
        'op-reset',
      );
      toggle.setAttribute('aria-label', toggle.textContent + scope);
      controls.append(open, toggle);
    }
    item.append(identity, details, controls);
    return item;
  }
  function update() {
    f.offset = 0;
    paint();
  }
  function paint(feedback = '') {
    const term = normalized(f.query);
    const count = [term, f.project, f.activity, f.order !== defaults.order].filter(Boolean).length;
    expand.textContent = 'Filtros y orden' + (count ? ' · ' + count : '');
    const matches = rows.filter(
      ({ project: p, ticket: t }) =>
        (!f.project || p.id === f.project) &&
        (!term || normalized(p.title + ' ' + p.domain + ' ' + t.id).includes(term)) &&
        (!f.activity ||
          (f.activity === 'client'
            ? ['reply', 'adjustments', 'approved'].includes(t.activity)
            : t.activity === f.activity)),
    );
    const readCount = matches.filter((r) => r.ticket.read).length;
    const totals = { all: matches.length, unread: matches.length - readCount, read: readCount };
    for (const tab of tabs.children) {
      const mode = tab.dataset.read;
      tab.lastElementChild.textContent = totals[mode];
      tab.setAttribute('aria-pressed', String(f.read === mode));
    }
    const items = matches
      .filter(({ ticket: t }) => f.read === 'all' || t.read === (f.read === 'read'))
      .sort(sort[f.order]);
    const total = items.length;
    f.offset = Math.min(f.offset, Math.max(0, Math.ceil(total / pageSize) - 1) * pageSize);
    const visible = items.slice(f.offset, f.offset + pageSize);
    const range = total > pageSize ? f.offset + 1 + '–' + (f.offset + visible.length) + ' de ' : '';
    status.textContent = feedback + range + total + (total === 1 ? ' notificación' : ' notificaciones');
    list.replaceChildren(...visible.map(row));
    list.hidden = !total;
    pager.hidden = total <= pageSize;
    prev.disabled = !f.offset;
    next.disabled = f.offset + pageSize >= total;
    empty.hidden = !!total;
    empty.textContent = !rows.length
      ? 'No hay reportes disponibles en este momento.'
      : !matches.length
        ? 'No hay reportes con estos filtros.'
        : f.read === 'unread'
          ? 'Estás al día. No tienes notificaciones sin leer en esta vista.'
          : 'No hay notificaciones leídas en esta vista.';
  }
  paint();
  return f;
}
