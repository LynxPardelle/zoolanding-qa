import { createHash, timingSafeEqual } from 'node:crypto';
import { ensure, exact, denied, hash, nonce, Refusal } from './validation.mjs';
import { REGISTRY, rootPk, compiled } from './landings.mjs';
import { permanentAdmin } from './administrator.mjs';
import { markTeam } from './team.mjs';
import { overview } from './overview.mjs';
import { workIdentity, workAssistants as providers } from './work.mjs';
import { teamMcp } from './integrations/team-mcp.mjs';
import { recordExecution } from './executions.mjs';

const now = () => Math.floor(Date.now() / 1000);
const scopes = ['qa.read', 'qa.manage', 'offline_access'];
const methods = ['none', 'client_secret_post', 'client_secret_basic'];
const linkKey = (sub, provider) => ({ pk: 'CONNECT#' + hash(sub), sk: provider });
const ref = (sk, key) => ({ pk: 'MCP#' + hash(key), sk });
const json = (value, statusCode = 200, headers = {}) => ({
  statusCode,
  headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  body: JSON.stringify(value),
});
const codeFormat = (x) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const oneOf = (value, allowed) => typeof value === 'string' && allowed.includes(value);
const fresh = (row) => row && Number.isSafeInteger(row.ttl) && row.ttl > now();

function providerOf(url) {
  if (url === 'https://claude.ai/api/mcp/auth_callback') return 'Claude';
  if (
    url === 'https://chatgpt.com/connector_platform_oauth_redirect' ||
    /^https:\/\/chatgpt\.com\/connector\/oauth\/[a-zA-Z0-9_-]{1,160}$/.test(url)
  )
    return 'ChatGPT';
  if (
    /^https:\/\/oauth-redirect\.googleusercontent\.com\/[ar]\/[A-Za-z0-9_-][A-Za-z0-9_.~-]{0,255}$/.test(url)
  )
    return 'Gemini';
  const local = /^http:\/\/localhost:([1-9][0-9]{3,4})\/oauth\/callback$/.exec(url);
  if (local && +local[1] >= 1024 && +local[1] <= 65535) return 'Gemini CLI';
  throw new Refusal(400, 'El destino OAuth no está autorizado.');
}
function form(raw) {
  ensure(typeof raw === 'string' && raw.length <= 9500);
  const params = new URLSearchParams(raw);
  ensure(params.size === new Set(params.keys()).size && params.size <= 22);
  return Object.fromEntries(params);
}
function permissions(scope, available = scopes) {
  ensure(typeof scope === 'string' && scope.length <= 160);
  const values = scope.trim().split(/ +/);
  ensure(values.includes('qa.read') && values.every((v) => available.includes(v)));
  return available.filter((s) => values.includes(s));
}
async function clientById(store, id) {
  ensure(codeFormat(id));
  const c = await store.get(ref('CLIENT', id));
  ensure(fresh(c));
  return c;
}
async function register(store, raw) {
  const body = JSON.parse(raw);
  ensure(Array.isArray(body?.redirect_uris) && body.redirect_uris.length === 1);
  const uri = body.redirect_uris[0];
  ensure(typeof uri === 'string' && uri.length < 500);
  const provider = providerOf(uri);
  const method = body.token_endpoint_auth_method ?? 'client_secret_basic';
  ensure(oneOf(method, methods));
  if (body.grant_types !== undefined)
    ensure(
      Array.isArray(body.grant_types) &&
        body.grant_types.includes('authorization_code') &&
        body.grant_types.every((t) => ['authorization_code', 'refresh_token'].includes(t)),
    );
  if (body.response_types !== undefined)
    ensure(
      Array.isArray(body.response_types) &&
        body.response_types.length === 1 &&
        body.response_types[0] === 'code',
    );
  const id = nonce(),
    secret = method === 'none' ? null : nonce(),
    issued = now(),
    ttl = issued + 90 * 86400;
  const grants = body.grant_types ?? ['authorization_code', 'refresh_token'];
  const allowed = body.scope ? permissions(body.scope) : scopes;
  await store.put({
    ...ref('CLIENT', id),
    provider,
    uri,
    method,
    allowed,
    grants,
    ttl,
    ...(secret && { secretHash: hash(secret) }),
  });
  return json(
    {
      client_id: id,
      client_id_issued_at: issued,
      client_name: provider,
      redirect_uris: [uri],
      response_types: ['code'],
      grant_types: grants,
      scope: allowed.join(' '),
      token_endpoint_auth_method: method,
      ...(secret && { client_secret: secret, client_secret_expires_at: ttl }),
    },
    201,
  );
}
async function inspect(store, origin, raw) {
  const p = form(raw),
    c = await clientById(store, p.client_id);
  ensure(p.response_type === 'code' && p.redirect_uri === c.uri && providerOf(c.uri) === c.provider);
  ensure(!Object.hasOwn(p, 'resource') || p.resource === origin + '/team-tools');
  ensure(p.code_challenge_method === 'S256' && /^[\w-]{43}$/.test(p.code_challenge ?? ''));
  ensure(p.state && p.state.length <= 4096 && !/[\p{Cc}]/u.test(p.state));
  const requested = p.scope ? permissions(p.scope, c.allowed) : c.allowed;
  return { client: p.client_id, challenge: p.code_challenge, state: p.state, c, requested };
}
function publicConnection(row) {
  return {
    provider: row.sk,
    version: row.version,
    canWrite: row.allowed.includes('qa.manage'),
    ...(row.canExecute === true && row.allowed.includes('qa.manage') && { canExecute: true }),
    expires: row.ttl * 1000,
  };
}

