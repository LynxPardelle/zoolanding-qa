import { createHmac } from 'node:crypto';
import { ensure, denied } from './validation.mjs';
import { testingPage } from './discovery.mjs';
import { workRepos } from './work.mjs';
import { githubReference } from './integrations/github.mjs';
import { testingRun } from './integrations/github-deployment.mjs';
import { applicationProof } from './application-releases.mjs';

const retry = 'Vuelve a comprobar TEST y confirma el cambio en la página antes de solicitar la revisión.';

export function testingMode(registry, site, ticket) {
  return !!(
    site &&
    ticket &&
    ticket.page !== 'intake' &&
    (site.application || (registry.runtimeBase && registry.landingOrigin?.startsWith('https://test.')))
  );
}

async function deployment(ctx, plan) {
  if (!plan?.pr) return {};
  const { registry, site, getGitHub, githubFetch, readRun = testingRun } = ctx;
  const repos = workRepos(registry, site.id);
  const { repo } = githubReference(plan.pr, 'pr', repos);
  if (!registry.github?.installed?.some((r) => r.toLowerCase() === repo.toLowerCase())) return {};
  const draft = !site.application && /\/draft-/i.test(repo);
  const run = await readRun(plan.pr, repos, await getGitHub(), githubFetch);
  ensure(
    !run || run.state === 'success',
    run?.state === 'failure'
      ? 'Falló el despliegue de TEST. Revisa la ejecución antes de continuar.'
      : 'El despliegue de TEST sigue pendiente. Vuelve a comprobarlo más tarde.',
    409,
  );
  ensure(
    !draft || run?.version,
    'No se encontró un despliegue de TEST verificable para el PR de esta landing. Revisa el enlace en Mi trabajo.',
    409,
  );
  return { draft, version: run?.version };
}

// A short-lived observation is bound to the current session, ticket, plan and
// actual release. Re-read both sources when proposing. No ticket content, URL,
// token, SHA or check receipt is persisted or included in the audit.
export async function checkTesting(ctx, board, ticket, proof) {
  const { registry, site, session, who, store, readPage = testingPage } = ctx;
  const page = site.pages.find((p) => p.id === ticket.page);
  ensure(site.enabled && page && testingMode(registry, site, ticket), denied, 403);
  const plan = board.work?.[ticket.id];
  const at = proof ? Number(proof.testingStamp?.split?.('.')[0]) : Date.now();
  if (proof)
    ensure(
      proof.reviewed === 'yes' && Number.isSafeInteger(at) && at <= Date.now() && Date.now() - at < 600000,
      retry,
      409,
    );
  await store.limit('TEST-CHECK#' + who, 15);
  const [run, landing, appVersion] = await Promise.all([
    deployment(ctx, plan),
    // Only fixed release markers may be read for supported applications.
    site.application
      ? undefined
      : readPage({
          landingOrigin: registry.landingOrigin,
          runtimeBase: registry.runtimeBase,
          domain: site.domain,
          path: page.path,
        }),
    site.application ? applicationProof(registry, site, plan?.pr, ctx.releaseFetch) : undefined,
  ]);
  if (run.draft)
    ensure(
      run.version === landing.version,
      'La versión publicada en TEST no coincide con el PR de la landing. Comprueba el despliegue y el enlace en Mi trabajo.',
      409,
    );
  const kind = site.application
    ? appVersion
      ? plan?.pr
        ? 'application'
        : 'branch'
      : run.version
        ? 'workflow'
        : 'manual'
    : run.draft
      ? landing.rendered
        ? 'matched'
        : 'release'
      : 'published';
  const fingerprint = [
    at,
    who,
    registry.version,
    site.id,
    page.id,
    ticket.id,
    ticket.revision,
    plan?.workVersion ?? 0,
    plan?.pr,
    run.version,
    landing?.version,
    appVersion,
  ];
  const stamp = at + '.' + createHmac('sha256', session.pk).update(JSON.stringify(fingerprint)).digest('hex');
  if (proof) ensure(stamp === proof.testingStamp && Date.now() - at < 600000, retry, 409);
  return { kind, stamp, checkedAt: new Date().toISOString() };
}
