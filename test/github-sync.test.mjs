import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, randomBytes } from 'node:crypto';
import { REGISTRY, compiled } from '../src/landings.mjs';
import { githubTransaction, runGithub, scheduledGithub } from '../src/github-sync.mjs';
import { githubWebhook } from '../src/github-settings.mjs';
import { testingRun } from '../src/integrations/github-deployment.mjs';
import { changeWork, workFields } from '../src/work.mjs';

const exposed = 'Example/Public';
const selected = 'Team/Private';
const url = (repo, number, kind = 'issue') =>
  'https://github.com/' + repo + (kind === 'issue' ? '/issues/' : '/pull/') + number;
const plan = (repo, number, extra = {}) => ({
  issue: url(repo, number),
  pr: '',
  issueState: '',
  prState: '',
  checkedAt: '',
  priority: 'high',
  workVersion: 5,
  ...extra,
});
const config = {
  appId: '17',
  privateKey: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    format: 'pem',
    type: 'pkcs1',
  }),
};
const blank = { checked: 0, updated: 0, failed: 0, skipped: 0 };
const repoInfo = { nameWithOwner: selected };
const pull = (number, extra = {}) => ({
  number,
  url: url(selected, number, 'pr'),
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  baseRepository: repoInfo,
  headRepository: repoInfo,
  ...extra,
});
const issue = (number, nodes = []) => ({
  number,
  url: url(selected, number),
  state: 'OPEN',
  repository: repoInfo,
  closedByPullRequestsReferences: { totalCount: nodes.length, nodes },
});

function fixture() {
  const registry = {
    ...REGISTRY,
    version: 7,
    github: { automatic: true, installed: [] },
    projects: [],
    workRepos: {},
  };
  const calls = [],
    reads = [],
    writes = [],
    slots = [];
  const windows = new Map(),
    boards = new Map();
  const app = { keys: 0 };
  const install = randomBytes(24).toString('base64url');
  function add(id, works, repos = [exposed]) {
    const site = {
      id,
      title: 'Sample',
      enabled: true,
      pages: [{ id: 'home', title: 'Home', path: '/', controls: [] }],
    };
    registry.projects.push(site);
    registry.workRepos[id] = repos;
    const { pk } = compiled(site);
    const ttl = Math.floor(Date.now() / 1000) + 86400;
    const window = { pk, sk: 'PILOT_WINDOW', endsAt: ttl };
    const tickets = works.map((_, i) => ({
      id: 'QA-' + String(i + 1).padStart(3, '0'),
      revision: 6,
      assignee: 'qa-user',
      status: 'doing',
      expected: 'Private request',
    }));
    const board = {
      pk,
      sk: 'BOARD',
      ttl,
      version: 9,
      tickets,
      work: Object.fromEntries(tickets.map(({ id }, i) => [id, structuredClone(works[i])])),
    };
    windows.set(pk, window);
    boards.set(pk, board);
    return { site, window, board };
  }
  const store = {
    async get({ pk, sk }) {
      reads.push({ pk, sk });
      if (pk === REGISTRY.pk && sk === REGISTRY.sk) return registry;
      if (sk === 'PILOT_WINDOW') return windows.get(pk);
      if (sk === 'BOARD') return boards.get(pk);
      throw Error();
    },
    async limit(...args) {
      slots.push(args);
    },
    async syncGithub(options) {
      const txn = githubTransaction('table', options);
      writes.push(txn);
      const { board, registryVersion } = options;
      const current = boards.get(board.pk);
      if (
        current.version !== board.version ||
        registryVersion !== registry.version ||
        windows.get(board.pk).endsAt !== board.ttl
      )
        throw Object.assign(Error('Private conflict'), { name: 'TransactionCanceledException' });
      current.work = board.work;
      current.version++;
    },
  };
  async function githubFetch(endpoint, options) {
    const path = new URL(endpoint).pathname;
    const credentials = options.headers.authorization;
    calls.push({ path, authenticated: !!credentials, installation: credentials === 'Bearer ' + install });
    const permissions = { issues: 'read', pull_requests: 'read', metadata: 'read' };
    if (path === '/repos/' + selected + '/installation')
      return Response.json({
        id: 23,
        app_id: 17,
        account: { login: 'team' },
        permissions,
        suspended_at: null,
      });
    if (path === '/app/installations/23/access_tokens')
      return Response.json(
        {
          token: install,
          repositories: [{ full_name: selected }],
          permissions,
          expires_at: new Date(Date.now() + 3600000).toISOString(),
        },
        { status: 201 },
      );
    if (path === '/graphql') {
      const { query, variables } = JSON.parse(options.body);
      assert.equal(options.method, 'POST');
      assert.equal(credentials === 'Bearer ' + install, true);
      assert.deepEqual(Object.keys(variables).sort(), ['name', 'number', 'owner']);
      assert.equal(variables.owner + '/' + variables.name, selected);
      assert.match(query, /^query Qa(Issue|Pull)/);
      assert.doesNotMatch(query, /title|body|private request/i);
      return app.graph
        ? app.graph(variables.number, query)
        : Response.json({ data: { repository: { ...repoInfo, issue: issue(variables.number) } } });
    }
    const [, , owner, name, type, n] = path.split('/');
    const repo = owner + '/' + name;
    const number = Number(n),
      isPr = type === 'pulls';
    return Response.json({
      url: endpoint,
      number,
      html_url: url(repo, number, isPr ? 'pr' : 'issue'),
      state: 'closed',
      body: 'Ignored',
      ...(isPr
        ? { base: { repo: { full_name: repo, private: repo === selected } }, draft: false, merged: true }
        : { repository_url: 'https://api.github.com/repos/' + repo }),
    });
  }
  const deps = {
    stage: 'testing',
    store,
    githubFetch,
    async getGitHub() {
      app.keys++;
      return config;
    },
  };
  return { add, registry, reads, writes, slots, calls, deps, app };
}

