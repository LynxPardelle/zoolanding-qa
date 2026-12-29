// Browser contract test, synthetic values only. All requests terminate inside the test.
import { chromium, webkit } from 'playwright-core';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
const origin = 'https://portal.example.invalid';
import { credentials } from '../scripts/testing-access.mjs';
import { resolveProject } from '../src/catalog.mjs';
const safari = process.argv.includes('--webkit');
const browser = safari ? await webkit.launch() : await chromium.launch({ channel: 'chrome', headless: true });
const project = resolveProject('zooberiah', 'testing');
try {
  for (const width of [1440, 390, 320]) {
    const context = await browser.newContext({
      viewport: { width, height: 850 },
      hasTouch: width < 500,
      isMobile: width < 500,
    });
    const code = randomBytes(22).toString('hex');
    const errors = [];
    const p = await context.newPage();
    p.setDefaultTimeout(6000);
    p.on('pageerror', () => errors.push('page'));
    let active = false,
      revoked = false,
      role = 'reporter';
    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      const name = url.pathname.slice(1);
      if (
        [
          'report',
          'board',
          'qa.css',
          'app.js',
          'alerts.js',
          'alerts.css',
          'rounds.js',
          'rounds.css',
          'decision.js',
          'decision.css',
          'screenshot.js',
          'screenshot.css',
          'admin.css',
          'admin.js',
        ].includes(name)
      ) {
        const file = name.includes('.') ? name : 'index.html';
        return route.fulfill({
          body: (await readFile('web/' + file, 'utf8')).replace('__QA_STAGE__', 'testing'),
          contentType:
            {
              'index.html': 'text/html',
              'qa.css': 'text/css',
              'app.js': 'text/javascript',
              'alerts.js': 'text/javascript',
              'alerts.css': 'text/css',
              'rounds.js': 'text/javascript',
              'rounds.css': 'text/css',
              'decision.js': 'text/javascript',
              'decision.css': 'text/css',
              'screenshot.js': 'text/javascript',
              'screenshot.css': 'text/css',
              'admin.js': 'text/javascript',
              'admin.css': 'text/css',
            }[file] + '; charset=utf-8',
        });
      }
      if (req.method() === 'POST') {
        const headers = await req.allHeaders();
        if (headers.origin !== origin || headers.referer) {
          errors.push('Expected an exact origin and no referrer.');
          return route.fulfill({ status: 403, json: {} });
        }
      }
      if (name === 'api/login') {
        const input = req.postDataJSON();
        const account = credentials(code);
        active =
          input.username === account.username &&
          input.password === account.password &&
          input.project === project.id;
        return route.fulfill({ status: active ? 200 : 401, json: { role } });
      }
      if (name === 'api/logout') {
        active = false;
        return route.fulfill({ json: { ok: true } });
      }
      if (name === 'api/state')
        return route.fulfill({
          status: active ? 200 : revoked ? 403 : 401,
          json: active
            ? {
                pages: project.pages.slice(0, 2),
                title: project.title,
                project: project.id,
                role,
                expires: Date.now() + 100000,
                csrf: 'fixture',
                stage: 'testing',
                tickets: [
                  {
                    id: 'QA-003',
                    status: 'new',
                    page: 'old',
                    target: 'old',
                    width: 390,
                    kind: 'change',
                    impact: 'medium',
                    assignee: '',
                    expected: 'Ajustar un título anterior',
                    actual: '',
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                  },
                ],
              }
            : { error: 'Acceso vencido.' },
        });
      return route.abort();
    });
    for (role of ['reporter', 'operator']) {
      await p.goto(
        origin +
          (role === 'operator'
            ? '/board?project=zooberiah'
            : '/report?project=zooberiah&page=sites&target=landingFilters&width=' + width),
      );
      if (role === 'operator') {
        await p.locator('#identity:visible').waitFor();
        await p.locator('#login-mode').click();
      }
      await p.locator('#access:visible').waitFor();
      assert.equal(await p.locator('#pilot').isVisible(), false);
      assert.equal(await p.locator('#identity').isVisible(), false);
      await p.locator('[name=code]').fill(code);
      await p.locator('#access button').click();
      await p.locator(role === 'reporter' ? '#capture:visible' : '#review:visible').waitFor();
      if (role === 'reporter') assert.equal(await p.inputValue('#target'), 'landingFilters');
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.ok((await p.locator('body').innerText()).includes('Elemento anterior'));
      active = false;
      revoked = true;
      await p.reload();
      if (role === 'operator') {
        await p.locator('#identity:visible').waitFor();
        await p.locator('#login-mode').click();
      }
      await p.locator('#access:visible').waitFor();
      assert.ok(!(await p.locator('body').innerText()).includes('Ajustar un título anterior'));
    }
    assert.deepEqual(errors, []);
    await context.close();
    console.log('Testing browser contract OK', width);
  }
} finally {
  await browser.close();
}
