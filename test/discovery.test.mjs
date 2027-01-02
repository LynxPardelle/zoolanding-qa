import test from 'node:test';
import assert from 'node:assert/strict';
import { discover, testingPage } from '../src/discovery.mjs';
import { configure } from '../src/landings.mjs';
import { Refusal } from '../src/validation.mjs';

const domain = 'shop.example.test';
const landingOrigin = 'https://test.preview.example.test';
const runtimeBase = 'https://' + 'x'.repeat(10) + '.execute-api.us-east-1.amazonaws.com/Prod';
const options = { landingOrigin, runtimeBase, domain };
const home = { ...options, path: '/' };
const shop = { ...options, path: '/sitios-web' };
const root = { path: '/', pageId: 'default', label: 'Do not return this' };
const other = { path: shop.path, pageId: 'internal-key' };
const fixture = (route = root, items = []) => ({
  ok: true,
  environment: 'test',
  sourceStage: 'published',
  lifecycle: { status: 'active' },
  domain,
  route: { ...route },
  pageId: route.pageId,
  metadata: {
    requestedDomain: domain,
    environment: 'test',
    statusCode: 200,
    notFound: false,
    resolvedPath: route.path,
    fallbackFromDomain: null,
    resolvedAlias: null,
  },
  siteConfig: { domain, notFoundPageId: 'missing', routes: [{ ...root }, { ...other }] },
  pageConfig: { domain, pageId: route.pageId },
  components: { domain, pageId: route.pageId, components: items },
});
const response = (value) => async () => Response.json(value);
const rejected = (status) => (error) => error instanceof Refusal && error.status === status;

const version = 'test-' + 'a'.repeat(40) + '-123-2';
const release = (route) => ({ ...fixture(route), versionId: version });
const html = (text) => new Response(text, { headers: { 'content-type': 'text/html; charset=utf-8' } });
const state = (json) =>
  html('<html><script id="ng-state" type="application/json">' + json + '</script></html>');
const rendered = (...bundles) =>
  state(JSON.stringify(Object.fromEntries(bundles.map((data, i) => ['zlp-runtime-bundle:' + i, data]))));
const preview =
  (response, page = release(other)) =>
  async (url) => {
    if (url.origin === landingOrigin) return response;
    return Response.json(url.searchParams.get('path') === '/' ? release(root) : page);
  };

test('testingPage verifies the selected route at its trusted TEST origin without forwarding QA data', async () => {
  const request = preview(rendered(release(other)));
  const calls = [];
  const result = await testingPage(shop, async (url, init) => {
    calls.push({ url, init });
    return request(url);
  });
  assert.deepEqual(result, { version, rendered: true });
  assert.deepEqual(
    calls.map(({ url }) => url.href).sort(),
    [
      ...['/', shop.path].map(
        (path) =>
          runtimeBase + '/runtime-bundle?' + new URLSearchParams({ domain, path, environment: 'test' }),
      ),
      landingOrigin + shop.path + '?draftDomain=' + domain,
    ].sort(),
  );
  const signal = calls[0].init.signal;
  assert.ok(signal instanceof AbortSignal);
  for (const { init } of calls) {
    assert.equal(init.signal, signal);
    assert.deepEqual(init, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal,
    });
  }
});

test('testingPage never fetches HTML for a route missing from the public catalog', async () => {
  const calls = [];
  await assert.rejects(
    testingPage({ ...shop, path: '/unknown' }, async (url) => {
      calls.push(url.href);
      return Response.json(release(root));
    }),
    rejected(404),
  );
  assert.deepEqual(calls, [
    runtimeBase + '/runtime-bundle?' + new URLSearchParams({ domain, path: '/', environment: 'test' }),
  ]);
});

test('testingPage rejects a different route, draft, page ID or release in any SSR bundle', async () => {
  const page = release(other);
  for (const [bad, status] of [
    [release(root), 404],
    [{ ...page, domain: 'different.example.test' }, 404],
    [release({ ...other, pageId: 'another' }), 409],
    [{ ...page, versionId: version.slice(0, -1) + '1' }, 409],
  ])
    await assert.rejects(testingPage(shop, preview(rendered(page, bad))), rejected(status));
  await assert.rejects(testingPage(shop, preview(rendered(page), release(root))), rejected(404));
});

test('testingPage distinguishes an unrendered shell from a verified SSR release', async () => {
  for (const shell of [html('<html><app-root></app-root></html>'), state('{"unrelated":true}')]) {
    assert.deepEqual(await testingPage(home, preview(shell)), { version, rendered: false });
  }
});

