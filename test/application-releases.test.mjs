import test from 'node:test';
import assert from 'node:assert/strict';
import { hash } from '../src/validation.mjs';
import { applicationReleases, applicationProof } from '../src/application-releases.mjs';
import { checkTesting } from '../src/testing-check.mjs';
const sha = 'a'.repeat(40);
function fixture(second = false) {
  const [id, domain, repo, branch] = second
    ? ['roadmap2u', 'test.roadmap2u.com', 'Toydrum/RoadMap2U', 'main']
    : ['despensalista', 'test.despensalista.lynxpardelle.com', 'LynxPardelle/despensalista', 'tst'];
  const site = { id, domain, enabled: true, application: true, pages: [{ id: 'home', path: '/' }] };
  const registry = { projects: [site], version: 1, workRepos: { [id]: [repo] } };
  const base = 'https://api.github.com/repos/' + repo;
  const pr = 'https://github.com/' + repo + '/pull/5';
  const source = {
    meta: { schema: 1, stage: 'testing', version: hash('qa-v1:' + sha) },
    cache: 'no-store',
    branch,
    events: [{ event: 'merged', commit_id: sha, commit_url: base + '/commits/' + sha }],
  };
  const calls = [];
  const request = async (url, o) => {
    calls.push(url);
    assert.equal(o.redirect, 'error');
    assert.equal(o.credentials, 'omit');
    assert.ok(!o.headers.authorization);
    assert.ok(o.signal);
    if (url === 'https://' + domain + '/.well-known/qa-release.json')
      return Response.json(source.meta, { headers: { 'cache-control': source.cache } });
    if (url === base + '/git/ref/heads/' + branch)
      return Response.json({
        ref: 'refs/heads/' + branch,
        object: { type: 'commit', sha, url: base + '/git/commits/' + sha },
      });
    if (url === base + '/issues/5/events') return Response.json(source.events);
    if (url === base + '/pulls/5')
      return Response.json({
        url,
        html_url: pr,
        number: 5,
        base: { ref: source.branch, repo: { full_name: repo, private: false } },
        merged: true,
        state: 'closed',
        draft: false,
      });
    assert.fail('unregistered target');
  };
  const ctx = {
    registry,
    site,
    session: { pk: 'mock' },
    who: 'operator',
    store: { limit: async () => {} },
    releaseFetch: request,
  };
  const check = (proof) =>
    checkTesting(
      ctx,
      { work: { 'QA-001': { pr, workVersion: 1 } } },
      { id: 'QA-001', revision: 1, page: 'home' },
      proof,
    );
  const state = async () => (await applicationReleases(registry, request))[0]?.state;
  return { registry, site, source, check, state, calls, pr, request };
}
for (const second of [true, false]) {
  test(
    'matches the published TEST frontend and the exact merged PR on its approved branch ' + Number(second),
    async () => {
      const { check, state, source, calls } = fixture(second);
      assert.equal(await state(), 'matched');
      const result = await check();
      assert.equal(result.kind, 'application');
      assert.ok(!JSON.stringify(result).includes(sha));
      const proof = { testingStamp: result.stamp, reviewed: 'yes' };
      assert.equal((await check(proof)).kind, 'application');
      source.meta.version = hash('qa-v1:' + 'b'.repeat(40));
      assert.equal(await state(), 'different');
      await assert.rejects(check(proof), { status: 409 });
      assert.ok(calls.length > 0);
    },
  );
}
test('a changed source, wrong branch, missing event or cached marker never certifies the linked PR', async () => {
  for (const change of [
    (s) => (s.cache = 'private'),
    (s) => (s.meta.stage = 'production'),
    (s) => (s.meta.extra = 'unexpected'),
    (s) => (s.meta.version = 'f'.repeat(1024)),
    (s) => (s.events = []),
    (s) => (s.branch = 'development'),
    (s) => (s.events[0].commit_url = 'https://elsewhere.example.test'),
    (s) => s.events.push(s.events[0]),
  ]) {
    const { check, source } = fixture();
    change(source);
    await assert.rejects(check(), { status: 409 });
  }
});
test('only enabled registered applications with an approved repository can cause any outgoing request', async () => {
  for (const edit of [
    (f) => (f.site.domain = 'test.example.test'),
    (f) => (f.site.id = 'other'),
    (f) => (f.site.enabled = false),
    (f) => (f.registry.workRepos = {}),
    (f) => (f.site.application = false),
  ]) {
    const f = fixture();
    edit(f);
    assert.equal(await f.state(), undefined);
    assert.equal(await applicationProof(f.registry, f.site, f.pr, f.request), undefined);
    assert.deepEqual(f.calls, []);
  }
});
