import { createHash } from 'node:crypto';
import { visit } from 'jsonc-parser';
import { prepareDraft, sendDraft } from '../src/integrations/logs-of-change.mjs';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const fields = ['tenant', 'project', 'environment', 'batchId', 'ids', 'title', 'summary', 'changes'];
const identifier = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
class DeliveryError extends Error {}

function check(ok, message) {
  if (!ok) throw new DeliveryError(message);
}

function validate(input, args) {
  const send = args.length === 1 && args[0] === '--send';
  check(send || args.length === 0, 'Usage: node scripts/delivery.mjs [--send] < private-input.json');
  check(
    input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      fields.every((key) => Object.hasOwn(input, key)) &&
      Object.keys(input).every((key) => fields.includes(key) || key === 'reviewedDigest') &&
      identifier(input.tenant) &&
      identifier(input.project) &&
      ['development', 'testing', 'production'].includes(input.environment) &&
      Array.isArray(input.ids) &&
      input.ids.length > 0 &&
      input.ids.length <= 30 &&
      new Set(input.ids).size === input.ids.length &&
      input.ids.every((id) => typeof id === 'string' && /^QA-\d{3,16}$/.test(id)),
    'Invalid delivery input. Check scope, selected IDs and reviewed copy.',
  );
  if (send)
    check(
      typeof input.reviewedDigest === 'string' && /^[a-f0-9]{64}$/.test(input.reviewedDigest),
      'Provide the reviewed digest from a separate preview.',
    );
  return send;
}

// Compare the selected positions in the board at reservation time. Reordering also fails closed.
function boardGuard(TableName, pk, selection, ttl) {
  const values = { ':done': 'done' };
  const clauses = selection.map(({ index, id, revision }, n) => {
    values[':i' + n] = id;
    values[':r' + n] = revision;
    const t = '#t[' + index + ']';
    return t + '.#i = :i' + n + ' AND ' + t + '.#r = :r' + n + ' AND ' + t + '.#s = :done';
  });
  if (ttl != null) {
    clauses.push('#ttl = :end AND #ttl > :now');
    values[':end'] = ttl;
    values[':now'] = Math.floor(Date.now() / 1000);
  }
  return {
    TableName,
    Key: { pk, sk: 'BOARD' },
    ConditionExpression: clauses.join(' AND '),
    ExpressionAttributeNames: {
      '#t': 'tickets',
      '#i': 'id',
      '#r': 'revision',
      '#s': 'status',
      ...(ttl != null && { '#ttl': 'ttl' }),
    },
    ExpressionAttributeValues: values,
  };
}