function deployFixture() {
  const f = fixture();
  f.registry.github.installed = [selected];
  const { board, site, window } = f.add(
    'sample',
    [plan(selected, 8, { pr: url(selected, 14, 'pr') })],
    [selected],
  );
  const sha = 'a'.repeat(40);
  const now = new Date().toISOString();
  const last = {
    environment: 'tst',
    state: 'SUCCESS',
    createdAt: now,
    logUrl: 'https://github.com/' + selected + '/actions/runs/123/job/456',
  };
  const entry = { environment: 'tst', task: 'deploy', commitOid: sha, createdAt: now, latestStatus: last };
  const merged = {
    state: 'MERGED',
    number: 14,
    mergedAt: now,
    mergeCommit: { oid: sha, deployments: { nodes: [entry] } },
  };
  const repository = { ...repoInfo, isPrivate: false, pullRequest: merged };
  const run = {
    id: 123,
    status: 'completed',
    conclusion: 'success',
    repository: { full_name: selected, private: false },
    head_sha: sha,
    path: '.github/workflows/deploy-serverless-tst.yml',
    event: 'push',
  };
  const original = f.deps.githubFetch;
  let reads = 0;
  f.app.graph = (n, query) =>
    query.startsWith('query QaPullDeployment')
      ? Response.json({ data: { repository } })
      : Response.json({
          data: {
            repository: { ...repoInfo, isPrivate: false, issue: issue(n, [pull(14, { state: 'MERGED' })]) },
          },
        });
  f.deps.githubFetch = async (endpoint, opts) => {
    if (endpoint === 'https://api.github.com/repos/' + selected + '/actions/runs/123') {
      assert.ok(opts.headers.authorization);
      assert.equal(opts.method, 'GET');
      assert.equal(opts.redirect, 'error');
      reads++;
      return Response.json(run);
    }
    const r = await original(endpoint, opts);
    if (endpoint.endsWith('/pulls/14')) {
      const data = await r.json();
      data.base.repo.private = false;
      return Response.json(data);
    }
    return r;
  };
  return { ...f, board, site, window, repository, entry, last, run, reads: () => reads };
}

const checkTesting = (f) => testingRun(url(selected, 14, 'pr'), [selected], config, f.deps.githubFetch);

