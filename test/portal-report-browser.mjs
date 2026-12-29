// The launcher shares only route hints. Every HTTP request terminates inside this synthetic harness.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
const origin = 'https://qa.example.test';
const project = 'amber';
const pin = { pinX: 1200, pinY: 3125, pinWidth: 226, pinHeight: 56 };
const expected = 'Usar un título más breve.';
const ticket = 'QA-001';

async function exercise(width) {
  const mobile = width < 600;
  const page = await browser.newPage({
    viewport: { width, height: width === 320 ? 568 : 860 },
    hasTouch: mobile,
    isMobile: mobile,
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(12000);
  if (width === 320)
    await page.addInitScript(() => {
      Object.defineProperty(window, 'BroadcastChannel', { value: undefined });
    });
  if (width === 1440)
    await page.addInitScript(() => {
      window.notices = [];
      const listener = new BroadcastChannel('qa-portal-session');
      listener.onmessage = (e) => window.notices.push(e.data);
    });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const csrf = crypto.randomUUID();
  const standalone = crypto.randomUUID();
  const round = {
    id: 1,
    name: 'Portada',
    release: 'v1',
    phase: 'open',
    openedAt: new Date().toISOString(),
  };
  const base = {
    stage: 'testing',
    project,
    role: 'reporter',
    expires: Date.now() + 1800000,
    screenshots: true,
    title: 'Estudio Ámbar',
    reviewSite: { origin: 'https://review.example.test', domain: 'amber.example.test' },
    pages: [
      {
        id: 'home',
        path: '/inicio',
        title: 'Inicio',
        targets: [
          { id: 'page', kind: 'Página', label: 'Toda la página' },
          { id: 'title', kind: 'Texto', label: 'Título principal' },
        ],
      },
    ],
    rounds: { items: [round], version: 1, manage: false },
  };
  const actions = [];
  const writes = [];
  const tickets = [];
  let choice = false,
    denied = 0;
  await page.route(/^https?:/, async (route) => {
    try {
      const req = route.request(),
        url = new URL(req.url());
      assert.equal(url.origin, origin);
      const path = url.pathname;
      if (path === '/favicon.ico') return route.fulfill({ status: 204 });
      const file = path === '/report' ? 'index.html' : path.slice(1);
      if (/^[a-z-]+\.(html|css|js)$/.test(file)) {
        const type = { html: 'html', js: 'javascript', css: 'css' }[file.split('.')[1]];
        return route.fulfill({
          contentType: 'text/' + type + '; charset=utf-8',
          body: readFileSync(new URL('../web/' + file, import.meta.url), 'utf8').replace(
            '__QA_STAGE__',
            'testing',
          ),
          headers: {
            'Content-Security-Policy':
              "default-src 'none'; script-src 'self'; style-src 'self'; img-src data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'",
          },
        });
      }
      const headers = req.headers();
      const json = (data, status = 200) => route.fulfill({ json: data, status });
      assert.equal(headers.referer, undefined);
      if (req.method() === 'GET') {
        assert.equal(url.search, '?project=' + project);
        if (path === '/api/state') {
          if (headers['x-qa-entry'] === 'landing') {
            actions.push('entry');
            return json({ portalEntry: true, choice });
          }
          actions.push('standalone');
          return json({ ...base, title: 'Acceso individual', tickets: [], csrf: standalone });
        }
        assert.equal(path, '/api/portal-state');
        actions.push('portal');
        if (denied) return json({ error: 'Acceso finalizado.' }, denied);
        return json({ ...base, csrf, tickets });
      }
      assert.equal(req.method(), 'POST');
      assert.equal(url.search, '');
      assert.equal(headers.origin, origin);
      assert.equal(headers['content-type'], 'application/json');
      const body = req.postDataJSON();
      assert.equal(headers['x-qa-csrf'], csrf);
      if (path === '/api/portal-logout') {
        actions.push('logout');
        assert.deepEqual(body, {});
        return json({ ok: true });
      }
      assert.equal(path, '/api/portal-report');
      const key = headers['idempotency-key'];
      assert.match(key, /^[a-f0-9-]{36}$/i);
      writes.push({ key, body });
      // Simulate a lost response after commit. Retrying cannot create a second report.
      if (writes.length === 1) {
        tickets.push({
          ...body,
          id: ticket,
          revision: 1,
          status: 'new',
          updatedAt: new Date().toISOString(),
        });
        return json({ error: 'Respuesta interrumpida.' }, 503);
      }
      assert.deepEqual(writes[1], writes[0]);
      return json({ id: ticket, status: 'new' });
    } catch (e) {
      errors.push(e.message);
      return route.abort();
    }
  });
  const byButton = (name) => page.getByRole('button', { name, exact: true });
  const link = (name) => page.getByRole('link', { name, exact: true });
  const click = (name) => byButton(name).click();
  const url = (target, point = {}) =>
    origin + '/report?' + new URLSearchParams({ project, page: 'home', target, width, ...point });
  const checkScreen = async () => {
    assert.equal(await page.locator('#access').isVisible(), false);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    assert.ok(!page.url().includes(csrf));
    assert.deepEqual(errors, []);
  };
  const form = async (target) => {
    await page.locator('#capture').waitFor();
    assert.equal(await page.inputValue('#page'), 'home');
    assert.equal(await page.inputValue('#target'), target);
    await checkScreen();
  };
  const back = async () => {
    await link('Mis proyectos').waitFor();
    assert.equal(new URL(await link('Mis proyectos').getAttribute('href'), origin).href, origin + '/portal');
  };
  try {
    await page.goto(url('title', pin));
    await form('title');
    await back();
    assert.deepEqual(actions.splice(0), ['entry', 'portal']);
    assert.equal(new URL(page.url()).hash, '#portal');
    assert.ok(await page.locator('#capture .qa-pin').isVisible());
    await page.fill('[name=expected]', expected);
    await click('Revisar reporte →');
    assert.ok(await page.locator('#confirm .qa-pin').isVisible());
    assert.equal(writes.length, 0);
    await checkScreen();
    await click('Enviar reporte');
    await page.getByText('Respuesta interrumpida.', { exact: true }).waitFor();
    assert.deepEqual(writes[0].body, {
      project,
      page: 'home',
      target: 'title',
      width,
      ...pin,
      expected,
      actual: '',
      roundId: 1,
      kind: 'change',
      impact: 'medium',
    });
    await byButton('Enviar reporte').evaluate((b) => {
      b.click();
      b.click();
    });
    await link('Ver en mis proyectos').waitFor();
    await page.locator('#loading').waitFor({ state: 'hidden' });
    if (width === 1440) {
      await page.waitForFunction(() => window.notices.includes('reported'));
      assert.deepEqual(await page.evaluate(() => window.notices), ['reported']);
    }
    assert.equal(
      new URL(await link('Ver en mis proyectos').getAttribute('href'), origin).href,
      origin + '/portal#project=' + project + '&ticket=' + ticket,
    );
    assert.ok((await page.locator('#receipt').innerText()).includes(ticket));
    assert.equal(writes.length, 2);
    assert.equal(new URL(page.url()).searchParams.has('pinX'), false);
    assert.ok(!actions.includes('standalone'));
    await checkScreen();

    // Direct entry starts with a whole-page report, without probing any other session.
    actions.length = 0;
    await page.goto(url('page') + '#portal');
    await form('page');
    assert.deepEqual(actions.splice(0), ['portal']);
    assert.equal(await page.locator('#capture .qa-pin').count(), 0);
    await click('Salir');
    await page.locator('#capture').waitFor({ state: 'hidden' });
    await back();
    assert.deepEqual(actions.splice(0), ['logout']);
    await checkScreen();

    choice = true;
    await page.goto(url('title', pin));
    await byButton('Continuar con mi portal').waitFor();
    await checkScreen();
    assert.deepEqual(actions.splice(0), ['entry']);
    await click('Continuar con mi portal');
    await form('title');
    assert.deepEqual(actions.splice(0), ['portal']);
    assert.equal(new URL(page.url()).hash, '#portal');
    denied = 403;
    await page.reload();
    await byButton('Usar acceso del proyecto').waitFor();
    await back();
    assert.deepEqual(actions.splice(0), ['portal']);
    assert.ok(!(await page.locator('body').innerText()).includes(expected));
    await checkScreen();
    denied = 401;
    await page.goto(url('page') + '#portal');
    await byButton('Usar acceso del proyecto').waitFor();
    await back();
    assert.deepEqual(actions.splice(0), ['portal']);
    await checkScreen();

    denied = 0;
    await page.goto(url('title'));
    await click('Usar acceso del proyecto');
    await form('title');
    assert.deepEqual(actions.splice(0), ['entry', 'standalone']);
    assert.ok((await page.locator('#context').innerText()).includes('Acceso individual'));
    assert.equal(writes.length, 2);
    console.log(engine.name(), width, 'portal report OK');
  } finally {
    await page.close();
    assert.deepEqual(errors, []);
  }
}
try {
  for (const width of [1440, 390, 320]) await exercise(width);
} finally {
  await browser.close();
}
