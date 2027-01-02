import { createScreenshot, previewShot } from './screenshot.js';
import { mountRounds } from './rounds.js';
import { decisionPanel } from './decision.js';
import { mountAlerts } from './alerts.js';
import { mountAdmin, clearAdmin } from './admin.js';
const q = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
const project = params.get('project') || 'zooberiah';
const local = location.origin === 'http://127.0.0.1:4330';
const testing = document.documentElement.dataset.stage === 'testing';
const overviewEntry = testing && location.pathname === '/projects';
const boardEntry = testing && (location.pathname === '/board' || overviewEntry);
const overviewRoot = q('#overview');
const reportEntry = testing && location.pathname === '/report';
const fromLanding = reportEntry && ['project', 'page', 'target', 'width'].every((k) => params.has(k));
// Keep the selected access mode for this page. The fragment is only a routing hint.
// No identity, session or draft is sent to the landing or persisted in browser storage.
let accessMode = reportEntry && location.hash === '#portal' ? 'portal' : fromLanding ? 'auto' : 'project';
const viaPortal = () => accessMode === 'portal';
const teamView = () => overviewEntry && location.hash === '#notifications';
const deliveryView = () => overviewEntry && location.hash === '#deliveries';
const executionView = () => overviewEntry && location.hash === '#executions';
let cleanupDashboard;
function unmountDashboard() {
  cleanupDashboard?.();
  cleanupDashboard = undefined;
}
const workView = () => overviewEntry && /^#work(?:\/(QA-\d{3}))?$/.exec(location.hash);
let overviewFilters, teamFilters, workFilters, deadlineTimer, overviewReload;
if (overviewEntry) {
  document.title = 'Proyectos de QA · ZooBeriah';
  for (const href of ['/overview.css', '/queue.css', '/team.css']) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.append(link);
  }
}
let credentialsMode = boardEntry;
const passwordForm = q('#password-form');
const labels = {
  change: 'Cambio',
  bug: 'Problema',
  idea: 'Sugerencia',
  low: 'Bajo',
  medium: 'Medio',
  high: 'Alto',
};
const states = {
  new: 'Nuevo',
  doing: 'En curso',
  blocked: 'Bloqueado',
  verify: 'En pruebas',
  awaiting: 'Por aprobar',
  done: 'Verificado',
};
const moves = {
  new: ['doing', 'blocked'],
  doing: ['verify', 'blocked'],
  blocked: ['doing'],
  verify: ['done', 'doing', 'blocked'],
  awaiting: ['doing'],
  done: ['doing'],
};
const el = (tag, text, style) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (style) n.className = style;
  return n;
};
function button(text, callback, style) {
  const n = el('button', text, style);
  n.type = 'button';
  n.onclick = callback;
  return n;
}
function select(n, pairs, value) {
  n.replaceChildren(...pairs.map(([id, label]) => new Option(label, id)));
  if (pairs.some(([id]) => id === value)) n.value = value;
}
const capture = q('#capture'),
  dialog = q('dialog'),
  edit = q('#edit');
const attachment = q('#attachment'),
  alertsRoot = q('#alerts');
const roundsRoot = q('#rounds');
const resultShot = q('#proposal-shot');
const resultPreview = q('#proposal-preview');
const deliveryNote = el('p', null, 'qa-delivery');
deliveryNote.setAttribute('role', 'status');
q('#board').before(deliveryNote);
let afterEditor;
function clearProposal() {
  edit.querySelector('.qa-testing')?.remove();
  afterEditor?.reset();
  resultShot.hidden = resultPreview.hidden = true;
  resultPreview.replaceChildren();
  q('#question').hidden = false;
}
let screenshot,
  clearAlerts,
  clearRounds,
  filterRound = '';
const currentRound = () => state.rounds?.items.at(-1);
const accepting = () => !currentRound() || currentRound().phase === 'open';
const inFilter = (t) => !filterRound || filterRound === String(t.roundId ?? 'legacy');
const locked = (t) => !!t.roundId && (currentRound()?.id !== t.roundId || currentRound().phase === 'closed');
function roundLabel(t) {
  if (!state.rounds) return '';
  if (t.roundId === undefined) return 'Anterior';
  if (!t.roundId) return 'Sin agrupar';
  const round = state.rounds.items.find((r) => r.id === t.roundId);
  return 'Ronda ' + t.roundId + (round ? ' · ' + round.name : '');
}
function statusLabel(t) {
  if (t.status === 'done' && t.roundId !== undefined) return 'Aprobado por el cliente';
  return states[t.status];
}
function decision(t, operator) {
  return decisionPanel({
    ticket: t,
    operator,
    locked: locked(t),
    api,
    run,
    load,
    reviewUrl: t.status === 'awaiting' && (!operator || !validPin(t)) ? pinLink(t)?.href : undefined,
  });
}
function showAttachment(ticket) {
  if (state.comparison === true && ticket.hasAfterScreenshot) {
    const box = el('div');
    import('./compare.js')
      .then(({ mountComparison }) => {
        if (box.isConnected) mountComparison(box, ticket, run, (body) => api('screenshot', body));
      })
      .catch(() => {
        box.textContent = 'No se pudo cargar la comparación. Actualiza el proyecto.';
      });
    return [box];
  }
  if (!ticket.hasScreenshot) return [];
  const area = el('div');
  const view = button(
    'Ver captura',
    () =>
      run(async () => {
        const current = state;
        const data = await api('screenshot', { id: ticket.id });
        if (current !== state || !area.isConnected) return;
        const hide = button(
          'Ocultar captura',
          () => {
            area.replaceChildren(view);
            view.focus();
          },
          'secondary',
        );
        area.replaceChildren(previewShot(data.screenshot), hide);
        hide.focus({ preventScroll: true });
      }),
    'secondary',
  );
  area.append(view);
  return [area];
}
function editingReply() {
  return (
    !!q('.qa-deciding') ||
    Array.from(document.querySelectorAll('#mine textarea')).some((field) => field.value && !field.readOnly)
  );
}
function focusTicket(owner) {
  const requested = /^#ticket=(QA-\d{3})$/.exec(location.hash);
  if (!requested) return;
  const ticket = state.tickets.find((t) => t.id === requested[1]);
  history.replaceState(null, '', location.pathname + location.search);
  if (!ticket) {
    q('#alert').textContent = 'El folio no está disponible para esta cuenta. Comprueba tu acceso.';
    return;
  }
  if (owner) inspect(ticket);
  else {
    const row = document.getElementById('report-' + ticket.id);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'start' });
  }
}
function openChannel(name) {
  try {
    return new BroadcastChannel(name);
  } catch {
    // Private browsing and some webviews block cross-tab messages.
  }
}
const channels = openChannel('qa-session');
const portalChannel = reportEntry && openChannel('qa-portal-session');

function portalLink(ticket) {
  const link = el('a', ticket ? 'Ver en mis proyectos' : 'Mis proyectos', 'project-home');
  link.href = '/portal';
  if (ticket && /^QA-\d{3}$/.test(ticket)) link.hash = new URLSearchParams({ project, ticket });
  return link;
}

function selectAccess(mode) {
  accessMode = mode;
  // A refresh after walking back from the landing must not switch the report to another account.
  history.replaceState(null, '', location.pathname + location.search + (viaPortal() ? '#portal' : ''));
}

