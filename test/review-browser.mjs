// Exercise the full portal with a synthetic board and no external traffic.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';
import { Board } from '../src/board.mjs';
import { eligibleDraft, releaseDraft } from '../src/release-draft.mjs';
import { resolveProject } from '../src/catalog.mjs';
import { changeRound, roundView, intakeRound, writable } from '../src/rounds.mjs';

const origin = 'https://qa.example.test';
const project = resolveProject('zooberiah', 'testing');
const pages = project.pages.slice(0, 2);
const site = {
  id: project.id,
  title: project.title,
  enabled: true,
  version: 1,
  domain: 'site.example.test',
  pages: pages.map(({ id, title, path }) => ({ id, title, path, controls: [] })),
};
const landingOrigin = 'https://landing.example.test';
const button = (root, name) => root.getByRole('button', { name, exact: true });
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});

async function exercise(width) {
  const page = await browser.newPage({
    viewport: { width, height: 850 },
    isMobile: width < 600,
    hasTouch: width < 600,
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const board = new Board(pages);
  const current = { tickets: [] };
  const csrf = crypto.randomUUID();
  let team;
  await page.route(/^https?:/, async (route) => {
    try {
      const req = route.request(),
        url = new URL(req.url());
      assert.equal(url.origin, origin);
      let file = url.pathname.slice(1);
      if (file === 'favicon.ico') return route.fulfill({ status: 204 });
      if (file === 'board' || file === 'report') {
        team = file === 'board';
        file = 'index.html';
      }
      if (/^[a-z-]+\.(js|css|html)$/.test(file)) {
        const type = { js: 'javascript', css: 'css', html: 'html' }[file.split('.')[1]];
        return route.fulfill({
          contentType: 'text/' + type + '; charset=utf-8',
          body: readFileSync(new URL('../web/' + file, import.meta.url), 'utf8').replace(
            '__QA_STAGE__',
            'testing',
          ),
        });
      }
      if (file === 'api/state') {
        const tickets = board.list(team);
        if (team) for (const ticket of tickets) if (eligibleDraft(ticket)) ticket.releaseDraft = true;
        return route.fulfill({
          json: {
            project: project.id,
            title: project.title,
            pages,
            role: team ? 'operator' : 'reporter',
            stage: 'testing',
            csrf,
            expires: Date.now() + 300000,
            tickets,
            rounds: roundView(current, tickets, team, team),
            ...(team
              ? { admin: { landingOrigin, clients: [], clientVersion: 0, projects: [site] } }
              : { reviewSite: { domain: site.domain, origin: landingOrigin } }),
          },
        });
      }
      const { project: id, ...input } = req.postDataJSON();
      assert.equal(id, project.id);
      assert.equal((await req.allHeaders())['x-qa-csrf'], csrf);
      if (file === 'api/release-draft') {
        assert.ok(team);
        return route.fulfill({ json: releaseDraft(input, board.list(true), site, current) });
      }
      assert.equal(team, ['api/rounds', 'api/update'].includes(file));
      let response;
      if (file === 'api/rounds') response = { ok: true, ...changeRound(current, input) };
      else if (file === 'api/report') {
        const { roundId, ...fields } = input;
        response = board.report(
          fields,
          (await req.allHeaders())['idempotency-key'],
          intakeRound(current, roundId),
        );
      } else {
        writable(
          current,
          current.tickets.find((t) => t.id === input.id),
        );
        response = file === 'api/update' ? board.update(input) : board.decide(input);
      }
      current.tickets = board.list(true);
      return route.fulfill({ json: { ...response } });
    } catch (e) {
      errors.push(e.message);
      return route.fulfill({ status: 400, json: { error: 'fixture' } });
    }
  });
  const enter = async (role, fragment = '') => {
    await page.goto(origin + '/' + role + '?project=' + project.id + fragment);
    await page.locator('#rounds').waitFor();
  };
  const click = (name) => button(page, name).click();
  const fits = async () =>
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const update = async (status, summary) => {
    await page.locator('.task').click();
    await page.selectOption('#status', status);
    await page.fill('[name=assignee]', 'Equipo web');
    await page.fill('[name=note]', 'Nota interna de ensayo');
    if (summary) {
      await page.fill('[name=evidence]', 'Evidencia de ensayo');
      await page.fill('[name=summary]', summary);
    }
    await click(summary ? 'Solicitar aprobación' : 'Guardar tarea');
    await page.locator('.' + status + ' .task').waitFor();
  };
  try {
    await enter('board');
    assert.ok((await page.textContent('#rounds')).includes(project.title));
    await click('Abrir primera ronda');
    await page.fill('#round-name', 'Navegación');
    await page.fill('#round-release', 'v2.1');
    await click('Confirmar apertura');
    await button(page, 'Pasar a revisión').waitFor();
    await enter('report');
    await page.fill('[name=expected]', 'Usar el nuevo título');
    await click('Revisar reporte →');
    assert.match(await page.innerText('#confirm'), /Navegación/);
    await click('Enviar reporte');
    await page.locator('#report-QA-001').waitFor();
    await enter('board');
    await click('Pasar a revisión');
    await click('Confirmar revisión');
    await button(page, 'Cerrar ronda').waitFor();
    assert.ok(await button(page, 'Cerrar ronda').isDisabled());
    await update('doing');
    await update('verify');
    await update('awaiting', 'Actualizamos el título');
    await fits();
    await enter('report', '#ticket=QA-001');
    assert.ok(await page.isHidden('#capture'));
    assert.doesNotMatch(await page.innerText('#mine'), /Nota interna|Evidencia de ensayo/);
    const round = await page.locator('#mine .report-round').boundingBox();
    const heading = await page.locator('#mine article > strong').first().boundingBox();
    assert.ok(heading.y >= round.y + round.height - 1);
    const link = new URL(await page.locator('.qa-decision a').getAttribute('href'));
    assert.equal(link.origin, landingOrigin);
    assert.equal(link.searchParams.get('draftDomain'), site.domain);
    await click('Pedir ajustes');
    await page.fill('.qa-deciding textarea', 'Falta un acento');
    await page.selectOption('#round-filter', '1');
    assert.equal(await page.inputValue('#round-filter'), '');
    assert.equal(await page.inputValue('.qa-deciding textarea'), 'Falta un acento');
    await fits();
    await click('Confirmar ajustes');
    await page.getByText('Ajustes solicitados', { exact: true }).first().waitFor();
    await enter('board');
    await update('verify');
    await update('awaiting', 'Corregimos el acento');
    await enter('report');
    await click('Aprobar cambio');
    await click('Confirmar aprobación');
    await page.getByText('Aprobado por el cliente', { exact: true }).first().waitFor();
    await enter('board');
    await click('Cerrar ronda');
    await click('Confirmar cierre');
    await button(page, 'Abrir siguiente ronda').waitFor();
    await page.locator('.done .task').click();
    await page.locator('dialog[open]').waitFor();
    assert.ok(await page.isHidden('#edit'));
    assert.equal(current.tickets[0].decisions.length, 2);
    await page.locator('.qa-draft > summary').click();
    const ready = button(page, 'Abrir Logs of Change');
    await ready.waitFor();
    assert.ok(await ready.isDisabled());
    await page.getByLabel('Cambio realizado').fill('Corregimos el texto del menú.');
    await page.locator('.draft-consent input').check();
    assert.ok(await ready.isEnabled());
    await fits();
    await page.getByLabel('Cambio realizado').fill('Texto vigente');
    assert.ok(await ready.isDisabled());
    await click('Cerrar');
    await enter('report');
    assert.ok(await page.isHidden('#capture'));
    await fits();
    assert.deepEqual(errors, []);
    console.log('Review cycle OK', width);
  } catch (e) {
    console.error('Synthetic portal:', errors, await page.locator('#alert,#issue').allTextContents());
    throw e;
  } finally {
    await page.close();
  }
}
try {
  for (const width of [1440, 390]) await exercise(width);
} finally {
  await browser.close();
}
