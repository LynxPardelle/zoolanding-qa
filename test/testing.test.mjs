import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { credentials, stackInfo } from '../scripts/testing-access.mjs';
import { resolveProject } from '../src/catalog.mjs';
import { Board } from '../src/board.mjs';

test('the testing project is isolated from lab fixtures and production', () => {
  assert.equal(resolveProject('example', 'testing'), undefined);
  assert.equal(resolveProject('zooberiah', 'production'), undefined);
  assert.deepEqual(
    resolveProject('zooberiah', 'testing').pages.map((p) => p.id),
    ['home', 'sites', 'intake'],
  );
});
test('testing accounts are restricted to the selected portal and complete testing stack', () => {
  const stack = {
    StackName: 'zoolanding-qa-testing',
    StackStatus: 'CREATE_COMPLETE',
    StackId: [
      'arn',
      'aws',
      'cloudformation',
      'us-east-1',
      '0'.repeat(12),
      'stack/zoolanding-qa-testing/aaa',
    ].join(':'),
    Parameters: [
      { ParameterKey: 'Stage', ParameterValue: 'testing' },
      { ParameterKey: 'TestingPortalHost', ParameterValue: 'portal.example.invalid' },
    ],
    Outputs: Object.entries({
      TableName: 'zoolanding-qa-testing-Records-Fixture',
      UserPoolId: 'us-east-1_Fixture',
      ApiOrigin: 'https://portal.example.invalid',
    }).map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue })),
  };
  assert.ok(stackInfo(stack).TableName.endsWith('Fixture'));
  for (const fields of [
    { StackStatus: 'ROLLBACK_COMPLETE' },
    { StackName: 'zoolanding-qa-production' },
    { Parameters: [] },
    { Outputs: stack.Outputs.slice(0, 2) },
  ]) {
    assert.throws(() => stackInfo({ ...stack, ...fields }));
  }
});
test('codes are checked and cannot be pasted into a report', () => {
  const code = randomBytes(22).toString('hex');
  const login = credentials(code);
  assert.equal(login.username.length, 18);
  assert.equal(login.password.length, 36);
  assert.throws(() => credentials(code + '0'));
  const board = new Board(resolveProject('zooberiah', 'testing').pages);
  for (const expected of [code, 'Copié el código ' + code + '.']) {
    assert.throws(
      () =>
        board.report(
          { page: 'home', target: 'page', width: 390, kind: 'bug', impact: 'medium', actual: '', expected },
          crypto.randomUUID(),
        ),
      /credenciales/,
    );
  }
});
