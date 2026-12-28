// Isolate every request, including simulated code delivery. Never contact a mail service.
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

const origin = 'https://qa.example.invalid';
const files = new Map(
  ['qa.css', 'alerts.css', 'alerts.js'].map((file) => [
    '/' + file,
    {
      contentType: file.endsWith('.css') ? 'text/css' : 'application/javascript',
      body: readFileSync(new URL('../web/' + file, import.meta.url), 'utf8'),
    },
  ]),
);
const html =
  '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/qa.css"><link rel="stylesheet" href="/alerts.css"><main><div id="panel"></div></main><script type="module" src="/fixture.js"></script></html>';
const script = String.raw`
import {mountAlerts} from './alerts.js';
const root = document.getElementById('panel');
let state, busy, cleanup;
const api = async (path,body) => {
  const response = await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error),{status:response.status});
  return value;
};
const run = async fn => {
  if (busy) return;
  busy = true;
  try { await fn() }
  finally { busy = false }
};
const load = async () => {
  const result = await fetch('/api/state');
  state = await result.json();
  cleanup?.();
  cleanup = mountAlerts({root,alerts:state,api,load,run});
};
window.signout = () => cleanup?.();
window.refresh = load;
await load();
`;
const browserType = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await browserType.launch(browserType === chromium ? { channel: 'chrome' } : {});
const button = (page, name) => page.getByRole('button', { name, exact: true });
async function exercise(width, scope) {
  const context = await browser.newContext({
    viewport: { width, height: width === 320 ? 568 : 860 },
    locale: 'es-MX',
    isMobile: width < 600,
    hasTouch: width < 600,
    serviceWorkers: 'block',
  });
  const email = 'synthetic-' + 'x'.repeat(46) + '@example.invalid';
  const code = '0' + String(randomInt(1000000, 10000000));
  const errors = [],
    calls = [];
  const gate = Promise.withResolvers();

  const alerts = { scope, active: false, pending: false };
  let result = 200,
    wait = false;
  try {
    await context.route('**/*', async (route) => {
      try {
        const req = route.request();
        const url = new URL(req.url());
        assert.ok(
          url.origin === origin && !url.href.includes(code) && !url.href.includes(encodeURIComponent(email)),
        );
        if (files.has(url.pathname)) return route.fulfill(files.get(url.pathname));
        if (url.pathname === '/start') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname === '/fixture.js')
          return route.fulfill({ contentType: 'application/javascript', body: script });
        if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
        if (url.pathname === '/api/state') return route.fulfill({ json: alerts });
        assert.ok(url.pathname === '/api/alerts' && req.method() === 'POST');
        const data = req.postDataJSON();
        if (data.action === 'request') assert.ok(data.email === email && Object.keys(data).length === 2);
        else if (data.action === 'confirm') assert.ok(data.code === code && Object.keys(data).length === 2);
        else assert.deepEqual(data, { action: 'disable' });
        calls.push(data.action);
        if (wait) {
          await gate.promise;
        }
        if (result === 409 || result === 502) alerts.pending = result === 502;
        if (result !== 200) return route.fulfill({ status: result, json: { error: email + ' ' + code } });
        if (data.action === 'request') alerts.pending = true;
        else {
          alerts.pending = false;
          alerts.active = data.action === 'confirm';
        }
        return route.fulfill({ json: { ok: true } });
      } catch {
        errors.push('invalid request');
        return route.abort();
      }
    });
    const page = await context.newPage();
    page.on('pageerror', () => errors.push('page error'));
    page.setDefaultTimeout(30000);
    await page.goto(origin + '/start?project=demo');
    const click = (name) => button(page, name).click();
    const visible = (text) => page.getByText(text, { exact: true }).waitFor({ state: 'visible' });
    const fit = async () =>
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const clean = async () =>
      assert.ok(
        await page.evaluate(
          ([address, otp]) => {
            const html =
              document.body.innerHTML +
              Array.from(document.querySelectorAll('input'), (n) => n.value).join('');
            return (
              !html.includes(address) && !html.includes(otp) && !localStorage.length && !sessionStorage.length
            );
          },
          [email, code],
        ),
      );
    const request = async () => {
      await page.getByLabel(scope === 'client' ? 'Tu correo' : 'Correo del equipo').fill(email);
      await click('Revisar correo');
      await visible(email);
      await fit();
    };
    const confirm = async () => {
      await page.getByLabel('Código de 8 dígitos').fill(code);
      await click('Verificar y activar');
    };
    await visible('Sin activar');
    await click('Avisos por correo');
    await visible(scope === 'team' ? 'Buzón del equipo' : 'Seguimiento de mis reportes');
    await fit();
    await page.locator('input').fill(email);
    await page.keyboard.press('Escape');
    await clean();
    assert.equal(await button(page, 'Avisos por correo').getAttribute('aria-expanded'), 'false');
    await click('Avisos por correo');
    await page.locator('input').fill('incomplete');
    await click('Revisar correo');
    await request();
    await click('Corregir correo');
    assert.ok((await page.locator('input').inputValue()) === email);
    await click('Revisar correo');
    await click('Cerrar');
    await clean();
    assert.deepEqual(calls, []);
    await click('Avisos por correo');
    await request();
    await click('Enviar código');
    await visible('Por confirmar');
    await clean();
    await fit();
    await page.locator('input').fill('123');
    await click('Verificar y activar');
    assert.deepEqual(calls, ['request']);
    result = 400;
    await confirm();
    await page.getByText(/El código no coincide/).waitFor();
    await clean();
    result = 200;
    await confirm();
    await visible('Activos');
    await clean();
    await click('Cambiar correo');
    await request();
    await click('Enviar código');
    await visible('Cambio pendiente');
    await clean();
    await page.getByText(/seguirá activo/).waitFor();
    await click('Pedir otro código');
    await click('Volver');
    await click('Desactivar avisos');
    await click('Volver');
    assert.ok(alerts.active && alerts.pending);
    await click('Desactivar avisos');
    await click('Confirmar baja');
    await visible('Sin activar');
    await page.getByText(/Avisos desactivados/).waitFor();
    assert.deepEqual(calls, ['request', 'confirm', 'confirm', 'request', 'disable']);
    if (width === 390) {
      result = 429;
      await request();
      await click('Enviar código');
      await page.getByText(/Espera unos minutos/).waitFor();
      await clean();
      result = 502;
      await request();
      await click('Enviar código');
      await page.getByText(/No se confirmó el envío/).waitFor();
      await clean();
      result = 409;
      await confirm();
      await visible('Sin activar');
      await page.getByText(/La solicitud cambió/).waitFor();
      await clean();
      result = 200;
      await request();
      await click('Enviar código');
      await click('Cancelar solicitud');
      await click('Confirmar cancelación');
      await visible('Sin activar');
      alerts.active = true;
      alerts.unconfirmed = true;
      await page.evaluate(() => window.refresh());
      await page.getByText(/No se confirmó el envío del último aviso/).waitFor();
      await click('Avisos por correo');
      await click('Cambiar correo');
    }
    wait = true;
    await request();
    const before = calls.length;
    const sent = page.waitForRequest(origin + '/api/alerts');
    await page
      .locator('button')
      .filter({ hasText: 'Enviar código' })
      .evaluate((n) => {
        n.click();
        n.click();
      });
    await sent;
    await clean();
    await page.evaluate(() => window.signout());
    gate.resolve();
    await page.waitForLoadState('networkidle');
    assert.equal(calls.length, before + 1);
    assert.equal(await page.locator('#panel > *').count(), 0);
    await clean();
    assert.deepEqual(errors, []);
  } finally {
    gate.resolve();
    await context.close();
  }
}
try {
  for (const width of [1440, 390, 320]) {
    for (const scope of ['client', 'team']) await exercise(width, scope);
    console.log('Verified opt-in, replacement and revocation', browserType.name(), width);
  }
} finally {
  await browser.close();
}
