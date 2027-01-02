import { decisionPanel } from './decision.js';
import { inboxState, mountInbox, trackable, toggleLabel } from './inbox.js';
import { mapPages, mountMap } from './map.js';
import { previewShot } from './screenshot.js';

const byId = (id) => document.getElementById(id);
const login = byId('login');
const workspace = byId('workspace');
const email = byId('email');
const code = byId('code');
const notice = byId('notice');
const alert = byId('alert');
const reviewChanged = 'Esta revisión cambió o ya terminó. Consulta la versión actual en Mis proyectos.';
let channel;
try {
  channel = new BroadcastChannel('qa-portal-session');
} catch {
  // Some embedded browsers block cross-tab messaging. Sessions are still checked by the API.
}
const when = new Intl.DateTimeFormat('es-MX', {
  timeZone: 'America/Chicago',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const date = (value) => when.format(new Date(value)) + ' CT';
const statuses = {
  new: 'Nuevo',
  doing: 'En curso',
  blocked: 'Bloqueado',
  verify: 'En pruebas',
  awaiting: 'Por aprobar',
  done: 'Finalizado',
};
let session, detail, selected, challenge, expiry, pending;
let map, pendingReview;
let refreshRequested = false;
let view = 'projects';
let inbox = inboxState();

function closeMap() {
  map?.destroy();
  map = undefined;
}

function el(tag, text, css) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (css) node.className = css;
  return node;
}

function button(text, action, css) {
  const node = el('button', text, css);
  node.type = 'button';
  node.onclick = action;
  return node;
}

async function api(path, body) {
  const options = {
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    mode: body ? 'cors' : 'same-origin',
    signal: pending.signal,
  };
  if (body) {
    options.method = 'POST';
    options.headers = { 'content-type': 'application/json' };
    if (session) options.headers['x-qa-csrf'] = session.csrf;
    options.body = JSON.stringify(body);
  }
  const response = await fetch('/api/portal' + path, options);
  if (!response.ok) throw Object.assign(new Error('portal'), { status: response.status });
  const data = await response.json();
  if (options.signal.aborted) throw new Error('cancelled');
  return data;
}

function problem(message) {
  alert.textContent = message;
  alert.focus();
}

function busy(value) {
  document.body.setAttribute('aria-busy', String(value));
  for (const node of document.querySelectorAll(
    '#controls button, #login button, #retry, #workspace select',
  )) {
    node.disabled = value;
  }
  email.readOnly = value && !byId('request').hidden;
  code.readOnly = value && !byId('verify').hidden;
}

// Each action owns its refresh. Old responses cannot populate a new session.
async function run(action) {
  if (pending) return;
  const task = (pending = new AbortController());
  const timeout = setTimeout(() => task.abort(), 30000);
  const slow = setTimeout(() => {
    if (pending === task) notice.textContent = 'Un momento…';
  }, 600);
  busy(true);
  alert.textContent = notice.textContent = '';
  try {
    await action();
  } catch (error) {
    if (pending !== task) return;
    const { status } = error;
    if (status === 401) return reset('Tu sesión terminó. Vuelve a entrar.');
    if (session && [403, 410].includes(status)) {
      closeMap();
      workspace.replaceChildren();
      detail = selected = undefined;
      session.projects = [];
      inbox = inboxState();
      problem('Este proyecto ya no está disponible. Actualiza para consultar tus otros proyectos.');
      return;
    }
    if (status === 400 && !byId('request').hidden && !login.hidden) {
      alert.textContent = 'Escribe una dirección de correo válida.';
      email.focus();
      return;
    }
    if (!session && login.hidden) byId('retry').hidden = false;
    problem(
      status === 429
        ? 'Espera unos minutos antes de volver a intentarlo.'
        : 'No pudimos completar la consulta. Revisa tu conexión y vuelve a intentarlo.',
    );
  } finally {
    clearTimeout(timeout);
    clearTimeout(slow);
    if (pending === task && notice.textContent === 'Un momento…') notice.textContent = '';
    if (pending === task) {
      pending = undefined;
      busy(false);
      refreshReports();
    }
  }
}

function reset(message = '') {
  closeMap();
  pending?.abort();
  pending = session = detail = selected = challenge = pendingReview = undefined;
  refreshRequested = false;
  view = 'projects';
  inbox = inboxState();
  clearTimeout(expiry);
  workspace.replaceChildren();
  workspace.hidden = byId('controls').hidden = byId('retry').hidden = byId('verify').hidden = true;
  login.hidden = byId('request').hidden = false;
  code.value = email.value = alert.textContent = '';
  notice.textContent = message;
  busy(false);
}

function expiresAt(time) {
  clearTimeout(expiry);
  expiry = setTimeout(() => {
    if (Date.now() < session.expires) start();
    else reset('Tu sesión venció. Vuelve a entrar para consultar tus proyectos.');
  }, time - Date.now());
}

function draft() {
  return (
    document.querySelector('.qa-deciding textarea') ||
    Array.from(workspace.querySelectorAll('textarea')).find((input) => input.value && !input.readOnly)
  );
}

function canNavigate() {
  if (pending) return false;
  const field = draft();
  if (!field) return true;
  alert.textContent = 'Envía o descarta tu comentario antes de cambiar de vista.';
  field.focus();
  return false;
}

// The private portal can only open an owned ticket already visible to this session.
// Only revision-bound review links can survive the first sign-in, in this tab's memory.
function takeTicket() {
  if (!location.hash) return;
  const review =
    !location.search &&
    /^#review=([a-z][a-z0-9-]{0,49})\/(QA-(?!000)\d{3})\/([1-9]\d{0,15})$/.exec(location.hash);
  const match =
    !location.search && /^#project=([a-z][a-z0-9-]{0,49})&ticket=(QA-(?!000)\d{3})$/.exec(location.hash);
  history.replaceState(null, '', location.pathname);
  if (review && Number.isSafeInteger(Number(review[3])))
    return { project: review[1], ticket: review[2], revision: Number(review[3]) };
  if (match) return { project: match[1], ticket: match[2] };
}

async function home(target) {
  const data = await api('');
  if (!data.csrf || !Number.isFinite(data.expires) || !Array.isArray(data.projects))
    throw new Error('portal');
  if (session && session.csrf !== data.csrf) target = undefined;
  if (session?.csrf !== data.csrf) {
    view = 'projects';
    inbox = inboxState();
  }
  closeMap();
  session = data;
  detail = selected = undefined;
  login.hidden = byId('retry').hidden = true;
  workspace.hidden = byId('controls').hidden = false;
  session.projects = data.projects.filter((p) => p.expires > Date.now());
  expiresAt(Math.min(session.expires, ...session.projects.map((p) => p.expires)));
  overview();
  workspace.querySelector('h1').focus();
  if (!target) return;
  const summary = session.projects
    .find((p) => p.id === target.project)
    ?.tickets.find((t) => t.id === target.ticket);
  if (summary) {
    if (target.revision && (summary.status !== 'awaiting' || summary.revision !== target.revision)) {
      notice.textContent = reviewChanged;
      return;
    }
    await project(target.project, target.ticket, !!target.revision, target.revision);
  } else if (target.revision) notice.textContent = 'No encontramos esa revisión en tus proyectos actuales.';
}

function start() {
  const target = takeTicket();
  reset('Consultando tu sesión…');
  login.hidden = true;
  run(async () => {
    try {
      await home(target);
    } catch (e) {
      if (![401, 403].includes(e.status)) throw e;
      const review = e.status === 401 && !session && target?.revision ? target : undefined;
      reset();
      pendingReview = review;
    }
  });
}

byId('retry').onclick = start;
byId('request').onsubmit = (event) => {
  event.preventDefault();
  run(async () => {
    const data = await api('-request', { email: email.value.trim() });
    if (!/^[a-f0-9]{64}$/i.test(data.challenge)) throw new Error('challenge');
    challenge = data.challenge;
    byId('request').hidden = true;
    byId('verify').hidden = false;
    code.focus();
  });
};
byId('change').onclick = () => {
  if (pending) return;
  code.value = alert.textContent = '';
  challenge = pendingReview = undefined;
  byId('request').hidden = false;
  byId('verify').hidden = true;
  email.focus();
};
byId('verify').onsubmit = (event) => {
  event.preventDefault();
  run(async () => {
    try {
      await api('-confirm', { challenge, code: code.value });
    } catch (e) {
      if (![400, 403, 409].includes(e.status)) throw e;
      alert.textContent = 'El código no es válido o venció. Verifica los ocho dígitos o pide otro código.';
      code.value = '';
      code.readOnly = false;
      code.focus();
      return;
    }
    challenge = undefined;
    email.value = code.value = '';
    login.hidden = true;
    channel?.postMessage('change');
    const target = pendingReview;
    pendingReview = undefined;
    await home(target);
  });
};

byId('logout').onclick = () => {
  if (draft() && !confirm('Se descartará tu comentario sin enviar. ¿Salir del portal?')) return;
  run(async () => {
    try {
      await api('-logout', {});
    } catch (e) {
      if (e.status !== 401) {
        problem('No pudimos confirmar el cierre de sesión. Vuelve a pulsar Salir.');
        return;
      }
    }
    reset('Sesión cerrada.');
    channel?.postMessage('change');
  });
};
byId('refresh').onclick = () => {
  if (canNavigate()) run(() => (detail ? project(detail.project, selected) : home()));
};
function refreshReports() {
  // A rejected/uncertain write leaves a read-only copy for manual recovery.
  if (
    !refreshRequested ||
    !session ||
    pending ||
    draft() ||
    workspace.querySelector('dialog[open], textarea[readonly]')
  )
    return;
  refreshRequested = false;
  run(() => (detail ? project(detail.project, selected) : home()));
}
if (channel)
  channel.onmessage = ({ data }) => {
    if (data === 'change') start();
    if (data === 'reported' && session) {
      refreshRequested = true;
      refreshReports();
    }
  };
window.addEventListener('hashchange', () => {
  pendingReview = undefined;
  const target = takeTicket();
  if (session && target && !workspace.querySelector('dialog[open]') && canNavigate()) run(() => home(target));
});
window.addEventListener('beforeunload', (e) => {
  if (draft()) {
    e.preventDefault();
    e.returnValue = true;
  }
});
window.addEventListener('pagehide', () => {
  reset();
  login.hidden = true;
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) start();
});