test('testingPage rejects unusable release evidence without exposing upstream content', async () => {
  for (const response of [
    Response.json(release(other)),
    new Response(null, { status: 302, headers: { location: 'https://other.example.test' } }),
    html('private error'),
    state('private error'),
    state('null'),
    state('[]'),
  ])
    await assert.rejects(
      testingPage(shop, preview(response)),
      (error) => rejected(502)(error) && !/private|https:/.test(error.message),
    );
  for (const versionId of [undefined, '', 123, 'x'.repeat(181)]) {
    await assert.rejects(
      testingPage(shop, preview(html('<html></html>'), { ...release(other), versionId })),
      rejected(502),
    );
  }
});

test('uses only a trusted TEST endpoint and a single deadline for home and public page', async () => {
  const paths = [];
  const signals = new Set();
  const result = await discover(shop, async (url, init) => {
    const path = paths.length ? shop.path : '/';
    paths.push(path);
    signals.add(init.signal);
    assert.equal(
      url.href,
      runtimeBase + '/runtime-bundle?' + new URLSearchParams({ domain, path, environment: 'test' }),
    );
    assert.ok(init.signal instanceof AbortSignal);
    assert.deepEqual(init, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: init.signal,
    });
    return Response.json(fixture(path === '/' ? root : other));
  });
  assert.deepEqual(result, { controls: [] });
  assert.deepEqual(paths, ['/', shop.path]);
  assert.equal(signals.size, 1);
});

test('refuses untrusted settings and unsafe paths before contacting any origin', async () => {
  let calls = 0;
  for (const invalid of [
    ...[
      '',
      undefined,
      'https://preview.example.test',
      landingOrigin + '/admin',
      'http://test.example.test',
    ].map((landingOrigin) => ({ landingOrigin })),
    ...[
      '',
      undefined,
      landingOrigin,
      runtimeBase + '/',
      runtimeBase + '?path=/',
      runtimeBase + '#domain',
      runtimeBase.replace('east-1', 'west-2'),
      runtimeBase.replace('/Prod', '/other'),
      runtimeBase.replace('https:', 'http:'),
      runtimeBase.replace('https://', 'https://bad@'),
      runtimeBase.replace('.com/', '.com.example.test/'),
    ].map((runtimeBase) => ({ runtimeBase })),
    ...['localhost', '127.0.0.1', 'private.local', domain + '?t', landingOrigin].map((domain) => ({
      domain,
    })),
    ...['', null, '//host', '/a?x', '/a#b', '/:id', '/admin', '/configurar-mfa', '/account'].map((path) => ({
      path,
    })),
  ])
    await assert.rejects(
      discover({ ...options, ...invalid }, async () => {
        calls++;
      }),
      Refusal,
    );
  assert.equal(calls, 0);
});

test('lists only distinct static public paths with names derived from the path', async () => {
  const data = fixture();
  data.siteConfig.routes.push(
    { path: '/docs/:id', pageId: 'detail' },
    { path: '/admin', pageId: 'admin' },
    { path: '/no-match', pageId: 'missing' },
    { path: '/member', pageId: 'member', auth: { required: true } },
    { path: '/both', pageId: 'a' },
    { path: '/both', pageId: 'b', auth: {} },
    { path: '/not-found', pageId: 'unused' },
    { path: '/plans?test', pageId: 'plans' },
    { path: '/bad', pageId: '' },
    { path: '/sku-123-456-789', pageId: 'sku' },
    null,
  );
  assert.deepEqual(await discover(options, response(data)), {
    pages: [
      { path: '/', title: 'Inicio' },
      { path: other.path, title: 'Sitios web' },
    ],
  });
  for (const path of ['/member', '/both', '/unknown', '/no-match']) {
    const paths = [];
    await assert.rejects(
      discover({ ...options, path }, async (url) => {
        paths.push(url.searchParams.get('path'));
        return Response.json(data);
      }),
      rejected(404),
    );
    assert.deepEqual(paths, ['/']);
  }
});

test('rejects aliases, inactive, missing or mismatched routes and cross-site payloads', async () => {
  for (const change of [
    (d) => (d.environment = 'production'),
    (d) => (d.sourceStage = 'draft'),
    (d) => (d.lifecycle.status = 'disabled'),
    (d) => (d.domain = 'other.example.test'),
    (d) => (d.metadata.statusCode = 404),
    (d) => (d.metadata.notFound = true),
    (d) => (d.metadata.fallbackFromDomain = domain),
    (d) => (d.metadata.resolvedAlias = domain),
    (d) => (d.metadata.environment = 'production'),
    (d) => (d.metadata.requestedDomain = 'other.example.test'),
    (d) => (d.metadata.resolvedPath = '/unrelated'),
    (d) => (d.siteConfig.domain = 'other.example.test'),
    (d) => (d.siteConfig.routes = []),
    (d) => d.siteConfig.routes.push({ ...root }),
    (d) => (d.route.auth = {}),
    (d) => (d.route.pageId = 'another'),
    (d) => (d.route.path = '/other'),
    (d) => (d.pageConfig.pageId = 'another'),
    (d) => (d.components.domain = 'other.example.test'),
    (d) => (d.components.pageId = 'another'),
  ]) {
    const data = fixture();
    change(data);
    await assert.rejects(discover(home, response(data)), rejected(404));
  }
  const changed = fixture(other);
  changed.siteConfig.routes[1].auth = { required: true };
  await assert.rejects(
    discover(shop, async (url) => Response.json(url.searchParams.get('path') === '/' ? fixture() : changed)),
    rejected(404),
  );
});

