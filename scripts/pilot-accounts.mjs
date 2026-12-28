import { randomBytes, randomUUID } from 'node:crypto';

const region = 'us-east-1';
const StackName = 'zoolanding-qa-development';
const profiles = [
  ['reporter', 'reporter', 'PROJECT#zoo#zooberiah'],
  ['operator', 'operator', 'PROJECT#zoo#zooberiah'],
  ['otherReporter', 'reporter', 'PROJECT#sandbox#example'],
  ['otherOperator', 'operator', 'PROJECT#sandbox#example'],
];
const password = () => 'Aa1!' + randomBytes(32).toString('base64url');
const attribute = (attributes, name) => attributes?.find((a) => a.Name === name)?.Value;
const uuid = (value) =>
  typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);

async function sdkClients() {
  const cloud = await import('@aws-sdk/client-cloudformation');
  const identity = await import('@aws-sdk/client-cognito-identity-provider');
  const { DynamoDBClient } = await import('@aws-sdk/client-dynamodb');
  const db = await import('@aws-sdk/lib-dynamodb');
  const options = { region, ignoreConfiguredEndpointUrls: true };
  const stacks = new cloud.CloudFormationClient(options);
  const users = new identity.CognitoIdentityProviderClient(options);
  const table = db.DynamoDBDocumentClient.from(new DynamoDBClient(options));
  return {
    describe: (input) => stacks.send(new cloud.DescribeStacksCommand(input)),
    create: (input) => users.send(new identity.AdminCreateUserCommand(input)),
    setPassword: (input) => users.send(new identity.AdminSetUserPasswordCommand(input)),
    get: (input) => users.send(new identity.AdminGetUserCommand(input)),
    remove: (input) => users.send(new identity.AdminDeleteUserCommand(input)),
    put: (input) => table.send(new db.PutCommand(input)),
    revoke: (input) => table.send(new db.DeleteCommand(input)),
    destroy() {
      stacks.destroy();
      users.destroy();
      table.destroy();
    },
  };
}

function development({ Stacks }) {
  const stack = Stacks?.[0];
  const stage = stack?.Parameters?.filter((row) => row.ParameterKey === 'Stage');
  if (
    Stacks?.length !== 1 ||
    stack?.StackName !== StackName ||
    !['CREATE_COMPLETE', 'UPDATE_COMPLETE'].includes(stack.StackStatus) ||
    stage?.length !== 1 ||
    stage[0].ParameterValue !== 'development' ||
    !/^arn:aws:cloudformation:us-east-1:\d{12}:stack\/zoolanding-qa-development\/[a-z0-9-]+$/i.test(
      stack.StackId,
    )
  ) {
    throw new Error('Unexpected QA development stack.');
  }
  const output = (key, pattern) => {
    const matches = stack.Outputs.filter((row) => row.OutputKey === key);
    if (
      matches.length !== 1 ||
      typeof matches[0].OutputValue !== 'string' ||
      !pattern.test(matches[0].OutputValue)
    ) {
      throw new Error('Unexpected QA development output.');
    }
    return matches[0].OutputValue;
  };
  output('ClientId', /^[a-z0-9]{1,128}$/i);
  return {
    TableName: output('TableName', /^zoolanding-qa-development-Records-[A-Za-z0-9_-]+$/i),
    UserPoolId: output('UserPoolId', /^us-east-1_[A-Za-z0-9]+$/),
    origin: output('ApiOrigin', /^https:\/\/[a-z0-9]+\.execute-api\.us-east-1\.amazonaws\.com$/),
  };
}

// No interactive parameters, stack switches, files or console output. The optional adapter
// exists solely to exercise all lifecycle paths against an in-memory fixture.
export async function provisionPilot(adapter) {
  const clients = adapter ?? (await sdkClients());
  let config;
  try {
    config = development(await clients.describe({ StackName }));
  } catch {
    clients.destroy?.();
    throw new Error('No se pudo verificar el entorno de desarrollo de QA.');
  }
  const { TableName, UserPoolId, origin } = config;
  const owned = [];
  const result = { origin };
  let closing;

  async function cleanup() {
    for (const account of owned) {
      const item = account.membership;
      if (item) {
        try {
          await clients.revoke({
            TableName,
            Key: { pk: item.pk, sk: item.sk },
            ConditionExpression: 'attribute_not_exists(pk) OR (#ttl = :ttl AND #role = :role)',
            ExpressionAttributeNames: { '#ttl': 'ttl', '#role': 'role' },
            ExpressionAttributeValues: { ':ttl': item.ttl, ':role': item.role },
          });
          account.membership = null;
        } catch {
          /* Continue with independent revocations and retry pending work. */
        }
      }
      if (account.removed) continue;
      try {
        // Verify random ownership even after an ambiguous create timeout. Never scan the pool.
        const current = await clients.get(account.key);
        const sub = attribute(current.UserAttributes, 'sub');
        if (
          !uuid(sub) ||
          (account.sub && sub !== account.sub) ||
          attribute(current.UserAttributes, 'preferred_username') !== account.marker
        )
          continue;
        await clients.remove(account.key);
        account.removed = true;
      } catch (error) {
        if (error?.name === 'UserNotFoundException') account.removed = true;
      }
    }
    return owned.every((a) => a.removed && !a.membership);
  }

  async function finish() {
    for (const name of Object.keys(result)) {
      if (result[name]?.password) result[name].password = '';
    }
    if (!(await cleanup()) && !(await cleanup())) {
      closing = undefined;
      throw new Error('Quedan recursos de prueba sin verificar. Vuelve a ejecutar close().');
    }
    clients.destroy?.();
  }
  function close() {
    return (closing ??= finish());
  }

  try {
    for (const [name, role, pk] of profiles) {
      const username = 'qa-pilot-' + randomUUID();
      const key = { UserPoolId, Username: username };
      const account = { key, marker: 'qa-proof-' + randomUUID() };
      owned.push(account);
      const { User } = await clients.create({
        ...key,
        MessageAction: 'SUPPRESS',
        TemporaryPassword: password(),
        UserAttributes: [{ Name: 'preferred_username', Value: account.marker }],
      });
      const attributes =
        attribute(User?.Attributes, 'sub') && attribute(User?.Attributes, 'preferred_username')
          ? User.Attributes
          : (await clients.get(key)).UserAttributes;
      const sub = attribute(attributes, 'sub');
      if (
        !uuid(sub) ||
        User?.Username !== username ||
        attribute(attributes, 'preferred_username') !== account.marker ||
        owned.some((a) => a.sub === sub)
      ) {
        throw new Error('Unexpected account.');
      }
      account.sub = sub;
      const pass = password();
      await clients.setPassword({ ...key, Password: pass, Permanent: true });
      const Item = {
        pk,
        sk: 'MEMBER#' + sub,
        role,
        active: true,
        ttl: Math.floor(Date.now() / 1000) + 14400,
      };
      account.membership = Item;
      try {
        await clients.put({ TableName, Item, ConditionExpression: 'attribute_not_exists(pk)' });
      } catch (error) {
        if (error?.name === 'ConditionalCheckFailedException') account.membership = null;
        throw error;
      }
      result[name] = { username, password: pass };
    }
    result.close = close;
    return result;
  } catch {
    try {
      await close();
    } catch {
      const failure = new Error(
        'La preparación falló y requiere reintentar la limpieza de cuentas de prueba.',
      );
      Object.defineProperty(failure, 'close', { value: close });
      throw failure;
    }
    throw new Error('No se pudieron crear las cuentas de prueba de QA.');
  }
}