export async function manageAssistant({ store, session, grant, member, origin, path, input }) {
  const { sub, grantVersion } = session;
  const lookup = (provider) => store.get(linkKey(sub, provider));
  const current = (row) => fresh(row) && row.active && row.grantVersion === grantVersion && row.sub === sub;
  await store.limit('CONNECT#MANAGER#' + hash(sub), 40);
  if (path === '/api/assistants') {
    exact(input, []);
    const links = await Promise.all(providers.map(lookup));
    return {
      csrf: session.csrf,
      expires: session.ttl * 1000,
      connections: links.filter(current).map(publicConnection),
    };
  }
  const persist = async (link, prior, proof) => {
    await store.connect({
      session,
      grant,
      link,
      prior,
      proof,
      event: {
        action: proof ? 'connect' : 'revoke',
        ...(proof && link.canExecute === true && { canExecute: true }),
        provider: link.sk,
        at: new Date().toISOString(),
        actor: hash(sub),
        ttl: now() + 7 * 86400,
      },
    });
  };
  if (path === '/api/assistant-revoke') {
    exact(input, ['provider', 'version']);
    ensure(oneOf(input.provider, providers));
    const prior = await lookup(input.provider);
    ensure(current(prior) && prior.version === input.version, 'Actualiza tus conexiones.', 409);
    await persist({ ...prior, active: false, version: nonce() }, prior.version);
    return { ok: true };
  }
  const inspectOnly = path === '/api/assistant-inspect';
  exact(input, inspectOnly ? ['request'] : ['request', 'mode', 'version']);
  const { client, challenge, state, c, requested } = await inspect(store, origin, input.request);
  const prior = await lookup(c.provider);
  const canWrite = requested.includes('qa.manage');
  const offline = requested.includes('offline_access') && c.grants.includes('refresh_token');
  const ttl = Math.min(c.ttl, member.ttl ?? Infinity, now() + (offline ? 7 * 86400 : 1800));
  if (inspectOnly)
    return {
      provider: c.provider,
      redirect: c.uri,
      canWrite,
      offline,
      expires: ttl * 1000,
      replaces: !!current(prior),
      version: prior?.version ?? '',
    };
  ensure(input.version === (prior?.version ?? ''), 'La conexión cambió. Repite el proceso.', 409);
  const managing = input.mode === 'manage' || input.mode === 'execute';
  ensure(['deny', 'read'].includes(input.mode) || (managing && canWrite));
  const dest = new URL(c.uri);
  dest.searchParams.set('state', state);
  dest.searchParams.set('iss', origin);
  if (input.mode === 'deny') dest.searchParams.set('error', 'access_denied');
  else {
    const code = nonce(),
      version = nonce();
    const key = linkKey(sub, c.provider);
    const allowed = requested.filter(
      (s) => (s !== 'qa.manage' || managing) && (s !== 'offline_access' || offline),
    );
    const link = {
      ...key,
      version,
      active: true,
      sub,
      grantVersion,
      client,
      allowed,
      ...(input.mode === 'execute' && { canExecute: true }),
      ttl,
      ...(session.permanent && { permanent: true, username: session.username }),
    };
    const connector = { ...key, provider: c.provider, version };
    await persist(link, prior?.version, {
      ...ref('CODE', code),
      version: nonce(),
      client,
      challenge,
      connector,
      audience: origin + '/team-tools',
      ttl: Math.min(ttl, now() + 120),
    });
    dest.searchParams.set('code', code);
  }
  return { redirect: dest.href };
}

