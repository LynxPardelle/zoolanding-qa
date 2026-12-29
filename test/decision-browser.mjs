// In-memory fixtures only. All browser traffic, including the reviewed site, is intercepted.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

const origin = 'https://qa.example.invalid';
const reviewUrl = 'https://landing.example.invalid/menu?qa=send';
const files = new Map(
  ['qa.css', 'decision.css', 'decision.js'].map((file) => [
    '/' + file,
    {
      contentType: file.endsWith('.css') ? 'text/css' : 'application/javascript',
      body: readFileSync(new URL('../web/' + file, import.meta.url), 'utf8'),
    },
  ]),
);
const html = `<!doctype html><html lang="es"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/qa.css"><link rel="stylesheet" href="/decision.css">
<main class="box"><div id="mine"><article id="report-QA-003" tabindex="-1"></article></div></main>
<script type="module" src="/fixture.js"></script></html>`;
const fixture = `
import { decisionPanel } from './decision.js';
const article = document.querySelector('article');
window.mount = settings => {
  window.calls = [];
  window.current = settings.ticket;
  window.loads = 0;
  const api = async (path,body) => {
    window.calls.push([path,body]);
    if (settings.wait) await new Promise(resolve => window.finish = resolve);
    if (typeof settings.failure === 'number') throw Object.assign(Error('Dato interno'), {status:settings.failure});
    const {decision,revision,comment} = body;
    const {decisions, summary} = window.current;
    const at = '2026-01-11T14:30:10.000Z';
    window.current = {...window.current, status:decision === 'approve' ? 'done' : 'doing',
      revision:revision+1, summary: undefined, decisions: [...decisions,{decision, revision, comment, summary, at}]};
  };
  const run = fn => fn();
  const draw = () => article.replaceChildren(decisionPanel({...settings,ticket:window.current,api,run,load}));
  const load = async () => {
    window.loads++;
    if (settings.failure === 'load') throw Error('Dato interno');
    draw();
  };
  draw();
};
`;

const ticket = {
  id: 'QA-003',
  roundId: 0,
  status: 'awaiting',
  revision: 7,
  summary: 'Aumentamos el tamaño del texto del menú.',
  note: 'Dato interno',
  decisions: [
    {
      revision: 4,
      decision: 'changes',
      comment: 'Más grande, por favor.',
      summary: 'Ajustamos el menú.',
      at: '2026-01-10T20:20:10.000Z',
    },
  ],
};
const browserType = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await browserType.launch(browserType === chromium ? { channel: 'chrome' } : {});