function reportAccess(choice, reason) {
  const panel = q('#report-access');
  const choose = (mode) =>
    run(async () => {
      reset();
      selectAccess(mode);
      await load();
    });
  const title = el('h1', choice ? 'Elige cómo enviar tu reporte' : 'Vuelve a tu portal');
  title.tabIndex = -1;
  const back = portalLink();
  if (!choice) {
    back.target = '_blank';
    back.rel = 'noopener noreferrer';
  }
  panel.replaceChildren(
    el('small', 'Acceso privado'),
    title,
    el(
      'p',
      choice
        ? 'Tienes dos accesos abiertos. Elige en qué historial quieres guardar este cambio.'
        : reason ||
            'Abre Mis proyectos para comprobar tu acceso. Después vuelve a esta pestaña para continuar con tu selección.',
    ),
    back,
    button('Continuar con mi portal', () => choose('portal')),
    button('Usar acceso del proyecto', () => choose('project'), 'secondary'),
  );
  panel.hidden = false;
  title.focus();
}
const width = Number(params.get('width') || window.innerWidth);
const pinNames = ['pinX', 'pinY', 'pinWidth', 'pinHeight'];
const pinSlot = el('div');
pinSlot.hidden = true;
q('#context').after(pinSlot);
let selection;
function validPin(t) {
  return (
    pinNames.every((k) => Number.isInteger(t[k])) &&
    t.pinX >= 0 &&
    t.pinX <= 10000 &&
    t.pinY >= 0 &&
    t.pinY <= 10000 &&
    t.pinWidth >= 1 &&
    t.pinWidth <= 10000 &&
    t.pinHeight >= 1 &&
    t.pinHeight <= 200000
  );
}
function readPin() {
  if (!pinNames.some((k) => params.has(k))) return;
  if (location.pathname !== '/report' || !pinNames.every((k) => /^\d{1,6}$/.test(params.get(k) ?? '')))
    return null;
  const values = Object.fromEntries(pinNames.map((k) => [k, Number(params.get(k))]));
  return validPin(values) ? values : null;
}

function forgetPin() {
  selection = undefined;
  pinSlot.replaceChildren();
  pinSlot.hidden = true;
  if (!pinNames.some((k) => params.has(k))) return;
  const url = new URL(location.href);
  for (const name of pinNames) {
    params.delete(name);
    url.searchParams.delete(name);
  }
  history.replaceState(history.state, '', url);
}

function pinLink(t) {
  const admin = state.admin;
  const site = admin?.projects.find((p) => p.id === project && p.enabled) ?? state.reviewSite;
  const page = admin
    ? site?.pages.find((p) => p.id === t.page && p.path === pageOf(t).path)
    : site && pages().find((p) => p.id === t.page);
  if (
    !testing ||
    state.stage !== 'testing' ||
    !page ||
    (state.project && state.project !== project) ||
    !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(t.target) ||
    (t.target !== 'page' && !(page.controls ?? page.targets).some((c) => c.id === t.target)) ||
    !/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}$/.test(site.domain) ||
    !(page.path === '/' || /^(?:\/[a-z][a-z0-9-]*)+$/.test(page.path))
  )
    return;
  try {
    // The destination comes only from the current testing registry, never the ticket or query.
    const origin = site.application ? 'https://' + site.domain : admin ? admin.landingOrigin : site.origin;
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.origin !== origin || url.port) return;
    url.pathname = page.path;
    url.search = site.application ? 'qa=send' : new URLSearchParams({ draftDomain: site.domain, qa: 'send' });
    if (!site.application && validPin(t))
      url.hash = 'pin=' + [t.target, ...pinNames.map((k) => t[k])].join(',');
    const link = el('a', site.application ? 'Abrir en la aplicación' : 'Ver punto en la página');
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  } catch {
    return;
  }
}

function pinDiagram(t) {
  const draw = (tag, attrs) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  };
  const svg = draw('svg', { viewBox: '-10 -10 120 84', 'aria-hidden': 'true' });
  const cx = t.pinX / 100,
    cy = (t.pinY / 10000) * 64;
  svg.append(
    draw('rect', { width: 100, height: 64, rx: 3 }),
    draw('path', { d: 'M0 ' + cy + 'H100 M' + cx + ' 0V64' }),
    draw('circle', { cx, cy, r: 7 }),
  );
  return svg;
}

function pinSummary(t, mode) {
  if (!validPin(t)) return [];
  const compact = mode === 'card';
  const box = el('span', null, compact ? 'qa-pin compact' : 'qa-pin');
  const text = el('span');
  const x = t.pinX / 100 + ' %',
    y = t.pinY / 100 + ' %';
  if (compact) text.textContent = 'X ' + x + ' · Y ' + y;
  else {
    text.append(
      el('strong', t.target === 'page' ? 'Punto en la página' : 'Punto en «' + targetOf(t).label + '»'),
      el('span', x + ' desde la izquierda · ' + y + ' desde arriba'),
      el('span', 'Área original de ' + t.pinWidth + ' × ' + t.pinHeight + ' px'),
    );
    if (mode === 'detail') {
      const link = pinLink(t);
      if (link) text.append(link);
    }
    if (mode === 'capture')
      text.append(
        button(
          'Quitar punto',
          () => {
            forgetPin();
            q('#target').focus();
          },
          'secondary',
        ),
      );
  }
  box.append(pinDiagram(t), text);
  return [box];
}