test('testingRun requests only the latest TEST deployment and identifies the exact merge, run and attempt', async () => {
  const f = deployFixture();
  const queries = [];
  const graph = f.app.graph;
  f.app.graph = (number, query) => {
    queries.push(query);
    return graph(number, query);
  };
  for (const [attempt, env] of [
    [1, 'tst'],
    [2, 'test'],
    [3, 'testing'],
  ]) {
    f.run.run_attempt = attempt;
    f.entry.environment = f.last.environment = env;
    assert.deepEqual(await checkTesting(f), {
      state: 'success',
      version: 'test-' + f.run.head_sha + '-123-' + attempt,
    });
  }
  assert.equal(f.reads(), 3);
  assert.equal(queries.length, 3);
  for (const query of queries) {
    assert.match(query, /deployments\(first:1,/);
    assert.match(query, /environments:\["test","testing","tst"\]/);
    assert.match(query, /field:CREATED_AT,direction:DESC/);
  }
});

test('testingRun keeps a failed or unfinished rollout distinct from a successful release', async () => {
  const f = deployFixture();
  f.run.run_attempt = 2;
  for (const [status, runStatus, conclusion, state] of [
    ['IN_PROGRESS', 'in_progress', null, 'pending'],
    ['SUCCESS', 'in_progress', null, 'pending'],
    ['FAILURE', 'completed', 'failure', 'failure'],
  ]) {
    f.last.state = status;
    Object.assign(f.run, { status: runStatus, conclusion });
    assert.deepEqual(await checkTesting(f), { state, version: 'test-' + f.run.head_sha + '-123-2' });
  }
});

test('testingRun refuses other environments, incomplete attempts and unverified PRs', async () => {
  for (const alter of [
    ...['production', 'development'].map((env) => (f) => {
      f.entry.environment = f.last.environment = env;
      f.run.path = '.github/workflows/deploy-' + env + '.yml';
    }),
    ...[undefined, 0, -1, 1.5, '2', Number.MAX_SAFE_INTEGER + 1].map(
      (value) => (f) => (f.run.run_attempt = value),
    ),
    (f) => (f.repository.pullRequest.state = 'OPEN'),
    (f) => (f.repository.isPrivate = true),
    (f) => (f.entry.commitOid = 'b'.repeat(40)),
    (f) => (f.run.head_sha = 'b'.repeat(40)),
    (f) => (f.run.conclusion = 'failure'),
    (f) => (f.app.graph = () => Response.json({ errors: [{}] })),
  ]) {
    const f = deployFixture();
    f.run.run_attempt = 1;
    alter(f);
    assert.equal(await checkTesting(f), undefined, alter.toString());
  }
});

test('testingRun requires an authorized PR and never retries without an installation grant', async () => {
  const f = deployFixture();
  for (const link of [url(exposed, 14, 'pr'), url(selected, 14)]) {
    await assert.rejects(testingRun(link, [selected], config, f.deps.githubFetch), { status: 400 });
  }
  assert.deepEqual(f.calls, []);
  const calls = [];
  f.deps.githubFetch = async (endpoint) => {
    calls.push(endpoint);
    return Response.json({}, { status: 403 });
  };
  await assert.rejects(checkTesting(f), { status: 502 });
  assert.deepEqual(calls, ['https://api.github.com/repos/' + selected + '/installation']);
});

test('a scheduled recheck verifies the merged SHA, environment and specific deployment run without moving QA', async () => {
  const f = deployFixture();
  const before = structuredClone(f.board.tickets);
  assert.deepEqual(await runGithub(f.deps), { ...blank, checked: 2, updated: 1 });
  const work = f.board.work['QA-001'];
  assert.equal(work.deployment.environment, 'testing');
  assert.equal(work.deployment.state, 'success');
  assert.ok(Date.parse(work.deployment.checkedAt));
  assert.deepEqual(Object.keys(work.deployment).sort(), ['checkedAt', 'environment', 'state']);
  assert.equal(f.reads(), 1);
  assert.deepEqual(before, f.board.tickets);
  assert.equal(work.workVersion, 5);
  f.run.path = '.github/workflows/publish-ssr-artifact.yml';
  await runGithub(f.deps, undefined, { repo: selected, kind: 'pr', number: 14 });
  assert.ok(!f.board.work['QA-001'].deployment);
  assert.equal(f.board.work['QA-001'].prState, 'merged');
});

test('only a matching production deployment maps the main branch of the generic workflow', async () => {
  for (const [branch, label, expected] of [
    ['main', 'production', 'production'],
    ['main', 'testing', undefined],
    ['main', 'main', undefined],
    ['testing', 'production', undefined],
    ['testing', 'testing', 'testing'],
    ['development', 'development', 'development'],
  ]) {
    const f = deployFixture();
    Object.assign(f.run, {
      path: '.github/workflows/deploy.yml',
      event: 'workflow_dispatch',
      head_branch: branch,
    });
    f.entry.environment = f.last.environment = label;
    await runGithub(f.deps, undefined, { repo: selected, kind: 'pr', number: 14 });
    assert.equal(f.board.work['QA-001'].deployment?.environment, expected);
  }
});

test('an Issue can discover a merged PR and its deployment in one pass', async () => {
  const f = deployFixture();
  f.board.work['QA-001'].pr = '';
  const result = await runGithub(f.deps);
  assert.equal(result.updated, 1);
  const w = f.board.work['QA-001'];
  assert.equal(w.prAuto, true);
  assert.equal(w.deployment.state, 'success');
  assert.equal(f.reads(), 1);
});

test('ambiguous, private, stale, unrelated or missing deployments cannot confirm a release', async () => {
  for (const alter of [
    (f) => (f.repository.isPrivate = true),
    (f) => (f.entry.commitOid = 'b'.repeat(40)),
    (f) => (f.entry.task = 'build'),
    (f) => (f.entry.environment = 'preview'),
    (f) => (f.last.environment = 'prod'),
    (f) => (f.last.state = 'INACTIVE'),
    (f) => (f.last.createdAt = '2000-01-01T00:00:00Z'),
    (f) => (f.last.logUrl = 'https://example.test/logs'),
    (f) => (f.last.logUrl = f.last.logUrl.replace(selected, exposed)),
    (f) => (f.entry.latestStatus = null),
    (f) => (f.run.repository.full_name = exposed),
    (f) => (f.run.head_sha = 'b'.repeat(40)),
    (f) => (f.run.event = 'pull_request'),
    (f) => (f.run.conclusion = 'cancelled'),
    (f) => (f.run.id = 999),
    (f) => (f.run.path = '.github/workflows/deploy-production.yml'),
    (f) => (f.run.path = '.github/workflows/checks.yml'),
    (f) => (f.app.graph = () => Response.json({ errors: [{}] })),
  ]) {
    const f = deployFixture();
    alter(f);
    const result = await runGithub(f.deps, undefined, { repo: selected, kind: 'pr', number: 14 });
    assert.equal(result.updated, 1);
    assert.equal(f.board.work['QA-001'].prState, 'merged');
    assert.equal(f.board.work['QA-001'].deployment, undefined, alter.toString());
    assert.ok(!f.calls.some((c) => c.path.includes(exposed)));
  }
});

test('manual refresh updates only deployment metadata and clears it after detaching the PR', async () => {
  const f = deployFixture();
  const ctx = {
    store: { limit: async () => {}, save: async () => {} },
    session: { sub: 'operator' },
    registry: f.registry,
    site: f.site,
    window: f.window,
    getGitHub: f.deps.getGitHub,
  };
  let version = 5;
  const target = () => ({ id: 'QA-001', revision: 6, workVersion: version++ });
  for (const [status, expected] of [
    ['IN_PROGRESS', 'pending'],
    ['FAILURE', 'failure'],
    ['SUCCESS', 'success'],
  ]) {
    f.last.state = status;
    f.run.status = status === 'IN_PROGRESS' ? 'in_progress' : 'completed';
    f.run.conclusion = status === 'SUCCESS' ? 'success' : 'failure';
    await changeWork(ctx, f.board, target(), true, f.deps.githubFetch);
    assert.equal(workFields(f.board, f.board.tickets[0], [selected]).deployment.state, expected);
  }
  await changeWork(
    ctx,
    f.board,
    { ...target(), issue: url(selected, 8), pr: '', assignee: 'qa-user', due: '', priority: 'high' },
    false,
  );
  assert.ok(!f.board.work['QA-001'].deployment);
  assert.equal(f.board.tickets[0].status, 'doing');
});

test('one authenticated Issue query discovers a unique closing PR and only advances the planning version', async () => {
  const f = fixture();
  f.registry.github.installed = [selected];
  const { board } = f.add('team', [plan(selected, 8), plan(selected, 8, { prAuto: false })], [selected]);
  const original = structuredClone(board.tickets);
  f.app.graph = (n) =>
    Response.json({
      data: {
        repository: {
          ...repoInfo,
          issue: issue(n, [pull(12, { isDraft: true })]),
        },
      },
    });
  assert.deepEqual(await runGithub(f.deps), { ...blank, checked: 1, updated: 1 });
  assert.deepEqual(board.tickets, original);
  const first = board.work['QA-001'];
  assert.equal(first.pr, url(selected, 12, 'pr'));
  assert.equal(first.prState, 'draft');
  assert.equal(first.prAuto, true);
  assert.equal(first.issueState, 'open');
  assert.equal(first.workVersion, 6);
  assert.equal(board.work['QA-002'].pr, '');
  assert.equal(board.work['QA-002'].workVersion, 5);
  assert.equal(board.work['QA-002'].issueState, 'open');
  assert.ok(Date.parse(first.checkedAt));
  assert.deepEqual(await runGithub(f.deps), blank);
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls.at(-1).path, '/graphql');
  assert.ok(f.calls.at(-1).installation);
});

