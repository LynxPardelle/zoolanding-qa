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
const assistants = ['Claude', 'ChatGPT', 'Gemini', 'Gemini CLI'].map((name) => [name, name]);
const assistantModes = { investigate: 'Investigar', implement: 'Implementar', review: 'Revisar' };
const impacts = { high: 'alto', medium: 'medio', low: 'bajo' };
const rank = { high: 0, medium: 1, low: 2, '': 3 };
const progress = { open: 'Abierto', closed: 'Cerrado', draft: 'Borrador', merged: 'Integrado' };
const stages = {
  todo: 'Por iniciar',
  development: 'En desarrollo',
  review: 'En revisión de código',
  validation: 'Para validar',
  attention: 'Requiere atención',
};
const environments = { development: 'Desarrollo', testing: 'Testing', production: 'Producción' };
const deployments = {
  success: 'Despliegue exitoso',
  pending: 'Despliegue pendiente',
  failure: 'Despliegue fallido',
};
const unconfirmed = 'Despliegue sin confirmar';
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

// A merge is evidence of integration only. Use the server's separate deployment observation.
function deployment(t, p) {
  if (t.prState !== 'merged' || !address(t.pr, 'pull', p.repos)) return null;
  const d = t.deployment;
  if (
    !d ||
    !Object.hasOwn(environments, d.environment) ||
    !Object.hasOwn(deployments, d.state) ||
    typeof d.checkedAt !== 'string' ||
    !Number.isFinite(Date.parse(d.checkedAt))
  )
    return { state: 'unknown', label: unconfirmed };
  return {
    state: d.state,
    environment: d.environment,
    label: deployments[d.state] + ' · ' + environments[d.environment],
    checked: 'Estado informado por GitHub. Consulta del ' + clock.format(new Date(d.checkedAt)) + ' CT.',
  };
}

function deploymentBadge(observation) {
  const badge = el('span', observation.label, 'work-deploy ' + observation.state);
  if (observation.checked) badge.title = observation.checked;
  return badge;
}

async function copyPrompt(preview, status) {
  try {
    await navigator.clipboard.writeText(preview.textContent);
    status.textContent = 'Instrucciones copiadas. Pégalas en tu asistente autorizado.';
    return true;
  } catch {
    if (!preview.isConnected) return false;
    window.getSelection()?.selectAllChildren(preview);
    status.textContent = 'Copia manualmente el texto de la vista previa.';
    return false;
  }
}

// Only the implementation draft accepts operator-authored text. Keep the status prompt minimal.
function assistantPrompt(project, id, prepare) {
  const details = el('details', null, 'work-assistant');
  const query = 'Consulta qa_get_work_context con ' + JSON.stringify({ project, id });
  const prompt =
    query +
    '. Resume el avance técnico, el despliegue informado por GitHub y el estado de QA por separado. ' +
    'Si faltan datos, indícalo. Sugiere el siguiente paso sin modificar nada.';
  const preview = el('p', prompt, 'work-prompt');
  const status = el('p', null, 'op-muted');
  status.setAttribute('role', 'status');
  const copy = button('Copiar instrucciones', () => copyPrompt(preview, status), 'secondary');
  details.append(
    el('summary', 'Instrucciones para IA'),
    el(
      'p',
      'Revisa el alias del proyecto y el folio antes de compartirlos. El asistente consultará los datos guardados con tu autorización.',
      'op-muted',
    ),
    preview,
    group('work-draft', copy, link('Conectar asistentes ↗', '/assistants', 'work-gh-link', true)),
    status,
  );
  if (prepare) details.append(button('Preparar implementación', prepare, 'work-prepare'));
  return details;
}

function canPrepare(p, t) {
  return (
    p.enabled === true &&
    !t.waiting &&
    !t.issuePending &&
    ['new', 'doing', 'verify'].includes(t.status) &&
    /^[a-z][a-z0-9-]{0,49}$/.test(p.id) &&
    /^QA-\d{3}$/.test(t.id) &&
    Number.isSafeInteger(t.revision) &&
    t.revision > 0 &&
    Number.isSafeInteger(t.workVersion) &&
    t.workVersion >= 0 &&
    p.repos.every(validRepo)
  );
}

// Same eligibility as qa_list_implementation. Keep verification and code
// review separate from the queue of changes to implement.
function forImplementation(t, p) {
  return (
    canPrepare(p, t) &&
    t.waiting === false &&
    t.status !== 'verify' &&
    !['open', 'merged'].includes(t.prState)
  );
}

function planningPrompt() {
  const box = el('details', null, 'work-assistant work-plan');
  const result = el('p', null, 'op-muted');
  result.setAttribute('role', 'status');
  const prompt = el('p', null, 'work-prompt');
  const scope = select('plan-scope', [
    ['mine', 'Mis tareas'],
    ['current', 'Asignadas a esta IA'],
    ['unassigned', 'Sin asignar'],
    ['all', 'Todo el equipo'],
  ]);
  const render = () => {
    const args = JSON.stringify(
      scope.value === 'current' ? { assistant: 'current' } : { assignment: scope.value },
    );
    result.textContent = '';
    prompt.textContent =
      'Consulta qa_list_implementation con ' +
      args +
      ' y sigue nextOffset. Si partial es verdadero, indica qué información falta. ' +
      'Propón hasta tres tareas por prioridad y fecha. Para cada una confirma el proyecto, folio, revision y workVersion con qa_get_work_context. ' +
      'Si la tarea sigue lista, resume el avance, el encargo para la IA, las referencias técnicas y el siguiente paso. Incluye el enlace al editor de QA. ' +
      'Solicita el objetivo y los criterios de aceptación al equipo. No inventes requisitos ni modifiques nada.';
  };
  scope.onchange = render;
  render();
  box.append(
    el('summary', 'Pedir un plan a mi IA'),
    el(
      'p',
      'La consulta abarca todos los proyectos de la cuenta, sin los filtros de esta pantalla. Elige el alcance y revisa el texto antes de copiarlo.',
      'op-muted',
    ),
    field('Tareas para el plan', scope),
    prompt,
    group(
      'work-draft',
      button('Copiar consulta', () => copyPrompt(prompt, result), 'secondary'),
      link('Conectar asistentes ↗', '/assistants', 'work-gh-link', true),
    ),
    result,
  );
  return box;
}

