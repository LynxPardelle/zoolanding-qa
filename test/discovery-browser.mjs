// In-memory operator workflow. No account, deployed instance, network fallback or stored evidence.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';
import { configure } from '../src/landings.mjs';

const origin = 'https://qa.example.invalid';
const assets = new Map(
  [
    'index.html',
    'app.js',
    'alerts.js',
    'alerts.css',
    'rounds.js',
    'rounds.css',
    'decision.js',
    'decision.css',
    'screenshot.js',
    'screenshot.css',
    'admin.js',
    'qa.css',
    'admin.css',
  ].map((name) => [
    name === 'index.html' ? '/board' : '/' + name,
    {
      body: readFileSync(new URL('../web/' + name, import.meta.url), 'utf8').replace(
        '__QA_STAGE__',
        'testing',
      ),
      contentType: { html: 'text/html', css: 'text/css', js: 'application/javascript' }[name.split('.')[1]],
    },
  ]),
);

async function exercise(context) {
  const original = {
    id: 'home',
    title: 'Inicio',
    path: '/',
    controls: [{ id: 'book', type: 'link', label: 'Reservar una visita' }],
  };
  const site = {
    id: 'demo',
    title: 'Prueba',
    domain: 'sitio.example',
    pages: [original],
    enabled: true,
    version: 1,
  };
  const suggestions = [
    { path: '/', title: 'Otro nombre' },
    { path: '/home', title: 'Portada' },
    { path: '/home', title: 'Duplicada' },
    { path: '/catalogo/web', title: 'Diseño web' },
    { path: '/catalogo-web', title: 'Catálogo web' },
    { path: '/' + 'vista-'.repeat(14) + 'nueva', title: 'Ruta larga' },
    { path: '/cuenta/perfil', title: 'Privada' },
    { path: '/usuarios/area', title: 'Privada' },
    { path: '/acceder/sign-in', title: 'Privada' },
    { path: '/mfa/autenticar', title: 'Privada' },
    { path: '/publica?data=1', title: 'Consulta' },
    { path: '//other.invalid', title: 'Otro sitio' },
    { path: '/oculta', title: '<img src=x>' },
    null,
  ];
  const elements = [
    { id: 'book', type: 'text', label: 'Nombre detectado' },
    { id: 'page', type: 'link', label: 'Reservado' },
    { id: 'filters', type: 'interaction-scope', label: 'Formulario de filtros' },
    { id: 'search', type: 'button', label: 'Buscar' },
    { id: 'search', type: 'button', label: 'Duplicado' },
    { id: 'raw', type: 'script', label: 'Tipo desconocido' },
    { id: 'bad value', type: 'link', label: 'ID inválido' },
    { id: 'private', type: 'text', label: '<img src=x>' },
  ];
  let registry = { version: 0, projects: [site] };
  const current = () => registry.projects[0];
  const errors = [];
  const reads = [];
  await context.route('**/*', async (route) => {
    try {
      const request = route.request();
      const url = new URL(request.url());
      assert.equal(url.origin, origin);
      if (assets.has(url.pathname)) return route.fulfill(assets.get(url.pathname));
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
      if (url.pathname === '/api/state') {
        return route.fulfill({
          json: {
            role: 'operator',
            stage: 'testing',
            title: site.title,
            project: site.id,
            csrf: 'synthetic',
            expires: Date.now() + 300_000,
            tickets: [],
            pages: [],
            admin: {
              projects: registry.projects,
              clients: [],
              clientVersion: 0,
              landingOrigin: 'https://preview.example.invalid',
            },
          },
        });
      }
      const body = request.postDataJSON();
      assert.equal(request.method(), 'POST');
      assert.equal(body.project, site.id);
      assert.equal(request.headers()['x-qa-csrf'], 'synthetic');
      if (url.pathname === '/api/configure') {
        registry = configure(registry, body.config, site.id).registry;
        return route.fulfill({ json: { project: site.id } });
      }
      assert.equal(url.pathname, '/api/discover');
      assert.equal(url.search, '');
      const controls = Object.hasOwn(body, 'path');
      assert.deepEqual(Object.keys(body).sort(), controls ? ['path', 'project'] : ['project']);
      if (controls) assert.ok(current().pages.some((p) => p.path === body.path));
      reads.push(body.path ?? null);
      return route.fulfill({ json: controls ? { controls: elements } : { pages: suggestions } });
    } catch {
      errors.push('Unexpected request or invalid configuration');
      return route.abort();
    }
  });
  const page = await context.newPage();
  page.on('pageerror', () => errors.push('Page error'));
  await page.goto(origin + '/board?project=' + site.id);
  const admin = page.locator('#admin');
  const dialog = admin.getByRole('dialog');
  const button = (name) => admin.getByRole('button', { name, exact: true });
  const click = (name) => button(name).click();
  const boxes = dialog.getByRole('checkbox');
  const search = dialog.getByRole('searchbox', { name: 'Buscar' });
  const fits = async () => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
    assert.ok(
      await dialog.evaluate((d) => d.scrollHeight <= d.clientHeight + 1),
      'Overflow at ' + page.viewportSize().width,
    );
    assert.ok(await dialog.locator('.ad-options').evaluate((list) => list.clientHeight >= 90));
  };
  const saved = () => admin.getByText('Configuración guardada.').waitFor();
  await click('Configuración');
  await click('+ Agregar página');
  assert.equal(await button('Detectar controles').count(), 0);
  await click('Cancelar');
  await click('Detectar páginas');
  await dialog.waitFor();
  assert.equal(await boxes.count(), 4);
  assert.ok(await button('Guardar páginas').isDisabled());
  await fits();
  await click('Seleccionar todo');
  await click('Quitar selección');
  assert.ok(await button('Guardar páginas').isDisabled());
  await search.fill('/catalogo');
  assert.equal(await boxes.count(), 2);
  await search.clear();
  await boxes.first().check();
  await click('Cerrar');
  assert.equal(registry.version, 0);
  // Discarding an unsaved edit must never happen silently.
  const caption = admin.locator('[name="pageTitle"]');
  await caption.fill('Borrador');
  await click('Detectar páginas');
  await boxes.first().check();
  let confirmed = false;
  page.once('dialog', async (prompt) => {
    confirmed = prompt.type() === 'confirm';
    await prompt.dismiss();
  });
  await click('Guardar páginas');
  assert.ok(confirmed);
  assert.equal(await caption.inputValue(), 'Borrador');
  assert.equal(registry.version, 0);
  await click('Cancelar');
  await click('Detectar páginas');
  await click('Seleccionar todo');
  assert.equal(registry.version, 0);
  await click('Guardar páginas');
  await saved();
  const pages = current().pages;
  assert.equal(pages.length, 5);
  assert.deepEqual(pages[0], original);
  assert.equal(new Set(pages.map((p) => p.id)).size, pages.length);
  assert.ok(pages.every((p) => /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(p.id)));
  assert.ok(pages.slice(1).every((p) => p.controls.length === 0));
  await click('Detectar páginas');
  await dialog.getByText(/No encontramos más páginas/).waitFor();
  await click('Cerrar');
  await admin.locator('.ad-page').first().click();
  await click('Detectar controles');
  await dialog.waitFor();
  assert.equal(await boxes.count(), 2);
  await fits();
  await boxes.first().check();
  await click('Agregar seleccionados');
  assert.equal(registry.version, 1);
  assert.deepEqual(current().pages[0], original);
  const added = admin.locator('[name="controlLabel"]').last();
  assert.equal(await added.inputValue(), 'Formulario de filtros');
  await added.fill('Filtrar catálogo');
  await click('Guardar página');
  await saved();
  assert.deepEqual(current().pages[0].controls, [
    ...original.controls,
    { id: 'filters', type: 'interaction-scope', label: 'Filtrar catálogo' },
  ]);
  assert.deepEqual(reads, [null, null, null, null, '/']);

  // The first 20 remaining page slots and the first 18 control slots fit. Existing entries stay intact.
  for (let n = 1; n <= 30; n++) {
    suggestions.push({ path: '/nueva-' + n, title: 'Página ' + n });
  }
  for (let n = 1; n <= 135; n++) {
    elements.push({ id: 'label' + n, type: 'text', label: 'Texto ' + n });
  }
  await click('Detectar controles');
  await dialog.waitFor();
  assert.equal(await boxes.count(), 136);
  await fits();
  await search.fill('BOTON');
  await click('Seleccionar visibles');
  await search.fill('sin coincidencias');
  await dialog.getByText('Sin resultados.', { exact: false }).waitFor();
  assert.ok(await button('Seleccionar visibles').isDisabled());
  await search.fill('label135');
  await boxes.first().check();
  await search.fill('Texto');
  await click('Seleccionar los primeros 16');
  assert.ok(await boxes.last().isChecked());
  assert.ok(await boxes.nth(16).isDisabled());
  await click('Desmarcar visibles');
  await search.clear();
  assert.ok(await boxes.first().isChecked());
  assert.ok(!(await boxes.last().isChecked()));
  await click('Quitar selección');
  await click('Seleccionar los primeros 18');
  await fits();
  assert.ok(await boxes.last().isDisabled());
  await boxes.first().uncheck();
  await boxes.last().check();
  await click('Agregar seleccionados');
  assert.ok(await button('Detectar controles').isDisabled());
  await click('Guardar página');
  await saved();
  assert.equal(current().pages[0].controls.length, 20);
  assert.equal(current().pages[0].controls[1].label, 'Filtrar catálogo');
  await click('Detectar páginas');
  await click('Seleccionar los primeros 20');
  assert.ok(await boxes.last().isDisabled());
  await click('Guardar páginas');
  await saved();
  assert.equal(current().pages.length, 25);
  assert.ok(await button('Detectar páginas').isDisabled());
  assert.equal(registry.version, 4);
  assert.deepEqual(errors, []);
}

const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const width of [1440, 390, 320]) {
    const context = await browser.newContext({
      viewport: { width, height: width === 320 ? 568 : 860 },
      isMobile: width < 600,
      hasTouch: width < 600,
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
      locale: 'es-MX',
    });
    context.setDefaultTimeout(10_000);
    try {
      await exercise(context);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