const count = (n, name, plural = name + 's') => n + ' ' + (n === 1 ? name : plural);
const waiting = (ticket) => ticket.waiting;
const approval = (ticket) => ticket.status === 'awaiting';

// A read receipt belongs to a specific report revision. Do not acknowledge a
// newer version, a withdrawn project or a different account during navigation.
async function markRead(project, ticket) {
  const owner = pending;
  const read = !ticket.read;
  try {
    await api('-read', { project, id: ticket.id, revision: ticket.revision, read });
  } catch (e) {
    if ([401, 403, 410, 429].includes(e.status)) throw e;
    if (pending === owner && session) {
      problem(
        e.status === 409
          ? 'El reporte cambió. Actualiza las notificaciones para ver la última versión.'
          : 'No pudimos confirmar el estado de lectura. Actualiza las notificaciones para comprobarlo.',
      );
    }
    return false;
  }
  ticket.read = read;
  notice.textContent = read ? 'Notificación marcada como leída.' : 'Notificación marcada como no leída.';
  return true;
}

function openNotification(id, ticket) {
  run(async () => {
    const current = session;
    await project(id, ticket.id);
    if (session !== current || detail?.project !== id || selected !== ticket.id || ticket.read) return;
    const full = detail.tickets.find((t) => t.id === ticket.id);
    if (full?.revision !== ticket.revision) {
      notice.textContent = 'Esta notificación cambió. Abrimos la versión más reciente del reporte.';
      return;
    }
    if (await markRead(id, ticket)) {
      const toggle = byId('report-read');
      if (toggle) toggle.textContent = toggleLabel(ticket);
    }
  });
}

