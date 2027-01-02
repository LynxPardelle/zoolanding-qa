import { domainName, safePath } from './landings.mjs';
import { ensure, Refusal } from './validation.mjs';

const unavailable = 'No se pudo consultar la landing en TEST. Vuelve a intentarlo.';
const missing = 'No se encontró esta página pública en TEST. Revisa el dominio y la ruta.';
const maxBytes = 2 * 1024 * 1024;
const kinds = new Map([
  ['text', 'Texto'],
  ['link', 'Enlace'],
  ['button', 'Botón'],
  ['interaction-scope', 'Formulario'],
]);

// Only these two deployment settings come from the trusted TEST registry. The
// draft domain and path are query data, never a host, endpoint or redirect.
function endpoint(landingOrigin, runtimeBase) {
  ensure(
    typeof landingOrigin === 'string' &&
      landingOrigin.startsWith('https://test.') &&
      domainName(landingOrigin.slice(8)) &&
      typeof runtimeBase === 'string' &&
      /^https:\/\/[a-z0-9]{10}\.execute-api\.us-east-1\.amazonaws\.com\/Prod$/.test(runtimeBase),
    unavailable,
    503,
  );
  return new URL(runtimeBase + '/runtime-bundle');
}

async function getPublicText(url, request, signal, type) {
  const response = await request(url, {
    method: 'GET',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal,
  });
  if (
    response.status !== 200 ||
    response.redirected ||
    (response.url && response.url !== url.href) ||
    !type.test(response.headers.get('content-type')) ||
    Number(response.headers.get('content-length')) > maxBytes
  ) {
    await response.body?.cancel();
    throw new Refusal(502, unavailable);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    ensure(bytes <= maxBytes, unavailable, 502);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes).toString('utf8');
}

async function bundle(base, domain, path, request, signal) {
  const url = new URL(base);
  url.search = new URLSearchParams({ domain, path, environment: 'test' });
  const data = JSON.parse(await getPublicText(url, request, signal, /^application\/json(?:;|$)/i));
  return verifyBundle(data, domain, path);
}

function verifyBundle(data, domain, path) {
  const meta = data?.metadata;
  ensure(
    data?.ok === true &&
      data.environment === 'test' &&
      data.sourceStage === 'published' &&
      data.lifecycle?.status === 'active' &&
      data.domain === domain &&
      meta?.requestedDomain === domain &&
      meta.environment === 'test' &&
      meta.statusCode === 200 &&
      meta.notFound === false &&
      !meta.fallbackFromDomain &&
      !meta.resolvedAlias &&
      meta.resolvedPath === path &&
      data.siteConfig?.domain === domain &&
      Array.isArray(data.siteConfig.routes) &&
      data.route?.path === path &&
      !data.route.auth &&
      data.route.pageId === data.pageId &&
      data.pageConfig?.domain === domain &&
      data.pageConfig.pageId === data.pageId,
    missing,
    404,
  );
  return data;
}

function routes(site) {
  const unique = new Map();
  for (const route of site.routes) {
    if (!safePath(route?.path) || /(?:^|\/)not-?found$|(?:\d-*){9}/.test(route.path)) continue;
    const { path, pageId, auth } = route;
    // A second entry makes the path ambiguous even if only one is public.
    const valid =
      !unique.has(path) &&
      !auth &&
      typeof pageId === 'string' &&
      pageId.length &&
      pageId !== site.notFoundPageId &&
      !/^(?:404|not[-_]?found)$/i.test(pageId);
    unique.set(path, valid ? pageId : null);
  }
  return new Map([...unique].filter(([, id]) => id));
}

function pageTitle(path) {
  if (path === '/') return 'Inicio';
  const name = path.split('/').at(-1).replaceAll('-', ' ').trim();
  return (name[0].toUpperCase() + name.slice(1)).slice(0, 80).trim();
}

// Do not read text, instructions, destinations, form values or live labels.
// Only the component ID is sent back, never a configured DOM ID.
const excluded =
  /template|placeholder|password|passwd|secret|token|credential|session|cookie|admin|account|auth|login|register|private|email|phone|userId|apiKey|usuario|contrasena|[0-9]{8}|[a-f0-9]{24}/i;
function candidate(component) {
  const { id, type, config } = component ?? {};
  if (
    !kinds.has(type) ||
    typeof id !== 'string' ||
    !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(id) ||
    id === 'page' ||
    excluded.test(id.replaceAll(/[_-]/g, '')) ||
    config?.hidden === true ||
    (type === 'interaction-scope' && config?.tag !== 'form') ||
    (type === 'text' &&
      !['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'small', 'strong', 'em'].includes(
        config?.tag ?? 'p',
      ))
  )
    return null;
  const device = /mobile|movil/i.test(id) ? 'móvil' : /desktop/i.test(id) ? 'escritorio' : '';
  const tag = config?.tag;
  const actions = [
    [tag === 'h1' || /heroTitle/i.test(id), 'Título principal'],
    [/heroPrimary/i.test(id), 'Acción principal'],
    [/heroSecondary/i.test(id), 'Acción secundaria'],
    [/filters/i.test(id) && type === 'interaction-scope', 'Formulario de filtros'],
    [/apply/i.test(id), 'Aplicar filtros'],
    [/reset/i.test(id), 'Restablecer filtros'],
    [type === 'interaction-scope', 'Formulario'],
    [/heroLead/i.test(id), 'Texto introductorio'],
    [tag === 'h2', 'Título de sección'],
    [tag === 'h3', 'Subtítulo'],
  ];
  const index = actions.findIndex(([match]) => match);
  const region = /footer/i.test(id) ? 'pie de página' : /header|menu|nav/i.test(id) ? 'navegación' : '';
  const rank = (region ? 20 : 0) + (index >= 0 ? index : 10);
  const label = actions[index]?.[1] ?? kinds.get(type);
  const detail = [region, device].filter(Boolean).join(', ');
  return { id, type, rank, label: detail ? label + ' (' + detail + ')' : label };
}