async function exercise(width) {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 568 : 860 },
    locale: 'es-MX',
    hasTouch: width < 600,
    isMobile: width < 600,
    serviceWorkers: 'block',
  });
  const errors = [];
  try {
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (files.has(url.pathname)) return route.fulfill(files.get(url.pathname));
        if (url.pathname === '/start') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname === '/fixture.js')
          return route.fulfill({ contentType: 'application/javascript', body: fixture });
        if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
      }
      errors.push('unexpected request');
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror', () => errors.push('page error'));
    await page.goto(origin + '/start');
    const render = (overrides = {}, settings = {}) =>
      page.evaluate((values) => window.mount(values), {
        ticket: { ...ticket, ...overrides },
        operator: false,
        locked: false,
        reviewUrl,
        ...settings,
      });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const click = (name) => button(name).click();
    const count = (selector) => page.locator(selector).count();
    const content = () => page.locator('main').innerText();
    const calls = () => page.evaluate(() => window.calls);
    const field = page.getByRole('textbox');
    const fit = async () =>
      assert.ok(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth + 1 &&
            [...document.querySelectorAll('button, a, textarea')].every(
              (node) => node.getBoundingClientRect().height >= 44,
            ),
        ),
      );

    for (const roundId of [undefined, null, -1, '1', 1.5]) {
      await render({ roundId });
      assert.equal(await count('.qa-decision'), 0);
      await render({ roundId, status: 'done' });
      assert.doesNotMatch(await content(), /Aprobado/);
    }
    for (const settings of [{ operator: true }, { locked: true }]) {
      await render({ roundId: 1 }, settings);
      assert.match(await content(), /Cambio verificado por el equipo/);
      assert.match(await content(), settings.operator ? /decisión del cliente/ : /solo lectura/);
      assert.equal(await count('button, textarea, form'), 0);
      await page.locator('summary').click();
      assert.match(await content(), /Más grande/);
      assert.doesNotMatch(await content(), /Dato interno|Aprobado/);
      await fit();
    }
    for (const reviewUrl of [undefined, 'javascript:void(0)', 'http://landing.example.invalid/']) {
      await render({}, { reviewUrl });
      assert.equal(await count('a'), 0);
    }
    await render({ summary: '<b>texto</b>' + 'y'.repeat(470) });
    assert.equal(await count('.qa-decision > p b'), 0);
    assert.match(await content(), /<b>texto/);
    await fit();

    await render();
    const link = page.getByRole('link');
    assert.equal(await link.getAttribute('href'), reviewUrl);
    assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await link.getAttribute('target'), '_blank');
    await click('Aprobar cambio');
    assert.equal(await count('.qa-deciding'), 1);
    assert.equal(await field.getAttribute('maxlength'), '500');
    await field.fill('Cancelar esta aprobación.');
    await click('Cancelar');
    assert.equal(await count('.qa-deciding, textarea'), 0);
    await click('Pedir ajustes');
    assert.equal(await field.inputValue(), '');
    await field.press('Escape');
    assert.equal(await count('.qa-deciding'), 0);
    await click('Pedir ajustes');
    for (const comment of ['   ', '<b>texto</b>']) {
      await field.fill(comment);
      await click('Confirmar ajustes');
      assert.equal(await field.getAttribute('aria-invalid'), 'true');
    }
    await fit();
    assert.deepEqual(await calls(), []);
    const comment = 'Me gustaría ver el botón arriba.\n' + 'y'.repeat(440);
    await field.fill('  ' + comment + '  ');
    await click('Confirmar ajustes');
    assert.deepEqual(await calls(), [
      ['decision', { id: ticket.id, revision: 7, decision: 'changes', comment }],
    ]);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'report-' + ticket.id);
    assert.match(await content(), /Ajustes solicitados/);
    assert.equal(await count('button, textarea'), 0);
    await page.locator('summary').click();
    assert.match(await page.locator('li').first().innerText(), /Revisión 7/);
    assert.equal(await count('time'), 2);
    await fit();

    await render({}, { wait: true });
    await click('Aprobar cambio');
    await fit();
    await button('Confirmar aprobación').evaluate((node) => {
      node.click();
      node.click();
    });
    assert.deepEqual(await calls(), [
      ['decision', { id: ticket.id, revision: 7, decision: 'approve', comment: '' }],
    ]);
    assert.ok(await button('Cancelar').isDisabled());
    await page.evaluate(() => window.finish());
    await page.getByText('Aprobado por el cliente').waitFor();
    assert.equal(await count('.qa-deciding, button'), 0);
    const approved = await page.evaluate(() => window.current);
    await render(approved, { operator: true });
    await page.locator('summary').click();
    assert.match(await content(), /Aprobación · Revisión 7/);
    assert.match(await content(), /Aprobado por el cliente/);
    assert.doesNotMatch(await content(), /Dato interno/);
    await fit();
    await render({ ...approved, status: 'doing' });
    assert.match(await content(), /Reporte reabierto/);
    assert.doesNotMatch(await content(), /Aprobado por el cliente/);

    for (const failure of [400, 409, 429, 503, 'load']) {
      await render({}, { failure });
      await click('Aprobar cambio');
      await field.fill('Gracias');
      await click('Confirmar aprobación');
      assert.equal((await calls()).length, 1);
      assert.equal(await field.inputValue(), 'Gracias');
      assert.doesNotMatch(await content(), /Dato interno/);
      if ([400, 429].includes(failure)) {
        assert.equal(await count('.qa-deciding'), 1);
        await click('Cancelar');
      } else {
        assert.equal(await count('button'), 0);
        assert.match(await content(), failure === 'load' ? /Decisión guardada/ : /Actualizar/);
      }
      await fit();
    }
    await render({}, { wait: true });
    await click('Pedir ajustes');
    await field.fill('Nuevo ajuste');
    await click('Confirmar ajustes');
    await page.evaluate(() => {
      document.querySelector('main').replaceChildren();
      window.finish();
    });
    assert.equal(await page.evaluate(() => window.loads), 0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}
try {
  for (const width of [1440, 390, 320]) {
    await exercise(width);
    console.log('Verified proposal, approval, adjustments and review history', browserType.name(), width);
  }
} finally {
  await browser.close();
}
