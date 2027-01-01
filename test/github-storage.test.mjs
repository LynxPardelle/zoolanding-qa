import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { githubStorage } from '../src/github-storage.mjs';
import { migrate } from '../scripts/migrate-github-storage.mjs';
import { REGISTRY } from '../src/landings.mjs';

const fixture = {
  appId: '7',
  privateKey: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs1',
    format: 'pem',
  }),
  webhookSecret: randomBytes(24).toString('hex'),
};

function simulation() {
  const version = randomUUID();
  const stack = {
    StackName: 'zoolanding-qa-testing',
    StackStatus: 'UPDATE_COMPLETE',
    StackId:
      'arn:aws:cloudformation:us-east-1:' + '0'.repeat(12) + ':stack/zoolanding-qa-testing/' + randomUUID(),
    Parameters: [
      { ParameterKey: 'Stage', ParameterValue: 'testing' },
      { ParameterKey: 'TestingPortalHost', ParameterValue: 'qa.example.test' },
    ],
    Outputs: [
      { OutputKey: 'ApiOrigin', OutputValue: 'https://qa.example.test' },
      { OutputKey: 'UserPoolId', OutputValue: 'us-east-1_Example' },
      { OutputKey: 'TableName', OutputValue: 'zoolanding-qa-testing-Records-Sample' },
    ],
  };
  const state = { stack, version, raw: JSON.stringify(fixture), puts: 0, reads: 0, legacy: 0 };
  const clients = {
    stacks: {
      async send({ input }) {
        assert.equal(input.StackName, 'zoolanding-qa-testing');
        return { Stacks: [stack] };
      },
    },
    ddb: {
      async send({ input }) {
        assert.deepEqual(input.Key, REGISTRY);
        assert.equal(input.ConsistentRead, true);
        assert.equal(input.TableName, stack.Outputs.at(-1).OutputValue);
        return { Item: { github: { keyVersion: state.version } } };
      },
    },
    secrets: {
      async send({ input }) {
        state.legacy++;
        assert.equal(input.VersionId, version);
        assert.equal(input.SecretId, 'zoolanding-qa-testing/github');
        return { SecretString: state.raw, VersionId: version };
      },
    },
    ssm: {
      async send(command) {
        const { input } = command;
        assert.match(input.Name, /^\/zoolanding-qa-testing\/github\/[0-9a-f]{64}$/);
        if (command.constructor.name === 'GetParameterCommand') {
          state.reads++;
          assert.ok(input.WithDecryption);
          if (state.failure) throw state.failure;
          if (!state.saved) throw Object.assign(Error(), { name: 'ParameterNotFound' });
          return { Parameter: state.saved };
        }
        assert.equal(command.constructor.name, 'PutParameterCommand');
        assert.equal(input.Overwrite, false);
        assert.equal(input.Type, 'SecureString');
        assert.equal(input.Tier, 'Standard');
        assert.equal(input.KeyId, undefined);
        assert.ok(!state.saved);
        state.puts++;
        state.saved = { ...input, Version: 1 };
        return { Version: 1, Tier: 'Standard' };
      },
    },
  };
  const storage = (stage = 'testing') =>
    githubStorage(stage, stack.Outputs.at(-1).OutputValue, clients.ddb, clients);
  return { state, clients, storage };
}

test('TEST transition checks immutable version, migrates exactly once and switches reads without changing the registry', async () => {
  const { clients, state, storage } = simulation();
  assert.equal(await migrate('check', clients), 'ready');
  assert.equal(await migrate('verify', clients), 'missing');
  assert.equal(state.puts, 0);
  assert.ok(JSON.stringify(await storage().getGitHub()) === state.raw);
  assert.equal(state.legacy, 3);
  assert.equal(await migrate('copy', clients), 'verified');
  assert.equal(await migrate('copy', clients), 'verified');
  assert.equal(await migrate('verify', clients), 'verified');
  assert.equal(state.puts, 1);
  assert.ok(state.saved.Value === state.raw);
  const before = state.legacy;
  assert.ok(JSON.stringify(await storage().getGitHub()) === state.raw);
  assert.equal(state.legacy, before);
  state.raw = JSON.stringify({ ...fixture, appId: '33' });
  assert.equal(await migrate('copy', clients), 'mismatch');
  assert.equal(state.puts, 1);
});

