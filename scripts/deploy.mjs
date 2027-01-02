import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import {
  LambdaClient,
  UpdateFunctionCodeCommand,
  GetFunctionConfigurationCommand,
  waitUntilFunctionUpdated,
} from '@aws-sdk/client-lambda';
const stage = process.argv[2];
if (!['development', 'testing', 'production'].includes(stage)) throw Error('Specify target stage');
if (stage !== 'development' && process.env.GITHUB_ACTIONS !== 'true')
  throw Error('Use the protected deployment workflow.');
const FunctionName = 'zoolanding-qa-' + stage;
const client = new LambdaClient({ region: 'us-east-1', ignoreConfiguredEndpointUrls: true });
const ZipFile = await readFile('.bundle/service.zip');
const digest = createHash('sha256').update(ZipFile).digest('base64');
try {
  const current = await client.send(new GetFunctionConfigurationCommand({ FunctionName }));
  if (current.Environment?.Variables?.QA_STAGE !== stage) throw Error('stage mismatch');
  if (current.CodeSha256 !== digest) {
    const deployed = await client.send(
      new UpdateFunctionCodeCommand({ FunctionName, ZipFile, Publish: true, RevisionId: current.RevisionId }),
    );
    if (deployed.CodeSha256 !== digest) throw Error('upload mismatch');
    console.log('Version', deployed.Version);
    await waitUntilFunctionUpdated({ client, maxWaitTime: 90, minDelay: 1, maxDelay: 5 }, { FunctionName });
  }
  const live = await client.send(new GetFunctionConfigurationCommand({ FunctionName }));
  if (live.CodeSha256 !== digest) throw Error('live mismatch');
  const origin = live.Environment.Variables.QA_ORIGIN;
  if (
    stage === 'testing'
      ? !/^https:\/\/[a-z][a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(origin) || origin !== process.env.QA_TEST_ORIGIN
      : !/^https:\/\/[a-z0-9]+\.execute-api\.us-east-1\.amazonaws\.com$/.test(origin)
  )
    throw Error('origin');
  for (const path of [
    '/health',
    '/report',
    '/board',
    '/app.js',
    '/alerts.js',
    '/alerts.css',
    '/rounds.js',
    '/rounds.css',
    '/decision.js',
    '/decision.css',
    '/screenshot.js',
    '/screenshot.css',
    '/admin.js',
    '/admin.css',
    ...(stage === 'testing'
      ? [
          '/invite',
          '/invite.js',
          '/projects',
          '/portal',
          '/portal.js',
          '/inbox.js',
          '/inbox.css',
          '/compare.js',
          '/compare.css',
          '/map.js',
          '/map.css',
          '/reminders.js',
          '/portal.css',
          '/api/portal',
          '/overview.js',
          '/overview.css',
          '/queue.js',
          '/queue.css',
          '/api/overview?project=zooberiah',
          '/work.js',
          '/executions.js',
          '/executions.css',
          '/deliveries.js',
          '/deliveries.css',
          '/assignment-mail.js',
          '/github-settings.js',
          '/github-return',
          '/github-return.js',
          '/work.css',
          '/api/work?project=zooberiah',
        ]
      : []),
    '/qa.css',
    '/api/state?project=zooberiah',
  ]) {
    const r = await fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    console.log(path, r.status);
    if (path === '/health' && (await r.json()).stage !== stage) throw Error('stage');
    if (
      r.headers.get('cache-control') !== 'no-store' ||
      (path.startsWith('/api/') ? ![401, 403].includes(r.status) : r.status !== 200)
    )
      throw Error('health');
  }
} catch (e) {
  console.error('Deployment or verification failed', e.name);
  process.exitCode = 1;
}
