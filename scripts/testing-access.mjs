import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import {
  CognitoIdentityProviderClient,
  AdminCreateUserCommand,
  AdminGetUserCommand,
  AdminSetUserPasswordCommand,
  AdminDeleteUserCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, GetCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { resolveProject } from '../src/catalog.mjs';
import { REGISTRY } from '../src/landings.mjs';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';

const Stage = 'testing',
  StackName = 'zoolanding-qa-testing';
const now = () => Math.floor(Date.now() / 1000);
const pk = resolveProject('zooberiah', Stage).pk;

function requireValue(value) {
  if (!value) throw Error('Invalid testing account or environment.');
}
function checkAlias(alias) {
  requireValue(typeof alias === 'string' && /^[a-z][a-z0-9-]{1,30}$/.test(alias));
}
export function credentials(code) {
  requireValue(typeof code === 'string' && /^[a-f0-9]{44}$/.test(code));
  return {
    username: 'round-' + code.slice(0, 12),
    password: 'Az1!' + code.slice(12),
  };
}
export function vault(action, alias, item) {
  checkAlias(alias);
  requireValue(['Store', 'Read', 'Forget'].includes(action) && process.platform === 'win32');
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-File',
    fileURLToPath(new URL('./testing-vault.ps1', import.meta.url)),
    '-Action',
    action,
  ];
  if (action === 'Store') requireValue(item?.alias === alias);
  else args.push('-AliasName', alias);
  const r = spawnSync('pwsh.exe', args, {
    input: action === 'Store' ? JSON.stringify(item) : '',
    windowsHide: true,
    encoding: 'utf8',
    timeout: 20000,
    maxBuffer: 8192,
  });
  requireValue(r.status === 0);
  if (action === 'Read') {
    const value = JSON.parse(r.stdout.trim());
    requireValue(value.alias === alias && ['reporter', 'operator'].includes(value.role));
    credentials(value.code);
    return value;
  }
}
export function stackInfo(stack) {
  requireValue(
    stack?.StackName === StackName &&
      ['CREATE_COMPLETE', 'UPDATE_COMPLETE'].includes(stack.StackStatus) &&
      /^arn:aws:cloudformation:us-east-1:\d{12}:stack\/zoolanding-qa-testing\/[0-9a-f-]+$/.test(
        stack.StackId,
      ) &&
      stack.Parameters.find((r) => r.ParameterKey === 'Stage')?.ParameterValue === Stage,
  );
  const out = Object.fromEntries(stack.Outputs.map((o) => [o.OutputKey, o.OutputValue]));
  requireValue(
    /^https:\/\/[a-z][a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(out.ApiOrigin) &&
      out.ApiOrigin ===
        'https://' + stack.Parameters.find((r) => r.ParameterKey === 'TestingPortalHost')?.ParameterValue &&
      /^us-east-1_[a-zA-Z0-9]+$/.test(out.UserPoolId) &&
      /^zoolanding-qa-testing-Records-[a-zA-Z0-9-]+$/.test(out.TableName),
  );
  return { TableName: out.TableName, UserPoolId: out.UserPoolId };
}
export async function accounts() {
  const options = { region: 'us-east-1', ignoreConfiguredEndpointUrls: true };
  const cf = new CloudFormationClient(options);
  let stack;
  try {
    stack = stackInfo((await cf.send(new DescribeStacksCommand({ StackName }))).Stacks?.[0]);
  } finally {
    cf.destroy();
  }
  const { TableName, UserPoolId } = stack;
  const db = DynamoDBDocumentClient.from(new DynamoDBClient(options));
  const pool = new CognitoIdentityProviderClient(options);
  const subject = (user) => user.UserAttributes?.find((a) => a.Name === 'sub')?.Value;
  const keyFor = (code) => ({
    UserPoolId,
    Username: credentials(code).username,
  });
  const member = (sub) => {
    requireValue(/^[a-f0-9-]{36}$/.test(sub));
    return { pk, sk: 'MEMBER#' + sub };
  };
  const get = async (Key) => (await db.send(new GetCommand({ TableName, Key, ConsistentRead: true }))).Item;
  async function resolve(item, cleanup = false) {
    const key = keyFor(item.code);
    const user = await pool.send(new AdminGetUserCommand(key));
    requireValue(user.Enabled && user.UserStatus === 'CONFIRMED' && user.Username === key.Username);
    const Key = member(subject(user));
    const grant = await get(Key);
    if (cleanup && !grant) return { key, Key };
    requireValue(
      grant?.role === item.role && grant?.grantVersion && grant.active === true && grant.ttl === item.expires,
    );
    return { key, Key, grant };
  }
  async function revoke(item) {
    let account;
    try {
      account = await resolve(item, true);
    } catch (error) {
      if (error?.name === 'UserNotFoundException') return;
      throw error;
    }
    const { key, Key, grant } = account;
    if (grant)
      await db.send(
        new DeleteCommand({
          TableName,
          Key,
          ConditionExpression: 'grantVersion = :v',
          ExpressionAttributeValues: { ':v': grant.grantVersion },
        }),
      );
    await pool.send(new AdminDeleteUserCommand(key));
  }
  async function issue(alias, role, seconds = 7 * 86400, manager = false) {
    checkAlias(alias);
    requireValue(
      ['reporter', 'operator'].includes(role) &&
        Number.isInteger(seconds) &&
        seconds >= 300 &&
        seconds <= 14 * 86400,
    );
    const window = await get({ pk, sk: 'PILOT_WINDOW' });
    requireValue(!manager || role === 'operator');
    const expires = manager ? now() + seconds : Math.min(now() + seconds, window?.endsAt ?? Infinity);
    requireValue(expires > now() + 120);
    const code = randomBytes(22).toString('hex');
    const key = keyFor(code);
    const item = { alias, role, code, expires };
    await pool.send(
      new AdminCreateUserCommand({
        ...key,
        TemporaryPassword: 'Az1!' + randomBytes(24).toString('hex'),
        MessageAction: 'SUPPRESS',
      }),
    );
    try {
      await pool.send(
        new AdminSetUserPasswordCommand({
          ...key,
          Password: credentials(code).password,
          Permanent: true,
        }),
      );
      const user = await pool.send(new AdminGetUserCommand(key));
      requireValue(user.Enabled && user.UserStatus === 'CONFIRMED' && user.Username === key.Username);
      const Key = member(subject(user));
      const Item = {
        ...Key,
        active: true,
        role,
        grantVersion: randomUUID(),
        ttl: expires,
      };
      await db.send(
        new PutCommand({
          TableName,
          Item,
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      );
      return item;
    } catch (error) {
      await pool.send(new AdminDeleteUserCommand(key));
      throw error;
    }
  }
  async function issueManager() {
    const registry = await get(REGISTRY);
    requireValue(registry?.projects?.some((site) => site.id === 'zooberiah'));
    const item = await issue('operator', 'operator', 14 * 86400, true);
    try {
      const { Key, grant } = await resolve(item);
      await db.send(
        new UpdateCommand({
          TableName,
          Key,
          UpdateExpression: 'SET manageLandings = :yes',
          ConditionExpression:
            '#r = :role AND grantVersion = :version AND #a = :yes AND #t > :now AND attribute_not_exists(manageLandings)',
          ExpressionAttributeNames: {
            '#r': 'role',
            '#t': 'ttl',
            '#a': 'active',
          },
          ExpressionAttributeValues: {
            ':yes': true,
            ':version': grant.grantVersion,
            ':role': 'operator',
            ':now': now(),
          },
        }),
      );
      return item;
    } catch (error) {
      await revoke(item);
      throw error;
    }
  }
  return {
    issueManager,
    issue,
    resolve,
    revoke,
    close: () => {
      db.destroy();
      pool.destroy();
    },
  };
}
export async function manage(action, alias, role) {
  checkAlias(alias);
  requireValue(['issue', 'revoke', 'verify'].includes(action));
  const service = await accounts();
  try {
    if (action === 'issue') {
      const item = await service.issue(alias, role);
      try {
        vault('Store', alias, item);
      } catch (e) {
        await service.revoke(item);
        throw e;
      }
      return item.expires;
    }
    const item = vault('Read', alias);
    if (action === 'revoke') {
      await service.revoke(item);
      vault('Forget', alias);
    } else {
      await service.resolve(item);
      requireValue(item.expires > now());
    }
    return item.expires;
  } finally {
    service.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const expiry = await manage(...process.argv.slice(2));
    console.log(
      process.argv[2] === 'revoke'
        ? 'Acceso revocado.'
        : 'Acceso preparado. Vence el ' +
            new Date(expiry * 1000).toLocaleString('es-MX', {
              timeZone: 'America/Chicago',
            }) +
            ' CT.',
    );
  } catch {
    console.error('No se pudo completar la operación. Revisa el entorno, el alias y los permisos.');
    process.exitCode = 1;
  }
}
