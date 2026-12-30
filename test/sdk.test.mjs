import assert from 'node:assert/strict';
import test from 'node:test';
import { mountQa, reportUrl } from '../sdk/index.mjs';
import { configure, publicLanding, compiled } from '../src/landings.mjs';
const origin = 'https://test.example.test';
const location = { origin, pathname: '/', search: '?qa=send&other=private', hash: '' };
const pages = [
  { id: 'home', path: '/', title: 'Inicio', controls: [{ id: 'hero', label: 'Título', type: 'text' }] },
];
const config = { enabled: true, origin, portal: 'https://qa-test.example.test', project: 'myapp', pages };
const site = {
  application: true,
  enabled: false,
  id: 'myapp',
  version: 0,
  pages,
  domain: 'test.example.test',
  title: 'Mi aplicación',
};
const empty = { version: 1, projects: [], landingOrigin: 'https://test.sites.example.test' };
test('package is SSR safe and forwards only approved public hints', () => {
  mountQa(config)();
  assert.equal(
    reportUrl(config, location, 390, 'hero'),
    config.portal + '/report?project=myapp&page=home&target=hero&width=390',
  );
  for (const changes of [
    { hash: '#private' },
    { origin: 'https://example.test' },
    { pathname: '/other' },
    { search: '?qa=send&qa=send' },
    { search: '?qa=false' },
    { search: '' },
  ])
    assert.equal(reportUrl(config, { ...location, ...changes }, 390), null);
  for (const changes of [
    { enabled: false },
    { portal: 'http://example.test' },
    { portal: origin },
    { portal: origin + '/report' },
    { project: 'x/other' },
    { pages: [...pages, ...pages] },
  ])
    assert.equal(reportUrl({ ...config, ...changes }, location, 390), null);
  for (const path of ['/account', '/users/:id', '/login', '/perfil', '/oauth', '/checkout', '/p/123']) {
    assert.equal(
      reportUrl({ ...config, pages: [{ ...pages[0], path }] }, { ...location, pathname: path }, 390),
      null,
    );
  }
  assert.equal(reportUrl(config, location, 390, 'secret'), null);
});
test('application catalogs start paused, validate and cannot hijack a landing', async () => {
  const register = (app, registry = empty) => configure(registry, JSON.stringify(app), 'myapp');
  const result = register(site);
  assert.ok(compiled(result.site).pk);
  assert.equal(result.site.enabled, false);
  const active = register({ ...result.site, enabled: true }, result.registry);
  assert.equal(active.site.version, 2);
  for (const changes of [
    { domain: 'example.test' },
    { id: 'zooberiah' },
    { id: 'site-private' },
    { enabled: true },
    { pages: [{ ...pages[0], path: '/account' }] },
  ])
    assert.throws(() => register({ ...site, ...changes }));
  assert.throws(() => register({ ...site, id: 'another' }, result.registry));
  assert.throws(() => register({ ...result.site, pages: [{ ...pages[0], controls: [] }] }, result.registry));
  const { application, ...landing } = result.site;
  assert.throws(() => register(landing, result.registry));
  await assert.rejects(
    () =>
      publicLanding(
        {},
        active.registry,
        { origin: empty.landingOrigin },
        'domain=test.example.test&path=/',
        [],
      ),
    { status: 404 },
  );
});
