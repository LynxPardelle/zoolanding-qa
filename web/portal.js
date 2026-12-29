import { decisionPanel } from './decision.js';
import { previewShot } from './screenshot.js';

const byId = (id) => document.getElementById(id);
const login = byId('login');
const workspace = byId('workspace');
const email = byId('email');
const code = byId('code');
const notice = byId('notice');
const alert = byId('alert');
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
let view = 'projects';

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
      workspace.replaceChildren();
      detail = selected = undefined;
      session.projects = [];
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
    }
  }
}

function reset(message = '') {
  pending?.abort();
  pending = session = detail = selected = challenge = undefined;
  view = 'projects';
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

async function home() {
  const data = await api('');
  if (!data.csrf || !Number.isFinite(data.expires) || !Array.isArray(data.projects))
    throw new Error('portal');
  if (session?.csrf !== data.csrf) view = 'projects';
  session = data;
  detail = selected = undefined;
  login.hidden = byId('retry').hidden = true;
  workspace.hidden = byId('controls').hidden = false;
  session.projects = data.projects.filter((p) => p.expires > Date.now());
  expiresAt(Math.min(session.expires, ...session.projects.map((p) => p.expires)));
  overview();
  workspace.querySelector('h1').focus();
}

function start() {
  reset('Consultando tu sesión…');
  login.hidden = true;
  run(async () => {
    try {
      await home();
    } catch (e) {
      if ([401, 403].includes(e.status)) reset();
      else throw e;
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
  challenge = undefined;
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
    await home();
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
if (channel) channel.onmessage = start;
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
  const results = el('div', null, 'projects');
  function show(key) {
    view = key;
    const predicate = filters.find(([id]) => id === key)[3];
    for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab.dataset.view === key));
    results.replaceChildren();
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
    const tab = button('', () => show(key));
    tab.dataset.view = key;
    tab.append(el('span', name), el('strong', total));
    tabs.append(tab);
  }
  show(view);
  workspace.replaceChildren(
    el('small', 'Portal de clientes · Pruebas'),
    title,
    ...(session.partial
      ? [el('p', 'No se pudieron cargar todos los proyectos. Pulsa Actualizar para reintentar.', 'partial')]
      : []),
    tabs,
    results,
    el(
      'p',
      'Para hacer un reporte nuevo, usa el botón de QA en la página de pruebas con tu acceso al proyecto.',
      'fine',
    ),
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
    actions.append(button('Ver reportes', () => run(() => project(p.id))));
  } else {
    row.append(name);
    for (const t of p.tickets.filter(predicate)) {
      const action = button((view === 'questions' ? 'Responder ' : 'Revisar ') + t.id, () =>
        run(() => project(p.id, t.id)),
      );
      actions.append(action);
    }
  }
  for (const action of actions.children) action.setAttribute('aria-describedby', heading.id);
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

async function project(id, ticket) {
  const data = await api('-state?project=' + encodeURIComponent(id));
  if (data.csrf !== session.csrf) return home();
  const access = session.projects.find((p) => p.id === id);
  if (data.project !== id || !access) throw new Error('project');
  expiresAt(Math.min(data.expires, access.expires, session.expires));
  detail = data;
  const reports = detail.tickets;
  const missing = ticket && !reports.some((t) => t.id === ticket);
  selected = missing ? undefined : (ticket ?? reports.at(-1)?.id);
  showProject();
  if (missing) problem('Este folio ya no está disponible. Elige otro reporte.');
}

function status(t) {
  if (t.clarifications?.some((c) => !c.answer)) return 'Por responder';
  return statuses[t.status];
}

function showProject() {
  const { project: id, title, tickets } = detail;
  const access = session.projects.find((p) => p.id === id);
  const back = button(
    '← Mis proyectos',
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
  workspace.replaceChildren(back, heading, el('p', access.domain, 'fine'), selectors);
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

// Resolve only against the live TEST catalogue. No invitation or portal state travels to the landing.
function reviewUrl(site, page, ticket) {
  if (
    document.documentElement.dataset.stage !== 'testing' ||
    detail.stage !== 'testing' ||
    !page ||
    !site ||
    !/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}$/.test(site.domain) ||
    !(page.path === '/' || /^(?:\/[a-z][a-z0-9-]*)+$/.test(page.path)) ||
    !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(ticket.target) ||
    (ticket.target !== 'page' && !page.targets.some((t) => t.id === ticket.target))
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
  url.search = new URLSearchParams({ draftDomain: site.domain, qa: 'send' });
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
  if (url && ticket.status !== 'awaiting') {
    const link = el('a', 'Ver en la página ↗');
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.href = url;
    link.setAttribute('aria-label', 'Ver en la página (abre otra pestaña)');
    article.append(link);
  }
  if (ticket.hasScreenshot) article.append(attachment(id, ticket.id));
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
