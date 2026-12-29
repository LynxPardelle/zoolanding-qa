// The real portal with an isolated synthetic API. No requests leave this context.
import assert from 'node:assert/strict';
import { randomUUID, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';
import { sanitizeShot } from '../src/screenshot.mjs';
import { Board } from '../src/board.mjs';
import { resolveProject } from '../src/catalog.mjs';

const origin = 'https://portal.example.invalid';
const project = resolveProject('zooberiah', 'testing');
const pages = project.pages.slice(0, 2);
const site = {
  id: project.id,
  title: project.title,
  domain: 'site.example',
  enabled: true,
  version: 1,
  pages: pages.map(({ id, title, path }) => ({ id, title, path, controls: [] })),
};
const assets = new Map(
  [
    'index.html',
    'app.js',
    'qa.css',
    'admin.js',
    'admin.css',
    'alerts.js',
    'alerts.css',
    'rounds.js',
    'rounds.css',
    'decision.js',
    'decision.css',
    'screenshot.js',
    'screenshot.css',
  ].map((file) => [
    file,
    {
      body: readFileSync(new URL('../web/' + file, import.meta.url), 'utf8').replace(
        '__QA_STAGE__',
        'testing',
      ),
      contentType:
        { js: 'application/javascript', html: 'text/html', css: 'text/css' }[file.split('.')[1]] +
        '; charset=utf-8',
      headers: {
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; img-src data: blob:; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      },
    },
  ]),
);
const button = (root, name) => root.getByRole('button', { name, exact: true });
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});