function safeBriefText(value) {
  return !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}@<>{}\x60\\]|:\/\/|(?:^|[\s(])(?:\.\.?|~)?\/|www\.|\b[\w-]+\.[a-z]{2,}\b|(?:\d[ .()+-]*){8}|[a-z0-9_-]{32,}|(?:gh[pousr]_|github_pat_|AKIA|ASIA|eyJ)[\w-]+|-----BEGIN|\b(?:bearer|password|contraseña|secret|token|api[ _-]?key|clave)\s*[:= ]/iu.test(
    value.normalize('NFKC').replaceAll('\n', ' '),
  );
}

function safeBriefPath(path) {
  return (
    path.length <= 160 &&
    path.split('/').every((part) => /^[a-z0-9_][a-z0-9_.-]{0,63}$/i.test(part)) &&
    !/(?:^|[\/._-])(?:env|private|secrets?|credentials?|password|token|key|pem|pfx|p12|id_rsa|id_ed25519|kubeconfig)(?:$|[\/._-])|^www\.|\.(?:com|org|net|io|mx)(?:$|\/)|[a-z0-9_-]{32,}|(?:gh[pousr]_|github_pat_|AKIA|ASIA|eyJ)[\w-]+/i.test(
      path,
    )
  );
}

// Separate sheet and form so typed drafts never enter the assignment, ticket or Issue payload.
function implementationDraft(panel, p, t) {
  const implement = forImplementation(t, p);
  const instruction = !implement
    ? 'La tarea está en revisión. Compara el trabajo existente con los criterios y describe qué falta comprobar. No edites archivos.'
    : t.assistantMode === 'investigate'
      ? 'Investiga el problema. Explica la causa probable, cómo reproducirlo y las pruebas que propones. No edites archivos.'
      : t.assistantMode === 'review'
        ? 'Revisa el trabajo contra los criterios, indica riesgos y pruebas pendientes. No edites archivos.'
        : 'Reproduce el problema, implementa el cambio y ejecuta las pruebas aplicables. Si afecta la interfaz, comprueba escritorio y móvil. Informa qué archivos cambiaste, resultados y límites.';
  const query =
    'Consulta qa_get_work_context con ' +
    JSON.stringify({ project: p.id, id: t.id, revision: t.revision, workVersion: t.workVersion });
  const { dialog, heading, form, body, message, error, save, cancel, reset, open } = sheet(
    panel,
    'Preparar implementación',
    p.id + ' · ' + t.id + ' · Revisión ' + t.revision,
    'Vista previa',
  );
  const reference = (label, url, kind) => {
    const match = address(url, kind, p.repos);
    if (!match) return;
    const slot = p.repos.findIndex((r) => r.toLowerCase() === match[1].toLowerCase()) + 1;
    return { slot, text: label + ' #' + match[3] + ' en repositorio ' + slot };
  };
  const issue = reference('Issue', t.issue, 'issues');
  const pr = reference('PR', t.pr, 'pull');
  const refs = [issue, pr]
    .filter(Boolean)
    .map((r) => r.text)
    .join(' · ');
  const target = select(
    'destination',
    p.repos.map((r, i) => [String(i + 1), i + 1 + ' · ' + r]),
    String(pr?.slot ?? issue?.slot ?? 1),
  );
  const controls = group(
    'work-fields',
    el(
      'p',
      'Escribe solo lo que se puede compartir. Omite nombres, datos de clientes, enlaces y credenciales. El borrador se descarta al cerrar.',
      'op-muted',
    ),
  );
  if (p.repos.length) controls.append(field('Repositorio de trabajo · solo se copia el número', target));
  if (refs) controls.append(el('p', refs, 'op-muted'));
  const area = (name, label, placeholder, maxLength, rows = 2) => {
    const box = Object.assign(el('textarea'), {
      name,
      placeholder,
      maxLength,
      rows,
      autocomplete: 'off',
      spellcheck: false,
    });
    controls.append(field(label, box));
    return box;
  };
  const goal = area('goal', 'Objetivo del cambio', 'Ej. Aumentar el área táctil del botón en móvil.', 360);
  const criteria = area(
    'criteria',
    'Criterios de aceptación',
    'Un criterio por línea. Ej. El botón mide al menos 44 px de alto.',
    750,
    3,
  );
  const steps = area(
    'steps',
    'Pasos para reproducir · opcional',
    'Ej. Abrir el menú desde un teléfono.',
    500,
  );
  const files = area(
    'files',
    'Archivos a investigar · opcional',
    'Una ruta relativa por línea. Ej. src/menu.ts',
    480,
  );
  const tests = area(
    'tests',
    'Pruebas adicionales · opcional',
    'Ej. Probar con teclado y pantalla táctil.',
    500,
  );
  const preview = el('p', null, 'work-brief');
  const consent = input('confirmBrief', 'checkbox');
  const check = field('Revisé el texto y puedo compartirlo con mi asistente.', consent);
  check.className = 'work-consent';
  const result = el('p', null, 'op-muted');
  result.setAttribute('role', 'status');
  const review = group(
    'work-fields',
    el('p', 'Comprueba que la tarea y el repositorio siguen vigentes antes de copiar.', 'op-muted'),
    preview,
    check,
    result,
  );
  review.hidden = true;
  body.append(controls, review);
  const dismiss = cancel.onclick;
  controls.oninput = () => {
    message.textContent = '';
  };
  const show = (ready) => {
    if (!ready) preview.textContent = '';
    message.textContent = result.textContent = '';
    controls.hidden = ready;
    review.hidden = !ready;
    consent.checked = false;
    save.disabled = ready;
    save.textContent = ready ? 'Copiar tarea' : 'Vista previa';
    cancel.textContent = ready ? 'Editar texto' : 'Cancelar';
    cancel.onclick = ready ? () => show(false) : dismiss;
    heading.textContent = ready ? 'Revisar implementación' : 'Preparar implementación';
    heading.tabIndex = -1;
    heading.focus();
    dialog.scrollTop = 0;
  };
  consent.onchange = () => {
    save.disabled = !consent.checked;
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!review.hidden) {
      if (!consent.checked || save.disabled) return;
      save.disabled = true;
      cancel.disabled = true;
      consent.disabled = true;
      const copied = await copyPrompt(preview, result);
      consent.disabled = false;
      if (copied) reset();
      cancel.disabled = false;
      save.disabled = !consent.checked;
      return;
    }
    const text = (box) => box.value.normalize('NFC').trim();
    if (!text(goal) || !text(criteria)) return error('Completa el objetivo y los criterios de aceptación.');
    if ([goal, criteria, steps, tests].some((box) => !safeBriefText(text(box))))
      return error(
        'Usa texto simple sin enlaces, datos personales, credenciales ni rutas. Escribe los archivos en su campo.',
      );
    const paths = text(files)
      .split('\n')
      .map((path) => path.trim())
      .filter(Boolean);
    if (!paths.every(safeBriefPath))
      return error('Usa rutas relativas del repositorio sin espacios ni archivos privados.');
    const section = (label, value) =>
      value &&
      label +
        '\n' +
        value
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => '• ' + s)
          .join('\n');
    preview.textContent = [
      query +
        '. Verifica la revisión ' +
        t.revision +
        ', el proyecto activo y las referencias. Si falta acceso o la tarea cambió, detente y consulta al equipo.',
      implement && 'Si implementationReady no es verdadero, detente y consulta al equipo.',
      t.assistant &&
        'IA asignada · ' +
          t.assistant +
          ' · ' +
          assistantModes[t.assistantMode] +
          '. Si el asistente o el encargo no coinciden, consulta al equipo antes de continuar.',
      p.repos.length
        ? 'Trabaja solo en el repositorio ' +
          target.value +
          ' del proyecto. Confirma el destino con el equipo antes de editar.'
        : 'Pide al equipo el repositorio autorizado antes de editar.',
      refs,
      section('Objetivo', text(goal)),
      section('Pasos para reproducir', text(steps)),
      section('Archivos a investigar', paths.join('\n')),
      section('Criterios de aceptación', text(criteria)),
      section('Pruebas adicionales', text(tests)),
      'Lee las instrucciones del repositorio. Propón un plan con los archivos a revisar y una prueba para cada criterio.',
      instruction,
      'Conserva los cambios locales existentes. No publiques, envíes mensajes, despliegues ni modifiques QA o GitHub.',
    ]
      .filter(Boolean)
      .join('\n\n');
    show(true);
  };
  open();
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
    const controls = [...dialog.querySelectorAll('button, input, select, textarea')].filter(
      (c) => !c.disabled,
    );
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
    dialog,
    heading,
    save,
    cancel,
    message,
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
  if (t.issuePending) box.append(el('span', 'Revisar publicación', 'work-late'));
  if (t.prAuto && t.pr) box.append(el('span', 'PR detectado', 'op-muted'));
  if (!box.childElementCount) box.append(el('span', 'Sin enlaces', 'op-muted'));
  return box;
}

