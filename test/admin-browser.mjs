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
  let portal = 'true';
  const linked = new Set();
  const recipient = 'qa+fixture@example.invalid';
  let portalRequests = 0;
  let portalInvitations = 0;
  const sending = Promise.withResolvers();
  let removalWarnings = 0;
  let expired = false;
  const pendingLink = Promise.withResolvers();
  const hasRecipient = (text) => text.includes(recipient) || text.includes(encodeURIComponent(recipient));
  const rosterOf = (id) =>
    rosters.get(id) || { pk: 'PROJECT#fixture#' + id, sk: 'ROSTER', version: 0, clients: [] };

  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(text) {
          window.copiedLength = text.length;
          window.copiedPortal = text === location.origin + '/portal';
        },
      },
    });
  });
  await context.route('**/*', async (route) => {
    try {
      const request = route.request();
      assert.ok(!hasRecipient(request.url()));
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
              portal,
              invitations: true,
              clients: publicClients(roster).map((row) => ({
                ...row,
                ...(linked.has(row.id) && { portalLinked: true }),
                ...(expired && { expires: 1 }),
              })),
              clientVersion: roster.version,
              endsAt: Math.floor(Date.now() / 1000) + (closed ? -1 : 86400),
            },
          },
        });
      }
      assert.equal(request.method(), 'POST');
      assert.ok(request.headers()['x-qa-csrf'] === csrf);
      if (url.pathname === '/api/portal-invite') {
        const row = roster.clients.find((r) => r.id === body.id);
        assert.ok(
          portal === true && active.enabled && row?.active && linked.has(row.id) && !closed && !expired,
        );
        assert.deepEqual(body, { project, version: roster.version, id: row.id, email: recipient });
        portalInvitations++;
        if (portalInvitations === 1) return route.fulfill({ status: 409, json: { error: recipient } });
        if (portalInvitations === 2) return route.fulfill({ status: 502, json: { error: recipient } });
        if (portalInvitations === 3) return route.fulfill({ status: 429, json: { error: recipient } });
        await sending.promise;
        return route.fulfill({ json: { ok: true } });
      }
      if (url.pathname === '/api/portal-link') {
        const row = roster.clients.find((r) => r.id === body.id);
        assert.ok(portal === true && row);
        const action = linked.has(row.id) ? 'unlink' : 'link';
        assert.deepEqual(body, {
          project,
          version: roster.version,
          action,
          id: row.id,
          ...(action === 'link' && { email: recipient }),
        });
        portalRequests++;
        if (action === 'link') {
          assert.ok(active.enabled && row.active && !closed && !expired);
          if (portalRequests === 1) return route.fulfill({ status: 409, json: { error: recipient } });
          if (portalRequests === 2) await pendingLink.promise;
          linked.add(row.id);
        } else {
          linked.delete(row.id);
        }
        roster.version++;
        return route.fulfill({ json: { ok: true } });
      }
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
        linked.delete(result.id);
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
  page.on('console', (event) => {
    if (hasRecipient(event.text())) errors.push('Recipient in console');
  });
  page.on('dialog', async (dialog) => {
    confirmations++;
    if (dialog.message().includes('desvinculará el correo del portal')) removalWarnings++;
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
    assert.equal(await button('Invitar al portal').count(), 0);
    assert.equal(await button('Vincular correo').count(), 0);
  };
  const dialog = panel.getByRole('dialog');
  const email = dialog.getByLabel('Correo del cliente');
  const repeat = dialog.getByLabel('Repite el correo');
  const grant = dialog.getByRole('checkbox', { name: /historial de cliente-02/ });
  const verifyPrivacy = async () => {
    assert.ok(!hasRecipient(page.url()));
    assert.ok(
      await page.evaluate(
        (value) =>
          !document.body.textContent.includes(value) &&
          !Array.from(document.querySelectorAll('input')).some((input) => input.value.includes(value)) &&
          !localStorage.length &&
          !sessionStorage.length,
        recipient,
      ),
    );
  };
  const prepareLink = async () => {
    await click('Vincular correo');
    await email.fill(recipient);
    await repeat.fill(recipient);
    await grant.check();
  };
  const checkLinked = async () => {
    await button('Desvincular correo').waitFor();
    assert.equal(await button('Vincular correo').count(), 0);
    assert.ok(await panel.getByText('Correo vinculado', { exact: true }).isVisible());
    await verifyPrivacy();
    await fits();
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
  assert.equal(await button('Vincular correo').count(), 0);
  assert.equal(await panel.locator('a').count(), 0);
  portal = true;
  expired = true;
  const reload = () => page.getByRole('button', { name: 'Actualizar', exact: true }).click();
  await reload();
  await panel.getByText('Vencido', { exact: true }).waitFor();
  assert.equal(await button('Vincular correo').count(), 0);
  expired = false;
  closed = true;
  await reload();
  await panel.getByText(/Terminó el plazo/).waitFor();
  await checkBlocked();
  closed = false;
  await reload();
  await button('Vincular correo').waitFor();
  assert.equal(await button('Invitar al portal').count(), 0);
  assert.equal(await panel.locator('a').getAttribute('href'), origin + '/portal');
  await click('Copiar enlace del portal');
  assert.ok(await page.evaluate(() => window.copiedPortal));
  await click('Vincular correo');
  await email.fill('invalid..mail@example.invalid');
  await repeat.fill('invalid..mail@example.invalid');
  await grant.check();
  await click('Confirmar vínculo');
  assert.ok(await email.evaluate((input) => !input.validity.valid));
  const dismissed = await repeat.elementHandle();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await dismissed.evaluate((input) => !input.value));
  await prepareLink();
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  assert.ok(
    await dialog.evaluate(
      (el) =>
        el.querySelector('form').getBoundingClientRect().top -
          el.querySelector('h2').getBoundingClientRect().bottom <
        48,
    ),
    'The dialog should fit the form instead of stretching to fill the screen',
  );
  await fits();
  await repeat.fill('otra@example.invalid');
  assert.ok(!(await grant.isChecked()));
  await grant.check();
  await click('Confirmar vínculo');
  assert.ok(await repeat.evaluate((input) => !input.validity.valid));
  await repeat.fill(recipient);
  await click('Confirmar vínculo');
  assert.ok(await grant.evaluate((input) => !input.validity.valid));
  const cancelled = await email.elementHandle();
  await click('Cancelar');
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await cancelled.evaluate((input) => !input.value));
  assert.equal(portalRequests, 0);
  await verifyPrivacy();
  await prepareLink();
  await click('Confirmar vínculo');
  await panel.getByText(/No se pudo cambiar el vínculo/).waitFor();
  await verifyPrivacy();
  await prepareLink();
  const submitted = await repeat.elementHandle();
  try {
    await click('Confirmar vínculo');
    await dialog.getByText('Guardando el acceso al portal…').waitFor();
    assert.ok(await submitted.evaluate((input) => !input.value));
    assert.equal(await button('Confirmar vínculo').count(), 0);
    await verifyPrivacy();
  } finally {
    pendingLink.resolve();
  }
  await checkLinked();
  assert.equal(portalRequests, 2);
  assert.ok(await button('Invitar por correo').isVisible());
  const linkedEmail = dialog.getByLabel('Correo vinculado');
  const reviewInvitation = async () => {
    await click('Invitar al portal');
    assert.equal(await linkedEmail.inputValue(), '');
    assert.equal(await dialog.locator('select').count(), 0);
    await linkedEmail.fill(recipient);
    await click('Revisar invitación');
    await dialog.getByText(recipient, { exact: true }).waitFor();
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await fits();
  };
  await reviewInvitation();
  await click('Editar');
  await linkedEmail.fill('invalid..mail@example.invalid');
  await click('Revisar invitación');
  assert.ok(await linkedEmail.evaluate((el) => !el.validity.valid));
  await click('Cancelar');
  await dialog.waitFor({ state: 'detached' });
  await reviewInvitation();
  const previous = await linkedEmail.elementHandle();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await previous.evaluate((el) => !el.value));
  assert.equal(portalInvitations, 0);
  await verifyPrivacy();
  for (const message of [
    /Comprueba que el correo sea el vinculado/,
    /espera al menos diez minutos/,
    /Se alcanzó el límite/,
  ]) {
    await reviewInvitation();
    await click('Confirmar envío al portal');
    await dialog.getByText(message).waitFor();
    await verifyPrivacy();
    await click('Cerrar');
    await dialog.waitFor({ state: 'detached' });
  }
  await reviewInvitation();
  const entered = await linkedEmail.elementHandle();
  try {
    await click('Confirmar envío al portal');
    await dialog.getByText('Enviando invitación…').waitFor();
    assert.ok(await entered.evaluate((el) => !el.value));
    assert.equal(await button('Confirmar envío al portal').count(), 0);
    await verifyPrivacy();
  } finally {
    sending.resolve();
  }
  await dialog.getByText('Invitación al portal enviada').waitFor();
  assert.equal(portalInvitations, 4);
  await verifyPrivacy();
  await click('Cerrar');
  await dialog.waitFor({ state: 'detached' });
  await checkLinked();
  expired = true;
  await reload();
  await panel.getByText('Vencido', { exact: true }).waitFor();
  assert.equal(await button('Invitar al portal').count(), 0);
  expired = false;
  portal = false;
  await reload();
  await button('Desvincular correo').waitFor({ state: 'detached' });
  assert.equal(await button('Invitar al portal').count(), 0);
  portal = true;
  await reload();
  await button('Invitar al portal').waitFor();
  await click('Configuración');
  await click('Pausar sitio');
  await button('Habilitar sitio').waitFor();
  assert.equal(await panel.locator('a').count(), 0);
  await click('Clientes');
  await checkBlocked();
  await checkLinked();
  await click('Desvincular correo');
  await click('Cancelar');
  await dialog.waitFor({ state: 'detached' });
  assert.equal(portalRequests, 2);
  await click('Desvincular correo');
  await click('Confirmar desvinculación');
  await panel.getByText('Correo desvinculado de cliente-02.').waitFor();
  assert.equal(portalRequests, 3);
  await checkBlocked();
  assert.ok(await button('Revocar').isVisible());
  await click('Configuración');
  await click('Habilitar sitio');
  await button('Pausar sitio').waitFor();
  await click('Clientes');
  await prepareLink();
  await click('Confirmar vínculo');
  await checkLinked();
  const before = issued;
  await click('Renovar');
  await checkCode();
  assert.ok(issued !== before);
  assert.equal(removalWarnings, 1);
  await click('Ocultar código');
  await prepareLink();
  await click('Confirmar vínculo');
  await checkLinked();
  await click('Revocar');
  await panel.getByText('Revocado', { exact: true }).waitFor();
  assert.equal(await code.count(), 0);
  assert.ok(confirmations >= 3);
  assert.equal(rosterOf(site.id).version, 7);
  assert.equal(removalWarnings, 2);
  assert.equal(portalRequests, 5);
  assert.equal(await button('Vincular correo').count(), 0);
  assert.equal(await button('Desvincular correo').count(), 0);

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
  closed = false;
  await click('Conectar aplicación');
  await fits();
  const catalog = panel.getByLabel('Catálogo de la aplicación');
  await catalog.fill('{}');
  await click('Registrar en pausa');
  assert.equal(registry.projects.length, 2);
  await catalog.fill(
    JSON.stringify({
      id: 'example-app',
      domain: 'test.example.test',
      title: 'App de prueba',
      pages: [{ id: 'home', title: 'Inicio', path: '/', controls: [] }],
    }),
  );
  await click('Registrar en pausa');
  await page.waitForURL((url) => url.searchParams.get('project') === 'example-app');
  await click('Configuración');
  assert.equal(registry.projects.at(-1).enabled, false);
  await click('Habilitar sitio');
  await panel.getByRole('link', { name: 'https://test.example.test/?qa=send', exact: true }).waitFor();
  await fits();
  assert.deepEqual(errors, []);
}

const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const width of [1440, 740, 390, 320]) {
    const context = await browser.newContext({
      viewport: { width, height: width === 320 ? 568 : 860 },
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