function currentPin() {
  if (!selection) return;
  const page = pages().find((p) => p.id === q('#page').value);
  if (
    page?.id === selection.page &&
    page.path === selection.path &&
    q('#target').value === selection.target &&
    page.targets.some((t) => t.id === selection.target)
  )
    return selection.pin;
  forgetPin();
  q('#confirm').hidden = true;
  capture.hidden = false;
}
const pages = () => state.pages;
const pageOf = (t) => pages().find((p) => p.id === t.page) ?? { title: 'Página anterior', targets: [] };
const targetOf = (t) => pageOf(t).targets.find((x) => x.id === t.target) ?? { label: 'Elemento anterior' };
const format = (d) =>
  new Intl.DateTimeFormat('es-MX', {
    timeZone: 'America/Chicago',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(d)) + ' CT';
let state,
  timer,
  pending = false,
  nonce,
  previous,
  epoch = 0;
const context = (t) =>
  [pageOf(t).title, targetOf(t).label, t.width ? t.width + ' px' : 'Solicitud confirmada', state.stage].join(
    ' · ',
  );
function reset() {
  unmountDashboard();
  epoch++;
  deliveryNote.textContent = '';
  clearTimeout(deadlineTimer);
  overviewFilters = undefined;
  teamFilters = undefined;
  workFilters = undefined;
  overviewReload = false;
  overviewRoot.replaceChildren();
  overviewRoot.hidden = true;
  q('#report-access').replaceChildren();
  q('#report-access').hidden = true;
  clearAlerts?.();
  clearAlerts = undefined;
  clearRounds?.();
  clearRounds = undefined;
  roundsRoot.replaceChildren();
  roundsRoot.hidden = true;
  filterRound = '';
  alertsRoot.replaceChildren();
  alertsRoot.hidden = attachment.hidden = true;
  clearProposal();
  screenshot?.reset();
  clearAdmin();
  q('#admin').replaceChildren();
  q('#admin').hidden = true;
  clearTimeout(timer);
  state = null;
  previous = nonce = undefined;
  dialog.close();
  edit.reset();
  capture.reset();
  selection = undefined;
  pinSlot.replaceChildren();
  pinSlot.hidden = true;
  q('#identity').reset();
  q('#personal').hidden = true;
  passwordForm.reset();
  q('#access').reset();
  for (const selector of ['#page', '#target', '#scope', '#context', '#expiry', '.project']) {
    for (const node of document.querySelectorAll(selector)) node.replaceChildren();
  }
  for (const id of [
    '#controls',
    '#receipt',
    '#confirm',
    '#mine',
    '#detail',
    '#question',
    '#board',
    '#alert',
    '#issue',
    '#count',
  ])
    q(id).replaceChildren();
  q('#search').value = q('#impact').value = '';
  q('#login').hidden = q('#report').hidden = q('#review').hidden = q('#confirm').hidden = true;
  capture.hidden = false;
}
async function api(path, body, key) {
  const opt = {
    cache: 'no-store',
    credentials: 'same-origin',
    // WebKit sends Origin: null on no-referrer POSTs in same-origin fetch mode.
    // Keep the relative endpoint, same-origin credentials, CSP and redirect rejection.
    mode: body ? 'cors' : 'same-origin',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  };
  if (accessMode === 'auto' && path === 'state') opt.headers = { 'x-qa-entry': 'landing' };
  if (body) {
    opt.method = 'POST';
    opt.headers = { 'content-type': 'application/json' };
    if (state) opt.headers['x-qa-csrf'] = state.csrf;
    if (key) opt.headers['idempotency-key'] = key;
    // Aggregate actions target the selected row, never the project that opened the dashboard.
    const targeted =
      overviewEntry &&
      [
        'team-read',
        'delivery-preview',
        'delivery-prepare',
        'delivery-copy',
        'delivery-cancel',
        'delivery-sync',
        'delivery-stop',
        'execution-cancel',
        'work-save',
        'work-sync',
        'work-issue',
        'work-issue-reset',
        'work-repo',
        'work-ack',
      ].includes(path);
    const payload = targeted ? body : { ...body, project };
    opt.body = JSON.stringify(viaPortal() && path === 'logout' ? {} : payload);
  }
  if (viaPortal()) {
    if (!['state', 'report', 'answer', 'decision', 'screenshot', 'logout'].includes(path))
      throw new Error('Invalid portal action');
    path = 'portal-' + path;
  }
  const response = await fetch('/api/' + path + (body ? '' : '?project=' + encodeURIComponent(project)), opt);
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(new Error(data.error || 'No se pudo completar la operación.'), {
      status: response.status,
    });
  return data;
}
function message(error) {
  const n = dialog.open ? q('#issue') : q('#alert');
  n.textContent = error.status
    ? error.message
    : 'No hubo respuesta. Comprueba la conexión y vuelve a intentarlo.';
  n.scrollIntoView({ block: 'nearest' });
}
async function run(fn) {
  if (pending) return;
  pending = true;
  q('#loading').hidden = false;
  q('#alert').textContent = q('#issue').textContent = '';
  try {
    await fn();
  } catch (error) {
    if ([401, 403, 410].includes(error.status)) {
      reset();
      showLogin();
    }
    message(error);
  } finally {
    pending = false;
    q('#loading').hidden = true;
    if (overviewReload) {
      overviewReload = false;
      run(load);
    }
  }
}
function showLogin() {
  if (viaPortal()) return reportAccess(false);
  q('#login').hidden = false;
  q('#login-mode').hidden = !boardEntry;
  q('#portal-entry').hidden = !testing || boardEntry;
  q('#identity').hidden = local || (testing && !credentialsMode);
  q('#access').hidden = !testing || credentialsMode;
  q('#login-mode').textContent = credentialsMode ? 'Usar código temporal' : 'Entrar como administrador';
  if (credentialsMode) {
    q('#login h1').textContent = overviewEntry ? 'Todos los proyectos' : 'Administrar QA';
    q('#intro').textContent = 'Ingresa con tu cuenta de Amazon Cognito. La sesión dura hasta 30 minutos.';
  } else if (testing) {
    q('#intro').textContent =
      'Ingresa tu código privado. El equipo conservará los reportes de este proyecto durante un máximo de 30 días en el tablero.';
    q('#login h1').textContent = 'Revisión del sitio';
  }
  q('#pilot').hidden = !local;
  if (local) q('#intro').textContent = 'Elige una de las dos cuentas del ensayo en desarrollo.';
}
function validRoute() {
  if (overviewEntry && [...params.keys()].some((k) => k !== 'project')) return false;
  return (
    [...params.keys()].every(
      (k) => ['project', 'page', 'target', 'width', ...pinNames].includes(k) && params.getAll(k).length === 1,
    ) &&
    readPin() !== null &&
    /^[a-z0-9-]{1,50}$/.test(project) &&
    Number.isInteger(width) &&
    width >= 200 &&
    width <= 10000
  );
}
function refreshOverview() {
  unmountDashboard();
  overviewRoot.replaceChildren();
  if (pending) overviewReload = true;
  else run(load);
}
async function load() {
  unmountDashboard();
  const runId = ++epoch;
  const notifications = teamView(),
    deliveries = deliveryView(),
    executions = executionView(),
    work = workView();
  let result, mountOverview, mountTeam, mountWork, renderDashboard;
  const started = performance.now();
  try {
    if (overviewEntry) {
      document.title =
        (executions
          ? 'Ejecuciones de IA'
          : deliveries
            ? 'Entregas'
            : work
              ? 'Mi trabajo'
              : notifications
                ? 'Notificaciones del equipo'
                : 'Proyectos de QA') + ' · ZooBeriah';
      if (work || deliveries || executions) {
        if (!document.querySelector('link[href="/work.css"]')) {
          const style = document.createElement('link');
          style.rel = 'stylesheet';
          style.href = '/work.css';
          document.head.append(style);
        }
        if (deliveries || executions) {
          const css = executions ? '/executions.css' : '/deliveries.css';
          if (!document.querySelector('link[href="' + css + '"]')) {
            const style = document.createElement('link');
            style.rel = 'stylesheet';
            style.href = css;
            document.head.append(style);
          }
          renderDashboard = executions
            ? (await import('./executions.js')).renderExecutions
            : (await import('./deliveries.js')).renderDeliveries;
        } else ({ mountWork } = await import('./work.js'));
      } else if (notifications) ({ mountTeam } = await import('./team.js'));
      else ({ mountOverview } = await import('./overview.js'));
      if (runId !== epoch) return;
      result = await api(work || deliveries || executions ? 'work' : notifications ? 'team' : 'overview');
    } else {
      result = await api('state');
      if (runId !== epoch) return;
      if (accessMode === 'auto') {
        if (result.portalEntry === true) {
          if (result.choice) return reportAccess(true);
          selectAccess('portal');
          return load();
        }
        accessMode = 'project';
      }
    }
  } catch (e) {
    if (runId !== epoch) return;
    if (viaPortal() && [401, 403, 410].includes(e.status)) {
      reset();
      return reportAccess(
        false,
        e.status === 401
          ? 'Tu sesión terminó. Abre Mis proyectos e inicia sesión. Después vuelve a esta pestaña para continuar.'
          : 'Este proyecto ya no está disponible con tu acceso al portal. Consulta al equipo o revisa tus demás proyectos.',
      );
    }
    if (e.status === 401 || e.status === 403) {
      reset();
      showLogin();
      if (e.status === 403) message(e);
      return;
    }
    if ((viaPortal() || accessMode === 'auto') && !state) {
      q('#report-access').replaceChildren(
        button(
          'Volver a intentar',
          () =>
            run(async () => {
              reset();
              await load();
            }),
          'secondary',
        ),
      );
      q('#report-access').hidden = false;
    }
    if (overviewEntry) {
      overviewRoot.replaceChildren(button('Volver a intentar', () => run(load), 'secondary'));
      overviewRoot.hidden = false;
    }
    throw e;
  }
  if (runId !== epoch) return;
  if (state && state.csrf !== result.csrf) reset();
  const initial = !state;
  state = result;
  clearTimeout(timer);
  timer = setTimeout(
    () => {
      reset();
      showLogin();
    },
    Math.max(
      0,
      state.expires - (overviewEntry ? state.now * 1000 + 1000 + performance.now() - started : Date.now()),
    ),
  );
  const owner = state.role === 'operator';
  q('#login').hidden = true;
  q('#review').hidden = !owner || overviewEntry;
  q('#report').hidden = owner || overviewEntry;
  for (const node of document.querySelectorAll('.project'))
    node.textContent = overviewEntry ? '' : state.title + ' · ' + state.stage;
  q('#controls').replaceChildren(
    button('Actualizar', () => run(load), 'secondary'),
    button('Salir', () =>
      run(async () => {
        await api('logout', {});
        reset();
        if (viaPortal()) portalChannel?.postMessage('change');
        else channels?.postMessage('refresh');
        showLogin();
      }),
    ),
  );
  if (overviewEntry) {
    overviewRoot.hidden = false;
    if (deliveries || executions) {
      const current = state;
      const valid = () =>
        current === state && runId === epoch && (executions ? executionView() : deliveryView());
      cleanupDashboard = renderDashboard(overviewRoot, current, {
        snapshot: async () => {
          if (!valid() || pending) throw new Error('Vista inactiva.');
          try {
            const next = await api('work');
            if (!valid()) throw new Error('Vista inactiva.');
            if (next.csrf !== current.csrf || next.project !== current.project || next.role !== current.role)
              throw Object.assign(new Error('La sesión cambió.'), { status: 401 });
            if (next.registryVersion !== current.registryVersion) {
              refreshOverview();
              throw new Error('Se actualizó el catálogo.');
            }
            return next;
          } catch (error) {
            if (valid() && [401, 403, 410].includes(error.status)) {
              reset();
              showLogin();
            }
            throw error;
          }
        },
        post: async (path, id, input) => {
          if (
            !valid() ||
            pending ||
            !current.projects.some(
              (p) => p.id === id && (p.enabled || path === 'delivery-stop') && !p.unreadable,
            )
          )
            throw new Error('Actualiza el proyecto antes de continuar.');
          try {
            const result = await api(path, { ...input, project: id });
            if (!valid()) throw new Error('La sesión cambió. Actualiza el historial.');
            return result;
          } catch (error) {
            if (valid() && [401, 403].includes(error.status)) {
              reset();
              showLogin();
            }
            throw error;
          }
        },
        refresh: () => valid() && run(load),
      });
    } else if (work) {
      const current = state;
      const mutate = (path) => async (input) => {
        if (pending || current !== state || !workView())
          throw new Error('Actualiza la vista antes de continuar.');
        let failure,
          saved = false;
        await run(async () => {
          try {
            const payload = ['work-repo', 'work-collaborator'].includes(path)
              ? { ...input, registryVersion: current.registryVersion }
              : input;
            const result = await api(path, payload);
            if (result.ok !== true) throw new Error();
            if (current !== state || !workView()) return;
            saved = true;
            await load();
          } catch (e) {
            if (saved || [401, 403, 410].includes(e.status)) throw e;
            failure = e.status
              ? e
              : new Error('No se confirmó el cambio. Actualiza antes de volver a intentarlo.');
          }
        });
        if (failure) throw failure;
        return saved;
      };
      if (work[1]) {
        workFilters = { ...workFilters, focus: { project, id: work[1] } };
        history.replaceState(null, '', location.pathname + location.search + '#work');
      }
      const openSettings = (mail) => async () => {
        const valid = () => current === state && workView() && !pending;
        if (!valid()) return;
        try {
          const open = mail
            ? (await import('./assignment-mail.js')).openAssignmentMail
            : (await import('./github-settings.js')).openGitHub;
          if (valid() && !overviewRoot.querySelector('dialog[open]'))
            await open({
              root: overviewRoot,
              state: current,
              request: async (body) => {
                if (!valid()) throw new Error('Actualiza la vista antes de continuar.');
                return api(mail ? 'assignment-mail' : 'github-settings', body);
              },
              refresh: () => valid() && run(load),
            });
        } catch (e) {
          if (valid()) message(e);
        }
      };
      workFilters = mountWork({
        root: overviewRoot,
        state,
        filters: workFilters,
        save: mutate('work-save'),
        configure: mutate('work-repo'),
        sync: mutate('work-sync'),
        releases: () => api('app-releases'),
        verifyIssueAccess: async (repo) => {
          const valid = () => current === state && workView() && !pending;
          if (!valid()) throw new Error('Actualiza la vista antes de continuar.');
          const registryVersion = current.registryVersion;
          const result = await api('github-settings', { action: 'verify', repo, registryVersion });
          if (
            !valid() ||
            current.registryVersion !== registryVersion ||
            result.ok !== true ||
            result.connected !== true ||
            result.canRegister !== true ||
            !Array.isArray(result.installed) ||
            !result.installed.includes(repo) ||
            !Array.isArray(result.writable)
          )
            throw new Error('Actualiza la vista antes de continuar.');
          // A successful verification advances the registry once, without changing ticket revisions.
          current.registryVersion = registryVersion + 1;
          current.github.installed = result.installed;
          current.github.writable = result.writable;
        },
        publishIssue: mutate('work-issue'),
        resetIssue: mutate('work-issue-reset'),
        refreshIssues: () => {
          if (state === current && workView() && !pending) run(load);
        },
        acknowledge: mutate('work-ack'),
        collaborator: mutate('work-collaborator'),
        githubSettings: openSettings(false),
        assignmentMail: openSettings(true),
      });
    } else if (notifications) {
      const current = state;
      const mark = (input, saved) =>
        run(async () => {
          if (current !== state || !teamView()) return;
          try {
            const response = await api('team-read', input);
            if (response.ok !== true) throw new Error();
            if (current === state && teamView()) saved();
          } catch (e) {
            if (current !== state || !teamView()) return;
            if (e.status !== 404 && e.status !== 409) throw e;
            await load();
            if (state)
              message({ status: 409, message: 'La notificación cambió. Revisa la lista actualizada.' });
          }
        });
      teamFilters = mountTeam({ root: overviewRoot, state, filters: teamFilters, mark });
    } else overviewFilters = mountOverview({ root: overviewRoot, state, filters: overviewFilters });
    clearTimeout(deadlineTimer);
    const firstExpiry = Math.min(...state.projects.map((p) => p.endsAt).filter((t) => t > state.now));
    if (firstExpiry * 1000 < state.expires)
      deadlineTimer = setTimeout(
        refreshOverview,
        Math.max(0, (firstExpiry - state.now) * 1000 - (performance.now() - started)),
      );
    return;
  }
  if (viaPortal()) q('#controls').prepend(portalLink());
  if (testing && state.admin) {
    const all = el('a', 'Todos los proyectos', 'project-home');
    all.href = '/projects?project=' + encodeURIComponent(project);
    const notices = el('a', 'Notificaciones', 'project-home');
    notices.href = all.href + '#notifications';
    const work = el('a', 'Mi trabajo', 'project-home');
    work.href = all.href + '#work';
    q('#controls').prepend(all, work, notices);
  }
  clearAlerts?.();
  alertsRoot.hidden = !state.alerts;
  clearAlerts = state.alerts
    ? mountAlerts({ root: alertsRoot, alerts: state.alerts, api, load, run })
    : undefined;
  clearRounds?.();
  roundsRoot.hidden = !state.rounds;
  if (
    /^#ticket=QA-\d{3}$/.test(location.hash) ||
    (!state.tickets.some(inFilter) && !state.rounds?.items.some((r) => String(r.id) === filterRound))
  )
    filterRound = '';
  clearRounds = state.rounds
    ? mountRounds({
        root: roundsRoot,
        rounds: state.rounds,
        projectTitle: state.title + ' · TEST',
        tickets: state.tickets,
        api,
        load,
        run,
        selected: filterRound,
        onFilter(value) {
          if (pending || editingReply()) {
            message({ status: 409, message: 'Termina tu respuesta antes de cambiar el filtro.' });
            return false;
          }
          filterRound = value;
          if (owner) board();
          else reports();
        },
      })
    : undefined;
  if (!owner) {
    const preview = q('#confirm');
    if ((!preview.hidden && preview.dataset.round !== String(currentRound()?.id ?? 0)) || !accepting()) {
      preview.hidden = true;
      preview.replaceChildren();
    }
    capture.hidden = !accepting() || !preview.hidden;
    q('#report-heading').textContent = accepting() ? 'Pedir un cambio' : 'Seguimiento de cambios';
  }
  attachment.hidden = owner || !state.screenshots;
  if (!attachment.hidden) screenshot ??= createScreenshot(attachment);
  else screenshot?.reset();
  if (!owner || !state.admin) clearAdmin();
  q('#admin').replaceChildren();
  q('#admin').hidden = !owner || !state.admin;
  if (owner) {
    if (state.admin?.username && boardEntry) {
      q('#controls').prepend(
        button(
          'Mi cuenta',
          () => {
            const panel = q('#personal');
            passwordForm.reset();
            panel.hidden = !panel.hidden;
            if (!panel.hidden) {
              passwordForm.elements.username.value = state.admin.username;
              panel.scrollIntoView({ block: 'start' });
              passwordForm.elements.current.focus();
            }
          },
          'secondary',
        ),
      );
    }
    if (state.admin) {
      const initialMode = boardEntry && /^#panel=(clients|settings|new)$/.exec(location.hash)?.[1];
      mountAdmin({ root: q('#admin'), admin: state.admin, project, run, api, load, initialMode });
      if (initialMode) {
        history.replaceState(null, '', location.pathname + location.search);
        const panel = q('#ad-settings');
        panel.tabIndex = -1;
        panel.focus({ preventScroll: true });
        q('#admin').scrollIntoView({ block: 'start' });
      }
    }
    select(
      q('#scope'),
      [['', 'Todas las páginas'], ...pages().map((p) => [p.id, p.title])],
      q('#scope').value,
    );
    board();
    if (!dialog.open) focusTicket(true);
    return;
  }
  if (initial) {
    const p = pages().find((p) => p.id === (params.get('page') || pages()[0].id));
    const target = params.get('target') || 'page';
    if (!p || !p.targets.some((t) => t.id === target)) {
      forgetPin();
      select(
        q('#page'),
        pages().map((v) => [v.id, v.title]),
        pages()[0].id,
      );
      targets('page');
      reports();
      message({
        status: 400,
        message: 'Este elemento ya no está disponible. Elige una página y un elemento antes de enviar.',
      });
      return;
    }
    select(
      q('#page'),
      pages().map((p) => [p.id, p.title]),
      p.id,
    );
    targets(target);
    const pin = readPin();
    if (pin) {
      selection = { page: p.id, path: p.path, target, pin };
      pinSlot.replaceChildren(...pinSummary({ page: p.id, target, ...pin }, 'capture'));
      pinSlot.hidden = false;
    }
  }
  currentPin();
  reports();
  focusTicket(false);
  if (testing && result.endsAt)
    q('#expiry').textContent = 'El plazo del proyecto termina el ' + format(result.endsAt * 1000) + '.';
}
function targets(id) {
  const p = pages().find((p) => p.id === q('#page').value);
  select(
    q('#target'),
    p.targets.map((t) => [t.id, t.kind + ' · ' + t.label]),
    id,
  );
  q('#context').textContent = [state.title, p.path, width + ' px', state.stage].join(' · ');
}
function reports() {
  const mine = q('#mine');
  mine.replaceChildren();
  for (const t of state.tickets.filter(inFilter).reverse()) {
    const item = el('article');
    item.id = 'report-' + t.id;
    item.tabIndex = -1;
    item.append(
      ...(state.rounds ? [el('small', roundLabel(t), 'report-round')] : []),
      el(
        'strong',
        t.id + ' · ' + (t.status === 'done' && t.roundId !== undefined ? 'Finalizado' : states[t.status]),
      ),
      el('p', context(t), 'origin'),
      ...pinSummary(t),
      ...showAttachment(t),
      el('p', t.expected),
    );
    for (const pair of t.clarifications || []) {
      item.append(el('strong', pair.question));
      if (pair.answer) item.append(el('p', pair.answer));
      else {
        const label = el('label', 'Tu respuesta'),
          text = el('textarea');
        text.maxLength = 500;
        label.append(text);
        item.append(
          label,
          button('Enviar respuesta', () =>
            run(async () => {
              await api('answer', { id: t.id, revision: t.revision, answer: text.value });
              await load();
            }),
          ),
        );
      }
    }
    item.append(decision(t, false));
    mine.append(item);
  }
  if (!mine.childElementCount) mine.append(el('p', 'Aquí aparecerá el avance de tus solicitudes.', 'fine'));
}
capture.onsubmit = (e) => {
  e.preventDefault();
  if (pending) return;
  if (!state || !accepting()) return;
  const input = {
    ...Object.fromEntries(new FormData(capture)),
    width,
    ...currentPin(),
    ...(state.rounds && { roundId: currentRound()?.id ?? 0 }),
  };
  if (!attachment.hidden && screenshot) {
    if (screenshot.busy())
      return message({
        status: 400,
        message: 'Espera a que termine la captura o completa la marca. Pulsa Escape para cancelarla.',
      });
    try {
      const data = screenshot.read();
      if (data) input.screenshot = data;
    } catch (error) {
      return message({ status: 400, message: error.message });
    }
  }
  if (previous !== JSON.stringify(input)) {
    nonce = crypto.randomUUID();
    previous = JSON.stringify(input);
  }
  const pane = q('#confirm');
  pane.dataset.round = String(input.roundId ?? 0);
  pane.replaceChildren(
    el('h2', 'Revisa tu solicitud'),
    ...(state.rounds ? [el('strong', roundLabel(input))] : []),
    el('p', context(input)),
    ...pinSummary(input),
    ...(input.screenshot
      ? [el('strong', 'Comprueba que la captura no muestre datos privados.'), previewShot(input.screenshot)]
      : []),
    el('strong', labels[input.kind] + ' · Impacto ' + labels[input.impact]),
    el('p', input.expected),
    el('p', input.actual),
    button('Enviar reporte', () =>
      run(async () => {
        const current = state;
        const receipt = await api('report', input, nonce);
        if (current !== state) return;
        screenshot?.reset();
        pane.replaceChildren();
        previous = nonce = undefined;
        forgetPin();
        pane.hidden = true;
        capture.hidden = false;
        capture.elements.expected.value = capture.elements.actual.value = '';
        if (!inFilter(input)) filterRound = '';
        q('#receipt').textContent = receipt.id + ' · Reporte recibido';
        if (viaPortal()) {
          q('#receipt').append(portalLink(receipt.id));
          portalChannel?.postMessage('reported');
        }
        await load();
        window.scrollTo(0, 0);
      }),
    ),
    button(
      'Editar',
      () => {
        pane.replaceChildren();
        pane.hidden = true;
        capture.hidden = false;
      },
      'secondary',
    ),
  );
  q('#receipt').textContent = '';
  capture.hidden = true;
  pane.hidden = false;
  window.scrollTo(0, 0);
};
function board() {
  const needle = q('#search').value.trim().toLowerCase(),
    scope = q('#scope').value,
    impact = q('#impact').value;
  const rows = state.tickets.filter(
    (t) =>
      inFilter(t) &&
      (!scope || t.page === scope) &&
      (!impact || t.impact === impact) &&
      [t.id, t.assignee, t.expected, t.actual, targetOf(t).label, t.clientAlias || ''].some((v) =>
        v.toLowerCase().includes(needle),
      ),
  );
  q('#count').textContent = rows.length + ' de ' + state.tickets.length + ' tareas';
  const lanes = q('#board');
  lanes.replaceChildren();
  lanes.classList.toggle('with-approvals', !!state.rounds);
  for (const [key, label] of Object.entries(states)) {
    if (key === 'awaiting' && !state.rounds) continue;
    const group = rows.filter((t) => t.status === key).reverse(),
      lane = el('section', null, 'lane ' + key);
    const title = el('h2', key === 'done' && state.rounds ? 'Finalizados' : label);
    title.append(el('span', String(group.length)));
    lane.append(title);
    for (const t of group) {
      const card = button('', () => inspect(t), 'task'),
        top = el('span', t.id, 'top');
      top.append(el('span', labels[t.impact], t.impact));
      card.append(
        top,
        ...(state.rounds ? [el('span', roundLabel(t), 'by')] : []),
        ...(state.rounds && t.status === 'done' ? [el('span', statusLabel(t), 'by')] : []),
        el('span', pageOf(t).title + ' · ' + targetOf(t).label, 'origin'),
        ...pinSummary(t, 'card'),
        ...(state.comparison && t.hasAfterScreenshot
          ? [el('span', t.hasScreenshot ? 'Antes y después' : 'Resultado adjunto', 'by')]
          : t.hasScreenshot
            ? [el('span', 'Captura adjunta', 'by')]
            : []),
        el('strong', t.expected),
        ...(t.clientAlias ? [el('span', 'Cliente · ' + t.clientAlias, 'by')] : []),
        el('span', labels[t.kind] + ' · ' + (t.assignee || 'Sin asignar'), 'by'),
        ...planningSummary(t),
      );
      lane.append(card);
    }
    lanes.append(lane);
  }
}
function planningSummary({ plan }) {
  if (!state.admin || !plan) return [];
  const priority = { high: 'Alta', medium: 'Media', low: 'Baja' }[plan.priority];
  const text = [
    priority && 'Prioridad ' + priority,
    plan.due && 'Fecha ' + plan.due.split('-').reverse().join('/'),
    plan.hasIssue && 'Issue',
    plan.hasPr && 'PR',
  ]
    .filter(Boolean)
    .join(' · ');
  return text ? [el('span', text, 'by')] : [];
}
function testingReview(t, submit) {
  const box = el('section', null, 'qa-testing');
  const actions = el('div');
  const link = pinLink(t);
  if (link) {
    link.textContent = 'Abrir TEST';
    actions.append(link);
  }
  const messages = {
    matched: 'La página de TEST muestra la versión publicada por la ejecución de GitHub vinculada.',
    release: 'La versión publicada en TEST coincide con GitHub. La página no indica qué versión muestra.',
    published:
      'La página y su configuración pública responden en TEST. No se pudo vincular la versión a una ejecución.',
    workflow: 'GitHub confirmó el despliegue en TEST. Revisa el cambio en la aplicación.',
    application:
      'La versión que sirve la aplicación en TEST coincide con el PR vinculado. Comprueba el cambio en pantalla.',
    branch:
      'La versión de la aplicación coincide con la rama de entrega. Falta vincular el PR específico del cambio.',
    manual: 'No hay evidencia automática del despliegue. Revisa la aplicación en TEST antes de continuar.',
  };
  const summary = el('p');
  summary.setAttribute('role', 'status');
  const label = el('label', 'Abrí la página en TEST y confirmé el cambio');
  const reviewed = el('input');
  reviewed.type = 'checkbox';
  reviewed.required = true;
  label.prepend(reviewed);
  let stamp;
  const invalidate = (text) => {
    stamp = undefined;
    reviewed.checked = false;
    reviewed.disabled = submit.disabled = true;
    summary.textContent = text;
  };
  reviewed.onchange = () => {
    submit.disabled = !stamp || !reviewed.checked;
  };
  const check = button(
    'Comprobar TEST',
    () =>
      run(async () => {
        invalidate('Comprobando TEST…');
        check.disabled = true;
        try {
          const result = await api('testing-check', {
            id: t.id,
            revision: t.revision,
            workVersion: t.workVersion ?? 0,
          });
          // A status change or a closed task invalidates in-flight results.
          if (!box.isConnected || !dialog.open) return;
          if (!Object.hasOwn(messages, result.kind) || typeof result.stamp !== 'string' || !result.stamp)
            return invalidate('No se pudo comprobar TEST. Vuelve a intentarlo.');
          stamp = result.stamp;
          summary.textContent =
            messages[result.kind] +
            (Number.isFinite(Date.parse(result.checkedAt))
              ? ' Comprobación del ' + format(result.checkedAt)
              : '');
          reviewed.disabled = false;
        } catch (error) {
          if ([401, 403, 410].includes(error.status)) throw error;
          if (box.isConnected)
            invalidate(error.status ? error.message : 'No se pudo comprobar TEST. Vuelve a intentarlo.');
        } finally {
          check.disabled = false;
        }
      }),
    'secondary',
  );
  invalidate('Comprueba TEST y revisa el cambio antes de pedir la aprobación del cliente.');
  actions.append(check);
  box.append(actions, summary, label);
  q('#public-summary').before(box);
  return {
    invalidate,
    proof: () => (stamp && reviewed.checked ? { testingStamp: stamp, reviewed: 'yes' } : undefined),
  };
}
function approvedDraft(t) {
  const box = el('details', null, 'qa-draft');
  const heading = el('summary', 'Preparar borrador para Logs of Change');
  const note = el('p');
  note.setAttribute('role', 'status');
  const panel = el('div');
  box.append(heading, note, panel);
  const key = { id: t.id, revision: t.revision, workVersion: t.workVersion ?? 0 };
  const destination = 'https://test.logsofchange.lynxpardelle.com';
  let child,
    expires = 0,
    loading = false;
  const cancel = () => {
    child = undefined;
    expires = 0;
  };
  dialog.addEventListener('close', cancel, { once: true });
  box.ontoggle = async () => {
    if (!box.open) {
      cancel();
      return;
    }
    if (loading || panel.childElementCount) return;
    loading = true;
    note.textContent = 'Comprobando la aprobación…';
    try {
      const draft = await api('release-draft', key);
      if (!box.isConnected || !dialog.open) return;
      const fields = {};
      note.textContent =
        'La propuesta sigue aprobada. Completa el texto con el resultado concreto, sin datos privados.';
      const invalidate = () => {
        cancel();
        reviewed.checked = false;
        update();
        note.textContent = 'Revisa el texto actualizado antes de compartirlo.';
      };
      for (const [field, label, value, max] of [
        ['title', 'Nombre de la entrega', draft.title, 160],
        ['summary', 'Alcance', draft.summary, 5000],
        ['change', 'Cambio realizado', draft.changes[0], 700],
      ]) {
        const wrap = el('label', label);
        const input = el(field === 'title' ? 'input' : 'textarea');
        input.value = value;
        input.maxLength = max;
        input.oninput = invalidate;
        fields[field] = input;
        wrap.append(input);
        panel.append(wrap);
      }
      const approved = t.decisions.at(-1);
      const source = el('details');
      source.append(el('summary', 'Consultar texto aprobado en QA'), el('p', approved.summary));
      const consent = el(
        'label',
        'Revisé el texto para compartirlo con Logs of Change en TEST.',
        'draft-consent',
      );
      const reviewed = el('input');
      reviewed.type = 'checkbox';
      consent.prepend(reviewed);
      const actions = el('div', null, 'draft-actions');
      const fallback = el('textarea');
      fallback.readOnly = true;
      fallback.hidden = true;
      fallback.setAttribute('aria-label', 'Texto para copiar a Logs of Change');
      const read = async () => {
        if (!reviewed.checked || !dialog.open || !box.open || !box.isConnected) return;
        const values = Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.value]));
        try {
          const copy = await api('release-draft', { ...key, ...values, reviewed: 'yes' });
          if (
            reviewed.checked &&
            box.open &&
            dialog.open &&
            box.isConnected &&
            Object.keys(values).every((k) => fields[k].value === values[k])
          )
            return copy;
        } catch (e) {
          invalidate();
          note.textContent = e.status ? e.message : 'No se pudo verificar la aprobación. Inténtalo de nuevo.';
        }
      };
      const open = button('Abrir Logs of Change', () => {
        if (!reviewed.checked) return;
        child = window.open(destination + '/', '_blank');
        expires = Date.now() + 600000;
        note.textContent = child
          ? 'Elige el proyecto en Logs of Change y pulsa Nueva entrega → Importar desde QA. Mantén esta ventana abierta.'
          : 'Se bloqueó la ventana. Usa Copiar borrador y pégalo en Nueva entrega.';
      });
      const copy = button(
        'Copiar borrador',
        async () => {
          const body = await read();
          if (!body) return;
          const text = JSON.stringify(body);
          try {
            await navigator.clipboard.writeText(text);
            note.textContent =
              'Borrador copiado. En Logs of Change, elige Nueva entrega y pégalo en el campo de QA.';
          } catch {
            fallback.hidden = false;
            fallback.value = text;
            fallback.focus();
            fallback.select();
            note.textContent = 'Copia el texto seleccionado y pégalo en Nueva entrega.';
          }
        },
        'secondary',
      );
      const update = () => {
        fallback.hidden = true;
        fallback.value = '';
        open.disabled = copy.disabled =
          !reviewed.checked || Object.values(fields).some((f) => !f.value.trim());
      };
      reviewed.onchange = () => {
        cancel();
        update();
      };
      update();
      const exchange = async (event) => {
        const request = event.data?.request;
        if (
          !child ||
          event.origin !== destination ||
          event.source !== child ||
          event.data?.type !== 'qa-draft-request' ||
          typeof request !== 'string' ||
          !/^[0-9a-f-]{36}$/.test(request)
        )
          return;
        if (Date.now() > expires) {
          invalidate();
          note.textContent = 'Se venció la vista previa. Vuelve a revisar el texto.';
          return;
        }
        const receiver = child;
        const body = await read();
        if (receiver !== child) return;
        cancel();
        receiver.postMessage({ type: 'qa-draft-response', request, copy: body ?? null }, destination);
        if (body)
          note.textContent =
            'Texto enviado al formulario. Revisa el proyecto y pulsa Guardar borrador en Logs of Change.';
      };
      window.addEventListener('message', exchange);
      dialog.addEventListener('close', () => window.removeEventListener('message', exchange), { once: true });
      actions.append(open, copy);
      panel.append(
        source,
        el(
          'p',
          'Solo se comparten los tres campos editables. Elige el proyecto de destino y confirma el guardado allí.',
        ),
        consent,
        actions,
        fallback,
      );
    } catch (error) {
      note.textContent = error.status
        ? error.message
        : 'No se pudo preparar el borrador. Cierra y vuelve a abrir esta sección.';
    } finally {
      loading = false;
    }
  };
  return box;
}
function inspect(t) {
  const history = t.clarifications || [],
    waiting = !!history.length && !history.at(-1).answer;
  q('#ticket').textContent = t.id + ' · ' + labels[t.kind];
  const detail = q('#detail'),
    question = q('#question');
  detail.replaceChildren(
    el('p', context(t) + ' · ' + format(t.updatedAt), 'origin'),
    ...pinSummary(t, 'detail'),
    ...showAttachment(t),
    ...(t.clientAlias ? [el('strong', 'Cliente · ' + t.clientAlias)] : []),
    el('h3', 'Resultado esperado'),
    el('p', t.expected),
  );
  if (state.rounds) detail.prepend(el('p', roundLabel(t) + ' · ' + statusLabel(t), 'by'));
  if (state.admin) {
    const plan = el('a', 'Planificar y vincular GitHub', 'project-home');
    plan.href = '/projects?project=' + encodeURIComponent(project) + '#work/' + t.id;
    plan.rel = 'noopener noreferrer';
    plan.target = '_blank';
    detail.append(...planningSummary(t), plan);
  }
  detail.append(decision(t, true));
  if (state.admin && t.releaseDraft && t.status === 'done') detail.append(approvedDraft(t));
  if (locked(t)) detail.append(el('strong', 'Ronda cerrada · Solo lectura'));
  if (t.actual) detail.append(el('strong', 'Resultado actual'), el('p', t.actual));
  for (const row of history)
    detail.append(el('strong', row.question), el('p', row.answer || 'Esperando respuesta'));
  question.replaceChildren();
  const text = el('textarea');
  text.maxLength = 500;
  const readonly = locked(t);
  const withdraw = t.roundId !== undefined && ['awaiting', 'done'].includes(t.status);
  edit.hidden = readonly;
  if (
    !readonly &&
    !withdraw &&
    t.page !== 'intake' &&
    t.status !== 'done' &&
    !waiting &&
    history.length < 5
  ) {
    const details = el('details'),
      label = el('label', 'Pregunta visible para el cliente');
    label.append(text);
    details.append(
      el('summary', 'Pedir un dato al cliente'),
      label,
      button('Enviar pregunta', () =>
        run(async () => {
          if (['status', 'assignee', 'note', 'evidence'].some((k) => edit.elements[k].value !== t[k]))
            throw Object.assign(new Error('Guarda los cambios internos antes de preguntar.'), {
              status: 400,
            });
          await api('ask', { id: t.id, revision: t.revision, question: text.value });
          dialog.close();
          await load();
        }),
      ),
    );
    question.append(details);
  }
  const options = [t.status, ...(waiting ? [] : moves[t.status])];
  if (t.roundId !== undefined && t.status === 'verify') options[options.indexOf('done')] = 'awaiting';
  const status = q('#status');
  const submit = edit.querySelector('button[type="submit"]');
  let review;
  select(
    status,
    options.map((k) => [
      k,
      k === t.status ? statusLabel(t) : k === 'awaiting' ? 'Solicitar aprobación' : states[k],
    ]),
  );
  status.onchange = () => {
    const propose = status.value === 'awaiting' && !withdraw;
    edit.querySelector('.qa-testing')?.remove();
    edit.elements.summary.disabled = q('#public-summary').hidden = !propose;
    resultShot.hidden = !propose || readonly || state.comparison !== true;
    if (resultShot.hidden) afterEditor?.reset();
    else if (!afterEditor) {
      afterEditor = createScreenshot(resultShot);
      resultShot.querySelector('strong').textContent = 'Después · Captura visible para el cliente (opcional)';
      resultShot
        .querySelector('p')
        .prepend('Usa el mismo encuadre que la captura original cuando sea posible. ');
    }
    submit.disabled = readonly || (withdraw && status.value === t.status);
    review = propose && !readonly && t.testingCheck === true ? testingReview(t, submit) : undefined;
    submit.textContent = propose
      ? 'Solicitar aprobación'
      : withdraw && status.value === 'doing'
        ? 'Volver a trabajar'
        : 'Guardar tarea';
  };
  status.onchange();
  for (const id of ['assignee', 'note', 'evidence']) edit.elements[id].value = t[id];
  q('#help').textContent = waiting
    ? 'Hay una pregunta pendiente.'
    : withdraw
      ? 'Volver a En curso retira la revisión vigente y borra la evidencia. Se conserva el historial.'
      : 'El responsable, la nota y la evidencia son privados. Completa los tres campos para verificar.';
  q('#issue').textContent = '';
  const save = async (body) => {
    const current = state;
    let result;
    try {
      result = await api('update', body);
    } catch (error) {
      if (body.testingStamp && dialog.open) {
        resultPreview.hidden = true;
        resultPreview.replaceChildren();
        edit.hidden = question.hidden = false;
        review?.invalidate('Vuelve a comprobar TEST antes de solicitar la aprobación.');
      }
      throw error;
    }
    if (state !== current) return;
    dialog.close();
    deliveryNote.textContent = '';
    if (body.status === 'awaiting' && result?.delivery) {
      const text = {
        sent: 'El servicio de correo aceptó el aviso. La recepción aún no está confirmada.',
        unconfirmed: 'No pudimos confirmar el envío del correo. La propuesta ya está disponible en QA.',
        skipped: 'La propuesta está disponible en QA sin aviso por correo.',
      };
      if (Object.hasOwn(text, result.delivery))
        deliveryNote.textContent = t.id + ' · Solicitud de aprobación guardada. ' + text[result.delivery];
    }
    // A failed board refresh must not make a committed proposal look unsent.
    await load();
    if (deliveryNote.textContent) deliveryNote.scrollIntoView({ block: 'nearest' });
  };
  edit.onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      if (
        submit.disabled ||
        (withdraw &&
          !confirm('¿Volver a trabajar en este cambio? Se necesitarán nuevas pruebas y aprobación.'))
      )
        return;
      if (text.value.trim())
        throw Object.assign(new Error('Envía o borra la pregunta primero.'), { status: 400 });
      const proof = review?.proof();
      if (status.value === 'awaiting' && t.testingCheck === true && !proof) return;
      const body = {
        id: t.id,
        revision: t.revision,
        ...(t.workVersion && { workVersion: t.workVersion }),
        ...Object.fromEntries(new FormData(edit)),
        ...proof,
      };
      if (resultShot.hidden || body.status !== 'awaiting') return save(body);
      let image;
      try {
        image = afterEditor.read();
      } catch (error) {
        throw Object.assign(error, { status: 400 });
      }
      if (!image) return save(body);
      // Send only the flattened image and text that the operator explicitly reviewed.
      const share = button('Confirmar envío al cliente', () =>
        run(() => save({ ...body, afterScreenshot: image })),
      );
      const back = button(
        'Editar propuesta',
        () => {
          if (pending) return;
          resultPreview.hidden = true;
          resultPreview.replaceChildren();
          edit.hidden = question.hidden = false;
          q('#issue').textContent = '';
          edit.elements.summary.focus();
        },
        'secondary',
      );
      const title = el('h3', 'Así verá el cliente el resultado');
      title.tabIndex = -1;
      edit.hidden = question.hidden = true;
      resultPreview.hidden = false;
      resultPreview.replaceChildren(
        title,
        el('p', body.summary),
        previewShot(image),
        el(
          'p',
          'Comprueba que no haya datos privados. El cliente podrá consultar esta captura al revisar el cambio.',
        ),
        share,
        back,
      );
      title.focus();
    });
  };
  dialog.showModal();
  dialog.scrollTop = 0;
}
function login(input, endpoint = 'login') {
  return run(async () => {
    await api(endpoint, input);
    reset();
    channels?.postMessage('refresh');
    await load();
  });
}
q('#access').onsubmit = (e) => {
  e.preventDefault();
  if (!testing) return;
  const code = e.target.elements.code.value.replace(/[\s-]/g, '').toLowerCase();
  e.target.reset();
  if (!/^[a-f0-9]{44}$/.test(code)) {
    message({ status: 400, message: 'Revisa que hayas copiado el código completo.' });
    return;
  }
  login({ username: 'round-' + code.slice(0, 12), password: 'Az1!' + code.slice(12) });
};
q('#identity').onsubmit = (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  if (testing) data.username = data.username.trim().toLowerCase();
  login(data, testing ? 'administrator' : 'login');
  e.target.reset();
};
q('#login-mode').onclick = () => {
  q('#access').reset();
  q('#identity').reset();
  credentialsMode = !credentialsMode;
  q('#alert').textContent = '';
  showLogin();
  q(credentialsMode ? '#identity input' : '#access input').focus();
};
q('#cancel-password').onclick = () => {
  passwordForm.reset();
  q('#personal').hidden = true;
  q('#controls button').focus();
};
passwordForm.onsubmit = (e) => {
  e.preventDefault();
  const { current, password, confirm } = Object.fromEntries(new FormData(passwordForm));
  if (password !== confirm) {
    message({ status: 400, message: 'Las contraseñas nuevas no coinciden.' });
    passwordForm.elements.confirm.focus();
    return;
  }
  run(async () => {
    passwordForm.reset();
    await api('password', { current, password });
    reset();
    credentialsMode = true;
    showLogin();
    channels?.postMessage('refresh');
    q('#alert').textContent = 'Contraseña actualizada. Inicia sesión con tu nueva contraseña.';
    q('#identity input').focus();
  });
};
for (const role of ['reporter', 'operator']) q('#' + role).onclick = () => login({ role });
q('#page').onchange = () => {
  forgetPin();
  targets('page');
};
q('#target').onchange = forgetPin;
for (const id of ['#search', '#scope', '#impact']) q(id).oninput = board;
q('#dismiss').onclick = () => {
  if (!pending) dialog.close();
};
dialog.oncancel = (e) => {
  if (pending) e.preventDefault();
};
dialog.onclose = () => {
  clearProposal();
  edit.reset();
  edit.onsubmit = null;
  q('#question').replaceChildren();
  q('#detail').replaceChildren();
};
function init() {
  reset();
  if (!validRoute()) {
    q('#loading').hidden = true;
    q('#alert').textContent = 'Enlace de revisión inválido.';
    return;
  }
  run(load);
}
if (channels)
  channels.onmessage = () => {
    if (!viaPortal()) init();
  };
