// Only the signed-in manager page receives this projection. Keep filters in memory.
const size = 12;
const states = {
  new: 'Nuevo',
  doing: 'En curso',
  blocked: 'Bloqueado',
  verify: 'En pruebas',
  awaiting: 'Por aprobar',
  done: 'Finalizado',
};
const priorities = { high: 'Alta', medium: 'Media', low: 'Baja' };
const impacts = { high: 'alto', medium: 'medio', low: 'bajo' };
const rank = { high: 0, medium: 1, low: 2, '': 3 };
const progress = { open: 'Abierto', closed: 'Cerrado', draft: 'Borrador', merged: 'Integrado' };
const clock = new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'America/Chicago',
  hourCycle: 'h23',
});
const calendar = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const date = (value) => calendar.format(new Date(value + 'T00:00:00Z'));
const normalize = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const validRepo = (s) =>
  /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_.-]{1,100}$/i.test(s) &&
  !s.split('/')[0].includes('--') &&
  !/\/\.\.?$|\.git$/i.test(s);
const address = (url, kind, repos) => {
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(issues|pull)\/([1-9]\d{0,15})$/.exec(url);
  if (!match || !Number.isSafeInteger(Number(match[3])) || match[2] !== kind || !validRepo(match[1]))
    return null;
  return repos.some((r) => r.toLowerCase() === match[1].toLowerCase()) ? match : null;
};
function el(tag, text, style) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (style) node.className = style;
  return node;
}
function button(label, click, style) {
  const b = el('button', label, style);
  b.type = 'button';
  b.onclick = click;
  return b;
}
function link(label, href, style, external = false) {
  const a = el('a', label, style);
  a.href = href;
  if (external)
    Object.assign(a, { target: '_blank', rel: 'noopener noreferrer', referrerPolicy: 'no-referrer' });
  return a;
}
function input(name, type, value = '', placeholder = '') {
  return Object.assign(el('input'), { type, name, value, placeholder, autocomplete: 'off' });
}
function select(name, options, value) {
  const control = el('select');
  control.name = name;
  for (const [key, label] of options) control.add(new Option(label, key));
  if (value !== undefined) control.value = value;
  return control;
}
function field(label, control) {
  const wrap = el('label', label);
  wrap.append(control);
  return wrap;
}
function group(style, ...children) {
  const div = el('div', null, style);
  div.append(...children);
  return div;
}
function boardUrl(p, t) {
  return '/board?project=' + encodeURIComponent(p.id) + '#ticket=' + encodeURIComponent(t.id);
}

function sheet(panel, title, subtitle, submitLabel) {
  const dialog = el('dialog', null, 'work-dialog');
  dialog.setAttribute('aria-labelledby', 'work-editor-title');
  const heading = el('h2', title);
  heading.id = 'work-editor-title';
  const form = el('form');
  const message = el('p', null, 'work-error');
  message.setAttribute('role', 'alert');
  message.tabIndex = -1;
  const save = el('button', submitLabel);
  save.type = 'submit';
  const cancel = button('Cancelar', () => dismiss(), 'secondary');
  const close = button('×', () => dismiss(), 'work-close');
  close.setAttribute('aria-label', 'Cerrar');
  const body = el('div', null, 'work-fields');
  form.append(body, message, group('work-actions', cancel, save));
  dialog.append(close, el('small', subtitle), heading, form);
  panel.append(dialog);
  let baseline,
    pending = false;
  const values = () => JSON.stringify([...new FormData(form)].filter(([key]) => key !== 'repo'));
  const dirty = () => values() !== baseline;
  const confirmDiscard = () => !dirty() || window.confirm('¿Descartar los cambios sin guardar?');
  const protect = (e) => {
    if (pending || dirty()) {
      e.preventDefault();
      e.returnValue = true;
    }
  };
  // Fragment navigation refreshes /projects in place, bypassing beforeunload.
  dialog.addEventListener('beforeleave', (event) => {
    if (pending || !confirmDiscard()) event.preventDefault();
  });
  // The page can also be removed on expiry or sign-out without a close event.
  const observer = new MutationObserver(() => {
    if (!dialog.isConnected) cleanup();
  });
  function cleanup() {
    window.removeEventListener('beforeunload', protect);
    observer.disconnect();
  }
  function dismiss() {
    if (!pending && confirmDiscard()) dialog.close();
  }
  dialog.oncancel = (e) => {
    e.preventDefault();
    dismiss();
  };
  dialog.onclose = () => {
    cleanup();
    dialog.remove();
  };
  function error(text) {
    message.textContent = text;
    message.focus();
  }
  async function run(fn) {
    if (pending) return;
    pending = true;
    message.textContent = '';
    const controls = [...dialog.querySelectorAll('button, input, select')].filter((c) => !c.disabled);
    for (const c of controls) c.disabled = true;
    try {
      if (await fn()) dialog.close();
    } catch (e) {
      if (dialog.isConnected)
        error(e.message || 'No se pudo guardar. Comprueba tu conexión e inténtalo de nuevo.');
    } finally {
      for (const c of controls) c.disabled = false;
      pending = false;
    }
  }
  function open() {
    baseline = values();
    window.addEventListener('beforeunload', protect);
    observer.observe(document.body, { childList: true, subtree: true });
    dialog.showModal();
  }
  return {
    form,
    body,
    open,
    run,
    error,
    dirty,
    reset: () => {
      baseline = values();
    },
  };
}