const aliasKey = (value) => value.trim().normalize('NFC').toLowerCase();

function editCollaborator(panel, people, person, proposed, save) {
  const { form, body, open, run, error } = sheet(
    panel,
    person ? 'Editar colaborador' : 'Agregar colaborador',
    'Directorio del equipo',
    'Guardar colaborador',
  );
  const alias = input('alias', 'text', person?.alias || proposed, 'qa-equipo');
  alias.readOnly = !!person;
  alias.autocapitalize = 'none';
  alias.spellcheck = false;
  const name = input('name', 'text', person?.name, 'Diseño web');
  for (const field of [alias, name]) {
    field.maxLength = 60;
    field.required = true;
  }
  const active = select(
    'active',
    [
      ['yes', 'Activo'],
      ['no', 'En pausa'],
    ],
    person?.active === false ? 'no' : 'yes',
  );
  body.append(
    field('Alias', alias),
    el(
      'p',
      person
        ? 'El alias identifica las tareas y se conserva al editar el nombre.'
        : 'Copia el alias que aparece en Mi trabajo de esa persona para que pueda ver sus asignaciones. Registrarlo aquí no crea una cuenta ni concede acceso.',
      'op-muted',
    ),
    field('Nombre visible', name),
    el('p', 'Usa nombres internos. Evita datos personales, direcciones y enlaces.', 'op-muted'),
    field('Estado', active),
    el('p', 'En pausa se conservan las tareas actuales y se bloquean nuevas asignaciones.', 'op-muted'),
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    const data = { alias: alias.value.trim(), name: name.value.trim(), active: active.value };
    if (!data.alias || !data.name) return error('Escribe el alias y el nombre visible.');
    if (!person && people.has(aliasKey(data.alias)))
      return error('Ya existe ese alias. Edita su registro en el directorio.');
    run(() => save(data));
  };
  open();
}

function directory(panel, people, state, rows, save, show) {
  const roster = el('section', null, 'work-roster');
  roster.id = 'work-roster';
  roster.setAttribute('aria-label', 'Directorio y carga de trabajo');
  const myself = aliasKey(state.me);
  const actions = group('work-roster-actions');
  const edit = (person, proposed = '') => editCollaborator(panel, people, person, proposed, save);
  if (!people.has(myself))
    actions.append(button('Registrar mi alias', () => edit(null, state.me), 'secondary'));
  actions.append(button('Agregar colaborador', () => edit(null)));
  const loads = new Map();
  for (const { t } of rows) {
    if (t.status === 'done') continue;
    const id = aliasKey(t.assignee);
    const counts = loads.get(id) ?? { pending: 0, late: 0, today: 0 };
    counts.pending++;
    if (t.due && t.due < state.today) counts.late++;
    if (t.due === state.today) counts.today++;
    loads.set(id, counts);
  }
  const intro = group(
    null,
    el('h2', 'Directorio del equipo'),
    el(
      'p',
      'Todos los proyectos disponibles · ' + (loads.get('')?.pending || 0) + ' sin asignar',
      'op-muted',
    ),
  );
  roster.append(group('work-roster-title', intro, actions));
  if (!people.size) {
    roster.append(
      el(
        'p',
        'Registra a tu equipo para comparar la carga de trabajo y asignar tareas por nombre.',
        'op-muted',
      ),
    );
    return roster;
  }
  const list = el('ul');
  const sorted = [...people.values()].sort(
    (a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, 'es'),
  );
  for (const person of sorted) {
    const id = aliasKey(person.alias);
    const load = loads.get(id);
    const card = el('li');
    const identity = group(
      'work-roster-person',
      el('strong', person.name),
      el('span', person.alias + (myself === id ? ' · Tú' : ''), 'op-muted'),
    );
    const status = el(
      'span',
      person.active ? 'Activo' : 'En pausa',
      'work-state ' + (person.active ? 'done' : 'paused'),
    );
    const metrics = group('work-roster-metrics');
    for (const [key, label] of [
      ['pending', 'Pendientes'],
      ['late', 'Vencidas'],
      ['today', 'Para hoy'],
    ]) {
      const total = load?.[key] || 0;
      metrics.append(
        group(null, el('span', label, 'work-key'), el('b', String(total), total ? 'work-' + key : '')),
      );
    }
    const tasks = button('Ver tareas', () => show(person.alias), 'secondary');
    tasks.setAttribute('aria-label', 'Ver tareas de ' + person.alias);
    const change = button('Editar', () => edit(person), 'op-reset');
    change.setAttribute('aria-label', 'Editar colaborador ' + person.alias);
    card.append(identity, status, metrics, group('work-roster-actions', tasks, change));
    list.append(card);
  }
  roster.append(list);
  return roster;
}

