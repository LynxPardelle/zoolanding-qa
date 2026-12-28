import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import {
  CognitoIdentityProviderClient,
  AdminCreateUserCommand,
  AdminGetUserCommand,
  AdminDisableUserCommand,
  AdminSetUserPasswordCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { REGISTRY, rootPk } from '../src/landings.mjs';
import { provision, resetPassword, revoke } from '../scripts/permanent-admin.mjs';

const username = 'qa-synthetic';
const password = () => 'Aa1!' + randomUUID();
const StackName = 'zoolanding-qa-testing';
const TableName = StackName + '-Records-Fixture';
const UserPoolId = 'us-east-1_Fixture';
const refused = (attempt) =>
  assert.rejects(
    attempt,
    (error) =>
      error.message.startsWith('No se pudo completar la operación administrativa.') &&
      !error.cause &&
      !error.message.includes(username),
  );

function fixture(t) {
  const stack = {
    StackName,
    StackStatus: 'UPDATE_COMPLETE',
    StackId: 'arn:aws:cloudformation:us-east-1:000000000000:stack/' + StackName + '/' + randomUUID(),
    Parameters: [
      { ParameterKey: 'Stage', ParameterValue: 'testing' },
      { ParameterKey: 'TestingPortalHost', ParameterValue: 'qa.example.invalid' },
    ],
    Outputs: Object.entries({ TableName, UserPoolId, ApiOrigin: 'https://qa.example.invalid' }).map(
      ([OutputKey, OutputValue]) => ({ OutputKey, OutputValue }),
    ),
  };
  const f = {
    stacks: [stack],
    stack,
    calls: [],
    events: [],
    versions: [],
    sub: randomUUID(),
    sets: 0,
    disables: 0,
  };
  function mock(client, execute) {
    t.mock.method(client.prototype, 'send', async (command) => {
      f.calls.push(command.constructor.name);
      await f.before?.(command);
      const result = execute(command, command.input);
      await f.after?.(command);
      return structuredClone(result);
    });
  }
  mock(CloudFormationClient, (cmd, input) => {
    assert.ok(cmd instanceof DescribeStacksCommand);
    assert.deepEqual(input, { StackName });
    return { Stacks: f.stacks };
  });
  mock(CognitoIdentityProviderClient, (cmd, input) => {
    assert.equal(input.UserPoolId, UserPoolId);
    assert.equal(input.Username, username);
    if (cmd instanceof AdminCreateUserCommand) {
      if (f.user) throw Object.assign(Error(), { name: 'UsernameExistsException' });
      assert.equal(input.MessageAction, 'SUPPRESS');
      assert.ok(input.TemporaryPassword.length >= 32);
      const attrs = [{ Name: 'sub', Value: f.sub }, ...input.UserAttributes];
      f.user = {
        Username: username,
        Enabled: true,
        UserStatus: 'FORCE_CHANGE_PASSWORD',
        UserAttributes: attrs,
      };
      return { User: { Username: username, Attributes: attrs } };
    }
    assert.ok(f.user);
    if (cmd instanceof AdminGetUserCommand) return f.user;
    if (cmd instanceof AdminSetUserPasswordCommand) {
      assert.ok(input.Permanent && input.Password.length >= 16);
      f.sets++;
      f.user.UserStatus = 'CONFIRMED';
      return {};
    }
    assert.ok(cmd instanceof AdminDisableUserCommand);
    f.disables++;
    f.user.Enabled = false;
    return {};
  });
  mock(DynamoDBDocumentClient, (cmd, input) => {
    const key = { pk: rootPk, sk: 'MEMBER#' + f.sub };
    if (cmd instanceof GetCommand) {
      assert.deepEqual(input, { TableName, Key: key, ConsistentRead: true });
      return { Item: f.member };
    }
    assert.ok(cmd instanceof TransactWriteCommand);
    const [write, audit] = input.TransactItems;
    assert.equal(input.TransactItems.length, 2);
    assert.equal(audit.Put.TableName, TableName);
    assert.equal(audit.Put.ConditionExpression, 'attribute_not_exists(pk)');
    const event = audit.Put.Item;
    assert.equal(event.pk, REGISTRY.pk);
    assert.match(event.sk, /^AUDIT#/);
    assert.ok(event.ttl > Date.now() / 1000);
    if (write.Put) {
      assert.equal(write.Put.TableName, TableName);
      assert.equal(write.Put.ConditionExpression, 'attribute_not_exists(pk)');
      if (f.member) throw Error('duplicate');
      f.member = structuredClone(write.Put.Item);
    } else {
      const update = write.Update;
      assert.equal(update.TableName, TableName);
      assert.deepEqual(update.Key, key);
      const values = update.ExpressionAttributeValues;
      for (const [field, expected] of Object.entries({
        '#v': ':old',
        '#a': ':active',
        '#r': ':role',
        '#u': ':user',
        '#m': ':yes',
        '#p': ':yes',
      })) {
        assert.ok(update.ConditionExpression.includes(field + ' = ' + expected));
        if (f.member[update.ExpressionAttributeNames[field]] !== values[expected]) throw Error('conflict');
      }
      assert.match(update.ConditionExpression, /attribute_not_exists\(#t\)/);
      assert.match(update.ConditionExpression, /attribute_not_exists\(#w\)/);
      assert.equal(update.UpdateExpression, 'SET #v = :next, #a = :nextActive');
      f.member.active = values[':nextActive'];
      f.member.grantVersion = values[':next'];
    }
    f.versions.push(f.member.grantVersion);
    f.events.push(event);
    return {};
  });
  return f;
}

test('invalid names and weak passwords fail before any AWS request', async (t) => {
  const f = fixture(t);
  for (const name of [
    'qa-ab',
    'QA-example',
    'qa-1abc',
    'qa-a_b',
    'qa-' + 'x'.repeat(29),
    'round-abc',
    null,
  ]) {
    await refused(provision(name, password()));
    await refused(revoke(name));
    await refused(resetPassword(name, password()));
  }
  for (const value of [
    undefined,
    null,
    password().slice(0, 15),
    password() + ' ',
    password() + '\n',
    password().toLowerCase(),
    password().toUpperCase(),
    password().replaceAll(/\d/g, 'a'),
    password().replaceAll(/[^A-Za-z0-9]/g, 'a'),
    password() + 'a'.repeat(90),
  ]) {
    await refused(provision(username, value));
    await refused(resetPassword(username, value));
  }
  assert.deepEqual(f.calls, []);
});

test('only one complete testing stack with unambiguous outputs is accepted', async (t) => {
  const f = fixture(t);
  const initial = structuredClone(f.stack);
  for (const change of [
    (s) => (s.StackName = 'zoolanding-qa-development'),
    (s) => (s.StackStatus = 'UPDATE_IN_PROGRESS'),
    (s) => (s.Parameters[0].ParameterValue = 'production'),
    (s) => (s.Outputs[1].OutputValue = 'us-west-2_Fixture'),
    (s) => s.Outputs.push(s.Outputs[0]),
    (s) => f.stacks.push(s),
  ]) {
    f.stacks = [structuredClone(initial)];
    change(f.stacks[0]);
    await refused(provision(username, password()));
  }
  assert.ok(f.calls.every((c) => c === 'DescribeStacksCommand'));
});

test('a standalone manager has no TTL, rotates on password reset and is disabled without deletion', async (t) => {
  const f = fixture(t);
  const first = password(),
    second = password();
  assert.equal(await provision(username, first), undefined);
  const original = f.member.grantVersion;
  assert.deepEqual(f.member, {
    pk: rootPk,
    sk: 'MEMBER#' + f.sub,
    username,
    role: 'operator',
    active: true,
    permanent: true,
    manageLandings: true,
    grantVersion: original,
  });
  f.before = (cmd) => {
    if (cmd instanceof AdminSetUserPasswordCommand) {
      assert.equal(f.member.active, false);
      assert.ok(cmd.input.Password === second);
    }
  };
  assert.equal(await resetPassword(username, second), undefined);
  assert.ok(f.member.active && f.user.Enabled);
  assert.equal(f.sets, 2);
  await revoke(username);
  assert.equal(f.member.active, false);
  assert.equal(f.user.Enabled, false);
  assert.equal(f.disables, 1);
  assert.equal(new Set(f.versions).size, 4);
  assert.deepEqual(
    f.events.map((e) => e.action),
    ['admin-provision', 'admin-reset-start', 'admin-reset', 'admin-revoke'],
  );
  for (const value of [first, second, username, f.sub, original])
    assert.ok(!JSON.stringify(f.events).includes(value));
  await refused(resetPassword(username, password()));
  assert.equal(f.sets, 2);
});

test('existing Cognito users and unrelated grants can never be promoted or overwritten', async (t) => {
  const f = fixture(t);
  await provision(username, password());
  const original = structuredClone(f.member);
  await refused(provision(username, password()));
  for (const fields of [
    { role: 'reporter' },
    { username: 'qa-other' },
    { manageLandings: false },
    { permanent: false },
    { webOnly: true },
    { ttl: Math.floor(Date.now() / 1000) + 120 },
    { grantVersion: undefined },
    { pk: 'PROJECT#sandbox#example' },
    { sk: 'MEMBER#' + randomUUID() },
  ]) {
    f.member = { ...original, ...fields };
    await refused(resetPassword(username, password()));
    await refused(revoke(username));
    assert.deepEqual(f.member, { ...original, ...fields });
  }
  assert.equal(f.sets, 1);
  assert.equal(f.disables, 0);
  assert.deepEqual(f.versions, [original.grantVersion]);
});

test('an ambiguous creation only disables its own marked account and never issues a grant', async (t) => {
  const f = fixture(t);
  f.after = (cmd) => {
    if (cmd instanceof AdminCreateUserCommand) throw Error(username);
  };
  await refused(provision(username, password()));
  assert.equal(f.disables, 1);
  assert.equal(f.sets, 0);
  assert.equal(f.member, undefined);
  f.user = undefined;
  f.after = (cmd) => {
    if (cmd instanceof AdminCreateUserCommand) {
      f.user.UserAttributes = [{ Name: 'sub', Value: randomUUID() }];
      throw Error(username);
    }
  };
  await refused(provision(username, password()));
  assert.equal(f.disables, 1);
  assert.equal(f.user.Enabled, true);
});

test('a failed grant insert leaves a concurrent grant intact and a lost response is read back', async (t) => {
  const f = fixture(t);
  const unrelated = { role: 'reporter', grantVersion: randomUUID() };
  f.before = (cmd) => {
    if (cmd instanceof TransactWriteCommand) f.member = unrelated;
  };
  await refused(provision(username, password()));
  assert.equal(f.member, unrelated);
  assert.equal(f.user.Enabled, false);
  f.member = f.user = f.before = undefined;
  f.sub = randomUUID();
  f.after = (cmd) => {
    if (cmd instanceof TransactWriteCommand) throw Error(username);
  };
  await provision(username, password());
  assert.ok(f.member.active && f.user.Enabled);
  assert.equal(f.events.length, 1);
});

test('conditional revocation takes effect before the identity provider and can be retried', async (t) => {
  const f = fixture(t);
  await provision(username, password());
  f.before = (cmd) => {
    if (cmd instanceof AdminDisableUserCommand) throw Error(username);
  };
  await refused(revoke(username));
  assert.equal(f.member.active, false);
  assert.equal(f.user.Enabled, true);
  await refused(resetPassword(username, password()));
  f.before = undefined;
  await revoke(username);
  assert.equal(f.user.Enabled, false);
  assert.equal(f.disables, 1);
});

test('a concurrent grant change blocks password updates and revocation cannot be undone by a reset', async (t) => {
  const f = fixture(t);
  await provision(username, password());
  f.before = (cmd) => {
    if (cmd instanceof TransactWriteCommand) f.member.grantVersion = randomUUID();
  };
  await refused(resetPassword(username, password()));
  assert.equal(f.sets, 1);
  f.before = async (cmd) => {
    if (cmd instanceof AdminSetUserPasswordCommand) {
      f.before = undefined;
      await revoke(username);
    }
  };
  await refused(resetPassword(username, password()));
  assert.equal(f.member.active, false);
  assert.equal(f.user.Enabled, false);
  assert.equal(f.events.at(-1).action, 'admin-revoke');
});

test('password provider errors do not leak values and allow an authenticated IAM retry', async (t) => {
  const f = fixture(t);
  await provision(username, password());
  f.before = (cmd) => {
    if (cmd instanceof AdminSetUserPasswordCommand) throw Error(username + cmd.input.Password);
  };
  await refused(resetPassword(username, password()));
  assert.ok(f.member.active);
  assert.equal(f.events.at(-1).action, 'admin-reset-failed');
  f.before = undefined;
  await resetPassword(username, password());
  assert.equal(f.sets, 2);
});

test('a lost transaction response on reset or revoke is resolved without replaying the password change', async (t) => {
  const f = fixture(t);
  await provision(username, password());
  f.after = (cmd) => {
    if (cmd instanceof TransactWriteCommand) throw Error('response lost');
  };
  await resetPassword(username, password());
  assert.equal(f.sets, 2);
  assert.equal(f.member.active, true);
  await revoke(username);
  assert.equal(f.member.active, false);
  assert.equal(f.user.Enabled, false);
  assert.equal(f.events.length, 4);
});

test('an unconfirmed or replaced Cognito identity cannot receive a permanent grant', async (t) => {
  const f = fixture(t);
  f.after = (cmd) => {
    if (cmd instanceof AdminSetUserPasswordCommand) f.user.UserStatus = 'FORCE_CHANGE_PASSWORD';
  };
  await refused(provision(username, password()));
  assert.equal(f.user.Enabled, false);
  assert.equal(f.member, undefined);
  f.user = undefined;
  f.after = (cmd) => {
    if (cmd instanceof AdminSetUserPasswordCommand) f.user.UserAttributes[0].Value = randomUUID();
  };
  await refused(provision(username, password()));
  assert.equal(f.user.Enabled, true);
  assert.equal(f.disables, 1);
  assert.equal(f.member, undefined);
  assert.equal(f.events.length, 0);
});
