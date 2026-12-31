// The complete portal, private entry and navigation with synthetic projects only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';
import { resolveProject } from '../src/catalog.mjs';

const origin = 'https://qa.example.test';
const pages = resolveProject('zooberiah', 'testing').pages.slice(0, 1);
const now = Math.floor(Date.now() / 1000);
const ticket = (id, status, extra = {}) => ({
  id,
  status,
  updatedAt: new Date().toISOString(),
  impact: 'medium',
  assigned: true,
  approved: false,
  waiting: false,
  adjustments: false,
  ...extra,
});
const project = (id, title, extra = {}) => ({
  id,
  title,
  domain: id + '.example.test',
  pages: 1,
  enabled: true,
  endsAt: null,
  clients: { total: 3, active: 2 },
  unreadable: false,
  round: null,
  tickets: [],
  ...extra,
});
const projects = [
  project('zooberiah', 'Estudio Ámbar', {
    endsAt: now + 86400 * 24,
    round: { id: 1, phase: 'review', name: 'Inicio y navegación', release: 'v1.2', total: 4, approved: 1 },
    tickets: [
      ticket('QA-001', 'awaiting', { roundId: 1 }),
      ticket('QA-002', 'doing', { adjustments: true, impact: 'high', roundId: 1 }),
      ticket('QA-003', 'done', { approved: true, roundId: 1 }),
      ticket('QA-004', 'verify', { roundId: 1 }),
    ],
  }),
  project('luna', 'Taller Luna', {
    endsAt: now + 86400 * 4,
    enabled: false,
    tickets: [ticket('QA-001', 'blocked', { waiting: true }), ticket('QA-002', 'new', { assigned: false })],
  }),
  project('cyan', 'Editorial Norte', { endsAt: now - 1 }),
  project('oak', 'Archivo', { unreadable: true, clients: null }),
  project('sea', 'Casa Mar', { endsAt: now + 86400 * 18, tickets: [ticket('QA-005', 'done')] }),
];
const btn = (root, name) => root.getByRole('button', { name, exact: true });
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
async function exercise(width) {
  const page = await browser.newPage({
    viewport: { width, height: 860 },
    isMobile: width < 600,
    hasTouch: width < 600,
    serviceWorkers: 'block',
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(15000);
  let overviewStatus = 200,
    admin = true,
    boardReads = 0,
    writes = 0;
  const csrf = crypto.randomUUID();
  await page.route(/^https?:/, async (route) => {
    try {
      const req = route.request(),
        url = new URL(req.url());
      assert.equal(url.origin, origin);
      let file = url.pathname.slice(1);
      if (file === 'favicon.ico') return route.fulfill({ status: 204 });
      if (['projects', 'board', 'report'].includes(file)) file = 'index.html';
      if (/^[a-z-]+\.(html|js|css)$/.test(file)) {
        const type = { js: 'javascript', html: 'html', css: 'css' }[file.split('.')[1]];
        return route.fulfill({
          contentType: 'text/' + type + '; charset=utf-8',
          headers: {
            'Content-Security-Policy':
              "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data: blob:",
          },
          body: readFileSync(new URL('../web/' + file, import.meta.url), 'utf8').replace(
            '__QA_STAGE__',
            'testing',
          ),
        });
      }
      const id = url.searchParams.get('project');
      const common = { stage: 'testing', role: 'operator', project: id, expires: Date.now() + 240000, csrf };
      if (req.method() !== 'GET') writes++;
      if (file === 'api/overview') {
        assert.ok(projects.some((p) => p.id === id));
        assert.equal(url.searchParams.size, 1);
        if (overviewStatus !== 200)
          return route.fulfill({ status: overviewStatus, json: { error: 'Consulta no disponible' } });
        return route.fulfill({ json: { ...common, now, projects } });
      }
      assert.equal(file, 'api/state');
      boardReads++;
      const selected = projects.find((p) => p.id === id);
      const sites = projects.map(({ id, title, domain, enabled }) => ({
        id,
        title,
        domain,
        enabled,
        version: 1,
        pages: pages.map(({ id, title, path }) => ({ id, title, path, controls: [] })),
      }));
      return route.fulfill({
        json: {
          ...common,
          title: selected.title,
          pages,
          tickets: selected.tickets.map((t) => ({
            ...t,
            width: 390,
            page: pages[0].id,
            target: 'page',
            expected: 'Solicitud de ' + selected.title,
            actual: '',
            assignee: '',
            evidence: '',
            note: '',
            kind: 'change',
            revision: 2,
            ...(admin && {
              plan: { due: '2027-04-18', priority: 'high', hasIssue: true, hasPr: true },
              workVersion: 1,
            }),
          })),
          ...(admin && {
            admin: {
              projects: sites,
              landingOrigin: 'https://landing.example.test',
              clients: [],
              clientVersion: 0,
            },
          }),
        },
      });
    } catch (e) {
      errors.push(e.message);
      await route.fulfill({ status: 500, json: { error: 'Error de ensayo' } });
    }
  });
  const fits = async () =>
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const home = async () => {
    await page.goto(origin + '/projects');
    await page.locator('.op-metrics').waitFor();
  };
  const click = async (name) => btn(page, name).click();
  try {
    await home();
    assert.equal(boardReads, 0);
    assert.equal(await page.locator('.op-row').count(), 5);
    assert.deepEqual(await page.locator('.op-metric strong').allTextContents(), [
      '5',
      '1',
      '1',
      '1',
      '1',
      '1',
    ]);
    await fits();
    const lookup = page.getByRole('searchbox', { name: 'Buscar proyecto o dominio' });
    await lookup.fill('ambar');
    assert.equal(await page.locator('.op-row').count(), 1);
    await click('Limpiar filtros');
    for (const choice of ['active', 'paused', 'expired', 'soon', 'missing']) {
      await page.selectOption('[aria-label="Estado del proyecto"]', choice);
      assert.equal(await page.locator('.op-row').count(), choice === 'active' ? 2 : 1);
    }
    await click('Limpiar filtros');
    await click('1 aprobada por el cliente');
    assert.equal(await page.locator('.oq-link').count(), 1);
    assert.equal(await page.locator('.oq-status').innerText(), 'Aprobado');
    await click('2 finalizadas');
    assert.deepEqual((await page.locator('.oq-status').allTextContents()).sort(), ['Aprobado', 'Verificado']);
    assert.equal(await page.locator('.oq-link').count(), 2);
    await click('Proyectos');
    await click('Ver 2 tareas de Taller Luna');
    assert.equal(await page.locator('.oq-link').count(), 2);
    await fits();
    await page.locator('[data-metric="adjustments"]').click();
    assert.equal(await page.locator('.oq-link').count(), 1);
    await page.selectOption('[aria-label="Impacto de la tarea"]', 'low');
    assert.equal(await page.locator('.oq-link').count(), 0);
    await click('Limpiar filtros');
    for (const choice of ['waiting', 'approved', 'technical', 'new', 'verify', 'awaiting']) {
      await page.selectOption('[aria-label="Estado de la tarea"]', choice);
      assert.equal(await page.locator('.oq-link').count(), 1);
    }
    await click('Limpiar filtros');
    await page.getByRole('searchbox', { name: 'Buscar folio, proyecto o dominio' }).fill('qa-001');
    assert.equal(await page.locator('.oq-link').count(), 2);
    await click('Actualizar');
    await page.locator('#loading').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.oq-link').count(), 2);
    await page.locator('.oq-link[href*="project=luna"]').click();
    await page.locator('dialog[open]').waitFor();
    assert.match(await page.innerText('#detail'), /Solicitud de Taller Luna/);
    const summary = 'Prioridad Alta · Fecha 18/04/2027 · Issue · PR';
    assert.ok((await page.innerText('#detail')).includes(summary));
    assert.ok((await page.locator('.task').first().innerText()).includes(summary));
    assert.equal(
      await page.locator('#detail .project-home').getAttribute('href'),
      '/projects?project=luna#work/QA-001',
    );
    await click('Cerrar');
    await page.getByRole('link', { name: 'Todos los proyectos' }).click();
    await page.locator('.op-metrics').waitFor();
    for (const [link, button] of [
      ['Clientes de Taller Luna', 'Clientes'],
      ['Configuración de Taller Luna', 'Configuración'],
      ['+ Agregar sitio', '+ Agregar sitio'],
    ]) {
      await page.getByRole('link', { name: link, exact: true }).click();
      await page.locator('#ad-settings').waitFor();
      assert.equal(await btn(page, button).getAttribute('aria-expanded'), 'true');
      assert.equal(await page.inputValue('[aria-label="Cambiar de proyecto"]'), 'luna');
      await fits();
      await page.getByRole('link', { name: 'Todos los proyectos' }).click();
      await page.locator('.op-metrics').waitFor();
    }
    overviewStatus = 503;
    await click('Actualizar');
    await btn(page, 'Volver a intentar').waitFor();
    assert.ok(!(await page.innerText('body')).includes('Taller Luna'));
    overviewStatus = 200;
    await click('Volver a intentar');
    await page.locator('.op-metrics').waitFor();
    overviewStatus = 403;
    await click('Actualizar');
    await page.locator('#login').waitFor();
    assert.equal(await page.textContent('#overview'), '');
    admin = false;
    await page.goto(origin + '/board?project=luna');
    await page.locator('#review').waitFor();
    assert.equal(await page.locator('.project-home').count(), 0);
    assert.equal(writes, 0);
    assert.deepEqual(errors, []);
    console.log('Project overview and navigation OK', width);
  } catch (e) {
    console.error('Synthetic test errors', errors);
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
