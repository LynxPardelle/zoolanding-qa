import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
const origin = 'https://test.example.test';
const config = {
  enabled: true,
  origin,
  portal: 'https://qa-test.example.test',
  project: 'myapp',
  pages: [
    { id: 'home', path: '/', title: 'Inicio', controls: [{ id: 'help', type: 'button', label: 'Ayuda' }] },
  ],
};
try {
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: 780 },
      hasTouch: width < 600,
      isMobile: width < 600,
    });
    page.setDefaultTimeout(16000);
    const calls = [];
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== origin) {
        calls.push(u.origin);
        return route.abort();
      }
      if (u.pathname === '/index.mjs')
        return route.fulfill({ contentType: 'text/javascript', body: readFileSync('sdk/index.mjs') });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<meta name="viewport" content="width=device-width,initial-scale=1"><button data-qa-target="help" style="height:70px;width:160px" onclick="window.activated=true">Ejemplo</button><input value="demo"><script type=module>import {mountQa} from '/index.mjs';window.dispose=mountQa(${JSON.stringify(config)});</script>`,
      });
    });
    const button = (label) => page.getByRole('button', { name: label, exact: true });
    await page.goto(origin + '/?qa=send&qa=send');
    assert.equal(await page.locator('#launch').count(), 0);
    await page.goto(origin + '/?qa=send&ignored=demo');
    await button('Solicitar cambio').click();
    await page.locator('#element').selectOption('help');
    const link = page.getByRole('link');
    assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(
      await link.getAttribute('href'),
      config.portal + '/report?project=myapp&page=home&target=help&width=' + width,
    );
    await button('Señalar en la página').click();
    if (width === 1440) await page.mouse.click(85, 38);
    else await page.touchscreen.tap(85, 38);
    await page.getByRole('link', { name: 'Confirmar y abrir reporte' }).waitFor();
    const url = new URL(await link.getAttribute('href'));
    assert.equal(url.searchParams.get('target'), 'help');
    assert.equal(url.searchParams.get('pinWidth'), '160');
    assert.equal(url.searchParams.size, 8);
    assert.ok(!url.href.includes('demo'));
    assert.equal(await page.evaluate(() => !!window.activated), false);
    await page.locator('#element').selectOption('page');
    assert.equal(new URL(await link.getAttribute('href')).searchParams.size, 4);
    await button('Cerrar').click();
    await page.evaluate(() => history.pushState({}, '', '/other?qa=send'));
    await button('Solicitar cambio').click();
    assert.equal(await page.locator('#launch').count(), 0);
    await page.evaluate(() => window.dispose());
    assert.deepEqual(calls, []);
    await page.close();
    console.log(engine.name(), width, 'SDK OK');
  }
} finally {
  await browser.close();
}
