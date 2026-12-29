// Synthetic module harness. No live projects, sessions or API calls.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

const origin = 'https://qa.example.invalid';
const html =
  '<!doctype html><html lang="es-MX"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/qa.css"><link rel="stylesheet" href="/rounds.css"><main><div id="panel"></div></main><script type="module" src="/fixture.js"></script></html>';
const fixture = String.raw`
import { mountRounds } from './rounds.js';
const root = document.getElementById('panel');
const state = window.fixture = {
  rounds: { version: 0, manage: true, items: [] },
  tickets: [{status:'done'}, {roundId:0, status:'new'}],
  calls: [], filter: '', loads: 0, errors: []
};
const run = async fn => {
  try { await fn(); } catch(e) {
    state.errors.push(e.status);
    if ([401, 403, 410].includes(e.status)) state.cleanup();
  }
};
async function api(path, body) {
  state.calls.push({path, ...body});
  if (state.delay) await new Promise(resolve => { state.resume = resolve; });
  if (state.failure) throw Object.assign(new Error('Private error'), {status:state.failure});
  const items = state.rounds.items;
  if (body.action === 'open') {
    items.push({id:items.length+1, name:body.name, release:body.release, phase:'open', openedAt:'2025-02-05T16:00:00Z'});
  } else {
    items.at(-1).phase = {review:'review',resume:'open',close:'closed'}[body.action];
    if (body.action === 'close') items.at(-1).closedAt = '2025-02-06T16:00:00Z';
  }
  state.rounds.version++;
  return {ok:true};
}
async function load() {
  state.loads++;
  if (state.failedRead) throw Error('Private error');
  state.cleanup = mountRounds({
    root, rounds: state.rounds, tickets: state.tickets, selected:state.filter,
    onFilter: value => {
      if (state.editing) return false;
      state.filter = value;
    }, api, run, load
  });
}
state.refresh = load;
await load();
`;
const files = new Map([
  ['/start', { contentType: 'text/html', body: html }],
  ['/fixture.js', { contentType: 'application/javascript', body: fixture }],
  ['/favicon.ico', { status: 204 }],
]);
for (const file of ['rounds.js', 'qa.css', 'rounds.css']) {
  files.set('/' + file, {
    contentType: file.endsWith('.css') ? 'text/css' : 'application/javascript',
    body: readFileSync(new URL('../web/' + file, import.meta.url), 'utf8'),
  });
}