function domId(component) {
  const value = component.config?.id;
  return (typeof value === 'string' && value.trim()) || component.id + '-' + component.type;
}

function controls(data) {
  const block = data.components;
  ensure(
    block?.domain === data.domain && block.pageId === data.pageId && Array.isArray(block.components),
    missing,
    404,
  );
  const ids = new Map(),
    roots = new Map();
  for (const component of block.components) {
    const id = component?.id;
    if (typeof id !== 'string' || typeof component.type !== 'string') continue;
    const root = domId(component);
    roots.set(root, (roots.get(root) ?? 0) + 1);
    ids.set(id, ids.has(id) ? null : component);
  }
  const counts = new Map();
  return [...ids.values()]
    .filter((item) => item && roots.get(domId(item)) === 1)
    .map(candidate)
    .filter(Boolean)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 200)
    .map(({ id, type, label }) => {
      const n = (counts.get(label) ?? 0) + 1;
      counts.set(label, n);
      return { id, type, label: n === 1 ? label : label + ' ' + n };
    });
}

async function publicPage({ landingOrigin, runtimeBase, domain, path }, request, signal, readHtml) {
  ensure(domainName(domain) && (path === undefined || safePath(path)), 'Revisa el dominio y la ruta.');
  const base = endpoint(landingOrigin, runtimeBase);
  try {
    const home = await bundle(base, domain, '/', request, signal);
    const pages = routes(home.siteConfig);
    ensure(pages.has('/') && pages.get('/') === home.pageId, missing, 404);
    if (path === undefined) {
      return { pages: [...pages.keys()].slice(0, 100).map((path) => ({ path, title: pageTitle(path) })) };
    }
    // Never probe customer-selected paths absent from the public home catalog.
    ensure(pages.has(path), missing, 404);
    const [page, html] = await Promise.all([
      path === '/' ? home : bundle(base, domain, path, request, signal),
      readHtml?.(),
    ]);
    ensure(
      page.pageId === pages.get(path) && routes(page.siteConfig).get(path) === page.pageId,
      missing,
      404,
    );
    return readHtml ? { page, html } : page;
  } catch (error) {
    if (error instanceof Refusal) throw error;
    throw new Refusal(502, unavailable);
  }
}

export async function discover(options, request = fetch) {
  const page = await publicPage(options, request, AbortSignal.timeout(7000));
  return options.path === undefined ? page : { controls: controls(page) };
}

// Fetch only the canonical published route. Never forward a ticket, credentials,
// a reviewer marker or an arbitrary host to the landing.
export async function testingPage(options, request = fetch) {
  const { landingOrigin, domain, path } = options;
  ensure(safePath(path), missing, 404);
  const signal = AbortSignal.timeout(7800);
  const { page, html: text } = await publicPage(options, request, signal, () => {
    const url = new URL(path, landingOrigin);
    ensure(url.origin === landingOrigin && url.pathname === path, unavailable, 502);
    url.search = new URLSearchParams({ draftDomain: domain });
    return getPublicText(url, request, signal, /^text\/html(?:;|$)/i);
  });
  ensure(
    typeof page.versionId === 'string' && page.versionId.length > 0 && page.versionId.length <= 180,
    unavailable,
    502,
  );
  ensure(/<html[\s>]/i.test(text), unavailable, 502);
  const state = /<script\s+id="ng-state"\s+type="application\/json"\s*>([\s\S]*?)<\/script>/i.exec(text);
  // A client-rendered shell has no transferable version. Report that limitation.
  if (!state) return { version: page.versionId, rendered: false };
  let data;
  try {
    data = JSON.parse(state[1]);
  } catch {
    throw new Refusal(502, unavailable);
  }
  ensure(data && typeof data === 'object' && !Array.isArray(data), unavailable, 502);
  const bundles = Object.entries(data).filter(([name]) => name.startsWith('zlp-runtime-bundle:'));
  for (const [, data] of bundles) {
    verifyBundle(data, domain, path);
    ensure(
      data.pageId === page.pageId && data.versionId === page.versionId,
      'La página y la versión publicada de TEST todavía no coinciden. Vuelve a comprobarlas.',
      409,
    );
  }
  return { version: page.versionId, rendered: bundles.length > 0 };
}
