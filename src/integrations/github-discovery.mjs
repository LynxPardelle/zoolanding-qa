import { ensure } from '../validation.mjs';
import { githubReference, githubRequest, githubState } from './github.mjs';
import { withRepository } from './github-app.mjs';
import { deploymentForPull } from './github-deployment.mjs';

// Use GitHub's closing relationships, never arbitrary mentions in comments or
// webhook text. Request only identities and state. Never fetch a PR description.
const pullFields = `
  number url state isDraft isCrossRepository
  baseRepository { nameWithOwner }
  headRepository { nameWithOwner }`;
const issueFields = `
  number url state repository { nameWithOwner }
  closedByPullRequestsReferences(first: 2, includeClosedPrs: true) {
    totalCount nodes { ${pullFields} }
  }`;
const queries = {
  issue: `query QaIssue($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      nameWithOwner isPrivate issue(number: $number) { ${issueFields} }
    }
  }`,
  pr: `query QaPull($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      nameWithOwner isPrivate pullRequest(number: $number) {
        ${pullFields}
        closingIssuesReferences(first: 10) { nodes { ${issueFields} } }
      }
    }
  }`,
};

const same = (value, expected) => typeof value === 'string' && value.toLowerCase() === expected.toLowerCase();
const validNumber = (number) => Number.isSafeInteger(number) && number > 0 && number <= 2147483647;

function pullState(pr, repo) {
  ensure(
    validNumber(pr?.number) &&
      same(pr.url, 'https://github.com/' + repo + '/pull/' + pr.number) &&
      same(pr.baseRepository?.nameWithOwner, repo) &&
      typeof pr.isDraft === 'boolean' &&
      ['OPEN', 'CLOSED', 'MERGED'].includes(pr.state) &&
      !(pr.state === 'MERGED' && pr.isDraft),
  );
  return pr.state === 'OPEN' && pr.isDraft ? 'draft' : pr.state.toLowerCase();
}

function sameHead(pr, repo) {
  return pr?.isCrossRepository === false && same(pr.headRepository?.nameWithOwner, repo);
}

function issueState(issue, repo) {
  ensure(
    validNumber(issue?.number) &&
      same(issue.url, 'https://github.com/' + repo + '/issues/' + issue.number) &&
      same(issue.repository?.nameWithOwner, repo) &&
      ['OPEN', 'CLOSED'].includes(issue.state),
  );
  const result = { issueState: issue.state.toLowerCase() };
  const linked = issue.closedByPullRequestsReferences;
  if (linked?.totalCount !== 1 || !Array.isArray(linked.nodes) || linked.nodes.length !== 1) return result;
  const [pr] = linked.nodes;
  if (!sameHead(pr, repo) || pr.number === issue.number) return result;
  const prState = pullState(pr, repo);
  return { ...result, pr: 'https://github.com/' + repo + '/pull/' + pr.number, prState };
}

// One bounded query serves both scheduled reconciliation and signed delivery.
// A failed discovery must not block an existing link's authenticated REST read.
async function lookup(url, kind, repos, config, fetchImpl) {
  const { number, href, repo } = githubReference(url, kind, repos);
  const [owner, name] = repo.split('/');
  const deadline = AbortSignal.timeout(7000);
  return withRepository(config, repo, fetchImpl, deadline, async ({ token }) => {
    try {
      ensure(validNumber(number));
      const response = await githubRequest('https://api.github.com/graphql', fetchImpl, {
        token,
        deadline: AbortSignal.any([deadline, AbortSignal.timeout(2000)]),
        body: { query: queries[kind], variables: { owner, name, number } },
      });
      const data = response?.data?.repository;
      ensure(!response?.errors && same(data?.nameWithOwner, repo));
      if (kind === 'issue') {
        ensure(data.issue?.number === number);
        const linked = issueState(data.issue, repo);
        if (linked.prState === 'merged' && data.isPrivate === false) {
          const ref = githubReference(linked.pr, 'pr', [repo]);
          const deployment = await deploymentForPull(repo, ref.number, fetchImpl, { token, deadline });
          if (deployment) linked.deployment = deployment;
        }
        return linked;
      }
      const pr = data.pullRequest;
      ensure(pr?.number === number);
      const prState = pullState(pr, repo);
      const issues = new Map();
      const nodes = pr.closingIssuesReferences?.nodes;
      if (sameHead(pr, repo) && Array.isArray(nodes) && nodes.length <= 10) {
        for (const issue of nodes) {
          if (!same(issue?.repository?.nameWithOwner, repo)) continue;
          const linked = issueState(issue, repo);
          if (linked.pr === href && linked.prState === prState) issues.set(issue.number, linked);
        }
      }
      if (prState === 'merged' && data.isPrivate === false) {
        const deployment = await deploymentForPull(repo, number, fetchImpl, { token, deadline });
        if (deployment) {
          for (const linked of issues.values()) linked.deployment = deployment;
          return { prState, issues, deployment };
        }
      }
      return { prState, issues };
    } catch (error) {
      if (error?.status === 429 || deadline.aborted) throw error;
      const state = await githubState(href, kind, [repo], fetchImpl, { token, deadline });
      return { [kind + 'State']: state };
    }
  });
}

export async function issueWithPull(url, repos, config, fetchImpl = fetch) {
  return lookup(url, 'issue', repos, config, fetchImpl);
}

export async function pullWithIssues(url, repos, config, fetchImpl = fetch) {
  return lookup(url, 'pr', repos, config, fetchImpl);
}