function overview() {
  const projects = session.projects;
  const tickets = projects.flatMap((p) => p.tickets);
  const title = el('h1', 'Mis proyectos');
  title.tabIndex = -1;
  const tabs = el('nav', null, 'views');
  tabs.setAttribute('aria-label', 'Filtrar proyectos y reportes');
  const filters = [
    ['projects', 'Proyectos', projects.length],
    ['questions', 'Por responder', tickets.filter(waiting).length, waiting],
    ['approvals', 'Por aprobar', tickets.filter(approval).length, approval],
  ];
  const unread = () => tickets.filter((t) => trackable(t) && !t.read).length;
  if (session.inbox === true || tickets.some(trackable)) {
    tabs.classList.add('with-inbox');
    filters.push(['inbox', 'Notificaciones', unread()]);
  } else if (view === 'inbox') view = 'projects';
  const results = el('div', null, 'projects');
  function updateCount() {
    const tab = tabs.querySelector('[data-view="inbox"]');
    if (!tab) return;
    const n = unread();
    tab.querySelector('strong').textContent = n;
    tab.setAttribute('aria-label', 'Notificaciones · ' + n + ' sin leer');
  }
  const help = el('p', 'Elige Nuevo reporte para señalar un cambio en la página o escribirlo aquí.', 'fine');
  function show(key) {
    view = key;
    const predicate = filters.find(([id]) => id === key)[3];
    help.hidden = !!predicate || !projects.some((p) => !intakeHint(p.round));
    for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab.dataset.view === key));
    results.replaceChildren();
    if (key === 'inbox') {
      help.hidden = true;
      mountInbox(results, session, inbox, {
        el,
        button,
        date,
        open: openNotification,
        changed: updateCount,
        mark: (id, ticket, done) =>
          run(async () => {
            if (await markRead(id, ticket)) done();
          }),
      });
      return;
    }
    for (const p of projects) {
      if (!predicate || p.tickets.some(predicate)) results.append(projectCard(p, predicate));
    }
    if (!results.childElementCount && !session.partial)
      results.append(
        el(
          'p',
          {
            projects: 'Todavía no tienes proyectos con acceso vigente. Consulta con el equipo que te invitó.',
            questions: 'Estás al día. No hay preguntas por responder.',
            approvals: 'Estás al día. No hay cambios por aprobar.',
          }[key],
          'empty',
        ),
      );
  }
  for (const [key, name, total] of filters) {
    const tab = button('', () => {
      if (canNavigate()) show(key);
    });
    tab.dataset.view = key;
    tab.append(el('span', name), el('strong', total));
    tabs.append(tab);
  }
  updateCount();
  show(view);
  workspace.replaceChildren(
    el('small', 'Portal de clientes · Pruebas'),
    title,
    ...(session.partial
      ? [el('p', 'No se pudieron cargar todos los proyectos. Pulsa Actualizar para reintentar.', 'partial')]
      : []),
    tabs,
    results,
    help,
  );
}