if (portalChannel)
  portalChannel.onmessage = ({ data }) => {
    if (data !== 'change' || !viaPortal()) return;
    reset();
    reportAccess(false, 'Cambió la sesión del portal. Comprueba tu acceso antes de continuar.');
  };
// Email apps can reuse an existing tab. A fragment-only navigation does
// not rerun init. Refresh the authorized list before locating the ticket.
window.addEventListener('hashchange', (event) => {
  if (overviewEntry) {
    const editor = overviewRoot.querySelector('dialog.work-dialog[open]');
    if (editor && !editor.dispatchEvent(new Event('beforeleave', { cancelable: true }))) {
      history.replaceState(history.state, '', event.oldURL);
      return;
    }
    if (state || pending || !overviewRoot.hidden) refreshOverview();
    return;
  }
  if (!state || !/^#ticket=QA-\d{3}$/.test(location.hash)) return;
  const replying = editingReply();
  const editing = document.querySelector(
    '#ad-settings:not([hidden]), #qa-alerts-panel:not([hidden]), #personal:not([hidden]), dialog[open], #qa-round-editor:not([hidden])',
  );
  if (replying || editing || pending) {
    message({
      status: 409,
      message: 'Termina tus cambios, cierra el editor y pulsa Actualizar para abrir el folio.',
    });
    return;
  }
  run(load);
});
window.addEventListener('pagehide', reset);
window.addEventListener('pageshow', (e) => {
  if (e.persisted) init();
});
init();
