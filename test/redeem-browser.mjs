// Every origin is mocked. The only accepted exchange is a single explicit same-origin POST.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';

const portal = 'https://qa.example.invalid';
const start = portal + '/start';
const invite = portal + '/invite';
const exchange = portal + '/api/open-invite';
const target = 'https://test.example.invalid/catalogo?draftDomain=demo.example&qa=send';
const assets = new Map(
  ['invite.html', 'invite.js', 'qa.css'].map((name) => [
    name === 'invite.html' ? '/invite' : '/' + name,
    {
      body: readFileSync(new URL('../web/' + name, import.meta.url)),
      contentType:
        { html: 'text/html', js: 'application/javascript', css: 'text/css' }[name.split('.')[1]] +
        '; charset=utf-8',
    },
  ]),
);

async function exercise(context) {
  const entry = randomBytes(32).toString('hex');
  const key = randomBytes(32).toString('hex');
  const errors = [];
  let allowed = false;
  let calls = 0;
  let visits = 0;
  let reply;
  const privateValue = (text) => text.includes(entry) || text.includes(key);
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    try {
      const headers = await req.allHeaders();
      assert.ok(!privateValue(url.href));
      if (url.href === exchange) {
        assert.equal(req.method(), 'POST');
        assert.equal(headers.origin, portal);
        assert.ok(!headers.referer);
        assert.match(headers['content-type'], /^application\/json/);
        const body = req.postDataJSON();
        assert.deepEqual(Object.keys(body), ['entry']);
        assert.ok(body.entry === entry);
        return route.fulfill(await reply);
      }
      assert.equal(req.method(), 'GET');
      assert.equal(req.postData(), null);
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
      if (url.href === target) {
        visits++;
        assert.ok(req.isNavigationRequest());
        assert.ok(!headers.referer && !headers.cookie && !privateValue(JSON.stringify(headers)));
        return route.fulfill({ contentType: 'text/html', body: '<h1>Landing</h1>' });
      }
      assert.equal(url.origin, portal);
      if (url.href === start) return route.fulfill({ contentType: 'text/html', body: '<h1>Inicio</h1>' });
      const asset = assets.get(url.pathname);
      assert.ok(asset);
      if (url.pathname !== '/invite') assert.ok(!headers.referer);
      return route.fulfill(asset);
    } catch {
      errors.push('Unexpected navigation or disclosure');
      return route.abort();
    }
  });
  const page = await context.newPage();
  // Count synchronously. Header collection in the route handler can finish after click() resolves.
  page.on('request', (request) => {
    if (request.url() !== exchange) return;
    calls++;
    if (!allowed) errors.push('Unexpected or duplicate exchange');
    allowed = false;
  });
  page.on('pageerror', () => errors.push('Page error'));
  page.on('console', (event) => {
    if (privateValue(event.text())) errors.push('Private console message');
  });
  const enter = page.getByRole('button', { name: 'Entrar a la revisión' });
  const notice = page.getByRole('status');
  const clean = async () => {
    assert.ok(page.url() === invite);
    assert.ok(
      await page.evaluate(
        () =>
          !location.hash &&
          !location.search &&
          !history.state &&
          !localStorage.length &&
          !sessionStorage.length &&
          document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    assert.ok(!privateValue(await page.locator('body').innerText()));
  };
  async function open(suffix, valid) {
    const before = calls;
    await page.goto(start);
    const previousLength = await page.evaluate(() => history.length);
    await page.goto(invite + suffix);
    if (valid) await enter.waitFor();
    else await notice.filter({ hasText: /incompleto/ }).waitFor();
    await clean();
    assert.equal(await page.evaluate(() => history.length), previousLength + 1);
    assert.equal(await enter.isVisible(), valid);
    assert.equal(calls, before);
    assert.equal(visits, 0);
    assert.deepEqual(errors, []);
  }
  async function press(response) {
    reply = response;
    allowed = true;
    const before = calls;
    await Promise.all([page.waitForRequest(exchange), enter.click()]);
    assert.equal(calls, before + 1);
  }

  // A preview, malformed fragment, query parameter or reload cannot redeem an invitation.
  for (const suffix of ['', '#short', '#' + 'Z'.repeat(64), '?extra=1#' + entry]) await open(suffix, false);
  await open('#' + entry, true);
  await page.reload();
  await notice.filter({ hasText: /incompleto/ }).waitFor();
  assert.ok(!(await enter.isVisible()));
  assert.equal(calls, 0);
  for (const status of [400, 403]) {
    await open('#' + entry, true);
    await press({ status, json: { error: entry } });
    await notice.filter({ hasText: /incompleto/ }).waitFor();
    assert.ok(!(await enter.isVisible()));
    await clean();
  }
  await open('#' + entry, true);
  for (const response of [
    { status: 503, json: { error: entry } },
    { json: { target: target.replace('https:', 'http:') } },
    { json: { target: target.replace('test.', 'other.') } },
    { json: { target: target + '&unexpected=1' } },
    { json: { target: target + '#fragment' } },
  ]) {
    await press(response);
    await notice.filter({ hasText: /No se pudo abrir/ }).waitFor();
    assert.ok(await enter.isEnabled());
    await clean();
    assert.equal(visits, 0);
    assert.deepEqual(errors, []);
  }

  // Hold the successful response to check double activation and the subsequent cross-origin navigation.
  const pending = Promise.withResolvers();
  const before = calls;
  try {
    await press(pending.promise);
    assert.ok(await enter.isDisabled());
    await enter.evaluate((button) => button.click());
    assert.equal(calls, before + 1);
    assert.equal(visits, 0);
  } finally {
    pending.resolve({
      headers: { 'set-cookie': '__Host-qa=' + key + '; Secure; HttpOnly; Path=/; SameSite=Strict' },
      json: { target },
    });
  }
  await page.waitForURL(target);
  assert.equal(visits, 1);
  assert.equal(calls, before + 1);
  assert.ok(
    await page.evaluate(
      () => !document.referrer && !document.cookie && !localStorage.length && !sessionStorage.length,
    ),
  );
  assert.ok(
    (await context.cookies(portal)).some((c) => c.name === '__Host-qa' && c.value === key && c.httpOnly),
  );
  assert.equal((await context.cookies(target)).length, 0);
  await page.goBack();
  assert.ok(page.url() === start);
  assert.equal(calls, before + 1);
  assert.deepEqual(errors, []);
}

const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const width of [1440, 390, 320]) {
    const context = await browser.newContext({
      viewport: { width, height: width === 320 ? 568 : 860 },
      isMobile: width < 600,
      hasTouch: width < 600,
      reducedMotion: 'reduce',
      locale: 'es-MX',
      serviceWorkers: 'block',
    });
    context.setDefaultTimeout(10_000);
    try {
      await exercise(context);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
