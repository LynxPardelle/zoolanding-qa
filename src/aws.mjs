import {
  CognitoIdentityProviderClient,
  AdminGetUserCommand,
  AdminInitiateAuthCommand,
  ChangePasswordCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import { Refusal, ensure } from './validation.mjs';
import { REGISTRY, rootPk } from './landings.mjs';
import { guardMembership } from './administrator.mjs';
const seconds = () => Math.floor(Date.now() / 1000);
export function aws(config) {
  const TableName = config.QA_TABLE;
  const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  const idp = new CognitoIdentityProviderClient({});
  const UserPoolId = config.QA_POOL;
  async function current(Username) {
    try {
      const user = await idp.send(new AdminGetUserCommand({ UserPoolId, Username }));
      if (user.Enabled && user.UserStatus === 'CONFIRMED' && user.Username === Username)
        return user.UserAttributes.find((a) => a.Name === 'sub')?.Value;
    } catch (error) {
      if (error.name !== 'UserNotFoundException') throw error;
    }
  }
  return {
    stage: config.QA_STAGE,
    origin: config.QA_ORIGIN,
    auth: {
      current,
      async login(Username, PASSWORD, forChange = false) {
        try {
          const result = await idp.send(
            new AdminInitiateAuthCommand({
              UserPoolId,
              ClientId: config.QA_CLIENT,
              AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
              AuthParameters: { USERNAME: Username, PASSWORD },
            }),
          );
          if (!result.AuthenticationResult?.AccessToken || result.ChallengeName) return;
          const sub = await current(Username);
          if (!forChange || !sub) return sub;
          // Keep the access token inside this invocation. Never persist it or send it to the browser.
          return {
            sub,
            async change(ProposedPassword) {
              await idp.send(
                new ChangePasswordCommand({
                  AccessToken: result.AuthenticationResult.AccessToken,
                  PreviousPassword: PASSWORD,
                  ProposedPassword,
                }),
              );
            },
          };
        } catch (e) {
          if (
            ![
              'NotAuthorizedException',
              'UserNotFoundException',
              'UserNotConfirmedException',
              'PasswordResetRequiredException',
            ].includes(e.name)
          )
            throw e;
        }
      },
    },
    store: {
      async limit(pk, limit) {
        const minute = Math.floor(seconds() / 60);
        try {
          await ddb.send(
            new UpdateCommand({
              TableName,
              Key: { pk, sk: 'RATE#' + minute },
              UpdateExpression: 'SET #t = :t ADD #n :one',
              ConditionExpression: 'attribute_not_exists(#n) OR #n < :max',
              ExpressionAttributeNames: { '#t': 'ttl', '#n': 'attempts' },
              ExpressionAttributeValues: { ':t': minute * 60 + 180, ':one': 1, ':max': limit },
            }),
          );
        } catch (e) {
          if (e.name === 'ConditionalCheckFailedException')
            throw new Refusal(429, 'Espera un minuto antes de continuar.');
          throw e;
        }
      },
      async get(Key) {
        return (await ddb.send(new GetCommand({ TableName, Key, ConsistentRead: true }))).Item;
      },
      async put(Item) {
        await ddb.send(new PutCommand({ TableName, Item, ConditionExpression: 'attribute_not_exists(pk)' }));
      },
      async drop(Key) {
        await ddb.send(new DeleteCommand({ TableName, Key }));
      },
      async endPassword(Key, version) {
        await ddb.send(
          new UpdateCommand({
            TableName,
            Key,
            UpdateExpression: 'REMOVE changingUntil',
            ConditionExpression: 'grantVersion = :v AND attribute_exists(changingUntil)',
            ExpressionAttributeValues: { ':v': version },
          }),
        );
      },
      async manage(options) {
        await ddb.send(new TransactWriteCommand(adminTransaction(TableName, options)));
      },
      async save(record, session, member, event, registryVersion) {
        await ddb.send(
          new TransactWriteCommand(
            boardTransaction(TableName, record, session, member, event, registryVersion),
          ),
        );
      },
    },
  };
}

// Verify the exact grant and window again in the same transaction as the board and audit event.
export function boardTransaction(TableName, record, session, member, event, registryVersion) {
  const now = seconds();
  const { version, ttl, pk } = record;
  const { grantVersion } = session;
  const check = {
    TableName,
    ConditionExpression:
      '#t > :now AND #r = :role AND ' +
      (grantVersion === undefined ? 'attribute_not_exists(#g)' : '#g = :grant'),
    ExpressionAttributeNames: { '#t': 'ttl', '#r': 'role', '#g': 'grantVersion' },
    ExpressionAttributeValues: {
      ':now': now,
      ':role': session.role,
      ...(grantVersion === undefined ? {} : { ':grant': grantVersion }),
    },
  };
  const insert = { ConditionExpression: 'attribute_not_exists(pk)' };
  const update = {
    ConditionExpression: '#v = :old' + (ttl === undefined ? '' : ' AND #t = :end AND #t > :now'),
    ExpressionAttributeNames: { '#v': 'version', ...(ttl === undefined ? {} : { '#t': 'ttl' }) },
    ExpressionAttributeValues: {
      ':old': version,
      ...(ttl === undefined ? {} : { ':end': ttl, ':now': now }),
    },
  };
  const items = [
    { ConditionCheck: { ...check, Key: { pk: session.pk, sk: session.sk } } },
    {
      ConditionCheck: {
        ...check,
        Key: member,
        ConditionExpression:
          check.ConditionExpression + ' AND #a = :active' + (session.manager ? ' AND #m = :active' : ''),
        ExpressionAttributeNames: {
          ...check.ExpressionAttributeNames,
          '#a': 'active',
          ...(session.manager && { '#m': 'manageLandings' }),
        },
        ExpressionAttributeValues: { ...check.ExpressionAttributeValues, ':active': true },
      },
    },
    { Put: { TableName, Item: { ...record, version: version + 1 }, ...(version === 0 ? insert : update) } },
    {
      Put: {
        TableName,
        Item: { pk, sk: 'EVENT#' + event.ticket + '#' + event.revision, ...event },
        ...insert,
      },
    },
  ];
  if (ttl !== undefined) {
    if (!Number.isSafeInteger(ttl) || ttl <= now || ttl !== event.ttl)
      throw new Refusal(
        410,
        'Esta ronda de pruebas terminó. Contacta al equipo para solicitar otro espacio de revisión.',
      );
    const Key = { pk, sk: 'PILOT_WINDOW' };
    items.push(
      version === 0
        ? { Put: { TableName, Item: { ...Key, endsAt: ttl }, ...insert } }
        : {
            ConditionCheck: {
              TableName,
              Key,
              ConditionExpression: '#end = :end AND #end > :now',
              ExpressionAttributeNames: { '#end': 'endsAt' },
              ExpressionAttributeValues: { ':end': ttl, ':now': now },
            },
          },
    );
  }
  items[1].ConditionCheck = guardMembership(items[1].ConditionCheck, session);
  if (registryVersion !== undefined) items.push(registryGuard(TableName, registryVersion));
  return { TransactItems: items };
}
function registryGuard(TableName, version) {
  return {
    ConditionCheck: {
      TableName,
      Key: REGISTRY,
      ConditionExpression: '#v = :v',
      ExpressionAttributeNames: { '#v': 'version' },
      ExpressionAttributeValues: { ':v': version },
    },
  };
}

export function adminTransaction(
  TableName,
  { session, grant, registry, nextRegistry, roster, prior, member, window, event, rotate },
) {
  ensure(
    session.manager === true &&
      session.role === 'operator' &&
      session.grantVersion &&
      grant.pk === rootPk &&
      grant.sk === 'MEMBER#' + session.sub,
  );
  const now = seconds();
  const guard = {
    TableName,
    ExpressionAttributeNames: { '#v': 'grantVersion', '#t': 'ttl', '#r': 'role' },
    ExpressionAttributeValues: { ':v': session.grantVersion, ':now': now, ':yes': true, ':role': 'operator' },
    ConditionExpression: '#v = :v AND #t > :now AND #r = :role',
  };
  const items = [
    {
      ConditionCheck: {
        ...guard,
        Key: { pk: session.pk, sk: session.sk },
        ConditionExpression: guard.ConditionExpression + ' AND #m = :yes',
        ExpressionAttributeNames: { ...guard.ExpressionAttributeNames, '#m': 'manager' },
      },
    },
    {
      ConditionCheck: {
        ...guard,
        Key: grant,
        ConditionExpression: guard.ConditionExpression + ' AND #m = :yes AND #a = :yes',
        ExpressionAttributeNames: {
          ...guard.ExpressionAttributeNames,
          '#m': 'manageLandings',
          '#a': 'active',
        },
      },
    },
    {
      Put: {
        TableName,
        Item: { ...event, pk: REGISTRY.pk, sk: 'AUDIT#' + crypto.randomUUID() },
        ConditionExpression: 'attribute_not_exists(pk)',
      },
    },
  ];
  const membership = guardMembership(items[1].ConditionCheck, session);
  items[1].ConditionCheck = membership;
  if (rotate) {
    ensure(session.permanent === true && event.action === 'password');
    items[1] = {
      Update: {
        ...membership,
        UpdateExpression: 'SET #v = :next, changingUntil = :until',
        ExpressionAttributeValues: {
          ...membership.ExpressionAttributeValues,
          ':next': rotate,
          ':until': now + 45,
        },
      },
    };
  } else if (nextRegistry) {
    ensure(nextRegistry.version === registry.version + 1);
    const { Key, ...checks } = registryGuard(TableName, registry.version).ConditionCheck;
    items.push({ Put: { ...checks, Item: nextRegistry } });
  } else {
    ensure(member.role === 'reporter' && member.webOnly === true && roster.pk === member.pk);
    items.push(registryGuard(TableName, registry.version));
    const fresh = { ConditionExpression: 'attribute_not_exists(pk)' };
    items.push({
      Put: {
        TableName,
        Item: roster,
        ...(roster.version === 1
          ? fresh
          : {
              ConditionExpression: '#v = :v',
              ExpressionAttributeNames: { '#v': 'version' },
              ExpressionAttributeValues: { ':v': roster.version - 1 },
            }),
      },
    });
    items.push({
      Put: {
        TableName,
        Item: member,
        ...(prior
          ? {
              ConditionExpression: 'attribute_not_exists(pk) OR (#r = :role AND #g = :g)',
              ExpressionAttributeNames: { '#r': 'role', '#g': 'grantVersion' },
              ExpressionAttributeValues: { ':role': 'reporter', ':g': prior.grantVersion },
            }
          : fresh),
      },
    });
    if (member.active)
      items.push({
        ConditionCheck: {
          TableName,
          Key: { pk: roster.pk, sk: 'PILOT_WINDOW' },
          ...(window
            ? {
                ConditionExpression: '#e = :end AND #e > :now',
                ExpressionAttributeNames: { '#e': 'endsAt' },
                ExpressionAttributeValues: { ':end': window.endsAt, ':now': now },
              }
            : fresh),
        },
      });
  }
  return { TransactItems: items };
}