// Deliberately omit the ticket, client context, attachments and internal notes.
function composeIssue(panel, key, projectTitle, repo, { publishIssue, refresh }) {
  const { dialog, form, heading, body, save, cancel, message, open, run, error } = sheet(
    panel,
    'Crear Issue',
    projectTitle + ' · ' + key.id,
    'Vista previa',
  );
  const title = input('title', 'text', '', 'Ej. Alinear el botón en pantallas pequeñas');
  Object.assign(title, { required: true, minLength: 8, maxLength: 120 });
  const description = Object.assign(el('textarea'), {
    name: 'body',
    maxLength: 1500,
    rows: 5,
    autocomplete: 'off',
    placeholder: 'Describe el cambio y cómo comprobarlo.',
  });
  const draft = group(
    'work-fields',
    field('Título del Issue · 8 a 120 caracteres', title),
    field('Descripción opcional · hasta 1500 caracteres', description),
    el(
      'p',
      'Usa texto sencillo, sin enlaces, menciones, etiquetas HTML, credenciales ni datos de clientes.',
      'op-muted',
    ),
  );
  const confirm = input('confirm', 'checkbox', 'publish');
  const consent = field('Revisé el contenido y autorizo su publicación en este repositorio.', confirm);
  consent.className = 'work-consent';
  const preview = group('work-issue-preview');
  const review = group('work-fields', preview, consent);
  review.hidden = true;
  body.append(
    group('work-destination', el('span', 'Repositorio de destino', 'work-key'), el('strong', repo)),
    el(
      'p',
      'El Issue podría ser público. Solo se enviarán el título y la descripción que escribas aquí.',
      'work-today',
    ),
    draft,
    review,
  );
  const dismiss = cancel.onclick;
  let copy;
  const back = () => {
    copy = null;
    review.hidden = true;
    draft.hidden = false;
    confirm.checked = false;
    message.textContent = '';
    heading.textContent = 'Crear Issue';
    save.disabled = false;
    save.type = 'submit';
    save.textContent = 'Vista previa';
    save.onclick = null;
    cancel.textContent = 'Cancelar';
    cancel.onclick = dismiss;
    title.focus();
  };
  async function submit() {
    if (!confirm.checked || !copy || review.hidden) return;
    const snapshot = copy;
    await run(async () => {
      try {
        return await publishIssue({ ...key, repo, ...snapshot, confirm: 'publish' });
      } catch (e) {
        if (e.status === 400 || e.status === 422) {
          back();
          throw e;
        }
        // Never offer a blind retry if the upstream write might have succeeded.
        copy = null;
        consent.hidden = true;
        save.hidden = true;
        cancel.textContent = 'Volver al tablero';
        cancel.onclick = dismiss;
        if (refresh) dialog.addEventListener('close', refresh, { once: true });
        body.append(
          link('Revisar Issues en GitHub ↗', 'https://github.com/' + repo + '/issues', 'work-gh-link', true),
        );
        error(
          (e.status ? e.message + ' ' : '') +
            'Actualiza el tablero antes de reintentar. Si el Issue existe, pega su enlace en la tarea.',
        );
      }
    });
  }
  confirm.onchange = () => {
    save.disabled = !confirm.checked;
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!review.hidden) return;
    const name = title.value.normalize('NFC').trim(),
      text = description.value.normalize('NFC').trim();
    if (name.length < 8 || name.length > 120 || text.length > 1500)
      return error('Revisa la longitud del título y de la descripción.');
    if (/[@<>{}]|https?:|www\.|]\s*\(/i.test((name + '\n' + text).normalize('NFKC')))
      return error('Quita menciones, enlaces y etiquetas HTML antes de continuar.');
    copy = { title: name, body: text };
    preview.replaceChildren(el('strong', name));
    if (text) preview.append(el('p', text));
    draft.hidden = true;
    review.hidden = false;
    message.textContent = '';
    heading.textContent = 'Vista previa del Issue';
    cancel.textContent = 'Editar texto';
    cancel.onclick = back;
    save.textContent = 'Publicar en GitHub';
    save.type = 'button';
    save.disabled = true;
    save.onclick = submit;
    heading.tabIndex = -1;
    heading.focus();
    dialog.scrollTop = 0;
  };
  open();
}