test('selects real control types, prioritizes titles and actions and drops hidden or ambiguous candidates', async () => {
  const data = fixture(root, [
    { id: 'wrapper', type: 'interaction-scope', config: { tag: 'div' } },
    { id: 'dynamicText', type: 'text', config: { tag: ['h3'] } },
    { id: 'headerTitle', type: 'text', config: { tag: 'h2' } },
    {
      id: 'heroPrimaryAction',
      type: 'link',
      config: { text: 'private copy', href: 'https://example.test' },
    },
    {
      id: 'quickFilters',
      type: 'interaction-scope',
      config: { id: 'form-x', tag: 'form', value: 'sensitive' },
    },
    { id: 'defaultHeroTitle', type: 'text', config: { tag: 'h1', text: 'Do not use this title' } },
    { id: 'apply', type: 'button', config: { label: 'Do not use' } },
    { id: 'mobileReset', type: 'button' },
    { id: 'desktopReset', type: 'button' },
    { id: 'double', type: 'text' },
    { id: 'double', type: 'button' },
    { id: 'first', type: 'link', config: { id: 'duplicate' } },
    { id: 'second', type: 'button', config: { id: 'duplicate' } },
    { id: 'hidden', type: 'text', config: { hidden: true } },
    { id: 'field', type: 'input' },
    ...['bad?', 'templateButton', 'page', 'token', 'user_id', 'phone123', 'sessionKey', 'a'.repeat(65)].map(
      (id) => ({ id, type: 'button' }),
    ),
  ]);
  const { controls } = await discover(home, response(data));
  assert.deepEqual(controls, [
    { id: 'defaultHeroTitle', type: 'text', label: 'Título principal' },
    { id: 'heroPrimaryAction', type: 'link', label: 'Acción principal' },
    { id: 'quickFilters', type: 'interaction-scope', label: 'Formulario de filtros' },
    { id: 'apply', type: 'button', label: 'Aplicar filtros' },
    { id: 'mobileReset', type: 'button', label: 'Restablecer filtros (móvil)' },
    { id: 'desktopReset', type: 'button', label: 'Restablecer filtros (escritorio)' },
    { id: 'headerTitle', type: 'text', label: 'Título de sección (navegación)' },
  ]);
  const site = {
    id: '',
    domain,
    version: 0,
    enabled: true,
    title: 'Catálogo',
    pages: [{ id: 'home', path: '/', title: 'Inicio', controls }],
  };
  assert.deepEqual(configure({ version: 0, projects: [] }, JSON.stringify(site)).site.pages, site.pages);
});

test('bounds suggestions without confusing the catalog with the save quota', async () => {
  const data = fixture(
    root,
    Array.from({ length: 215 }, (_, i) => ({ id: 'cta' + i, type: 'button' })),
  );
  data.siteConfig.routes.push(
    ...Array.from({ length: 105 }, (_, i) => ({ path: '/product-' + i, pageId: 'item' + i })),
  );
  assert.equal((await discover(options, response(data))).pages.length, 100);
  const { controls } = await discover(home, response(data));
  assert.equal(controls.length, 200);
  assert.equal(new Set(controls.map((c) => c.label)).size, 200);
});

test('does not return secrets or infrastructure details on invalid upstream responses', async () => {
  const redirected = Response.json(fixture());
  Object.defineProperty(redirected, 'redirected', { value: true });
  for (const request of [
    async () => {
      throw new Error('private error');
    },
    async () => new Response('private error', { status: 302 }),
    async () => new Response('private error', { headers: { 'content-type': 'application/json' } }),
    async () => new Response(JSON.stringify(fixture()), { headers: { 'content-type': 'text/html' } }),
    async () => redirected,
    async () => Response.json(fixture(), { headers: { 'content-length': String(3 * 1024 * 1024) } }),
    async () => Response.json({ ...fixture(), overflow: 'x'.repeat(2 * 1024 * 1024) }),
  ]) {
    await assert.rejects(
      discover(home, request),
      (error) => rejected(502)(error) && !/private|https:/.test(error.message),
    );
  }
});
