import {
  CognitoIdentityProviderClient,
  AdminGetUserCommand,
  AdminInitiateAuthCommand,
  ChangePasswordCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { githubStorage } from './github-storage.mjs';
import { githubTransaction } from './github-sync.mjs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import { Refusal, ensure, hash, denied } from './validation.mjs';
import { REGISTRY, rootPk } from './landings.mjs';
import { guardMembership } from './administrator.mjs';
import { latestKey, openings } from './invitation.mjs';
import { keys as alertKeys } from './alerts.mjs';
import { addressKey } from './portal-auth.mjs';
import { sender, notifier } from './mail.mjs';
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
    ...githubStorage(config.QA_STAGE, TableName, ddb),
    origin: config.QA_ORIGIN,
    send: config.QA_STAGE === 'testing' ? sender(config.QA_ORIGIN) : undefined,
    notify: config.QA_STAGE === 'testing' ? notifier(config.QA_ORIGIN) : undefined,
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
      async syncGithub(options) {
        ensure(config.QA_STAGE === 'testing', denied, 403);
        await ddb.send(new TransactWriteCommand(githubTransaction(TableName, options)));
      },
      async limit(pk, limit, duration = 60) {
        const minute = Math.floor(seconds() / duration);
        try {
          await ddb.send(
            new UpdateCommand({
              TableName,
              Key: { pk, sk: 'RATE#' + minute },
              UpdateExpression: 'SET #t = :t ADD #n :one',
              ConditionExpression: 'attribute_not_exists(#n) OR #n < :max',
              ExpressionAttributeNames: { '#t': 'ttl', '#n': 'attempts' },
              ExpressionAttributeValues: { ':t': (minute + 1) * duration + 120, ':one': 1, ':max': limit },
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
      async accept(options) {
        await ddb.send(new TransactWriteCommand(acceptTransaction(TableName, options)));
      },
      async portalAuth(options) {
        await ddb.send(new TransactWriteCommand(portalAuthTransaction(TableName, options)));
      },
      async manage(options) {
        await ddb.send(new TransactWriteCommand(adminTransaction(TableName, options)));
      },
      async claimReminder(options) {
        await ddb.send(new TransactWriteCommand(reminderTransaction(TableName, options)));
      },
      async connect(options) {
        await ddb.send(new TransactWriteCommand(connectionTransaction(TableName, options)));
      },
      async exchange(options) {
        await ddb.send(new TransactWriteCommand(exchangeTransaction(TableName, options)));
      },
      async preferences(options) {
        await ddb.send(new TransactWriteCommand(preferencesTransaction(TableName, options)));
      },
      async delivery(Key, version, unconfirmed) {
        await ddb.send(
          new UpdateCommand({
            TableName,
            Key,
            ConditionExpression: '#v = :v',
            UpdateExpression: 'SET #u = :u',
            ExpressionAttributeNames: { '#v': 'version', '#u': 'unconfirmed' },
            ExpressionAttributeValues: { ':v': version, ':u': unconfirmed },
          }),
        );
      },
      async save(record, session, member, event, registryVersion, shot, tracking) {
        await ddb.send(
          new TransactWriteCommand(
            boardTransaction(TableName, record, session, member, event, registryVersion, shot, tracking),
          ),
        );
      },
    },
  };
}

function accessChecks(TableName, session, member, pk, registryVersion) {
  const now = seconds();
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
  ];
  items[1].ConditionCheck = guardMembership(items[1].ConditionCheck, session);
  if (session.portal) {
    const { address, version, ttl } = session.portal;
    ensure(
      session.role === 'reporter' &&
        !session.manager &&
        !session.invitation &&
        ttl > now &&
        session.grantVersion,
      denied,
      403,
    );
    items[0] = {
      ConditionCheck: {
        TableName,
        Key: { pk: session.pk, sk: session.sk },
        ConditionExpression: '#t > :now AND #r = :role AND #a = :address AND #c = :csrf',
        ExpressionAttributeNames: { '#t': 'ttl', '#r': 'role', '#a': 'address', '#c': 'csrf' },
        ExpressionAttributeValues: {
          ':now': now,
          ':role': 'reporter',
          ':address': address,
          ':csrf': session.csrf,
        },
      },
    };
    items.push(directoryGuard(TableName, address, version, now));
  }
  if (session.invitation) items.push(invitationGuard(TableName, pk, session));
  if (session.connector) items.push(connectionGuard(TableName, session.connector));

  if (registryVersion !== undefined) items.push(registryGuard(TableName, registryVersion));
  return items;
}

// Verify the exact grant and window again in the same transaction as the board and audit event.
export function boardTransaction(TableName, record, session, member, event, registryVersion, shot, tracking) {
  const now = seconds();
  const { version, ttl, pk } = record;
  const guards = accessChecks(TableName, session, member, pk);
  if ((session.watch || (session.connector && event.executionId !== undefined)) && !session.permanent) {
    const membership = guards[1].ConditionCheck;
    membership.ConditionExpression +=
      ' AND (attribute_not_exists(#web) OR #web=:no) AND attribute_not_exists(#perm)';
    membership.ExpressionAttributeNames['#web'] = 'webOnly';
    membership.ExpressionAttributeNames['#perm'] = 'permanent';
    membership.ExpressionAttributeValues[':no'] = false;
  }
  if (event.executionId !== undefined) {
    ensure(
      session.manager &&
        session.role === 'operator' &&
        !session.portal &&
        !session.invitation &&
        typeof event.executionId === 'string' &&
        Number.isSafeInteger(event.sequence) &&
        ttl &&
        registryVersion !== undefined,
    );
    if (session.connector) {
      ensure(session.sk === 'ACCESS');
      const access = guards[0].ConditionCheck;
      access.ConditionExpression += ' AND contains(#allowed,:manage)';
      access.ExpressionAttributeNames = { ...access.ExpressionAttributeNames, '#allowed': 'allowed' };
      access.ExpressionAttributeValues = { ...access.ExpressionAttributeValues, ':manage': 'qa.manage' };
      const link = guards.at(-1).ConditionCheck;
      link.ConditionExpression += ' AND #execute = :yes';
      link.ExpressionAttributeNames['#execute'] = 'canExecute';
    }
  }
  if (session.watch) {
    ensure(
      event.action === 'delivery-hook' &&
        event.deliveryId === session.deliveryId &&
        session.manager &&
        !session.connector &&
        session.role === 'operator' &&
        session.sk === 'HOOK' &&
        session.boardPk === record.pk &&
        ttl &&
        registryVersion !== undefined &&
        !tracking &&
        !shot,
    );
  }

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
    ...guards,
    { Put: { TableName, Item: { ...record, version: version + 1 }, ...(version === 0 ? insert : update) } },
    {
      Put: {
        TableName,
        Item: {
          pk,
          sk:
            event.executionId !== undefined
              ? 'EXECUTION#' + event.executionId + '#' + event.sequence
              : event.deliveryId !== undefined
                ? 'DELIVERY#' + event.deliveryId + '#' + (version + 1)
                : event.workVersion === undefined
                  ? 'EVENT#' + event.ticket + '#' + event.revision
                  : 'WORK#' + event.ticket + '#' + event.workVersion,
          ...event,
        },
        ...insert,
      },
    },
  ];
  if (tracking) {
    ensure(
      session.manager &&
        session.role === 'operator' &&
        !session.connector &&
        !session.invitation &&
        !session.portal &&
        ttl &&
        registryVersion !== undefined &&
        event.deliveryId &&
        ['delivery-sync', 'delivery-stop'].includes(event.action) &&
        tracking.add.length <= 2 &&
        tracking.remove.length <= 2,
    );
    for (const row of tracking.add) {
      ensure(
        /^LOC-WATCH#[a-f0-9]{64}$/.test(row.pk) &&
          row.sk === 'HOOK' &&
          row.boardPk === pk &&
          row.deliveryId === event.deliveryId &&
          row.sub === session.sub &&
          row.grantVersion === session.grantVersion &&
          row.ttl <= ttl &&
          row.ttl > now &&
          row.watch &&
          row.role === 'operator' &&
          row.manager === true,
      );
      items.push({ Put: { TableName, Item: row, ...insert } });
    }
    for (const digest of tracking.remove) {
      ensure(/^[a-f0-9]{64}$/.test(digest));
      items.push({
        Delete: {
          TableName,
          Key: { pk: 'LOC-WATCH#' + digest, sk: 'HOOK' },
          ConditionExpression: 'attribute_not_exists(pk) OR (boardPk = :pk AND deliveryId = :id)',
          ExpressionAttributeValues: { ':pk': pk, ':id': event.deliveryId },
        },
      });
    }
  }
  // Claim an external release exactly once across projects, in the same write
  // as its first link. Store only a digest and expire it with the QA board.
  if (event.releaseClaim !== undefined) {
    ensure(
      session.manager &&
        session.role === 'operator' &&
        event.action === 'delivery-sync' &&
        event.deliveryId &&
        ttl &&
        /^[a-f0-9]{64}$/.test(event.releaseClaim),
    );
    items.push({
      Put: {
        TableName,
        Item: { pk: 'QA-RELEASE#' + event.releaseClaim, sk: 'LINK', ttl },
        ConditionExpression: 'attribute_not_exists(pk) OR #t <= :now',
        ExpressionAttributeNames: { '#t': 'ttl' },
        ExpressionAttributeValues: { ':now': now },
      },
    });
  }
  if (ttl !== undefined) {
    if (!Number.isSafeInteger(ttl) || ttl <= now || ttl !== event.ttl)
      throw new Refusal(
        410,
        'El plazo de pruebas del proyecto terminó. Contacta al equipo para solicitar otro espacio de revisión.',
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
  if (shot) {
    ensure(
      ttl &&
        shot.ttl === ttl &&
        shot.pk === pk &&
        shot.owner === record.owners[event.ticket] &&
        ((event.action === 'report' && shot.sk === 'SHOT#' + event.ticket) ||
          (event.action === 'update' &&
            session.role === 'operator' &&
            event.status === 'awaiting' &&
            shot.sk === 'AFTER#' + event.ticket + '#' + event.revision &&
            record.after?.[event.ticket] === event.revision)) &&
        shot.bytes instanceof Uint8Array &&
        shot.bytes.length <= 245760,
    );
    items.push({ Put: { TableName, Item: shot, ...insert } });
  }
  if (registryVersion !== undefined) items.push(registryGuard(TableName, registryVersion));
  return { TransactItems: items };
}
function connectionGuard(TableName, { pk, sk, version }) {
  return {
    ConditionCheck: {
      TableName,
      Key: { pk, sk },
      ConditionExpression: '#v=:v AND #t>:now AND #a=:yes',
      ExpressionAttributeNames: { '#v': 'version', '#t': 'ttl', '#a': 'active' },
      ExpressionAttributeValues: { ':v': version, ':now': seconds(), ':yes': true },
    },
  };
}

const insertNew = (TableName, Item) => ({
  Put: { TableName, Item, ConditionExpression: 'attribute_not_exists(pk)' },
});

export function connectionTransaction(TableName, { session, grant, link, prior, proof, event }) {
  ensure(
    session.manager &&
      session.role === 'operator' &&
      !session.connector &&
      !session.portal &&
      !session.invitation &&
      grant.pk === rootPk &&
      grant.sk === 'MEMBER#' + session.sub &&
      link.pk === 'CONNECT#' + hash(session.sub) &&
      link.sub === session.sub &&
      link.grantVersion === session.grantVersion &&
      link.active === !!proof &&
      (!proof || (proof.sk === 'CODE' && proof.connector.version === link.version)),
  );
  const changes = accessChecks(TableName, session, grant, rootPk);
  changes.push(
    prior
      ? {
          Put: {
            TableName,
            Item: link,
            ConditionExpression: '#v=:v',
            ExpressionAttributeNames: { '#v': 'version' },
            ExpressionAttributeValues: { ':v': prior },
          },
        }
      : insertNew(TableName, link),
  );
  if (proof) changes.push(insertNew(TableName, proof));
  changes.push(insertNew(TableName, { ...event, pk: link.pk, sk: 'AUDIT#' + crypto.randomUUID() }));
  return { TransactItems: changes };
}

export function exchangeTransaction(TableName, { proof, access, refresh }) {
  ensure(
    ['CODE', 'REFRESH'].includes(proof.sk) &&
      access.sk === 'ACCESS' &&
      access.connector.version === proof.connector.version &&
      (!refresh || (refresh.sk === 'REFRESH' && refresh.connector.version === proof.connector.version)),
  );
  const changes = [
    connectionGuard(TableName, proof.connector),
    {
      Delete: {
        TableName,
        Key: { pk: proof.pk, sk: proof.sk },
        ConditionExpression: '#t>:now AND #v=:v',
        ExpressionAttributeNames: { '#t': 'ttl', '#v': 'version' },
        ExpressionAttributeValues: { ':now': seconds(), ':v': proof.version },
      },
    },
    insertNew(TableName, access),
  ];
  if (refresh) changes.push(insertNew(TableName, refresh));
  return { TransactItems: changes };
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
  {
    session,
    grant,
    registry,
    nextRegistry,
    repoBoard,
    roster,
    prior,
    member,
    window,
    event,
    rotate,
    invitation,
    portalChange,
  },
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
  } else if (invitation) {
    const { pk, entry, version, activate } = invitation;
    items.push(registryGuard(TableName, registry.version), ...inviteChecks(TableName, pk, entry), {
      ConditionCheck: {
        TableName,
        Key: { pk, sk: 'ROSTER' },
        ConditionExpression: '#v = :version',
        ExpressionAttributeNames: { '#v': 'version' },
        ExpressionAttributeValues: { ':version': version },
      },
    });
    if (activate)
      items.push(
        { Put: { TableName, Item: entry, ConditionExpression: 'attribute_not_exists(pk)' } },
        { Put: { TableName, Item: { ...latestKey(pk, entry.sub), entry: entry.pk, ttl: entry.ttl } } },
      );
  } else if (nextRegistry) {
    ensure(nextRegistry.version === registry.version + 1);
    if (repoBoard) {
      ensure(
        event.action === 'work-repo' && Number.isSafeInteger(repoBoard.version) && repoBoard.version >= 0,
      );
      items.push({
        ConditionCheck: {
          TableName,
          Key: { pk: repoBoard.pk, sk: 'BOARD' },
          ...(repoBoard.version === 0
            ? { ConditionExpression: 'attribute_not_exists(pk)' }
            : {
                ConditionExpression: '#v = :v',
                ExpressionAttributeNames: { '#v': 'version' },
                ExpressionAttributeValues: { ':v': repoBoard.version },
              }),
        },
      });
    }
    const { Key, ...checks } = registryGuard(TableName, registry.version).ConditionCheck;
    items.push({ Put: { ...checks, Item: nextRegistry } });
  } else {
    if (!member)
      ensure(event.action === 'portal-unlink' || (event.action === 'portal-link' && portalChange?.link));
    else ensure(member.role === 'reporter' && member.webOnly === true && roster.pk === member.pk);
    items.push(registryGuard(TableName, registry.version));
    const fresh = { ConditionExpression: 'attribute_not_exists(pk)' };
    items.push({
      Put: {
        TableName,
        Item: roster,
        ...(member && roster.version === 1
          ? fresh
          : {
              ConditionExpression: '#v = :v',
              ExpressionAttributeNames: { '#v': 'version' },
              ExpressionAttributeValues: { ':v': roster.version - 1 },
            }),
      },
    });
    if (portalChange) {
      const { key, version, next, pointer, link } = portalChange;
      const guard = version
        ? {
            ConditionExpression: '#v = :v',
            ExpressionAttributeNames: { '#v': 'version' },
            ExpressionAttributeValues: { ':v': version },
          }
        : fresh;
      items.push(
        next ? { Put: { TableName, Item: next, ...guard } } : { Delete: { TableName, Key: key, ...guard } },
      );
      if (link) {
        ensure(!member && event.action === 'portal-link');
        items.push(
          { Put: { TableName, Item: pointer, ...fresh } },
          ...inviteChecks(TableName, roster.pk, link),
        );
      } else {
        items.push(
          { Delete: { TableName, Key: pointer } },
          { Delete: { TableName, Key: { pk: roster.pk, sk: 'INBOX#' + pointer.sk.slice('LINK#'.length) } } },
          {
            Delete: { TableName, Key: { pk: roster.pk, sk: 'REMINDER#' + pointer.sk.slice('LINK#'.length) } },
          },
        );
      }
    }
    if (!member) return { TransactItems: items };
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
    if (prior && registry.followup === true) {
      for (const Key of alertKeys(roster.pk, hash(roster.pk + '#' + prior.sub)))
        items.push({ Delete: { TableName, Key } });
    }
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

function inviteChecks(TableName, pk, entry) {
  const now = seconds();
  ensure(entry.ttl > now && entry.grantVersion && entry.sub);
  return [
    {
      ConditionCheck: {
        TableName,
        Key: { pk, sk: 'MEMBER#' + entry.sub },
        ConditionExpression: '#r=:r AND #a=:yes AND #v=:v AND #t>=:expiry',
        ExpressionAttributeNames: { '#r': 'role', '#a': 'active', '#v': 'grantVersion', '#t': 'ttl' },
        ExpressionAttributeValues: {
          ':r': 'reporter',
          ':yes': true,
          ':v': entry.grantVersion,
          ':expiry': entry.ttl,
        },
      },
    },
    {
      ConditionCheck: {
        TableName,
        Key: { pk, sk: 'PILOT_WINDOW' },
        ConditionExpression: 'attribute_not_exists(pk) OR #e>=:until',
        ExpressionAttributeNames: { '#e': 'endsAt' },
        ExpressionAttributeValues: { ':until': entry.ttl },
      },
    },
  ];
}

function invitationGuard(TableName, pk, session) {
  ensure(session.role === 'reporter' && !session.manager && session.invitation && session.sub);
  return {
    ConditionCheck: {
      TableName,
      Key: latestKey(pk, session.sub),
      ConditionExpression: '#link = :link AND #t > :now',
      ExpressionAttributeNames: { '#link': 'entry', '#t': 'ttl' },
      ExpressionAttributeValues: { ':link': session.invitation, ':now': seconds() },
    },
  };
}

export function acceptTransaction(TableName, { pk, entry, session, previous, registry }) {
  ensure(
    session.sub === entry.sub &&
      session.invitation === entry.pk &&
      session.project === entry.project &&
      session.grantVersion === entry.grantVersion &&
      session.ttl <= entry.ttl &&
      session.ttl > seconds(),
  );
  const items = [
    registryGuard(TableName, registry.version),
    ...inviteChecks(TableName, pk, entry),
    invitationGuard(TableName, pk, session),
    {
      Update: {
        TableName,
        Key: { pk: entry.pk, sk: 'ENTRY' },
        ConditionExpression: '#uses < :max AND #t>:now AND #v=:v AND #sub=:sub',
        ExpressionAttributeNames: { '#uses': 'uses', '#t': 'ttl', '#v': 'grantVersion', '#sub': 'sub' },
        ExpressionAttributeValues: {
          ':max': openings,
          ':now': seconds(),
          ':v': entry.grantVersion,
          ':sub': session.sub,
          ':one': 1,
        },
        UpdateExpression: 'ADD #uses :one',
      },
    },
    { Put: { TableName, Item: session, ConditionExpression: 'attribute_not_exists(pk)' } },
  ];
  if (previous) items.push({ Delete: { TableName, Key: previous } });
  return { TransactItems: items };
}

export function preferencesTransaction(
  TableName,
  { session, grant, pk, window, version, changes, event, boardVersion },
) {
  const items = accessChecks(TableName, session, grant, pk, version);
  const required = window
    ? {
        ConditionExpression: '#e = :e AND #e > :now',
        ExpressionAttributeNames: { '#e': 'endsAt' },
        ExpressionAttributeValues: { ':e': window.endsAt, ':now': seconds() },
      }
    : { ConditionExpression: 'attribute_not_exists(pk)' };
  items.push({ ConditionCheck: { TableName, Key: { pk, sk: 'PILOT_WINDOW' }, ...required } });
  const owner = session.manager ? 'team' : hash(pk + '#' + session.sub);
  if (boardVersion !== undefined) {
    ensure(
      (session.portal || (session.manager && session.role === 'operator')) &&
        Number.isSafeInteger(boardVersion) &&
        window,
    );
    items.push({
      ConditionCheck: {
        TableName,
        Key: { pk, sk: 'BOARD' },
        ConditionExpression: '#v=:v AND #t=:t',
        ExpressionAttributeNames: { '#v': 'version', '#t': 'ttl' },
        ExpressionAttributeValues: { ':v': boardVersion, ':t': window.endsAt },
      },
    });
  }
  const instant =
    !!session.portal &&
    boardVersion === undefined &&
    ['portal-alerts-on', 'portal-alerts-off'].includes(event.action);
  if (instant) {
    const [active, challenge] = alertKeys(pk, owner);
    const [subscription, cancel] = changes;
    ensure(
      changes.length === 2 &&
        subscription.key.sk === active.sk &&
        cancel.key.sk === challenge.sk &&
        !cancel.item &&
        session.portal.binding &&
        !session.connector,
    );
    const row = subscription.item;
    ensure(
      event.action === 'portal-alerts-on'
        ? row &&
            row.binding === session.portal.binding &&
            addressKey(row.email).pk === session.portal.address &&
            row.ttl <= session.portal.ttl
        : !row && subscription.prior,
    );
  }
  const allowed = session.portal
    ? instant
      ? alertKeys(pk, owner).map((x) => x.sk)
      : [(boardVersion === undefined ? 'REMINDER#' : 'INBOX#') + session.portal.binding]
    : boardVersion !== undefined && session.manager
      ? [
          (event.action === 'work-ack' && !session.connector ? 'ASSIGNED#' : 'TEAMREAD#') +
            hash(pk + '#' + session.sub),
        ]
      : alertKeys(pk, owner).map((x) => x.sk);
  for (const { key, prior, item } of changes) {
    ensure(key.pk === pk && allowed.includes(key.sk));
    const checks = prior
      ? {
          ConditionExpression: '#v=:v',
          ExpressionAttributeNames: { '#v': 'version' },
          ExpressionAttributeValues: { ':v': prior },
        }
      : { ConditionExpression: 'attribute_not_exists(pk)' };
    if (item) {
      ensure(
        item.pk === pk &&
          item.sk === key.sk &&
          item.sub === session.sub &&
          item.grantVersion === session.grantVersion &&
          item.ttl > seconds() &&
          item.ttl <= (window?.endsAt ?? Infinity),
      );
      items.push({ Put: { TableName, Item: item, ...checks } });
    } else items.push({ Delete: { TableName, Key: key, ...checks } });
  }
  items.push({
    Put: {
      TableName,
      Item: { ...event, pk, sk: 'AUDIT#' + crypto.randomUUID() },
      ConditionExpression: 'attribute_not_exists(pk)',
    },
  });
  return { TransactItems: items };
}

function directoryGuard(TableName, address, version, now) {
  return {
    ConditionCheck: {
      TableName,
      Key: { pk: address, sk: 'ACCESS' },
      ConditionExpression: '#v=:v AND #t>:now',
      ExpressionAttributeNames: { '#v': 'version', '#t': 'ttl' },
      ExpressionAttributeValues: { ':v': version, ':now': now },
    },
  };
}

// A proof can be consumed only once. Both success and failure compare the
// observed attempt counter, so simultaneous requests cannot reset it.
export function portalAuthTransaction(TableName, { version, proof, attempts, directory, session, previous }) {
  const now = seconds();
  const guard = {
    TableName,
    Key: { pk: proof.pk, sk: proof.sk },
    ConditionExpression: '#v=:v AND #a=:old AND #t>:now',
    ExpressionAttributeNames: { '#v': 'version', '#a': 'attempts', '#t': 'ttl' },
    ExpressionAttributeValues: { ':v': proof.version, ':old': proof.attempts, ':now': now },
  };
  const items = [registryGuard(TableName, version)];
  if (session) {
    ensure(
      session.role === 'reporter' &&
        session.ttl > now &&
        session.address === proof.address &&
        directory.pk === proof.address &&
        directory.version === proof.directoryVersion,
    );
    items.push({ Delete: guard }, directoryGuard(TableName, proof.address, proof.directoryVersion, now), {
      Put: { TableName, Item: session, ConditionExpression: 'attribute_not_exists(pk)' },
    });
    if (previous) {
      ensure(/^PORTALSESSION#[a-f0-9]{64}$/.test(previous.pk) && previous.sk === 'AUTH');
      items.push({ Delete: { TableName, Key: previous } });
    }
  } else {
    ensure(attempts === proof.attempts + 1 && attempts <= 5);
    items.push({
      Update: {
        ...guard,
        UpdateExpression: 'SET #a=:next',
        ExpressionAttributeValues: { ...guard.ExpressionAttributeValues, ':next': attempts },
      },
    });
  }
  return { TransactItems: items };
}

export function reminderTransaction(TableName, { receipt, setting, link, directory, board, version }) {
  const { pk } = receipt;
  const now = seconds();
  ensure(
    board.pk === pk &&
      setting.pk === pk &&
      setting.sk === 'REMINDER#' + link.binding &&
      setting.sub === link.sub &&
      setting.grantVersion === link.grantVersion &&
      board.ttl > now &&
      link.ttl > now &&
      setting.ttl > now,
  );
  return {
    TransactItems: [
      registryGuard(TableName, version),
      directoryGuard(TableName, directory.pk, directory.version, now),
      ...inviteChecks(TableName, pk, { ...link, ttl: Math.min(link.ttl, board.ttl) }),
      ...[board, setting].map((item) => ({
        ConditionCheck: {
          TableName,
          Key: { pk, sk: item.sk },
          ConditionExpression: '#v=:v AND #t>:now',
          ExpressionAttributeNames: { '#v': 'version', '#t': 'ttl' },
          ExpressionAttributeValues: { ':v': item.version, ':now': now },
        },
      })),
      { Put: { TableName, Item: receipt, ConditionExpression: 'attribute_not_exists(pk)' } },
    ],
  };
}
