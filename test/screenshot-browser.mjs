// Run entirely offline with procedurally drawn test images and a mocked display picker.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright-core';
import { sanitizeShot } from '../src/screenshot.mjs';

const portal = 'https://qa.example.invalid';
const markup = `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/qa.css"><link rel="stylesheet" href="/screenshot.css">
<main><section class="box"><form id="capture"><textarea></textarea><div id="root"></div></form><div id="preview"></div></section></main>
<script type="module" src="/start.js"></script></html>`;
const start = `
import {createScreenshot,previewShot} from './screenshot.js';
const root=document.querySelector('#root');
const picker=async options=>{
  window.captureOptions=options;
  if(window.delay) await new Promise(resolve=>{window.finish=resolve});
  return {
    getTracks(){ return [{stop(){window.stopped=true}}] },
    getVideoTracks(){ return [{getSettings(){return {displaySurface:window.surface||'browser'}}}] },
  };
};
Object.defineProperty(navigator,'mediaDevices',{value:{getDisplayMedia:picker},configurable:true});
const make=document.createElement.bind(document);
document.createElement=(tag,...args)=>{
  if(tag!=='video')return make(tag,...args);
  const video=make('canvas');
  video.videoWidth=video.width=600;
  video.videoHeight=video.height=420;
  video.readyState=4;
  video.play=async()=>{};
  return video;
};
window.shot=createScreenshot(root);
window.preview=()=>document.querySelector('#preview').replaceChildren(previewShot(shot.read()));
window.submits=0;
document.querySelector('form').onsubmit=event=>{event.preventDefault();window.submits++};
`;
const files = new Map([
  [
    '/report',
    {
      body: markup,
      contentType: 'text/html; charset=utf-8',
      headers: {
        'content-security-policy':
          "default-src 'none'; script-src 'self'; style-src 'self'; img-src data: blob:; form-action 'none'",
      },
    },
  ],
  ['/start.js', { body: start, contentType: 'application/javascript' }],
  ...['qa.css', 'screenshot.css', 'screenshot.js'].map((n) => [
    '/' + n,
    {
      body: readFileSync(new URL('../web/' + n, import.meta.url)),
      contentType: n.endsWith('js') ? 'application/javascript' : 'text/css',
    },
  ]),
]);
const client = process.argv.includes('--webkit') ? webkit : chromium;
const browser = await client.launch(client === chromium ? { channel: 'chrome' } : {});

