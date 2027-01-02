import { createHash } from 'node:crypto';

// Operator process only. Never derive a destination, credentials or verified status from a browser.
const origins = Object.freeze({
  development: 'https://dev.logsofchange.lynxpardelle.com',
  testing: 'https://test.logsofchange.lynxpardelle.com',
  production: 'https://logsofchange.lynxpardelle.com',
});
const prepared = new WeakSet();
const validId = (value) =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value) && !/^loc_/i.test(value);

function requireShape(value, fields) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== fields.length ||
    fields.some((key) => !Object.hasOwn(value, key))
  ) {
    throw new Error('Unexpected fields in the private draft request.');
  }
}

// Catch common accidental disclosures. A person still reviews the exact copy before sending.
function publicText(value, max) {
  if (typeof value === 'string') value = value.replaceAll('\r\n', '\n');
  if (
    typeof value !== 'string' ||
    value.length > max ||
    !value.trim() ||
    /[\p{Cc}\p{Cf}\p{Cs}<>]/u.test(value.replaceAll('\n', '')) ||
    /(?:\/\/|www\.|mailto:|@|\bQA-\d+\b|loc_[a-f\d]{32}_|\bbearer\s+\S+)/iu.test(value) ||
    /(?:\b(?:cookie|password|contraseña|token|secret|api[_ -]?key|authorization)\s*[:=]|(?:\d[ .()-]*){10})/iu.test(
      value,
    )
  ) {
    throw new Error('Use bounded, reviewed public copy without links, private references or credentials.');
  }
  return value.trim();
}

// The authenticated web editor accepts one change per line. Reuse the adapter
// text policy without providing any transport or credentials to the browser.
export function releaseCopy({ title, summary, changes }) {
  if (!Array.isArray(changes) || changes.length < 1 || changes.length > 30) throw Error();
  const body = {
    title: publicText(title, 160),
    summary: publicText(summary, 5000),
    changes: changes.map((line) => publicText(line, 700)),
  };
  if (
    body.changes.join('\n').length > 16000 ||
    [body.title, ...body.changes].some((s) => /[\n\u2028\u2029]/u.test(s)) ||
    [body.title, body.summary, ...body.changes].some(
      (s) =>
        /\p{C}/u.test(s.replaceAll('\n', '')) ||
        /\bloc_|\bbearer\s|\b(?:issue|pr)\s*#?\d+|\b[a-z0-9-]+\.(?:com|net|mx|org|io)\b/iu.test(s),
    )
  )
    throw Error();
  return body;
}

export function prepareDraft(scope, copy, verifiedRefs) {
  requireShape(scope, ['environment', 'orgId', 'projectId', 'batchId']);
  const { environment, orgId, projectId, batchId } = scope;
  if (
    typeof environment !== 'string' ||
    !Object.hasOwn(origins, environment) ||
    !validId(orgId) ||
    !validId(projectId) ||
    typeof batchId !== 'string' ||
    !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(batchId)
  ) {
    throw new Error('Choose an explicit destination and a stable UUID v4 batch identifier.');
  }
  requireShape(copy, ['title', 'summary', 'changes']);
  if (
    !Array.isArray(verifiedRefs) ||
    !Array.isArray(copy.changes) ||
    verifiedRefs.length < 1 ||
    verifiedRefs.length > 30 ||
    verifiedRefs.length !== copy.changes.length
  ) {
    throw new Error('Provide one reviewed change per verified item, from 1 to 30 items.');
  }
  const seen = new Set();
  const refs = Array.from(verifiedRefs, (ref) => {
    requireShape(ref, ['id', 'revision', 'status']);
    const { id, revision, status } = ref;
    if (
      typeof id !== 'string' ||
      !/^QA-\d{3,16}$/.test(id) ||
      seen.has(id) ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      status !== 'done'
    ) {
      throw new Error('Each reference must identify a distinct verified QA revision.');
    }
    seen.add(id);
    return { id, revision, status };
  });
  const body = Object.freeze({
    title: publicText(copy.title, 160),
    summary: publicText(copy.summary, 8000),
    changes: Object.freeze(Array.from(copy.changes, (change) => publicText(change, 700))),
  });
  if (Buffer.byteLength(JSON.stringify(body)) > 65_536) throw new Error('Draft exceeds 64 KiB.');
  const idempotencyKey = 'qa-' + batchId.toLowerCase();
  // Bind review to the destination, stable batch, selected revisions and exact outgoing copy.
  // Only the reviewed body and the opaque batch key leave QA.
  const reviewDigest = createHash('sha256')
    .update(JSON.stringify({ environment, orgId, projectId, idempotencyKey, refs, body }))
    .digest('hex');
  const draft = Object.freeze({ environment, orgId, projectId, body, idempotencyKey, reviewDigest });
  prepared.add(draft);
  return draft;
}

export async function sendDraft(draft, options) {
  requireShape(options, ['reviewedDigest', 'apiKey', 'fetchImpl']);
  const { reviewedDigest, apiKey, fetchImpl } = options;
  if (!prepared.has(draft) || reviewedDigest !== draft.reviewDigest) {
    throw new Error('Review the exact prepared draft before sending.');
  }
  if (
    typeof fetchImpl !== 'function' ||
    typeof apiKey !== 'string' ||
    !/^loc_[a-f0-9]{32}_[A-Za-z0-9_-]{43}$/.test(apiKey)
  ) {
    throw new Error('A server-side transport and integration credential are required.');
  }
  const { environment, orgId, projectId, body, idempotencyKey } = draft;
  const url =
    origins[environment] + '/api/v1/ingestions/orgs/' + orgId + '/projects/' + projectId + '/releases';
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(30_000),
      headers: {
        'content-type': 'application/json',
        'x-logsofchange-key': apiKey,
        'idempotency-key': idempotencyKey,
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Draft delivery is uncertain. Retry only with the same batch, credential and content.');
  }
  // Never propagate provider bodies, headers, request objects or transport diagnostics.
  if (response?.status !== 201 || response.redirected) {
    const status = Number.isInteger(response?.status) ? response.status : 'unknown';
    throw new Error('Draft creation was not confirmed (HTTP ' + status + ').');
  }
  let release;
  try {
    ({ release } = await response.json());
  } catch {
    throw new Error('Draft receipt was unreadable. Reconcile before changing the batch.');
  }
  if (
    !validId(release?.id) ||
    release.orgId !== orgId ||
    release.projectId !== projectId ||
    release.status !== 'draft' ||
    release.revision !== 1
  ) {
    throw new Error('The destination did not confirm a private first-revision draft.');
  }
  return { environment, releaseId: release.id, revision: 1, status: 'draft' };
}