async function validateGrant({ store, origin, auth }, item) {
  ensure(fresh(item) && item.audience === origin + '/team-tools', denied, 401);
  const { pk, sk, version } = item.connector;
  const link = await store.get({ pk, sk });
  ensure(
    fresh(link) &&
      link.active &&
      link.version === version &&
      link.client === item.client &&
      link.pk === 'CONNECT#' + hash(link.sub),
    denied,
    401,
  );
  const grant = { pk: rootPk, sk: 'MEMBER#' + link.sub };
  const member = await store.get(grant);
  ensure(
    member?.manageLandings === true &&
      member.active === true &&
      member.role === 'operator' &&
      member.grantVersion === link.grantVersion &&
      !member.webOnly,
    denied,
    401,
  );
  if (link.permanent)
    ensure(
      permanentAdmin(member, 'testing', link.sub, link.username) &&
        (await auth.current(link.username)) === link.sub,
      denied,
      401,
    );
  else ensure(!Object.hasOwn(member, 'permanent') && fresh(member), denied, 401);
  return { link, grant };
}

async function exchange(deps, raw, authorization) {
  const { store, origin } = deps;
  const p = form(raw);
  if (authorization) {
    ensure(/^Basic [a-zA-Z0-9+/]+=*$/i.test(authorization) && !p.client_secret);
    const pair = Buffer.from(authorization.slice(6), 'base64').toString().split(':');
    ensure(pair.length === 2 && (!p.client_id || p.client_id === pair[0]));
    [p.client_id, p.client_secret] = pair;
  }
  const client = p.client_id,
    c = await clientById(store, client);
  ensure(!Object.hasOwn(p, 'resource') || p.resource === origin + '/team-tools');
  ensure(!!authorization === (c.method === 'client_secret_basic'));
  if (c.secretHash)
    ensure(
      codeFormat(p.client_secret) &&
        timingSafeEqual(Buffer.from(c.secretHash), Buffer.from(hash(p.client_secret))),
    );
  else ensure(!p.client_secret);
  const first = p.grant_type === 'authorization_code';
  ensure(c.grants.includes(p.grant_type));
  const value = first ? p.code : p.refresh_token;
  ensure(codeFormat(value));
  const proof = await store.get(ref(first ? 'CODE' : 'REFRESH', value));
  ensure(fresh(proof) && proof.client === client);
  if (first) {
    ensure(p.redirect_uri === c.uri && /^[\w.~\-]{43,128}$/.test(p.code_verifier ?? ''));
    ensure(createHash('sha256').update(p.code_verifier).digest('base64url') === proof.challenge);
  }
  const { link } = await validateGrant(deps, proof);
  const maximum = first ? link.allowed : proof.allowed;
  const allowed = p.scope ? permissions(p.scope, maximum) : maximum;
  const token = nonce(),
    rotated = allowed.includes('offline_access') ? nonce() : null;
  const duration = Math.min(link.ttl - now(), 1800);
  ensure(duration > 0);
  const shared = { client, connector: proof.connector, audience: origin + '/team-tools', allowed };
  const access = {
    ...ref('ACCESS', token),
    ...shared,
    ttl: now() + duration,
    sub: link.sub,
    grantVersion: link.grantVersion,
    manager: true,
    role: 'operator',
    ...(link.permanent && { permanent: true, username: link.username }),
  };
  const refresh = rotated
    ? { ...ref('REFRESH', rotated), ...shared, version: nonce(), ttl: link.ttl }
    : undefined;
  await store.exchange({ proof, access, refresh });
  return json({
    access_token: token,
    token_type: 'Bearer',
    expires_in: duration,
    scope: allowed.join(' '),
    ...(rotated && { refresh_token: rotated }),
  });
}

