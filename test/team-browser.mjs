// Synthetic browser exercise. No request leaves this browser context.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

const origin = 'https://qa.example.test';
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
const now = Math.floor(Date.now() / 1000);
const ticket = (n, activity, overrides = {}) => ({
  id: 'QA-' + String(n).padStart(3, '0'),
  status: 'new',
  impact: 'medium',
  assigned: false,
  revision: 3,
  activity,
  updatedAt: new Date(Date.UTC(2026, 0, 28, 19, 45 - n)).toISOString(),
  read: false,
  expected: 'Solicitud privada',
  note: 'Nota interna',
  ...overrides,
});
const project = (id, title, tickets, overrides = {}) => ({
  id,
  title,
  domain: id + '.example.test',
  enabled: true,
  pages: 2,
  endsAt: now + 86400,
  unreadable: false,
  clients: { total: 1, active: 1 },
  round: null,
  tickets,
  ...overrides,
});

async function exercise(width) {
  const page = await browser.newPage({
    viewport: { width, height: 840 },
    isMobile: width < 600,
    hasTouch: width < 600,
    serviceWorkers: 'block',
    timezoneId: 'Asia/Tokyo',
  });
  page.setDefaultTimeout(11000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.name));
  const projectA = project('taller', 'Taller Ámbar', [
    ticket(1, 'reply', { assigned: true }),
    ticket(2, 'adjustments', { status: 'doing', impact: 'high', roundId: 1 }),
    ticket(3, 'approved', { status: 'done', read: true }),
    ticket(4, 'question', { status: 'blocked' }),
    ticket(5, 'approval', { status: 'awaiting' }),
    ticket(6, 'new', { read: true }),
  ]);
  const projectB = project(
    'estudio',
    'Estudio Norte',
    [ticket(1, 'new', { read: true }), ticket(2, 'verify', { status: 'verify', read: true })],
    { enabled: false },
  );
  const projects = [
    projectA,
    projectB,
    project('libro', 'Edición', [], { unreadable: true }),
    project('viejo', 'Proyecto vencido', [], { endsAt: now - 1 }),
  ];
  const csrf = crypto.randomUUID();
  const reads = [];
  const writes = [];
  let loadStatus = 200,
    writeStatus = 200,
    isEmpty = false;
  await page.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    try {
      assert.equal(url.origin, origin);
      let file = url.pathname.slice(1);
      if (file === 'favicon.ico') return route.fulfill({ status: 204 });
      if (file === 'projects') file = 'index.html';
      if (/^[a-z-]+\.(html|js|css)$/.test(file)) {
        const type = { html: 'text/html', js: 'application/javascript', css: 'text/css' }[file.split('.')[1]];
        return route.fulfill({
          contentType: type + '; charset=utf-8',
          body: readFileSync(new URL('../web/' + file, import.meta.url), 'utf8').replace(
            '__QA_STAGE__',
            'testing',
          ),
          headers: {
            'Content-Security-Policy':
              "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data: blob:",
          },
        });
      }
      if (file === 'api/overview' || file === 'api/team') {
        assert.equal(request.method(), 'GET');
        assert.equal(url.search, '?project=taller');
        reads.push(file);
        if (loadStatus !== 200)
          return route.fulfill({ status: loadStatus, json: { error: 'No se pudo consultar la lista.' } });
        return route.fulfill({
          json: {
            stage: 'testing',
            role: 'operator',
            project: 'taller',
            csrf,
            expires: Date.now() + 120000,
            now,
            projects: isEmpty ? [] : projects,
          },
        });
      }
      assert.equal(request.method(), 'POST');
      assert.equal(request.headers()['x-qa-csrf'], csrf);
      if (file === 'api/logout') return route.fulfill({ json: { ok: true } });
      assert.equal(file, 'api/team-read');
      const input = request.postDataJSON();
      assert.deepEqual(Object.keys(input).sort(), ['id', 'project', 'read', 'revision']);
      const item = projects.find((p) => p.id === input.project).tickets.find((t) => t.id === input.id);
      assert.deepEqual(input, {
        project: input.project,
        id: item.id,
        revision: item.revision,
        read: !item.read,
      });
      writes.push(input);
      if (writeStatus !== 200) {
        if (writeStatus === 409) {
          item.revision++;
          item.read = false;
          item.activity = 'updated';
        }
        return route.fulfill({ status: writeStatus, json: { error: 'Cambio sin guardar.' } });
      }
      item.read = input.read;
      return route.fulfill({ json: { ok: true } });
    } catch (error) {
      errors.push(error.message);
      await route.fulfill({ status: 500, json: { error: 'Simulación fallida.' } });
    }
  });
  const ready = () => page.locator('#loading').waitFor({ state: 'hidden' });
  const click = async (name) => {
    await page.getByRole('button', { name, exact: true }).click();
    await ready();
  };
  const fits = async () =>
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const row = page.locator('.team-list li');
  const tab = (mode) => page.locator('.team [data-read="' + mode + '"].op-tab');
  const toggle = (p, id) =>
    page
      .locator('.team-list li')
      .filter({ has: page.locator('a[href="/board?project=' + p + '#ticket=' + id + '"]') })
      .locator('button');
  const link = origin + '/projects?project=taller#notifications';
  const select = (name, value) => page.getByRole('combobox', { name, exact: true }).selectOption(value);
  try {
    await page.goto(origin + '/projects?project=taller');
    await page.getByRole('link', { name: 'Notificaciones', exact: true }).click();
    await row.first().waitFor();
    assert.equal(page.url(), link);
    assert.deepEqual(reads, ['api/overview', 'api/team']);
    assert.equal(
      await page.getByRole('link', { name: 'Conectar asistentes' }).getAttribute('href'),
      '/assistants',
    );
    assert.equal(await row.count(), 8);
    assert.match(await page.innerText('.op-partial'), /1 proyecto sin datos/);
    assert.doesNotMatch(await page.textContent('.team'), /Solicitud privada|Nota interna|Proyecto vencido/);
    assert.match(await row.first().innerText(), /El cliente respondió/);
    assert.match(await row.first().innerText(), /13:44 CT/);
    assert.equal(await tab('unread').locator('b').textContent(), '4');
    assert.equal(await tab('read').locator('b').textContent(), '4');
    await fits();
    if (width < 720) {
      assert.equal(await page.locator('.team-filters').isVisible(), false);
      await click('Filtros y orden');
      assert.equal(await page.locator('.team-filters').isVisible(), true);
      await fits();
    }
    await select('Actividad', 'client');
    assert.equal(await row.count(), 3);
    await tab('unread').click();
    assert.equal(await row.count(), 2);
    await select('Orden', 'impact');
    assert.match(await row.first().innerText(), /El cliente pidió ajustes/);
    await page.getByRole('searchbox', { name: 'Buscar' }).fill('ambar');
    await click('Actualizar');
    assert.equal(await row.count(), 2);
    assert.equal(await page.getByRole('searchbox').inputValue(), 'ambar');
    await click('Limpiar filtros');
    await select('Proyecto', 'estudio');
    assert.equal(await row.count(), 2);
    await toggle('estudio', 'QA-001').click();
    await ready();
    assert.deepEqual(writes, [{ project: 'estudio', id: 'QA-001', revision: 3, read: false }]);
    assert.equal(await tab('unread').locator('b').textContent(), '1');
    await tab('unread').click();
    await toggle('estudio', 'QA-001').click();
    await ready();
    await page.getByText(/Estás al día/).waitFor();
    assert.equal(projectA.tickets[0].read, false);
    assert.equal(projectB.tickets[0].read, true);
    await page.reload();
    await row.first().waitFor();
    await tab('read').click();
    assert.equal(await toggle('estudio', 'QA-001').count(), 1);
    assert.equal(await toggle('taller', 'QA-001').count(), 0);
    if (width < 720) await click('Filtros y orden');
    await click('Limpiar filtros');
    writeStatus = 409;
    await toggle('taller', 'QA-001').click();
    await page.getByText(/La notificación cambió/).waitFor();
    assert.match(await row.first().innerText(), /Reporte actualizado/);
    writeStatus = 503;
    await toggle('taller', 'QA-001').click();
    await page.getByText('Cambio sin guardar.').waitFor();
    assert.equal(await row.first().getAttribute('data-read'), 'false');
    writeStatus = 200;
    await toggle('taller', 'QA-001').click();
    await ready();
    assert.equal(writes.at(-1).revision, 4);
    assert.equal(await row.first().getAttribute('data-read'), 'true');
    projectB.tickets.push(...Array.from({ length: 16 }, (_, i) => ticket(i + 3, 'new')));
    await click('Actualizar');
    assert.equal(await row.count(), 12);
    await click('Siguiente');
    await page.getByText('13–24 de 24 notificaciones').waitFor();
    await fits();
    await click('Anterior');
    await page.getByText('1–12 de 24 notificaciones').waitFor();
    await page.getByRole('link', { name: /Todos los proyectos/ }).click();
    await page.locator('.op-metrics').waitFor();
    await page.goto(link);
    await row.first().waitFor();
    loadStatus = 503;
    await click('Actualizar');
    await page.getByRole('button', { name: 'Volver a intentar' }).waitFor();
    assert.equal(await row.count(), 0);
    loadStatus = 200;
    await click('Volver a intentar');
    writeStatus = 403;
    await toggle('taller', 'QA-001').click();
    await page.locator('#login').waitFor();
    assert.equal(await page.textContent('#overview'), '');
    isEmpty = true;
    await page.reload();
    await page.getByText('No hay reportes disponibles en este momento.').waitFor();
    await click('Salir');
    await page.locator('#login').waitFor();
    assert.equal(await page.textContent('#overview'), '');
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    assert.deepEqual(errors, []);
    console.log(engine.name(), width, 'team notifications passed');
  } catch (error) {
    console.error(errors);
    throw error;
  } finally {
    await page.close();
  }
}
try {
  for (const width of [1440, 390, 320]) await exercise(width);
} finally {
  await browser.close();
}
