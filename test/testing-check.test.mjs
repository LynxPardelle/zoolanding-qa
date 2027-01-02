import test from 'node:test';
import assert from 'node:assert/strict';
import { checkTesting } from '../src/testing-check.mjs';

const ticket = { id: 'QA-001', revision: 3, page: 'start' };
function fixture(application = false) {
  const repo = application ? 'demo/app' : 'demo/draft-example-test';
  const board = { work: { 'QA-001': { workVersion: 1, pr: 'https://github.com/' + repo + '/pull/42' } } };
  const ctx = {
    registry: {
      landingOrigin: 'https://test.example.test',
      runtimeBase: 'demo',
      workRepos: { demo: [repo] },
      github: { installed: [repo] },
      version: 1,
    },
    site: { application, enabled: true, id: 'demo', pages: [{ id: 'start', path: '/' }] },
    session: { pk: 'demo-session' },
    who: 'member',
    store: { limit: async () => {} },
    getGitHub: async () => ({}),
    readRun: async () => ({ version: 'abc', state: 'success' }),
    readPage: async () => {
      assert.ok(!application);
      return { version: 'abc', rendered: true };
    },
  };
  return { board, ctx, check: (proof) => checkTesting(ctx, board, ticket, proof) };
}
test('draft PR verification binds a successful deployment and rejects mismatched or absent evidence', async () => {
  const { ctx, board, check } = fixture();
  const { kind, stamp } = await check();
  assert.equal(kind, 'matched');
  const proof = { testingStamp: stamp, reviewed: 'yes' };
  assert.equal((await check(proof)).kind, 'matched');
  ctx.readPage = async () => ({ version: 'abc', rendered: false });
  assert.equal((await check()).kind, 'release');
  board.work[ticket.id].workVersion++;
  await assert.rejects(check(proof), { status: 409 });
  for (const observation of [
    undefined,
    { version: 'xyz', state: 'success' },
    { state: 'failure' },
    { state: 'pending' },
  ]) {
    ctx.readRun = async () => observation;
    await assert.rejects(check(), { status: 409 });
  }
  ctx.registry.github.installed = [];
  ctx.getGitHub = async () => assert.fail('Uninstalled repo');
  assert.equal((await check()).kind, 'published');
  ctx.registry.workRepos.demo = [];
  await assert.rejects(check(), { status: 400 });
});
test('application evidence never fetches the application and never claims a visible release', async () => {
  const { ctx, board, check } = fixture(true);
  const { kind, stamp } = await check();
  assert.equal(kind, 'workflow');
  ctx.readRun = async () => undefined;
  assert.equal((await check()).kind, 'manual');
  await assert.rejects(check({ reviewed: 'yes', testingStamp: stamp }), { status: 409 });
  delete board.work;
  assert.equal((await check()).kind, 'manual');
  ctx.site.enabled = false;
  await assert.rejects(check(), { status: 403 });
});
