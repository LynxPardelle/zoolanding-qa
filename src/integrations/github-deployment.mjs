import { githubReference, githubRequest, inspectReference } from './github.mjs';
import { withRepository } from './github-app.mjs';

// Read a single deployment of the exact merged commit. Do not infer a rollout
// from a branch, a tag, a successful CI run or an artifact-only release.
const query = (testingOnly) =>
  'query QaPullDeployment($owner:String!, $name:String!, $number:Int!) {' +
  ' repository(owner:$owner,name:$name){ nameWithOwner isPrivate pullRequest(number:$number){' +
  ' number state mergedAt mergeCommit { oid deployments(first:1,' +
  (testingOnly ? 'environments:["test","testing","tst"],' : '') +
  'orderBy:{field:CREATED_AT,direction:DESC}){' +
  ' nodes{commitOid task environment createdAt latestStatus{environment state createdAt logUrl}} } } } } }';

const same = (a, b) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
function environment(value) {
  if (typeof value !== 'string') return;
  const name = value.toLowerCase();
  if (['dev', 'development'].includes(name)) return 'development';
  if (['test', 'testing', 'tst'].includes(name)) return 'testing';
  if (['prod', 'production'].includes(name)) return 'production';
}

function outcome(status, run) {
  if (status === 'SUCCESS' && run.status === 'completed' && run.conclusion === 'success') return 'success';
  if (['FAILURE', 'ERROR'].includes(status)) return 'failure';
  if (
    ['PENDING', 'QUEUED', 'IN_PROGRESS', 'WAITING'].includes(status) ||
    (status === 'SUCCESS' && run.status === 'in_progress')
  )
    return 'pending';
}

export function deploymentView(value) {
  if (!value) return;
  const { environment: name, state, checkedAt } = value;
  if (
    name &&
    environment(name) === name &&
    ['success', 'failure', 'pending'].includes(state) &&
    typeof checkedAt === 'string' &&
    Number.isFinite(Date.parse(checkedAt)) &&
    new Date(checkedAt).toISOString() === checkedAt
  )
    return { environment: name, state, checkedAt };
}

// Keep the PR result even if the additional evidence is missing or out of budget.
// Never request a URL returned by GitHub, nor retry without the installation grant.
async function inspectRun(repo, number, fetchImpl, { token, deadline }, testingOnly = false) {
  try {
    if (!token || deadline.aborted) return;
    const bounded = AbortSignal.any([deadline, AbortSignal.timeout(3000)]);
    const [owner, name] = repo.split('/');
    const response = await githubRequest('https://api.github.com/graphql', fetchImpl, {
      token,
      deadline: bounded,
      body: { query: query(testingOnly), variables: { owner, name, number } },
    });
    const result = response?.data?.repository;
    const pr = result?.pullRequest;
    const commit = pr?.mergeCommit;
    if (
      response?.errors ||
      !same(result?.nameWithOwner, repo) ||
      result.isPrivate !== false ||
      pr?.number !== number ||
      pr.state !== 'MERGED' ||
      !/^[a-f0-9]{40}$/.test(commit?.oid)
    )
      return;
    const nodes = commit.deployments?.nodes;
    if (!Array.isArray(nodes) || nodes.length !== 1) return;
    const entry = nodes[0];
    const latest = entry?.latestStatus;
    const target = environment(entry?.environment);
    if (
      !target ||
      !latest ||
      entry.task !== 'deploy' ||
      entry.commitOid !== commit.oid ||
      latest.environment !== entry.environment ||
      !(Date.parse(entry.createdAt) >= Date.parse(pr.mergedAt)) ||
      !(Date.parse(latest.createdAt) >= Date.parse(entry.createdAt)) ||
      Date.parse(latest.createdAt) > Date.now() + 300000 ||
      typeof latest.logUrl !== 'string'
    )
      return;
    const match =
      /^https:\/\/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/([1-9]\d{0,15})\/job\/[1-9]\d{0,15}$/.exec(
        latest.logUrl,
      );
    if (!match || !same(match[1], repo) || !Number.isSafeInteger(Number(match[2]))) return;
    const run = await githubRequest(
      'https://api.github.com/repos/' + repo + '/actions/runs/' + match[2],
      fetchImpl,
      { token, deadline: bounded },
    );
    if (
      !same(run.repository?.full_name, repo) ||
      run.repository.private !== false ||
      String(run.id) !== match[2] ||
      run.head_sha !== commit.oid ||
      !['push', 'workflow_dispatch'].includes(run.event) ||
      typeof run.path !== 'string'
    )
      return;
    const file = /^\.github\/workflows\/deploy(?:-serverless)?(?:-([a-z]+))?\.ya?ml$/.exec(run.path);
    // The generic promotion workflow maps main to the production environment.
    // Never treat an environment named "main" as evidence of a release.
    const branchStage = run.head_branch === 'main' ? 'production' : run.head_branch;
    if (!file || environment(file[1] ?? branchStage) !== target) return;
    const state = outcome(latest.state, run);
    if (state)
      return {
        environment: target,
        state,
        checkedAt: new Date().toISOString(),
        sha: commit.oid,
        run: run.id,
        attempt: run.run_attempt,
      };
  } catch {
    return;
  }
}

export async function deploymentForPull(repo, number, fetchImpl, access) {
  return deploymentView(await inspectRun(repo, number, fetchImpl, access));
}

// Release identity stays server-side. A later production run cannot stand in for TEST.
export async function testingRun(url, repos, config, fetchImpl = fetch) {
  const { repo, number } = githubReference(url, 'pr', repos);
  return withRepository(config, repo, fetchImpl, AbortSignal.timeout(6200), async (access) => {
    const record = await inspectRun(repo, number, fetchImpl, access, true);
    if (record?.environment === 'testing' && Number.isSafeInteger(record.attempt) && record.attempt > 0)
      return { state: record.state, version: 'test-' + record.sha + '-' + record.run + '-' + record.attempt };
  });
}

export async function installedPull(url, repos, config, fetchImpl = fetch) {
  const { href, repo, number } = githubReference(url, 'pr', repos);
  return withRepository(config, repo, fetchImpl, AbortSignal.timeout(7000), async (access) => {
    const { state, publicMerge } = await inspectReference(href, 'pr', [repo], fetchImpl, access);
    const deployment = publicMerge ? await deploymentForPull(repo, number, fetchImpl, access) : undefined;
    return { prState: state, ...(deployment && { deployment }) };
  });
}
