import { hash, ensure } from './validation.mjs';
import { githubRequest, githubReference, inspectReference } from './integrations/github.mjs';

// Fixed public integrations, never fetch a host or repository supplied by a user.
// An enabled TEST project and its approved repository must both match.
const targets = [
  {
    project: 'despensalista',
    domain: 'test.despensalista.lynxpardelle.com',
    repo: 'LynxPardelle/despensalista',
    branch: 'tst',
  },
  { project: 'roadmap2u', domain: 'test.roadmap2u.com', repo: 'Toydrum/RoadMap2U', branch: 'main' },
];
function targetFor(registry, site) {
  if (!site?.enabled || site.application !== true) return;
  return targets.find(
    (t) =>
      site.id === t.project &&
      site.domain === t.domain &&
      registry.workRepos?.[site.id]?.some((r) => r.toLowerCase() === t.repo.toLowerCase()),
  );
}

async function marker(t, request, signal) {
  const url = 'https://' + t.domain + '/.well-known/qa-release.json';
  const response = await request(url, {
    method: 'GET',
    redirect: 'error',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    headers: { accept: 'application/json' },
    signal,
  });
  if (
    response.status !== 200 ||
    response.redirected ||
    (response.url && response.url !== url) ||
    !/^application\/json(?:;|$)/i.test(response.headers.get('content-type')) ||
    !/\bno-store\b/i.test(response.headers.get('cache-control') ?? '') ||
    Number(response.headers.get('content-length')) > 512
  ) {
    await response.body?.cancel();
    throw Error();
  }
  let bytes = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > 512) throw Error();
    chunks.push(chunk);
  }
  const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  if (
    doc?.schema !== 1 ||
    doc.stage !== 'testing' ||
    typeof doc.version !== 'string' ||
    !/^[a-f0-9]{64}$/.test(doc.version) ||
    Object.keys(doc).length !== 3
  )
    throw Error();
  return doc.version;
}

async function currentCommit(t, request, signal) {
  const url = 'https://api.github.com/repos/' + t.repo + '/git/ref/heads/' + t.branch;
  const ref = await githubRequest(url, request, { deadline: signal });
  if (
    ref?.ref !== 'refs/heads/' + t.branch ||
    ref.object?.type !== 'commit' ||
    !/^[a-f0-9]{40}$/.test(ref.object.sha) ||
    ref.object.url?.toLowerCase() !==
      ('https://api.github.com/repos/' + t.repo + '/git/commits/' + ref.object.sha).toLowerCase()
  )
    throw Error();
  return ref.object.sha;
}
const cache = new Map();
// Background read when the manager opens My Work. The UI cache never authorizes a proposal.
export async function applicationReleases(registry, request = fetch) {
  const selected = targets.filter((t) => registry.projects.some((site) => targetFor(registry, site) === t));
  return Promise.all(
    selected.map(async (t) => {
      const old = cache.get(t);
      if (request === fetch && old && old.until > Date.now()) return old.data;
      let state = 'unknown';
      try {
        const signal = AbortSignal.timeout(4200);
        const [version, sha] = await Promise.all([
          marker(t, request, signal),
          currentCommit(t, request, signal),
        ]);
        state = version === hash('qa-v1:' + sha) ? 'matched' : 'different';
      } catch {
        /* Lack of evidence is not success. */
      }
      const data = { project: t.project, state, checkedAt: new Date().toISOString() };
      if (request === fetch)
        cache.set(t, { data, until: Date.now() + (state === 'unknown' ? 30000 : 90000) });
      return data;
    }),
  );
}

// Re-read the exact PR and active frontend even if the branch has since advanced.
// No GitHub credential is forwarded to a TEST application.
export async function applicationProof(registry, site, pr, request = fetch) {
  const target = targetFor(registry, site);
  if (!target) return;
  const linked = pr && githubReference(pr, 'pr', registry.workRepos[site.id]);
  if (linked && linked.repo.toLowerCase() !== target.repo.toLowerCase()) return;
  let observed;
  try {
    const deadline = AbortSignal.timeout(4600);
    const [version, ref] = await Promise.all([
      marker(target, request, deadline),
      linked
        ? inspectReference(pr, 'pr', [target.repo], request, { deadline }, true)
        : currentCommit(target, request, deadline),
    ]);
    let sha = linked ? ref.mergeSha : ref;
    if (linked && (!ref.publicMerge || ref.branch !== target.branch)) throw Error();
    if (linked && !sha) {
      // Some anonymous PR responses omit the merge SHA. Ask GitHub for this
      // PR's authoritative merge event, never infer it from the branch tip.
      const base = 'https://api.github.com/repos/' + target.repo;
      const events = await githubRequest(base + '/issues/' + linked.number + '/events', request, {
        deadline,
      });
      const merged = events.filter((e) => e.event === 'merged');
      if (merged.length !== 1) throw Error();
      sha = merged[0].commit_id;
      if (
        typeof sha !== 'string' ||
        !/^[a-f0-9]{40}$/.test(sha) ||
        merged[0].commit_url?.toLowerCase() !== (base + '/commits/' + sha).toLowerCase()
      )
        throw Error();
    }
    observed = { version, match: hash('qa-v1:' + sha) === version };
  } catch {
    ensure(
      !linked,
      'No se pudo confirmar la versión de TEST del PR. Revisa que sea el PR integrado en la rama de entrega y vuelve a comprobarlo.',
      409,
    );
    return;
  }
  ensure(
    observed.match,
    'La aplicación en TEST tiene otra versión. Comprueba el despliegue y el PR antes de solicitar aprobación.',
    409,
  );
  return observed.version;
}