function projectCard(p, predicate) {
  const row = el('article', null, 'project');
  const name = el('div');
  const heading = el('h2', p.title);
  heading.id = 'name-' + p.id;
  row.setAttribute('aria-labelledby', heading.id);
  name.append(heading, el('span', p.domain, 'fine'));
  if (p.round)
    name.append(
      el(
        'p',
        [p.round.name, p.round.release, p.round.phase === 'closed' && 'Cerrada'].filter(Boolean).join(' · '),
      ),
    );
  name.append(el('p', 'Acceso hasta ' + date(p.expires), 'fine'));
  const actions = el('div', null, 'actions');
  if (!predicate) {
    const n = p.tickets.length;
    const stats = el('div', null, 'metrics');
    const questions = p.tickets.filter(waiting).length;
    const approvals = p.tickets.filter(approval).length;
    stats.append(el('strong', n ? count(n, 'reporte') : 'Sin reportes'));
    const approved = p.tickets.filter((t) => t.approved).length;
    const changes = p.tickets.filter((t) => t.adjustments).length;
    if (approved || changes)
      stats.append(
        el(
          'span',
          [approved && count(approved, 'aprobado'), changes && changes + ' con ajustes']
            .filter(Boolean)
            .join(' · '),
          'fine',
        ),
      );
    if (questions) stats.append(el('span', questions + ' por responder', 'tag'));
    if (approvals) stats.append(el('span', approvals + ' por aprobar', 'tag'));
    if (n && !questions && !approvals) stats.append(el('span', 'Sin pendientes para ti', 'fine'));
    row.append(name, stats);
    actions.append(
      button('Ver reportes', () => run(() => project(p.id))),
      newReport(p, p.round),
    );
  } else {
    row.append(name);
    for (const t of p.tickets.filter(predicate)) {
      const action = button((view === 'questions' ? 'Responder ' : 'Revisar ') + t.id, () =>
        run(() => project(p.id, t.id)),
      );
      actions.append(action);
    }
  }
  for (const action of actions.querySelectorAll('button'))
    action.setAttribute('aria-describedby', heading.id);
  row.append(actions);
  return row;
}

