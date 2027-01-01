// Synthetic manager sessions only. The browser intercepts all requests, including the GitHub form.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

const origin = 'https://qa.example.test';
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await engine.launch(engine === webkit ? {} : { channel: 'chrome' });
const repo = 'ejemplo/taller';
const slug = 'equipo-qa-de-prueba';
const installUrl = 'https://github.com/apps/' + slug + '/installations/new';
const base = origin + '/projects?project=taller#work';
const project = (id) => ({
  id,
  title: id,
  domain: id + '.example.test',
  tickets: [],
  repos: [repo],
  enabled: true,
  endsAt: null,
  unreadable: false,
});
const policy =
  "default-src 'none'; script-src 'self'; img-src data: blob:; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action ";

async function exercise(width) {
  const page = await browser.newPage({
    viewport: { width, height: width === 320 ? 568 : 880 },
    hasTouch: width < 600,
    isMobile: width < 600,
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(7000);
  const errors = [],
    posts = [],
    handOffs = [];
  page.on('pageerror', (err) => errors.push(err.name));
  const csrf = crypto.randomUUID(),
    state = crypto.randomUUID(),
    code = crypto.randomUUID();
  let registryVersion = 41,
    allowVerification = false,
    allowCallback = false;
  const github = { automatic: true, connected: false, canRegister: false, installed: [] };
  const fixture = (visibility) => ({
    name: 'QA Demo',
    public: visibility === 'public',
    redirect_url: origin + '/github-return',
    default_permissions: { issues: 'write', pull_requests: 'read' },
  });
  await page.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    try {
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
      if (url.origin === 'https://github.com') {
        assert.equal(url.pathname, '/settings/apps/new');
        assert.equal(request.method(), 'POST');
        assert.deepEqual([...url.searchParams], [['state', state]]);
        assert.equal(request.headers()['x-qa-csrf'], undefined);
        assert.equal(request.headers().referer, undefined);
        const data = new URLSearchParams(request.postData());
        assert.deepEqual([...data.keys()], ['manifest']);
        const manifest = JSON.parse(data.get('manifest'));
        assert.deepEqual(manifest, fixture(posts.at(-1).visibility));
        handOffs.push(manifest.public);
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><title>Ejemplo local</title>',
        });
      }
      assert.equal(url.origin, origin);
      let file = url.pathname.slice(1);
      if (file === 'projects') file = 'index.html';
      if (file === 'github-return') file = 'github-return.html';
      if (/^[a-z-]+\.(html|js|css)$/.test(file)) {
        const type = { html: 'text/html', js: 'application/javascript', css: 'text/css' }[file.split('.')[1]];
        return route.fulfill({
          contentType: type + '; charset=utf-8',
          body: readFileSync(new URL('../web/' + file, import.meta.url), 'utf8').replace(
            '__QA_STAGE__',
            'testing',
          ),
          headers: {
            'Content-Security-Policy':
              policy + (file === 'index.html' ? 'https://github.com/settings/apps/new' : "'none'"),
            'Referrer-Policy': 'no-referrer',
            'Cache-Control': 'no-store',
          },
        });
      }
      if (file === 'api/work') {
        assert.equal(request.method(), 'GET');
        assert.ok(['?project=taller', '?project=zooberiah'].includes(url.search));
        return route.fulfill({
          json: {
            project: url.searchParams.get('project'),
            stage: 'testing',
            role: 'operator',
            csrf,
            registryVersion,
            github,
            now: Math.floor(Date.now() / 1000),
            expires: Date.now() + 180000,
            today: '2026-07-15',
            me: 'qa-equipo',
            collaborators: [],
            projects: [project('taller'), project('estudio')],
          },
        });
      }
      assert.equal(file, 'api/github-settings');
      assert.equal(request.method(), 'POST');
      assert.equal(request.headers()['x-qa-csrf'], csrf);
      assert.equal(url.search, '');
      const input = request.postDataJSON();
      posts.push(input);
      if (input.action === 'finish') {
        assert.deepEqual(input, { action: 'finish', state, code, project: 'zooberiah' });
        if (!allowCallback) return route.fulfill({ status: 403, json: { error: 'Registro caducado.' } });
        Object.assign(github, { connected: true, slug });
        return route.fulfill({ json: { ok: true, connected: true, slug } });
      }
      assert.equal(input.project, 'taller');
      if (input.action === 'prepare') {
        assert.equal(github.canRegister, true);
        assert.deepEqual(input, { action: 'prepare', visibility: input.visibility, project: 'taller' });
        return route.fulfill({ json: { state, manifest: fixture(input.visibility) } });
      }
      assert.equal(input.registryVersion, registryVersion);
      if (input.action === 'automatic') {
        assert.equal(input.enabled, github.automatic ? 'no' : 'yes');
        github.automatic = !github.automatic;
      } else {
        assert.deepEqual(input, { action: 'verify', repo, registryVersion, project: 'taller' });
        assert.ok(github.canRegister && github.connected);
        if (!allowVerification)
          return route.fulfill({ status: 409, json: { error: 'Falta instalar la App en el repositorio.' } });
        github.installed = [repo];
        github.writable = [repo];
      }
      registryVersion++;
      return route.fulfill({ json: { ok: true } });
    } catch (err) {
      errors.push(err.message);
      return route.fulfill({ status: 500, json: { error: 'Error de simulación.' } });
    }
  });
  const modal = page.getByRole('dialog', { name: 'GitHub App' });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const fits = async () =>
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          [...document.querySelectorAll('dialog[open]')].every((el) => el.scrollWidth <= el.clientWidth + 1),
      ),
    );
  const open = async () => {
    await button('GitHub App').click();
    await modal.waitFor();
    await fits();
    assert.equal(await modal.locator('.work-github-row').count(), 1);
  };
  const update = async (name) => {
    const refreshed = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/work');
    await button(name).click();
    await refreshed;
    await modal.waitFor({ state: 'detached' });
    await page.locator('#loading').waitFor({ state: 'hidden' });
  };
  const callback = origin + '/github-return?' + new URLSearchParams({ code, state });
  const checkInstall = async (link) => {
    assert.equal(await link.getAttribute('href'), installUrl);
    assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await link.getAttribute('target'), '_blank');
  };
  try {
    await page.goto(base);
    await open();
    assert.match(await modal.innerText(), /cuenta permanente/);
    assert.equal(await modal.locator('select').count(), 0);
    assert.equal(await button('Registrar en GitHub ↗').count(), 0);
    await button('Cerrar panel').click();
    assert.equal(posts.length, 0);

    github.canRegister = true;
    await page.reload();
    await open();
    await update('Pausar sincronización');
    await open();
    assert.match(await modal.innerText(), /Sincronización en pausa/);
    await update('Activar sincronización');
    assert.equal(github.automatic, true);
    assert.equal(registryVersion, 43);
    for (const visibility of ['private', 'public']) {
      await open();
      const picker = modal.locator('[name=visibility]');
      assert.equal(await picker.inputValue(), 'private');
      await picker.selectOption(visibility);
      await Promise.all([
        page.waitForURL('https://github.com/settings/apps/new?*'),
        button('Registrar en GitHub ↗').click(),
      ]);
      assert.equal(posts.at(-1).visibility, visibility);
      assert.equal(handOffs.at(-1), visibility === 'public');
      await page.goto(base);
    }
    assert.deepEqual(handOffs, [false, true]);
    const prior = posts.length;
    await page.goto(callback + '&extra=true');
    await page.getByText(/No se pudo confirmar/).waitFor();
    assert.equal(page.url(), origin + '/github-return');
    assert.equal(posts.length, prior);
    await page.goto(callback);
    await page.getByText(/No se pudo confirmar/).waitFor();
    assert.equal(await page.locator('#install').isVisible(), false);
    assert.equal(page.url(), origin + '/github-return');
    allowCallback = true;
    await page.goto(callback);
    await page.locator('#install').waitFor();
    assert.equal(page.url(), origin + '/github-return');
    await checkInstall(page.locator('#install'));
    await fits();
    await page.goto(base);
    await open();
    await checkInstall(modal.getByRole('link', { name: /Instalar en GitHub/ }));
    const verify = 'Verificar y activar ' + repo;
    await button(verify).click();
    await modal.getByText('Falta instalar la App en el repositorio.').waitFor();
    assert.equal(registryVersion, 43);
    assert.ok(await button(verify).isEnabled());
    await fits();
    allowVerification = true;
    await update(verify);
    await open();
    assert.match(await modal.innerText(), /App verificada/);
    assert.match(await modal.innerText(), /Creación de Issues habilitada/);
    assert.match(await modal.innerText(), /30 minutos/);
    assert.ok(await button('Volver a verificar ' + repo).isVisible());
    await button('Cerrar panel').click();
    github.canRegister = false;
    await page.reload();
    await open();
    assert.equal(await button('Volver a verificar ' + repo).count(), 0);
    assert.deepEqual(errors, []);
    console.log(engine.name(), width, 'GitHub App handoff, callback, synchronization and verification OK');
  } finally {
    await page.close();
  }
}
try {
  for (const width of [1440, 390, 320]) await exercise(width);
} finally {
  await browser.close();
}