test('registration stores a single standard SecureString and never reads legacy after denial, tampering or malformed data', async () => {
  const { state, storage } = simulation();
  const store = storage();
  await store.saveGitHub(state.version, fixture);
  assert.ok(JSON.stringify(await store.getGitHub()) === state.raw);
  const valid = state.saved;
  for (const invalid of [
    { Type: 'String' },
    { Version: 2 },
    { Name: 'foreign' },
    { Value: 'sensitive synthetic text' },
    { Value: '{}' },
  ]) {
    state.saved = { ...valid, ...invalid };
    await assert.rejects(store.getGitHub(), (e) => e.status === 503 && !e.message.includes('sensitive'));
  }
  state.failure = Object.assign(Error('sensitive synthetic error'), { name: 'AccessDeniedException' });
  await assert.rejects(store.getGitHub(), (e) => e.status === 503 && !e.message.includes('sensitive'));
  assert.equal(state.legacy, 0);
});

test('refuses unsupported stages, invalid registry versions, oversized UTF-8, and unsafe migration inputs', async () => {
  const { clients, state, storage } = simulation();
  for (const stage of ['development', 'production', null]) {
    await assert.rejects(storage(stage).getGitHub(), { status: 403 });
    await assert.rejects(storage(stage).saveGitHub(state.version, fixture), { status: 403 });
  }
  const large = { ...fixture, extra: 'á'.repeat(1600) };
  state.raw = JSON.stringify(large);
  assert.ok(state.raw.length < 4096 && Buffer.byteLength(state.raw) > 4096);
  await assert.rejects(storage().saveGitHub(state.version, large), { status: 413 });
  assert.equal(await migrate('copy', clients), 'too-large');
  await assert.rejects(migrate('delete', clients));
  state.stack.Parameters[0].ParameterValue = 'production';
  await assert.rejects(migrate('copy', clients));
  state.version = '../unsafe';
  await assert.rejects(storage().getGitHub(), { status: 403 });
  assert.equal(state.reads, 0);
  assert.equal(state.puts, 0);
});

test('rotation while checking the target aborts before persisting an obsolete value', async () => {
  const { clients, state } = simulation();
  const read = clients.ssm.send;
  clients.ssm.send = (command) => {
    state.version = randomUUID();
    return read(command);
  };
  await assert.rejects(migrate('copy', clients), /changed/);
  assert.equal(state.puts, 0);
});

test('a lost write response can be reconciled without overwriting the first parameter', async () => {
  const { clients, state } = simulation();
  const send = clients.ssm.send;
  clients.ssm.send = async (command) => {
    const data = await send(command);
    if (command.constructor.name === 'PutParameterCommand') throw Error('sensitive response');
    return data;
  };
  await assert.rejects(migrate('copy', clients), (e) => e.status === 503 && !e.message.includes('sensitive'));
  assert.equal(await migrate('verify', clients), 'verified');
  assert.equal(await migrate('copy', clients), 'verified');
  assert.equal(state.puts, 1);
});

test('data lost between copy and verification cannot report a successful migration', async () => {
  const { clients, state } = simulation();
  const send = clients.ssm.send;
  clients.ssm.send = async (command) => {
    const data = await send(command);
    if (command.constructor.name === 'PutParameterCommand') delete state.saved;
    return data;
  };
  assert.equal(await migrate('copy', clients), 'mismatch');
  assert.equal(state.puts, 1);
});

test('infrastructure scopes parameter access, retains legacy for rollback and reduces idle invocations', () => {
  const template = readFileSync(new URL('../infra/testing-github.yaml', import.meta.url), 'utf8');
  assert.match(template, /Default: Retired/);
  assert.match(template, /Condition: ManageLegacy/);
  assert.match(template, /DeletionPolicy: Retain/);
  assert.match(template, /ssm:Overwrite: 'false'/);
  assert.match(template, /rate\(30 minutes\)/);
  assert.doesNotMatch(template, /ssm:(?:Delete|GetParameters|\*)|secretsmanager:Delete|kms:/);
});
