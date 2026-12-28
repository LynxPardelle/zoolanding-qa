import test from 'node:test';
import assert from 'node:assert/strict';
import { nonce } from '../src/validation.mjs';
import { message, sender } from '../src/mail.mjs';
import { usableAddress } from '../src/invitation.mjs';
const origin = 'https://qa-test.example.test';
const content = () => ({
  domain: 'website.example.test',
  url: origin + '/invite#' + nonce(),
  ttl: Math.floor(Date.now() / 1000) + 600,
  email: 'review+mobile@example.test',
});
test('one destination, text and HTML use the same private link, no tracking or recipient echo', async () => {
  const input = content();
  let sent = 0;
  await sender(origin, {
    async send(command) {
      const out = command.input;
      assert.equal(command.constructor.name, 'SendEmailCommand');
      assert.deepEqual(out.Destination, { ToAddresses: [input.email] });
      assert.equal(out.FromEmailAddress, 'qa@qa-test.example.test');
      assert.equal(out.ConfigurationSetName, undefined);
      for (const part of Object.values(out.Content.Simple.Body)) {
        assert.ok(part.Data.includes(input.url) && part.Data.includes(input.domain));
        assert.ok(!part.Data.includes(input.email));
      }
      sent++;
      return { MessageId: 'ok' };
    },
  })(input);
  assert.equal(sent, 1);
  await assert.rejects(sender(origin, { send: async () => ({}) })(input));
});
test('reject headers, extra recipients, arbitrary destinations, HTML and sender substitution', () => {
  for (const email of [
    null,
    'a@b',
    'a@@a.invalid',
    'a@a.invalid,b@b.invalid',
    'name <a@a.invalid>',
    'd..e@a.invalid',
    'a@a.invalid\n',
    'foo@-a.invalid',
    'a@a.invalid?copy=me',
  ])
    assert.equal(usableAddress(email), false);
  const input = content();
  for (const edits of [
    { domain: '<img>' },
    { url: input.url.replace('qa-test', 'other') },
    { url: input.url.replace('#', '?entry=') },
    { url: input.url.replace('/invite', '/other') },
    { url: input.url + '<' },
  ])
    assert.throws(() => message(origin, { ...input, ...edits }));
  assert.throws(() => message('https://example.test', input));
});
