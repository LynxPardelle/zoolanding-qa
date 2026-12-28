// Explicit integration exercise against development only. Creates synthetic development tickets.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const portal = 'http://127.0.0.1:4330';
const landing = 'http://127.0.0.1:4331';
const samples = [
  [
    '/?draftDomain=zooberiahsystems.com&draftPageId=default&qa=send',
    'home',
    'Explorar consultoría B2B',
    'heroPrimaryAction',
    'Verificar el texto del enlace principal en ambas pantallas.',
  ],
  [
    '/sitios-web?draftDomain=zooberiahsystems.com&draftPageId=sitios-web&qa=send',
    'sites',
    'Formulario de filtros',
    'landingFilters',
    'Verificar que el filtro muestre una indicación al no encontrar resultados.',
  ],
];
await mkdir('Output/QA', { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const btn = (p, name) => p.getByRole('button', { name, exact: true });
const output = (p, name) => p.screenshot({ path: 'Output/QA/' + name + '.png' });
try {
  for (const [width, height] of [
    [1440, 960],
    [390, 844],
  ]) {
    const ctx = await browser.newContext({
      viewport: { width, height },
      hasTouch: width < 600,
      isMobile: width < 600,
      reducedMotion: 'reduce',
      locale: 'es-MX',
    });
    ctx.setDefaultTimeout(25000);
    const failures = [];
    for (const [path, page, label, target, requested] of samples) {
      const site = await ctx.newPage();
      await site.goto(landing + path, { waitUntil: 'domcontentloaded', timeout: 70000 });
      await btn(site, 'Solicitar cambio').click();
      await btn(site, label).click();
      await output(site, width + '-' + page + '-landing');
      const tab = ctx.waitForEvent('page');
      await site.getByText('Abrir reporte en otra pestaña', { exact: false }).click();
      const p = await tab;
      p.on('pageerror', (e) => failures.push(e.name));
      p.on('response', (r) => {
        if (r.status() >= 400 && !(r.status() === 401 && r.url().includes('/state?')))
          failures.push([new URL(r.url()).pathname, r.status()]);
      });
      await p.waitForURL(portal + '/report?**');
      const u = new URL(p.url());
      assert.deepEqual(Object.fromEntries(u.searchParams), {
        project: 'zooberiah',
        page,
        target,
        width: String(width),
      });
      await p.locator('#reporter').click();
      await p.locator('#capture:visible').waitFor();
      assert.equal(await p.inputValue('#target'), target);
      assert.equal(await p.inputValue('#page'), page);
      assert.equal(await p.evaluate(() => document.referrer), '');
      await p.fill('textarea[name=expected]', requested);
      await output(p, width + '-' + page + '-capture');
      await btn(p, 'Revisar reporte →').click();
      await btn(p, 'Enviar reporte').click();
      await p.locator('#receipt:not(:empty)').waitFor();
      const id = (await p.locator('#receipt').innerText()).split(' ')[0];
      assert.match(id, /^QA-\d{3}$/);
      await p.reload();
      await p.locator('#mine article').filter({ hasText: id }).waitFor();
      await btn(p, 'Salir').click();
      await p.locator('#operator').click();
      await p.locator('#review:visible').waitFor();
      const card = () => p.locator('.task').filter({ hasText: id });
      await card().click();
      await p.selectOption('#status', 'doing');
      await p.fill('[name=assignee]', 'Equipo web');
      await p.fill('[name=note]', 'Nota privada de ensayo');
      await btn(p, 'Guardar tarea').click();
      await p.locator('.doing .task').filter({ hasText: id }).waitFor();
      await card().click();
      await p.locator('summary').click();
      await p.fill('#question textarea', '¿También se revisa en el teléfono?');
      await btn(p, 'Enviar pregunta').click();
      await p.locator('.blocked .task').filter({ hasText: id }).waitFor();
      await btn(p, 'Salir').click();
      await p.locator('#reporter').click();
      const mine = p.locator('#mine article').filter({ hasText: id });
      await mine.locator('textarea').fill('Sí, en las dos vistas.');
      assert.doesNotMatch(await p.locator('body').innerText(), /Nota privada de ensayo/);
      await mine.getByRole('button', { name: 'Enviar respuesta' }).click();
      await mine.getByText('Sí, en las dos vistas.').waitFor();
      await btn(p, 'Salir').click();
      await p.locator('#operator').click();
      await p.locator('.new .task').filter({ hasText: id }).waitFor();
      for (const status of ['doing', 'verify', 'done']) {
        await card().click();
        await p.selectOption('#status', status);
        if (status === 'done')
          await p.fill(
            '[name=evidence]',
            'Prueba de integración del portal con datos sintéticos en development.',
          );
        await btn(p, 'Guardar tarea').click();
        await p
          .locator('.' + status + ' .task')
          .filter({ hasText: id })
          .waitFor();
      }
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await p.evaluate(() => window.scrollTo(0, 0));
      await output(p, width + '-' + page + '-board');
      await btn(p, 'Salir').click();
      await p.locator('#login:visible').waitFor();
      await p.close();
      await site.close();
      console.log('Verified synthetic flow', width, page, id);
    }
    assert.deepEqual(failures, []);
    await ctx.close();
  }
} finally {
  await browser.close();
}