test('signed pull delivery finds waiting Issues across projects with one re-read and ignores untrusted fields', async () => {
  const f = fixture();
  f.registry.github = { automatic: true, installed: [selected], keyVersion: 'version' };
  const recent = { checkedAt: new Date().toISOString(), issueState: 'open' };
  const { board } = f.add(
    'one',
    [
      plan(selected, 8, recent),
      plan(selected, 9, recent),
      plan(selected, 8, { ...recent, pr: url(selected, 11, 'pr') }),
      plan(selected, 8, { ...recent, prAuto: false }),
      plan(selected, 8, { ...recent, issuePending: { repo: selected, at: Date.now() } }),
    ],
    [selected],
  );
  const other = f.add('two', [plan(selected, 8, recent)], [selected]);
  const before = structuredClone(board);
  const secret = randomBytes(32);
  f.deps.getGitHub = async () => ({ ...config, webhookSecret: secret });
  const replay = new Set();
  f.deps.store.put = async ({ pk }) => {
    if (replay.has(pk)) throw Object.assign(Error(), { name: 'ConditionalCheckFailedException' });
    replay.add(pk);
  };
  const pr = pull(14, { state: 'MERGED' });
  f.app.graph = (number) => {
    assert.equal(number, 14);
    return Response.json({
      data: {
        repository: {
          ...repoInfo,
          pullRequest: {
            ...pr,
            closingIssuesReferences: {
              nodes: [{ ...issue(8, [pr]), state: 'CLOSED' }, issue(9, [pr, pull(16)])],
            },
          },
        },
      },
    });
  };
  const body = JSON.stringify({
    repository: { full_name: selected },
    pull_request: { number: 14, state: 'open', body: 'Fixes #9' },
  });
  const event = {
    body,
    requestContext: { http: { method: 'POST' } },
    headers: {
      'x-github-event': 'pull_request',
      'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
    },
  };
  const run = (trigger) => runGithub(f.deps, () => 12000, trigger);
  assert.equal(await githubWebhook(f.deps, { ...event, body: body + ' ' }, run), 403);
  for (const action of [
    'assigned',
    'unassigned',
    'labeled',
    'unlabeled',
    'milestoned',
    'demilestoned',
    'review_requested',
    'review_request_removed',
  ]) {
    const body = JSON.stringify({
      action,
      repository: { full_name: selected },
      pull_request: { number: 14 },
    });
    const headers = {
      ...event.headers,
      'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
    };
    assert.equal(await githubWebhook(f.deps, { ...event, body, headers }, run), 204);
    assert.equal(replay.size, 0);
  }
  assert.equal(f.calls.length, 0);
  assert.equal(await githubWebhook(f.deps, event, run), 204);
  assert.equal(await githubWebhook(f.deps, event, run), 204);
  assert.equal(f.calls.length, 3);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(board.tickets, before.tickets);
  const first = board.work['QA-001'];
  assert.equal(first.pr, url(selected, 14, 'pr'));
  assert.equal(first.issueState, 'closed');
  assert.equal(first.prState, 'merged');
  assert.equal(first.workVersion, 6);
  assert.deepEqual(other.board.work['QA-001'], first);
  for (const key of ['QA-002', 'QA-003', 'QA-004', 'QA-005'])
    assert.deepEqual(board.work[key], before.work[key]);
});

