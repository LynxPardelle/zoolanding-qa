// Synthetic cross-origin landing. Playwright intercepts every request, including the portal API.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

const portal = 'https://qa.example.test';
const landing = 'https://review.example.test';
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});

const child = `<!doctype html><meta charset="utf-8"><style>
body { margin:0; font:16px sans-serif; background:#e8edff; min-height:2400px; }
h1 { font-size:24px; margin:0; padding:18px; }
#hero { background:white; margin-top:75px; height:90px; }
</style><h1>Estudio Ámbar</h1><div id="hero">Contacto</div>
<script>
const originQA = '${portal}';
const page = location.pathname === '/inicio' ? 'home' : 'more';
window.received = [];
window.layout = () => {
  const x = 0, y = -scrollY, width = innerWidth;
  parent.postMessage({type:'qa-map:layout',project:'amber',page,boxes:[
    {target:'page',x,y,width,height:2400},
    ...(page === 'home' ? [{target:'hero',x,y:y+140,width,height:90}] : []),
  ]},originQA);
};
addEventListener('message',event => {
  if (event.origin !== originQA || event.source !== parent) return;
  const msg = event.data;
  received.push(msg);
  // The catalogue isn't ready on first contact. The second route has no geometry.
  if (received.length === 1 || page === 'more') return;
  if (msg.type === 'qa-map:locate') {
    const center = msg.target === 'page' ? msg.py*2400/10000 : 140+msg.py*90/10000;
    scrollTo(0, Math.max(0,center - innerHeight/2));
  }
  layout();
});
addEventListener('scroll',layout);
addEventListener('resize',layout);
</script>`;

