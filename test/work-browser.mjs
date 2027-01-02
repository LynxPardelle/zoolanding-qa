// Synthetic manager, projects and GitHub metadata. All requests are intercepted.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

const origin = 'https://qa.example.test';
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === webkit ? {} : { channel: 'chrome' });
const me = 'qa-equipo';
const repo = 'ejemplo/taller';
const issue = 'https://github.com/' + repo + '/issues/21';
const pr = 'https://github.com/' + repo + '/pull/39';
const checkedAt = '2026-07-15T20:40:24.000Z';
const ticket = (n, extra = {}) => ({
  id: 'QA-' + String(n).padStart(3, '0'),
  status: 'new',
  impact: 'medium',
  context: n === 1 ? 'Inicio · Contactar' : 'Catálogo · Producto ' + n,
  priority: '',
  assignee: '',
  due: '',
  revision: 3,
  workVersion: 0,
  waiting: false,
  issue: '',
  pr: '',
  issueState: '',
  prState: '',
  checkedAt: '',
  updatedAt: checkedAt,
  expected: 'Solicitud privada',
  note: 'Nota interna',
  ...extra,
});
const project = (id, title, tickets, extra = {}) => ({
  id,
  title,
  domain: id + '.example.test',
  enabled: true,
  pages: 2,
  clients: { total: 1, active: 1 },
  round: null,
  tickets,
  repos: [],
  endsAt: null,
  unreadable: false,
  ...extra,
});