function choice(id, title, options, current, change) {
  const label = el('label', title);
  const select = el('select');
  select.id = id;
  for (const [value, text] of options) select.append(new Option(text, value, false, current === value));
  select.onchange = () => {
    const next = select.value;
    select.value = current;
    if (canNavigate()) {
      alert.textContent = notice.textContent = '';
      change(next);
    }
  };
  label.append(select);
  return label;
}

async function project(id, ticket, openMap = false, reviewRevision) {
  const data = await api('-state?project=' + encodeURIComponent(id));
  if (data.csrf !== session.csrf) return home();
  const access = session.projects.find((p) => p.id === id);
  if (data.project !== id || !access) throw new Error('project');
  const deadline = Math.min(data.expires, access.expires, session.expires);
  if (!(deadline > Date.now())) throw Object.assign(new Error('expired'), { status: 410 });
  expiresAt(deadline);
  // A reply can start while the portal is fetching the latest project state.
  const editing = draft();
  if (editing && !editing.disabled && !editing.readOnly) {
    alert.textContent = 'Envía o descarta tu comentario antes de actualizar.';
    editing.focus();
    return;
  }
  const requested = data.tickets.find((t) => t.id === ticket);
  if (reviewRevision && (requested?.status !== 'awaiting' || requested.revision !== reviewRevision)) {
    notice.textContent = reviewChanged;
    return;
  }
  detail = data;
  const reports = detail.tickets;
  const missing = ticket && !reports.some((t) => t.id === ticket);
  selected = missing ? undefined : (ticket ?? reports.at(-1)?.id);
  if (openMap || map) {
    const pages = mapPages(detail, access, landingUrl);
    const mapped = !reviewRevision || pages.some((p) => p.id === requested.page);
    if (!missing && mapped && pages.length && (!map || map.project === id)) {
      map ??= mountMap(workspace, id, {
        el,
        button,
        report,
        status,
        navigate(action) {
          if (!canNavigate()) return;
          const copy = workspace.querySelector('textarea[readonly]');
          if (copy) {
            alert.textContent =
              'Copia tu comentario y pulsa Actualizar para comprobar el estado del reporte.';
            copy.focus();
            return;
          }
          alert.textContent = notice.textContent = '';
          action();
        },
        select: (value) => {
          selected = value;
        },
        leave: showProject,
      });
      map.sync(detail, pages, selected);
      return;
    }
    notice.textContent = 'La vista de página ya no está disponible.';
  }
  showProject();
  if (missing) problem('Este folio ya no está disponible. Elige otro reporte.');
}

function status(t) {
  if (t.clarifications?.some((c) => !c.answer)) return 'Por responder';
  return statuses[t.status];
}