function editRepositories(panel, projects, selected, configure) {
  const { form, body, open, run, error, reset } = sheet(
    panel,
    'Repositorios de GitHub',
    'Configuración por proyecto',
    'Guardar repositorios',
  );
  const picker = select(
    'project',
    projects.map((p) => [p.id, p.title + ' · ' + p.domain]),
    selected || projects[0].id,
  );
  const rows = [1, 2, 3].map((n) => input('repo' + n, 'text', '', 'organización/repositorio'));
  body.append(
    field('Proyecto', picker),
    el(
      'p',
      'Registra hasta tres repositorios por proyecto. Para quitar uno, desvincula primero sus Issues y Pull Requests.',
      'op-muted',
    ),
  );
  for (const [i, control] of rows.entries()) {
    control.spellcheck = false;
    control.maxLength = 140;
    body.append(field('Repositorio ' + (i + 1), control));
  }
  body.append(
    el(
      'p',
      'Solo se guardan los nombres. No escribas credenciales ni direcciones privadas con parámetros.',
      'op-muted',
    ),
  );
  let current;
  const entered = () => rows.map((r) => r.value.trim()).filter(Boolean);
  const load = () => {
    current = projects.find((p) => p.id === picker.value);
    rows.forEach((r, n) => (r.value = current.repos[n] || ''));
    reset();
  };
  load();
  picker.onchange = () => {
    if (
      JSON.stringify(entered()) !== JSON.stringify(current.repos) &&
      !window.confirm('¿Descartar los cambios de este proyecto?')
    ) {
      picker.value = current.id;
      return;
    }
    load();
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const entries = entered();
    if (!entries.every(validRepo))
      return error('Usa el formato organización/repositorio, sin https ni rutas adicionales.');
    if (new Set(entries.map(normalize)).size !== entries.length)
      return error('Cada repositorio debe aparecer una sola vez.');
    const payload = { project: current.id, repos: entries.join(',') };
    run(() => configure(payload));
  };
  open();
}

function gitLinks(t, p) {
  const box = group('work-links');
  for (const [type, kind, label] of [
    ['issue', 'issues', 'Issue'],
    ['pr', 'pull', 'PR'],
  ]) {
    const match = address(t[type], kind, p.repos);
    if (!match) continue;
    const state = progress[t[type + 'State']];
    const a = link(label + ' #' + match[3] + (state ? ' · ' + state : ''), t[type], 'work-gh-link', true);
    a.title =
      match[1] + (state && t.checkedAt ? ' · Consultado ' + clock.format(new Date(t.checkedAt)) + ' CT' : '');
    a.setAttribute('aria-label', a.textContent + ' · ' + a.title);
    box.append(a);
  }
  if (!box.childElementCount) box.append(el('span', 'Sin enlaces', 'op-muted'));
  return box;
}

