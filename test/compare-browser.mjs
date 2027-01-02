// TEST UI rehearsal. All image data is generated on this page. No requests leave the browser.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';
import { sanitizeShot } from '../src/screenshot.mjs';

const engine = process.argv.includes('--webkit') ? webkit : chromium;
const origin = 'https://qa.example.test';
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
const project = 'studio',
  title = 'Taller de diseño',
  id = 'QA-001';
const round = { id: 1, name: 'Portada', phase: 'review', release: 'v1' };
const pages = [
  {
    id: 'home',
    title: 'Inicio',
    path: '/',
    targets: [{ id: 'page', kind: 'Página', label: 'Toda la página' }],
  },
];
async function exercise(width) {
  const page = await browser.newPage({
    viewport: { width, height: 850 },
    isMobile: width < 600,
    hasTouch: width < 600,
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(8500);
  const csrf = randomUUID(),
    expires = Date.now() + 180000;
  let role = 'operator',
    comparison = true,
    after,
    failShot;
  let ticket = {
    id,
    roundId: 1,
    kind: 'change',
    impact: 'medium',
    expected: 'Aumentar el contraste del encabezado',
    width,
    page: 'home',
    target: 'page',
    actual: 'Texto gris',
    updatedAt: new Date().toISOString(),
    hasScreenshot: true,
    status: 'verify',
    revision: 3,
  };
  let updates = 0,
    reads = 0;
  const delivery = width === 1440 ? 'sent' : width === 390 ? 'unconfirmed' : 'skipped';
  const workVersion = width === 320 ? 0 : 2;
  let kind = 'published',
    failCheck = false,
    failSave = true,
    checks = 0;
  const errors = [];
  const image = async (color) =>
    page.evaluate((background) => {
      const canvas = document.createElement('canvas');
      canvas.width = 880;
      canvas.height = 480;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ecf9f2';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = background;
      ctx.font = 'bold 90px sans-serif';
      ctx.fillText('Inicio', 40, 130);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    }, color);
  const before = await image('#90b29e'),
    updated = await image('#174832');
  const file = { name: 'preview.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(updated, 'base64') };
  page.on('pageerror', (e) => errors.push(e.name));
  await page.route(/^https?:/, async (route) => {
    try {
      const request = route.request(),
        url = new URL(request.url());
      assert.equal(url.origin, origin);
      const path = url.pathname;
      if (path === '/favicon.ico') return route.fulfill({ status: 204 });
      if (!path.startsWith('/api/')) {
        const name =
          path === '/portal'
            ? 'portal.html'
            : ['/report', '/board'].includes(path)
              ? 'index.html'
              : path.slice(1);
        assert.match(name, /^[a-z-]+\.(js|css|html)$/);
        return route.fulfill({
          body: readFileSync(new URL('../web/' + name, import.meta.url), 'utf8').replace(
            '__QA_STAGE__',
            'testing',
          ),
          contentType:
            'text/' + (name.endsWith('js') ? 'javascript' : name.split('.')[1]) + '; charset=utf-8',
          headers: {
            'Content-Security-Policy':
              "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          },
        });
      }
      const json = (data, status = 200) => route.fulfill({ json: data, status });
      if (path === '/api/portal')
        return json({
          csrf,
          expires,
          partial: false,
          projects: [
            {
              id: project,
              title,
              domain: 'studio.example.test',
              expires,
              round,
              tickets: [
                {
                  id,
                  status: ticket.status,
                  updatedAt: ticket.updatedAt,
                  waiting: false,
                  approved: false,
                  adjustments: false,
                },
              ],
            },
          ],
        });
      if (['/api/state', '/api/portal-state'].includes(path)) {
        assert.equal(url.search, '?project=' + project);
        return json({
          project,
          title,
          pages,
          csrf,
          role,
          stage: 'testing',
          expires,
          screenshots: true,
          comparison,
          reviewSite: { domain: 'studio.example.test', origin: 'https://landing.example.test' },
          tickets: [
            {
              ...ticket,
              ...(role === 'operator'
                ? {
                    assignee: 'Equipo',
                    note: 'Privado',
                    evidence: 'Simulación',
                    testingCheck: true,
                    ...(workVersion && { workVersion }),
                  }
                : {}),
            },
          ],
          rounds: { items: [round], manage: false, version: 2 },
        });
      }
      assert.equal(request.method(), 'POST');
      const headers = await request.allHeaders();
      assert.ok(!headers.referer && headers.origin === origin && headers['x-qa-csrf'] === csrf);
      const data = request.postDataJSON();
      if (path === '/api/testing-check') {
        assert.equal(role, 'operator');
        assert.deepEqual(data, { id, project, revision: 3, workVersion });
        checks++;
        if (failCheck) return json({ error: 'El despliegue de TEST sigue pendiente.' }, 409);
        return json({ kind, stamp: 'fixture-' + checks, checkedAt: new Date().toISOString() });
      }
      if (path === '/api/update') {
        assert.equal(role, 'operator');
        const { afterScreenshot, ...fields } = data;
        after = sanitizeShot(afterScreenshot).toString('base64');
        assert.deepEqual(fields, {
          id,
          project,
          revision: 3,
          status: 'awaiting',
          ...(workVersion && { workVersion }),
          testingStamp: 'fixture-' + checks,
          reviewed: 'yes',
          summary: 'Contraste corregido.',
          assignee: 'Equipo',
          note: 'Privado',
          evidence: 'Simulación',
        });
        if (failSave) return json({ error: 'El despliegue cambió.' }, 409);
        updates++;
        ticket = {
          ...ticket,
          revision: 4,
          status: 'awaiting',
          summary: fields.summary,
          hasAfterScreenshot: true,
        };
        return json({ ok: true, delivery });
      }
      if (['/api/screenshot', '/api/portal-screenshot'].includes(path)) {
        assert.equal(path.startsWith('/api/portal'), new URL(page.url()).pathname === '/portal');
        reads++;
        if (data.side === 'after') {
          assert.deepEqual(data, { project, id, side: 'after', revision: ticket.revision });
          if (failShot) return json({ error: 'Ensayo de conflicto.' }, failShot);
          assert.ok(after);
          return json({ screenshot: after });
        }
        assert.deepEqual(data, { id, project });
        assert.ok(ticket.hasScreenshot);
        return json({ screenshot: before });
      }
      throw Error('unexpected route');
    } catch (error) {
      errors.push(error.name);
      return route.fulfill({ status: 400, json: {} });
    }
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const click = (name) => button(name).click();
  const go = (path) => page.goto(origin + '/' + path + (path === 'portal' ? '' : '?project=' + project));
  const fit = async () =>
    assert.equal(
      await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll('dialog[open],.compare')].every(
          (n) => n.scrollWidth <= n.clientWidth + 1,
        ),
      ),
      true,
    );
  const compare = async () => {
    await click('Comparar antes y después');
    await page.locator('.compare .shot-pan img').last().waitFor();
    assert.equal(await page.locator('.compare .shot-pan img').count(), 2);
    assert.equal(
      (await page.locator('.compare .shot-pan img').first().getAttribute('src')) ===
        'data:image/jpeg;base64,' + before,
      true,
    );
    assert.equal(
      (await page.locator('.compare .shot-pan img').last().getAttribute('src')) ===
        'data:image/jpeg;base64,' + after,
      true,
    );
    await fit();
    await click('Antes');
    assert.equal(await page.locator('.compare figure:visible').count(), 1);
    await click('Después');
    await click('Ampliar captura · Después');
    await fit();
    await click('Ajustar captura · Después');
    await click('Ambas');
    await click('Ocultar comparación');
    assert.equal(await page.locator('.compare img').count(), 0);
  };
  try {
    await go('board');
    const task = page.locator('button.task');
    await task.click();
    const status = page.locator('#status'),
      editor = page.locator('#proposal-shot');
    const verify = () => click('Comprobar TEST');
    const confirmation = page.getByRole('checkbox', { name: 'Abrí la página en TEST y confirmé el cambio' });
    const submit = button('Solicitar aprobación');
    const summary = page.locator('.qa-testing [role=status]');
    const attach = async () => {
      await status.selectOption('awaiting');
      await editor.locator('input[type=file]').setInputFiles(file);
      await editor.locator('canvas').waitFor();
    };
    await attach();
    assert.ok(await submit.isDisabled());
    assert.ok(await confirmation.isDisabled());
    const link = page.getByRole('link', { name: 'Abrir TEST' });
    assert.equal(
      await link.getAttribute('href'),
      'https://landing.example.test/?draftDomain=studio.example.test&qa=send',
    );
    for (const [state, message] of [
      ['published', /configuración pública/],
      ['release', /coincide con GitHub/],
      ['workflow', /GitHub confirmó/],
      ['manual', /No hay evidencia/],
      ['matched', /versión publicada/],
    ]) {
      kind = state;
      await verify();
      await summary.filter({ hasText: message }).waitFor();
      assert.ok(await submit.isDisabled());
      assert.ok(!(await confirmation.isChecked()));
      await confirmation.check();
      assert.ok(await submit.isEnabled());
      await fit();
    }
    failCheck = true;
    await verify();
    await summary.filter({ hasText: /despliegue de TEST sigue pendiente/ }).waitFor();
    assert.ok(await submit.isDisabled());
    assert.ok(await confirmation.isDisabled());
    failCheck = false;
    await status.selectOption('verify');
    assert.equal(await editor.isVisible(), false);
    assert.equal(await confirmation.count(), 0);
    assert.ok(await button('Guardar tarea').isEnabled());
    await attach();
    await click('Cerrar');
    await task.click();
    await status.selectOption('awaiting');
    assert.equal(await editor.locator('canvas').isVisible(), false);
    await attach();
    await editor.getByRole('button', { name: 'Ocultar datos' }).click();
    const canvas = editor.locator('canvas');
    await canvas.press('Enter');
    await canvas.press('ArrowRight');
    await canvas.press('ArrowDown');
    await canvas.press('Enter');
    await page.locator('#public-summary textarea').fill('Contraste corregido.');
    assert.ok(await submit.isDisabled());
    await verify();
    await confirmation.check();
    await click('Solicitar aprobación');
    await page.locator('#proposal-preview img').waitFor();
    assert.equal(updates, 0);
    await fit();
    await click('Editar propuesta');
    await click('Solicitar aprobación');
    await click('Confirmar envío al cliente');
    await page
      .locator('#issue')
      .filter({ hasText: /despliegue cambió/ })
      .waitFor();
    assert.ok(await confirmation.isDisabled());
    assert.ok(await submit.isDisabled());
    assert.ok(await canvas.isVisible());
    assert.equal(updates, 0);
    failSave = false;
    await verify();
    await confirmation.check();
    await click('Solicitar aprobación');
    await click('Confirmar envío al cliente');
    await page.locator('.awaiting button.task').waitFor();
    const note = page.locator('.qa-delivery[role=status]');
    await note.filter({ hasText: /QA-001 · Solicitud de aprobación guardada/ }).waitFor();
    assert.match(
      await note.innerText(),
      {
        sent: /aceptó el aviso/,
        skipped: /sin aviso por correo/,
        unconfirmed: /No pudimos confirmar/,
      }[delivery],
    );
    await fit();
    assert.equal(checks, 8);
    assert.equal(updates, 1);
    assert.equal(reads, 0);
    await task.click();
    await compare();
    await click('Cerrar');
    role = 'reporter';
    await go('report');
    await compare();
    await go('portal');
    await click('Ver reportes');
    failShot = 409;
    await click('Comparar antes y después');
    await page.getByText(/La propuesta cambió/).waitFor();
    assert.equal(await page.locator('.compare img').count(), 0);
    failShot = undefined;
    await compare();
    await button('Aprobar cambio').waitFor();
    await button('Pedir ajustes').waitFor();
    assert.equal(reads, 8);
    ticket.hasScreenshot = false;
    await go('portal');
    await click('Ver reportes');
    await click('Ver resultado');
    await page.getByText(/no incluye una captura original/).waitFor();
    assert.equal(await page.locator('.compare img').count(), 1);
    await click('Ocultar resultado');
    assert.equal(reads, 9);
    failShot = 403;
    await click('Ver resultado');
    await page.getByText(/Este proyecto ya no está disponible/).waitFor();
    assert.equal(await page.locator('.compare img').count(), 0);
    comparison = false;
    ticket.hasScreenshot = true;
    await go('portal');
    await click('Ver reportes');
    await button('Ver captura').waitFor();
    assert.equal(await page.locator('.compare').count(), 0);
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    assert.deepEqual(errors, []);
    console.log(engine.name(), width, 'operator proposal and private comparison passed');
  } catch (e) {
    console.log('errors', errors, 'updates', updates, 'reads', reads);
    throw e;
  } finally {
    await page.close();
  }
}
try {
  for (const width of [1440, 390, 320]) await exercise(width);
} finally {
  await browser.close();
}
