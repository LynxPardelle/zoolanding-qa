// Operator-side module. There is deliberately no HTTP listener, argv parser or MCP tool.
const opaque = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const statuses = new Set(['new', 'doing', 'blocked', 'verify', 'done']);

function allowed(origin) {
  if (typeof origin !== 'string') return false;
  try {
    const url = new URL(origin);
    return (
      url.protocol === 'https:' &&
      origin === url.origin &&
      process.env.QA_ADMIN_ORIGINS?.split(',').some((entry) => entry.trim() === origin)
    );
  } catch {
    return false;
  }
}

function sessionCookie(headers) {
  const cookies = headers.getSetCookie().filter((line) => line.startsWith('__Host-qa='));
  if (cookies.length !== 1) return;
  const [cookie, ...attributes] = cookies[0].split(';').map((s) => s.trim());
  const flags = attributes.map((a) => a.toLowerCase());
  if (
    /^__Host-qa=[0-9a-f]{64}$/.test(cookie) &&
    flags.includes('secure') &&
    flags.includes('httponly') &&
    flags.includes('path=/') &&
    !flags.some((a) => a.startsWith('domain='))
  )
    return cookie;
}

export async function importSolicitud({
  bridge,
  ref,
  project,
  summary,
  apiOrigin,
  username,
  password,
  fetchImpl = fetch,
}) {
  if (
    !allowed(apiOrigin) ||
    typeof fetchImpl !== 'function' ||
    typeof username !== 'string' ||
    !/^[a-zA-Z0-9_-]{3,100}$/.test(username) ||
    typeof password !== 'string' ||
    password.length < 16 ||
    password.length > 256 ||
    !opaque(ref) ||
    typeof project !== 'string' ||
    typeof summary !== 'string'
  ) {
    throw new Error('Revisa la configuración del operador y el destino autorizado de QA.');
  }
  const selected = { ref, qaProjectId: project, summary };
  const prepared = await bridge.prepare(selected);
  if (prepared.ref !== ref || prepared.qaProjectId !== project || typeof prepared.summary !== 'string') {
    throw new Error('La selección no corresponde al proyecto de QA.');
  }
  const reviewed = prepared.summary;

  async function post(endpoint, body, session) {
    const headers = { 'content-type': 'application/json', origin: apiOrigin };
    if (session) {
      headers.cookie = session.cookie;
      headers['x-qa-csrf'] = session.csrf;
    }
    const response = await fetchImpl(apiOrigin + '/api/' + endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
    });
    if (!response.ok || response.redirected) throw new Error('Respuesta no disponible.');
    return response;
  }

  let session;
  try {
    const login = await post('login', { username, password, project });
    const cookie = sessionCookie(login.headers);
    const { csrf, role } = await login.json();
    if (cookie && opaque(csrf)) session = { cookie, csrf, role };
  } catch {
    // Discard upstream bodies, provider exceptions and any request diagnostics.
  }
  if (!session) throw new Error('No se pudo verificar la sesión de QA.');

  let receipt;
  try {
    if (session.role !== 'operator') throw new Error('La cuenta de QA requiere acceso de operador.');
    // Confirm the revision is still available after authentication.
    const current = await bridge.prepare(selected);
    if (current.ref !== ref || current.qaProjectId !== project || current.summary !== reviewed) {
      throw new Error('La selección cambió. Vuelve a revisar la solicitud.');
    }
    try {
      const response = await post('import', { ref, summary: reviewed, project }, session);
      const { id, status } = await response.json();
      if (typeof id === 'string' && /^QA-\d{3,16}$/.test(id) && statuses.has(status))
        receipt = { id, status };
    } catch {
      // A transport failure can occur after the server has committed the ticket.
    }
    if (!receipt)
      throw new Error(
        'No se confirmó la importación. Revisa el tablero antes de reintentar con la misma referencia.',
      );
    return receipt;
  } finally {
    try {
      await post('logout', { project }, session);
    } catch {
      if (receipt) throw new Error('La tarea quedó registrada. Comprueba el cierre de la sesión de QA.');
      throw new Error('Comprueba el tablero y el cierre de la sesión de QA antes de reintentar.');
    }
  }
}
