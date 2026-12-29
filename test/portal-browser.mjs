// Synthetic private portal. Every request, including the email exchange, stays in Playwright.
import assert from 'node:assert/strict';
import { randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

const origin = 'https://qa.example.test';
const landing = 'https://review.example.test';
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});

async function exercise(width) {
  const mobile = width < 600;
  const page = await browser.newPage({
    viewport: { width, height: 860 },
    hasTouch: mobile,
    isMobile: mobile,
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(12000);
  if (width === 320)
    await page.addInitScript(() => {
      Object.defineProperty(window, 'BroadcastChannel', { value: undefined });
    });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const screenshot = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    return canvas.toDataURL('image/jpeg').split(',')[1];
  });
  const challenge = randomBytes(32).toString('hex');
  const otp = '0' + String(randomInt(1e6, 1e7));
  const csrf = crypto.randomUUID();
  const email = 'client@example.test';
  const expires = Date.now() + 1800000;
  const round = { id: 1, name: 'Inicio y contacto', phase: 'review', release: 'V2' };
  const ticket = {
    id: 'QA-001',
    page: 'home',
    target: 'contact',
    revision: 2,
    roundId: 1,
    pinX: 4500,
    pinY: 345,
    pinWidth: 1024,
    pinHeight: 2048,
    width: 390,
    updatedAt: new Date().toISOString(),
  };
  const question = {
    ...ticket,
    status: 'blocked',
    expected: 'Cambia el título',
    actual: 'Texto original',
    hasScreenshot: true,
    clarifications: [
      { question: '¿En qué página?', answer: 'En la portada' },
      { question: '¿Qué título prefieres?' },
    ],
  };
  const approval = {
    ...ticket,
    status: 'awaiting',
    expected: 'Botón de contacto',
    summary: 'Nuevo botón en el pie',
  };
  const previous = {
    ...approval,
    id: 'QA-002',
    roundId: 2,
    expected: 'Sin destino vigente',
    target: 'retired',
    status: 'done',
  };
  const projects = [
    { id: 'amber', title: 'Estudio Ámbar', tickets: [question] },
    { id: 'luna', title: 'Taller Luna', tickets: [approval, previous] },
    { id: 'sea', title: 'Casa Mar', tickets: [] },
  ].map((p) => ({ ...p, expires, domain: p.id + '.example.test', round }));
  projects[1].round = { ...round, phase: 'open' };
  projects[2].round = null;
  let siteOrigin = landing;
  let authenticated = false,
    revoked = false,
    partial = true,
    conflict = true,
    rejectDecision = true;
  let writes = 0,
    reads = 0,
    requests = 0,
    shots = 0;
  const landings = [];
  await page.context().route(landing + '/**', async (route) => {
    landings.push({ url: route.request().url(), referrer: route.request().headers().referer });
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Draft</title>' });
  });
  await page.route(/^https?:/, async (route) => {
    try {
      const req = route.request(),
        url = new URL(req.url());
      assert.equal(url.origin, origin);
      let file = url.pathname.slice(1);
      if (file === 'favicon.ico') return route.fulfill({ status: 204 });
      if (file === 'portal') file = 'portal.html';
      if (/^[a-z-]+\.(html|js|css)$/.test(file)) {
        const type = { js: 'javascript', html: 'html', css: 'css' }[file.split('.')[1]];
        return route.fulfill({
          contentType: 'text/' + type + '; charset=utf-8',
          headers: {
            'Content-Security-Policy':
              "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          },
          body: readFileSync(new URL('../web/' + file, import.meta.url), 'utf8').replace(
            '__QA_STAGE__',
            'testing',
          ),
        });
      }
      const json = (data = {}, status = 200) => route.fulfill({ json: data, status });
      const path = url.pathname;
      const post = !['/api/portal', '/api/portal-state'].includes(path);
      assert.equal(req.method(), post ? 'POST' : 'GET');
      assert.equal(req.headers().referer, undefined);
      if (path !== '/api/portal-state') assert.equal(url.search, '');
      const body = post ? req.postDataJSON() : null;
      if (post) {
        assert.equal(req.headers().origin, origin);
        assert.equal(req.headers()['content-type'], 'application/json');
        assert.equal(req.headers()['x-qa-csrf'], authenticated ? csrf : undefined);
      }
      if (path === '/api/portal-request') {
        requests++;
        assert.deepEqual(body, { email });
        return json({ challenge });
      }
      if (path === '/api/portal-confirm') {
        assert.deepEqual(body, { challenge, code: body.code });
        if (body.code !== otp) return json({}, 403);
        authenticated = true;
        return json({ ok: true });
      }
      if (!authenticated) return json({}, 401);
      if (path === '/api/portal-logout') {
        assert.deepEqual(body, {});
        authenticated = false;
        return json({ ok: true });
      }
      if (path === '/api/portal')
        return json({
          csrf,
          expires,
          partial,
          projects: projects
            .filter((p) => !partial || p.id !== 'sea')
            .filter((p) => !revoked || p.id !== 'amber')
            .map((p) => ({
              ...p,
              tickets: p.tickets.map((t) => ({
                id: t.id,
                status: t.status,
                updatedAt: t.updatedAt,
                waiting: !!t.clarifications?.some((c) => !c.answer),
                approved: t.status === 'done',
                adjustments: false,
              })),
            })),
        });
      if (path === '/api/portal-state') {
        reads++;
        const p = projects.find((p) => p.id === url.searchParams.get('project'));
        assert.ok(p);
        assert.equal(url.search, '?project=' + p.id);
        if (revoked && p.id === 'amber') return json({}, 410);
        return json({
          project: p.id,
          title: p.title,
          tickets: p.tickets,
          csrf,
          expires,
          stage: 'testing',
          pages: [
            {
              id: 'home',
              title: 'Portada',
              path: '/inicio',
              targets: [{ id: 'contact', label: 'Contacto' }],
            },
            { id: 'contactPage', title: 'Contacto', path: '/contacto', targets: [] },
          ],
          reviewSite: { origin: siteOrigin, domain: p.domain },
          rounds: { items: p.round ? [p.round] : [] },
        });
      }
      if (path === '/api/portal-screenshot') {
        assert.deepEqual(body, { project: 'amber', id: question.id });
        shots++;
        return json({ screenshot });
      }
      if (path === '/api/portal-answer') {
        assert.deepEqual(body, {
          project: 'amber',
          id: question.id,
          revision: question.revision,
          answer: 'Bienvenida',
        });
        writes++;
        question.revision++;
        if (conflict) {
          conflict = false;
          return json({}, 409);
        }
        question.clarifications.at(-1).answer = body.answer;
        return json({ ok: true });
      }
      if (path === '/api/portal-decision') {
        assert.deepEqual(body, {
          project: 'luna',
          id: approval.id,
          revision: approval.revision,
          decision: 'approve',
          comment: '',
        });
        writes++;
        if (rejectDecision) {
          rejectDecision = false;
          return json({}, 429);
        }
        approval.revision++;
        approval.status = 'done';
        approval.decisions = [{ ...body, at: new Date().toISOString(), summary: approval.summary }];
        return json({ ok: true });
      }
      assert.fail('Unexpected request');
    } catch (e) {
      errors.push(e.message);
      return route.abort();
    }
  });

  const btn = (name) => page.getByRole('button', { name, exact: true });
  const click = (name) => btn(name).click();
  const twice = (name) =>
    btn(name).evaluate((b) => {
      b.click();
      b.click();
    });
  const see = (text) => page.getByText(text, { exact: true }).waitFor();
  const launch = (id) =>
    page
      .locator('article.project[aria-labelledby="name-' + id + '"]')
      .getByRole('button', { name: 'Nuevo reporte' });
  const direct = page.getByRole('link', { name: 'Escribir reporte', exact: true });
  const visual = page.getByRole('link', { name: 'Señalar en la página', exact: true });
  const broadcast = () =>
    page.evaluate(() => {
      if (!window.BroadcastChannel) return;
      const sender = new BroadcastChannel('qa-portal-session');
      sender.postMessage('reported');
      sender.close();
    });
  const fits = async () => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.equal(page.url(), origin + '/portal');
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    assert.deepEqual(errors, []);
  };
  const login = async (wrong = false) => {
    await page.locator('#email').fill(email);
    await twice('Enviar código');
    const field = page.locator('#code');
    await field.waitFor();
    if (wrong) {
      await field.fill('1' + otp.slice(1));
      await click('Entrar');
      await page.getByText(/El código no es válido/).waitFor();
      await fits();
    }
    await field.fill(otp);
    await click('Entrar');
    await see('Mis proyectos');
  };
  try {
    await page.goto(origin + '/portal#project=amber&ticket=QA-001');
    await see('Seguimiento de proyectos');
    await fits();
    await login(true);
    assert.equal(requests, 1);
    await see('No se pudieron cargar todos los proyectos. Pulsa Actualizar para reintentar.');
    await see('Estudio Ámbar');
    await fits();
    partial = false;
    await click('Actualizar');
    await btn('Proyectos 3').waitFor();
    assert.equal(await page.locator('.partial').count(), 0);
    await see('Sin reportes');
    await fits();
    assert.equal(reads, 0);
    assert.equal(await launch('amber').count(), 0);
    await page.getByText(/En revisión\. Podrás reportar/).waitFor();
    await launch('luna').click();
    await visual.waitFor();
    assert.equal(
      await visual.getAttribute('href'),
      landing + '/inicio?draftDomain=luna.example.test&qa=send',
    );
    assert.equal(await visual.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await visual.getAttribute('target'), '_blank');
    assert.equal(await visual.getAttribute('referrerpolicy'), 'no-referrer');
    await page.selectOption('#page-choice', 'contactPage');
    await broadcast();
    await fits();
    assert.equal(await page.inputValue('#page-choice'), 'contactPage');
    assert.equal(
      await direct.getAttribute('href'),
      origin + '/report?project=luna&page=contactPage&target=page&width=' + width + '#portal',
    );
    assert.equal(await direct.getAttribute('target'), null);
    const popup = page.waitForEvent('popup');
    await visual.click();
    const site = await popup;
    await site.waitForLoadState();
    assert.deepEqual(landings, [
      { url: landing + '/contacto?draftDomain=luna.example.test&qa=send', referrer: undefined },
    ]);
    assert.equal(await site.evaluate(() => window.opener === null), true);
    await site.close();
    await page.locator('dialog').waitFor({ state: 'detached' });
    await launch('sea').click();
    await visual.waitFor();
    assert.equal(
      await direct.getAttribute('href'),
      origin + '/report?project=sea&page=home&target=page&width=' + width + '#portal',
    );
    await click('Cancelar');
    projects[2].round = { ...round, phase: 'closed' };
    await launch('sea').click();
    await page
      .locator('#notice')
      .getByText(/Ronda cerrada/)
      .waitFor();
    assert.equal(await launch('sea').count(), 0);
    assert.equal(await page.locator('dialog').count(), 0);
    projects[2].round = null;
    if (width !== 320) await broadcast();
    else await click('Actualizar');
    await launch('sea').waitFor();
    const initialReads = reads;
    await click('Por responder 1');
    await click('Responder QA-001');
    await see('¿Qué título prefieres?');
    await see('En la portada');
    assert.equal(shots, 0);
    await click('Ver captura');
    await click('Ampliar captura');
    await fits();
    await click('Ocultar captura');
    assert.equal(shots, 1);
    assert.equal(
      await page.locator('.report a').getAttribute('href'),
      landing + '/inicio?draftDomain=amber.example.test&qa=send#pin=contact,4500,345,1024,2048',
    );
    const input = page.getByLabel('Tu respuesta');
    await input.fill('Bienvenida');
    await broadcast();
    await page.selectOption('#project-choice', 'luna');
    await click('Actualizar');
    await click('← Mis proyectos');
    assert.equal(await page.inputValue('#project-choice'), 'amber');
    assert.equal(await input.inputValue(), 'Bienvenida');
    assert.equal(reads, initialReads + 1);
    await twice('Enviar respuesta');
    await page.getByText(/Copia tu respuesta/).waitFor();
    assert.equal(writes, 1);
    assert.equal(await input.inputValue(), 'Bienvenida');
    await click('Actualizar');
    await page.locator('textarea:not([readonly])').fill('Bienvenida');
    await twice('Enviar respuesta');
    await see('Bienvenida');
    assert.equal(writes, 2);
    await click('← Mis proyectos');
    await see('Estás al día. No hay preguntas por responder.');
    await click('Por aprobar 1');
    await click('Revisar QA-001');
    await see('Nuevo botón en el pie');
    assert.equal(
      await page.locator('.report a').getAttribute('href'),
      landing + '/inicio?draftDomain=luna.example.test&qa=send#pin=contact,4500,345,1024,2048',
    );
    await click('Pedir ajustes');
    await click('Confirmar ajustes');
    await see('Describe qué debe ajustar el equipo.');
    await page.locator('textarea').fill('Aumenta el contraste');
    await page.selectOption('#ticket-choice', 'QA-002');
    assert.equal(await page.inputValue('#ticket-choice'), 'QA-001');
    await fits();
    await click('Cancelar');
    assert.equal(writes, 2);
    await click('Aprobar cambio');
    await twice('Confirmar aprobación');
    await see('Espera unos minutos antes de volver a intentarlo.');
    assert.equal(writes, 3);
    await twice('Confirmar aprobación');
    await see('Aprobado por el cliente');
    await page.locator('summary').click();
    await fits();
    assert.equal(writes, 4);
    await page.selectOption('#ticket-choice', 'QA-002');
    await see('Sin destino vigente');
    assert.equal(await page.locator('.report a').count(), 0);
    await page.selectOption('#project-choice', 'sea');
    await see('Aún no tienes reportes en este proyecto.');
    siteOrigin = 'https://review.example.test/untrusted';
    await click('Nuevo reporte');
    await direct.waitFor();
    assert.equal(await visual.count(), 0);
    await click('Cancelar');
    siteOrigin = landing;
    await click('Nuevo reporte');
    await visual.waitFor();
    await page.keyboard.press('Escape');
    await page.locator('dialog').waitFor({ state: 'detached' });
    await fits();
    await page.selectOption('#project-choice', 'amber');
    await see('Cambia el título');
    revoked = true;
    await click('Actualizar');
    await page.getByText(/ya no está disponible/).waitFor();
    assert.equal(await page.locator('#workspace').innerText(), '');
    await click('Actualizar');
    await click('Proyectos 2');
    await see('Taller Luna');
    assert.equal(await page.getByText('Estudio Ámbar').count(), 0);
    const before = reads;
    for (const fragment of [
      'project=amber&ticket=QA-001',
      'project=luna&ticket=QA-003',
      'project=luna&ticket=QA-001&ticket=QA-002',
    ]) {
      await page.goto(origin + '/portal#' + fragment);
      await page.waitForURL(origin + '/portal');
      await btn('Proyectos 2').waitFor();
      assert.equal(await page.locator('.report').count(), 0);
    }
    assert.equal(reads, before);
    // A return from the standalone form loads a new document with an active portal session.
    await page.goto('about:blank');
    await page.goto(origin + '/portal#project=luna&ticket=QA-001');
    await see('Botón de contacto');
    assert.equal(await page.inputValue('#ticket-choice'), 'QA-001');
    assert.equal(await page.inputValue('#project-choice'), 'luna');
    await fits();
    await click('← Mis proyectos');
    await btn('Ver reportes').first().click();
    await see('Sin destino vigente');
    await click('Salir');
    await see('Sesión cerrada.');
    assert.equal(authenticated, false);
    assert.equal(await page.locator('#workspace').innerText(), '');
    await login();
    authenticated = false;
    await click('Actualizar');
    await see('Tu sesión terminó. Vuelve a entrar.');
    assert.equal(await page.locator('#workspace').innerText(), '');
    assert.equal(await page.inputValue('#code'), '');
    await fits();
    console.log(engine.name(), width, 'portal OK');
  } finally {
    await page.close();
    assert.deepEqual(errors, []);
  }
}

try {
  for (const width of [1440, 390, 320]) await exercise(width);
} finally {
  await browser.close();
}
