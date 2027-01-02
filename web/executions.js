// Human supervisors see the latest work reported by an assistant, independently of the client workflow.
const modes = { investigate: 'Investigar', implement: 'Implementar', review: 'Revisar' };
const stages = {
  assigned: 'Por iniciar',
  running: 'En curso',
  testing: 'En pruebas',
  review: 'Por revisar',
  blocked: 'Bloqueada',
  cancelled: 'Cancelada',
  stale: 'Versión anterior',
  paused: 'En pausa',
  waiting: 'Fuera de la bandeja',
};
const tabs = {
  all: 'Todas',
  assigned: 'Por iniciar',
  active: 'En curso',
  blocked: 'Bloqueadas',
  review: 'Por revisar',
  past: 'Historial',
};
const qaStatuses = {
  new: 'Nuevo',
  doing: 'En curso',
  verify: 'En pruebas',
  awaiting: 'Por aprobar',
  blocked: 'Bloqueado',
  done: 'Finalizado',
};
const clock = new Intl.DateTimeFormat('es-MX', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'America/Chicago',
  hourCycle: 'h23',
});
const when = (iso) => clock.format(new Date(iso)) + ' CT';
const normalized = (v) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
function box(cls, ...kids) {
  const node = el('div', null, cls);
  node.append(...kids);
  return node;
}
function button(text, handler, cls) {
  const node = el('button', text, cls);
  node.type = 'button';
  node.onclick = handler;
  return node;
}
function link(text, url) {
  const node = el('a', text);
  node.href = url;
  return node;
}
function labeled(text, input) {
  const label = el('label', text);
  label.append(input);
  return label;
}
function notice(cls = 'ex-muted') {
  const node = el('p', '', cls);
  node.setAttribute('role', 'status');
  return node;
}
function eligible(p, t) {
  return (
    p.enabled &&
    ['new', 'doing'].includes(t.status) &&
    t.waiting === false &&
    !t.issuePending &&
    !['open', 'merged'].includes(t.prState)
  );
}
function group(stage) {
  if (stage === 'running' || stage === 'testing') return 'active';
  return ['assigned', 'blocked', 'review'].includes(stage) ? stage : 'past';
}
function collect(projects) {
  const result = [];
  for (const p of projects)
    for (const t of p.tickets) {
      const run = t.execution;
      const separate =
        run &&
        (run.stale ||
          run.revision !== t.revision ||
          run.workVersion !== t.workVersion ||
          run.assistant !== t.assistant ||
          run.assistantMode !== t.assistantMode);
      function add(execution, phase) {
        const provider = execution?.assistant || t.assistant;
        const mode = execution?.assistantMode || t.assistantMode;
        const stage = !p.enabled ? 'paused' : phase;
        const key = [p.id, t.id, phase === 'stale' ? execution.executionId : 'current'].join('/');
        const search = normalized([t.id, t.context, t.assignee, p.title, provider, modes[mode]].join(' '));
        result.push({ p, t, key, provider, mode, run: execution, stage, kind: group(stage), search });
      }
      if (run) add(run, separate ? 'stale' : run.status);
      if (t.assistant && (!run || separate)) add(null, eligible(p, t) ? 'assigned' : 'waiting');
    }
  const order = ['blocked', 'review', 'active', 'assigned', 'past'];
  return result.sort(
    (a, b) =>
      order.indexOf(a.kind) - order.indexOf(b.kind) ||
      (b.run?.updatedAt || b.t.updatedAt).localeCompare(a.run?.updatedAt || a.t.updatedAt) ||
      a.key.localeCompare(b.key),
  );
}

function reportCounts(entry) {
  const total = entry.passed + entry.failed + entry.skipped;
  return total
    ? entry.passed + ' correctas · ' + entry.failed + ' fallidas · ' + entry.skipped + ' omitidas'
    : 'Sin resultados de pruebas';
}
function testResults(run) {
  const area = box('ex-checks');
  const counts = [
    ['Correctas', 'passed'],
    ['Fallidas', 'failed'],
    ['Omitidas', 'skipped'],
  ];
  for (const [label, key] of counts) {
    const value = el('b', String(run[key]));
    area.append(box(run[key] ? 'ex-' + key : '', value, el('span', label)));
  }
  area.setAttribute('aria-label', 'Pruebas informadas por la IA');
  return area;
}
function activity(run) {
  const section = el('details', null, 'ex-record');
  const list = el('ol');
  for (const item of [...run.history].reverse()) {
    const event = el('li');
    event.append(box('ex-row', el('b', stages[item.status]), el('span', when(item.at), 'ex-muted')));
    if (item.summary) event.append(el('p', item.summary));
    event.append(el('span', reportCounts(item), 'ex-muted'));
    list.append(event);
  }
  section.append(el('summary', 'Actividad reciente (' + list.children.length + ')'), list);
  return section;
}