function editTicket(panel, p, t, me, aliases, save, sync) {
  const { form, body, open, run, error, dirty } = sheet(
    panel,
    'Editar tarea',
    p.title + ' · ' + t.id,
    'Guardar cambios',
  );
  body.append(
    group(
      'work-info',
      link('Abrir reporte', boardUrl(p, t), 'work-gh-link', true),
      el('span', states[t.status] + ' · Impacto ' + impacts[t.impact], 'op-muted'),
    ),
  );
  const assignee = input('assignee', 'text', t.assignee, 'Sin asignar');
  if (t.context) body.append(el('p', t.context, 'work-context'));
  const options = el('datalist');
  options.id = 'work-aliases';
  for (const alias of new Set([me, ...aliases])) options.append(new Option(alias, alias));
  assignee.setAttribute('list', options.id);
  body.append(options);
  assignee.maxLength = 60;
  assignee.required = ['awaiting', 'done'].includes(t.status);
  const self = button(
    'Asignarme',
    () => {
      assignee.value = me;
      assignee.focus();
    },
    'secondary',
  );
  const due = input('due', 'date', t.due);
  due.min = '1000-01-01';
  due.max = '9999-12-31';
  const priority = select('priority', [['', 'Sin priorizar'], ...Object.entries(priorities)], t.priority);
  body.append(
    group('work-owner', field('Responsable', assignee), self),
    el(
      'p',
      'Usa el usuario de Cognito (qa-…) o el alias de «Mi trabajo». ' +
        (assignee.required
          ? 'El trabajo entregado requiere un responsable.'
          : 'En blanco queda sin asignar.'),
      'op-muted',
    ),
    group('work-pair', field('Fecha de compromiso', due), field('Prioridad interna', priority)),
    el('h3', 'GitHub'),
  );
  const issue = input('issue', 'url', t.issue, 'https://github.com/…/issues/123');
  const pr = input('pr', 'url', t.pr, 'https://github.com/…/pull/456');
  const key = { project: p.id, id: t.id, revision: t.revision, workVersion: t.workVersion };
  if (!p.repos.length) {
    body.append(
      el(
        'p',
        'Para vincular el trabajo, registra este proyecto desde «Repositorios de GitHub» en Mi trabajo.',
        'op-muted',
      ),
    );
  } else {
    const repos = p.repos.filter(validRepo);
    const picker = select(
      'repo',
      repos.map((r) => [r, r]),
    );
    const actions = group('work-draft');
    const show = () => {
      if (!repos.includes(picker.value)) return;
      const url = 'https://github.com/' + picker.value;
      actions.replaceChildren(
        link(
          'Preparar Issue ↗',
          url + '/issues/new?title=' + encodeURIComponent('Cambio ' + t.id),
          'work-gh-link',
          true,
        ),
        link('Preparar PR ↗', url + '/compare', 'work-gh-link', true),
      );
    };
    picker.onchange = show;
    show();
    body.append(
      field('Repositorio para preparar en GitHub', picker),
      actions,
      el(
        'p',
        'El Issue lleva solo el folio. Evita datos del cliente. Revisa la visibilidad y confirma en GitHub. Pega aquí los enlaces.',
        'op-muted',
      ),
    );
    for (const [label, node] of [
      ['Issue', issue],
      ['Pull Request', pr],
    ]) {
      node.spellcheck = false;
      const remove = button(
        'Quitar',
        () => {
          node.value = '';
          node.focus();
        },
        'op-reset',
      );
      remove.setAttribute('aria-label', 'Quitar ' + label);
      body.append(group('work-url', field(label, node), remove));
    }
    if (t.issue || t.pr) {
      const check = button(
        'Consultar estado en GitHub',
        () => {
          if (dirty()) return error('Guarda los cambios antes de consultar el estado en GitHub.');
          run(() => sync(key));
        },
        'secondary',
      );
      body.append(
        gitLinks(t, p),
        el(
          'p',
          t.checkedAt
            ? 'Última consulta el ' + clock.format(new Date(t.checkedAt)) + ' CT.'
            : 'Los enlaces aún no se han consultado.',
          'op-muted',
        ),
        el(
          'p',
          'Solo para repositorios públicos. La consulta envía a GitHub el repositorio y el número de cada enlace guardado.',
          'op-muted',
        ),
        check,
      );
    }
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    const fields = {
      assignee: assignee.value.trim(),
      due: due.value,
      priority: priority.value,
      issue: issue.value.trim(),
      pr: pr.value.trim(),
    };
    if (
      (fields.issue && !address(fields.issue, 'issues', p.repos)) ||
      (fields.pr && !address(fields.pr, 'pull', p.repos))
    )
      return error(
        'Pega el enlace completo del Issue o Pull Request de uno de los repositorios registrados. Quita los parámetros y fragmentos.',
      );
    run(() => save({ ...key, ...fields }));
  };
  open();
}