export async function runDelivery(input, args, { store, apiKey, fetchImpl }) {
  const send = validate(input, args);
  const { tenant, project, environment, batchId, ids, title, summary, changes } = input;
  const StackName = 'zoolanding-qa-' + environment;
  const { Stacks } = await store.describe({ StackName });
  const tables = Stacks?.[0]?.Outputs?.filter((row) => row.OutputKey === 'TableName');
  const TableName = tables?.[0]?.OutputValue;
  check(
    Stacks?.length === 1 &&
      Stacks[0].StackName === StackName &&
      tables?.length === 1 &&
      typeof TableName === 'string' &&
      /^[A-Za-z0-9_.-]{3,255}$/.test(TableName),
    'Missing or ambiguous QA table for this environment.',
  );
  const pk = 'PROJECT#' + tenant + '#' + project;
  const get = async (sk) => (await store.get({ TableName, Key: { pk, sk }, ConsistentRead: true })).Item;
  const [board, route] = await Promise.all([get('BOARD'), get('DELIVERY')]);
  check(
    Array.isArray(board?.tickets) && route?.active === true,
    'Board or active delivery mapping unavailable.',
  );
  if (environment === 'testing')
    check(
      Number.isSafeInteger(board.ttl) && board.ttl > Math.floor(Date.now() / 1000),
      'Testing window unavailable.',
    );
  const selection = ids.map((id) => {
    const index = board.tickets.findIndex((row) => row?.id === id);
    check(
      index >= 0 && !board.tickets.slice(index + 1).some((row) => row?.id === id),
      'Each selected ticket must exist exactly once in this board.',
    );
    const { revision, status } = board.tickets[index];
    return { index, id, revision, status };
  });
  const refs = selection.map(({ id, revision, status }) => ({ id, revision, status }));
  const { orgId, projectId } = route;
  let draft;
  try {
    draft = prepareDraft({ environment, orgId, projectId, batchId }, { title, summary, changes }, refs);
  } catch {
    throw new DeliveryError('Check the registered target, batch, reviewed copy and verified revisions.');
  }
  const reviewDigest = hash(JSON.stringify([tenant, project, draft.reviewDigest]));
  if (!send) {
    return {
      mode: 'preview',
      tenant,
      project,
      environment,
      orgId,
      projectId,
      batchId,
      refs,
      body: draft.body,
      reviewDigest,
    };
  }
  check(reviewDigest === input.reviewedDigest, 'Scope, text or verified revisions changed. Review again.');
  check(
    typeof fetchImpl === 'function' &&
      typeof apiKey === 'string' &&
      /^loc_[a-f0-9]{32}_[A-Za-z0-9_-]{43}$/.test(apiKey),
    'A valid operator integration credential is required.',
  );

  const sk = 'DELIVERY#' + batchId.toLowerCase();
  const Key = { pk, sk };
  const existing = await get(sk);
  // Fingerprint only the public integration actor ID. No secret material is stored.
  const actor = hash(apiKey.slice(4, 36));
  if (existing) {
    check(existing.reviewDigest === reviewDigest, 'Batch already reserved for different content.');
    if (existing.state === 'draft') {
      check(
        identifier(existing.releaseId) && existing.revision === 1,
        'Incomplete receipt. Reconcile manually.',
      );
      return { environment, releaseId: existing.releaseId, revision: 1, status: 'draft' };
    }
    check(
      existing.state === 'pending' && existing.actor === actor,
      'Unresolved batch belongs to another integration actor. Reconcile before retrying.',
    );
  }
  const pending = { ...Key, state: 'pending', actor, reviewDigest };
  try {
    await store.reserve({
      TransactItems: [
        { ConditionCheck: boardGuard(TableName, pk, selection, board.ttl) },
        {
          ConditionCheck: {
            TableName,
            Key: { pk, sk: 'DELIVERY' },
            ConditionExpression: 'orgId = :o AND projectId = :p AND #a = :enabled',
            ExpressionAttributeNames: { '#a': 'active' },
            ExpressionAttributeValues: { ':o': orgId, ':p': projectId, ':enabled': true },
          },
        },
        {
          Put: {
            TableName,
            Item: pending,
            ConditionExpression:
              'attribute_not_exists(pk) OR (#s = :pending AND #a = :actor AND reviewDigest = :d)',
            ExpressionAttributeNames: { '#s': 'state', '#a': 'actor' },
            ExpressionAttributeValues: { ':pending': 'pending', ':actor': actor, ':d': reviewDigest },
          },
        },
      ],
    });
  } catch {
    throw new DeliveryError(
      'Could not reserve this batch. Check current revisions, mapping and existing receipt.',
    );
  }

  let receipt;
  try {
    receipt = await sendDraft(draft, { reviewedDigest: draft.reviewDigest, apiKey, fetchImpl });
  } catch (error) {
    throw new DeliveryError(error.message);
  }
  try {
    await store.complete({
      TableName,
      Key,
      ConditionExpression: '#s = :pending AND #a = :actor AND reviewDigest = :d',
      UpdateExpression: 'SET #s = :draft, releaseId = :id, #r = :revision',
      ExpressionAttributeNames: { '#s': 'state', '#a': 'actor', '#r': 'revision' },
      ExpressionAttributeValues: {
        ':pending': 'pending',
        ':actor': actor,
        ':d': reviewDigest,
        ':draft': 'draft',
        ':id': receipt.releaseId,
        ':revision': receipt.revision,
      },
    });
  } catch {
    throw new DeliveryError(
      'Draft acknowledged but local receipt uncertain. Retry the same batch and credential.',
    );
  }
  return receipt;
}

async function operatorStore() {
  const { CloudFormationClient, DescribeStacksCommand } = await import('@aws-sdk/client-cloudformation');
  const { DynamoDBClient } = await import('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient, GetCommand, TransactWriteCommand, UpdateCommand } =
    await import('@aws-sdk/lib-dynamodb');
  const stacks = new CloudFormationClient({});
  const table = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  return {
    describe: (args) => stacks.send(new DescribeStacksCommand(args)),
    get: (args) => table.send(new GetCommand(args)),
    reserve: (args) => table.send(new TransactWriteCommand(args)),
    complete: (args) => table.send(new UpdateCommand(args)),
  };
}

export function parseDeliveryInput(bytes) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const value = JSON.parse(text);
    const seen = new Set();
    // Input is a flat object with string arrays. Reject duplicate keys before choosing a scope.
    visit(text, {
      onObjectProperty(key) {
        if (seen.has(key)) throw new Error();
        seen.add(key);
      },
    });
    return value;
  } catch {
    throw new DeliveryError('Expected one UTF-8 JSON object with distinct fields on stdin.');
  }
}

async function readInput() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    check(size <= 131072, 'Input exceeds 128 KiB.');
    chunks.push(chunk);
  }
  return parseDeliveryInput(Buffer.concat(chunks));
}

if (import.meta.main) {
  try {
    const input = await readInput();
    const args = process.argv.slice(2);
    const send = validate(input, args);
    const result = await runDelivery(input, args, {
      store: await operatorStore(),
      ...(send && { apiKey: process.env.LOGSOFCHANGE_API_KEY, fetchImpl: fetch }),
    });
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    console.error(
      error instanceof DeliveryError ? error.message : 'Unable to read the configured QA environment.',
    );
    process.exitCode = 1;
  }
}
