import { createPrivateKey, sign } from 'node:crypto';
import { ensure, Refusal } from '../validation.mjs';
import { githubReference, githubRequest, githubState, reposOf } from './github.mjs';

const unavailable =
  'No se pudo verificar el acceso de la GitHub App. Revisa su instalación y los permisos del repositorio.';
const permissions = { issues: 'read', pull_requests: 'read' };
const identifier = (id) =>
  typeof id === 'string' && /^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(Number(id));
const same = (a, b) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function jwt({ appId, privateKey, installationId = '' }) {
  ensure(
    identifier(appId) &&
      (installationId === '' || identifier(installationId)) &&
      typeof privateKey === 'string' &&
      privateKey.length <= 16384,
  );
  const key = createPrivateKey(privateKey);
  ensure(key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails.modulusLength >= 2048);
  const now = Math.floor(Date.now() / 1000);
  const input =
    encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({ iss: appId, iat: now - 60, exp: now + 240 });
  return input + '.' + sign('RSA-SHA256', Buffer.from(input), key).toString('base64url');
}

function allowed(scope, issues = 'read', writing = false) {
  return (
    scope?.issues === issues &&
    (writing || scope.pull_requests === 'read') &&
    Object.entries(scope).every(
      ([name, value]) =>
        name === 'issues' ||
        ((name === 'metadata' || (!writing && name === 'pull_requests')) && value === 'read'),
    )
  );
}

// Resolve the installation for this repository, even when a specific installation is pinned.
// Neither the JWT nor the resulting single-repository token survives the calling operation.
async function authorize(config, repo, fetchImpl, deadline, writing = false) {
  const [owner, name] = repo.split('/');
  const app = jwt(config);
  const installation = await githubRequest(
    'https://api.github.com/repos/' + repo + '/installation',
    fetchImpl,
    {
      token: app,
      deadline,
    },
  );
  const writable = allowed(installation.permissions, 'write');
  ensure(
    Number.isSafeInteger(installation.id) &&
      installation.id > 0 &&
      installation.app_id === Number(config.appId) &&
      (!config.installationId || String(installation.id) === config.installationId) &&
      same(installation.account?.login, owner) &&
      installation.suspended_at === null &&
      (writable || (!writing && allowed(installation.permissions))),
  );
  const grant = await githubRequest(
    'https://api.github.com/app/installations/' + installation.id + '/access_tokens',
    fetchImpl,
    {
      token: app,
      deadline,
      body: { repositories: [name], permissions: writing ? { issues: 'write' } : permissions },
    },
  );
  const expiration = Date.parse(grant.expires_at);
  const now = Date.now();
  ensure(
    typeof grant.token === 'string' &&
      /^[A-Za-z0-9._~-]{1,16384}$/.test(grant.token) &&
      typeof grant.expires_at === 'string' &&
      expiration > now &&
      expiration <= now + 3660000 &&
      allowed(grant.permissions, writing ? 'write' : 'read', writing) &&
      (!Object.hasOwn(grant, 'repository_selection') || grant.repository_selection === 'selected') &&
      Array.isArray(grant.repositories) &&
      grant.repositories.length === 1 &&
      same(grant.repositories[0].full_name, repo),
  );
  return { installationId: String(installation.id), token: grant.token, writable };
}

function sanitized(error) {
  if (error instanceof Refusal && error.status === 429)
    return new Refusal(429, 'GitHub alcanzó el límite de consultas. Vuelve a intentarlo más tarde.');
  return new Refusal(502, unavailable);
}

export async function verifyInstallation(config, repo, fetchImpl = fetch) {
  const repos = reposOf(repo);
  ensure(repos.length === 1 && repos[0] === repo);
  try {
    const { installationId, writable } = await authorize(config, repo, fetchImpl, AbortSignal.timeout(7000));
    return { installationId, writable };
  } catch (error) {
    throw sanitized(error);
  }
}

export async function withRepository(config, repo, fetchImpl, deadline, run) {
  const repositories = reposOf(repo);
  ensure(repositories.length === 1 && repositories[0] === repo);
  try {
    const { token } = await authorize(config, repo, fetchImpl, deadline);
    return await run({ token, deadline });
  } catch (error) {
    throw sanitized(error);
  }
}

export async function appState(url, kind, repos, config, fetchImpl = fetch) {
  const { repo, href } = githubReference(url, kind, repos);
  return withRepository(config, repo, fetchImpl, AbortSignal.timeout(7000), (access) =>
    githubState(href, kind, [repo], fetchImpl, access),
  );
}

// Mint a separate single-repository, Issues-only grant. Reserve the ticket after
// authorization, immediately before the one outbound create. Never retry a POST.
export async function publishIssue(config, repo, draft, reserve, fetchImpl = fetch) {
  const repos = reposOf(repo);
  ensure(repos.length === 1 && repos[0] === repo);
  const deadline = AbortSignal.timeout(8000);
  let access;
  try {
    access = await authorize(config, repo, fetchImpl, deadline, true);
  } catch (error) {
    throw sanitized(error);
  }
  await reserve();
  const endpoint = 'https://api.github.com/repos/' + repo;
  const created = await githubRequest(endpoint + '/issues', fetchImpl, {
    token: access.token,
    deadline,
    body: { title: draft.title, body: draft.body },
  });
  const reference = githubReference(created.html_url, 'issue', repos);
  ensure(
    !Object.hasOwn(created, 'pull_request') &&
      reference.number === created.number &&
      same(reference.endpoint, created.url) &&
      same(created.repository_url, endpoint) &&
      created.state === 'open',
  );
  return reference.href;
}
