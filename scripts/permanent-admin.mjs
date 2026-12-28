// Trusted IAM operations for the testing stack. No CLI, vault, or browser credentials.
import { randomBytes, randomUUID } from 'node:crypto';
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import {
  CognitoIdentityProviderClient,
  AdminCreateUserCommand,
  AdminGetUserCommand,
  AdminDisableUserCommand,
  AdminSetUserPasswordCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { adminName, validPassword } from '../src/administrator.mjs';
import { REGISTRY, rootPk } from '../src/landings.mjs';
import { hash } from '../src/validation.mjs';
import { stackInfo } from './testing-access.mjs';

const StackName = 'zoolanding-qa-testing';
const options = { region: 'us-east-1', ignoreConfiguredEndpointUrls: true };
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const version = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const check = (ok) => {
  if (!ok) throw Error('Invalid testing administrator.');
};
const attribute = (attrs, name) => attrs?.find((a) => a.Name === name)?.Value;
const membership = (sub) => ({ pk: rootPk, sk: 'MEMBER#' + sub });

async function operate(username, password, action) {
  let cloud, pool, db;
  try {
    check(adminName(username) && (action === 'revoke' || validPassword(password)));
    cloud = new CloudFormationClient(options);
    const { Stacks } = await cloud.send(new DescribeStacksCommand({ StackName }));
    check(Stacks?.length === 1);
    const [stack] = Stacks;
    for (const [rows, key] of [
      [stack.Parameters, 'ParameterKey'],
      [stack.Outputs, 'OutputKey'],
    ]) {
      check(new Set(rows.map((r) => r[key])).size === rows.length);
    }
    const { TableName, UserPoolId } = stackInfo(stack);
    pool = new CognitoIdentityProviderClient(options);
    db = DynamoDBDocumentClient.from(new DynamoDBClient(options));
    const identity = { UserPoolId, Username: username };
    async function account(expectedSub, marker) {
      const user = await pool.send(new AdminGetUserCommand(identity));
      const sub = attribute(user.UserAttributes, 'sub');
      check(user.Username === username && typeof sub === 'string' && uuid.test(sub));
      if (expectedSub) check(sub === expectedSub);
      if (marker) check(attribute(user.UserAttributes, 'preferred_username') === marker);
      return { sub, enabled: user.Enabled, status: user.UserStatus };
    }
    async function grant(sub) {
      return (await db.send(new GetCommand({ TableName, Key: membership(sub), ConsistentRead: true }))).Item;
    }
    const setPassword = () =>
      pool.send(new AdminSetUserPasswordCommand({ ...identity, Permanent: true, Password: password }));

    async function commit(sub, operation, write, expected) {
      const event = {
        pk: REGISTRY.pk,
        sk: 'AUDIT#' + randomUUID(),
        action: operation,
        target: hash(rootPk + '#' + sub),
        at: new Date().toISOString(),
        ttl: Math.floor(Date.now() / 1000) + 30 * 86400,
      };
      try {
        await db.send(
          new TransactWriteCommand({
            ClientRequestToken: randomUUID(),
            TransactItems: [
              write,
              { Put: { TableName, Item: event, ConditionExpression: 'attribute_not_exists(pk)' } },
            ],
          }),
        );
      } catch {
        // A committed transaction can lose its response. Match only this attempt.
        const saved = await grant(sub);
        check(saved?.grantVersion === expected.grantVersion && saved.active === expected.active);
      }
    }

    if (action === 'provision') {
      // The random marker also identifies our own creation after a lost response.
      const marker = 'qa-proof-' + randomUUID();
      let sub;
      try {
        const { User } = await pool.send(
          new AdminCreateUserCommand({
            ...identity,
            MessageAction: 'SUPPRESS',
            UserAttributes: [{ Name: 'preferred_username', Value: marker }],
            TemporaryPassword: 'Aa1!' + randomBytes(32).toString('base64url'),
          }),
        );
        check(User?.Username === username);
        const created = await account(attribute(User.Attributes, 'sub'), marker);
        sub = created.sub;
        check(created.enabled && created.status === 'FORCE_CHANGE_PASSWORD' && !(await grant(sub)));
        await setPassword();
        const confirmed = await account(sub, marker);
        check(confirmed.enabled && confirmed.status === 'CONFIRMED');
        const Item = {
          ...membership(sub),
          role: 'operator',
          manageLandings: true,
          permanent: true,
          active: true,
          grantVersion: randomUUID(),
          username,
        };
        await commit(
          sub,
          'admin-provision',
          {
            Put: { TableName, Item, ConditionExpression: 'attribute_not_exists(pk)' },
          },
          Item,
        );
      } catch (error) {
        if (error?.name !== 'UsernameExistsException') {
          // Never delete a user or disable an account that predates this invocation.
          const owned = await account(sub, marker);
          if (owned.enabled) await pool.send(new AdminDisableUserCommand(identity));
        }
        throw error;
      }
      return;
    }

    const user = await account();
    const { sub } = user;
    const current = await grant(sub);
    check(
      current?.pk === rootPk &&
        current.sk === membership(sub).sk &&
        current.username === username &&
        current.role === 'operator' &&
        current.manageLandings === true &&
        current.permanent === true &&
        typeof current.active === 'boolean' &&
        !Object.hasOwn(current, 'ttl') &&
        !Object.hasOwn(current, 'webOnly') &&
        typeof current.grantVersion === 'string' &&
        version.test(current.grantVersion),
    );

    // Every mutation rotates the grant and records the event in one transaction.
    async function rotate(operation, previous, active) {
      const grantVersion = randomUUID();
      await commit(
        sub,
        operation,
        {
          Update: {
            TableName,
            Key: membership(sub),
            ConditionExpression:
              '#v = :old AND #a = :active AND #r = :role AND #u = :user AND #m = :yes AND #p = :yes ' +
              'AND attribute_not_exists(#t) AND attribute_not_exists(#w)',
            UpdateExpression: 'SET #v = :next, #a = :nextActive',
            ExpressionAttributeNames: {
              '#v': 'grantVersion',
              '#a': 'active',
              '#r': 'role',
              '#u': 'username',
              '#m': 'manageLandings',
              '#p': 'permanent',
              '#t': 'ttl',
              '#w': 'webOnly',
            },
            ExpressionAttributeValues: {
              ':old': previous.grantVersion,
              ':active': previous.active,
              ':user': username,
              ':role': 'operator',
              ':yes': true,
              ':next': grantVersion,
              ':nextActive': active,
            },
          },
        },
        { active, grantVersion },
      );
      return { active, grantVersion };
    }

    if (action === 'revoke') {
      // The grant stays revoked even if disabling the user fails. The caller can retry.
      await rotate('admin-revoke', current, false);
      if ((await account(sub)).enabled) await pool.send(new AdminDisableUserCommand(identity));
      return;
    }

    check(current.active && user.enabled && user.status === 'CONFIRMED');
    const suspended = await rotate('admin-reset-start', current, false);
    let confirmed = false;
    try {
      const same = await account(sub);
      check(same.enabled && same.status === 'CONFIRMED');
      await setPassword();
      confirmed = true;
    } finally {
      // Only this suspension can be lifted. A concurrent revocation always wins.
      await rotate(confirmed ? 'admin-reset' : 'admin-reset-failed', suspended, true);
    }
  } catch {
    throw Error(
      'No se pudo completar la operación administrativa. Verifica la cuenta y el acceso de testing.',
    );
  } finally {
    cloud?.destroy();
    db?.destroy();
    pool?.destroy();
  }
}

export async function provision(username, password) {
  await operate(username, password, 'provision');
}
export async function revoke(username) {
  await operate(username, undefined, 'revoke');
}
export async function resetPassword(username, password) {
  await operate(username, password, 'reset');
}