async function exercise(width) {
  const mobile = width < 600;
  const page = await browser.newPage({
    viewport: { width, height: 860 },
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const csrf = crypto.randomUUID();
  const expires = Date.now() + 1200000;
  const round = { id: 1, name: 'Revisión inicial', phase: 'review' };
  const point = { pinX: 5000, pinY: 5000, pinWidth: 1024, pinHeight: 2400 };
  const base = { page: 'home', target: 'hero', roundId: 1, revision: 2, width: 390 };
  const question = {
    ...base,
    ...point,
    id: 'QA-001',
    status: 'blocked',
    expected: 'Cambiar el encabezado',
    clarifications: [{ question: '¿Qué título prefieres?' }],
  };
  const approve = {
    ...base,
    ...point,
    id: 'QA-002',
    status: 'awaiting',
    expected: 'Botón nuevo',
    summary: 'Nuevo botón para contacto',
  };
  const adjust = {
    ...base,
    ...point,
    id: 'QA-003',
    target: 'page',
    pinY: 7200,
    status: 'awaiting',
    expected: 'Texto del pie',
    summary: 'Se corrigió la dirección',
  };
  const tickets = [
    { ...base, id: 'QA-004', status: 'doing', expected: 'Cambiar la foto' },
    {
      ...base,
      ...point,
      id: 'QA-005',
      page: 'more',
      target: 'page',
      status: 'new',
      expected: 'Usar un color más claro',
    },
    { ...base, ...point, id: 'QA-006', pinX: 10001, status: 'new', expected: 'Revisar el contraste' },
    { ...base, ...point, id: 'QA-007', target: 'retired', status: 'new', expected: 'Revisar el texto' },
    approve,
    adjust,
    question,
  ];
  const project = {
    id: 'amber',
    title: 'Estudio Ámbar',
    domain: 'amber.example.test',
    round,
    expires,
    tickets: tickets.map(({ id, status, revision }) => ({ id, status, revision })),
  };
  let reads = 0,
    frames = 0;
  let origin = landing,
    signedIn = false,
    revoked = false,
    ends = expires;
  const writes = [];
  let reminders = { active: false };
  let instantAlerts = { active: false };
  let dailyAvailable = false,
    alertsAvailable = true,
    failAlert = false;
  const alertCalls = [];
  await page.route(/^https?:/, async (route) => {
    try {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin === landing) {
        assert.equal(req.method(), 'GET');
        assert.equal(req.headers().referer, undefined);
        assert.equal(req.headers().cookie, undefined);
        assert.equal(req.headers()['x-qa-csrf'], undefined);
        assert.equal(url.search, '?draftDomain=amber.example.test&qa=send');
        assert.ok(['/inicio', '/mas'].includes(url.pathname));
        frames++;
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: child });
      }
      assert.equal(url.origin, portal);
      let file = url.pathname.slice(1);
      if (file === 'favicon.ico') return route.fulfill({ status: 204 });
      if (file === 'portal') file = 'portal.html';
      if (/^[a-z-]+\.(html|js|css)$/.test(file)) {
        const type = { js: 'javascript', html: 'html', css: 'css' }[file.split('.')[1]];
        return route.fulfill({
          contentType: 'text/' + type + '; charset=utf-8',
          headers: {
            'Content-Security-Policy':
              "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src " +
              landing +
              "; base-uri 'none'; form-action 'none'",
          },
          body: readFileSync(new URL('../web/' + file, import.meta.url), 'utf8')
            .replace('__QA_STAGE__', 'testing')
            .replace('__QA_MAP_ORIGIN__', landing),
        });
      }
      const json = (data = {}, status = 200) => route.fulfill({ json: data, status });
      if (url.pathname === '/api/portal')
        return signedIn ? json({ csrf, expires: ends, projects: [project] }) : json({}, 401);
      if (url.pathname === '/api/portal-request') {
        assert.deepEqual(req.postDataJSON(), { email: 'client@example.test' });
        return json({ challenge: 'b'.repeat(64) });
      }
      if (url.pathname === '/api/portal-confirm') {
        assert.deepEqual(req.postDataJSON(), { challenge: 'b'.repeat(64), code: '45671234' });
        signedIn = true;
        return json();
      }
      assert.ok(signedIn);
      if (url.pathname === '/api/portal-state') {
        reads++;
        assert.equal(url.search, '?project=amber');
        if (revoked) return json({}, 410);
        return json({
          ...(dailyAvailable && { reminders }),
          ...(alertsAvailable && { instantAlerts }),
          project: project.id,
          title: project.title,
          stage: 'testing',
          expires: ends,
          csrf,
          reviewSite: { domain: project.domain, origin },
          rounds: { items: [round] },
          tickets,
          pages: [
            { id: 'home', title: 'Inicio', path: '/inicio', targets: [{ id: 'hero', label: 'Encabezado' }] },
            { id: 'more', title: 'Más', path: '/mas', targets: [] },
          ],
        });
      }
      assert.equal(req.method(), 'POST');
      assert.equal(req.headers()['x-qa-csrf'], csrf);
      const body = req.postDataJSON();
      if (url.pathname === '/api/portal-alerts') {
        assert.ok(alertsAvailable);
        alertCalls.push(body.action);
        assert.deepEqual(
          body,
          instantAlerts.active
            ? { project: 'amber', action: 'disable' }
            : { project: 'amber', action: 'enable', email: body.email },
        );
        if (failAlert) return json({}, 503);
        if (body.action === 'enable' && body.email !== 'client@example.test') return json({}, 400);
        instantAlerts = { active: !instantAlerts.active };
        return json(instantAlerts);
      }
      if (url.pathname === '/api/portal-reminders') {
        assert.ok(dailyAvailable);
        assert.deepEqual(
          body,
          reminders.active
            ? { project: 'amber', action: 'disable' }
            : { project: 'amber', action: 'enable', email: 'client@example.test' },
        );
        reminders = { active: !reminders.active };
        return json(reminders);
      }
      writes.push(body.id);
      if (url.pathname === '/api/portal-answer') {
        assert.deepEqual(body, {
          project: 'amber',
          id: question.id,
          revision: question.revision,
          answer: 'Bienvenida',
        });
        question.clarifications[0].answer = body.answer;
        question.revision++;
        question.status = 'doing';
      } else {
        assert.equal(url.pathname, '/api/portal-decision');
        const ok = body.id === approve.id;
        const ticket = ok ? approve : adjust;
        assert.deepEqual(body, {
          project: 'amber',
          id: ticket.id,
          revision: ticket.revision,
          decision: ok ? 'approve' : 'changes',
          comment: ok ? '' : 'Acortar el título',
        });
        ticket.status = ok ? 'done' : 'doing';
        ticket.revision++;
        ticket.decisions = [{ ...body, at: new Date().toISOString(), summary: ticket.summary }];
      }
      return json({ ok: true });
    } catch (error) {
      errors.push(error.message);
      return route.fulfill({ status: 500 });
    }
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const marker = page.locator('.qa-marker');
  const row = (id) => page.locator('.map-item').filter({ hasText: id });
  const picker = page.locator('#map-page');
  const frame = page.frameLocator('iframe');
  const refresh = async () => {
    const read = reads;
    await button('Actualizar').click();
    await page.waitForFunction(() => document.body.getAttribute('aria-busy') === 'false');
    assert.ok(reads > read);
  };
  const noOverflow = async () => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  };

  // An email only selects the exact, still-pending revision after authentication.
  const reviewLink = portal + '/portal#review=amber/QA-002/2';
  await page.goto(reviewLink);
  await page.locator('#email').fill('client@example.test');
  assert.equal(page.url(), portal + '/portal');
  assert.deepEqual([reads, frames, writes.length], [0, 0, 0]);
  await button('Enviar código').click();
  await page.locator('#code').fill('45671234');
  await button('Entrar').click();
  await page.locator('.map-panel #report-QA-002').waitFor();
  await marker.first().waitFor();
  await button('Aprobar cambio').waitFor();
  await button('Pedir ajustes').waitFor();
  await noOverflow();
  assert.deepEqual([reads, frames, writes.length], [1, 1, 0]);
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  await page.goto(reviewLink.replace('amber', 'absent'));
  await page.getByText(/No encontramos esa revisión/).waitFor();
  assert.deepEqual([reads, frames], [1, 1]);
  await page.goto(reviewLink.replace('/2', '/1'));
  await page.getByText(/Esta revisión cambió/).waitFor();
  assert.equal(await button('Aprobar cambio').count(), 0);
  assert.deepEqual([reads, frames], [1, 1]);
  approve.revision++;
  await page.goto(reviewLink);
  await page.waitForFunction(() => document.body.getAttribute('aria-busy') === 'false' && !location.hash);
  await page.getByText(/Esta revisión cambió/).waitFor();
  assert.equal(await button('Aprobar cambio').count(), 0);
  assert.deepEqual([reads, frames], [2, 1]);
  approve.revision--;
  approve.page = 'retired';
  await page.goto(reviewLink);
  await page.locator('#report-QA-002').waitFor();
  assert.equal(await page.locator('iframe').count(), 0);
  assert.equal(await page.locator('#ticket-choice').inputValue(), 'QA-002');
  // The portal may offer only immediate alerts. Neither opening nor filling the form enrolls a client.
  const instant = page.locator('#instant-alerts');
  const daily = page.locator('#daily-reminders');
  const mailbox = instant.locator('input[type=email]');
  const consent = instant.getByRole('checkbox');
  const enable = button('Activar avisos inmediatos');
  const disable = button('Desactivar avisos inmediatos');
  await instant.locator('summary').click();
  assert.equal(await daily.count(), 0);
  assert.match(await instant.innerText(), /cambie su estado.*pregunta.*revisar un cambio/);
  assert.match(await instant.innerText(), /Reemplazará/);
  await noOverflow();
  await mailbox.fill('client@example.test');
  await enable.click();
  assert.deepEqual(alertCalls, []);
  await consent.check();
  await instant.locator('summary').click();
  await page.waitForFunction(() => document.querySelector('#instant-alerts input').value === '');
  await instant.locator('summary').click();
  assert.equal(await consent.isChecked(), false);
  assert.deepEqual(alertCalls, []);
  await mailbox.fill('other@example.test');
  await consent.check();
  await enable.click();
  await instant.getByText(/mismo correo/).waitFor();
  assert.equal(await mailbox.inputValue(), '');
  assert.equal(await consent.isChecked(), false);
  assert.equal(instantAlerts.active, false);
  await mailbox.fill('client@example.test');
  await consent.check();
  await enable.click();
  await disable.waitFor();
  assert.equal(await mailbox.count(), 0);
  assert.equal(instantAlerts.active, true);
  assert.equal(reminders.active, false);
  assert.deepEqual(alertCalls, ['enable', 'enable']);
  assert.doesNotMatch(await instant.innerText(), /@/);
  await noOverflow();
  await button('← Mis proyectos').click();
  await button('Ver reportes').waitFor();
  approve.page = 'home';
  dailyAvailable = true;
  instantAlerts.unconfirmed = true;
  origin = 'https://other.example.test';
  await page.goto(reviewLink);
  await page.locator('#report-QA-002').waitFor();
  assert.equal(await page.locator('iframe').count(), 0);
  assert.equal(await page.locator('#ticket-choice').inputValue(), 'QA-002');
  await button('← Mis proyectos').click();
  await button('Ver reportes').waitFor();
  origin = landing;
  reads = frames = 0;
  await button('Ver reportes').click();
  await daily.locator('summary').click();
  await daily.locator('input').fill('client@example.test');
  await button('Activar recordatorios').click();
  await button('Desactivar recordatorios').waitFor();
  assert.equal(reminders.active, true);
  await instant.locator('summary').click();
  await instant.getByText(/confirmar el envío de un aviso/).waitFor();
  assert.equal(instantAlerts.active, true);
  failAlert = true;
  await disable.click();
  await instant.getByText(/No pudimos confirmar el cambio/).waitFor();
  assert.equal(instantAlerts.active, true);
  assert.equal(reminders.active, true);
  await noOverflow();
  failAlert = false;
  await disable.click();
  await enable.waitFor();
  assert.equal(await consent.isChecked(), false);
  assert.equal(await mailbox.inputValue(), '');
  assert.equal(await instant.getByText(/confirmar el envío de un aviso/).count(), 0);
  assert.equal(instantAlerts.active, false);
  assert.equal(reminders.active, true);
  assert.deepEqual(alertCalls, ['enable', 'enable', 'disable', 'disable']);
  alertsAvailable = false;
  await noOverflow();
  await button('Ver en la página').click();
  await marker.first().waitFor();
  assert.equal(await marker.innerText(), '1+');
  await noOverflow();
  assert.equal(reads, 2);
  assert.equal(
    await page.locator('iframe').getAttribute('src'),
    landing + '/inicio?draftDomain=amber.example.test&qa=send#qa-map',
  );
  assert.equal(await page.locator('iframe').getAttribute('sandbox'), 'allow-scripts allow-same-origin');
  assert.equal(await frame.locator('body').evaluate(() => document.referrer), '');
  assert.equal(await marker.count(), 1);
  assert.match(
    await marker.getAttribute('aria-label'),
    /2 reportes.*QA-002.*Por aprobar.*QA-001.*Por responder/,
  );
  const before = await marker.boundingBox();
  // Neither an unrelated window, another origin, nor malformed or mismatched data can move a marker.
  await page.evaluate((origin) => {
    const source = document.querySelector('iframe').contentWindow;
    const data = {
      type: 'qa-map:layout',
      project: 'amber',
      page: 'home',
      boxes: [{ target: 'page', x: 0, y: 0, width: 300, height: 300 }],
    };
    for (const message of [
      { source, origin: 'https://other.example.test', data },
      { source: window, origin, data },
      { source, origin, data: { ...data, project: 'other' } },
      { source, origin, data: { ...data, page: 'more' } },
      {
        source,
        origin,
        data: { ...data, boxes: [...data.boxes, { ...data.boxes[0], target: 'hero', x: NaN }] },
      },
      { source, origin, data: { ...data, type: 'qa-map:approve' } },
    ])
      dispatchEvent(new MessageEvent('message', message));
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, landing);
  assert.deepEqual(await marker.boundingBox(), before);
  assert.equal(writes.length, 0);

  await marker.click();
  await row('QA-001').click();
  const answer = page.getByLabel('Tu respuesta');
  await answer.fill('Bienvenida');
  await button('Lista de reportes').click();
  await picker.selectOption('more');
  await button('← Volver al reporte').click();
  await marker.click();
  assert.equal(await answer.inputValue(), 'Bienvenida');
  assert.equal(await picker.inputValue(), 'home');
  await button('Enviar respuesta').click();
  await page.locator('.conversation').getByText('Bienvenida').waitFor();
  assert.match(await marker.getAttribute('aria-label'), /QA-001 · En curso/);
  await marker.click();
  await row('QA-002').click();
  await page.goto(reviewLink);
  await page.locator('.map-panel #report-QA-002').waitFor();
  await marker.first().waitFor();
  assert.deepEqual(writes, ['QA-001']);
  await button('Aprobar cambio').click();
  await button('Lista de reportes').click();
  await button('Confirmar aprobación').click();
  await page.getByText('Aprobado por el cliente').waitFor();
  assert.match(await marker.getAttribute('aria-label'), /QA-002 · Finalizado/);
  await button('Lista de reportes').click();
  for (const id of ['QA-004', 'QA-006', 'QA-007']) assert.match(await row(id).innerText(), /Sin punto/);
  await row('QA-004').click();
  assert.equal(await button('Centrar punto').count(), 0);
  await button('Lista de reportes').click();
  await row('QA-003').click();
  await page.locator('.qa-marker[aria-label="QA-003 · Por aprobar"]').waitFor();
  await button('Pedir ajustes').click();
  await page.getByLabel('Ajustes necesarios (obligatorio)').fill('Acortar el título');
  await button('Confirmar ajustes').click();
  await page.getByText('Ajustes solicitados', { exact: true }).waitFor();
  await noOverflow();
  assert.deepEqual(writes, ['QA-001', 'QA-002', 'QA-003']);
  assert.equal(frames, 2);
  const messages = await frame.locator('body').evaluate(() => window.received);
  assert.ok(messages.filter((m) => m.type === 'qa-map:connect').length >= 2);
  assert.ok(messages.some((m) => m.type === 'qa-map:locate' && m.py === 7200));
  for (const msg of messages) {
    const expected = { type: 'qa-map:connect', project: 'amber', page: 'home' };
    if (msg.type === 'qa-map:locate') {
      expected.type = msg.type;
      Object.assign(
        expected,
        msg.target === 'page'
          ? { target: 'page', px: 5000, py: 7200 }
          : { target: 'hero', px: 5000, py: 5000 },
      );
    }
    assert.deepEqual(msg, expected);
  }

  await picker.selectOption('more');
  await row('QA-005').click();
  assert.equal(await marker.count(), 0);
  const review = page.locator('#report-QA-005 a');
  assert.equal(
    await review.getAttribute('href'),
    landing + '/mas?draftDomain=amber.example.test&qa=send#pin=page,5000,5000,1024,2400',
  );
  if (width === 320) await page.getByText(/No se pudieron situar los puntos/).waitFor();
  await button('← Volver al reporte').click();
  assert.equal(await page.locator('#ticket-choice').inputValue(), 'QA-005');
  assert.equal(await page.locator('iframe').count(), 0);
  await daily.locator('summary').click();
  assert.equal(await instant.count(), 0);
  await button('Desactivar recordatorios').click();
  await button('Activar recordatorios').waitFor();
  assert.equal(reminders.active, false);
  origin = 'https://other.example.test';
  await refresh();
  assert.equal(await button('Ver en la página').count(), 0);
  origin = landing;
  await refresh();
  await button('Ver en la página').click();
  await picker.waitFor();
  revoked = true;
  await refresh();
  await page.getByText(/Este proyecto ya no está disponible/).waitFor();
  assert.equal(await page.locator('iframe').count(), 0);
  revoked = false;
  await page.goto(portal + '/portal');
  await button('Ver reportes').click();
  await button('Ver en la página').click();
  await picker.waitFor();
  ends = Date.now() + 700;
  // Refresh the project TTL, then the expired session is rechecked against /api/portal.
  await refresh();
  await page.locator('#login').waitFor();
  assert.equal(await page.locator('iframe').count(), 0);
  assert.equal(await page.locator('.report').count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
  console.log(engine.name() + ' · ' + width + ' px · map passed');
}

try {
  for (const width of [1440, 390, 320]) await exercise(width);
} finally {
  await browser.close();
}
