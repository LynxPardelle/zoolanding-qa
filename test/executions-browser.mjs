// Synthetic sessions, projects and assistant progress. All traffic stays in this process.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

const origin = 'https://qa.example.test';
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === webkit ? {} : { channel: 'chrome' });
const start = '2026-11-18T16:30:00.000Z';
const now = '2026-11-18T17:15:00.000Z';
function ticket(n, assistant, assistantMode, status) {
  const t = {
    id: 'QA-' + String(n).padStart(3, '0'),
    priority: 'medium',
    impact: 'medium',
    checkedAt: '',
    status: 'doing',
    issue: '',
    pr: '',
    issueState: '',
    prState: '',
    context: ['Inicio · Navegación', 'Catálogo · Buscador', 'Contacto · Mensaje'][n - 1],
    revision: 3,
    workVersion: n,
    waiting: false,
    updatedAt: now,
    due: '',
    assignee: 'equipo-' + n,
    assistant,
    assistantMode,
    expected: 'Solicitud privada',
    note: 'Nota interna',
  };
  if (status) {
    const first = {
      sequence: 1,
      status: 'running',
      at: start,
      passed: 0,
      failed: 0,
      skipped: 0,
      summary: '',
    };
    const last = {
      sequence: 2,
      status,
      at: now,
      passed: 18,
      failed: status === 'blocked' ? 2 : 0,
      skipped: 1,
      summary: status === 'blocked' ? 'Se detectaron fallos en las pruebas.' : 'Se ejecutaron pruebas.',
    };
    t.execution = {
      executionId: crypto.randomUUID(),
      revision: 3,
      workVersion: n,
      assistant,
      assistantMode,
      startedAt: start,
      updatedAt: now,
      ...(status === 'running' ? first : last),
      stale: false,
      history: status === 'running' ? [first] : [first, last],
    };
  }
  return t;
}
function project(id, title, tickets, options = {}) {
  return {
    id,
    title,
    domain: id + '.example.test',
    enabled: true,
    unreadable: false,
    endsAt: null,
    tickets,
    repos: [],
    ...options,
  };
}

