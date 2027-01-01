import { createHmac, timingSafeEqual, randomUUID, createPrivateKey } from 'node:crypto';
import { ensure, denied, hash, nonce, exact, Refusal } from './validation.mjs';
import { REGISTRY } from './landings.mjs';
import { verifyInstallation } from './integrations/github-app.mjs';
import { reposOf } from './integrations/github.mjs';

const now = () => Math.floor(Date.now() / 1000);
const ownerRepos = (registry) => [
  ...new Set(registry.projects.flatMap((p) => registry.workRepos?.[p.id] ?? [])),
];
const safeSlug = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,99}$/.test(value);
const identity = (session) => hash(session.pk + '#' + session.sub + '#' + session.grantVersion);
const failed = 'No se completó el registro de la GitHub App. Revisa la cuenta y vuelve a intentarlo.';
const notAllowed = 'Selecciona un repositorio registrado en Mi trabajo.';

export function githubSummary(registry, session) {
  const cfg = registry.github ?? {};
  const connected = !!cfg.keyVersion && safeSlug(cfg.slug);
  const installed = connected
    ? ownerRepos(registry).filter((repo) =>
        cfg.installed?.some((r) => r.toLowerCase() === repo.toLowerCase()),
      )
    : [];
  return {
    connected,
    automatic: cfg.automatic === true,
    installed,
    writable: installed.filter((repo) => cfg.writable?.some((r) => r.toLowerCase() === repo.toLowerCase())),
    canRegister: !!session.permanent,
    ...(connected && { slug: cfg.slug }),
  };
}

// Keep the browser out of the manifest conversion and all private keys. A temporary
// registration can only be finished by the same permanent administrator session.
async function register({ session, input, store, registry, origin, githubFetch = fetch, saveGitHub }) {
  ensure(session.permanent && !registry.github?.keyVersion, denied, 403);
  if (input.action === 'prepare') {
    exact(input, ['action', 'visibility']);
    ensure(['private', 'public'].includes(input.visibility));
    const state = nonce(),
      name = 'ZooBeriah QA ' + randomUUID().slice(0, 8);
    await store.put({
      pk: 'GHSETUP#' + hash(state),
      sk: 'MANIFEST',
      owner: identity(session),
      name,
      ttl: now() + 600,
    });
    return {
      state,
      manifest: {
        name,
        url: origin + '/projects#work',
        redirect_url: origin + '/github-return',
        hook_attributes: { url: origin + '/api/github-hook', active: true },
        public: input.visibility === 'public',
        default_permissions: { issues: 'write', pull_requests: 'read' },
        default_events: ['issues', 'pull_request'],
        request_oauth_on_install: false,
      },
    };
  }
  exact(input, ['action', 'state', 'code']);
  ensure(
    typeof input.state === 'string' &&
      /^[0-9a-f]{64}$/.test(input.state) &&
      typeof input.code === 'string' &&
      /^[A-Za-z0-9_-]{12,160}$/.test(input.code),
    denied,
    400,
  );
  const key = { pk: 'GHSETUP#' + hash(input.state), sk: 'MANIFEST' };
  const row = await store.get(key);
  ensure(row && row.owner === identity(session) && row.ttl > now(), denied, 403);
  await store.drop(key);
  try {
    const response = await githubFetch(
      'https://api.github.com/app-manifests/' + input.code + '/conversions',
      {
        method: 'POST',
        headers: {
          accept: 'application/vnd.github+json',
          'user-agent': 'ZooBeriah-QA',
          'x-github-api-version': '2026-03-10',
        },
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(4500),
      },
    );
    ensure(response.status === 201, failed, 502);
    const data = await response.json();
    const permissions = data.permissions;
    ensure(
      data.name === row.name &&
        safeSlug(data.slug) &&
        Number.isSafeInteger(data.id) &&
        data.id > 0 &&
        typeof data.webhook_secret === 'string' &&
        data.webhook_secret.length >= 16 &&
        data.webhook_secret.length <= 500 &&
        typeof data.pem === 'string' &&
        data.pem.length <= 16384 &&
        createPrivateKey(data.pem).asymmetricKeyType === 'rsa' &&
        createPrivateKey(data.pem).asymmetricKeyDetails?.modulusLength >= 2048 &&
        permissions?.issues === 'write' &&
        permissions.pull_requests === 'read' &&
        Object.entries(permissions).every(
          ([key, v]) => key === 'issues' || (['pull_requests', 'metadata'].includes(key) && v === 'read'),
        ) &&
        Array.isArray(data.events) &&
        data.events.length === 2 &&
        ['issues', 'pull_request'].every((e) => data.events.includes(e)),
      failed,
      502,
    );
    const keyVersion = randomUUID();
    await saveGitHub(keyVersion, {
      appId: String(data.id),
      privateKey: data.pem,
      webhookSecret: data.webhook_secret,
    });
    return { keyVersion, slug: data.slug, installed: [], writable: [] };
  } catch {
    throw new Refusal(502, failed);
  }
}

