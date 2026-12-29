// Run with Node 24 and installed Chrome. All HTTP responses and clipboard writes stay in memory.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';
import { changeClient, publicClients } from '../src/clients.mjs';
import { configure } from '../src/landings.mjs';

const origin = 'https://qa.example.invalid';
const landingOrigin = 'https://preview.example.invalid';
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

async function exercise(context, width) {
  const site = {
    id: 'demo-site',
    title: 'Sitio de prueba',
    domain: 'sitio.example',
    enabled: true,
    version: 1,
    pages: [
      {
        id: 'home',
        title: 'Inicio',
        path: '/',
        controls: [{ id: 'book', type: 'link', label: 'Reservar' }],
      },
    ],
  };
  let registry = { version: 1, projects: [site] };
  const rosters = new Map();
  const csrf = randomUUID();
  const errors = [];
  let closed = false;
  let issued;
  let confirmations = 0;
  const rosterOf = (id) =>
    rosters.get(id) || { pk: 'PROJECT#fixture#' + id, sk: 'ROSTER', version: 0, clients: [] };

  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(text) {
          window.copiedLength = text.length;
        },
      },
    });
  });
  await context.route('**/*', async (route) => {
    try {
      const request = route.request();
      const url = new URL(request.url());
      assert.equal(url.origin, origin);
      if (assets.has(url.pathname)) return route.fulfill(assets.get(url.pathname));
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
      const read = request.method() === 'GET';
      const body = read ? {} : request.postDataJSON();
      const project = read ? url.searchParams.get('project') : body.project;
      const active = registry.projects.find((row) => row.id === project);
      assert.ok(active);
      const roster = rosterOf(project);
      if (read && url.pathname === '/api/state') {
        return route.fulfill({
          json: {
            project,
            title: active.title,
            csrf,
            role: 'operator',
            stage: 'testing',
            expires: Date.now() + 300_000,
            tickets: [],
            pages: [],
            admin: {
              landingOrigin,
              projects: registry.projects,
              clients: publicClients(roster),
              clientVersion: roster.version,
              endsAt: Math.floor(Date.now() / 1000) + (closed ? -1 : 86400),
            },
          },
        });
      }
      assert.equal(request.method(), 'POST');
      assert.ok(request.headers()['x-qa-csrf'] === csrf);
      if (url.pathname === '/api/configure') {
        const result = configure(registry, body.config, project);
        registry = result.registry;
        return route.fulfill({ json: { project: result.site.id } });
      }
      if (url.pathname === '/api/clients') {
        assert.equal(body.version, roster.version);
        assert.ok(body.action === 'revoke' || (active.enabled && !closed));
        const { action, alias, id, days } = body;
        const result = changeClient({ pk: roster.pk, roster, action, alias, id, days });
        rosters.set(project, result.roster);
        issued = result.code;
        return route.fulfill({ json: { code: issued, id: result.id, expires: result.member.ttl } });
      }
      throw new Error('Unexpected request');
    } catch {
      errors.push('unexpected request or invalid fixture operation');
      return route.abort();
    }
  });

  const page = await context.newPage();
  page.on('pageerror', () => errors.push('page error'));
  page.on('dialog', async (dialog) => {
    confirmations++;
    await dialog.accept();
  });
  const panel = page.locator('#admin');
  const button = (name) => panel.getByRole('button', { name, exact: true });
  const click = (name) => button(name).click();
  const field = (name) => panel.locator('[name="' + name + '"]');
  const fits = async () => {
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      'Horizontal overflow at ' + width + 'px',
    );
  };
  const code = panel.locator('code');
  const checkCode = async () => {
    await code.waitFor();
    assert.ok(issued && (await code.textContent()) === issued);
    assert.ok(!page.url().includes(issued));
    assert.ok(await page.evaluate(() => !localStorage.length && !sessionStorage.length));
    await fits();
  };
  const checkBlocked = async () => {
    await button('Crear acceso').waitFor();
    assert.ok(await button('Crear acceso').isDisabled());
    assert.equal(await button('Renovar').count(), 0);
  };

  await page.goto(origin + '/board?project=' + site.id);
  await click('Configuración');
  await fits();
  const href = landingOrigin + '/?draftDomain=sitio.example&qa=send';
  assert.equal(await panel.locator('a').getAttribute('href'), href);
  await click('Copiar enlace');
  assert.equal(await page.evaluate(() => window.copiedLength), href.length);
  for (const name of ['path', 'pageId', 'controlId']) assert.ok(!(await field(name).isEditable()));
  await click('+ Agregar control');
  await field('controlId').last().fill('hero');
  await field('controlLabel').last().fill('Título');
  await click('Guardar página');
  await panel.getByText('Configuración guardada.').waitFor();
  assert.equal(registry.projects[0].pages[0].controls.length, 2);
  await click('+ Agregar página');
  await field('pageTitle').fill('Catálogo');
  await field('pageId').fill('catalogo');
  await field('path').fill('/productos/login');
  await click('Guardar página');
  assert.equal(registry.projects[0].pages.length, 1);
  assert.ok(await field('path').evaluate((node) => !node.validity.valid));
  await field('path').fill('/productos/catalogo');
  await click('Guardar página');
  await panel.getByText('Configuración guardada.').waitFor();
  assert.deepEqual(registry.projects[0].pages[1].controls, []);
  assert.equal(
    await panel.locator('a').getAttribute('href'),
    landingOrigin + '/productos/catalogo' + href.slice(href.indexOf('?')),
  );
  await fits();

  await click('Clientes');
  await field('alias').fill('cliente-1234567');
  await click('Crear acceso');
  assert.equal(rosterOf(site.id).version, 0);
  await field('alias').fill('cliente-02');
  await field('days').fill('15');
  await click('Crear acceso');
  assert.ok(await field('days').evaluate((node) => !node.validity.valid));
  await field('days').fill('3');
  await click('Crear acceso');
  await checkCode();
  await click('Copiar código');
  assert.equal(await page.evaluate(() => window.copiedLength), 44);
  await click('Ocultar código');
  assert.equal(await code.count(), 0);
  await click('Configuración');
  await click('Pausar sitio');
  await button('Habilitar sitio').waitFor();
  assert.equal(await panel.locator('a').count(), 0);
  await click('Clientes');
  await checkBlocked();
  assert.ok(await button('Revocar').isVisible());
  await click('Configuración');
  await click('Habilitar sitio');
  await button('Pausar sitio').waitFor();
  await click('Clientes');
  const before = issued;
  await click('Renovar');
  await checkCode();
  assert.ok(issued !== before);
  await click('Revocar');
  await panel.getByText('Revocado', { exact: true }).waitFor();
  assert.equal(await code.count(), 0);
  assert.ok(confirmations >= 3);
  assert.equal(rosterOf(site.id).version, 3);

  await click('+ Agregar sitio');
  await fits();
  await field('title').fill('Otro sitio de prueba');
  await field('domain').fill('segundo.example');
  await click('Crear proyecto');
  await page.waitForURL((url) => url.searchParams.get('project')?.startsWith('site-'));
  await click('Clientes');
  assert.equal(registry.projects.length, 2);
  assert.equal(await panel.getByText('cliente-02', { exact: true }).count(), 0);
  closed = true;
  await panel.getByLabel('Cambiar de proyecto').selectOption(site.id);
  await page.waitForURL((url) => url.searchParams.get('project') === site.id);
  await click('Clientes');
  await checkBlocked();
  await fits();
  assert.deepEqual(errors, []);
}

const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const width of [1440, 740, 390, 320]) {
    const context = await browser.newContext({
      viewport: { width, height: 860 },
      hasTouch: width < 600,
      isMobile: width < 600,
      serviceWorkers: 'block',
      locale: 'es-MX',
      reducedMotion: 'reduce',
    });
    context.setDefaultTimeout(10_000);
    try {
      await exercise(context, width);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