test('ambiguous, fork, foreign, stale and non-reciprocal PRs cannot attach to another Issue', async () => {
  for (const candidate of [
    pull(23, { isCrossRepository: true }),
    pull(23, { headRepository: { nameWithOwner: exposed } }),
    pull(23, { baseRepository: { nameWithOwner: exposed } }),
    pull(23, { url: url(exposed, 23, 'pr') }),
    pull(23, { state: 'CLOSED' }),
    pull(24),
    null,
  ]) {
    const f = fixture();
    f.registry.github.installed = [selected];
    const { board } = f.add('team', [plan(selected, 9)], [selected]);
    f.app.graph = () =>
      Response.json({
        data: {
          repository: {
            ...repoInfo,
            pullRequest: { ...pull(23), closingIssuesReferences: { nodes: [issue(9, [candidate])] } },
          },
        },
      });
    const res = await runGithub(f.deps, undefined, { repo: selected, kind: 'pr', number: 23 });
    assert.equal(res.updated, 0);
    assert.equal(board.version, 9);
    assert.deepEqual(board.work['QA-001'], plan(selected, 9));
    assert.equal(f.calls.filter((c) => c.path === '/graphql').length, 1);
  }
});

test('discovery failure retains authenticated Issue status via REST but never trusts partial GraphQL data', async () => {
  const f = fixture();
  f.registry.github.installed = [selected];
  const { board } = f.add('team', [plan(selected, 9)], [selected]);
  f.app.graph = () =>
    Response.json({
      errors: [{ message: 'Private' }],
      data: {
        repository: {
          ...repoInfo,
          issue: issue(9, [pull(27)]),
        },
      },
    });
  assert.deepEqual(await runGithub(f.deps), { ...blank, checked: 1, updated: 1 });
  assert.equal(board.work['QA-001'].pr, '');
  assert.equal(board.work['QA-001'].issueState, 'closed');
  assert.equal(f.calls.length, 4);
  assert.equal(f.calls.at(-1).path, '/repos/' + selected + '/issues/9');
  assert.ok(f.calls.slice(-2).every((c) => c.installation));
});

