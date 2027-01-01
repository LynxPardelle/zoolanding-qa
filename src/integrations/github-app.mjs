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

function readOnly(scope) {
  return (
    scope?.issues === 'read' &&
    scope.pull_requests === 'read' &&
    Object.entries(scope).every(
      ([name, value]) => (name === 'metadata' || Object.hasOwn(permissions, name)) && value === 'read',
    )
  );
}

// Resolve the installation for this repository, even when a specific installation is pinned.
// Neither the JWT nor the resulting single-repository token survives the calling operation.
async function authorize(config, repo, fetchImpl, deadline) {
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
  ensure(
    Number.isSafeInteger(installation.id) &&
      installation.id > 0 &&
      installation.app_id === Number(config.appId) &&
      (!config.installationId || String(installation.id) === config.installationId) &&
      same(installation.account?.login, owner) &&
      installation.suspended_at === null &&
      readOnly(installation.permissions),
  );
  const grant = await githubRequest(
    'https://api.github.com/app/installations/' + installation.id + '/access_tokens',
    fetchImpl,
    { token: app, deadline, body: { repositories: [name], permissions } },
  );
  const expiration = Date.parse(grant.expires_at);
  const now = Date.now();
  ensure(
    typeof grant.token === 'string' &&
      /^[A-Za-z0-9._~-]{1,16384}$/.test(grant.token) &&
      typeof grant.expires_at === 'string' &&
      expiration > now &&
      expiration <= now + 3660000 &&
      readOnly(grant.permissions) &&
      (!Object.hasOwn(grant, 'repository_selection') || grant.repository_selection === 'selected') &&
      Array.isArray(grant.repositories) &&
      grant.repositories.length === 1 &&
      same(grant.repositories[0].full_name, repo),
  );
  return { installationId: String(installation.id), token: grant.token };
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
    const { installationId } = await authorize(config, repo, fetchImpl, AbortSignal.timeout(7000));
    return { installationId };
  } catch (error) {
    throw sanitized(error);
  }
}

export async function appState(url, kind, repos, config, fetchImpl = fetch) {
  const { repo, href } = githubReference(url, kind, repos);
  try {
    const deadline = AbortSignal.timeout(7000);
    const { token } = await authorize(config, repo, fetchImpl, deadline);
    return await githubState(href, kind, [repo], fetchImpl, { token, deadline });
  } catch (error) {
    throw sanitized(error);
  }
}