async function invoke(deps, raw, headers) {
  const { origin, store } = deps;
  const auth = /^Bearer ([a-f0-9]{64})$/i.exec(headers.authorization ?? '');
  ensure(auth, denied, 401);
  const session = await store.get(ref('ACCESS', auth[1]));
  const { grant, link } = await validateGrant(deps, session);
  ensure(
    session.allowed.includes('qa.read') &&
      session.sub === link.sub &&
      session.grantVersion === link.grantVersion &&
      session.allowed.every((scope) => link.allowed.includes(scope)),
    denied,
    401,
  );
  const canWrite = session.allowed.includes('qa.manage');
  // A prior qa.manage approval only covers read marks and status proposals.
  const canExecute = canWrite && link.canExecute === true;
  await store.limit('MCP#USER#' + hash(session.sub), 90);
  let registry;
  const snapshot = async (workProject, implementation = false) => {
    await store.limit('MCP#SNAPSHOT#' + hash(session.sub), 18);
    registry = await store.get(REGISTRY);
    // Restrict a focused request to one board. The implementation inbox uses
    // validated work fields without fetching personal read or assignment rows.
    const view = workProject
      ? { ...registry, projects: registry.projects.filter((site) => site?.id === workProject) }
      : registry;
    const rows = await overview({
      store,
      registry: view,
      now: now(),
      ...(workProject || implementation ? { work: true } : { team: session }),
    });
    await validateGrant(deps, session);
    ensure((await store.get(REGISTRY))?.version === registry.version, denied, 409);
    for (const row of rows) if (row.endsAt != null && row.endsAt <= now()) row.tickets = [];
    return rows;
  };
  const target = async ({ project, id, revision }) => {
    ensure(canWrite, denied, 403);
    const site = registry.projects.find((s) => s.id === project);
    ensure(site, denied, 404);
    const { pk } = compiled(site);
    const [board, window] = await Promise.all([
      store.get({ pk, sk: 'BOARD' }),
      store.get({ pk, sk: 'PILOT_WINDOW' }),
    ]);
    ensure(
      fresh(board) &&
        board.ttl === window?.endsAt &&
        board.tickets.some((t) => t.id === id && t.revision === revision),
      denied,
      409,
    );
    await validateGrant(deps, session);
    return { board, window, pk, site };
  };
  const execution = async (args, start) => {
    ensure(canExecute, denied, 403);
    registry = await store.get(REGISTRY);
    const { board, window, site } = await target(args);
    const { project, ...input } = args;
    return recordExecution(
      { store, session, grant, registry, site, window, canExecute },
      board,
      input,
      start,
    );
  };
  const mark = async (args) => {
    const { board, window, pk } = await target(args);
    const { project, ...input } = args;
    return markTeam({ store, pk, session, grant, registry, window }, board, input);
  };
  const prepare = async (args) => {
    await target(args);
    return {
      url:
        origin +
        '/assistants#project=' +
        args.project +
        '&ticket=' +
        args.id +
        '&revision=' +
        args.revision +
        '&status=' +
        args.status,
    };
  };
  return teamMcp({
    raw,
    headers,
    origin,
    canWrite,
    canExecute,
    execution,
    snapshot,
    mark,
    prepare,
    provider: link.sk,
    me: workIdentity(session, now()).me,
  });
}

