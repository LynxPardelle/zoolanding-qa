// Synthetic manager and mailbox. All browser requests are intercepted.
import { randomInt } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

const origin = 'https://qa.example.test';
const html = `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/qa.css"><link rel="stylesheet" href="/overview.css">
<link rel="stylesheet" href="/work.css"></head>
<body><main><section id="overview"><section class="work">
<button id="preferences">Avisos de asignación</button></section></section></main>
<script type="module" src="/fixture.js"></script></body></html>`;
const script = `
import { openAssignmentMail } from './assignment-mail.js';
const root = document.querySelector('#overview');
document.querySelector('#preferences').onclick = () => openAssignmentMail({
 root, request: async (body) => {
  const response = await fetch('/api/assignment-mail', {method:'POST',body:JSON.stringify(body)});
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), {status: response.status});
  return result;
 }
});
`;
const assets = new Map(
  ['qa.css', 'work.css', 'overview.css', 'assignment-mail.js'].map((file) => [
    '/' + file,
    {
      contentType: file.endsWith('.css') ? 'text/css' : 'text/javascript',
      body: readFileSync('web/' + file, 'utf8'),
    },
  ]),
);
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === webkit ? {} : { channel: 'chrome' });
async function exercise(width) {
  const page = await browser.newPage({
    viewport: { width, height: width === 320 ? 568 : 840 },
    isMobile: width < 600,
    hasTouch: width < 600,
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(6500);
  const calls = [],
    errors = [];
  page.on('pageerror', (e) => errors.push(e.name));
  const state = {
    ok: true,
    registered: true,
    available: true,
    active: false,
    pending: false,
    unconfirmed: false,
  };
  const email = 'test@example.test',
    code = '0' + String(randomInt(1000000, 10000000));
  let fail = true;
  await page.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    const path = url.pathname;
    if (url.origin !== origin || url.search) {
      errors.push('external');
      return route.abort();
    }
    if (path === '/projects') return route.fulfill({ contentType: 'text/html', body: html });
    if (path === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: script });
    if (assets.has(path)) return route.fulfill(assets.get(path));
    if (path !== '/api/assignment-mail' || req.method() !== 'POST') {
      errors.push('path');
      return route.abort();
    }
    const data = req.postDataJSON();
    calls.push(data.action);
    if (fail) {
      fail = false;
      return route.fulfill({ status: 409, json: { error: 'Vuelve a consultar.' } });
    }
    if (data.action === 'request') {
      if (data.email !== email) errors.push('mail');
      state.pending = true;
    }
    if (data.action === 'confirm') {
      if (data.code !== code) return route.fulfill({ status: 400, json: { error: 'Código incorrecto.' } });
      state.active = true;
      state.pending = false;
    }
    if (data.action === 'disable') {
      state.active = false;
      state.pending = false;
    }
    return route.fulfill({ json: state });
  });
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  const open = () => click('Avisos de asignación');
  const dialog = page.getByRole('dialog');
  const fit = async () => {
    assert.equal(
      await dialog.evaluate(
        (d) => d.scrollWidth <= d.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      true,
    );
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    assert.ok(!(await dialog.innerText()).includes(email));
  };
  const close = async () => {
    await click('Cerrar');
    await dialog.waitFor({ state: 'detached' });
  };
  try {
    await page.goto(origin + '/projects#work');
    await open();
    await click('Volver a consultar');
    const address = page.getByLabel('Tu correo de trabajo');
    await address.fill(email);
    await fit();
    await click('Enviar código');
    const proof = page.getByLabel('Código de 8 dígitos');
    await proof.waitFor();
    await fit();
    await proof.fill('11111111');
    await click('Confirmar avisos');
    await page.getByText('Código incorrecto.').waitFor();
    assert.equal(await proof.inputValue(), '');
    await close();
    await open();
    await proof.fill(code);
    await click('Confirmar avisos');
    await page.getByText(/Avisos activos/).waitFor();
    await fit();
    state.unconfirmed = true;
    await close();
    await open();
    await page.getByText(/No pudimos confirmar/).waitFor();
    await click('Desactivar avisos');
    await page.getByText(/Avisos desactivados/).waitFor();
    await address.fill(email);
    await click('Enviar código');
    await click('Usar otro correo o solicitar otro código');
    await address.waitFor();
    await close();
    await open();
    await click('Cancelar verificación');
    await address.waitFor();
    await close();
    state.registered = false;
    await open();
    await page.getByText(/registra tu alias/).waitFor();
    assert.equal(await dialog.locator('input').count(), 0);
    await fit();
    await close();
    state.available = false;
    await open();
    await page.getByText(/envíos por correo están en pausa/).waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(
      calls.filter((x) => x !== 'status'),
      ['request', 'confirm', 'confirm', 'disable', 'request', 'disable'],
    );
    assert.deepEqual(errors, []);
    console.log('Assignment preferences OK', engine.name(), width);
  } finally {
    await page.close();
  }
}
try {
  for (const width of [1440, 390, 320]) await exercise(width);
} finally {
  await browser.close();
}