async function exercise(width) {
  const mobile = width < 600;
  const page = await browser.newPage({
    viewport: { width, height: 850 },
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(12000);
  let failures = 0;
  page.on('pageerror', () => failures++);
  const board = new Board(pages);
  let team = false,
    loggedIn = true,
    saved,
    requests = 0;
  const csrf = randomUUID();
  const code = String(randomInt(10000000, 100000000));
  const preferences = { client: { active: false, pending: false }, team: { active: false, pending: false } };
  await page.route(/^https?:/, async (route) => {
    try {
      const req = route.request();
      const url = new URL(req.url());
      assert.equal(url.origin, origin);
      const name = url.pathname.slice(1);
      const read = req.method() === 'GET';
      if (read && name === 'favicon.ico') return route.fulfill({ status: 204 });
      const asset = assets.get(['report', 'board'].includes(name) ? 'index.html' : name);
      if (read && asset) return route.fulfill(asset);
      const scope = team ? 'team' : 'client';
      const alerts = preferences[scope];
      if (read && name === 'api/state') {
        assert.ok(loggedIn && url.search === '?project=' + project.id);
        return route.fulfill({
          json: {
            project: project.id,
            title: project.title,
            pages,
            role: team ? 'operator' : 'reporter',
            stage: 'testing',
            csrf,
            expires: Date.now() + 180000,
            screenshots: true,
            alerts: { scope, ...alerts },
            tickets: board.list(team).map((t) => ({ ...t, hasScreenshot: true })),
            ...(team && {
              admin: {
                landingOrigin: 'https://test.example.test',
                clients: [],
                clientVersion: 0,
                projects: [site],
              },
            }),
          },
        });
      }
      const h = await req.allHeaders();
      assert.ok(
        loggedIn &&
          req.method() === 'POST' &&
          !url.search &&
          !h.referer &&
          h.origin === origin &&
          h['x-qa-csrf'] === csrf,
      );
      const { project: id, ...input } = req.postDataJSON();
      assert.equal(id, project.id);
      if (name === 'api/alerts') {
        if (input.action === 'request') {
          assert.ok(input.email === scope + '@example.invalid');
          alerts.pending = true;
        } else {
          assert.ok(alerts.pending && input.action === 'confirm' && input.code === code);
          alerts.pending = false;
          alerts.active = true;
        }
        return route.fulfill({ json: { ok: true } });
      }
      if (name === 'api/report') {
        const { screenshot, ...report } = input;
        assert.ok(
          !team &&
            !saved &&
            report.expected === 'Cambiar el texto del botón' &&
            report.target === 'heroTitle' &&
            report.width === width,
        );
        saved = sanitizeShot(screenshot).toString('base64');
        const ticket = board.report(report, h['idempotency-key']);
        return route.fulfill({ json: { id: ticket.id, status: ticket.status } });
      }
      if (name === 'api/screenshot') {
        assert.deepEqual(input, { id: 'QA-001' });
        assert.ok(saved);
        requests++;
        return route.fulfill({ json: { screenshot: saved } });
      }
      if (name === 'api/logout') {
        loggedIn = false;
        return route.fulfill({ json: { ok: true } });
      }
      throw Error();
    } catch {
      failures++;
      return route.fulfill({ status: 400, json: { error: 'Solicitud de prueba inesperada.' } });
    }
  });
  const fit = async () =>
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const alerts = async () => {
    const root = page.locator('#alerts');
    await root.getByText('Sin activar', { exact: true }).waitFor();
    await button(root, 'Avisos por correo').click();
    await root
      .getByRole('heading', { name: team ? 'Buzón del equipo' : 'Seguimiento de mis reportes' })
      .waitFor();
    await root.locator('input[type=email]').fill((team ? 'team' : 'client') + '@example.invalid');
    await button(root, 'Revisar correo').click();
    await button(root, 'Enviar código').click();
    await root.getByLabel('Código de 8 dígitos').fill(code);
    await button(root, 'Verificar y activar').click();
    await root.getByText('Activos', { exact: true }).waitFor();
    await button(root, 'Cerrar').click();
    await fit();
  };
  const logout = async () => {
    await button(page, 'Salir').click();
    await page.locator('#login:visible').waitFor();
    assert.ok(!loggedIn);
    assert.equal(await page.locator('.shot-view, #alerts input, #mine article, #detail img').count(), 0);
    assert.ok(await page.locator('#attachment').isHidden());
    assert.ok(await page.evaluate(() => !localStorage.length && !sessionStorage.length));
  };
  const preview = async (root) => {
    const img = root.locator('.shot-view img');
    await img.waitFor();
    assert.ok(
      await img.evaluate(async (image) => {
        await image.decode();
        const c = document.createElement('canvas'),
          ctx = c.getContext('2d');
        c.width = 400;
        c.height = 200;
        ctx.drawImage(image, 0, 0);
        return (
          image.naturalWidth === 400 &&
          image.naturalHeight === 200 &&
          ctx.getImageData(200, 100, 1, 1).data[0] < 60 &&
          ctx.getImageData(10, 10, 1, 1).data[0] > 220
        );
      }),
    );
  };
  const view = async (root, count) => {
    assert.equal(requests, count);
    await button(root, 'Ver captura').click();
    await preview(root);
    assert.equal(requests, count + 1);
    await fit();
  };
  try {
    const report = origin + '/report?project=' + project.id;
    await page.goto(report + '&page=home&target=heroTitle&width=' + width);
    const capture = page.locator('#capture');
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 400;
      c.height = 200;
      const ctx = c.getContext('2d');
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, c.width, c.height);
      return c.toDataURL().split(',')[1];
    });
    await capture
      .locator('.shot-editor input[type=file]')
      .setInputFiles({ name: 'demo.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await button(capture, 'Ocultar datos').click();
    const canvas = capture.locator('.shot-editor canvas');
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    const at = (r) => [Math.round(box.x + box.width * r), Math.round(box.y + box.height * r)];
    if (mobile) {
      await page.touchscreen.tap(...at(0.3));
      await page.touchscreen.tap(...at(0.7));
    } else {
      await page.mouse.move(...at(0.3));
      await page.mouse.down();
      await page.mouse.move(...at(0.7));
      await page.mouse.up();
    }
    await capture.getByText('1 marca', { exact: false }).waitFor();
    await alerts();
    const expected = capture.locator('[name=expected]');
    await expected.fill('Ajustar el botón');
    const confirm = page.locator('#confirm');
    await button(capture, 'Revisar reporte →').click();
    await preview(confirm);
    await button(confirm, 'Editar').click();
    assert.ok(!saved);
    await expected.fill('Cambiar el texto del botón');
    await button(capture, 'Revisar reporte →').click();
    await preview(confirm);
    await button(confirm, 'Enviar reporte').click();
    await page.locator('#receipt').getByText('QA-001', { exact: false }).waitFor();
    await page.locator('#report-QA-001').waitFor();
    assert.equal(await canvas.evaluate((c) => c.width), 1);
    await page.goto(report + '#ticket=QA-001');
    const article = page.locator('#report-QA-001');
    await page.locator('#report-QA-001:focus').waitFor();
    assert.ok(!new URL(page.url()).hash);
    await page.locator('#capture [name=expected]').fill('Borrador sin enviar');
    await page.evaluate(() => {
      location.hash = 'ticket=QA-001';
    });
    await page.waitForFunction(() => location.hash === '' && document.activeElement?.id === 'report-QA-001');
    assert.equal(await page.locator('#capture [name=expected]').inputValue(), 'Borrador sin enviar');
    await view(article, 0);
    await logout();

    team = loggedIn = true;
    await page.goto(origin + '/board?project=' + project.id + '#ticket=QA-001');
    await page.locator('dialog[open] #ticket').getByText('QA-001', { exact: false }).waitFor();
    await page.locator('#admin:visible').waitFor();
    assert.ok(!new URL(page.url()).hash);
    await view(page.locator('#detail'), 1);
    await page.locator('#dismiss').click();
    await page.locator('#detail .shot-view').waitFor({ state: 'detached' });
    await button(page, 'Configuración').click();
    const label = page.locator('#ad-settings [name=pageTitle]');
    await label.fill('Etiqueta sin guardar');
    await page.evaluate(() => {
      location.hash = 'ticket=QA-001';
    });
    await page.locator('#alert').getByText('Termina tus cambios', { exact: false }).waitFor();
    assert.equal(await label.inputValue(), 'Etiqueta sin guardar');
    assert.equal(await page.locator('dialog[open]').count(), 0);
    await button(page, 'Configuración').click();
    await button(page, 'Actualizar').click();
    await page.locator('dialog[open] #ticket').getByText('QA-001', { exact: false }).waitFor();
    await page.locator('#dismiss').click();
    await page
      .locator('#detail')
      .getByText('Resultado esperado', { exact: true })
      .waitFor({ state: 'detached' });
    await page.evaluate(() => {
      location.hash = 'ticket=QA-001';
    });
    await page.locator('dialog[open] #ticket').getByText('QA-001', { exact: false }).waitFor();
    assert.ok(!new URL(page.url()).hash);
    await page.locator('#dismiss').click();
    await alerts();
    await logout();
    assert.equal(failures, 0);
  } finally {
    await page.close();
  }
}

try {
  for (const width of [1440, 390]) await exercise(width);
} finally {
  await browser.close();
}
