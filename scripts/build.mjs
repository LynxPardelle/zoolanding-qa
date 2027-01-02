import { build } from 'esbuild';
import { zipSync } from 'fflate';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
await mkdir('.bundle', { recursive: true });
const bundle = await build({
  entryPoints: ['src/handler.mjs'],
  write: false,
  bundle: true,
  alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  minify: true,
});
const files = { 'index.js': bundle.outputFiles[0].contents };
await writeFile('.bundle/index.cjs', files['index.js']);
const { handler } = await import('../.bundle/index.cjs');
if (typeof handler !== 'function') throw Error('Invalid Lambda bundle');
for (const file of [
  'web/app.js',
  'web/portal.html',
  'web/portal.js',
  'web/inbox.js',
  'web/inbox.css',
  'web/compare.js',
  'web/compare.css',
  'web/map.js',
  'web/map.css',
  'web/reminders.js',
  'web/portal.css',
  'web/overview.js',
  'web/team.js',
  'web/team.css',
  'web/work.js',
  'web/executions.js',
  'web/executions.css',
  'web/deliveries.js',
  'web/deliveries.css',
  'web/assignment-mail.js',
  'web/github-settings.js',
  'web/github-return.html',
  'web/github-return.js',
  'web/work.css',
  'web/assistants.html',
  'web/assistants.js',
  'web/assistants.css',
  'web/overview.css',
  'web/queue.js',
  'web/queue.css',
  'web/alerts.js',
  'web/alerts.css',
  'web/rounds.js',
  'web/rounds.css',
  'web/decision.js',
  'web/decision.css',
  'web/screenshot.js',
  'web/screenshot.css',
  'web/index.html',
  'web/qa.css',
  'web/admin.js',
  'web/admin.css',
  'web/invite.html',
  'web/invite.js',
])
  files[file] = await readFile(file);
const zip = zipSync(files, { level: 7, mtime: new Date(2020, 0, 1) });
await writeFile('.bundle/service.zip', zip);
console.log('Lambda package', zip.length, 'bytes', createHash('sha256').update(zip).digest('hex'));
