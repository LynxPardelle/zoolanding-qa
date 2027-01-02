// Synthetic QA account, projects and Logs of Change editor. No external traffic.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

const origin = 'https://qa.example.test';
const editor = 'https://test.logsofchange.lynxpardelle.com';
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === webkit ? {} : { channel: 'chrome' });
const ticket = (n, deliveryReady = true) => ({
  id: 'QA-' + String(n).padStart(3, '0'),
  revision: 3,
  workVersion: n,
  context: n === 1 ? 'Inicio · Navegación' : 'Contacto · Mensaje',
  deliveryReady,
  status: 'done',
  approved: true,
  note: 'Privado del equipo',
});
const project = (id, title, tickets) => ({
  id,
  title,
  enabled: true,
  unreadable: false,
  endsAt: null,
  tickets,
  deliveries: [],
});
const makeRef = (t) => ({ id: t.id, revision: t.revision, workVersion: t.workVersion });
function delivery(title, refs) {
  return {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    title,
    refs,
    stale: false,
    receipt: null,
    history: [],
  };
}
const stamp = {
  orgId: 'studio',
  projectId: 'demo',
  releaseId: 'example-1',
  revision: 1,
  version: 1,
  status: 'draft',
  published: null,
  digest: 'b'.repeat(64),
};
async function exercise(width) {
  const context = await browser.newContext({
    viewport: { width, height: width === 320 ? 568 : 880 },
    isMobile: width < 600,
    hasTouch: width < 600,
    serviceWorkers: 'block',
    timezoneId: 'America/Chicago',
  });
  const page = await context.newPage();
  const csrf = crypto.randomUUID();
  const errors = [];
  page.setDefaultTimeout(14000);
  page.on('pageerror', (e) => errors.push(e.message));
  const entry = project('alfa', 'Taller Ámbar', [ticket(1)]);
  const other = project('beta', 'Revista del Norte', [ticket(1), ticket(2), ticket(3, false)]);
  const paused = project('gamma', 'Pausado', [ticket(1)]);
  paused.enabled = false;
  paused.deliveries.push(delivery('Anterior', [makeRef(ticket(3))]));
  entry.deliveries.push({ ...delivery('Versión anterior', [makeRef(ticket(4))]), stale: true });
  const volume = project(
    'order',
    'Tienda',
    Array.from({ length: 31 }, (_, i) => ticket(i + 1)),
  );
  const projects = [entry, other, paused, volume];
  const copy = {
    type: 'qa-draft-v1',
    title: 'Ajustes',
    summary: 'Texto revisado',
    changes: ['Más contraste', 'Mejor navegación'],
  };
  const refs = other.tickets.slice(0, 2).map(makeRef);
  const group = delivery('Nueva entrega', refs);
  const calls = [];
  let refused = true;
  const get = (name) => page.getByRole('button', { name, exact: true });
  const screen = async (name) => {
    await page.evaluate(() => window.scrollTo(0, 0));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name);
    if (process.env.QA_DELIVERY_SHOTS && width !== 320)
      await page.screenshot({
        path: process.env.QA_DELIVERY_SHOTS + '/Entregas-' + name + '-' + width + '.png',
        fullPage: true,
      });
  };
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async () => {
          throw Error('Denied');
        },
      },
    });
  });
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    try {
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
      if (url.origin === editor) {
        assert.equal(req.method(), 'GET');
        assert.equal(url.href, editor + '/');
        return route.fulfill({
          contentType: 'text/html',
          body: '<title>Editor</title><script>window.received=[];window.onmessage=e=>window.received.push(e.data)</script>',
        });
      }
      assert.equal(url.origin, origin);
      const file = url.pathname === '/projects' ? 'index.html' : url.pathname.slice(1);
      if (/^[a-z-]+\.(js|css|html)$/.test(file))
        return route.fulfill({
          contentType:
            'text/' + (file.endsWith('js') ? 'javascript' : file.split('.')[1]) + '; charset=utf-8',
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
        return route.fulfill({
          json: {
            project: 'alfa',
            stage: 'testing',
            role: 'operator',
            csrf,
            now: Math.floor(Date.now() / 1000),
            expires: Date.now() + 600000,
            registryVersion: 3,
            projects,
            collaborators: [],
            me: 'qa-demo',
          },
        });
      }
      assert.equal(req.method(), 'POST');
      assert.equal(req.headers()['x-qa-csrf'], csrf);
      const input = req.postDataJSON();
      calls.push(file);
      if (file === 'api/delivery-cancel') {
        assert.deepEqual(input, { project: entry.id, id: entry.deliveries[0].id });
        entry.deliveries = [];
        return route.fulfill({ json: { ok: true } });
      }
      assert.equal(input.project, 'beta');
      if (file === 'api/delivery-preview') {
        assert.deepEqual(input, { project: 'beta', refs });
        return route.fulfill({ json: { copy } });
      }
      if (file === 'api/delivery-prepare') {
        assert.deepEqual(input, {
          project: 'beta',
          refs,
          title: group.title,
          summary: copy.summary,
          changes: copy.changes,
          reviewed: 'yes',
        });
        other.deliveries.push(group);
        other.tickets.forEach((t) => (t.deliveryReady = false));
        copy.title = group.title;
        return route.fulfill({ json: { delivery: group } });
      }
      if (file === 'api/delivery-copy') {
        assert.deepEqual(input, { project: 'beta', id: group.id });
        return route.fulfill({ json: { copy } });
      }
      if (file === 'api/delivery-stop') {
        assert.deepEqual(input, { project: 'beta', id: group.id, watchId: group.tracking.id });
        delete group.tracking;
        return route.fulfill({ json: { delivery: group } });
      }
      assert.equal(file, 'api/delivery-sync');
      assert.equal(input.id, group.id);
      if (refused) {
        refused = false;
        return route.fulfill({ status: 409, json: { error: 'Esta entrega no coincide.' } });
      }
      const { receipt } = input;
      group.receipt = receipt;
      group.history.push({
        at: new Date().toISOString(),
        status: receipt.status,
        revision: receipt.revision,
        version: receipt.version,
        published: receipt.published,
      });
      if (input.automatic) {
        assert.equal(input.automatic, 'both');
        assert.equal(input.watchId, '');
        const expiresAt = Math.floor(Date.now() / 1000) + 300;
        group.tracking = {
          id: crypto.randomUUID(),
          expiresAt,
          publication: true,
          releaseAt: null,
          publicationAt: null,
        };
        return route.fulfill({
          json: {
            delivery: group,
            watch: { expiresAt, releaseKey: 'a'.repeat(64), publicationKey: 'b'.repeat(64) },
          },
        });
      }
      return route.fulfill({ json: { delivery: group } });
    } catch (e) {
      errors.push(e.message);
      return route.fulfill({ status: 400, json: { error: 'Datos de prueba inesperados.' } });
    }
  });
  const open = async (button) => {
    const pending = page.waitForEvent('popup');
    await get(button).click();
    const popup = await pending;
    await popup.waitForLoadState();
    return popup;
  };
  const exchange = async (popup, type, receipt, automatic) => {
    const request = crypto.randomUUID();
    await popup.evaluate(
      ({ type, request, receipt, origin, automatic }) =>
        window.opener.postMessage({ type, request, receipt, automatic }, origin),
      { type, request, receipt, origin, automatic },
    );
    await popup.waitForFunction((n) => window.received.some((r) => r.request === n), request, {
      timeout: 13000,
    });
    return popup.evaluate((n) => window.received.find((r) => r.request === n), request);
  };

  try {
    await page.goto(origin + '/projects?project=alfa#deliveries');
    const picker = page.locator('.dl-panel');
    const projectPicker = picker.locator('select');
    const inputs = picker.getByRole('checkbox');
    const search = page.getByRole('searchbox');
    const rows = page.locator('.dl-card');
    await picker.waitFor();
    assert.equal(await projectPicker.locator('option').count(), 3);
    assert.equal(await get('Abrir Logs of Change').count(), 0);
    assert.equal(await page.locator('.dl-cancel').count(), 1);
    assert.equal(await rows.count(), 2);
    assert.doesNotMatch(await page.locator('.deliveries').innerText(), /Privado del equipo/);
    await page.getByLabel('Filtrar por proyecto').selectOption('gamma');
    assert.equal(await rows.count(), 1);
    await page.getByLabel('Filtrar por proyecto').selectOption('');
    await search.fill('qa-004');
    assert.equal(await rows.count(), 1);
    await search.fill('');
    if (width === 1440) {
      await projectPicker.selectOption('order');
      for (let i = 0; i < 30; i++) await inputs.nth(i).check();
      assert.ok(await inputs.last().isDisabled());
      await inputs.first().uncheck();
      assert.ok(await inputs.last().isEnabled());
    }
    await projectPicker.selectOption('beta');
    assert.equal(await inputs.count(), 2);
    assert.ok(await get('Preparar entrega').isDisabled());
    await inputs.first().check();
    await inputs.last().check();
    await screen('seleccion');
    await get('Preparar entrega').click();
    await picker.getByRole('textbox').first().waitFor();
    assert.ok(await get('Guardar en QA').isDisabled());
    await inputs.check();
    await page.getByLabel('Nombre de la entrega').fill(group.title);
    assert.ok(await get('Guardar en QA').isDisabled());
    const field = page.getByLabel('Cambio de QA-001');
    await field.fill('Línea uno\nLínea dos');
    await inputs.check();
    await get('Guardar en QA').click();
    await page.getByText(/Escribe una sola línea/).waitFor();
    await field.fill(copy.changes[0]);
    await inputs.check();
    await screen('revision');
    await get('Guardar en QA').click();
    await get('Copiar borrador').waitFor();
    assert.equal(await rows.count(), 3);
    await page.getByText(/La primera vinculación fija/).waitFor();
    await get('Copiar borrador').click();
    const fallback = page.getByLabel('Texto para copiar a Logs of Change');
    await fallback.waitFor();
    assert.deepEqual(JSON.parse(await fallback.inputValue()), copy);
    const popup = await open('Abrir Logs of Change');
    await page.evaluate(
      ({ editor }) => {
        for (const [origin, source] of [
          [editor, window],
          ['https://invalid.example.test', window],
        ])
          window.dispatchEvent(
            new MessageEvent('message', {
              origin,
              source,
              data: { type: 'qa-release-status', request: crypto.randomUUID(), receipt: {} },
            }),
          );
      },
      { editor },
    );
    const transfer = await exchange(popup, 'qa-draft-request');
    assert.equal(transfer.type, 'qa-draft-response');
    assert.deepEqual(transfer.copy, copy);
    assert.equal(calls.filter((c) => c === 'api/delivery-copy').length, 2);
    assert.equal(calls.includes('api/delivery-sync'), false);
    await search.fill('qa-004');
    await page.getByText(/Texto enviado al editor/).waitFor();
    const refusedAck = await exchange(popup, 'qa-release-status', stamp);
    assert.equal(refusedAck.ok, false);
    await page.getByText('Esta entrega no coincide.').waitFor();
    const ack = await exchange(popup, 'qa-release-status', stamp);
    assert.equal(ack.type, 'qa-release-ack');
    assert.equal(ack.watch, undefined);
    assert.equal(ack.ok, true);
    await popup.close();
    await get('Actualizar desde Logs of Change').waitFor();
    await page.getByText(/studio \/ demo · Entrega example-1/).waitFor();
    assert.equal(await get('Copiar borrador').count(), 0);
    const accepted = await open('Actualizar desde Logs of Change');
    const acceptance = await exchange(accepted, 'qa-release-status', {
      ...stamp,
      version: 3,
      status: 'accepted',
      published: false,
    });
    assert.equal(acceptance.ok, true);
    await accepted.close();
    const linked = rows.filter({ hasText: 'Nueva entrega' });
    await linked.getByText('Aceptada', { exact: true }).waitFor();
    await linked.getByText('Ver actividad').click();
    await screen('aceptacion');
    const detail = await open('Actualizar desde Logs of Change');
    const updated = await exchange(
      detail,
      'qa-release-status',
      {
        ...stamp,
        version: 3,
        status: 'accepted',
        published: true,
      },
      'both',
    );
    assert.equal(updated.ok, true);
    assert.equal(updated.watch.publicationKey, 'b'.repeat(64));
    await linked.getByText('Pendiente de confirmar la conexión', { exact: true }).waitFor();
    group.tracking.releaseAt = group.tracking.publicationAt = new Date().toISOString();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await linked.getByText('Revisiones y publicación conectadas', { exact: true }).waitFor();
    assert.ok(!(await page.content()).includes(updated.watch.releaseKey));
    await detail.close();
    await linked.getByText('Publicada', { exact: true }).waitFor();
    await linked.getByText('Ver actividad').click();
    assert.equal(await linked.locator('li').count(), 4);
    await screen('historial');
    await linked.getByText('Detener sincronización').click();
    assert.ok(!calls.includes('api/delivery-stop'));
    await get('Confirmar detención').click();
    await linked.getByText('Sincronización detenida.').waitFor();
    await page.getByText('Liberar folios', { exact: true }).click();
    assert.equal(calls.includes('api/delivery-cancel'), false);
    await get('Confirmar liberación').click();
    await page.locator('.dl-cancel').waitFor({ state: 'detached' });
    await get('Actualizar desde Logs of Change').waitFor();
    assert.equal(await rows.count(), 2);
    assert.equal(calls.filter((c) => c === 'api/delivery-prepare').length, 1);
    assert.deepEqual(errors, []);
    console.log(engine.name(), width, 'Grouped drafts, editor exchange, status, cancellation and filters OK');
  } catch (e) {
    console.error('Synthetic test', width, errors);
    throw e;
  } finally {
    await context.close();
  }
}
try {
  for (const width of [1440, 390, 320]) await exercise(width);
} finally {
  await browser.close();
}