test('only exact TEST EventBridge deliveries in the permitted time window are recognized', () => {
  const account = '0'.repeat(12);
  const event = {
    'detail-type': 'Scheduled Event',
    account,
    source: 'aws.events',
    version: '0',
    region: 'us-east-1',
    resources: ['arn:aws:events:us-east-1:' + account + ':rule/zoolanding-qa-testing-github'],
    time: '2026-08-03T17:23:15Z',
  };
  const context = {
    invokedFunctionArn: 'arn:aws:lambda:us-east-1:' + account + ':function:zoolanding-qa-testing',
  };
  const t = Date.parse(event.time) / 1000;
  for (const n of [-300, 0, 300]) assert.equal(scheduledGithub(event, context, 'testing', t + n), true);
  for (const n of [-301, 301]) assert.equal(scheduledGithub(event, context, 'testing', t + n), undefined);
  for (const patch of [
    { account: '1'.repeat(12) },
    { region: 'us-west-2' },
    { version: '1' },
    { resources: [] },
    { source: 'other' },
    { requestContext: {} },
    { time: 'bad' },
    { 'detail-type': 'Something else' },
    { resources: [event.resources[0] + '-other'] },
  ])
    assert.equal(scheduledGithub({ ...event, ...patch }, context, 'testing', t), undefined);
  assert.equal(scheduledGithub(event, {}, 'testing', t), undefined);
  assert.equal(scheduledGithub(event, context, 'production', t), undefined);
});

test('disabled automation, timeouts, missed grants and expired or paused sites cannot contact GitHub', async () => {
  const f = fixture(),
    w = plan(exposed, 1);
  f.add('paused', [w]).site.enabled = false;
  f.add('expired', [w]).window.endsAt = 1;
  f.add('mismatch', [w]).board.ttl++;
  f.add('unlinked', [w], []);
  for (const stage of ['development', 'production'])
    assert.deepEqual(await runGithub({ ...f.deps, stage }), blank);
  assert.deepEqual(await runGithub(f.deps, () => 3000), blank);
  assert.equal(f.reads.length, 0);
  f.registry.github.automatic = false;
  assert.deepEqual(await runGithub(f.deps), blank);
  f.registry.github.automatic = true;
  assert.deepEqual(await runGithub(f.deps), blank);
  assert.equal(f.reads.filter((k) => k.sk === 'BOARD').length, 1);
  assert.equal(f.slots.length, 1);
  f.deps.store.limit = async () => {
    throw { status: 429 };
  };
  assert.equal((await runGithub(f.deps)).skipped, 1);
  assert.equal(f.app.keys + f.calls.length + f.writes.length, 0);
});

test('public polls deduplicate references across projects and preserve all private workflow fields', async () => {
  const f = fixture();
  const w = plan(exposed, 2, {
    pr: url(exposed, 7, 'pr'),
    assignmentAt: new Date().toISOString(),
    custom: 'Internal',
  });
  const { board } = f.add('sample', [w]);
  const other = f.add('different', [w]);
  const unchanged = f.add('unrelated', [plan(selected, 2)], [exposed]);
  const original = structuredClone(board);
  const result = await runGithub(f.deps);
  assert.deepEqual(result, { checked: 2, updated: 2, failed: 1, skipped: 0 });
  assert.deepEqual(f.slots, [['GITHUB-SCHEDULE', 1, 300]]);
  assert.equal(f.app.keys, 0);
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls.every((c) => !c.authenticated));
  assert.equal(board.version, 10);
  assert.deepEqual(board.tickets, original.tickets);
  assert.deepEqual(other.board.work, board.work);
  assert.equal(unchanged.board.version, 9);
  const latest = board.work['QA-001'];
  assert.equal(latest.issueState, 'closed');
  assert.equal(latest.prState, 'merged');
  assert.ok(Date.parse(latest.checkedAt));
  for (const key of ['custom', 'assignmentAt', 'workVersion', 'priority']) assert.equal(latest[key], w[key]);
  assert.ok(!JSON.stringify(f.writes).includes('Private request'));
  assert.equal(f.writes.length, 2);
  assert.ok(f.reads.every((k) => [REGISTRY.sk, 'PILOT_WINDOW', 'BOARD'].includes(k.sk)));
  await runGithub(f.deps);
  assert.equal(f.calls.length, 2);
  assert.equal(f.writes.length, 2);
});