function workRow({ p, t }, edit, state) {
  const row = el('li');
  row.dataset.project = p.id;
  row.dataset.id = t.id;
  const scope = t.id + ' de ' + p.title + ' · ' + p.domain;
  const target = link(t.id, boardUrl(p, t), 'work-ticket');
  target.setAttribute('aria-label', 'Abrir ' + scope);
  const header = group('work-meta', target, el('span', states[t.status], 'work-state ' + t.status));
  const identity = group('work-identity', header, el('h2', p.title));
  if (t.context) identity.append(el('div', t.context, 'work-context'));
  identity.append(el('span', p.domain, 'op-muted'));
  if (!p.enabled) header.append(el('span', 'En pausa', 'op-badge'));
  if (t.waiting || t.adjustments)
    identity.append(el('span', t.waiting ? 'Pregunta pendiente' : 'El cliente pidió ajustes', 'op-high'));
  const owner = el('span', t.assignee || 'Sin asignar', t.assignee ? 'work-assigned' : 'op-muted');
  const assigned = group('work-cell', el('span', 'Responsable', 'work-key'), owner);
  const priority = el(
    'span',
    priorities[t.priority] || 'Sin priorizar',
    'work-priority ' + (t.priority || 'none'),
  );
  const urgency = group(
    'work-cell',
    el('span', 'Prioridad', 'work-key'),
    priority,
    el('span', 'Impacto ' + impacts[t.impact], 'op-muted'),
  );
  const due = group('work-cell', el('span', 'Compromiso', 'work-key'));
  if (t.due) {
    const when = el('time', date(t.due));
    when.dateTime = t.due;
    due.append(when);
    if (t.status !== 'done' && t.due <= state.today) {
      const missed = t.due < state.today;
      due.append(el('strong', missed ? 'Vencido' : 'Hoy', missed ? 'work-late' : 'work-today'));
    }
  } else due.append(el('span', 'Sin fecha', 'op-muted'));
  const git = group('work-cell work-git', el('span', 'GitHub', 'work-key'), gitLinks(t, p));
  const open = button('Editar', edit, 'secondary work-edit');
  open.setAttribute('aria-label', 'Editar ' + scope);
  row.append(identity, assigned, due, urgency, git, open);
  return row;
}

