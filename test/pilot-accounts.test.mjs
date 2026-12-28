import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { provisionPilot } from '../scripts/pilot-accounts.mjs';

const StackName = 'zoolanding-qa-development';
function fixture() {
  const stack = {
    StackName,
    StackStatus: 'CREATE_COMPLETE',
    StackId: 'arn:aws:cloudformation:us-east-1:000000000000:stack/' + StackName + '/' + randomUUID(),
    Parameters: [{ ParameterKey: 'Stage', ParameterValue: 'development' }],
    Outputs: Object.entries({
      TableName: StackName + '-Records-Demo',
      ClientId: 'synthetic',
      UserPoolId: 'us-east-1_demo',
      ApiOrigin: 'https://synthetic.execute-api.us-east-1.amazonaws.com',
    }).map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue })),
  };
  const members = new Map();
  const users = new Map();
  const requests = [];
  const clients = {
    async describe(input) {
      requests.push(input);
      return { Stacks: [stack] };
    },
    async create(input) {
      const { Username, UserAttributes, MessageAction, TemporaryPassword } = input;
      assert.equal(MessageAction, 'SUPPRESS');
      assert.ok(TemporaryPassword.length >= 32);
      assert.match(Username, /^qa-pilot-[a-f0-9-]+$/);
      assert.ok(!users.has(Username));
      assert.deepEqual(
        UserAttributes.map((a) => a.Name),
        ['preferred_username'],
      );
      const Attributes = [...UserAttributes, { Name: 'sub', Value: randomUUID() }];
      users.set(Username, Attributes);
      return { User: { Username, Attributes } };
    },
    async setPassword({ Username, Password, Permanent }) {
      assert.equal(Permanent, true);
      assert.ok(users.has(Username) && Password.length >= 32);
      for (const check of [/[A-Z]/, /[a-z]/, /\d/, /[!#$%]/]) assert.ok(check.test(Password));
    },
    async get({ Username }) {
      if (!users.has(Username)) throw Object.assign(new Error(), { name: 'UserNotFoundException' });
      return { UserAttributes: users.get(Username) };
    },
    async remove({ Username }) {
      assert.ok(users.delete(Username));
    },
    async put({ Item, TableName, ConditionExpression }) {
      assert.equal(TableName, stack.Outputs[0].OutputValue);
      assert.equal(ConditionExpression, 'attribute_not_exists(pk)');
      assert.ok(!members.has(Item.sk));
      members.set(Item.sk, Item);
    },
    async revoke({ Key, ExpressionAttributeValues, ConditionExpression }) {
      assert.match(ConditionExpression, /#ttl = :ttl AND #role = :role/);
      const member = members.get(Key.sk);
      if (!member) return;
      assert.equal(member.pk, Key.pk);
      assert.deepEqual(ExpressionAttributeValues, { ':role': member.role, ':ttl': member.ttl });
      members.delete(Key.sk);
    },
    destroy() {
      requests.push('destroy');
    },
  };
  return { clients, users, members, stack, requests };
}

test('pilot is pinned to the development stack, stage, region, table, pool and API', async () => {
  for (const change of [
    (s) => {
      s.StackName = 'zoolanding-qa-production';
    },
    (s) => {
      s.StackId = s.StackId.replace('us-east-1', 'us-west-2');
    },
    (s) => {
      s.StackStatus = 'UPDATE_IN_PROGRESS';
    },
    (s) => {
      s.Parameters[0].ParameterValue = 'testing';
    },
    (s) => {
      s.Outputs[0].OutputValue = 'zoolanding-qa-testing-Records-Demo';
    },
    (s) => {
      s.Outputs[2].OutputValue = 'us-west-2_demo';
    },
    (s) => {
      s.Outputs[3].OutputValue += '.other.invalid';
    },
    (s) => {
      s.Outputs.push(s.Outputs[0]);
    },
    (s) => {
      s.Outputs.splice(1, 1);
    },
  ]) {
    const { clients, users, stack, requests } = fixture();
    change(stack);
    await assert.rejects(provisionPilot(clients), /verificar el entorno/);
    assert.equal(users.size, 0);
    assert.deepEqual(requests, [{ StackName }, 'destroy']);
  }
});

test('four disposable accounts map to two projects, suppress mail and clean only their own records once', async () => {
  const { clients, users, members, requests, stack } = fixture();
  users.set('unrelated', []);
  members.set('unrelated', {});
  const start = Math.floor(Date.now() / 1000);
  const result = await provisionPilot(clients);
  assert.equal(result.origin, stack.Outputs[3].OutputValue);
  assert.equal(users.size, 5);
  assert.equal(members.size, 5);
  const names = ['reporter', 'operator', 'otherReporter', 'otherOperator'];
  assert.equal(new Set(names.map((name) => result[name].password)).size, 4);
  for (const name of names) {
    const sub = users.get(result[name].username).find((a) => a.Name === 'sub').Value;
    const member = members.get('MEMBER#' + sub);
    assert.equal(member.pk, name.startsWith('other') ? 'PROJECT#sandbox#example' : 'PROJECT#zoo#zooberiah');
    assert.equal(member.role, name.toLowerCase().endsWith('operator') ? 'operator' : 'reporter');
    assert.ok(
      member.active && member.ttl >= start + 14400 && member.ttl <= Math.floor(Date.now() / 1000) + 14400,
    );
  }
  await Promise.all([result.close(), result.close()]);
  await result.close();
  assert.ok(names.every((name) => result[name].password === ''));
  assert.deepEqual([...users.keys()], ['unrelated']);
  assert.deepEqual([...members.keys()], ['unrelated']);
  assert.deepEqual(requests, [{ StackName }, 'destroy']);
});

test('partial failures, including lost create and put responses, trigger compensating cleanup', async () => {
  for (const operation of ['create', 'setPassword', 'put']) {
    const { clients, users, members } = fixture();
    const original = clients[operation];
    let attempts = 0;
    clients[operation] = async (input) => {
      const response = await original(input);
      if (++attempts === 3) throw new Error('synthetic diagnostic');
      return response;
    };
    await assert.rejects(provisionPilot(clients), {
      message: 'No se pudieron crear las cuentas de prueba de QA.',
    });
    assert.equal(users.size, 0);
    assert.equal(members.size, 0);
  }
});

test('cleanup retries transient failures, never removes replaced accounts and allows a safe retry', async () => {
  const { clients, users, members } = fixture();
  const remove = clients.remove;
  let attempts = 0;
  clients.remove = (input) => {
    if (++attempts === 1) throw new Error('transient');
    return remove(input);
  };
  const result = await provisionPilot(clients);
  const { username } = result.otherOperator;
  users.set(username, [{ Name: 'sub', Value: randomUUID() }]);
  await assert.rejects(result.close(), /sin verificar/);
  assert.equal(members.size, 0);
  assert.deepEqual([...users.keys()], [username]);
  users.delete(username);
  await result.close();
});

test('a membership already present is never deleted after a rejected conditional insert', async () => {
  const { clients, users } = fixture();
  clients.put = async () => {
    throw Object.assign(new Error(), { name: 'ConditionalCheckFailedException' });
  };
  let deletes = 0;
  clients.revoke = async () => {
    deletes++;
  };
  await assert.rejects(provisionPilot(clients), /crear las cuentas/);
  assert.equal(users.size, 0);
  assert.equal(deletes, 0);
});

test('read back missing attributes and retain an explicit cleanup retry on a partial outage', async () => {
  const { clients, users, members } = fixture();
  const create = clients.create;
  clients.create = async (input) => {
    await create(input);
    return { User: { Username: input.Username } };
  };
  const put = clients.put;
  clients.put = async (input) => {
    await put(input);
    throw new Error('interrupted');
  };
  const revoke = clients.revoke;
  clients.revoke = async () => {
    throw new Error('outage');
  };
  let retry;
  await assert.rejects(provisionPilot(clients), (error) => {
    retry = error.close;
    return typeof retry === 'function' && !error.message.includes('outage');
  });
  assert.equal(users.size, 0);
  assert.equal(members.size, 1);
  clients.revoke = revoke;
  await retry();
  assert.equal(members.size, 0);
});
