const root = document.querySelector('#work'),
  notice = document.querySelector('#notice'),
  title = document.querySelector('#title');
const oauth = location.pathname === '/oauth/authorize';
const request = oauth ? location.search.slice(1) : null;
const review = !oauth && location.hash ? new URLSearchParams(location.hash.slice(1)) : null;
if (oauth) history.replaceState(null, '', '/assistants');
const project = 'zooberiah';
let session,
  busy = false,
  timer,
  epoch = 0;
const date = (ms) =>
  new Date(ms).toLocaleString('es-MX', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/Chicago',
  }) + ' CT';
function el(tag, value, css) {
  const n = document.createElement(tag);
  if (value !== undefined) n.textContent = value;
  if (css) n.className = css;
  return n;
}
function panel(name, host = root) {
  const p = el('section');
  p.append(el('h2', name));
  host.append(p);
  return p;
}
function anchor(label, url, newTab = false) {
  const a = el('a', label);
  a.href = url;
  if (newTab) {
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
  return a;
}
function button(label, fn, secondary = false) {
  const b = el('button', label, secondary ? 'secondary' : '');
  b.type = 'button';
  b.onclick = () => run(fn);
  return b;
}
function checkbox(host, label) {
  const l = el('label'),
    c = el('input');
  c.type = 'checkbox';
  l.append(c, el('span', label));
  host.append(l);
  return c;
}
function end() {
  epoch++;
  clearTimeout(timer);
  session = null;
  root.replaceChildren();
}
function login() {
  end();
  notice.textContent =
    'Inicia sesión en el tablero con una cuenta de administración. Después vuelve a esta pestaña.';
  root.append(anchor('Abrir tablero en otra pestaña', '/board', true), button('Ya inicié sesión', load));
}
async function run(action) {
  if (busy) return;
  busy = true;
  document.body.setAttribute('aria-busy', 'true');
  notice.textContent = '';
  const current = epoch;
  try {
    await action();
  } catch (e) {
    if (current !== epoch) return;
    if ([401, 403].includes(e.status)) return login();
    const expired = e.status === 409 || e.status === 410;
    if (expired) root.replaceChildren(button('Volver a consultar', load));
    notice.textContent = expired
      ? 'Esta información cambió. Comprueba la versión actual.'
      : e.status === 400
        ? 'Solicitud no válida. Inicia la conexión desde el asistente.'
        : 'No se pudo comprobar el resultado. Actualiza antes de volver a intentarlo.';
    if (!root.childElementCount) root.append(button('Actualizar', load));
  } finally {
    busy = false;
    document.body.setAttribute('aria-busy', 'false');
  }
}
async function api(name, data, site = project) {
  const n = epoch;
  const response = await fetch('/api/' + name + (data ? '' : '?project=' + encodeURIComponent(site)), {
    method: data ? 'POST' : 'GET',
    cache: 'no-store',
    redirect: 'error',
    credentials: 'same-origin',
    headers: data ? { 'content-type': 'application/json', 'x-qa-csrf': session.csrf } : {},
    ...(data && { body: JSON.stringify({ ...data, project: site }) }),
  });
  if (!response.ok) throw Object.assign(new Error(), { status: response.status });
  const value = await response.json();
  if (n !== epoch) throw Error();
  return value;
}
async function load() {
  root.replaceChildren();
  clearTimeout(timer);
  session = await api('assistants');
  timer = setTimeout(login, Math.max(1, session.expires - Date.now()));
  if (oauth) await consent();
  else if (review) await proposal();
  else connections();
}
const instructions = [
  [
    'Claude',
    'En Claude Desktop, agrega un conector personalizado. Usa OAuth y el registro automático (DCR).',
    'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
  ],
  [
    'ChatGPT',
    'En Complementos, agrega un servidor MCP personalizado. Elige OAuth y registro dinámico. Si no ves la opción en escritorio, revisa la versión web y los permisos de tu espacio.',
    'https://learn.chatgpt.com/docs/plugins',
  ],
  [
    'Gemini',
    'En Gemini web, abre las aplicaciones conectadas y agrega una aplicación personalizada si está disponible para tu cuenta. También puedes configurar Gemini CLI.',
    'https://support.google.com/gemini/answer/17209137',
  ],
];
function connections() {
  const intro = panel('1. Copia la dirección del servidor MCP');
  intro.className = 'endpoint';
  const url = location.origin + '/team-tools';
  intro.append(
    el(
      'p',
      'Usa la misma dirección para cada asistente. Autoriza cada conexión por separado con tu cuenta del equipo.',
    ),
    el('code', url),
    button('Copiar dirección', async () => {
      try {
        await navigator.clipboard.writeText(url);
        notice.textContent = 'Dirección copiada.';
      } catch {
        notice.textContent = 'Selecciona la dirección y cópiala manualmente.';
      }
    }),
  );
  root.append(el('h2', '2. Elige tu asistente'));
  const grid = el('div', undefined, 'connect-grid');
  root.append(grid);
  for (const [name, text, url] of instructions) {
    const p = panel(name, grid);
    p.append(el('p', text, 'detail'), anchor('Ver guía de ' + name, url, true));
  }
  const test = panel('3. Prueba el acceso');
  test.append(
    el('p', 'Después de autorizar, escribe en el chat del asistente'),
    el(
      'code',
      'Agrupa mis pendientes de QA por proyecto. Para el primero, usa qa_get_work_context con su proyecto y folio. Indica prioridad, fecha, avance técnico y si hay un despliegue registrado. Incluye el enlace a Mi trabajo.',
    ),
    el(
      'p',
      'Comprueba que el asistente devuelve los proyectos esperados. Una autorización por sí sola no confirma que el chat haya hecho una consulta.',
      'detail',
    ),
  );
  const active = panel('Tus autorizaciones');
  active.append(
    el(
      'p',
      'Para registrar avances y pruebas, vuelve a conectar el asistente y habilita el registro de ejecuciones. Los permisos anteriores se conservan hasta que los sustituyas o revoques.',
      'detail',
    ),
  );
  if (!session.connections.length) active.append(el('p', 'Aún no has autorizado a un asistente.'));
  for (const link of session.connections) {
    const row = el('div', undefined, 'row');
    row.append(
      el('strong', link.provider),
      el(
        'span',
        (link.canExecute
          ? 'Consulta, gestión y registro de ejecuciones'
          : link.canWrite
            ? 'Consulta y gestión'
            : 'Solo consulta') +
          ' · Vence ' +
          date(link.expires),
        'detail',
      ),
      button(
        'Revocar ' + link.provider,
        async () => {
          if (!window.confirm('¿Revocar el acceso de ' + link.provider + ' a todos tus proyectos de QA?'))
            return;
          await api('assistant-revoke', { provider: link.provider, version: link.version });
          await load();
          notice.textContent = 'Autorización revocada.';
        },
        true,
      ),
    );
    active.append(row);
  }
  active.append(button('Actualizar autorizaciones', load, true));
}
async function consent() {
  const info = await api('assistant-inspect', { request });
  const local = info.provider === 'Gemini CLI';
  title.textContent = local ? 'Conectar un cliente local' : 'Conectar ' + info.provider;
  const p = panel('Acceso a todos tus proyectos de QA');
  p.append(
    el(
      'p',
      'El asistente podrá consultar alias de proyectos, folios, prioridades, fechas de compromiso, estados, actividad y enlaces a QA. También podrá consultar proyectos que se incorporen después.',
    ),
    el(
      'p',
      'Verá números de Issues y PR, además del ambiente y el estado de despliegue que informe GitHub. También verá el asistente asignado, su avance y los totales de pruebas declarados. Estos datos no confirman que el sitio se haya validado.',
    ),
    el(
      'p',
      'Quedan fuera los textos de reportes, los nombres de clientes y repositorios, las notas, las capturas y los datos de acceso.',
      'detail',
    ),
    el(
      'p',
      'Vence ' + date(info.expires) + (info.offline ? ' · Puede renovar su sesión hasta esa fecha.' : ''),
    ),
    el('p', 'Destino de la respuesta de autorización', 'tag'),
    el('code', info.redirect),
  );
  if (local)
    p.append(
      el(
        'p',
        'Es una aplicación en este equipo. El destino local no permite verificar su identidad. Continúa solo si acabas de solicitarlo en Gemini CLI.',
        'warning',
      ),
    );
  if (info.replaces)
    p.append(el('p', 'Esta conexión sustituirá la autorización anterior para este asistente.', 'warning'));
  const write = info.canWrite
    ? checkbox(
        p,
        'Permitir que marque mis avisos como leídos o sin leer y prepare cambios de estado. Cada cambio de estado requiere mi confirmación en QA.',
      )
    : null;
  const execute = write
    ? checkbox(
        p,
        'Permitir también el registro de ejecuciones, avances y pruebas en las tareas asignadas a este asistente. Puede solicitar revisión o señalar un bloqueo. No puede desplegar ni aprobar cambios.',
      )
    : null;
  if (execute) execute.disabled = true;
  const ok = checkbox(p, 'Inicié esta conexión y reconozco el destino mostrado.');
  const decide = async (mode) => {
    const { redirect } = await api('assistant-authorize', { request, mode, version: info.version });
    const dest = new URL(redirect);
    if (dest.origin + dest.pathname !== info.redirect) throw Error();
    end();
    notice.textContent = 'Volviendo al asistente…';
    location.replace(dest.href);
  };
  const allow = button('Autorizar consulta', () =>
    decide(!write?.checked ? 'read' : execute.checked ? 'execute' : 'manage'),
  );
  allow.disabled = true;
  ok.onchange = () => (allow.disabled = !ok.checked);
  if (write) {
    write.onchange = execute.onchange = () => {
      execute.disabled = !write.checked;
      if (execute.disabled) execute.checked = false;
      allow.textContent = execute.checked
        ? 'Autorizar consulta, gestión y registro de ejecuciones'
        : write.checked
          ? 'Autorizar consulta y gestión'
          : 'Autorizar consulta';
    };
  }
  const row = el('div', undefined, 'row');
  row.append(
    allow,
    button('Cancelar', () => decide('deny'), true),
  );
  p.append(row);
}
const names = { new: 'Nuevo', doing: 'En curso', blocked: 'Bloqueado', verify: 'En pruebas' };
const next = {
  new: ['doing', 'blocked'],
  doing: ['verify', 'blocked'],
  blocked: ['doing'],
  verify: ['doing', 'blocked'],
};
async function proposal() {
  title.textContent = 'Revisar cambio de estado';
  const site = review.get('project'),
    id = review.get('ticket'),
    status = review.get('status'),
    revision = Number(review.get('revision'));
  if (
    review.size !== 4 ||
    !/^[a-z][a-z0-9-]{0,49}$/.test(site || '') ||
    !/^QA-\d{3}$/.test(id || '') ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !['doing', 'blocked', 'verify'].includes(status)
  )
    throw { status: 400 };
  const board = await api('state', null, site);
  const t = board.tickets.find((t) => t.id === id);
  const p = panel(board.title + ' · ' + id);
  const href = '/board?project=' + site + '#ticket=' + id;
  p.append(anchor('Abrir el reporte en el tablero', href, true));
  if (
    !board.admin ||
    board.csrf !== session.csrf ||
    !t ||
    t.revision !== revision ||
    !next[t.status]?.includes(status) ||
    t.clarifications?.some((pair) => !pair.answer)
  ) {
    p.append(
      el('p', 'La propuesta ya no se puede aplicar. Revisa el estado actual en el tablero.', 'warning'),
    );
    return;
  }
  p.append(
    el('p', 'Solicitud del cliente', 'tag'),
    el('p', t.expected),
    el('strong', names[t.status] + ' → ' + names[status]),
    el(
      'p',
      'Esta propuesta viene de un enlace. Comprueba el proyecto y el cambio antes de confirmar. Se aplican los avisos configurados para este reporte.',
      'detail',
    ),
  );
  if (t.evidence && status === 'doing')
    p.append(
      el('p', 'Volver al trabajo en curso retirará la evidencia de verificación anterior.', 'warning'),
    );
  const reason = el('textarea');
  if (status === 'blocked') {
    reason.id = 'reason';
    reason.required = true;
    reason.rows = 3;
    reason.maxLength = 500;
    reason.value = t.note;
    const label = el('label', 'Motivo del bloqueo');
    label.htmlFor = 'reason';
    p.append(
      label,
      reason,
      el('p', 'Esta nota interna sustituye la anterior. Conserva lo que siga siendo útil.', 'detail'),
    );
  }
  const accept = checkbox(p, 'Revisé el reporte y quiero aplicar este cambio.');
  const apply = button('Confirmar cambio', async () => {
    if (!accept.checked || (status === 'blocked' && !reason.value.trim())) return;
    const { assignee, note, evidence } = t;
    const result = await api(
      'update',
      {
        id,
        revision,
        status,
        assignee,
        note: status === 'blocked' ? reason.value : note,
        evidence,
        ...(t.workVersion && { workVersion: t.workVersion }),
      },
      site,
    );
    if (result.id !== id || result.status !== status) throw Error();
    root.replaceChildren();
    notice.textContent = 'Estado actualizado.';
    root.append(anchor('Ver reporte actualizado', href));
  });
  apply.disabled = true;
  accept.onchange = reason.oninput = () =>
    (apply.disabled = !accept.checked || (status === 'blocked' && !reason.value.trim()));
  const row = el('div', undefined, 'row');
  row.append(apply, anchor('Cancelar', '/projects#notifications'));
  p.append(row);
}
addEventListener('hashchange', () => {
  end();
  location.reload();
});
addEventListener('pagehide', end);
addEventListener('pageshow', (event) => {
  if (event.persisted) run(load);
});
run(load);