function showProject() {
  closeMap();
  const { project: id, title, tickets } = detail;
  const access = session.projects.find((p) => p.id === id);
  const back = button(
    view === 'inbox' ? '← Notificaciones' : '← Mis proyectos',
    () => {
      if (canNavigate()) run(home);
    },
    'secondary',
  );
  const selectors = el('div', null, 'pair');
  selectors.append(
    choice(
      'project-choice',
      'Proyecto',
      session.projects.map((p) => [p.id, p.title + ' · ' + p.domain]),
      id,
      (next) => run(() => project(next)),
    ),
  );
  if (tickets.length) {
    const options = tickets
      .slice()
      .reverse()
      .map((t) => [t.id, t.id + ' · ' + status(t) + ' · ' + t.expected.slice(0, 80)]);
    if (!selected) options.unshift(['', 'Elige un reporte']);
    selectors.append(
      choice('ticket-choice', 'Reporte', options, selected, (next) => {
        selected = next;
        showProject();
      }),
    );
  }
  const heading = el('h1', title);
  heading.tabIndex = -1;
  const toolbar = el('div', null, 'project-tools');
  toolbar.append(back, newReport(access, detail.rounds?.items.at(-1)));
  if (mapPages(detail, access, landingUrl).length) {
    toolbar.append(
      button('Ver en la página', () => {
        if (canNavigate()) run(() => project(id, selected, true));
      }),
    );
  }
  workspace.replaceChildren(toolbar, heading, el('p', access.domain, 'fine'), selectors);
  if (detail.instantAlerts || detail.reminders) {
    const root = el('div');
    root.id = 'reminder-settings';
    const owner = detail;
    workspace.append(root);
    import('./reminders.js')
      .then(({ mountReminders }) => {
        if (root.isConnected && detail === owner) mountReminders(root, owner, api, run);
      })
      .catch(() => {
        root.textContent = 'No pudimos cargar las preferencias de correo. Pulsa Actualizar.';
      });
  }
  const ticket = tickets.find((t) => t.id === selected);
  if (ticket) {
    const current = report(ticket);
    workspace.append(current);
    current.focus();
  } else {
    if (!tickets.length) workspace.append(el('p', 'Aún no tienes reportes en este proyecto.', 'empty'));
    heading.focus();
  }
}

function intakeHint(round) {
  if (!round || round.phase === 'open') return '';
  return round.phase === 'closed'
    ? 'Ronda cerrada. Espera a que el equipo abra otra para reportar.'
    : 'En revisión. Podrás reportar cuando el equipo reanude la recepción.';
}

function newReport(access, round) {
  const hint = intakeHint(round);
  if (hint) return el('p', hint, 'fine intake-hint');
  return button(
    'Nuevo reporte',
    () => {
      if (canNavigate()) run(() => pickPage(access));
    },
    'secondary',
  );
}

async function pickPage(access) {
  // A card can be stale. Recheck membership, intake and the catalogue at the moment it is opened.
  const data = await api('-state?project=' + encodeURIComponent(access.id));
  if (data.csrf !== session.csrf) return home();
  if (
    data.project !== access.id ||
    !/^[a-z][a-z0-9-]{0,49}$/.test(access.id) ||
    data.stage !== 'testing' ||
    document.documentElement.dataset.stage !== 'testing'
  )
    throw new Error('project');
  const deadline = Math.min(access.expires, data.expires, session.expires);
  if (!(deadline > Date.now())) throw Object.assign(new Error('expired'), { status: 410 });
  const hint = intakeHint(data.rounds?.items.at(-1));
  if (hint) {
    await home();
    notice.textContent = hint;
    return;
  }
  const pages = data.pages.filter((p) => p.id !== 'intake' && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(p.id));
  if (!pages.length)
    return problem('Este proyecto aún no tiene páginas disponibles. Consulta con el equipo.');
  expiresAt(Math.min(deadline, ...session.projects.map((p) => p.expires)));
  const dialog = el('dialog', null, 'report-start');
  dialog.setAttribute('aria-labelledby', 'start-title');
  const title = el('h2', 'Nuevo reporte');
  title.id = 'start-title';
  const paths = el('div', null, 'report-paths');
  const pageSelector = choice(
    'page-choice',
    'Página',
    pages.map((p) => [p.id, p.title + ' · ' + p.path]),
    pages[0].id,
    choose,
  );
  const select = pageSelector.querySelector('select');
  function choose(id) {
    const page = pages.find((p) => p.id === id);
    if (!page) return;
    select.value = id;
    paths.replaceChildren();
    const url = data.reviewSite?.domain === access.domain && landingUrl(data.reviewSite, page, data.stage);
    if (url) {
      const link = el('a', 'Señalar en la página');
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.referrerPolicy = 'no-referrer';
      link.onclick = () => dialog.close();
      link.setAttribute('aria-label', 'Señalar en la página');
      link.setAttribute('aria-describedby', 'point-help');
      const help = el(
        'p',
        'Se abre otra pestaña. Pulsa Solicitar cambio, elige Señalar en la página y toca el elemento que quieres cambiar.',
        'fine',
      );
      help.id = 'point-help';
      paths.append(link, help);
    } else {
      paths.append(
        el(
          'p',
          'La vista de esta página no está disponible. Puedes describir el cambio por escrito.',
          'fine',
        ),
      );
    }
    const direct = el('a', 'Escribir reporte', 'write-report');
    const form = new URL('/report', location.origin);
    form.search = new URLSearchParams({
      project: access.id,
      page: id,
      target: 'page',
      width: String(Math.max(200, Math.min(10000, innerWidth))),
    });
    form.hash = 'portal';
    direct.href = form.href;
    direct.referrerPolicy = 'no-referrer';
    paths.append(direct, el('p', 'Elige un elemento y describe el cambio sin abrir la página.', 'fine'));
  }
  choose(pages[0].id);
  dialog.append(
    el('small', access.title),
    title,
    el('p', access.domain, 'fine'),
    pageSelector,
    paths,
    button('Cancelar', () => dialog.close(), 'secondary'),
  );
  dialog.onclose = () => {
    dialog.remove();
    refreshReports();
  };
  workspace.append(dialog);
  dialog.showModal();
}