function instructions({ p, t, provider, mode }) {
  const ref = JSON.stringify({ project: p.id, id: t.id, revision: t.revision, workVersion: t.workVersion });
  const request = el('details', null, 'ex-prompt');
  const outcome = notice();
  const prompt = el(
    'p',
    [
      'Consulta qa_get_work_context con ' +
        ref +
        '. Confirma que la tarea sigue disponible y asignada a ' +
        provider +
        ' para ' +
        modes[mode].toLowerCase() +
        '.',
      'Pide al equipo el objetivo, los criterios y el repositorio autorizado antes de comenzar. Si falta acceso o cambió el encargo, detente.',
      'Usa qa_start_execution con ' +
        ref +
        '. Conserva executionId y sequence. Si otra ejecución está activa, consulta al equipo.',
      mode === 'implement'
        ? 'Implementa solo el cambio autorizado y ejecuta las pruebas aplicables.'
        : 'Limítate a ' + modes[mode].toLowerCase() + ' sin editar archivos.',
      'Usa qa_report_execution con la última sequence y los totales reales de pruebas. Termina en review para revisión humana solo si no hay fallos y, al implementar, pasó al menos una prueba. Si falta algo, usa blocked.',
      'Omite datos privados y credenciales. No publiques, envíes mensajes, despliegues ni cambies el estado del reporte.',
    ].join('\n\n'),
  );
  const copy = button(
    'Copiar instrucciones',
    async () => {
      try {
        await navigator.clipboard.writeText(prompt.textContent);
        outcome.textContent = 'Texto copiado. Pégalo en el asistente autorizado.';
      } catch {
        if (!prompt.isConnected) return;
        window.getSelection()?.selectAllChildren(prompt);
        outcome.textContent = 'Selecciona y copia el texto de las instrucciones.';
      }
    },
    'secondary',
  );
  request.append(el('summary', 'Instrucciones para ' + provider), prompt, copy, outcome);
  return request;
}

function card(item, cancel) {
  const { p, t, run, provider, mode, stage, key, kind } = item;
  const address = '?project=' + encodeURIComponent(p.id);
  const node = el('article', null, 'ex-card');
  node.dataset.stage = stage;
  node.dataset.key = key;
  const heading = el('h2', p.title + ' · ' + t.id);
  const title = el('small', provider + ' · ' + modes[mode]);
  const state = el('b', stages[stage], 'ex-badge');
  const account = t.assignee || 'Sin asignar';
  node.append(box('ex-row', title, state), heading);
  if (t.context) node.append(el('p', t.context, 'ex-context'));
  node.append(
    box('ex-owner', el('span', 'Responsable · ' + account), el('span', 'QA · ' + qaStatuses[t.status])),
  );
  if (run) {
    node.append(el('p', 'Último informe · ' + when(run.updatedAt), 'ex-muted'));
    if (run.summary) node.append(el('p', run.summary, 'ex-summary'));
    if (run.passed + run.failed + run.skipped > 0) node.append(testResults(run));
    else node.append(el('p', reportCounts(run), 'ex-muted'));
    if (kind === 'past' && stages[run.status] !== stages[stage])
      node.append(
        el('p', 'Última etapa · ' + stages[run.status] + ' · Revisión ' + run.revision, 'ex-muted'),
      );
    node.append(activity(run));
  }
  if (stage === 'assigned') {
    node.append(
      el(
        'p',
        'Autoriza el registro de ejecuciones al conectar la IA. Comparte solo el encargo que hayas revisado.',
        'ex-muted',
      ),
      instructions(item),
    );
  }
  if (stage === 'review')
    node.append(el('p', 'Revisa los cambios y las pruebas antes de actualizar el reporte.', 'ex-hint'));
  if (stage === 'blocked')
    node.append(el('p', 'Revisa el último informe y decide cómo continuar.', 'ex-hint'));
  if (stage === 'waiting')
    node.append(el('p', 'Revisa el estado del folio y los pendientes en Mi trabajo.', 'ex-muted'));
  if (stage === 'stale')
    node.append(
      el(
        'p',
        'Cambió el folio o su planificación. Este informe corresponde al encargo anterior.',
        'ex-muted',
      ),
    );
  if (['blocked', 'cancelled', 'review'].includes(stage) && eligible(p, t)) {
    node.append(el('p', 'Para repetir la ejecución, revisa la tarea y guarda de nuevo el plan.', 'ex-muted'));
  }
  const open = link(
    stage === 'review' ? 'Revisar reporte' : 'Abrir reporte',
    '/board' + address + '#ticket=' + encodeURIComponent(t.id),
  );
  const actions = box(
    'ex-actions',
    open,
    link('Ver tarea', '/projects' + address + '#work/' + encodeURIComponent(t.id)),
  );
  if (kind === 'active' && eligible(p, t)) {
    const stop = button('Cancelar ejecución', () => cancel(item, stop), 'ex-cancel');
    actions.append(stop);
  }
  node.append(actions);
  return node;
}