const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
async function exercise(width, height) {
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: width < 600,
    hasTouch: width < 600,
    locale: 'es-MX',
    serviceWorkers: 'block',
  });
  const errors = [];
  try {
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin && files.has(url.pathname) && !url.search)
        return route.fulfill(files.get(url.pathname));
      errors.push('Unexpected request');
      return route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', () => errors.push('Page error'));
    page.setDefaultTimeout(20000);
    await page.goto(origin + '/start');
    const button = (name) => page.getByRole('button', { name, exact: true });
    const click = (name) => button(name).click();
    const body = () => page.locator('#panel').textContent();
    const fit = async () =>
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const calls = () => page.evaluate(() => fixture.calls);
    const refresh = () => page.evaluate(() => fixture.refresh());
    const name = page.locator('#round-name');
    const release = page.locator('#round-release');
    const filter = page.locator('#round-filter');
    const choose = async (value) => {
      await filter.selectOption(value);
      assert.equal(await page.evaluate(() => fixture.filter), value);
    };
    await click('Abrir primera ronda');
    await fit();
    assert.match(await body(), /30 días/);
    assert.equal(await name.getAttribute('maxlength'), '60');
    assert.equal(await release.getAttribute('maxlength'), '30');
    await name.fill('Borrador');
    await release.fill('v1');
    await page.evaluate(() => (fixture.draft = Array.from(document.querySelectorAll('input'))));
    await release.press('Escape');
    assert.ok(await page.evaluate(() => fixture.draft.every((i) => !i.value && !i.isConnected)));
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Abrir primera ronda');
    await click('Abrir primera ronda');
    await name.fill('   ');
    await click('Confirmar apertura');
    assert.deepEqual(await calls(), []);
    await name.fill('  Inicio  ');
    await release.fill('  v1  ');
    await page.evaluate(() => (fixture.failure = 400));
    await click('Confirmar apertura');
    assert.match(await body(), /Revisa el nombre/);
    assert.ok(!/Private error/.test(await body()));
    await page.evaluate(() => (fixture.failure = 0));
    await click('Confirmar apertura');
    const opening = { path: 'rounds', action: 'open', name: 'Inicio', release: 'v1', version: 0 };
    assert.deepEqual(await calls(), [opening, opening]);
    assert.match(await body(), /En recepción/);
    assert.match(await body(), /Sin reportes en esta ronda/);
    await choose('legacy');
    await choose('0');
    await page.evaluate(() => (fixture.editing = true));
    await filter.selectOption('1');
    assert.equal(await filter.inputValue(), '0');
    assert.equal(await page.evaluate(() => fixture.filter), '0');
    await page.evaluate(() => (fixture.editing = false));
    await choose('1');
    await page.evaluate(() => {
      fixture.tickets.push({ roundId: 1, status: 'awaiting' }, { roundId: 1, status: 'done' });
      return fixture.refresh();
    });
    assert.equal(await filter.inputValue(), '1');
    assert.equal(await page.getByRole('progressbar').evaluate((el) => el.position), 0.5);
    await click('Pasar a revisión');
    await click('Cancelar');
    await click('Pasar a revisión');
    await click('Confirmar revisión');
    assert.match(await body(), /1 de 2 aprobados/);
    assert.match(await body(), /Pendientes de aprobación/);
    assert.ok(await button('Cerrar ronda').isDisabled());
    await fit();
    await click('Retomar recepción');
    await click('Confirmar recepción');
    await click('Pasar a revisión');
    await click('Confirmar revisión');
    await page.evaluate(() => {
      fixture.tickets[2].status = 'done';
      return fixture.refresh();
    });
    await click('Cerrar ronda');
    assert.match(await body(), /cierre es definitivo/);
    assert.match(
      await button('Confirmar cierre').getAttribute('aria-describedby'),
      /round-effect round-deadline/,
    );
    await click('Confirmar cierre');
    assert.match(await body(), /Cerrada/);
    const history = ['review', 'resume', 'review', 'close'].map((action, i) => ({
      path: 'rounds',
      action,
      id: 1,
      version: i + 1,
    }));
    assert.deepEqual((await calls()).slice(2), history);
    await click('Abrir siguiente ronda');
    const long = 'R'.repeat(60);
    await name.fill(long);
    await click('Confirmar apertura');
    assert.deepEqual((await calls()).at(-1), {
      path: 'rounds',
      action: 'open',
      version: 5,
      name: long,
      release: '',
    });
    assert.match(await body(), /Sin reportes en esta ronda/);
    await choose('2');
    await fit();
    await click('Pasar a revisión');
    await click('Confirmar revisión');
    assert.ok(await button('Cerrar ronda').isEnabled());
    await page.evaluate(() => {
      fixture.rounds.manage = false;
      fixture.tickets = [{ roundId: 2, status: 'awaiting' }];
      fixture.rounds.items[1].name = '<b>Sin formato</b>';
      return fixture.refresh();
    });
    assert.equal(await page.locator('#panel button,#panel input,#panel b').count(), 0);
    assert.match(await body(), /0 de 1 aprobados/);
    assert.equal(await filter.locator('option').count(), 3);
    await choose('');
    await fit();

    await page.evaluate(() => {
      fixture.rounds.manage = true;
      fixture.failure = 409;
      return fixture.refresh();
    });
    await click('Retomar recepción');
    await click('Confirmar recepción');
    assert.match(await body(), /Pulsa Actualizar/);
    assert.ok(await button('Retomar recepción').isDisabled());
    assert.ok(await button('Cerrar ronda').isDisabled());
    await page.evaluate(() => (fixture.failure = 403));
    await refresh();
    await click('Retomar recepción');
    await click('Confirmar recepción');
    assert.deepEqual(await page.evaluate(() => fixture.errors), [403]);
    assert.equal(await body(), '');
    await page.evaluate(() => {
      fixture.failure = 0;
      return fixture.refresh();
    });
    await page.evaluate(() => {
      fixture.failedRead = true;
    });
    await click('Retomar recepción');
    await click('Confirmar recepción');
    assert.match(await body(), /Cambio guardado/);
    assert.ok(await button('Retomar recepción').isDisabled());
    await page.evaluate(() => {
      fixture.failedRead = false;
      fixture.delay = true;
    });
    await refresh();
    await click('Pasar a revisión');
    const reads = await page.evaluate(() => fixture.loads);
    await click('Confirmar revisión');
    assert.ok(await button('Confirmar revisión').isDisabled());
    await page.evaluate(async () => {
      fixture.cleanup();
      fixture.resume();
      await Promise.resolve();
    });
    assert.equal(await body(), '');
    assert.equal(await page.evaluate(() => fixture.loads), reads);
    await page.evaluate(() => {
      fixture.rounds.items = [{ id: 100, phase: 'closed', name: 'Final' }];
      return fixture.refresh();
    });
    assert.match(await body(), /límite de 100 rondas/);
    assert.equal(await page.locator('#panel button').count(), 0);
    await page.evaluate(() => {
      fixture.rounds = { version: 0, items: [], manage: true };
      return fixture.refresh();
    });
    await click('Abrir primera ronda');
    await name.fill('Temporal');
    await release.fill('Demo');
    assert.ok(
      await page.evaluate(() => {
        const inputs = Array.from(document.querySelectorAll('input'));
        fixture.cleanup();
        return inputs.length === 2 && inputs.every((i) => !i.isConnected && !i.value);
      }),
    );
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}
try {
  for (const [width, height] of [
    [1440, 960],
    [390, 844],
    [320, 568],
  ]) {
    await exercise(width, height);
    console.log(engine.name(), width, 'round controls, filters, client progress and conflict handling OK');
  }
} finally {
  await browser.close();
}