const metadata = '/.well-known/oauth-protected-resource';
const issuerMetadata = '/.well-known/oauth-authorization-server';
export const externalPaths = new Set([
  metadata,
  metadata + '/team-tools',
  issuerMetadata,
  '/oauth/register',
  '/oauth/token',
  '/team-tools',
]);

// HTTP API may deliver form submissions as binary payloads. Keep the same limit for both paths.
const maxBodyBytes = 16384;
function gatewayText(body) {
  ensure(typeof body === 'string' && body.length <= Math.ceil(maxBodyBytes / 3) * 4);
  const bytes = Buffer.from(body, 'base64');
  ensure(bytes.length <= maxBodyBytes && bytes.toString('base64') === body);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export async function assistantHttp(
  deps,
  { path, method, headers = {}, source = '', raw = '', query = '', isBase64Encoded = false },
) {
  const { store, origin } = deps;
  if (deps.stage !== 'testing' || !externalPaths.has(path)) return json({}, 404);
  const mcp = path === '/team-tools';
  const challenge = {
    'www-authenticate':
      'Bearer resource_metadata="' +
      origin +
      metadata +
      '/team-tools", scope="qa.read qa.manage offline_access"',
  };
  try {
    if (path.startsWith('/.well-known/')) {
      ensure(method === 'GET' && !query, denied, 405);
      if (path === issuerMetadata)
        return json({
          issuer: origin,
          authorization_endpoint: origin + '/oauth/authorize',
          token_endpoint: origin + '/oauth/token',
          registration_endpoint: origin + '/oauth/register',
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          scopes_supported: scopes,
          token_endpoint_auth_methods_supported: methods,
          grant_types_supported: ['authorization_code', 'refresh_token'],
          authorization_response_iss_parameter_supported: true,
        });
      return json({
        resource: origin + '/team-tools',
        resource_name: 'ZooBeriah QA',
        authorization_servers: [origin],
        scopes_supported: scopes,
        bearer_methods_supported: ['header'],
      });
    }
    if (method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
    ensure(!headers.origin || headers.origin === origin, denied, 403);
    if (isBase64Encoded) raw = gatewayText(raw);
    ensure(!query && typeof raw === 'string' && Buffer.byteLength(raw) <= maxBodyBytes);
    if (mcp && !headers.authorization) return json({ error: 'unauthorized' }, 401, challenge);
    const mime = headers['content-type']?.split(';')[0].trim().toLowerCase();
    ensure(
      mime === (path === '/oauth/token' ? 'application/x-www-form-urlencoded' : 'application/json'),
      denied,
      415,
    );
    await store.limit('CONNECT#IP#' + hash(source + path), mcp ? 180 : path === '/oauth/register' ? 30 : 90);
    if (path === '/oauth/register') return await register(store, raw);
    if (path === '/oauth/token') return await exchange(deps, raw, headers.authorization);
    return await invoke(deps, raw, headers);
  } catch (error) {
    if (error instanceof Refusal && error.status === 429)
      return json({ error: 'temporarily_unavailable' }, 429, { 'retry-after': '60' });
    if (mcp && error instanceof Refusal && error.status === 401)
      return json({ error: 'invalid_token' }, 401, challenge);
    if (path === '/oauth/token') return json({ error: 'invalid_grant' }, 400);
    return json(
      { error: path === '/oauth/register' ? 'invalid_client_metadata' : 'invalid_request' },
      error instanceof Refusal ? error.status : 400,
    );
  }
}
