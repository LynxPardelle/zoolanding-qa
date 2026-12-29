import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

const origin = 'https://qa.example.invalid';
const files = new Map(
  ['qa.css', 'queue.css', 'queue.js'].map((file) => [
    '/' + file,
    {
      contentType: file.endsWith('.css') ? 'text/css' : 'application/javascript',
      body: readFileSync(new URL('../web/' + file, import.meta.url), 'utf8'),
    },
  ]),
);
const html = `<!doctype html><html lang="es-MX"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/qa.css"><link rel="stylesheet" href="/queue.css">
<main><h2>Tareas</h2><div id="tasks"></div></main><script type="module" src="/start.js"></script></html>`;
const script = `
import {mountQueue} from './queue.js';
const root = document.querySelector('#tasks');
function ticket(id, fields={}) {
 return { id:'QA-'+String(id).padStart(3,'0'), status:'new', impact:'medium',
   updatedAt:new Date(Date.UTC(2026,0,2,0,id)).toISOString(), roundId:1, assigned:false, ...fields };
}
const project = {id:'tienda', title:'Tienda', domain:'shop.example.test', enabled:true, user:'Oculto'};
const other = {id:'menu', title:'Carta', domain:'menu.example.test', enabled:false};
const rows = [
 { project, ticket: ticket(1,{status:'done',approved:true}) },
 { project:other, ticket:ticket(1,{status:'done',roundId:undefined,approved:false}) },
 { project, ticket:ticket(2,{status:'blocked',waiting:true}) },
 { project, ticket:ticket(3,{status:'blocked'}) },
 { project, ticket:ticket(4,{status:'doing', adjustments:true, impact:'high',assigned:true,note:'Oculto'}) },
 { project, ticket:ticket(5,{status:'verify',roundId:0}) },
 { project:other, ticket:ticket(6,{status:'awaiting'}) },
 { project, ticket:ticket(7,{impact:'high'}) },
 { project, ticket:ticket(8,{impact:'low'}) },
 { project, ticket:ticket(9,{impact:'high'}) },
 { project:{...other,title:'<em>Texto seguro</em>', id:'invalid#project'},ticket:ticket(10) },
 { project:{...other,title:'Z'.repeat(80),domain:'domain.'.repeat(19)+'test'},ticket:ticket(11) },
];
window.render=(size) => {
const input = size===undefined ? rows : Array.from({length:size},(_,i)=>({
  project:{...project,id:'project-'+Math.floor(i/100)},ticket:ticket(i%100+1)
}));
mountQueue({root,rows:Object.freeze(input)});
};
window.render();
`;
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
async function exercise(width) {
  const page = await browser.newPage({
    viewport: { width, height: width < 600 ? 640 : 950 },
    isMobile: width < 600,
    hasTouch: width < 600,
    serviceWorkers: 'block',
    timezoneId: 'Asia/Tokyo',
  });
  try {
    const errors = [];
    page.setDefaultTimeout(10000);
    page.on('pageerror', (e) => errors.push(e.name));
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (files.has(url.pathname)) return route.fulfill(files.get(url.pathname));
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname === '/start.js')
          return route.fulfill({ contentType: 'application/javascript', body: script });
        if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
        if (url.pathname === '/board')
          return route.fulfill({ contentType: 'text/html', body: '<h1>Tablero</h1>' });
      }
      errors.push('unexpected request');
      return route.abort();
    });
    await page.goto(origin);
    const button = (name) => page.getByRole('button', { name, exact: true });
    const grid = page.getByRole('table', { name: 'Tareas de los proyectos' });
    const links = grid.locator('a[href]');
    const rows = grid.locator('tbody tr');
    const order = page.getByLabel('Ordenar tareas');
    const render = (n) => page.evaluate((size) => window.render(size), n);
    const fits = async () =>
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await grid.waitFor();
    assert.ok(await page.getByText('Abre el folio para consultar la tarea.').isVisible());
    await fits();
    assert.equal(await rows.count(), 12);
    assert.equal(await links.count(), 11);
    assert.equal(await grid.locator('em').count(), 0);
    assert.ok(!(await grid.innerHTML()).includes('Oculto'));
    assert.ok(await page.getByRole('navigation').isHidden());
    assert.deepEqual((await links.allTextContents()).slice(0, 4), ['QA-004', 'QA-003', 'QA-009', 'QA-007']);
    assert.match(await rows.first().innerText(), /Revisar ajustes del cliente/);
    assert.match(await rows.first().innerText(), /Asignada/);
    assert.match(await rows.first().innerText(), /18:04 CT/);
    assert.equal(await rows.first().locator('time').getAttribute('datetime'), '2026-01-02T00:04:00.000Z');
    assert.equal(await links.first().getAttribute('href'), '/board?project=tienda#ticket=QA-004');
    for (const text of [
      'Aprobado',
      'Verificado',
      'Esperar respuesta del cliente',
      'Revisar acceso del cliente',
      'Sitio en pausa',
      'Sin agrupar',
      'Anterior',
      'Ronda 1',
      'Sin asignar',
    ]) {
      assert.ok(await grid.getByText(text, { exact: true }).first().isVisible(), text);
    }
    await order.selectOption('oldest');
    assert.equal(await links.first().innerText(), 'QA-001');
    await order.selectOption('recent');
    assert.equal(await links.first().innerText(), 'QA-011');
    await render(13);
    assert.equal(await order.inputValue(), 'recent');
    assert.equal(await links.first().innerText(), 'QA-013');
    assert.equal(await page.getByRole('status').innerText(), '1–12 de 13 tareas');
    assert.ok(await button('Anterior').isDisabled());
    await button('Siguiente').click();
    assert.ok(await button('Siguiente').isDisabled());
    assert.equal(await links.count(), 1);
    assert.equal(await page.getByRole('status').innerText(), '13 de 13 tareas');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'QA-001');
    await button('Anterior').click();
    await render(10000);
    await fits();
    assert.equal(await links.count(), 12);
    const jump = page.getByLabel('Número de página');
    await jump.fill('835');
    await button('Ir').click();
    assert.equal(await links.count(), 12);
    await jump.fill('834');
    await button('Ir').click();
    assert.equal(await links.count(), 4);
    assert.ok(await button('Siguiente').isDisabled());
    await order.selectOption('priority');
    assert.equal(await jump.inputValue(), '1');
    await render(0);
    assert.ok(await page.getByText('Sin tareas para esta selección.').isVisible());
    assert.equal(await page.locator('a').count(), 0);
    await render();
    await page.getByRole('link', { name: 'Abrir QA-001 de Carta · menu.example.test' }).click();
    await page.waitForURL(origin + '/board?project=menu#ticket=QA-001');
    assert.deepEqual(errors, []);
    console.log(engine.name(), width, 'project queue OK');
  } finally {
    await page.close();
  }
}
try {
  for (const width of [1440, 390, 320]) await exercise(width);
} finally {
  await browser.close();
}
