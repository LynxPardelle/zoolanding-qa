// Browser-only test. All routes are intercepted, including the simulated mail endpoint.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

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

async function exercise(context, width) {
  const now = Math.floor(Date.now() / 1000);
  const site = {
    id: 'demo',
    title: 'Sitio de prueba',
    domain: 'sitio.example',
    enabled: true,
    version: 1,
    pages: [
      { id: 'home', title: 'Inicio', path: '/', controls: [] },
      { id: 'shop', title: 'Catálogo de productos', path: '/catalogo', controls: [] },
    ],
  };
  const admin = {
    projects: [site],
    clientVersion: 3,
    landingOrigin: 'https://preview.example.invalid',
    endsAt: now + 7 * 86400,
    clients: [
      { id: 'live', alias: 'cliente-01', active: true, expires: now + 3600 },
      { id: 'revoked', alias: 'cliente-02', active: false, expires: now + 3600 },
      { id: 'expired', alias: 'cliente-03', active: true, expires: now - 30 },
      { id: 'ending', alias: 'cliente-05', active: true, expires: now + 55 },
    ],
  };
  const recipient = 'synthetic-recipient-invitation-test-12345@example.invalid';
  const code = randomBytes(22).toString('hex');
  const errors = [];
  const sends = [];
  let response = 200;
  const blocked = Promise.withResolvers();
  const requested = Promise.withResolvers();
  const containsPrivate = (value) =>
    [recipient, encodeURIComponent(recipient), code].some((v) => value.includes(v));
  await context.route('**/*', async (route) => {
    try {
      const req = route.request();
      const url = new URL(req.url());
      assert.equal(url.origin, origin);
      assert.ok(!containsPrivate(url.href));
      if (assets.has(url.pathname)) return route.fulfill(assets.get(url.pathname));
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
      if (url.pathname === '/api/state') {
        assert.equal(req.method(), 'GET');
        return route.fulfill({
          json: {
            role: 'operator',
            stage: 'testing',
            csrf: 'synthetic',
            project: site.id,
            title: site.title,
            expires: Date.now() + 300_000,
            tickets: [],
            pages: [],
            admin,
          },
        });
      }
      assert.equal(req.method(), 'POST');
      assert.equal(req.headers()['x-qa-csrf'], 'synthetic');
      assert.equal(url.search, '');
      const body = req.postDataJSON();
      assert.equal(body.project, site.id);
      assert.equal(body.version, admin.clientVersion);
      if (url.pathname === '/api/clients') {
        assert.deepEqual(Object.keys(body).sort(), ['action', 'alias', 'days', 'project', 'version']);
        assert.equal(body.action, 'create');
        assert.equal(body.alias, 'cliente-04');
        const row = { id: 'new', alias: body.alias, active: true, expires: now + body.days * 86400 };
        admin.clients.push(row);
        admin.clientVersion++;
        return route.fulfill({ json: { id: row.id, expires: row.expires, code } });
      }
      assert.equal(url.pathname, '/api/invite');
      assert.deepEqual(Object.keys(body).sort(), ['email', 'id', 'page', 'project', 'version']);
      assert.ok(body.email === recipient);
      const row = admin.clients.find((r) => r.id === body.id);
      assert.ok(admin.invitations === true && site.enabled && row.active && now < row.expires);
      assert.ok(site.pages.some((p) => p.id === body.page));
      sends.push([row.id, body.page]);
      requested.resolve();
      await blocked.promise;
      return route.fulfill({
        status: response,
        json:
          response === 200 ? { ok: true, expires: Math.min(now + 86400, row.expires) } : { error: recipient },
      });
    } catch {
      errors.push('Unexpected route or body');
      requested.resolve();
      return route.abort();
    }
  });
  const page = await context.newPage();
  page.on('console', (event) => {
    if (containsPrivate(event.text())) errors.push('Unredacted console');
  });
  page.on('pageerror', () => errors.push('Page error'));
  const panel = page.locator('#admin');
  const dialog = panel.getByRole('dialog');
  const button = (name, parent = panel) => parent.getByRole('button', { name, exact: true });
  const click = (name, parent) => button(name, parent).click();
  const invite = 'Invitar por correo';
  const email = dialog.getByLabel('Correo del destinatario');
  const destination = dialog.getByLabel('Página inicial');
  const open = async () => {
    await page.goto(origin + '/board?project=demo');
    await click('Clientes');
    await button('Crear acceso').waitFor();
  };
  const fits = async () => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.ok(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      'Dialog overflow at ' + width,
    );
  };
  const cleared = async (input) => {
    assert.ok(await input.evaluate((node) => !node.value));
    assert.ok(!containsPrivate(page.url()));
    assert.ok(
      await page.evaluate(
        (address) =>
          !document.body.textContent.includes(address) &&
          !Array.from(document.querySelectorAll('input')).some((i) => i.value.includes(address)) &&
          !sessionStorage.length &&
          !localStorage.length,
        recipient,
      ),
    );
  };
  await open();
  assert.equal(await button(invite).count(), 0);
  if (width === 1440) {
    admin.invitations = 'true';
    await open();
    assert.equal(await button(invite).count(), 0);
    admin.invitations = true;
    site.enabled = false;
    await open();
    assert.equal(await button(invite).count(), 0);
    site.enabled = true;
    admin.endsAt = now - 1;
    await open();
    assert.equal(await button(invite).count(), 0);
    admin.endsAt = now + 7 * 86400;
  }
  admin.invitations = true;
  await open();
  assert.equal(await button(invite).count(), 1);
  await click(invite);
  await fits();
  await email.fill('sin-dominio');
  await click('Revisar invitación');
  assert.equal(await button('Confirmar envío').count(), 0);
  await email.fill('invalid..mail@example.invalid');
  await click('Revisar invitación');
  assert.equal(await button('Confirmar envío').count(), 0);
  await email.fill(recipient);
  const cancelled = await email.elementHandle();
  await click('Cancelar');
  await dialog.waitFor({ state: 'detached' });
  await cleared(cancelled);

  await panel.getByLabel('Alias del cliente').fill('cliente-04');
  await click('Crear acceso');
  const once = panel.locator('.ad-once');
  await button(invite, once).waitFor();
  assert.equal(await button(invite, panel.locator('.ad-client')).count(), 2);
  await click(invite, once);
  assert.equal(await destination.inputValue(), 'home');
  await destination.selectOption('shop');
  await email.fill(recipient);
  await click('Revisar invitación');
  await fits();
  assert.ok((await dialog.locator('.ad-invitation-review').textContent()).includes(recipient));
  await dialog
    .getByText('Catálogo de productos · /catalogo', { exact: true })
    .filter({ visible: true })
    .waitFor();
  assert.ok(!(await email.isEditable()));
  assert.ok(await destination.isDisabled());
  await click('Editar', dialog);
  assert.ok(await email.isEditable());
  await click('Revisar invitación');
  const submitted = await email.elementHandle();
  assert.equal(sends.length, 0);
  try {
    await click('Confirmar envío');
    await dialog.getByText('Enviando invitación…').waitFor();
    await requested.promise;
    await cleared(submitted);
    assert.equal(await button('Confirmar envío').count(), 0);
    assert.deepEqual(sends, [['new', 'shop']]);
  } finally {
    blocked.resolve();
  }
  await dialog.getByText('Invitación enviada').waitFor();
  await dialog.getByText(/cliente-04.*vence el .*CT/).waitFor();
  await cleared(submitted);
  await click('Cerrar', dialog);
  assert.ok((await once.locator('code').textContent()) === code);
  await click('Ocultar código');
  const row = panel.locator('.ad-client').filter({ hasText: 'cliente-01' });
  response = 409;
  await click(invite, row);
  assert.ok(!(await email.inputValue()));
  await email.fill(recipient);
  const failed = await email.elementHandle();
  await click('Revisar invitación');
  await click('Confirmar envío');
  await dialog.getByText('Envío sin confirmar').waitFor();
  await cleared(failed);
  await click('Cerrar', dialog);
  response = 200;
  await click(invite, row);
  await email.fill(recipient);
  await click('Revisar invitación');
  await click('Confirmar envío');
  await dialog.getByText(/cliente-01.*vence el .*CT/).waitFor();
  assert.deepEqual(sends, [
    ['new', 'shop'],
    ['live', 'home'],
    ['live', 'home'],
  ]);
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
      reducedMotion: 'reduce',
      locale: 'es-MX',
      serviceWorkers: 'block',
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