async function exercise(width) {
  const page = await browser.newPage({
    viewport: { width, height: width === 320 ? 568 : 880 },
    isMobile: width < 600,
    hasTouch: width < 600,
    serviceWorkers: 'block',
    timezoneId: 'Asia/Tokyo',
  });
  const errors = [];
  const csrf = crypto.randomUUID();
  page.setDefaultTimeout(12000);
  page.on('pageerror', (e) => errors.push(e.message));
  const prior = ticket(3, 'Gemini CLI', 'review', 'testing');
  prior.execution.stale = true;
  prior.workVersion++;
  prior.assistant = 'ChatGPT';
  prior.assistantMode = 'implement';
  const checking = ticket(1, 'Claude', 'implement', 'testing');
  const projects = [
    project('alfa', 'Estudio del Sur', [
      ticket(1, 'Gemini', 'implement', 'blocked'),
      ticket(2, 'Claude', 'review', 'review'),
      prior,
    ]),
    project('beta', 'Revista del Norte', [
      checking,
      ticket(2, 'ChatGPT', 'investigate', 'running'),
      ticket(3, 'Gemini CLI', 'review'),
    ]),
    project('gamma', 'Tienda', [ticket(1, 'Claude', 'implement', 'running')], { enabled: false }),
  ];
  let reads = 0,
    writes = 0,
    failure = 0,
    display = projects;
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value) => {
          window.copied = value;
        },
      },
    });
    window.visibility = (hidden) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    };
  });
  await page.clock.install();
  await page.route('**/*', async (route) => {
    try {
      const req = route.request();
      const url = new URL(req.url());
      assert.equal(url.origin, origin);
      const file = url.pathname === '/projects' ? 'index.html' : url.pathname.slice(1);
      if (file === 'favicon.ico') return route.fulfill({ status: 204 });
      if (/^[a-z-]+\.(html|css|js)$/.test(file))
        return route.fulfill({
          contentType:
            'text/' + (file.endsWith('.js') ? 'javascript' : file.split('.')[1]) + '; charset=utf-8',
          body: readFileSync(new URL('../web/' + file, import.meta.url), 'utf8').replace(
            '__QA_STAGE__',
            'testing',
          ),
          headers: {
            'Content-Security-Policy':
              "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data: blob:",
          },
        });
      if (file === 'api/work') {
        assert.equal(req.method(), 'GET');
        assert.equal(url.search, '?project=alfa');
        reads++;
        if (failure) return route.fulfill({ status: failure, json: { error: 'Consulta no disponible.' } });
        return route.fulfill({
          json: {
            project: 'alfa',
            stage: 'testing',
            role: 'operator',
            csrf,
            now: Math.floor(Date.parse(now) / 1000),
            expires: Date.parse(now) + 900000,
            registryVersion: 3,
            today: '2026-11-18',
            projects: display,
            collaborators: [],
            me: 'equipo-1',
            github: { connected: true, automatic: true },
          },
        });
      }
      assert.equal(file, 'api/execution-cancel');
      assert.equal(req.method(), 'POST');
      assert.equal(req.headers()['x-qa-csrf'], csrf);
      const run = checking.execution;
      assert.deepEqual(req.postDataJSON(), {
        project: 'beta',
        id: 'QA-001',
        revision: 3,
        workVersion: 1,
        executionId: run.executionId,
        sequence: run.sequence,
      });
      writes++;
      if (writes === 1)
        return route.fulfill({ status: 409, json: { error: 'Cambió la tarea. Actualiza el tablero.' } });
      run.status = 'cancelled';
      run.sequence++;
      run.summary = 'Cancelada por el equipo.';
      run.history.push({ ...run, history: [], at: now });
      return route.fulfill({ json: { ok: true } });
    } catch (error) {
      errors.push(error.message);
      return route.abort();
    }
  });
  const base = origin + '/projects?project=alfa';
  const tab = (name) => page.locator('.ex-tab[data-kind="' + name + '"]');
  const cards = page.locator('.ex-card');
  const stage = (name) => cards.and(page.locator('[data-stage="' + name + '"]'));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const poll = async () => {
    const before = reads;
    const response = page.waitForResponse((r) => r.url().includes('/api/work'));
    await page.clock.fastForward(61000);
    await response;
    assert.equal(reads, before + 1);
  };
  const screen = async (name) => {
    await page.evaluate(() => scrollTo(0, 0));
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      name + ' overflow',
    );
    if (process.env.QA_EXECUTION_SHOTS && width !== 320) {
      await page.screenshot({
        path: process.env.QA_EXECUTION_SHOTS + '/Ejecuciones-' + name + '-' + width + '.png',
        fullPage: true,
      });
      if (width === 1440 && name !== 'Resumen')
        await cards.first().screenshot({ path: process.env.QA_EXECUTION_SHOTS + '/Ficha-' + name + '.png' });
    }
  };
  try {
    await page.goto(base + '#work');
    await page.getByRole('link', { name: 'Ejecuciones de IA' }).click();
    await stage('blocked').waitFor();
    assert.equal(await cards.count(), 8);
    assert.equal(await tab('active').locator('b').innerText(), '2');
    assert.equal(
      await stage('review').locator('a').first().getAttribute('href'),
      '/board?project=alfa#ticket=QA-002',
    );
    assert.equal(
      await stage('testing').locator('a').last().getAttribute('href'),
      '/projects?project=beta#work/QA-001',
    );
    assert.equal(await stage('paused').locator('button').count(), 0);
    assert.equal(await stage('stale').locator('button').count(), 0);
    assert.doesNotMatch(await page.innerText('.executions'), /Solicitud privada|Nota interna|undefined/);
    assert.match(await stage('blocked').innerText(), /11:15 CT/);
    await screen('Resumen');
    await tab('blocked').click();
    await stage('blocked').locator('summary').click();
    await screen('Bloqueo');
    await tab('assigned').click();
    await page.getByRole('combobox', { name: 'Proyecto' }).selectOption('beta');
    const prompt = stage('assigned').filter({ hasText: 'Revista del Norte' });
    await prompt.locator('summary').click();
    await screen('Instrucciones');
    await prompt.locator('button').click();
    await prompt.getByText(/Texto copiado/).waitFor();
    const copied = await page.evaluate(() => window.copied);
    assert.match(
      copied,
      /qa_start_execution con {"project":"beta","id":"QA-003","revision":3,"workVersion":3}/,
    );
    assert.match(copied, /qa_report_execution/);
    assert.match(copied, /sin editar archivos/);
    assert.doesNotMatch(copied, /Revista|equipo-3|Contacto|privada|interna/);
    await button('Limpiar filtros').click();
    await page.getByRole('combobox', { name: 'Proyecto' }).selectOption('beta');
    await page.getByRole('combobox', { name: 'Asistente IA' }).selectOption('Claude');
    const search = page.getByRole('searchbox');
    await search.fill('navegacion');
    assert.equal(await cards.count(), 1);
    await stage('testing').locator('summary').click();
    await screen('Pruebas');
    await search.focus();
    await page.evaluate(() => window.visibility(true));
    const before = reads;
    await page.clock.fastForward(61000);
    assert.equal(reads, before);
    checking.execution.passed = 21;
    await page.evaluate(() => window.visibility(false));
    await poll();
    await page.locator('.ex-passed b').filter({ hasText: '21' }).waitFor();
    assert.equal(await search.inputValue(), 'navegacion');
    assert.ok(await search.evaluate((el) => document.activeElement === el));
    assert.equal(await page.locator('.ex-record[open] li').count(), 2);
    failure = 503;
    await poll();
    await page.getByText(/Sin actualización/).waitFor();
    failure = 0;
    const stop = button('Cancelar ejecución');
    page.once('dialog', (dialog) => dialog.dismiss());
    await stop.click();
    assert.equal(writes, 0);
    page.once('dialog', (dialog) => dialog.accept());
    await stop.click();
    await page.getByText(/Cambió la tarea/).waitFor();
    assert.ok(await stop.isDisabled());
    await poll();
    await stop.waitFor();
    page.once('dialog', (dialog) => dialog.accept());
    await stop.click();
    await stage('cancelled').waitFor();
    assert.equal(writes, 2);
    assert.equal(await stop.count(), 0);
    await button('Limpiar filtros').click();
    const volume = project(
      'delta',
      'Galería',
      Array.from({ length: 14 }, (_, i) => ticket(i + 1, 'Claude', 'review')),
    );
    display = [
      volume,
      ...['unreadable', 'deferred', 'expired'].map((id) =>
        project(id, id === 'deferred' ? 'Pendiente' : 'Oculto', [checking], {
          [id]: true,
          ...(id === 'expired' && { endsAt: 1 }),
        }),
      ),
    ];
    await poll();
    await page.getByText(/Algunos proyectos/).waitFor();
    assert.equal(await cards.count(), 12);
    assert.doesNotMatch(await page.innerText('.executions'), /Oculto/);
    assert.equal(
      await page.getByRole('link', { name: 'Cargar primero Pendiente' }).getAttribute('href'),
      '/projects?project=deferred#executions',
    );
    await button('Siguiente').click();
    assert.equal(await cards.count(), 2);
    display = [project('alfa', 'Estudio del Sur', [])];
    await poll();
    await page.getByText('Sin encargos de IA').waitFor();
    await page.getByRole('link', { name: '← Mi trabajo' }).click();
    await page.locator('.work').waitFor();
    const after = reads;
    await page.clock.fastForward(61000);
    assert.equal(reads, after);
    await page.getByRole('link', { name: 'Ejecuciones de IA' }).click();
    await page.getByText('Sin encargos de IA').waitFor();
    failure = 401;
    await poll();
    await page.locator('#login').waitFor({ state: 'visible' });
    const loggedOut = reads;
    await page.clock.fastForward(61000);
    assert.equal(reads, loggedOut);
    assert.equal(await page.locator('.executions').count(), 0);
    assert.deepEqual(errors, []);
    console.log(engine.name(), width, 'OK');
  } finally {
    await page.close();
    if (errors.length) console.error(errors);
  }
}
try {
  for (const width of [1440, 390, 320]) await exercise(width);
} finally {
  await browser.close();
}