function editTicket(panel, p, t, me, aliases, save, sync, people, issues) {
  const { github, publishIssue, resetIssue, verifyIssueAccess } = issues;
  const {
    dialog,
    form,
    body,
    open,
    run,
    error,
    dirty,
    save: saveChanges,
  } = sheet(panel, 'Editar tarea', p.title + ' · ' + t.id, 'Guardar cambios');
  body.append(
    group(
      'work-info',
      link('Abrir reporte', boardUrl(p, t), 'work-gh-link', true),
      el('span', states[t.status] + ' · Impacto ' + impacts[t.impact], 'op-muted'),
    ),
  );
  const assignee = input('assignee', 'text', t.assignee, 'Sin asignar');
  if (t.context) body.append(el('p', t.context, 'work-context'));
  if (/^[a-z][a-z0-9-]{0,49}$/.test(p.id) && /^QA-\d{3}$/.test(t.id)) {
    body.append(
      assistantPrompt(
        p.id,
        t.id,
        canPrepare(p, t) &&
          (() => {
            if (dirty()) return error('Guarda los cambios antes de preparar una implementación.');
            dialog.close();
            dialog.remove();
            implementationDraft(panel, p, t);
          }),
      ),
    );
  }
  const options = el('datalist');
  options.id = 'work-aliases';
  for (const alias of new Set([me, ...aliases])) {
    const person = people.get(aliasKey(alias));
    if (person?.active !== false) options.append(new Option(person?.name || alias, alias));
  }
  assignee.setAttribute('list', options.id);
  body.append(options);
  assignee.maxLength = 60;
  assignee.required = ['awaiting', 'done'].includes(t.status);
  const self = button(
    'Asignarme',
    () => {
      assignee.value = me;
      assignee.dispatchEvent(new Event('input'));
      assignee.focus();
    },
    'secondary',
  );
  self.disabled = people.get(aliasKey(me))?.active === false;
  if (people.size) {
    const choices = [...people.values()]
      .filter((person) => person.active)
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
    const pick = select('collaborator', [
      ['', 'Elegir del directorio'],
      ...choices.map(({ alias, name }) => [alias, name + ' · ' + alias]),
    ]);
    const display = () => {
      const person = people.get(aliasKey(assignee.value));
      pick.value = person?.active ? person.alias : '';
    };
    pick.onchange = () => {
      assignee.value = pick.value;
      assignee.focus();
    };
    assignee.oninput = display;
    display();
    body.append(field('Equipo activo', pick));
    if (people.get(aliasKey(t.assignee))?.active === false)
      body.append(el('p', 'Responsable en pausa. Puedes conservarlo o elegir a otra persona.', 'work-today'));
  }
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
  );
  const eligible = forImplementation(t, p);
  const assistant = select('assistant', [['', 'Sin IA'], ...assistants], t.assistant || '');
  const mode = select('assistantMode', Object.entries(assistantModes), t.assistantMode || 'investigate');
  if (eligible || t.assistant) {
    if (!eligible)
      for (const option of assistant.options)
        option.disabled = !!option.value && option.value !== t.assistant;
    const update = () => {
      mode.disabled = !eligible || !assistant.value;
    };
    assistant.onchange = update;
    update();
    body.append(
      group(
        'work-ai-assignment',
        group('work-pair', field('Asignar a una IA', assistant), field('Encargo', mode)),
        el(
          'p',
          eligible
            ? 'Pide a la IA conectada que consulte sus tareas. La asignación no modifica los permisos ni ejecuta cambios.'
            : 'La tarea ya no está disponible para implementar. Puedes conservar o retirar la asignación.',
          'op-muted',
        ),
      ),
    );
  }
  body.append(el('h3', 'GitHub'));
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
    const admin = github?.canRegister;
    const installed = (name) => github?.connected && github.installed?.includes(name);
    const writable = (name) => installed(name) && github.writable?.includes(name);
    const canCreate =
      admin &&
      publishIssue &&
      p.enabled &&
      !t.issue &&
      !t.issuePending &&
      !['awaiting', 'done'].includes(t.status);
    const savedIssue = address(t.issue, 'issues', repos);
    const pendingRepo =
      t.issuePending && repos.find((r) => r.toLowerCase() === t.issuePendingRepo?.toLowerCase());
    const picker = select(
      'repo',
      repos.map((r) => [r, r]),
      pendingRepo ||
        savedIssue?.[1] ||
        (canCreate && (repos.find(writable) || repos.find(installed))) ||
        repos[0],
    );
    picker.disabled = !!pendingRepo;
    const actions = group('work-draft');
    const hint = el('p', '', 'op-muted');
    const show = () => {
      if (!repos.includes(picker.value)) return;
      const repo = picker.value;
      const url = 'https://github.com/' + repo;
      actions.replaceChildren();
      hint.textContent = '';
      const check = canCreate && installed(repo) && !writable(repo) && verifyIssueAccess;
      if (canCreate && (writable(repo) || check)) {
        actions.append(
          button(
            check ? 'Verificar y crear Issue' : 'Crear Issue',
            () => {
              if (dirty()) return error('Guarda los cambios antes de crear el Issue.');
              run(async () => {
                if (check) await verifyIssueAccess(repo);
                if (!dialog.isConnected || !dialog.open) return;
                if (!writable(repo))
                  return error(
                    'La App solo tiene acceso de lectura. Habilita la escritura de Issues en GitHub o usa «Preparar Issue».',
                  );
                dialog.close();
                dialog.remove();
                composeIssue(panel, key, p.title, repo, issues);
              });
            },
            'secondary',
          ),
        );
        hint.textContent = check
          ? 'Comprobaremos el permiso del repositorio antes de abrir el borrador. Todavía no se publicará nada.'
          : 'Podrás revisar el texto antes de publicarlo en GitHub.';
      }
      if (t.issuePending) {
        actions.append(link('Revisar Issues ↗', url + '/issues', 'work-gh-link', true));
      } else if (!t.issue && !(canCreate && writable(repo))) {
        actions.append(
          link(
            'Preparar Issue ↗',
            url + '/issues/new?title=' + encodeURIComponent('Cambio ' + t.id),
            'work-gh-link',
            true,
          ),
        );
        hint.textContent ||= canCreate
          ? 'Para publicar aquí, habilita la escritura de Issues y verifica el repositorio en «GitHub App».'
          : 'El formulario de GitHub incluye solo el folio. Evita datos del cliente y pega aquí el enlace final.';
      }
      actions.append(link('Preparar PR ↗', url + '/compare', 'work-gh-link', true));
      hint.hidden = !hint.textContent;
    };
    picker.onchange = show;
    show();
    body.append(field('Repositorio de GitHub', picker), actions, hint);
    if (t.issuePending) {
      const recovery = group(
        'work-recovery',
        el('strong', 'Publicación sin confirmar'),
        el(
          'p',
          admin && p.enabled
            ? 'Espera 30 segundos y revisa los Issues abiertos y cerrados en GitHub. Si lo encuentras, pega el enlace y guarda los cambios. Desbloquea la creación solo si no existe.'
            : 'Pide a un administrador que revise en GitHub si ya existe el Issue antes de continuar.',
        ),
      );
      if (admin && p.enabled && resetIssue)
        recovery.append(
          button(
            'Desbloquear creación',
            () => {
              if (dirty()) return error('Guarda los cambios antes de desbloquear la creación.');
              if (
                window.confirm(
                  '¿Ya revisaste GitHub y confirmaste que el Issue no existe? Solo se habilitará otro intento.',
                )
              )
                run(() => resetIssue({ ...key, confirm: 'checked' }));
            },
            'secondary',
          ),
        );
      body.append(recovery);
    }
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
    if (t.issuePending && (!admin || !p.enabled)) {
      for (const control of body.querySelectorAll('input, select, button')) control.disabled = true;
      saveChanges.disabled = true;
    }
    if (savedIssue && installed(savedIssue[1])) {
      let note;
      if (t.prSuppressed)
        note =
          'La detección está desactivada para este Issue. Pega el enlace del PR para volver a vincularlo.';
      else if (t.pr) note = 'Si quitas este PR, se desactivará su detección para el Issue actual.';
      else
        note =
          'Vincula el Issue en GitHub o incluye «Closes #' +
          savedIssue[3] +
          '» en la descripción de un PR hacia la rama predeterminada. Se detecta un único PR del mismo repositorio.';
      body.append(el('p', note, 'op-muted'));
    }
    if (!t.issuePending && (t.issue || t.pr)) {
      if (stages[t.developmentState])
        body.append(el('strong', 'Avance técnico · ' + stages[t.developmentState]));
      const observed = deployment(t, p);
      if (observed)
        body.append(
          group(
            'work-cell',
            deploymentBadge(observed),
            el(
              'p',
              observed.checked || 'El PR se integró. Falta evidencia del ambiente de despliegue.',
              'op-muted',
            ),
            ...(observed.state === 'success'
              ? [
                  el(
                    'p',
                    'GitHub puede confirmar solo la generación del artefacto. Comprueba el cambio en el sitio o la aplicación.',
                    'op-muted',
                  ),
                ]
              : []),
          ),
        );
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
          (github?.automatic ? 'Sincronización automática activa. ' : '') +
            'Cerrar el Issue o integrar el PR no aprueba el reporte de QA.',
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
    const assistantMode = assistant.value ? mode.value : '';
    if (assistant.value !== (t.assistant || '') || assistantMode !== (t.assistantMode || ''))
      Object.assign(fields, { assistant: assistant.value, assistantMode });
    const person = people.get(aliasKey(fields.assignee));
    if (person?.active === false && aliasKey(fields.assignee) !== aliasKey(t.assignee))
      return error('Ese colaborador está en pausa. Elige una persona activa.');
    if (person) fields.assignee = person.active ? person.alias : t.assignee;
    if (
      (fields.issue && !address(fields.issue, 'issues', p.repos)) ||
      (fields.pr && !address(fields.pr, 'pull', p.repos))
    )
      return error(
        'Pega el enlace completo del Issue o Pull Request de uno de los repositorios registrados. Quita los parámetros y fragmentos.',
      );
    if (t.prAuto && fields.issue !== t.issue && fields.pr === t.pr)
      return error('Quita el PR detectado antes de cambiar el Issue.');
    if (
      t.issuePending &&
      (!fields.issue ||
        (t.issuePendingRepo &&
          address(fields.issue, 'issues', p.repos)?.[1].toLowerCase() !== t.issuePendingRepo.toLowerCase()))
    )
      return error('Pega el enlace del Issue de la publicación pendiente antes de guardar.');
    run(() => save({ ...key, ...fields }));
  };
  open();
}

