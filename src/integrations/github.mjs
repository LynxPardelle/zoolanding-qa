import { ensure, Refusal } from '../validation.mjs';

const invalidRepo =
  'Indica hasta tres repositorios distintos de GitHub con el formato propietario/repositorio.';
const invalidLink = 'Revisa el tipo de enlace de GitHub y el repositorio autorizado para este proyecto.';
const unavailable =
  'No se pudo verificar el estado público en GitHub. Revisa el enlace o inténtalo más tarde.';
const limited = 'GitHub alcanzó el límite de consultas. Vuelve a intentarlo más tarde.';
const maxBytes = 512 * 1024;

function repository(value) {
  ensure(
    typeof value === 'string' &&
      /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?\/[a-zA-Z0-9_.-]{1,100}$/.test(value) &&
      !value.split('/')[0].includes('--') &&
      !/\/\.\.?$|\.git$/i.test(value),
    invalidRepo,
  );
  return value;
}

export function reposOf(raw) {
  ensure(typeof raw === 'string' && raw.length <= 512 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(raw), invalidRepo);
  if (!raw.trim()) return [];
  const repos = raw.split(',').map((value) => repository(value.trim()));
  ensure(repos.length <= 3 && new Set(repos.map((r) => r.toLowerCase())).size === repos.length, invalidRepo);
  return repos;
}

// Match the original string before URL parsing can normalize a path or strip whitespace.
export function githubReference(url, kind, repos) {
  ensure(typeof url === 'string' && url.length <= 200 && (kind === 'issue' || kind === 'pr'), invalidLink);
  const match =
    /^https:\/\/github\.com\/([a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+)\/(issues|pull)\/([1-9][0-9]{0,15})$/.exec(url);
  ensure(match && match[2] === (kind === 'issue' ? 'issues' : 'pull'), invalidLink);
  const number = Number(match[3]);
  ensure(Number.isSafeInteger(number) && Array.isArray(repos) && repos.length <= 3, invalidLink);
  const repo = repos.find((r) => repository(r).toLowerCase() === match[1].toLowerCase());
  ensure(repo, invalidLink);
  return {
    number,
    repo,
    href: 'https://github.com/' + repo + '/' + match[2] + '/' + number,
    endpoint: 'https://api.github.com/repos/' + repo + (kind === 'issue' ? '/issues/' : '/pulls/') + number,
  };
}

export function githubRef(url, kind, repos) {
  if (url === '' && (kind === 'issue' || kind === 'pr')) return '';
  return githubReference(url, kind, repos).href;
}

async function payload(response, endpoint, expectedStatus) {
  if (
    response.status !== expectedStatus ||
    response.redirected ||
    (response.url && response.url !== endpoint) ||
    !/^application\/json(?:;|$)/i.test(response.headers.get('content-type')) ||
    Number(response.headers.get('content-length')) > maxBytes
  ) {
    await response.body?.cancel();
    throw new Refusal(502, unavailable);
  }
  // Check the decompressed size too. A chunked response may omit content-length.
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    ensure(size <= maxBytes, unavailable, 502);
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
}

function matches(value, expected) {
  return typeof value === 'string' && value.toLowerCase() === expected.toLowerCase();
}

// Credentials come only from the server-side App adapter. Never forward a QA request header.
export async function githubRequest(endpoint, fetchImpl, { token, body, deadline } = {}) {
  ensure(endpoint.startsWith('https://api.github.com/'), unavailable, 502);
  const timeout = AbortSignal.timeout(3500);
  const response = await fetchImpl(endpoint, {
    method: body ? 'POST' : 'GET',
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'ZooBeriah-QA',
      'x-github-api-version': '2026-03-10',
      ...(token && { authorization: 'Bearer ' + token }),
      ...(body && { 'content-type': 'application/json' }),
    },
    ...(body && { body: JSON.stringify(body) }),
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal: deadline ? AbortSignal.any([deadline, timeout]) : timeout,
  });
  if (
    response.status === 429 ||
    (response.status === 403 &&
      (response.headers.has('retry-after') || response.headers.get('x-ratelimit-remaining') === '0'))
  ) {
    await response.body?.cancel();
    throw new Refusal(429, limited);
  }
  return payload(response, endpoint, body && endpoint !== 'https://api.github.com/graphql' ? 201 : 200);
}

export async function githubState(url, kind, repos, fetchImpl = fetch, installation) {
  return (await inspectReference(url, kind, repos, fetchImpl, installation)).state;
}

export async function inspectReference(url, kind, repos, fetchImpl, installation, includeMerge = false) {
  const ref = githubReference(url, kind, repos);
  try {
    const { token, deadline } = installation ?? {};
    const data = await githubRequest(ref.endpoint, fetchImpl, { token, deadline });
    ensure(
      data?.number === ref.number &&
        matches(data.url, ref.endpoint) &&
        matches(data.html_url, ref.href) &&
        (data.state === 'open' || data.state === 'closed'),
      unavailable,
      502,
    );
    if (kind === 'issue') {
      // The Issues endpoint also returns pull requests. Never treat those as an Issue.
      ensure(
        !Object.hasOwn(data, 'pull_request') &&
          matches(data.repository_url, 'https://api.github.com/repos/' + ref.repo),
        unavailable,
        502,
      );
      return { state: data.state };
    }
    ensure(
      matches(data.base?.repo?.full_name, ref.repo) &&
        (data.base.repo.private === false || (token && data.base.repo.private === true)) &&
        typeof data.merged === 'boolean' &&
        typeof data.draft === 'boolean' &&
        (!data.merged || (data.state === 'closed' && !data.draft)),
      unavailable,
      502,
    );
    if (data.merged)
      return {
        state: 'merged',
        publicMerge: data.base.repo.private === false,
        ...(includeMerge &&
          data.base.repo.private === false && {
            branch: data.base.ref,
            mergeSha:
              typeof data.merge_commit_sha === 'string' && /^[a-f0-9]{40}$/.test(data.merge_commit_sha)
                ? data.merge_commit_sha
                : undefined,
          }),
      };
    return { state: data.state === 'open' && data.draft ? 'draft' : data.state };
  } catch (error) {
    if (error instanceof Refusal && error.status === 429) throw new Refusal(429, limited);
    throw new Refusal(502, unavailable);
  }
}
