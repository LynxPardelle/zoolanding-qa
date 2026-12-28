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
        const check = {
          TableName,
          ConditionExpression: '#t > :now AND #r = :role',
          ExpressionAttributeNames: { '#t': 'ttl', '#r': 'role' },
          ExpressionAttributeValues: { ':now': seconds(), ':role': session.role },
        };
        const version = record.version;
        await ddb.send(
          new TransactWriteCommand({
            TransactItems: [
              { ConditionCheck: { ...check, Key: { pk: session.pk, sk: session.sk } } },
              {
                ConditionCheck: {
                  ...check,
                  Key: member,
                  ConditionExpression: check.ConditionExpression + ' AND active = :active',
                  ExpressionAttributeValues: { ...check.ExpressionAttributeValues, ':active': true },
                },
              },
              {
                Put: {
                  TableName,
                  Item: { ...record, version: version + 1 },
                  ...(version === 0
                    ? { ConditionExpression: 'attribute_not_exists(pk)' }
                    : {
                        ConditionExpression: '#v = :old',
                        ExpressionAttributeNames: { '#v': 'version' },
                        ExpressionAttributeValues: { ':old': version },
                      }),
                },
              },
              {
                Put: {
                  TableName,
                  Item: { pk: record.pk, sk: 'EVENT#' + event.ticket + '#' + event.revision, ...event },
                  ConditionExpression: 'attribute_not_exists(pk)',
                },
              },
            ],
          }),
        );
      },
    },
  };
}
