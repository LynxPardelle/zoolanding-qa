import { REGISTRY, compiled } from './landings.mjs';
import { boardCapacity, workFields, workRepos } from './work.mjs';
import { githubReference, githubState } from './integrations/github.mjs';
import { appState } from './integrations/github-app.mjs';
import { installedPull } from './integrations/github-deployment.mjs';
import { issueWithPull, pullWithIssues } from './integrations/github-discovery.mjs';
import { ensure } from './validation.mjs';

const seconds = () => Math.floor(Date.now() / 1000);
const kinds = ['issue', 'pr'];
const refreshMs = 15 * 60_000;
const activeVersion = (n) => Number.isSafeInteger(n) && n > 0;

export function scheduledGithub(event, context, stage, now = seconds()) {
  if (
    stage !== 'testing' ||
    event?.source !== 'aws.events' ||
    Object.hasOwn(event, 'requestContext') ||
    event['detail-type'] !== 'Scheduled Event' ||
    event.version !== '0' ||
    event.region !== 'us-east-1' ||
    typeof event.account !== 'string' ||
    !/^\d{12}$/.test(event.account) ||
    !Array.isArray(event.resources) ||
    event.resources.length !== 1 ||
    event.resources[0] !==
      'arn:aws:events:us-east-1:' + event.account + ':rule/zoolanding-qa-testing-github' ||
    context?.invokedFunctionArn !==
      'arn:aws:lambda:us-east-1:' + event.account + ':function:zoolanding-qa-testing' ||
    typeof event.time !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(event.time)
  )
    return;
  // A rate rule can start on any minute of the hour.
  if (Math.abs(Date.parse(event.time) / 1000 - now) <= 300) return true;
}

// The service passes a freshly projected copy of the work map. Only this map and
// the board lock change. New links advance work versions, never client revisions.
export function githubTransaction(TableName, { board, registryVersion }) {
  const { pk, sk, version, ttl, work } = board;
  const now = seconds();
  ensure(
    typeof pk === 'string' &&
      /^PROJECT#zoo#[a-z][a-z0-9-]{0,49}$/.test(pk) &&
      sk === 'BOARD' &&
      activeVersion(version) &&
      activeVersion(registryVersion) &&
      Number.isSafeInteger(ttl) &&
      ttl > now &&
      work &&
      typeof work === 'object' &&
      !Array.isArray(work),
  );
  boardCapacity({ ...board, version: version + 1 });
  return {
    TransactItems: [
      {
        ConditionCheck: {
          TableName,
          Key: REGISTRY,
          ConditionExpression: '#v = :v AND #g.#a = :on',
          ExpressionAttributeNames: { '#v': 'version', '#g': 'github', '#a': 'automatic' },
          ExpressionAttributeValues: { ':v': registryVersion, ':on': true },
        },
      },
      {
        ConditionCheck: {
          TableName,
          Key: { pk, sk: 'PILOT_WINDOW' },
          ConditionExpression: '#end = :end AND #end > :now',
          ExpressionAttributeNames: { '#end': 'endsAt' },
          ExpressionAttributeValues: { ':end': ttl, ':now': now },
        },
      },
      {
        Update: {
          TableName,
          Key: { pk, sk },
          ConditionExpression: '#v = :old AND #t = :end AND #t > :now',
          UpdateExpression: 'SET #v = #v + :inc, #w = :work',
          ExpressionAttributeNames: { '#v': 'version', '#t': 'ttl', '#w': 'work' },
          ExpressionAttributeValues: { ':old': version, ':end': ttl, ':now': now, ':inc': 1, ':work': work },
        },
      },
    ],
  };
}

// Separate clocks let one failed reference cool down while its sibling keeps
// updating. The visible date is the oldest successful check across all links.
function clocks(work, kind) {
  const prior = work.githubPoll?.[kind];
  const checked = Date.parse(work.checkedAt) || 0;
  if (prior)
    ensure(
      Number.isSafeInteger(prior.attempted) &&
        Number.isSafeInteger(prior.success) &&
        prior.attempted >= prior.success &&
        prior.success >= 0 &&
        prior.attempted <= Date.now() + 300_000,
    );
  return { attempted: prior?.attempted ?? checked, success: prior?.success ?? checked };
}

