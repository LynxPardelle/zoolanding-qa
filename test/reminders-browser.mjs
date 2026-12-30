import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
try {
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: 840 },
      isMobile: width < 600,
      hasTouch: width < 600,
    });
    page.setDefaultTimeout(7000);
    const calls = [];
    let active = false;
    await page.route('**/*', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') {
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/qa.css"><link rel="stylesheet" href="/portal.css"><main id="workspace"><div id="settings"></div></main>
          <script type="module">import { mountReminders } from '/reminders.js';
          const api=async (path,data)=>{const res=await fetch('/api/portal'+path,{method:'POST',body:JSON.stringify(data)});if(!res.ok)throw {status:res.status};return res.json()};
          mountReminders(document.querySelector('#settings'), {reminders:{active:false},project:'first'},api,fn=>fn());</script>`,
        });
      }
      if (path === '/api/portal-reminders') {
        const body = JSON.parse(route.request().postData());
        calls.push(body);
        active = body.action === 'enable' && body.email === 'client@example.test';
        return route.fulfill({ status: active || body.action === 'disable' ? 200 : 400, json: { active } });
      }
      if (['/reminders.js', '/qa.css', '/portal.css'].includes(path))
        return route.fulfill({
          contentType: path.endsWith('.js') ? 'text/javascript' : 'text/css',
          body: readFileSync('web' + path),
        });
      return route.abort();
    });
    await page.goto('https://qa.example.test/');
    await page.locator('summary').click();
    const click = (name) => page.getByRole('button', { name, exact: true }).click();
    await click('Activar recordatorios');
    assert.equal(calls.length, 0);
    await page.fill('input', 'other@example.test');
    await click('Activar recordatorios');
    await page.getByText(/mismo correo/).waitFor();
    await page.fill('input', 'client@example.test');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await click('Activar recordatorios');
    await page.getByText(/Recibirás recordatorios/).waitFor();
    assert.equal(await page.locator('input').count(), 0);
    await click('Desactivar recordatorios');
    await page.getByText(/Dejaste de recibir/).waitFor();
    assert.deepEqual(calls.at(-1), { project: 'first', action: 'disable' });
    assert.equal(active, false);
    await page.close();
  }
  console.log(engine.name(), 'reminders passed');
} finally {
  await browser.close();
}