async function run(width) {
  const mobile = width < 600;
  const page = await browser.newPage({
    isMobile: mobile,
    hasTouch: mobile,
    viewport: { width, height: width === 320 ? 568 : 880 },
  });
  page.setDefaultTimeout(30000);
  let failures = 0;
  page.on('pageerror', () => failures++);
  await page.route(/^https?:/, (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (request.method() === 'GET' && url.origin === portal) {
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
      const file = files.get(url.pathname);
      if (file) return route.fulfill(file);
    }
    failures++;
    return route.abort();
  });
  await page.goto(portal + '/report');
  const btn = (name) => page.getByRole('button', { name, exact: true });
  const canvas = page.locator('.shot-editor canvas');
  const file = page.locator('input[type=file]');
  const read = () => page.evaluate(() => window.shot.read());
  const busy = () => page.evaluate(() => window.shot.busy());
  const fits = async () =>
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const graphic = async (format = 'png', noise = false) => {
    const url = await page.evaluate(
      ({ format, noise }) => {
        const c = document.createElement('canvas');
        c.width = 1800;
        c.height = noise ? 1650 : 900;
        const ctx = c.getContext('2d');
        if (noise) {
          const data = ctx.createImageData(c.width, c.height);
          let state = 20;
          for (let i = 0; i < data.data.length; i++) {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
            data.data[i] = i % 4 === 3 ? 255 : state >>> 24;
          }
          ctx.putImageData(data, 0, 0);
        } else {
          ctx.fillStyle = 'white';
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.fillStyle = '#218b6e';
          ctx.fillRect(c.width * 0.4, c.height * 0.4, c.width * 0.2, c.height * 0.2);
        }
        return c.toDataURL('image/' + format);
      },
      { format, noise },
    );
    return {
      name: 'demo.' + format,
      mimeType: url.split(';')[0].slice(5),
      buffer: Buffer.from(url.split(',')[1], 'base64'),
    };
  };
  const ready = async () => {
    await canvas.waitFor();
    assert.ok(
      await page.evaluate(() => !shot.busy() && new FormData(document.forms[0]).get('screenshot') === null),
    );
    const value = await read();
    assert.ok(value && sanitizeShot(value).length <= 245760);
    await fits();
    return value;
  };
  const remove = async () => {
    await btn('Quitar captura').click();
    assert.equal(await read(), null);
    assert.ok(await btn('Adjuntar imagen').isVisible());
  };
  await btn('Adjuntar imagen').waitFor();
  await fits();
  assert.equal(await read(), null);
  assert.ok(
    await page.evaluate(() => {
      const picker = document.querySelector('input[type=file]');
      shot.reset();
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: { files: [] } });
      return (
        !picker.isConnected &&
        !picker.onchange &&
        document.querySelector('textarea').dispatchEvent(event) &&
        !shot.busy()
      );
    }),
  );
  const png = await graphic();
  const enormous = Buffer.from(png.buffer);
  enormous.writeUInt32BE(2000000000, 16);
  for (const buffer of [Buffer.from('<svg></svg>'), enormous]) {
    await file.setInputFiles({ ...png, buffer });
    await page.getByText('No se pudo abrir la imagen.', { exact: false }).waitFor();
    assert.equal(await read(), null);
  }
  await file.setInputFiles(png);
  const plain = await ready();
  assert.deepEqual(await canvas.evaluate((c) => [c.width, c.height]), [1600, 800]);
  await canvas.scrollIntoViewIfNeeded();
  const draw = async () => {
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    const x = (r) => Math.round(box.x + box.width * r),
      y = (r) => Math.round(box.y + box.height * r);
    if (mobile) {
      await page.touchscreen.tap(x(0.3), y(0.3));
      assert.equal(await busy(), true);
      await page.touchscreen.tap(x(0.7), y(0.7));
    } else {
      await page.mouse.move(x(0.3), y(0.3));
      await page.mouse.down();
      await page.mouse.move(x(0.7), y(0.7), { steps: 6 });
      await page.mouse.up();
    }
    assert.ok(!(await busy()));
  };
  for (const tool of ['Flecha', 'Rectángulo']) {
    await btn(tool).click();
    await draw();
    assert.ok((await read()) !== plain);
    await btn('Deshacer').click();
    assert.ok((await read()) === plain);
  }
  await btn('Ocultar datos').click();
  await draw();
  const masked = await read();
  assert.ok(masked !== plain && sanitizeShot(masked).length <= 245760);
  await page.evaluate(() => window.preview());
  const shot = page.locator('#preview img');
  await shot.waitFor();
  assert.ok(
    await shot.evaluate(async (img) => {
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      return Array.from(ctx.getImageData(c.width / 2, c.height / 2, 1, 1).data)
        .slice(0, 3)
        .every((v) => v < 60);
    }),
  );
  await btn('Ampliar captura').click();
  assert.ok(await page.locator('.shot-pan').evaluate((n) => n.scrollWidth > n.clientWidth));
  await fits();
  await btn('Ajustar captura').click();
  await btn('Flecha').click();
  await canvas.focus();
  await canvas.press('Enter');
  assert.ok(await busy());
  assert.ok(
    await page.evaluate(() => {
      try {
        shot.read();
        return false;
      } catch {
        return true;
      }
    }),
  );
  await page.locator('textarea').press('Escape');
  assert.equal(await busy(), false);
  await canvas.press('Enter');
  await canvas.press('ArrowLeft');
  await canvas.press('Enter');
  assert.ok((await read()) !== masked);
  await remove();
  await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 100;
    const img = Uint8Array.from(atob(c.toDataURL('image/jpeg').split(',')[1]), (s) => s.charCodeAt(0));
    const image = new File([img], 'clipboard.jpg', { type: 'image/jpeg' });
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { files: [image] } });
    document.querySelector('textarea').dispatchEvent(event);
  });
  await ready();
  await remove();
  if (!mobile) {
    const webp = await graphic('webp');
    if (webp.mimeType === 'image/webp') {
      await file.setInputFiles(webp);
      await ready();
      await remove();
    }
    await file.setInputFiles(await graphic('jpeg', true));
    await ready();
    await remove();
  }
  await btn('Capturar pestaña').click();
  await ready();
  assert.ok(await page.evaluate(() => window.stopped && captureOptions.audio === false));
  await remove();
  await page.evaluate(() => {
    window.stopped = false;
    window.delay = true;
  });
  await btn('Capturar pestaña').click();
  assert.ok(await busy());
  await page.evaluate(() => {
    shot.reset();
    window.finish();
  });
  await page.waitForFunction(() => window.stopped);
  assert.equal(await read(), null);
  await page.evaluate(() => {
    window.stopped = false;
    window.finish = null;
  });
  await btn('Capturar pestaña').click();
  await page.waitForFunction(() => window.finish);
  await page.locator('textarea').press('Escape');
  await page.evaluate(() => window.finish());
  await page.waitForFunction(() => window.stopped);
  assert.equal(await read(), null);
  await page.evaluate(() => {
    window.delay = false;
    window.stopped = false;
    window.surface = 'monitor';
  });
  await btn('Capturar pestaña').click();
  await page.getByText('No se pudo tomar la captura.', { exact: false }).waitFor();
  assert.ok(
    await page.evaluate(
      () =>
        window.stopped &&
        shot.read() === null &&
        !window.submits &&
        !localStorage.length &&
        !sessionStorage.length,
    ),
  );
  await fits();
  assert.equal(failures, 0);
  await page.close();
  console.log(
    client.name(),
    width,
    'capture, annotation, redaction, compression, privacy and cleanup passed',
  );
}

try {
  for (const width of [1440, 390, 320]) await run(width);
} finally {
  await browser.close();
}