function record(work, kind, state, at) {
  const active = kinds.filter((type) => work[type]);
  const poll = Object.fromEntries(active.map((type) => [type, clocks(work, type)]));
  poll[kind].attempted = at;
  if (state) {
    poll[kind].success = at;
    work[kind + 'State'] = state;
    const common = Math.min(...active.map((type) => poll[type].success));
    work.checkedAt = common ? new Date(common).toISOString() : '';
  }
  // A single successful lookup needs no auxiliary timestamps.
  if (state && active.length === 1) delete work.githubPoll;
  else work.githubPoll = poll;
}

function discoverable(work) {
  return !work.pr && work.prAuto !== false && (work.workVersion ?? 0) < Number.MAX_SAFE_INTEGER;
}

function attach(work, found, at) {
  Object.assign(work, {
    ...found,
    prAuto: true,
    workVersion: (work.workVersion ?? 0) + 1,
    checkedAt: new Date(at).toISOString(),
  });
  delete work.githubPoll;
}

function collect(queue, board, repos, installed, trigger, result) {
  for (const ticket of board.tickets) {
    const work = board.work?.[ticket.id];
    if (!work || work.issuePending || (!work.issue && !work.pr)) continue;
    try {
      const fields = workFields(board, ticket, repos);
      for (const kind of kinds) {
        if (!fields[kind]) continue;
        const { repo, href, number } = githubReference(fields[kind], kind, repos);
        const authenticated = installed.has(repo.toLowerCase());
        const { attempted } = clocks(work, kind);
        const discover = authenticated && kind === 'issue' && discoverable(work);
        let candidate = false;
        if (trigger) {
          if (!authenticated || trigger.repo.toLowerCase() !== repo.toLowerCase()) continue;
          // A new PR has no saved URL yet. Pool eligible Issues for this repository
          // into a single PR lookup, regardless of the number of projects.
          candidate = discover && trigger.kind === 'pr';
          if (!candidate && (trigger.kind !== kind || trigger.number !== number)) continue;
        } else if (Date.now() - attempted < refreshMs) continue;
        const target = candidate ? 'https://github.com/' + repo + '/pull/' + trigger.number : href;
        const key = target.toLowerCase();
        const task = queue.get(key) ?? {
          repo,
          href: target,
          kind: candidate ? 'pr' : kind,
          authenticated,
          oldest: attempted,
          links: [],
        };
        task.oldest = Math.min(task.oldest, attempted);
        task.links.push({ board, work, discover, candidate, number });
        queue.set(key, task);
      }
    } catch {
      result.failed++;
    }
  }
}

async function workers(items, worker) {
  const iterator = items.values();
  async function next() {
    for (const item of iterator) await worker(item);
  }
  await Promise.all(Array.from({ length: Math.min(items.length, 4) }, next));
}

