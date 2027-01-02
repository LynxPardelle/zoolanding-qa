// Fully intercepted HTTP and clipboard. Do not start a server or connect an account.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
const origin = 'https://qa.example.test';
const home = origin + '/assistants';
const site = 'estudio';
const target = home + '#project=' + site + '&ticket=QA-007&revision=3&status=';
const access = origin + '/oauth/authorize?response_type=code&state=sample';
const original = new URL(access).search.slice(1);
const destination = 'https://client.example.test/return';
const callback = destination + '?state=sample';
const headers = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy':
    "default-src 'none'; script-src 'self'; img-src data: blob:; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
async function exercise(width) {
  const context = await browser.newContext({
    viewport: { width, height: 860 },
    isMobile: width < 600,
    hasTouch: width < 600,
    serviceWorkers: 'block',
  });
  context.setDefaultTimeout(10000);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.name));
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.copied = text;
        },
      },
    });
  });
  const csrf = crypto.randomUUID(),
    expires = Date.now() + 600000;
  const connections = [
    { provider: 'Claude', version: crypto.randomUUID(), canWrite: true, canExecute: true, expires },
    { provider: 'Gemini', version: crypto.randomUUID(), canWrite: false, expires },
  ];
  const info = {
    provider: 'ChatGPT',
    canWrite: true,
    redirect: destination,
    offline: true,
    version: '',
    expires,
    replaces: true,
  };
  const ticket = {
    id: 'QA-007',
    revision: 3,
    status: 'new',
    expected: 'Ajustar el título de la pantalla.',
    note: 'Nota interna',
    evidence: 'Ensayo privado',
    assignee: 'Equipo',
  };
  let sessionStatus = 401,
    updateStatus = 200,
    boardCsrf = csrf,
    wrongDestination = false;
  const changes = [],
    decisions = [],
    revoked = [],
    inspections = [],
    bounces = [];
  const reply = (route, json, status = 200) => route.fulfill({ status, json, headers });
  await context.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    try {
      if (url.origin !== origin) {
        assert.equal(url.origin + url.pathname, destination);
        assert.ok(req.isNavigationRequest());
        assert.ok(!req.headers().referer);
        bounces.push(url.searchParams.get('error') || 'allowed');
        return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Simulated callback</p>' });
      }
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
      if (
        ['/assistants', '/oauth/authorize', '/assistants.js', '/qa.css', '/assistants.css'].includes(
          url.pathname,
        )
      ) {
        const file = url.pathname.includes('.') ? url.pathname.slice(1) : 'assistants.html';
        const type = { html: 'text/html', js: 'text/javascript', css: 'text/css' }[file.split('.')[1]];
        return route.fulfill({
          headers,
          contentType: type + '; charset=utf-8',
          body: readFileSync(new URL('../web/' + file, import.meta.url)),
        });
      }
      if (url.pathname === '/board')
        return route.fulfill({ contentType: 'text/html', body: '<p>Tablero simulado</p>' });
      assert.ok(!req.headers().referer);
      if (req.method() === 'GET') {
        if (url.pathname === '/api/assistants') {
          assert.equal(url.search, '?project=zooberiah');
          return reply(route, { csrf, expires, connections }, sessionStatus);
        }
        assert.equal(url.pathname, '/api/state');
        assert.equal(url.search, '?project=' + site);
        return reply(route, { title: 'Estudio', admin: {}, tickets: [ticket], csrf: boardCsrf });
      }
      assert.equal(req.method(), 'POST');
      assert.equal(req.headers().origin, origin);
      assert.equal(req.headers()['x-qa-csrf'], csrf);
      const payload = req.postDataJSON();
      if (url.pathname === '/api/update') {
        assert.equal(payload.project, site);
        assert.equal(payload.id, ticket.id);
        assert.equal(payload.revision, ticket.revision);
        assert.equal(payload.assignee, ticket.assignee);
        assert.equal(payload.evidence, ticket.evidence);
        if (payload.status !== 'blocked') assert.equal(payload.note, ticket.note);
        changes.push(payload);
        return reply(route, { id: ticket.id, status: payload.status }, updateStatus);
      }
      assert.equal(payload.project, 'zooberiah');
      if (url.pathname === '/api/assistant-revoke') {
        const [first] = connections;
        assert.deepEqual(payload, { project: 'zooberiah', provider: first.provider, version: first.version });
        revoked.push(first.provider);
        connections.shift();
        return reply(route, { ok: true });
      }
      assert.equal(payload.request, original);
      if (url.pathname === '/api/assistant-inspect') {
        inspections.push(info.provider);
        return reply(route, info);
      }
      assert.equal(url.pathname, '/api/assistant-authorize');
      assert.equal(payload.version, info.version);
      decisions.push(payload.mode);
      const redirect = wrongDestination
        ? 'https://unexpected.example.test/'
        : callback + (payload.mode === 'deny' ? '&error=access_denied' : '&code=sample');
      return reply(route, { redirect });
    } catch (error) {
      errors.push(error.message);
      return reply(route, { error: 'Simulación fallida' }, 500);
    }
  });
  const idle = () => page.locator('body[aria-busy="false"]').waitFor({ state: 'attached' });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const open = async (url) => {
    const session = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/assistants');
    await page.goto(url);
    await session;
    await idle();
  };
  const fits = async () =>
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const cb = page.getByRole('checkbox');
  const alert = page.locator('#notice');
  const redirect = async (name) => {
    const returning = page.waitForURL(destination + '*');
    await button(name).click();
    await returning;
    assert.equal(await page.locator('p').innerText(), 'Simulated callback');
  };
  try {
    await open(home);
    const login = page.getByRole('link', { name: 'Abrir tablero en otra pestaña' });
    assert.equal(await login.getAttribute('rel'), 'noopener noreferrer');
    const popup = context.waitForEvent('page');
    await login.click();
    const board = await popup;
    await board.getByText('Tablero simulado').waitFor();
    assert.equal(await board.evaluate(() => window.opener === null), true);
    await board.close();
    sessionStatus = 200;
    await button('Ya inicié sesión').click();
    await idle();
    assert.equal(await page.locator('.endpoint code').textContent(), origin + '/team-tools');
    assert.match(await page.locator('#work').innerText(), /qa_get_work_context/);
    assert.match(await page.locator('#work').innerText(), /Consulta, gestión y registro de ejecuciones/);
    assert.deepEqual(await page.locator('.connect-grid h2').allTextContents(), [
      'Claude',
      'ChatGPT',
      'Gemini',
    ]);
    assert.equal(await page.locator('.connect-grid a[rel="noopener noreferrer"]').count(), 3);
    await fits();
    await button('Copiar dirección').click();
    await idle();
    assert.equal(await page.evaluate(() => window.copied), origin + '/team-tools');
    await button('Actualizar autorizaciones').click();
    await idle();
    for (const accept of [false, true]) {
      page.once('dialog', (d) => (accept ? d.accept() : d.dismiss()));
      await button('Revocar Claude').click();
      await idle();
      assert.equal(revoked.length, accept ? 1 : 0);
    }
    assert.equal(await button('Revocar Claude').count(), 0);
    assert.equal(await button('Revocar Gemini').count(), 1);
    assert.deepEqual([changes, decisions, inspections, bounces], [[], [], [], []]);

    // The request survives sign-in in the original tab without entering history or storage.
    sessionStatus = 401;
    await open(access);
    assert.equal(page.url(), home);
    assert.equal(inspections.length, 0);
    sessionStatus = 200;
    await button('Ya inicié sesión').click();
    await idle();
    assert.equal(await page.locator('#title').innerText(), 'Conectar ChatGPT');
    assert.match(await page.locator('#work').innerText(), /números de Issues y PR/);
    assert.match(await page.locator('#work').innerText(), /estado de despliegue que informe GitHub/);
    assert.equal(await page.locator('#work code').innerText(), destination);
    assert.equal(await cb.count(), 3);
    assert.ok(await cb.nth(1).isDisabled());
    assert.ok(await button('Autorizar consulta').isDisabled());
    await cb.first().check();
    assert.ok(!(await cb.nth(1).isChecked()));
    await cb.nth(1).check();
    await cb.first().uncheck();
    assert.ok(await cb.nth(1).isDisabled());
    assert.ok(!(await cb.nth(1).isChecked()));
    await cb.first().check();
    assert.ok(await button('Autorizar consulta y gestión').isDisabled());
    assert.equal(decisions.length, 0);
    await fits();
    await redirect('Cancelar');
    assert.deepEqual(decisions, ['deny']);
    assert.deepEqual(bounces, ['access_denied']);
    info.provider = 'Claude';
    info.replaces = false;
    await open(access);
    await cb.last().check();
    await redirect('Autorizar consulta');
    assert.deepEqual(decisions, ['deny', 'read']);
    info.provider = 'Gemini';
    await open(access);
    await cb.first().check();
    await cb.last().check();
    assert.equal(decisions.length, 2);
    await redirect('Autorizar consulta y gestión');
    assert.deepEqual(decisions, ['deny', 'read', 'manage']);
    assert.deepEqual(bounces, ['access_denied', 'allowed', 'allowed']);
    await open(access);
    await cb.first().check();
    await cb.nth(1).check();
    const executionLabel = 'Autorizar consulta, gestión y registro de ejecuciones';
    assert.ok(await button(executionLabel).isDisabled());
    await cb.last().check();
    await fits();
    await redirect(executionLabel);
    assert.deepEqual(decisions, ['deny', 'read', 'manage', 'execute']);
    info.provider = 'Gemini CLI';
    info.canWrite = false;
    wrongDestination = true;
    await open(access);
    assert.equal(await cb.count(), 1);
    assert.match(await page.locator('#work').textContent(), /equipo/);
    await cb.check();
    await button('Autorizar consulta').click();
    await idle();
    assert.equal(page.url(), home);
    assert.equal(bounces.length, 4);
    assert.ok(await alert.innerText());
    assert.equal(changes.length, 0);

    // An assistant opens a human review. No update is allowed on load.
    await open(target + 'doing');
    const apply = button('Confirmar cambio');
    assert.ok(await apply.isDisabled());
    assert.equal(
      await page.getByRole('link', { name: 'Abrir el reporte en el tablero' }).getAttribute('href'),
      '/board?project=estudio#ticket=QA-007',
    );
    assert.ok((await page.locator('#work').innerText()).includes(ticket.expected));
    assert.ok(!(await page.locator('#work').innerText()).includes(ticket.note));
    assert.equal(changes.length, 0);
    await fits();
    await cb.check();
    assert.equal(changes.length, 0);
    await apply.click();
    await idle();
    assert.equal(changes.length, 1);
    assert.equal(changes[0].status, 'doing');
    assert.equal(
      await page.getByRole('link', { name: 'Ver reporte actualizado' }).getAttribute('href'),
      '/board?project=estudio#ticket=QA-007',
    );
    assert.equal(await apply.count(), 0);
    assert.equal(await page.evaluate(() => sessionStorage.length + localStorage.length), 0);
    ticket.status = 'doing';
    updateStatus = 409;
    await open(home);
    await open(target + 'verify');
    await cb.check();
    await apply.click();
    await idle();
    assert.equal(changes.length, 2);
    assert.equal(changes[1].status, 'verify');
    ticket.revision++;
    await button('Volver a consultar').click();
    await idle();
    assert.equal(await apply.count(), 0);
    assert.match(await page.locator('#work').innerText(), /ya no/);
    ticket.revision--;
    boardCsrf = crypto.randomUUID();
    await page.reload();
    await idle();
    assert.equal(await apply.count(), 0);
    boardCsrf = csrf;
    ticket.clarifications = [{ question: '¿Qué opción prefieres?' }];
    await page.reload();
    await idle();
    assert.equal(await apply.count(), 0);
    delete ticket.clarifications;
    await open(home);
    await open(target + 'done');
    assert.equal(await apply.count(), 0);
    assert.match(await alert.innerText(), /no válida/);
    assert.equal(changes.length, 2);
    // Hash-only navigation must discard the previous proposal and its confirmation.
    updateStatus = 200;
    await open(target + 'blocked');
    const reason = page.locator('#reason');
    assert.equal(await reason.inputValue(), ticket.note);
    await reason.fill('   ');
    await cb.check();
    assert.ok(await apply.isDisabled());
    await reason.fill('Falta validar la selección.');
    assert.ok(await apply.isEnabled());
    await cb.uncheck();
    assert.ok(await apply.isDisabled());
    await fits();
    assert.equal(changes.length, 2);
    await cb.check();
    await apply.click();
    await idle();
    assert.equal(changes.length, 3);
    assert.equal(changes[2].status, 'blocked');
    assert.equal(changes[2].note, 'Falta validar la selección.');
    await open(home);
    sessionStatus = 403;
    await button('Actualizar autorizaciones').click();
    await idle();
    await login.waitFor();
    assert.equal(await button('Revocar Gemini').count(), 0);
    assert.deepEqual(errors, []);
    console.log(engine.name(), width, 'assistant consent and review passed');
  } catch (error) {
    console.error('Synthetic routing errors', errors);
    throw error;
  } finally {
    await context.close();
  }
}
try {
  for (const width of [1440, 390, 320]) await exercise(width);
} finally {
  await browser.close();
}