test('failed references retain the last known status, cool down and leave room for older work', async () => {
  const f = fixture();
  const ago = (n) => new Date(Date.now() - n * 60000).toISOString();
  const work = [1, 2, 3, 4, 5, 6].map((i) =>
    plan(exposed, i, { issueState: 'open', checkedAt: ago(i === 6 ? 5 : i * 20) }),
  );
  const { board } = f.add('queue', work);
  const fetcher = f.deps.githubFetch;
  f.deps.githubFetch = async (endpoint, opts) => {
    const res = await fetcher(endpoint, opts);
    return endpoint.endsWith('/5') ? new Response('Private upstream error', { status: 404 }) : res;
  };
  const first = await runGithub(f.deps);
  assert.equal(first.checked, 2);
  assert.equal(first.failed, 1);
  assert.deepEqual(
    f.calls.map((c) => c.path.split('/').at(-1)),
    ['5', '4', '3'],
  );
  const failed = board.work['QA-005'];
  assert.equal(failed.issueState, 'open');
  assert.equal(failed.checkedAt, work[4].checkedAt);
  assert.ok(failed.githubPoll.issue.attempted);
  assert.equal((await runGithub(f.deps)).checked, 2);
  assert.deepEqual(
    f.calls.slice(-2).map((c) => c.path.split('/').at(-1)),
    ['2', '1'],
  );
  assert.equal(board.work['QA-006'].issueState, 'open');
  assert.ok(!JSON.stringify(board).includes('Private upstream error'));
});

test('only explicitly installed repositories receive credentials, including on signed trigger rechecks', async () => {
  const f = fixture();
  f.registry.github.installed = [selected.toUpperCase()];
  const work = plan(exposed, 2, { pr: url(selected, 2, 'pr') });
  const { board } = f.add('one', [work], [exposed, selected]);
  f.add('two', [plan(exposed, 2)]);
  const first = await runGithub(f.deps);
  assert.equal(first.checked, 2);
  assert.equal(f.calls.filter((c) => c.authenticated).length, 3);
  assert.equal(f.calls.filter((c) => c.installation).length, 1);
  assert.ok(!f.calls.find((c) => c.path.includes(exposed)).authenticated);
  assert.equal(f.app.keys, 1);
  assert.equal(board.work['QA-001'].prState, 'merged');
  const trigger = { repo: selected, kind: 'pr', number: 2 };
  for (const bad of [
    { repo: exposed },
    { kind: 'issue' },
    { number: 3 },
    { number: '2' },
    { repo: 'Other/Repo' },
  ])
    assert.deepEqual(await runGithub(f.deps, undefined, { ...trigger, ...bad }), blank);
  const after = await runGithub(f.deps, undefined, trigger);
  assert.equal(after.checked, 1);
  assert.equal(f.app.keys, 2);
  assert.equal(f.calls.length, 7);
  assert.equal(f.slots.length, 1);
  assert.equal(f.calls.at(-1).path, '/repos/' + selected + '/pulls/2');
  assert.ok(f.calls.at(-1).installation);
});

test('App quotas and a missing App secret never downgrade authenticated reads to anonymous calls', async () => {
  const f = fixture();
  f.registry.github.installed = [selected];
  const { board } = f.add(
    'apps',
    [1, 2, 3, 4, 5].map((i) => plan(selected, i)),
    [selected],
  );
  const first = await runGithub(f.deps);
  assert.equal(first.checked, 4);
  assert.equal(f.app.keys, 1);
  assert.equal(f.calls.length, 12);
  assert.ok(f.calls.every((c) => c.authenticated));
  f.deps.getGitHub = async () => {
    throw Error('Private');
  };
  const rest = await runGithub(f.deps);
  assert.equal(rest.failed, 1);
  assert.equal(f.calls.length, 12);
  assert.equal(board.work['QA-005'].checkedAt, '');
  assert.ok(!JSON.stringify(rest).includes('Private'));
});

