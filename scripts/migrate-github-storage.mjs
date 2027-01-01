import { pathToFileURL } from 'node:url';
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { SSMClient } from '@aws-sdk/client-ssm';
import {
  readParameter,
  readLegacy,
  registrationVersion,
  saveParameter,
  validateParameter,
} from '../src/github-storage.mjs';
import { stackInfo } from './testing-access.mjs';

// No paths, raw values, version identifiers, AWS exception text, or credential arguments.
// No delete, overwrite, stage changes or registry updates.
export async function migrate(mode, { stacks, ddb, secrets, ssm }) {
  if (!['check', 'copy', 'verify'].includes(mode)) throw Error('mode');
  const { Stacks } = await stacks.send(new DescribeStacksCommand({ StackName: 'zoolanding-qa-testing' }));
  const { TableName } = stackInfo(Stacks?.[0]);
  const version = await registrationVersion(ddb, TableName);
  const raw = await readLegacy(secrets, version);
  if (Buffer.byteLength(raw) > 4096) return 'too-large';
  validateParameter(raw);
  let existing = await readParameter(ssm, version);
  const unchanged = async () => {
    if ((await registrationVersion(ddb, TableName)) !== version) throw Error('changed');
  };
  await unchanged();
  if (existing === undefined) {
    if (mode === 'check') return 'ready';
    if (mode === 'verify') return 'missing';
    await saveParameter(ssm, version, raw);
    existing = await readParameter(ssm, version);
    await unchanged();
  }
  if (existing !== raw) return 'mismatch';
  return 'verified';
}

const messages = {
  ready: 'La versión de TEST cabe en un parámetro estándar. No se escribió nada.',
  verified: 'La copia cifrada de TEST coincide con la versión activa. El registro no cambió.',
  'too-large': 'El valor excede 4096 bytes. Conserva la configuración anterior.',
  missing: 'No existe una copia cifrada de la versión activa.',
  mismatch: 'Las versiones no coinciden. No retires la configuración anterior.',
};

async function run() {
  if (process.argv.length !== 3 || !['check', 'copy', 'verify'].includes(process.argv[2])) throw Error();
  const options = { region: 'us-east-1', ignoreConfiguredEndpointUrls: true, maxAttempts: 1 };
  const clients = {
    stacks: new CloudFormationClient(options),
    ddb: DynamoDBDocumentClient.from(new DynamoDBClient(options)),
    secrets: new SecretsManagerClient(options),
    ssm: new SSMClient(options),
  };
  try {
    const result = await migrate(process.argv[2], clients);
    console.log(messages[result]);
    if (!['verified', 'ready'].includes(result)) process.exitCode = 1;
  } finally {
    for (const client of Object.values(clients)) client.destroy();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await run();
  } catch {
    console.error(
      'Operación incompleta. Revisa el entorno, la versión y los permisos de TEST. Conserva el origen.',
    );
    process.exitCode = 1;
  }
}