function workRow({ p, t, observed }, edit, state, person, mark, prepare) {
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
  const owner = el(
    'span',
    person?.name || t.assignee || 'Sin asignar',
    t.assignee ? 'work-assigned' : 'op-muted',
  );
  const assigned = group('work-cell', el('span', 'Responsable', 'work-key'), owner);
  if (person) assigned.append(el('span', person.alias + (person.active ? '' : ' · En pausa'), 'op-muted'));
  if (t.assistant)
    assigned.append(el('span', t.assistant + ' · ' + assistantModes[t.assistantMode], 'work-ai-label'));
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
  if (stages[t.developmentState])
    git.append(el('span', stages[t.developmentState], 'work-stage ' + t.developmentState));
  if (observed) git.append(deploymentBadge(observed));
  const open = button('Editar', edit, 'secondary work-edit');
  open.setAttribute('aria-label', 'Editar ' + scope);
  row.append(identity, assigned, due, urgency, git, open);
  if (prepare) {
    const handoff = button('Preparar tarea', prepare);
    handoff.setAttribute('aria-label', 'Preparar tarea ' + scope);
    row.append(
      group(
        'work-implementation',
        el(
          'span',
          'Revisión ' +
            t.revision +
            ' · ' +
            (t.pr ? 'Revisar el PR vinculado' : t.issue ? 'Revisar el Issue' : 'Definir el alcance'),
        ),
        handoff,
      ),
    );
  }
  if (mark) {
    const info = group(null, el('strong', 'Nueva asignación'));
    if (t.assignmentAt) info.append(el('span', clock.format(new Date(t.assignmentAt)) + ' CT'));
    const read = button(
      'Marcar como vista',
      async () => {
        read.disabled = true;
        message.textContent = '';
        try {
          await mark({ project: p.id, id: t.id, revision: t.revision, workVersion: t.workVersion });
        } catch (err) {
          message.textContent = err.message || 'Vuelve a intentar marcar el aviso.';
        } finally {
          read.disabled = false;
        }
      },
      'secondary',
    );
    read.setAttribute('aria-label', 'Marcar como vista la asignación ' + scope);
    const message = el('span', null, 'work-late');
    message.setAttribute('role', 'alert');
    info.append(message);
    row.append(group('work-new-assignment', info, read));
    row.classList.add('work-notified');
  }
  return row;
}