test('a concurrent edit or a removed repository prevents stale cache writes, including in another project', async () => {
  for (const key of ['board', 'window', 'registry']) {
    const f = fixture();
    const { board, window } = f.add('conflict', [plan(exposed, 1)]);
    const fetcher = f.deps.githubFetch;
    f.deps.githubFetch = async (...args) => {
      if (key === 'board') board.version++;
      if (key === 'window') window.endsAt--;
      if (key === 'registry') {
        f.registry.version++;
        f.registry.workRepos.conflict = [];
      }
      return fetcher(...args);
    };
    const result = await runGithub(f.deps);
    assert.equal(result.skipped, 1);
    assert.deepEqual(board.work['QA-001'], plan(exposed, 1));
  }
});

test('a promotion, removed permission or changed catalog during collection prevents upstream calls', async () => {
  for (const action of ['remove', 'disable', 'malformed', 'failure']) {
    const f = fixture();
    f.registry.github.installed = [selected];
    f.add('changed', [plan(selected, 1)], [selected]);
    const get = f.deps.store.get;
    f.deps.store.get = async (key) => {
      const item = await get(key);
      if (action === 'failure') throw Error('Sensitive');
      if (action === 'malformed') f.registry.github.installed = [null];
      if (key.sk === 'BOARD') {
        if (action === 'remove') {
          f.registry.version++;
          f.registry.github.installed = [];
        }
        if (action === 'disable') f.registry.github.automatic = false;
      }
      return item;
    };
    const result = await runGithub(f.deps);
    assert.equal(result.skipped + result.failed, 1);
    assert.equal(f.app.keys + f.writes.length + f.calls.length, 0);
    assert.ok(!JSON.stringify(result).includes('Sensitive'));
  }
});

test('one failing link cannot hide the other change or advance the last joint check', async () => {
  const f = fixture();
  const before = new Date(Date.now() - 3600000).toISOString();
  const { board } = f.add('both', [
    plan(exposed, 2, {
      issueState: 'open',
      prState: 'open',
      checkedAt: before,
      pr: url(exposed, 3, 'pr'),
    }),
  ]);
  const fetcher = f.deps.githubFetch;
  f.deps.githubFetch = (endpoint, opts) =>
    endpoint.endsWith('/issues/2') ? Promise.reject(Error('Sensitive')) : fetcher(endpoint, opts);
  const result = await runGithub(f.deps);
  const work = board.work['QA-001'];
  assert.equal(result.checked, 1);
  assert.equal(result.failed, 1);
  assert.equal(work.issueState, 'open');
  assert.equal(work.prState, 'merged');
  assert.equal(work.checkedAt, before);
  assert.equal(work.workVersion, 5);
  assert.equal((await runGithub(f.deps)).checked, 0);
});

test('reserve webhook response time and reject unsafe growth or replacement of the board', async () => {
  const f = fixture();
  f.registry.github.installed = [selected];
  const { board } = f.add('slow', [plan(selected, 4)], [selected]);
  const trigger = { kind: 'issue', number: 4, repo: selected };
  const busy = await runGithub(f.deps, () => 9700, trigger);
  assert.equal(busy.skipped, 1);
  assert.equal(f.app.keys + f.calls.length + f.writes.length, 0);
  board.padding = 'x'.repeat(330000);
  assert.equal((await runGithub(f.deps)).failed, 1);
  assert.equal(f.app.keys + f.calls.length + f.writes.length, 0);
});

test('atomic writes guard activation, registry, board and window and update only planning metadata', () => {
  const f = fixture(),
    { board } = f.add('site', [plan(exposed, 2)]);
  const params = { board, registryVersion: f.registry.version };
  const [registry, window, update] = githubTransaction('table', params).TransactItems;
  assert.deepEqual(registry.ConditionCheck.Key, REGISTRY);
  assert.equal(registry.ConditionCheck.ExpressionAttributeValues[':v'], params.registryVersion);
  assert.equal(registry.ConditionCheck.ExpressionAttributeValues[':on'], true);
  assert.deepEqual(window.ConditionCheck.Key, { pk: board.pk, sk: 'PILOT_WINDOW' });
  assert.equal(window.ConditionCheck.ExpressionAttributeValues[':end'], board.ttl);
  assert.equal(update.Update.ExpressionAttributeValues[':old'], board.version);
  assert.equal(update.Update.ExpressionAttributeValues[':end'], board.ttl);
  assert.equal(update.Update.ExpressionAttributeValues[':inc'], 1);
  assert.deepEqual(update.Update.ExpressionAttributeValues[':work'], board.work);
  for (const change of [
    { ttl: 1 },
    { pk: 'OTHER#site' },
    { sk: 'OTHER' },
    { version: 0 },
    { tooLarge: 'x'.repeat(330000) },
  ])
    assert.throws(() => githubTransaction('table', { ...params, board: { ...board, ...change } }));
});