export async function runGithub(
  { store, stage, getGitHub, githubFetch },
  available = () => Infinity,
  trigger,
) {
  // On the twelve-second TEST Lambda leave time to acknowledge webhooks inside ten seconds.
  const remaining = trigger ? () => available() - 2200 : available;
  const result = { checked: 0, updated: 0, failed: 0, skipped: 0 };
  if (stage !== 'testing' || remaining() < 4200) return result;
  let registry;
  try {
    registry = await store.get(REGISTRY);
  } catch {
    result.failed++;
    return result;
  }
  if (registry?.github?.automatic !== true || !activeVersion(registry.version)) return result;
  const registryVersion = registry.version;
  if (
    !Array.isArray(registry.projects) ||
    registry.projects.length > 100 ||
    registry.projects.some((p) => typeof p?.id !== 'string') ||
    new Set(registry.projects.map((p) => p.id)).size !== registry.projects.length ||
    !Array.isArray(registry.github.installed ?? []) ||
    (registry.github.installed ?? []).some((repo) => typeof repo !== 'string')
  ) {
    result.failed++;
    return result;
  }
  const installed = new Set((registry.github.installed ?? []).map((r) => r.toLowerCase()));
  if (trigger !== undefined) {
    if (
      !trigger ||
      typeof trigger.repo !== 'string' ||
      !installed.has(trigger.repo.toLowerCase()) ||
      !kinds.includes(trigger.kind) ||
      !activeVersion(trigger.number)
    )
      return result;
  } else {
    try {
      // Reserve this five-minute budget before fetching boards, including duplicate deliveries.
      await store.limit('GITHUB-SCHEDULE', 1, 300);
    } catch (e) {
      if (e?.status === 429) result.skipped++;
      else result.failed++;
      return result;
    }
  }
  const queue = new Map();
  const sites = registry.projects.filter((s) => s.enabled === true);
  await workers(sites, async (site) => {
    try {
      if (remaining() < 4200) return;
      const repos = workRepos(registry, site.id);
      if (!repos.length || (trigger && !repos.some((r) => r.toLowerCase() === trigger.repo.toLowerCase())))
        return;
      const { pk } = compiled(site);
      const window = await store.get({ pk, sk: 'PILOT_WINDOW' });
      if (
        !window ||
        window.pk !== pk ||
        window.sk !== 'PILOT_WINDOW' ||
        !Number.isSafeInteger(window.endsAt) ||
        window.endsAt <= seconds()
      )
        return;
      const board = await store.get({ pk, sk: 'BOARD' });
      if (
        !board ||
        board.pk !== pk ||
        board.sk !== 'BOARD' ||
        board.ttl !== window.endsAt ||
        !activeVersion(board.version) ||
        !board.work
      )
        return;
      // Never mutate the source before a successful transaction.
      boardCapacity(board);
      collect(queue, { ...board, work: structuredClone(board.work) }, repos, installed, trigger, result);
    } catch {
      result.failed++;
    }
  });
  if (!queue.size) return result;
  // The catalog may have changed while a large set of boards was being read.
  // Recheck authorization before sending any reference to the upstream service.
  try {
    const latest = await store.get(REGISTRY);
    if (latest?.version !== registryVersion || latest.github?.automatic !== true) {
      result.skipped += queue.size;
      return result;
    }
  } catch {
    result.failed++;
    return result;
  }
  let config;
  const dirty = new Map();
  const budget = { public: 3, app: 4 };
  const jobs = [];
  for (const job of [...queue.values()].sort((a, b) => a.oldest - b.oldest || a.href.localeCompare(b.href))) {
    if (budget[job.authenticated ? 'app' : 'public']-- > 0) jobs.push(job);
    else result.skipped++;
  }
  await Promise.all(
    jobs.map(async ({ authenticated, href, kind, repo, links }) => {
      if (remaining() < (authenticated ? 7800 : 4200) || !links.some(({ board }) => board.ttl > seconds())) {
        result.skipped++;
        return;
      }
      let state, related;
      try {
        if (authenticated) {
          config ??= Promise.resolve().then(() => getGitHub());
          const app = await config;
          if (remaining() < 7700) {
            result.skipped++;
            return;
          }
          if (links.some((link) => link.discover)) {
            related =
              kind === 'issue'
                ? await issueWithPull(href, [repo], app, githubFetch)
                : await pullWithIssues(href, [repo], app, githubFetch);
            state = related[kind + 'State'];
          } else if (kind === 'pr') {
            related = await installedPull(href, [repo], app, githubFetch);
            state = related.prState;
          } else state = await appState(href, kind, [repo], app, githubFetch);
        } else {
          state = await githubState(href, kind, [repo], githubFetch);
        }
        result.checked++;
      } catch {
        result.failed++;
      }
      const at = Date.now();
      for (const { board, work, discover, candidate, number } of links) {
        const found = candidate ? related?.issues?.get(number) : related;
        if (candidate && !found) continue;
        if ((kind === 'pr' && state) || (discover && found?.pr)) {
          delete work.deployment;
          if (found?.deployment) work.deployment = found.deployment;
        }
        if (discover && found?.pr) attach(work, found, at);
        else record(work, kind, state, at);
        dirty.set(board.pk, board);
      }
    }),
  );
  await workers([...dirty.values()], async (board) => {
    if (remaining() < 600 || board.ttl <= seconds()) {
      result.skipped++;
      return;
    }
    try {
      boardCapacity({ ...board, version: board.version + 1 });
      await store.syncGithub({ board, registryVersion });
      result.updated++;
    } catch (e) {
      if (e?.name === 'TransactionCanceledException' || e?.status === 409) result.skipped++;
      else result.failed++;
    }
  });
  return result;
}
