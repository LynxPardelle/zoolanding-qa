// Private portal fixtures. No network requests leave this browser context.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';
const origin = 'https://qa.example.test';
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});

async function exercise(width) {
  const mobile = width < 600;
  const page = await browser.newPage({
    viewport: { width, height: 860 },
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const expires = Date.now() + 1800000;
  const csrf = crypto.randomUUID();
  const base = { id: 'QA-001', read: false, revision: 2, page: 'home', target: 'page', width: 390 };
  const recent = {
    ...base,
    updatedAt: '2026-05-22T15:12:00.000Z',
    status: 'blocked',
    waiting: true,
    expected: 'Cambio privado del taller',
    clarifications: [{ question: '¿Qué prefieres?' }],
  };
  const older = {
    ...base,
    updatedAt: '2026-05-21T14:45:00.000Z',
    status: 'awaiting',
    expected: 'Cambio privado del estudio',
    summary: 'Ajuste solicitado',
  };
  const history = Array.from({ length: 13 }, (_, idx) => ({
    ...base,
    id: 'QA-' + String(idx + 2).padStart(3, '0'),
    status: 'done',
    read: true,
    approved: true,
    updatedAt: '2026-05-19T13:00:00.000Z',
  }));
  const projects = [
    { id: 'studio', title: 'Estudio Azul', tickets: [older, ...history] },
    { id: 'workshop', title: 'Taller Sol', tickets: [recent] },
  ].map((p) => ({ ...p, expires, domain: p.id + '.example.test' }));
  let signedIn = true,
    partial = false,
    conflict = false,
    revoked = false,
    failedOpen = false,
    lag = false;
  const writes = [];
  await page.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    const json = (data, status = 200) => route.fulfill({ status, json: data });
    try {
      assert.equal(url.origin, origin);
      const file = url.pathname === '/portal' ? 'portal.html' : url.pathname.slice(1);
      if (file === 'favicon.ico') return route.fulfill({ status: 204 });
      if (/^[a-z-]+\.(css|js|html)$/.test(file)) {
        const type = { css: 'css', js: 'javascript', html: 'html' }[file.split('.')[1]];
        return route.fulfill({
          contentType: 'text/' + type + '; charset=utf-8',
          headers: {
            'Content-Security-Policy':
              "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data: blob:; base-uri 'none'; form-action 'none'",
          },
          body: readFileSync('web/' + file, 'utf8').replace('__QA_STAGE__', 'testing'),
        });
      }
      assert.equal(req.headers().referer, undefined);
      if (url.pathname === '/api/portal')
        return signedIn
          ? json({
              csrf,
              expires,
              partial,
              inbox: true,
              projects: projects
                .filter((p) => !revoked || p.id !== 'workshop')
                .map((p) => ({
                  ...p,
                  tickets: p.tickets.map(({ id, status, revision, read, updatedAt, waiting, approved }) => ({
                    id,
                    status,
                    revision,
                    read,
                    updatedAt,
                    waiting,
                    approved,
                  })),
                })),
            })
          : json({}, 401);
      if (url.pathname === '/api/portal-state') {
        assert.equal(req.method(), 'GET');
        if (failedOpen) return json({}, 503);
        const p = projects.find((p) => p.id === url.searchParams.get('project'));
        assert.ok(p);
        if (lag) {
          p.tickets[0].revision++;
          lag = false;
        }
        return json({
          csrf,
          expires,
          stage: 'testing',
          project: p.id,
          title: p.title,
          tickets: p.tickets,
          pages: [
            { id: 'home', title: 'Inicio', path: '/', targets: [{ id: 'page', label: 'Toda la página' }] },
          ],
        });
      }
      assert.equal(req.method(), 'POST');
      assert.equal(req.headers().origin, origin);
      assert.equal(req.headers()['x-qa-csrf'], csrf);
      assert.equal(req.headers()['content-type'], 'application/json');
      assert.equal(url.search, '');
      if (url.pathname === '/api/portal-logout') {
        signedIn = false;
        return json({ ok: true });
      }
      assert.equal(url.pathname, '/api/portal-read');
      const body = req.postDataJSON();
      const ticket = projects.find((p) => p.id === body.project)?.tickets.find((t) => t.id === body.id);
      assert.ok(ticket);
      assert.deepEqual(body, {
        project: body.project,
        id: ticket.id,
        read: !ticket.read,
        revision: ticket.revision,
      });
      writes.push(body);
      if (conflict) return json({}, 409);
      if (revoked && body.project === 'workshop') return json({}, 403);
      ticket.read = body.read;
      return json({ ok: true });
    } catch (e) {
      errors.push(e.message);
      return json({}, 500);
    }
  });
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  const tab = page.locator('[data-view="inbox"]');
  const list = page.locator('.inbox li');
  const project = page.locator('#inbox-project'),
    filter = page.locator('#inbox-filter');
  const row = (title) => list.filter({ hasText: title }).first();
  const notice = page.locator('#notice');
  const waitIdle = () => page.locator('body[aria-busy="false"]').waitFor();
  const fits = async () =>
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.goto(origin + '/portal');
  await tab.click();
  assert.equal(await tab.getAttribute('aria-label'), 'Notificaciones · 2 sin leer');
  assert.equal(await list.count(), 12);
  assert.match(await list.first().textContent(), /Taller Sol/);
  assert.match(await list.nth(1).textContent(), /Estudio Azul/);
  assert.doesNotMatch(await page.locator('.inbox').textContent(), /privado|Qué prefieres/);
  await fits();
  await click('Ver más notificaciones');
  assert.equal(await list.count(), 15);
  await filter.selectOption('unread');
  assert.equal(await list.count(), 2);
  await project.selectOption('studio');
  assert.equal(await list.count(), 1);
  await filter.selectOption('waiting');
  assert.equal(await list.count(), 0);
  await project.selectOption('');
  assert.equal(await list.count(), 1);
  await filter.selectOption('approvals');
  await click('Marcar como leída');
  await waitIdle();
  assert.equal(writes[0].project, 'studio');
  assert.ok(older.read && !recent.read);
  assert.equal(await tab.getAttribute('aria-label'), 'Notificaciones · 1 sin leer');
  await filter.selectOption('read');
  await row('Estudio Azul').locator('.inbox-toggle').click();
  await waitIdle();
  assert.equal(older.read, false);
  await filter.selectOption('unread');
  failedOpen = true;
  await row('Taller Sol').locator('.inbox-open').click();
  await waitIdle();
  assert.equal(writes.length, 2);
  failedOpen = false;
  await row('Taller Sol').locator('.inbox-open').click();
  await page.getByText('Cambio privado del taller', { exact: true }).waitFor();
  await waitIdle();
  assert.ok(recent.read && !older.read);
  assert.equal(writes[2].project, 'workshop');
  assert.match(await notice.textContent(), /marcada como leída/);
  await page.getByLabel('Tu respuesta').fill('Borrador');
  await click('Marcar como no leída');
  await waitIdle();
  assert.equal(await page.getByLabel('Tu respuesta').inputValue(), 'Borrador');
  await click('← Notificaciones');
  assert.equal(await page.getByLabel('Tu respuesta').inputValue(), 'Borrador');
  await page.getByLabel('Tu respuesta').fill('');
  await click('← Notificaciones');
  await waitIdle();
  assert.equal(await filter.inputValue(), 'unread');
  assert.equal(await list.count(), 2);
  lag = true;
  await row('Taller Sol').locator('.inbox-open').click();
  await page.getByText('Cambio privado del taller', { exact: true }).waitFor();
  await waitIdle();
  assert.equal(writes.length, 4);
  assert.match(await notice.textContent(), /última|reciente/);
  assert.equal(await page.locator('#report-read').count(), 0);
  await click('← Notificaciones');
  await waitIdle();
  conflict = true;
  await row('Taller Sol').locator('.inbox-toggle').click();
  await page.getByText(/El reporte cambió/).waitFor();
  assert.equal(await list.count(), 2);
  conflict = false;
  partial = true;
  await click('Actualizar');
  await waitIdle();
  await page.locator('.partial').waitFor();
  revoked = true;
  await row('Taller Sol').locator('.inbox-toggle').click();
  await page.getByText(/ya no está disponible/).waitFor();
  assert.equal(await page.locator('#workspace').textContent(), '');
  partial = false;
  await click('Actualizar');
  await waitIdle();
  assert.doesNotMatch(await page.locator('#workspace').textContent(), /Taller Sol/);
  assert.equal(await filter.inputValue(), 'all');
  await filter.selectOption('unread');
  await click('Marcar como leída');
  await page.getByText(/No tienes notificaciones sin leer/).waitFor();
  projects[0].tickets = [];
  await click('Actualizar');
  await page.getByText(/Aquí aparecerán/).waitFor();
  await fits();
  await click('Salir');
  await page.locator('#login').waitFor();
  assert.equal(await page.locator('#workspace').textContent(), '');
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  assert.equal(page.url(), origin + '/portal');
  assert.deepEqual(errors, []);
  console.log(engine.name(), width, 'inbox OK');
  await page.close();
}

try {
  for (const width of [1440, 390, 320]) await exercise(width);
} finally {
  await browser.close();
}
