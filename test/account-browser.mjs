import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright-core';

const host = 'https://qa.example.invalid';
const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome' });
const username = 'qa-example';
const secret = () => 'Aa6!' + randomUUID();
try {
  for (const width of [1440, 390, 320]) {
    const ctx = await browser.newContext({
      viewport: { width, height: width === 320 ? 568 : 880 },
      isMobile: width < 600,
      hasTouch: width < 600,
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    let pass = secret(),
      logged = false,
      posts = [];
    const errors = [];
    page.on('pageerror', () => errors.push('page'));
    const project = {
      id: 'zooberiah',
      title: 'Ejemplo',
      domain: 'site.example.org',
      enabled: true,
      pages: [{ id: 'home', title: 'Inicio', path: '/', controls: [] }],
    };
    const admin = { username, projects: [project], clients: [], landingOrigin: 'https://test.example.org' };
    await ctx.route('**/*', async (route) => {
      const req = route.request(),
        u = new URL(req.url());
      if (u.origin !== host) return route.abort();
      const file = u.pathname.slice(1);
      if (
        [
          'board',
          'app.js',
          'alerts.js',
          'alerts.css',
          'rounds.js',
          'rounds.css',
          'decision.js',
          'decision.css',
          'screenshot.js',
          'screenshot.css',
          'admin.js',
          'qa.css',
          'admin.css',
        ].includes(file)
      ) {
        const path = file === 'board' ? 'index.html' : file;
        const text = await readFile(new URL('../web/' + path, import.meta.url), 'utf8');
        return route.fulfill({
          body: text.replace('__QA_STAGE__', 'testing'),
          contentType:
            { html: 'text/html', css: 'text/css', js: 'application/javascript' }[path.split('.')[1]] +
            '; charset=utf-8',
        });
      }
      const result = (ok, json) =>
        route.fulfill({ status: ok ? 200 : 401, json: ok ? json : { error: 'Acceso no disponible.' } });
      if (file === 'api/state')
        return result(logged, {
          project: project.id,
          role: 'operator',
          stage: 'testing',
          pages: project.pages,
          title: project.title,
          admin,
          csrf: 'fixture',
          tickets: [],
          expires: Date.now() + 1800000,
        });
      if (req.method() === 'POST') {
        posts.push(file);
        const h = await req.allHeaders(),
          input = req.postDataJSON();
        if (h.origin !== host || h.referer || u.search || input.project !== project.id) return result(false);
        if (file === 'api/administrator') {
          logged = input.username === username && input.password === pass;
          return result(logged, { role: 'operator' });
        }
        if (file === 'api/password' && h['x-qa-csrf'] === 'fixture' && logged && input.current === pass) {
          pass = input.password;
          logged = false;
          return result(true, { ok: true });
        }
        if (file === 'api/logout') {
          logged = false;
          return result(true, { ok: true });
        }
      }
      return route.abort();
    });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const fits = async () =>
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const login = async () => {
      await page.locator('#identity:visible').waitFor();
      await page.fill('#identity [name=username]', username);
      await page.fill('#identity [name=password]', pass);
      await button('Iniciar sesión').click();
      await button('Mi cuenta').waitFor();
      await fits();
      assert.ok(!(await page.inputValue('#identity [name=password]')));
    };
    await page.goto(host + '/board?project=zooberiah');
    await login();
    await button('Mi cuenta').click();
    await fits();
    const old = pass,
      next = secret();
    await page.fill('#password-form [name=current]', old);
    await page.fill('#password-form [name=password]', next);
    await page.fill('#password-form [name=confirm]', secret());
    await button('Guardar contraseña').click();
    await page.getByText('Las contraseñas nuevas no coinciden.').waitFor();
    assert.deepEqual(posts, ['api/administrator']);
    await page.fill('#password-form [name=confirm]', next);
    await button('Guardar contraseña').click();
    await page.locator('#identity:visible').waitFor();
    assert.ok(pass === next);
    assert.equal(await page.locator('#personal').isVisible(), false);
    assert.ok(await page.evaluate(() => !localStorage.length && !sessionStorage.length));
    await login();
    await button('Salir').click();
    await page.locator('#identity:visible').waitFor();
    assert.deepEqual(posts, ['api/administrator', 'api/password', 'api/administrator', 'api/logout']);
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log('Account login, password and logout OK', width);
  }
} finally {
  await browser.close();
}