export async function manageGitHub(ctx) {
  const { session, store, grant, registry, site, input, audit, auth, getGitHub, githubFetch } = ctx;
  const cfg = { ...registry.github };
  const action = input.action;
  ensure(['automatic', 'verify', 'prepare', 'finish'].includes(action));
  if (action === 'prepare') return register(ctx);
  if (action === 'finish') Object.assign(cfg, await register(ctx));
  else {
    ensure(input.registryVersion === registry.version, 'El catálogo cambió. Actualiza la vista.', 409);
    if (action === 'automatic') {
      exact(input, ['action', 'enabled', 'registryVersion']);
      ensure(['yes', 'no'].includes(input.enabled));
      cfg.automatic = input.enabled === 'yes';
    } else {
      exact(input, ['action', 'repo', 'registryVersion']);
      ensure(session.permanent && cfg.keyVersion, denied, 403);
      const repo = ownerRepos(registry).find((r) => r === input.repo);
      ensure(repo && reposOf(repo).length === 1, notAllowed);
      const { writable } = await verifyInstallation(await getGitHub(), repo, githubFetch);
      cfg.writable = (cfg.writable ?? []).filter((r) => r.toLowerCase() !== repo.toLowerCase());
      if (writable) cfg.writable.push(repo);
      cfg.installed = [...new Set([...(cfg.installed ?? []), repo])];
    }
  }
  if (session.permanent) ensure((await auth.current(session.username)) === session.sub, denied, 403);
  const nextRegistry = { ...registry, version: registry.version + 1, github: cfg };
  ensure(Buffer.byteLength(JSON.stringify(nextRegistry)) < 295000, 'Capacidad del catálogo alcanzada.', 409);
  await store.manage({
    session,
    grant,
    registry,
    nextRegistry,
    event: { ...audit, action: 'github-' + action, project: site.id, version: nextRegistry.version },
  });
  return { ok: true, ...githubSummary(nextRegistry, session) };
}

export async function githubWebhook(deps, event, run) {
  const { stage, store, getGitHub } = deps;
  const headers = event.headers ?? {};
  const signature = headers['x-hub-signature-256'];
  if (
    stage !== 'testing' ||
    event.requestContext?.http?.method !== 'POST' ||
    event.rawQueryString ||
    !/^sha256=[a-f0-9]{64}$/.test(signature) ||
    typeof event.body !== 'string' ||
    event.body.length > 1500000
  )
    return 403;
  try {
    const registry = await store.get(REGISTRY);
    if (!registry?.github?.keyVersion) return 403;
    const config = await getGitHub();
    const body = Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8');
    const mac = createHmac('sha256', config.webhookSecret).update(body).digest();
    if (!timingSafeEqual(mac, Buffer.from(signature.slice(7), 'hex'))) return 403;
    const type = headers['x-github-event'];
    if (!registry.github.automatic || !['issues', 'pull_request'].includes(type)) return 204;
    const data = JSON.parse(body.toString('utf8'));
    // Ignore metadata-only changes after signature verification. They cannot
    // affect QA links or technical state. Other actions still cause a fresh read.
    if (
      [
        'assigned',
        'unassigned',
        'labeled',
        'unlabeled',
        'milestoned',
        'demilestoned',
        'review_requested',
        'review_request_removed',
      ].includes(data?.action)
    )
      return 204;
    const repo = data.repository?.full_name,
      kind = type === 'issues' ? 'issue' : 'pr';
    const item = kind === 'issue' ? data.issue : data.pull_request;
    if (
      typeof repo !== 'string' ||
      !registry.github.installed?.some((r) => r.toLowerCase() === repo.toLowerCase()) ||
      !Number.isSafeInteger(item?.number) ||
      item.number < 1 ||
      item.pull_request
    )
      return 204;
    // Use only an authenticated hint. Read the latest state from GitHub so an
    // out-of-order delivery cannot rewind a link or supply any ticket content.
    try {
      await store.put({ pk: 'GHDELIVERY#' + hash(signature), sk: 'SEEN', ttl: now() + 86400 });
    } catch (e) {
      if (e.name === 'ConditionalCheckFailedException') return 204;
      throw e;
    }
    await run({ repo, kind, number: item.number });
    return 204;
  } catch {
    return 503;
  }
}