export function mountWork({
  root,
  state,
  filters,
  save,
  configure,
  sync,
  verifyIssueAccess,
  publishIssue,
  resetIssue,
  refreshIssues,
  collaborator,
  acknowledge,
  assignmentMail,
  githubSettings,
  releases,
}) {
  const panel = el('section', null, 'work');
  panel.setAttribute('aria-labelledby', 'work-title');
  const projects = state.projects.filter(
    (p) => !p.unreadable && !p.deferred && (p.endsAt === null || p.endsAt > state.now),
  );
  const missing = state.projects.filter((p) => p.unreadable || p.deferred).length;
  const people = new Map((state.collaborators || []).map((person) => [aliasKey(person.alias), person]));
  const rows = projects.flatMap((p) =>
    p.tickets.map((t) => ({
      p,
      t,
      observed: deployment(t, p),
      search: normalize(
        [
          p.title,
          p.domain,
          t.id,
          t.context,
          t.assignee,
          t.assistant,
          assistantModes[t.assistantMode],
          people.get(aliasKey(t.assignee))?.name,
          t.issue,
          t.pr,
        ].join(' '),
      ),
    })),
  );
  const defaults = {
    view: 'pending',
    project: '',
    query: '',
    priority: '',
    assignee: '',
    assistant: '',
    github: '',
    order: 'due',
    offset: 0,
  };
  const f = filters ?? {};
  for (const [key, value] of Object.entries(defaults)) f[key] ??= value;
  if (!projects.some((p) => p.id === f.project)) f.project = '';
  const pending = (t) => t.status !== 'done';
  const unread = (t) =>
    pending(t) && t.assignmentUnread === true && aliasKey(t.assignee) === aliasKey(state.me);
  const notices = rows.filter(({ t }) => unread(t)).length;
  const views = {
    pending: ['Pendientes', pending],
    mine: ['Míos', (t) => pending(t) && !!t.assignee && aliasKey(t.assignee) === aliasKey(state.me)],
    unassigned: ['Sin asignar', (t) => pending(t) && !t.assignee],
    late: ['Vencidos', (t) => pending(t) && t.due && t.due < state.today],
    today: ['Para hoy', (t) => pending(t) && t.due === state.today],
    done: ['Finalizados', (t) => !pending(t)],
    implement: ['Para implementar', forImplementation],
  };
  const elevated = (a, b) => rank[a.t.priority] - rank[b.t.priority];
  const recent = (a, b) => b.t.updatedAt.localeCompare(a.t.updatedAt);
  const deadline = (a, b) => (a.t.due || 'z').localeCompare(b.t.due || 'z');
  const order = {
    due: (a, b) => deadline(a, b) || elevated(a, b) || recent(a, b),
    priority: (a, b) =>
      elevated(a, b) ||
      deadline(a, b) ||
      recent(a, b) ||
      a.p.id.localeCompare(b.p.id) ||
      a.t.id.localeCompare(b.t.id),
    recent,
  };
  const git = {
    ...Object.fromEntries(Object.keys(stages).map((key) => [key, (t) => t.developmentState === key])),
    ...Object.fromEntries(
      Object.keys(environments).map((key) => [
        'deployed-' + key,
        (_, d) => d?.state === 'success' && d.environment === key,
      ]),
    ),
    'deploy-failure': (_, d) => d?.state === 'failure',
    'deploy-pending': (_, d) => d?.state === 'pending',
    'deploy-unknown': (_, d) => d?.state === 'unknown',
    pending: (t) => !!t.issuePending,
    detected: (t) => !!t.prAuto && !!t.pr,
    none: (t) => !t.issue && !t.pr,
    issue: (t) => !!t.issue,
    pr: (t) => !!t.pr,
    open: (t) => t.issueState === 'open' || t.prState === 'open',
    merged: (t) => t.prState === 'merged',
    unchecked: (t) => (t.issue || t.pr) && !t.checkedAt,
  };
  const path = location.pathname + location.search;
  function commit(action, label, linkIssue = false) {
    return async (data) => {
      f.feedback = label;
      if (linkIssue) f.newIssue = { project: data.project, id: data.id };
      try {
        return await action(data);
      } finally {
        delete f.feedback;
        delete f.newIssue;
      }
    };
  }
  const nav = el('nav');
  nav.append(
    link('← Todos los proyectos', path, 'op-link'),
    link('Notificaciones', path + '#notifications', 'op-link'),
    link('Ejecuciones de IA', path + '#executions', 'op-link'),
    link('Entregas', path + '#deliveries', 'op-link'),
  );
  const title = el('h1', 'Mi trabajo');
  title.id = 'work-title';
  const manage = button(
    'Repositorios de GitHub',
    () => editRepositories(panel, projects, f.project, commit(configure, 'Repositorios guardados')),
    'op-board work-repos',
  );
  manage.disabled = !projects.length;
  const tools = group('work-tools');
  let roster, directoryButton;
  function toggleRoster(open) {
    f.roster = open;
    roster.hidden = !open;
    directoryButton.setAttribute('aria-expanded', String(open));
  }
  if (collaborator) {
    directoryButton = button('Directorio', () => {
      toggleRoster(!f.roster);
      if (f.roster && roster.getBoundingClientRect().top > window.innerHeight * 0.5)
        roster.scrollIntoView({ block: 'start' });
    });
    directoryButton.setAttribute('aria-controls', 'work-roster');
    tools.append(directoryButton);
    roster = directory(
      panel,
      people,
      state,
      rows,
      commit(collaborator, 'Directorio actualizado'),
      (alias) => {
        toggleRoster(false);
        setView('pending', alias);
        if (expand.getClientRects().length && !f.expanded) expand.click();
        summary.focus();
        summary.scrollIntoView({ block: 'center' });
      },
    );
    toggleRoster(!!f.roster);
  }
  if (assignmentMail)
    tools.append(button('Avisos por correo', () => assignmentMail(), 'op-board work-repos'));
  tools.append(manage);
  if (githubSettings) tools.append(button('GitHub App', () => githubSettings(), 'op-board work-repos'));
  const headline = group(
    'work-head',
    group(null, title, el('p', 'Tu alias · ' + state.me + '   /   ' + date(state.today) + ' CT', 'op-muted')),
    tools,
  );
  panel.append(nav, headline);
  if (state.github?.automatic || state.github?.connected)
    panel.append(
      el(
        'p',
        state.github.automatic ? 'GitHub · Sincronización automática activa' : 'GitHub App registrada',
        'work-connection',
      ),
    );
  if (roster) panel.append(roster);
  if (f.feedback) {
    const hint = el('p', f.feedback, 'work-saved');
    hint.setAttribute('role', 'status');
    if (f.newIssue) {
      const saved = rows.find(({ p, t }) => p.id === f.newIssue.project && t.id === f.newIssue.id);
      if (saved && address(saved.t.issue, 'issues', saved.p.repos))
        hint.append(' · ', link('Ver Issue ↗', saved.t.issue, 'work-gh-link', true));
    }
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
  const noticeTitle = el('strong');
  noticeTitle.setAttribute('role', 'status');
  const noticeButton = button(
    '',
    () => {
      if (roster) toggleRoster(false);
      const show = f.view !== 'unread';
      if (show && f.expanded && expand.getClientRects().length) expand.click();
      setView(show ? 'unread' : 'pending');
      if (show && list.getBoundingClientRect().top > window.innerHeight * 0.5)
        noticeBar.scrollIntoView({ block: 'start' });
    },
    'secondary',
  );
  const noticeBar = group('work-notices', noticeTitle, noticeButton);
  panel.append(noticeBar);
  if (releases && state.appReleases === true) {
    const checks = el('details', null, 'qa-testing');
    const title = el('summary', 'Versiones de aplicaciones en TEST');
    const rows = el('div');
    checks.append(title, rows);
    checks.hidden = true;
    noticeBar.before(checks);
    releases()
      .then((result) => {
        if (!checks.isConnected || result.registryVersion !== state.registryVersion) return;
        for (const item of result.releases) {
          const project = projects.find((p) => p.id === item.project && p.enabled && !p.unreadable);
          if (!project) continue;
          const text =
            item.state === 'matched'
              ? 'Coincide con la rama de entrega'
              : item.state === 'different'
                ? 'Se muestra otra versión'
                : 'No se pudo comprobar la versión';
          const at = new Intl.DateTimeFormat('es-MX', {
            hour: '2-digit',
            minute: '2-digit',
            timeZone: 'America/Chicago',
          }).format(new Date(item.checkedAt));
          rows.append(el('p', project.title + ' · ' + text + ' · ' + at + ' CT'));
        }
        if (!rows.childElementCount) return;
        const confirmed = result.releases.filter((r) => r.state === 'matched').length;
        title.textContent =
          'Aplicaciones en TEST · ' + confirmed + ' de ' + result.releases.length + ' versiones verificadas';
        checks.open =
          confirmed !== result.releases.length && !window.matchMedia('(max-width: 720px)').matches;
        checks.hidden = false;
      })
      .catch(() => {
        if (checks.isConnected) {
          title.textContent = 'No pudimos consultar las versiones de TEST. Pulsa Actualizar.';
          checks.hidden = false;
        }
      });
  }
  const tabs = group('work-tabs');
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', 'Vista de tareas');
  for (const [key, [label]] of Object.entries(views)) {
    const tab = button(
      null,
      () => {
        if (key === 'implement' && f.view !== key) {
          f.previousOrder = f.order;
          f.order = 'priority';
        } else if (key !== 'implement' && f.view === 'implement') {
          f.order = f.previousOrder ?? defaults.order;
        }
        toolbar.querySelector('[name=order]').value = f.order;
        f.view = key;
        refresh();
      },
      'work-tab',
    );
    tab.dataset.view = key;
    tab.append(el('span', label), el('b'));
    tabs.append(tab);
  }
  views.unread = ['Nuevas asignaciones', unread];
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
  const byAlias = new Map();
  for (const { t } of rows) if (t.assignee) byAlias.set(aliasKey(t.assignee), t.assignee);
  for (const { alias } of people.values()) byAlias.set(aliasKey(alias), alias);
  const aliases = [...byAlias.values()].sort((a, b) => a.localeCompare(b, 'es'));
  if (!aliases.includes(f.assignee)) f.assignee = '';
  filter('Buscar', input('query', 'search', '', 'Folio, página, alias o enlace'));
  filter(
    'Proyecto',
    select('project', [
      ['', 'Todos los proyectos'],
      ...projects.map((p) => [p.id, p.title + ' · ' + p.domain]),
    ]),
  );
  filter(
    'Responsable',
    select('assignee', [
      ['', 'Todos'],
      ...aliases.map((a) => {
        const person = people.get(aliasKey(a));
        return [a, person ? person.name + ' · ' + a + (person.active ? '' : ' · En pausa') : a];
      }),
    ]),
  );
  filter('Asistente IA', select('assistant', [['', 'Todos'], ['unassigned', 'Sin IA'], ...assistants]));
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
      ['detected', 'PR detectado'],
      ['pending', 'Revisar publicación'],
      ...Object.entries(stages),
      ...Object.entries(environments).map(([key, env]) => [
        'deployed-' + key,
        deployments.success + ' · ' + env,
      ]),
      ['deploy-failure', deployments.failure],
      ['deploy-pending', deployments.pending],
      ['deploy-unknown', unconfirmed],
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
  function setView(view, assignee = '') {
    Object.assign(f, defaults, { view, assignee });
    for (const control of controls) control.value = f[control.name];
    refresh();
  }
  const reset = button(
    'Limpiar filtros',
    () => {
      setView('pending');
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
  const inbox = group(
    'work-implementation-help',
    el(
      'p',
      'En Editar puedes asignar una IA para investigar, implementar o revisar. Prepara la tarea para compartirla o pide un plan a tu asistente.',
      'op-muted',
    ),
    planningPrompt(),
  );
  panel.append(tabs, expand, toolbar, inbox, group('work-result', summary, reset), list, empty, pager);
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
      people,
      {
        github: state.github,
        verifyIssueAccess,
        publishIssue: publishIssue && commit(publishIssue, t.id + ' · Issue publicado y vinculado', true),
        resetIssue: resetIssue && commit(resetIssue, t.id + ' · Creación desbloqueada'),
        refresh: refreshIssues,
      },
    );
  }
  function paint() {
    inbox.hidden = f.view !== 'implement';
    noticeBar.hidden = !notices && f.view !== 'unread';
    noticeTitle.textContent = notices
      ? notices === 1
        ? 'Tienes 1 asignación nueva'
        : 'Tienes ' + notices + ' asignaciones nuevas'
      : 'Estás al día con tus asignaciones';
    noticeButton.textContent = f.view === 'unread' ? 'Volver a pendientes' : 'Ver avisos';
    noticeButton.setAttribute('aria-pressed', String(f.view === 'unread'));
    const term = normalize(f.query);
    const count = [
      term,
      f.project,
      f.priority,
      f.github,
      f.assignee,
      f.assistant,
      f.order !== defaults.order,
    ].filter(Boolean).length;
    expand.textContent = 'Filtros y orden' + (count ? ' · ' + count : '');
    const matches = rows.filter(
      ({ p, t, search, observed }) =>
        (!f.project || p.id === f.project) &&
        (!f.assignee || aliasKey(t.assignee) === aliasKey(f.assignee)) &&
        (!f.assistant || (t.assistant || 'unassigned') === f.assistant) &&
        (!f.priority || (t.priority || 'none') === f.priority) &&
        (!f.github || git[f.github](t, observed)) &&
        (!term || search.includes(term)),
    );
    for (const tab of tabs.children) {
      const key = tab.dataset.view;
      tab.setAttribute('aria-pressed', String(f.view === key));
      tab.lastElementChild.textContent = matches.filter(({ t, p }) => views[key][1](t, p)).length;
    }
    const items = matches.filter(({ t, p }) => views[f.view][1](t, p)).sort(order[f.order]);
    const n = items.length;
    f.offset = Math.min(f.offset, Math.max(0, Math.ceil(n / size) - 1) * size);
    const visible = items.slice(f.offset, f.offset + size);
    const range = n > size ? f.offset + 1 + '–' + (f.offset + visible.length) + ' de ' : '';
    summary.textContent = range + n + (n === 1 ? ' tarea' : ' tareas') + ' · ' + views[f.view][0];
    list.replaceChildren(
      ...visible.map((item) =>
        workRow(
          item,
          () => edit(item),
          state,
          people.get(aliasKey(item.t.assignee)),
          acknowledge && unread(item.t) ? commit(acknowledge, item.t.id + ' · Asignación vista') : null,
          f.view === 'implement' ? () => implementationDraft(panel, item.p, item.t) : null,
        ),
      ),
    );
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
            : f.view === 'implement'
              ? 'Sin tareas listas. Resuelve preguntas, bloqueos y publicaciones pendientes. Las tareas en revisión de código, pruebas o aprobación quedan fuera de esta bandeja.'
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