export function renderExecutions(root, state, { post, snapshot }) {
  const panel = el('section', null, 'executions');
  const nav = el('nav');
  nav.append(
    link('← Mi trabajo', '#work'),
    link('Asistentes', '/assistants'),
    link('Entregas', '#deliveries'),
  );
  const indicator = notice();
  const help = el(
    'p',
    'La IA informa los avances y las pruebas. El equipo revisa los resultados y decide cuándo cambiar el estado del reporte.',
    'ex-lead',
  );
  const heading = el('h1', 'Ejecuciones de IA');
  const controls = box('ex-tabs');
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Etapa');
  const project = el('select');
  const provider = el('select');
  const query = el('input');
  query.type = 'search';
  query.maxLength = 120;
  query.placeholder = 'Folio o responsable';
  provider.add(new Option('Todas las IA', ''));
  for (const name of ['Claude', 'ChatGPT', 'Gemini', 'Gemini CLI']) provider.add(new Option(name, name));
  const filters = box(
    'ex-filters',
    labeled('Proyecto', project),
    labeled('Asistente IA', provider),
    labeled('Buscar', query),
  );
  const warning = el('p', '', 'ex-hint');
  const count = notice(),
    feedback = notice('ex-note');
  const list = box('ex-list');
  const pages = box('ex-pages');
  const previous = button('Anterior', () => turn(-1), 'secondary');
  const next = button('Siguiente', () => turn(1), 'secondary');
  const number = el('span');
  pages.append(previous, number, next);
  const total = 12;
  let disposed = false,
    tab = 'all',
    page = 0,
    request = false,
    writing = false,
    timer,
    updatedAt = 0,
    lastSuccess = '';
  let records = [];
  const live = () => !disposed && panel.isConnected && location.hash === '#executions';
  for (const [value, label] of Object.entries(tabs)) {
    const node = button(
      label,
      () => {
        tab = value;
        filter();
      },
      'ex-tab',
    );
    node.dataset.kind = value;
    node.append(el('b'));
    controls.append(node);
  }
  function filter() {
    page = 0;
    draw();
  }
  function turn(delta) {
    page += delta;
    draw();
    count.focus({ preventScroll: true });
    count.scrollIntoView({ block: 'start' });
  }
  count.tabIndex = -1;
  for (const field of [provider, project]) field.onchange = filter;
  query.oninput = filter;
  const clear = button(
    'Limpiar filtros',
    () => {
      project.value = provider.value = query.value = '';
      tab = 'all';
      filter();
    },
    'secondary',
  );
  function draw() {
    const term = normalized(query.value);
    const selection = records.filter(
      ({ p, provider: agent, search }) =>
        (!project.value || p.id === project.value) &&
        (!provider.value || agent === provider.value) &&
        (!term || search.includes(term)),
    );
    for (const node of controls.children) {
      const key = node.dataset.kind;
      node.setAttribute('aria-pressed', String(tab === key));
      node.lastElementChild.textContent = String(
        key === 'all' ? selection.length : selection.filter((x) => x.kind === key).length,
      );
    }
    const visible = selection.filter((x) => tab === 'all' || x.kind === tab);
    const last = Math.max(1, Math.ceil(visible.length / total));
    page = Math.min(last - 1, Math.max(page, 0));
    pages.hidden = last <= 1;
    previous.disabled = page === 0;
    next.disabled = page === last - 1;
    number.textContent = 'Página ' + (page + 1) + ' de ' + last;
    count.textContent = visible.length === 1 ? '1 registro' : visible.length + ' registros';
    const active = document.activeElement;
    const focused = active?.closest('.ex-card');
    const controlsOf = (node) => [...node.querySelectorAll('a,button,summary')];
    const expanded = new Set(
      [...list.querySelectorAll('details[open]')].map(
        (x) => x.closest('article').dataset.key + '/' + x.className,
      ),
    );
    const nodes = visible.slice(page * total, (page + 1) * total).map((item) => card(item, cancel));
    for (const node of nodes)
      for (const d of node.querySelectorAll('details'))
        d.open = expanded.has(node.dataset.key + '/' + d.className);
    if (!nodes.length) {
      const empty = box('ex-empty', el('h2', records.length ? 'Sin coincidencias' : 'Sin encargos de IA'));
      empty.append(
        el(
          'p',
          records.length
            ? 'Prueba otra etapa o limpia los filtros.'
            : 'Abre Editar en Mi trabajo y elige un asistente y su encargo. Para registrar avances, autoriza las ejecuciones al conectar el asistente.',
        ),
      );
      if (!records.length) empty.append(link('Ir a Mi trabajo', '#work'));
      nodes.push(empty);
    }
    list.replaceChildren(...nodes);
    if (focused) {
      const replacement = nodes.find((n) => n.dataset.key === focused.dataset.key);
      const element =
        replacement &&
        controlsOf(replacement).find(
          (x) => x.tagName === active.tagName && x.textContent === active.textContent,
        );
      (element || count).focus({ preventScroll: true });
    }
  }
  function render(data) {
    const projects = data.projects.filter(
      (p) => !p.unreadable && !p.deferred && (p.endsAt === null || p.endsAt > data.now),
    );
    warning.hidden = projects.length === data.projects.length;
    warning.textContent =
      'Algunos proyectos vencieron o no están disponibles. Los totales incluyen solo los proyectos que pudimos consultar.';
    for (const p of data.projects.filter((p) => p.deferred))
      warning.append(
        ' ',
        link('Cargar primero ' + p.title, '/projects?project=' + encodeURIComponent(p.id) + '#executions'),
      );
    const selected = project.value;
    const options = [
      new Option('Todos los proyectos', ''),
      ...projects.map((p) => new Option(p.title, p.id)),
    ];
    if (!options.some((o) => o.value === selected) && selected)
      options.push(new Option('Proyecto no disponible', selected));
    if (
      options.length !== project.length ||
      options.some((o, i) => project.options[i].value !== o.value || project.options[i].text !== o.text)
    ) {
      project.replaceChildren(...options);
      project.value = selected;
    }
    updatedAt = Date.now();
    lastSuccess = when(data.now * 1000);
    indicator.textContent = 'Última consulta · ' + lastSuccess + ' · Actualización automática cada minuto';
    records = collect(projects);
    draw();
  }
  function schedule() {
    clearTimeout(timer);
    if (live() && !document.hidden && !writing && !request)
      timer = setTimeout(poll, Math.max(1000, 60000 - (Date.now() - updatedAt)));
  }
  async function poll() {
    if (!live() || document.hidden || request || writing) return;
    request = true;
    try {
      const fresh = await snapshot();
      if (live() && fresh) render(fresh);
    } catch {
      if (live()) {
        updatedAt = Date.now();
        indicator.textContent =
          'Sin actualización. Última consulta correcta · ' +
          lastSuccess +
          ' · Volveremos a intentarlo en un minuto.';
      }
    } finally {
      request = false;
      schedule();
    }
  }
  async function cancel({ p, t, run }, node) {
    if (!live() || document.hidden || writing) return;
    if (request) {
      feedback.textContent =
        'Actualizando los resultados. Intenta cancelar de nuevo cuando termine la consulta.';
      return;
    }
    if (
      !window.confirm(
        '¿Cancelar el registro de ' +
          t.id +
          ' en ' +
          p.title +
          '? QA dejará de aceptar informes de esta ejecución. Si el asistente sigue trabajando, detenlo también en su aplicación.',
      )
    )
      return;
    writing = true;
    node.disabled = true;
    clearTimeout(timer);
    feedback.textContent = '';
    let saved = false;
    try {
      await post('execution-cancel', p.id, {
        id: t.id,
        revision: t.revision,
        workVersion: t.workVersion,
        executionId: run.executionId,
        sequence: run.sequence,
      });
      saved = true;
      if (!live()) return;
      if (document.hidden) {
        updatedAt = 0;
        return;
      }
      const fresh = await snapshot();
      if (!live() || !fresh) return;
      render(fresh);
      feedback.textContent =
        t.id + ' · Registro cancelado. Comprueba la ejecución externa en ' + run.assistant + '.';
    } catch (error) {
      if (!live()) return;
      feedback.textContent = saved
        ? 'Se canceló el registro. Pulsa Actualizar para consultar el estado actual.'
        : error.status
          ? error.message
          : 'No se pudo confirmar la cancelación. Pulsa Actualizar antes de intentarlo de nuevo.';
    } finally {
      writing = false;
      if (live()) {
        feedback.focus({ preventScroll: true });
        feedback.scrollIntoView({ block: 'nearest' });
        schedule();
      }
    }
  }
  feedback.tabIndex = -1;
  panel.append(
    nav,
    heading,
    help,
    indicator,
    warning,
    controls,
    filters,
    box('ex-row', count, clear),
    feedback,
    list,
    pages,
  );
  root.replaceChildren(panel);
  render(state);
  document.addEventListener('visibilitychange', schedule);
  schedule();
  return () => {
    disposed = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', schedule);
  };
}
