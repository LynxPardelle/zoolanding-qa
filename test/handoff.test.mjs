import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qaDestination, bindQaLink } from '../client/handoff.mjs';
const config = {
  enabled: true,
  project: 'example',
  portal: 'https://qa.example.invalid',
  pages: { home: ['page', 'save'] },
};
const context = { page: 'home', target: 'save', width: 390 };
test('only four approved hints cross the page boundary', () => {
  const a = {
    removeAttribute(k) {
      delete this[k];
    },
  };
  assert.equal(bindQaLink(a, config, { ...context, formValue: 'omitted' }, '?qa=send&extra=omitted'), true);
  assert.equal(a.href, 'https://qa.example.invalid/report?project=example&page=home&target=save&width=390');
  assert.equal(a.rel, 'noopener noreferrer');
  for (const query of ['', '?qa=send&qa=send', '?qa=yes']) {
    assert.equal(bindQaLink(a, config, context, query), false);
    assert.equal(a.hidden, true);
    assert.ok(!a.href);
  }
});
test('rejects unregistered pages, raw identifiers, invalid origins and disabled integrations', () => {
  for (const bad of [
    { page: 'toString' },
    { target: 'other' },
    { target: '/path' },
    { page: 'route/47' },
    { width: 0 },
    { width: 450.1 },
  ])
    assert.equal(qaDestination(config, { ...context, ...bad }), null);
  for (const bad of [
    { enabled: false },
    { portal: 'http://test.invalid' },
    { portal: 'https://qa.example.invalid?a=1' },
    { project: '../other' },
  ])
    assert.equal(qaDestination({ ...config, ...bad }, context), null);
});