export function mountWork({ root, state, filters, save, configure, sync }) {
  const panel = el('section', null, 'work');
  panel.setAttribute('aria-labelledby', 'work-title');
  const projects = state.projects.filter(
    (p) => !p.unreadable && !p.deferred && (p.endsAt === null || p.endsAt > state.now),
  );
  const missing = state.projects.filter((p) => p.unreadable || p.deferred).length;
  const rows = projects.flatMap((p) =>
    p.tickets.map((t) => ({
      p,
      t,
      search: normalize([p.title, p.domain, t.id, t.context, t.assignee, t.issue, t.pr].join(' ')),
    })),
  );
  const defaults = {
    view: 'pending',
    project: '',
    query: '',
    priority: '',
    assignee: '',
    github: '',
    order: 'due',
    offset: 0,
  };
  const f = filters ?? {};
  for (const [key, value] of Object.entries(defaults)) f[key] ??= value;
  if (!projects.some((p) => p.id === f.project)) f.project = '';
  const pending = (t) => t.status !== 'done';
  const views = {
    pending: ['Pendientes', pending],
    mine: ['Míos', (t) => pending(t) && !!t.assignee && t.assignee.toLowerCase() === state.me.toLowerCase()],
    unassigned: ['Sin asignar', (t) => pending(t) && !t.assignee],
    late: ['Vencidos', (t) => pending(t) && t.due && t.due < state.today],
    today: ['Para hoy', (t) => pending(t) && t.due === state.today],
    done: ['Finalizados', (t) => !pending(t)],
  };
  const elevated = (a, b) => rank[a.t.priority] - rank[b.t.priority];
  const recent = (a, b) => b.t.updatedAt.localeCompare(a.t.updatedAt);
  const deadline = (a, b) => (a.t.due || 'z').localeCompare(b.t.due || 'z');
  const order = {
    due: (a, b) => deadline(a, b) || elevated(a, b) || recent(a, b),
    priority: (a, b) => elevated(a, b) || deadline(a, b) || recent(a, b),
    recent,
  };
  const git = {
    none: (t) => !t.issue && !t.pr,
    issue: (t) => !!t.issue,
    pr: (t) => !!t.pr,
    open: (t) => t.issueState === 'open' || t.prState === 'open',
    merged: (t) => t.prState === 'merged',
    unchecked: (t) => (t.issue || t.pr) && !t.checkedAt,
  };
  const path = location.pathname + location.search;
  function commit(action, label) {
    return async (data) => {
      f.feedback = label;
      try {
        return await action(data);
      } finally {
        delete f.feedback;
      }
    };
  }
  const nav = el('nav');
  nav.append(
    link('← Todos los proyectos', path, 'op-link'),
    link('Notificaciones', path + '#notifications', 'op-link'),
  );
  const title = el('h1', 'Mi trabajo');
  title.id = 'work-title';
  const manage = button(
    'Repositorios de GitHub',
    () => editRepositories(panel, projects, f.project, commit(configure, 'Repositorios guardados')),
    'op-board work-repos',
  );
  manage.disabled = !projects.length;
  const headline = group(
    'work-head',
    group(null, title, el('p', 'Tu alias · ' + state.me + '   /   ' + date(state.today) + ' CT', 'op-muted')),
    manage,
  );
  panel.append(nav, headline);
  if (f.feedback) {
    const hint = el('p', f.feedback, 'work-saved');
    hint.setAttribute('role', 'status');
    panel.append(hint);
  }
  if (missing) {
    const alert = el(
      'p',
      (missing === 1 ? '1 proyecto sin datos.' : missing + ' proyectos sin datos.') +
        ' Sus tareas no se cuentan. Pulsa Actualizar para reintentar.',
      'op-partial',
    );
    alert.setAttribute('role', 'alert');
    for (const p of state.projects.filter((p) => p.deferred)) {
      alert.append(
        ' ',
        link(
          'Cargar primero ' + p.title,
          '/projects?project=' + encodeURIComponent(p.id) + '#work',
          'work-gh-link',
        ),
      );
    }
    panel.append(alert);
  }
  const tabs = group('work-tabs');
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', 'Vista de tareas');
  for (const [key, [label]] of Object.entries(views)) {
    const tab = button(
      null,
      () => {
        f.view = key;
        refresh();
      },
      'work-tab',
    );
    tab.dataset.view = key;
    tab.append(el('span', label), el('b'));
    tabs.append(tab);
  }
  const toolbar = group('work-filters');
  toolbar.id = 'work-filters';
  const expand = button(
    'Filtros y orden',
    () => {
      f.expanded = !f.expanded;
      expand.setAttribute('aria-expanded', String(f.expanded));
    },
    'work-expand',
  );
  expand.setAttribute('aria-label', 'Filtros y orden');
  expand.setAttribute('aria-controls', toolbar.id);
  expand.setAttribute('aria-expanded', String(!!f.expanded));
  const controls = [];
  function filter(label, node) {
    node.value = f[node.name];
    node.oninput = () => {
      f[node.name] = node.value;
      refresh();
    };
    toolbar.append(field(label, node));
    controls.push(node);
  }
  const aliases = [...new Set(rows.map(({ t }) => t.assignee).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, 'es'),
  );
  if (!aliases.includes(f.assignee)) f.assignee = '';
  filter('Buscar', input('query', 'search', '', 'Folio, página, alias o enlace'));
  filter(
    'Proyecto',
    select('project', [
      ['', 'Todos los proyectos'],
      ...projects.map((p) => [p.id, p.title + ' · ' + p.domain]),
    ]),
  );
  filter('Responsable', select('assignee', [['', 'Todos'], ...aliases.map((a) => [a, a])]));
  filter(
    'Prioridad',
    select('priority', [['', 'Todas'], ...Object.entries(priorities), ['none', 'Sin priorizar']]),
  );
  filter(
    'GitHub',
    select('github', [
      ['', 'Todos'],
      ['none', 'Sin enlaces'],
      ['issue', 'Con Issue'],
      ['pr', 'Con PR'],
      ['unchecked', 'Sin consultar'],
      ['open', 'Issue o PR abierto'],
      ['merged', 'PR integrado'],
    ]),
  );
  filter(
    'Orden',
    select('order', [
      ['due', 'Fecha más próxima'],
      ['priority', 'Prioridad más alta'],
      ['recent', 'Última actividad'],
    ]),
  );
  const reset = button(
    'Limpiar filtros',
    () => {
      Object.assign(f, defaults);
      for (const control of controls) control.value = f[control.name];
      refresh();
      (controls[0].getClientRects().length ? controls[0] : expand).focus();
    },
    'op-reset',
  );
  const summary = el('p', null, 'work-status');
  summary.tabIndex = -1;
  summary.setAttribute('role', 'status');
  const list = el('ul', null, 'work-list');
  list.setAttribute('aria-label', 'Tareas por proyecto');
  const empty = el('p', null, 'op-empty');
  const move = (delta) => {
    f.offset += delta;
    paint();
    summary.focus();
  };
  const prev = button('Anterior', () => move(-size), 'secondary');
  const next = button('Siguiente', () => move(size), 'secondary');
  const pager = group('work-pages', prev, next);
  panel.append(tabs, expand, toolbar, group('work-result', summary, reset), list, empty, pager);
  root.replaceChildren(panel);
  function refresh() {
    f.offset = 0;
    paint();
  }
  function edit({ p, t }) {
    editTicket(
      panel,
      p,
      t,
      state.me,
      aliases,
      commit(save, t.id + ' · Cambios guardados'),
      commit(sync, t.id + ' · Estado de GitHub actualizado'),
    );
  }
  function paint() {
    const term = normalize(f.query);
    const count = [term, f.project, f.priority, f.github, f.assignee, f.order !== defaults.order].filter(
      Boolean,
    ).length;
    expand.textContent = 'Filtros y orden' + (count ? ' · ' + count : '');
    const matches = rows.filter(
      ({ p, t, search }) =>
        (!f.project || p.id === f.project) &&
        (!f.assignee || t.assignee === f.assignee) &&
        (!f.priority || (t.priority || 'none') === f.priority) &&
        (!f.github || git[f.github](t)) &&
        (!term || search.includes(term)),
    );
    for (const tab of tabs.children) {
      const key = tab.dataset.view;
      tab.setAttribute('aria-pressed', String(f.view === key));
      tab.lastElementChild.textContent = matches.filter(({ t }) => views[key][1](t)).length;
    }
    const items = matches.filter(({ t }) => views[f.view][1](t)).sort(order[f.order]);
    const n = items.length;
    f.offset = Math.min(f.offset, Math.max(0, Math.ceil(n / size) - 1) * size);
    const visible = items.slice(f.offset, f.offset + size);
    const range = n > size ? f.offset + 1 + '–' + (f.offset + visible.length) + ' de ' : '';
    summary.textContent = range + n + (n === 1 ? ' tarea' : ' tareas') + ' · ' + views[f.view][0];
    list.replaceChildren(...visible.map((item) => workRow(item, () => edit(item), state)));
    list.hidden = !n;
    pager.hidden = n <= size;
    prev.disabled = !f.offset;
    next.disabled = f.offset + size >= n;
    empty.hidden = !!n;
    empty.textContent = !projects.length
      ? 'No hay proyectos disponibles para planificar.'
      : !rows.length
        ? 'Los reportes de tus proyectos aparecerán aquí. Ya puedes configurar los repositorios de GitHub.'
        : !matches.length
          ? 'No hay coincidencias. Prueba a limpiar los filtros.'
          : f.view === 'pending'
            ? 'Sin tareas pendientes. Consulta el historial en Finalizados.'
            : f.view === 'mine'
              ? 'No tienes tareas pendientes en esta vista. En Pendientes, pulsa Editar y después Asignarme.'
              : 'No hay tareas en esta vista.';
  }
  paint();
  if (f.focus) {
    const row = rows.find(({ p, t }) => p.id === f.focus.project && t.id === f.focus.id);
    delete f.focus;
    if (row) edit(row);
    else
      summary.textContent =
        'La tarea solicitada no está disponible. Pulsa Actualizar para volver a consultar.';
  }
  return f;
}