// Resolve only against the live TEST catalogue. No invitation or portal state travels to the landing.
function landingUrl(site, page, stage) {
  if (
    document.documentElement.dataset.stage !== 'testing' ||
    stage !== 'testing' ||
    !page ||
    !site ||
    !/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}$/.test(site.domain) ||
    !(page.path === '/' || /^(?:\/[a-z][a-z0-9-]*)+$/.test(page.path))
  )
    return;
  let url;
  try {
    url = new URL(site.origin);
  } catch {
    return;
  }
  if (url.protocol !== 'https:' || url.origin !== site.origin || url.port) return;
  url.pathname = page.path;
  if (site.application && site.origin !== 'https://' + site.domain) return;
  url.search = site.application ? 'qa=send' : new URLSearchParams({ draftDomain: site.domain, qa: 'send' });
  return url;
}

function reviewUrl(site, page, ticket) {
  const url = landingUrl(site, page, detail.stage);
  if (
    !url ||
    !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(ticket.target) ||
    (ticket.target !== 'page' && !page.targets.some((t) => t.id === ticket.target))
  )
    return;
  if (site.application) return url.href;
  const pin = [ticket.pinX, ticket.pinY, ticket.pinWidth, ticket.pinHeight];
  if (pin.every((v, i) => Number.isInteger(v) && v >= (i < 2 ? 0 : 1) && v <= (i === 3 ? 200000 : 10000))) {
    url.hash = 'pin=' + [ticket.target, ...pin].join(',');
  }
  return url.href;
}

function attachment(project, id) {
  const box = el('div', null, 'capture');
  const view = button(
    'Ver captura',
    () =>
      run(async () => {
        const data = await api('-screenshot', { project, id });
        if (!box.isConnected) return;
        const hide = button(
          'Ocultar captura',
          () => {
            box.replaceChildren(view);
            view.focus();
          },
          'secondary',
        );
        box.replaceChildren(previewShot(data.screenshot), hide);
        hide.focus({ preventScroll: true });
      }),
    'secondary',
  );
  box.append(view);
  return box;
}