async function exercise(width) {
  const page = await browser.newPage({
    viewport: { width, height: width === 320 ? 568 : 880 },
    hasTouch: width < 600,
    isMobile: width < 600,
    serviceWorkers: 'block',
    timezoneId: 'Asia/Tokyo',
  });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.name));
  // Isolate the user's clipboard and exercise both permission outcomes.
  await page.addInitScript(() => {
    window.copies = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(text) {
          if (window.copies.length) throw new Error('Denied');
          window.copies.push(text);
        },
      },
    });
  });
  const a = project(
    'taller',
    'Taller Ámbar',
    [
      ticket(1, {
        status: 'doing',
        assignee: me,
        priority: 'high',
        due: '2026-07-14',
        impact: 'high',
        issue,
        pr,
        issueState: 'open',
        prState: 'draft',
        checkedAt,
      }),
      ticket(2, { status: 'blocked', priority: 'medium', due: '2026-07-15', assignee: 'qa-diseno' }),
      ticket(3, {
        status: 'done',
        priority: 'low',
        due: '2026-07-10',
        assignee: me,
        pr,
        prState: 'merged',
        checkedAt,
      }),
      ticket(4, { priority: 'low', impact: 'high', due: '2026-07-28' }),
      ticket(5, { priority: 'high', due: '2026-07-15', assignee: me, status: 'verify', issue }),
    ],
    { repos: [repo] },
  );
  const b = project('estudio', 'Estudio Norte', [ticket(1)], { enabled: false });
  const c = project('revista', 'Revista Agua', []);
  let projects = [a, b, c];
  const collaborators = [];
  const csrf = crypto.randomUUID();
  let version = 5,
    writeStatus = 200;
  const writes = [];
  const github = { connected: true, automatic: true };
  let issueAccess = false;
  const base = origin + '/projects?project=taller#work';
  const ready = async () => page.locator('#loading').waitFor({ state: 'hidden' });
  const rows = page.locator('.work-list > li');
  const tab = (mode) => page.locator('.work-tab[data-view="' + mode + '"]');
  const row = (p, id) => page.locator('.work-list li[data-project="' + p + '"][data-id="' + id + '"]');
  const sheet = page.locator('dialog.work-dialog');
  const edit = async (p, id) => {
    await row(p, id).locator('.work-edit').click();
    await sheet.waitFor();
  };
  const click = async (name) => {
    await page.getByRole('button', { name, exact: true }).click();
    await ready();
  };
  const filter = (key, value) => page.locator('.work-filters [name="' + key + '"]').selectOption(value);
  const field = (name) => sheet.locator('[name="' + name + '"]');
  const fits = async () => {
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          [...document.querySelectorAll('dialog[open]')].every((d) => d.scrollWidth <= d.clientWidth + 1),
      ),
    );
  };
  const shot = async (name) => {
    if (process.env.QA_WORK_SHOTS && (width === 1440 || width === 390))
      await page.screenshot({
        path: process.env.QA_WORK_SHOTS + '/Mi-trabajo-' + name + '-' + width + '.png',
      });
  };
  await page.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    try {
      assert.equal(url.origin, origin);
      let file = url.pathname.slice(1);
      if (file === 'favicon.ico') return route.fulfill({ status: 204 });
      if (file === 'projects') file = 'index.html';
      if (/^[a-z-]+\.(html|js|css)$/.test(file)) {
        return route.fulfill({
          contentType:
            { html: 'text/html', js: 'application/javascript', css: 'text/css' }[file.split('.')[1]] +
            '; charset=utf-8',
          body: readFileSync(new URL('../web/' + file, import.meta.url), 'utf8').replace(
            '__QA_STAGE__',
            'testing',
          ),
          headers: {
            'Content-Security-Policy':
              "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data: blob:",
          },
        });
      }
      if (file === 'api/app-releases') {
        assert.equal(request.method(), 'GET');
        return route.fulfill({
          json: {
            registryVersion: version,
            releases: [{ project: 'taller', state: 'matched', checkedAt: new Date().toISOString() }],
          },
        });
      }
      if (file === 'api/work') {
        assert.equal(request.method(), 'GET');
        assert.equal(url.search, '?project=taller');
        return route.fulfill({
          json: {
            project: 'taller',
            stage: 'testing',
            role: 'operator',
            csrf,
            now: Math.floor(Date.now() / 1000),
            expires: Date.now() + 180000,
            me,
            today: '2026-07-15',
            registryVersion: version,
            appReleases: true,
            collaborators,
            github,
            projects,
          },
        });
      }
      assert.equal(request.method(), 'POST');
      assert.equal(request.headers()['x-qa-csrf'], csrf);
      if (file === 'api/logout') return route.fulfill({ json: { ok: true } });
      const input = request.postDataJSON();
      writes.push(input);
      if (file === 'api/work-issue' && writeStatus === 502) {
        const target = projects.find((p) => p.id === input.project).tickets.find((t) => t.id === input.id);
        target.issuePending = true;
        target.issuePendingRepo = input.repo;
        target.workVersion++;
        return route.fulfill({
          status: 502,
          json: { error: 'Resultado desconocido.' },
        });
      }
      if (writeStatus !== 200)
        return route.fulfill({
          status: writeStatus,
          json: { error: 'Tarea actualizada en otro dispositivo.' },
        });
      const p = projects.find((p) => p.id === input.project);
      if (file === 'api/github-settings') {
        assert.ok(github.canRegister && github.installed.includes(input.repo));
        assert.deepEqual(input, {
          action: 'verify',
          repo: 'ejemplo/otro',
          registryVersion: version,
          project: 'taller',
        });
        version++;
        if (issueAccess) github.writable.push(input.repo);
        return route.fulfill({ json: { ok: true, ...github } });
      } else if (file === 'api/work-collaborator') {
        assert.equal(input.registryVersion, version++);
        const { alias, name, active } = input;
        const entry = { alias, name, active: active === 'yes' };
        const existing = collaborators.find((c) => c.alias === alias);
        if (existing) Object.assign(existing, entry);
        else collaborators.push(entry);
      } else if (file === 'api/work-repo') {
        assert.equal(input.registryVersion, version++);
        p.repos = input.repos ? input.repos.split(',') : [];
      } else {
        const t = p.tickets.find((t) => t.id === input.id);
        assert.equal(input.revision, t.revision);
        assert.equal(input.workVersion, t.workVersion);
        if (file === 'api/work-ack') {
          assert.equal(t.assignee, me);
          t.assignmentUnread = false;
        } else if (file === 'api/work-issue-reset') {
          assert.equal(t.issuePending, true);
          t.issuePending = false;
          delete t.issuePendingRepo;
        } else if (file === 'api/work-issue') {
          assert.equal(input.repo, repo);
          assert.equal(t.issue, '');
          assert.equal(t.issuePending, false);
          Object.assign(t, {
            issue,
            issueState: 'open',
            developmentState: 'todo',
          });
          t.workVersion++;
          return route.fulfill({ json: { ok: true, issue } });
        } else if (file === 'api/work-save') {
          for (const key of ['assignee', 'due', 'priority', 'issue', 'pr']) t[key] = input[key];
          if ('assistant' in input) {
            t.assistant = input.assistant;
            t.assistantMode = input.assistantMode;
          }
        } else {
          assert.equal(file, 'api/work-sync');
          Object.assign(t, { issueState: 'closed', prState: 'merged', checkedAt });
        }
        if (file !== 'api/work-ack') t.workVersion++;
      }
      return route.fulfill({ json: { ok: true } });
    } catch (e) {
      errors.push(e.message);
      return route.fulfill({ status: 500, json: { error: 'Simulación fallida.' } });
    }
  });
  try {
    await page.goto(base);
    await rows.first().waitFor();
    await ready();
    await fits();
    assert.equal(await rows.count(), 5);
    assert.equal(await tab('late').locator('b').innerText(), '1');
    assert.equal(await tab('today').locator('b').innerText(), '2');
    assert.equal(await tab('mine').locator('b').innerText(), '2');
    assert.equal(await tab('done').locator('b').innerText(), '1');
    assert.equal(await rows.first().getAttribute('data-id'), 'QA-001');
    assert.equal(
      await row('estudio', 'QA-001').locator('.work-ticket').getAttribute('href'),
      '/board?project=estudio#ticket=QA-001',
    );
    assert.match(await row('estudio', 'QA-001').innerText(), /En pausa/);
    assert.doesNotMatch(await page.innerText('.work'), /Solicitud privada|Nota interna/);
    assert.match(await row('estudio', 'QA-001').innerText(), /Inicio · Contactar/);
    assert.match(await page.innerText('.work-connection'), /Sincronización automática activa/);
    await shot('pendientes');
    await tab('implement').click();
    assert.equal(await rows.count(), 2);
    assert.equal(await tab('implement').locator('b').innerText(), '2');
    assert.equal(await rows.first().getAttribute('data-id'), 'QA-001');
    assert.equal(await row('estudio', 'QA-001').count(), 0);
    assert.equal(await page.locator('.work-filters [name=order]').inputValue(), 'priority');
    await fits();
    await tab('implement').evaluate((node) => node.scrollIntoView({ block: 'start' }));
    await shot('bandeja-ia');
    await page.getByText('Pedir un plan a mi IA').click();
    const plan = page.locator('.work-plan .work-prompt');
    assert.match(await plan.innerText(), /qa_list_implementation con {"assignment":"mine"}/);
    await page.locator('.work-plan select').selectOption('current');
    assert.match(await plan.innerText(), /qa_list_implementation con {"assistant":"current"}/);
    await page.locator('.work-plan select').selectOption('unassigned');
    assert.match(await plan.innerText(), /qa_list_implementation con {"assignment":"unassigned"}/);
    assert.doesNotMatch(await plan.innerText(), /Taller|Nota interna|Solicitud privada|QA-00|qa-equipo/);
    await click('Copiar consulta');
    assert.deepEqual(await page.evaluate(() => window.copies), [await plan.innerText()]);
    await page.evaluate(() => {
      window.copies = [];
    });
    await fits();
    await page.getByText('Pedir un plan a mi IA').click();
    await row('taller', 'QA-001').locator('.work-implementation button').click();
    await field('goal').fill('Ajustar el menú en móvil.');
    await field('criteria').fill('Se puede cerrar el menú con el teclado.');
    await click('Vista previa');
    const briefPlan = await sheet.locator('.work-brief').innerText();
    assert.match(
      briefPlan,
      /qa_get_work_context con {"project":"taller","id":"QA-001","revision":3,"workVersion":0}/,
    );
    assert.match(briefPlan, /PR #39 en repositorio 1/);
    assert.match(briefPlan, /una prueba para cada criterio/);
    assert.doesNotMatch(briefPlan, /Solicitud privada|Nota interna|@|github\.com|qa-equipo/);
    await click('Editar texto');
    await field('goal').fill('');
    await field('criteria').fill('');
    await click('Cancelar');
    assert.equal(writes.length, 0);
    assert.match(await page.locator('.work nav a[href$="#deliveries"]').innerText(), /Entregas/);
    await edit('taller', 'QA-001');
    assert.equal(await field('assistant').inputValue(), '');
    assert.ok(await field('assistantMode').isDisabled());
    await field('assistant').selectOption('Claude');
    assert.equal(await field('assistantMode').inputValue(), 'investigate');
    await field('assistantMode').selectOption('review');
    await field('assistant').evaluate((node) => node.scrollIntoView({ block: 'center' }));
    await fits();
    await shot('asignar-ia');
    await click('Guardar cambios');
    await sheet.waitFor({ state: 'detached' });
    assert.equal(writes.at(-1).assistant, 'Claude');
    assert.equal(writes.at(-1).assistantMode, 'review');
    assert.equal(writes.at(-1).assignee, me);
    assert.equal(writes.at(-1).workVersion, 0);
    assert.match(await row('taller', 'QA-001').innerText(), /Claude · Revisar/);
    await row('taller', 'QA-001').locator('.work-implementation button').click();
    await field('goal').fill('Revisar el menú en móvil.');
    await field('criteria').fill('Se puede cerrar con el teclado.');
    await click('Vista previa');
    const review = await sheet.locator('.work-brief').innerText();
    assert.match(review, /Claude · Revisar/);
    assert.match(review, /No edites archivos/);
    assert.doesNotMatch(review, /implementa el cambio/);
    await click('Editar texto');
    await field('goal').fill('');
    await field('criteria').fill('');
    await click('Cancelar');
    if (width <= 720) await click('Filtros y orden');
    await filter('assistant', 'Claude');
    assert.equal(await rows.count(), 1);
    await fits();
    await filter('assistant', 'unassigned');
    assert.equal(await rows.count(), 1);
    assert.equal(await rows.first().getAttribute('data-id'), 'QA-004');
    await filter('assistant', '');
    if (width <= 720) await click('Filtros y orden');
    await edit('taller', 'QA-001');
    assert.equal(await field('assistantMode').inputValue(), 'review');
    await field('assistant').selectOption('');
    await click('Guardar cambios');
    await sheet.waitFor({ state: 'detached' });
    assert.equal(writes.at(-1).assistantMode, '');
    assert.equal(writes.at(-1).assistant, '');
    assert.equal(writes.at(-1).workVersion, 1);
    await tab('mine').click();
    await page.getByText('Aplicaciones en TEST · 1 de 1 versiones verificadas', { exact: true }).waitFor();
    assert.equal(await page.locator('.work-filters [name=order]').inputValue(), 'due');
    assert.equal(await rows.count(), 2);
    await tab('late').click();
    assert.equal(await rows.count(), 1);
    await tab('today').click();
    assert.equal(await rows.count(), 2);
    await tab('done').click();
    assert.equal(await rows.count(), 1);
    await edit('taller', 'QA-003');
    assert.equal(await field('assistant').count(), 0);
    assert.equal(await field('assignee').getAttribute('required'), '');
    assert.deepEqual(await field('assignee').evaluate((el) => Array.from(el.list.options, (o) => o.value)), [
      me,
      'qa-diseno',
    ]);
    await click('Cancelar');
    await tab('pending').click();
    if (width <= 720) await click('Filtros y orden');
    await page.getByRole('searchbox').fill('catalogo');
    assert.equal(await rows.count(), 3);
    await page.getByRole('searchbox').fill('');
    await filter('priority', 'high');
    assert.equal(await rows.count(), 2);
    await filter('github', 'open');
    assert.equal(await rows.count(), 1);
    await filter('assignee', me);
    await page.getByRole('searchbox').fill('ambar');
    await click('Actualizar');
    assert.equal(await rows.count(), 1);
    assert.equal(await page.getByRole('searchbox').inputValue(), 'ambar');
    await fits();
    await click('Limpiar filtros');
    await filter('project', 'estudio');
    assert.equal(await rows.count(), 1);
    await edit('estudio', 'QA-001');
    await fits();
    await click('Asignarme');
    assert.equal(await field('assignee').inputValue(), me);
    await field('priority').selectOption('high');
    await field('due').fill('2026-07-15');
    page.once('dialog', (d) => d.dismiss());
    await page.evaluate(() => {
      location.hash = '#notifications';
    });
    await page.waitForFunction((url) => location.href === url, base);
    assert.equal(await field('due').inputValue(), '2026-07-15');
    writeStatus = 409;
    await click('Guardar cambios');
    await sheet.getByText('Tarea actualizada en otro dispositivo.').waitFor();
    assert.equal(await field('due').inputValue(), '2026-07-15');
    page.once('dialog', (d) => d.dismiss());
    await page.keyboard.press('Escape');
    assert.ok(await sheet.isVisible());
    writeStatus = 200;
    await click('Guardar cambios');
    await sheet.waitFor({ state: 'detached' });
    assert.deepEqual(writes.at(-1), {
      project: 'estudio',
      id: 'QA-001',
      revision: 3,
      workVersion: 0,
      assignee: me,
      due: '2026-07-15',
      priority: 'high',
      issue: '',
      pr: '',
    });
    assert.equal(a.tickets[0].due, '2026-07-14');
    assert.equal(await rows.count(), 1);
    await click('Limpiar filtros');
    await click('Repositorios de GitHub');
    await fits();
    await field('project').selectOption('revista');
    await field('repo1').fill('https://github.com/ejemplo/revista');
    await click('Guardar repositorios');
    assert.ok(await sheet.isVisible());
    await field('repo1').fill('ejemplo/revista');
    await field('repo2').fill('ejemplo/REVISTA');
    await click('Guardar repositorios');
    assert.ok(await sheet.isVisible());
    page.once('dialog', (d) => d.dismiss());
    await field('project').selectOption('estudio');
    assert.equal(await field('project').inputValue(), 'revista');
    await field('repo2').fill('ejemplo/servicio');
    await click('Guardar repositorios');
    await sheet.waitFor({ state: 'detached' });
    assert.deepEqual(writes.at(-1), {
      project: 'revista',
      registryVersion: 5,
      repos: 'ejemplo/revista,ejemplo/servicio',
    });
    await edit('taller', 'QA-002');
    await fits();
    await shot('editar');
    const draft = sheet.getByRole('link', { name: /Preparar Issue/ });
    assert.equal(await draft.getAttribute('rel'), 'noopener noreferrer');
    const url = new URL(await draft.getAttribute('href'));
    assert.equal(url.href.split('?')[0], 'https://github.com/' + repo + '/issues/new');
    assert.deepEqual([...url.searchParams], [['title', 'Cambio QA-002']]);
    assert.equal(
      await sheet.getByRole('link', { name: /Preparar PR/ }).getAttribute('href'),
      'https://github.com/' + repo + '/compare',
    );
    const before = writes.length;
    await field('issue').fill('https://github.com.evil.test/' + repo + '/issues/21');
    await click('Guardar cambios');
    assert.equal(writes.length, before);
    await field('issue').fill(issue);
    await field('pr').fill('https://github.com/ejemplo/otro/pull/39');
    await click('Guardar cambios');
    assert.equal(writes.length, before);
    await field('pr').fill(pr);
    await click('Guardar cambios');
    await sheet.waitFor({ state: 'detached' });
    assert.deepEqual(writes.at(-1), {
      project: 'taller',
      id: 'QA-002',
      revision: 3,
      workVersion: 0,
      assignee: 'qa-diseno',
      priority: 'medium',
      due: '2026-07-15',
      issue,
      pr,
    });
    assert.equal(
      await row('taller', 'QA-002')
        .getByRole('link', { name: /Issue #21/ })
        .getAttribute('href'),
      issue,
    );
    await edit('taller', 'QA-002');
    await field('priority').selectOption('low');
    const saved = writes.length;
    await click('Consultar estado en GitHub');
    assert.equal(writes.length, saved);
    assert.match(await sheet.locator('.work-error').innerText(), /Guarda los cambios/);
    await field('priority').selectOption('medium');
    await click('Consultar estado en GitHub');
    await sheet.waitFor({ state: 'detached' });
    assert.deepEqual(writes.at(-1), { project: 'taller', id: 'QA-002', revision: 3, workVersion: 1 });
    assert.match(await row('taller', 'QA-002').innerText(), /PR #39 · Integrado/);
    await page.goto(base + '/QA-002');
    await sheet.waitFor();
    assert.equal(await field('pr').inputValue(), pr);
    await click('Quitar Issue');
    await click('Quitar Pull Request');
    await click('Guardar cambios');
    await sheet.waitFor({ state: 'detached' });
    assert.equal(writes.at(-1).pr, '');
    const roster = page.locator('#work-roster');
    const n = page.locator('.work-notices');
    const ack = row('estudio', 'QA-001').locator('.work-new-assignment button');
    const person = (alias) =>
      roster
        .locator('li')
        .filter({ has: page.getByRole('button', { name: 'Editar colaborador ' + alias, exact: true }) });
    const teamShot = async (name) => {
      if (process.env.QA_TEAM_SHOTS && (width === 390 || width === 1440)) {
        if (name !== 'avisos' || width === 1440) await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: process.env.QA_TEAM_SHOTS + '/Equipo-' + name + '-' + width + '.png' });
      }
    };
    for (const name of ['GitHub App', 'Avisos por correo'])
      assert.ok(await page.getByRole('button', { name, exact: true }).isVisible());
    assert.ok(await n.isHidden());
    Object.assign(b.tickets[0], { assignmentAt: checkedAt, assignmentUnread: true });
    Object.assign(a.tickets[0], { assignmentAt: checkedAt, assignmentUnread: true });
    collaborators.push({ alias: 'qa-diseno', name: 'Diseño', active: true });
    await click('Actualizar');
    assert.match(await n.innerText(), /2 asignaciones nuevas/);
    await click('Directorio');
    await click('Registrar mi alias');
    assert.equal(await field('alias').inputValue(), me);
    await field('name').fill('Coordinación');
    writeStatus = 409;
    await click('Guardar colaborador');
    await sheet.getByText('Tarea actualizada en otro dispositivo.').waitFor();
    assert.equal(await field('name').inputValue(), 'Coordinación');
    writeStatus = 200;
    await click('Guardar colaborador');
    await sheet.waitFor({ state: 'detached' });
    assert.deepEqual(writes.at(-1), {
      project: 'taller',
      registryVersion: 6,
      name: 'Coordinación',
      alias: me,
      active: 'yes',
    });
    assert.deepEqual(await person(me).locator('b').allTextContents(), ['3', '1', '2']);
    await click('Agregar colaborador');
    const priorWrites = writes.length;
    await field('name').fill('Desarrollo web');
    await field('alias').fill('QA-EQUIPO');
    await click('Guardar colaborador');
    assert.match(await sheet.locator('.work-error').innerText(), /Ya existe/);
    assert.equal(writes.length, priorWrites);
    await field('alias').fill('qa-front');
    await click('Guardar colaborador');
    await sheet.waitFor({ state: 'detached' });
    assert.deepEqual(await person('qa-front').locator('b').allTextContents(), ['0', '0', '0']);
    await fits();
    await teamShot('directorio');
    await click('Ver tareas de ' + me);
    assert.equal(await rows.count(), 3);
    assert.equal(await page.locator('.work-filters [name=assignee]').inputValue(), me);
    await click('Limpiar filtros');
    await page.getByRole('searchbox').fill('coordinacion');
    assert.equal(await rows.count(), 3);
    await click('Ver avisos');
    assert.equal(await rows.count(), 2);
    assert.equal(await page.locator('.work-filters [name="query"]').inputValue(), '');
    await fits();
    if (width <= 720) assert.ok((await rows.first().boundingBox()).y < 500);
    await teamShot('avisos');
    writeStatus = 409;
    await ack.click();
    await row('estudio', 'QA-001').getByText('Tarea actualizada en otro dispositivo.').waitFor();
    assert.match(await n.innerText(), /2 asignaciones nuevas/);
    writeStatus = 200;
    await ack.click();
    await row('estudio', 'QA-001').waitFor({ state: 'detached' });
    assert.deepEqual(writes.at(-1), { project: 'estudio', id: 'QA-001', revision: 3, workVersion: 1 });
    assert.match(await n.innerText(), /1 asignación nueva/);
    await row('taller', 'QA-001').locator('.work-new-assignment button').click();
    await n.getByText('Estás al día con tus asignaciones').waitFor();
    await click('Volver a pendientes');
    assert.ok(await n.isHidden());
    await click('Directorio');
    await click('Editar colaborador qa-diseno');
    assert.ok(await field('alias').evaluate((el) => el.readOnly));
    await field('active').selectOption('no');
    await click('Guardar colaborador');
    await sheet.waitFor({ state: 'detached' });
    assert.deepEqual(writes.at(-1), {
      project: 'taller',
      registryVersion: 8,
      alias: 'qa-diseno',
      name: 'Diseño',
      active: 'no',
    });
    assert.match(await person('qa-diseno').innerText(), /En pausa/);
    await click('Directorio');
    await edit('taller', 'QA-002');
    assert.equal(await field('assignee').inputValue(), 'qa-diseno');
    assert.equal(await field('collaborator').locator('option[value="qa-diseno"]').count(), 0);
    await click('Cancelar');
    await edit('taller', 'QA-004');
    const was = writes.length;
    await field('assignee').fill('QA-DISENO');
    await click('Guardar cambios');
    assert.equal(writes.length, was);
    assert.match(await sheet.locator('.work-error').innerText(), /en pausa/);
    await field('collaborator').selectOption('qa-front');
    assert.equal(await field('assignee').inputValue(), 'qa-front');
    await fits();
    await click('Guardar cambios');
    await sheet.waitFor({ state: 'detached' });
    assert.equal(writes.at(-1).assignee, 'qa-front');
    assert.match(await row('taller', 'QA-004').innerText(), /Desarrollo web/);
    projects.push(
      project('libro', 'Edición', [], { unreadable: true }),
      project('marca', 'Identidad', [], { deferred: true }),
      project('viejo', 'Proyecto vencido', [], { endsAt: 2 }),
    );
    c.tickets = Array.from({ length: 9 }, (_, i) => ticket(i + 1));
    await click('Actualizar');
    assert.equal(await rows.count(), 12);
    assert.match(await page.innerText('.op-partial'), /2 proyectos sin datos/);
    assert.equal(await page.locator('.op-partial a').getAttribute('href'), '/projects?project=marca#work');
    assert.doesNotMatch(await page.textContent('.work'), /Proyecto vencido/);
    await click('Siguiente');
    assert.equal(await rows.count(), 2);
    await fits();
    await click('Anterior');
    // The page opened on Taller. The Issue must target the selected project, even with the same folio.
    const task = ticket(1);
    const other = 'ejemplo/otro';
    const target = project('estudio', 'Estudio Norte', [task], {
      repos: [other, repo],
    });
    projects = [a, target];
    Object.assign(github, {
      installed: [other, repo],
      writable: [repo],
      canRegister: false,
    });
    const create = sheet.getByRole('button', {
      name: 'Crear Issue',
      exact: true,
    });
    const publish = sheet.getByRole('button', { name: 'Publicar en GitHub' });
    const verify = sheet.getByRole('button', { name: 'Verificar y crear Issue' });
    const selected = row('estudio', 'QA-001');
    const openTask = () => edit('estudio', 'QA-001');
    await click('Actualizar');
    await openTask();
    assert.equal(await create.count(), 0);
    assert.equal(await verify.count(), 0);
    await click('Cancelar');
    github.canRegister = true;
    target.enabled = false;
    await click('Actualizar');
    await openTask();
    assert.equal(await sheet.getByText('Preparar implementación').count(), 0);
    assert.equal(await create.count(), 0);
    assert.equal(await verify.count(), 0);
    await click('Cancelar');
    target.enabled = true;
    await click('Actualizar');
    await openTask();
    assert.equal(await field('repo').inputValue(), repo);
    await field('repo').selectOption(other);
    assert.equal(await create.count(), 0);
    const beforeVerification = writes.length;
    await field('priority').selectOption('high');
    await verify.click();
    assert.equal(writes.length, beforeVerification);
    await field('priority').selectOption('');
    await verify.click();
    await sheet.getByText(/solo tiene acceso de lectura/).waitFor();
    assert.ok(await draft.isVisible());
    assert.equal(await field('title').count(), 0);
    assert.equal(writes.length, beforeVerification + 1);
    await fits();
    issueAccess = true;
    await verify.click();
    await field('title').waitFor();
    assert.match(await sheet.innerText(), /ejemplo\/otro/);
    assert.equal(await field('title').inputValue(), '');
    assert.equal(writes.length, beforeVerification + 2);
    await click('Cancelar');
    await openTask();
    assert.equal(await field('repo').inputValue(), other);
    assert.equal(await verify.count(), 0);
    await field('repo').selectOption(repo);
    await field('priority').selectOption('high');
    await click('Crear Issue');
    assert.match(await sheet.locator('.work-error').innerText(), /Guarda los cambios/);
    await field('priority').selectOption('');
    await click('Crear Issue');
    assert.equal(await field('title').inputValue(), '');
    assert.equal(await field('body').inputValue(), '');
    const sent = writes.length;
    const title = 'Ampliar el área del botón';
    const body = 'En móvil, aumentar el alto.\nComprobar el resultado en pantalla pequeña.';
    await field('title').fill(title);
    await field('body').fill('https://example.test');
    await click('Vista previa');
    assert.match(await sheet.locator('.work-error').innerText(), /enlaces/);
    await field('body').fill(body);
    await click('Vista previa');
    assert.ok(await publish.isDisabled());
    assert.match(await sheet.innerText(), /ejemplo\/taller/);
    assert.doesNotMatch(await sheet.innerText(), /Nota interna|Solicitud privada|Contactar/);
    assert.equal(await sheet.locator('.work-issue-preview p').textContent(), body);
    await field('confirm').check();
    await click('Editar texto');
    assert.equal(await field('body').inputValue(), body);
    await click('Vista previa');
    assert.ok(await publish.isDisabled());
    assert.equal(writes.length, sent);
    await field('confirm').check();
    await fits();
    await shot('issue');
    writeStatus = 502;
    await click('Publicar en GitHub');
    await sheet.getByText(/Actualiza el tablero/).waitFor();
    assert.ok(await publish.isHidden());
    assert.equal(writes.length, sent + 1);
    page.once('dialog', (d) => d.accept());
    await click('Volver al tablero');
    writeStatus = 200;
    await selected.getByText('Revisar publicación').waitFor();
    await openTask();
    assert.equal(await create.count(), 0);
    assert.equal(await draft.count(), 0);
    assert.equal(await field('repo').inputValue(), repo);
    assert.ok(await field('repo').isDisabled());
    assert.equal(
      await sheet.getByRole('link', { name: /Revisar Issues/ }).getAttribute('href'),
      'https://github.com/' + repo + '/issues',
    );
    assert.match(await sheet.innerText(), /Publicación sin confirmar/);
    await field('issue').fill('https://github.com/' + other + '/issues/15');
    await click('Guardar cambios');
    assert.match(await sheet.locator('.work-error').innerText(), /publicación pendiente/);
    await field('issue').fill('');
    await fits();
    page.once('dialog', (d) => d.dismiss());
    await click('Desbloquear creación');
    assert.equal(writes.length, sent + 1);
    page.once('dialog', (d) => d.accept());
    await click('Desbloquear creación');
    await sheet.waitFor({ state: 'detached' });
    assert.deepEqual(writes.at(-1), {
      project: 'estudio',
      id: task.id,
      revision: 3,
      workVersion: 1,
      confirm: 'checked',
    });
    await openTask();
    await field('repo').selectOption(repo);
    await click('Crear Issue');
    await field('title').fill('  ' + title + ' ');
    await field('body').fill(body);
    await click('Vista previa');
    await field('confirm').check();
    await click('Publicar en GitHub');
    await sheet.waitFor({ state: 'detached' });
    assert.deepEqual(writes.at(-1), {
      project: 'estudio',
      id: task.id,
      revision: 3,
      workVersion: 2,
      repo,
      title,
      body,
      confirm: 'publish',
    });
    assert.equal(await page.locator('.work-saved a').getAttribute('href'), issue);
    assert.match(await selected.innerText(), /Issue #21 · Abierto/);
    assert.match(await selected.innerText(), /Por iniciar/);
    await openTask();
    assert.match(await sheet.innerText(), /Closes #21/);
    assert.equal(await create.count(), 0);
    const beforePrompt = writes.length;
    await sheet.getByText('Instrucciones para IA').click();
    const prompt = await sheet.locator('.work-prompt').innerText();
    assert.ok(prompt.includes('qa_get_work_context con {"project":"estudio","id":"QA-001"}'));
    assert.doesNotMatch(
      prompt,
      /@|\.test|https:|github\.com|Estudio Norte|Nota interna|Solicitud privada|Contactar|taller/,
    );
    assert.deepEqual(await page.evaluate(() => window.copies), []);
    assert.equal(
      await sheet.getByRole('link', { name: /Conectar asistentes/ }).getAttribute('href'),
      '/assistants',
    );
    await fits();
    await click('Copiar instrucciones');
    await sheet.getByText(/Instrucciones copiadas/).waitFor();
    await click('Copiar instrucciones');
    await sheet.getByText(/Copia manualmente/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.copies), [prompt]);
    assert.equal(writes.length, beforePrompt);
    await field('priority').selectOption('high');
    await click('Preparar implementación');
    assert.match(await sheet.locator('.work-error').innerText(), /Guarda los cambios/);
    await field('priority').selectOption('');
    await click('Preparar implementación');
    await fits();
    const brief = sheet.locator('.work-brief');
    const consent = field('confirmBrief');
    const copyTask = sheet.getByRole('button', { name: 'Copiar tarea' });
    assert.equal(await field('destination').inputValue(), '2');
    for (const key of ['goal', 'criteria', 'files', 'tests', 'steps'])
      assert.equal(await field(key).inputValue(), '');
    await click('Vista previa');
    assert.match(await sheet.locator('.work-error').innerText(), /Completa el objetivo/);
    await field('criteria').fill('Botón legible a 320 px.\nEl menú se puede cerrar con teclado.');
    await field('criteria').press('Enter');
    assert.equal(writes.length, beforePrompt);
    for (const unsafe of [
      'demo@example.test',
      'https://example.test',
      'token=sample',
      '<img>',
      '1234567890',
    ]) {
      await field('goal').fill(unsafe);
      await click('Vista previa');
      assert.match(await sheet.locator('.work-error').innerText(), /texto simple/);
      assert.equal(await brief.innerText(), '');
    }
    await field('goal').fill('Ajustar el menú en móvil.');
    await field('steps').fill('Abrir y cerrar el menú.');
    await field('tests').fill('Probar con teclado.');
    for (const unsafe of ['../private.txt', '/etc/example', 'src/secret.json', '.env', 'src/test.ts?key=1']) {
      await field('files').fill(unsafe);
      await click('Vista previa');
      assert.match(await sheet.locator('.work-error').innerText(), /rutas relativas/);
    }
    await field('files').fill('src/menu.ts\nsrc/menu.spec.ts');
    assert.equal(await sheet.locator('.work-error').textContent(), '');
    await sheet.evaluate((dialog) => (dialog.scrollTop = 0));
    await shot('implementacion');
    await click('Vista previa');
    await fits();
    assert.ok(await copyTask.isDisabled());
    assert.match(
      await brief.innerText(),
      /Consulta qa_get_work_context con \{"project":"estudio","id":"QA-001","revision":3,"workVersion":3\}/,
    );
    assert.match(await brief.innerText(), /revisión 3/);
    assert.match(await brief.innerText(), /Issue #21 en repositorio 2/);
    assert.match(await brief.innerText(), /solo en el repositorio 2/);
    assert.doesNotMatch(
      await brief.innerText(),
      /@|github\.com|Estudio Norte|Nota interna|Solicitud privada|Contactar|taller|ejemplo\/otro|qa-equipo/,
    );
    await consent.check();
    await click('Editar texto');
    await field('destination').selectOption('1');
    await field('goal').fill('Ampliar el menú en móvil.');
    await click('Vista previa');
    const draftText = await brief.textContent();
    await shot('instrucciones');
    assert.match(draftText, /solo en el repositorio 1/);
    for (const expected of [
      'Ampliar',
      '320 px',
      'Probar con teclado',
      'Abrir y cerrar',
      'src/menu.spec.ts',
      'No publiques',
    ])
      assert.ok(draftText.includes(expected));
    assert.ok(await copyTask.isDisabled());
    await consent.check();
    await click('Copiar tarea');
    await sheet.getByText(/Copia manualmente/).waitFor();
    assert.equal(await page.evaluate(() => window.getSelection().toString()), draftText);
    await page.evaluate(() => {
      window.copies = [];
    });
    await click('Copiar tarea');
    await sheet.getByText(/Instrucciones copiadas/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.copies), [draftText]);
    assert.equal(writes.length, beforePrompt);
    await click('Cerrar');
    Object.assign(task, {
      pr,
      prState: 'open',
      prAuto: true,
      developmentState: 'review',
    });
    await click('Actualizar');
    if (width <= 720 && !(await page.locator('.work-filters').isVisible())) await click('Filtros y orden');
    await filter('github', 'review');
    assert.equal(await rows.count(), 1);
    assert.match(await selected.innerText(), /PR detectado/);
    assert.match(await selected.innerText(), /En revisión de código/);
    await fits();
    await openTask();
    assert.match(await sheet.innerText(), /quitas este PR/);
    await click('Quitar Issue');
    await click('Guardar cambios');
    assert.match(await sheet.locator('.work-error').innerText(), /PR detectado/);
    page.once('dialog', (d) => d.accept());
    await click('Cancelar');
    await click('Limpiar filtros');
    const merged = { pr, prState: 'merged', developmentState: 'validation' };
    const testing = { environment: 'testing', state: 'success', checkedAt };
    target.tickets = [
      ticket(1, { ...merged, deployment: testing }),
      ticket(2, { ...merged, deployment: { ...testing, state: 'failure', environment: 'production' } }),
      ticket(3, { ...merged, deployment: { ...testing, state: 'pending', environment: 'development' } }),
      ticket(4, merged),
      ticket(5, { ...merged, deployment: { ...testing, checkedAt: 'invalid' } }),
      ticket(6, { pr, prState: 'open', deployment: testing }),
      ticket(7, { ...merged, deployment: { ...testing, environment: 'production' } }),
      ticket(8, { ...merged, deployment: { ...testing, environment: 'development' } }),
    ];
    await click('Actualizar');
    if (width <= 720 && !(await page.locator('.work-filters').isVisible())) await click('Filtros y orden');
    await filter('project', 'estudio');
    assert.equal(await row('estudio', 'QA-006').locator('.work-deploy').count(), 0);
    for (const [option, expected, label] of [
      ['deploy-failure', 1, 'Despliegue fallido · Producción'],
      ['deploy-pending', 1, 'Despliegue pendiente · Desarrollo'],
      ['deployed-development', 1, 'Despliegue exitoso · Desarrollo'],
      ['deployed-production', 1, 'Despliegue exitoso · Producción'],
      ['deploy-unknown', 2, 'Despliegue sin confirmar'],
      ['deployed-testing', 1, 'Despliegue exitoso · Testing'],
    ]) {
      await filter('github', option);
      assert.equal(await rows.count(), expected);
      assert.equal(await rows.first().locator('.work-deploy').innerText(), label);
      assert.match(await rows.first().innerText(), /Para validar/);
      await fits();
    }
    await openTask();
    assert.match(await sheet.innerText(), /Estado informado por GitHub.*CT\./);
    assert.match(await sheet.innerText(), /Comprueba el cambio/);
    await fits();
    await click('Cancelar');
    await click('Limpiar filtros');
    projects = [target];
    target.tickets = [
      ticket(1, { waiting: true }),
      ticket(2, { status: 'awaiting' }),
      ticket(3, { issuePending: true }),
      ticket(4, { pr, prState: 'open' }),
      ticket(5, { pr, prState: 'merged' }),
      ticket(6, { status: 'blocked' }),
    ];
    await click('Actualizar');
    await tab('implement').click();
    assert.equal(await rows.count(), 0);
    assert.match(await page.innerText('.op-empty'), /Sin tareas listas/);
    await tab('pending').click();
    target.tickets = [task];
    Object.assign(task, { pr: '', prState: '', prAuto: false, prSuppressed: true, developmentState: 'todo' });
    await click('Actualizar');
    await openTask();
    assert.match(await sheet.innerText(), /La detección está desactivada/);
    await click('Cancelar');
    projects = [project('sin-tareas', 'Próximo proyecto', [])];
    await click('Actualizar');
    assert.match(await page.innerText('.op-empty'), /configurar los repositorios/);
    await click('Repositorios de GitHub');
    assert.equal(await field('project').inputValue(), 'sin-tareas');
    await click('Cancelar');
    projects = [];
    await click('Actualizar');
    assert.ok(await page.getByText(/No hay proyectos/).isVisible());
    await click('Salir');
    await page.locator('#identity:visible').waitFor();
    assert.equal(await page.locator('.work').count(), 0);
    assert.deepEqual(errors, []);
    console.log(engine.name(), width, 'work planning, private links, repository controls and sync OK');
  } finally {
    await page.close();
  }
}
try {
  for (const width of [1440, 390, 320]) await exercise(width);
} finally {
  await browser.close();
}
