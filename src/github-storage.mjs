import { createPrivateKey } from 'node:crypto';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { GetParameterCommand, PutParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { REGISTRY } from './landings.mjs';
import { denied, ensure, hash, Refusal } from './validation.mjs';

const options = { maxAttempts: 1, ignoreConfiguredEndpointUrls: true };
const unavailable = 'No se pudo comprobar la configuración privada de GitHub.';
const fail = () => new Refusal(503, unavailable);
const nameOf = (version) => {
  ensure(
    typeof version === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(version),
    denied,
    403,
  );
  return '/zoolanding-qa-testing/github/' + hash(version);
};

export async function registrationVersion(ddb, TableName) {
  const { Item } = await ddb.send(
    new GetCommand({
      TableName,
      Key: REGISTRY,
      ConsistentRead: true,
      ProjectionExpression: '#gh.#version',
      ExpressionAttributeNames: { '#gh': 'github', '#version': 'keyVersion' },
    }),
  );
  const version = Item?.github?.keyVersion;
  nameOf(version);
  return version;
}

function decode(raw) {
  try {
    const value = JSON.parse(raw);
    ensure(typeof value.privateKey === 'string');
    const key = createPrivateKey(value.privateKey);
    ensure(
      key.asymmetricKeyType === 'rsa' &&
        key.asymmetricKeyDetails.modulusLength >= 2048 &&
        typeof value.appId === 'string' &&
        /^[1-9]\d{0,15}$/.test(value.appId) &&
        Number.isSafeInteger(Number(value.appId)) &&
        typeof value.webhookSecret === 'string' &&
        value.webhookSecret.length >= 16 &&
        value.webhookSecret.length <= 500,
    );
    return value;
  } catch {
    throw fail();
  }
}

// Only a missing parameter can use the temporary legacy read grant. Invalid values
// and access errors must fail closed rather than silently using older credentials.
export async function readParameter(ssm, version) {
  const Name = nameOf(version);
  try {
    const { Parameter } = await ssm.send(new GetParameterCommand({ Name, WithDecryption: true }));
    ensure(
      Parameter?.Name === Name &&
        Parameter.Type === 'SecureString' &&
        Parameter.Version === 1 &&
        typeof Parameter.Value === 'string' &&
        Buffer.byteLength(Parameter.Value) <= 4096,
    );
    return Parameter.Value;
  } catch (error) {
    if (error.name === 'ParameterNotFound') return undefined;
    throw fail();
  }
}

export async function readLegacy(secrets, version) {
  nameOf(version);
  try {
    const data = await secrets.send(
      new GetSecretValueCommand({
        SecretId: 'zoolanding-qa-testing/github',
        VersionId: version,
      }),
    );
    ensure(data.VersionId === version && typeof data.SecretString === 'string');
    return data.SecretString;
  } catch {
    throw fail();
  }
}

export function validateParameter(raw) {
  ensure(typeof raw === 'string' && Buffer.byteLength(raw) <= 4096, unavailable, 413);
  decode(raw);
}

export async function saveParameter(ssm, version, raw) {
  const Name = nameOf(version);
  validateParameter(raw);
  try {
    const result = await ssm.send(
      new PutParameterCommand({
        Name,
        Type: 'SecureString',
        Tier: 'Standard',
        Value: raw,
        Overwrite: false,
      }),
    );
    ensure(result.Version === 1 && result.Tier === 'Standard');
  } catch {
    throw fail();
  }
}

export function githubStorage(stage, table, ddb, clients = {}) {
  let { ssm, secrets } = clients;
  return {
    async getGitHub() {
      ensure(stage === 'testing', denied, 403);
      const version = await registrationVersion(ddb, table);
      const raw = await readParameter((ssm ??= new SSMClient(options)), version);
      return decode(raw ?? (await readLegacy((secrets ??= new SecretsManagerClient(options)), version)));
    },
    async saveGitHub(version, value) {
      ensure(stage === 'testing', denied, 403);
      await saveParameter((ssm ??= new SSMClient(options)), version, JSON.stringify(value));
    },
  };
}