function reply(projectId, { id, revision }) {
  const form = el('form', null, 'reply');
  const label = el('label', 'Tu respuesta');
  const input = el('textarea');
  input.autocomplete = 'off';
  input.maxLength = 500;
  input.rows = 3;
  input.required = true;
  input.setAttribute('aria-describedby', 'reply-hint');
  const hint = el('span', 'Hasta 500 caracteres. Evita enlaces, código y datos privados.', 'fine');
  hint.id = 'reply-hint';
  const send = el('button', 'Enviar respuesta');
  const error = el('p');
  error.setAttribute('role', 'alert');
  label.append(input);
  form.append(label, hint, error, send);
  input.oninput = () => {
    error.textContent = '';
    input.removeAttribute('aria-invalid');
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (send.disabled || !form.isConnected) return;
    const answer = input.value.trim();
    if (!answer) {
      error.textContent = 'Escribe tu respuesta.';
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      return;
    }
    run(async () => {
      input.readOnly = send.disabled = true;
      let saved = false;
      try {
        await api('-answer', { project: projectId, id, revision, answer });
        saved = true;
        await project(projectId, id);
        notice.textContent = 'Respuesta enviada.';
      } catch (e) {
        if (!form.isConnected) return;
        if ([401, 403, 410].includes(e.status)) throw e;
        if (!saved && [400, 429].includes(e.status)) {
          input.readOnly = send.disabled = false;
          error.textContent =
            e.status === 429
              ? 'Espera unos minutos para volver a intentarlo.'
              : 'Revisa tu respuesta. Evita enlaces, código y datos privados.';
        } else {
          send.remove();
          error.textContent = saved
            ? 'Respuesta enviada. Pulsa Actualizar para ver el reporte.'
            : e.status === 409
              ? 'El reporte cambió. Copia tu respuesta y pulsa Actualizar.'
              : 'No pudimos confirmar el envío. Copia tu respuesta y pulsa Actualizar para comprobarlo.';
        }
        input.focus();
      }
    });
  };
  return form;
}

function report(ticket) {
  const { project: id, pages, rounds, reviewSite } = detail;
  const page = pages.find((p) => p.id === ticket.page);
  const target = page?.targets.find((t) => t.id === ticket.target);
  const round = rounds?.items.find((r) => r.id === ticket.roundId);
  const locked = !!ticket.roundId && (!round || round.phase === 'closed' || round !== rounds.items.at(-1));
  const url = reviewUrl(reviewSite, page, ticket);
  const article = el('article', null, 'report');
  article.id = 'report-' + ticket.id;
  article.tabIndex = -1;
  article.append(
    el('small', status(ticket) + ' · ' + detail.title),
    el('h2', ticket.id + ' · ' + (page?.title || 'Página anterior')),
    el(
      'p',
      [target?.label, ticket.width && ticket.width + ' px', round?.name, locked && 'Solo lectura']
        .filter(Boolean)
        .join(' · '),
      'fine',
    ),
    el('h3', 'Cambio solicitado'),
    el('p', ticket.expected),
  );
  if (ticket.actual) article.append(el('strong', 'Situación original'), el('p', ticket.actual));
  if (view === 'inbox' && !map) {
    const summary = session.projects.find((p) => p.id === id)?.tickets.find((t) => t.id === ticket.id);
    if (summary && trackable(summary) && summary.revision === ticket.revision) {
      const toggle = button(
        toggleLabel(summary),
        () =>
          run(async () => {
            if (await markRead(id, summary)) toggle.textContent = toggleLabel(summary);
          }),
        'secondary',
      );
      toggle.id = 'report-read';
      article.append(toggle);
    }
  }
  if (url && ticket.status !== 'awaiting') {
    const link = el('a', 'Ver en la página ↗');
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.href = url;
    link.setAttribute('aria-label', 'Ver en la página (abre otra pestaña)');
    article.append(link);
  }
  if (detail.comparison === true && ticket.hasAfterScreenshot) {
    const box = el('div', null, 'capture');
    article.append(box);
    import('./compare.js')
      .then(({ mountComparison }) => {
        if (box.isConnected)
          mountComparison(box, ticket, run, (body) => api('-screenshot', { project: id, ...body }));
      })
      .catch(() => {
        box.textContent = 'No se pudo cargar la comparación. Actualiza el portal.';
      });
  } else if (ticket.hasScreenshot) article.append(attachment(id, ticket.id));
  if (ticket.clarifications?.length) {
    const thread = el('section', null, 'conversation');
    thread.append(el('h3', 'Conversación'));
    for (const pair of ticket.clarifications) {
      thread.append(el('strong', pair.question));
      if (pair.answer) thread.append(el('p', pair.answer));
      else if (!locked) thread.append(reply(id, ticket));
    }
    article.append(thread);
  }
  article.append(
    decisionPanel({
      ticket,
      operator: false,
      locked,
      run,
      api: (_, body) => api('-decision', { project: id, ...body }),
      load: () => project(id, ticket.id),
      reviewUrl: url,
    }),
  );
  return article;
}

start();
