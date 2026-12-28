import {
  CognitoIdentityProviderClient,
  AdminGetUserCommand,
  AdminInitiateAuthCommand,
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
import { Refusal } from './validation.mjs';
const seconds = () => Math.floor(Date.now() / 1000);
export function aws(config) {
  const TableName = config.QA_TABLE;
  const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  const idp = new CognitoIdentityProviderClient({});
  const UserPoolId = config.QA_POOL;
  return {
    stage: config.QA_STAGE,
    origin: config.QA_ORIGIN,
    auth: {
      async login(Username, PASSWORD) {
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
          const account = await idp.send(new AdminGetUserCommand({ UserPoolId, Username }));
          if (account.Enabled && account.UserStatus === 'CONFIRMED')
            return account.UserAttributes.find((a) => a.Name === 'sub')?.Value;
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
      async save(record, session, member, event) {
        await ddb.send(new TransactWriteCommand(boardTransaction(TableName, record, session, member, event)));
      },
    },
  };
}

// Verify the exact grant and window again in the same transaction as the board and audit event.
export function boardTransaction(TableName, record, session, member, event) {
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
        ConditionExpression: check.ConditionExpression + ' AND #a = :active',
        ExpressionAttributeNames: { ...check.ExpressionAttributeNames, '#a': 'active' },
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
  return { TransactItems: items };
}
