# Private delivery drafts in Logs of Change

## Delivery center in TEST

From **Mi trabajo** open [Entregas](https://qa-test.zooberiahsystems.com/projects#deliveries) to review the last shared status across projects. The manager selects one enabled QA project and up to 30 distinct approvals from the current testing window. Both report revision and work version are checked. A technical closure alone never qualifies. Review all three fields and write one public-safe line per change in the order shown. Private comments and evidence are excluded. **Guardar en QA** reserves those approvals together. A competing reservation fails and a refresh shows which group holds the folios.

1. Open **Abrir Logs of Change** from the saved group. Within ten minutes, choose the correct organization and project as an editor, then **Nueva entrega → Importar desde QA**. If needed copy the reviewed draft and paste it in the QA field. Keep the QA tab open. Before saving, check that nobody has already saved the same draft in that workspace.
2. **Guardar borrador** in Logs of Change creates a separate private release. Keep the reviewed text unchanged until the first link. To recover a disconnected transfer, reopen Logs of Change from the same QA group and select the existing draft.
3. In the detail view choose **Compartir estado con QA**. Confirm the destination. Both windows verify the origin, the peer window and a per-request identifier. The first link checks a digest of the reviewed title, summary and ordered changes. It binds the QA project to this organization and project for the testing window. A transaction also reserves the external release across QA projects. No release can be claimed a second time during that window. Check the destination carefully. There is no automatic reassignment.
4. Later use **Actualizar desde Logs of Change** and repeat the explicit status share on the same release. The editor reports its current revision, version, status and content digest. Only a successful publication lookup for that revision can indicate publication. Acceptance alone does not establish publication. An inconclusive lookup cannot erase earlier publication evidence. The dashboard labels a later change of copy and keeps a timeline of distinct shared states. A status transition between two observations may never appear there.

Logs of Change remains authoritative. These observations authorize no decision or release. An unlinked reservation may be discarded after checking the external project. Discarding it has no effect in Logs of Change. A linked entry cannot be discarded. Reopening a folio invalidates its old approval. A planning change before linking requires review of the reservation.

### Optional automatic updates in TEST

When sharing the status, an editor can opt into subsequent review updates for this release. Publication updates require separate administrator access in Logs of Change. The same process works for a group that was already linked manually. Keep both tabs open until the connection is confirmed. The Entregas view shows the last notice for each service, the expiration and the source of history entries. The visible tab checks QA about once a minute. You may close the tabs once registration succeeds.

Each registration replaces the previous credentials. QA returns distinct short-lived capabilities once to the initiating editor window, only at the fixed TEST origin. The QA database stores their digests. Each service can notify only its own channel for the linked organization, project and release. Never copy or log the registration response. No recurring job, model access to deliveries or customer notification is involved.

The services send a small status update on registration and after relevant writes. The TEST receiver rechecks the QA operator, current approval and project window. It deduplicates events and checks the independent publication and release versions. A publication arriving first waits for acceptance of its exact revision. The capability demonstrates access to the connection. It does not independently certify a release or a deployment.

Delivery is best effort. A timeout, permission change or expired connection can leave the displayed history incomplete. Check the source release and use **Actualizar desde Logs of Change** to reconcile manually or reconnect. **Detener sincronización** in QA revokes both channels immediately without erasing history. The source can retain an unusable registration until removed or expired. Connections last at most 30 days, bounded by the QA window and the granting operator's access.

The QA board retains the reviewed copy until the first link or cancellation. The group title, folio references, destination identifiers, status observations and duplicate guard expire with the board. Follow Logs of Change for longer retention. The individual preview below remains available for unreserved approvals. Use **Entregas** even for one item when a connected history is needed.

Run `node test/deliveries-browser.mjs` with and without `--webkit` and `npm test` to exercise the two-window flow and server validation with synthetic projects.

## Reviewed TEST handoff from the board

Open a client-approved ticket in an enabled project as a manager. Choose **Preparar borrador para Logs of Change**. The initial suggestion uses only the catalog page, control and change category. Reference the approved text locally to write the actual outcome. Check all three editable fields and confirm they are safe to share. A legacy technical closure, a pending decision or a reopened ticket cannot generate this draft.

Choose **Abrir Logs of Change**. Sign in there, select the intended organization and project, choose **Nueva entrega** and then **Importar desde QA** within ten minutes. Keep the QA preview open. The two windows check their exact TEST origins and the current request. The QA service rechecks the manager, current board approval, ticket and work versions and validates the outgoing copy. The transfer is limited to a title, scope and change list. If the browser detaches the windows, choose **Copiar borrador** and paste the reviewed copy in the import field. The clipboard contains plain text and cannot recheck later changes. Discard obsolete copies.

Review the imported text and destination before **Guardar borrador**. Importing only fills an empty editor. It is not proof of acceptance in Logs of Change. The existing editor action saves a private draft with the editor's own access. No integration key, new plan or automatic publication is involved. Never retry an ambiguous save without first checking existing deliveries.

## Separate server-side integration

Use the [Node 24 adapter](../src/integrations/logs-of-change.mjs) for operator-managed delivery batches. A trusted operator prepares separate, public-safe release copy and reviews the exact destination and text. Sending creates a **private draft** in Logs of Change. QA can operate independently with no provider account or credentials.

The adapter has no listener, browser endpoint, background job, automatic transport or dependency on QA login. It cannot read releases, submit a revision for approval, accept work, publish a dashboard, send invitations or change a site's deployment.

## Who can do what

These requirements come from the Logs of Change [release service](https://github.com/LynxPardelle/logs-of-change/blob/db29c9fc2a7f5e08958ef1c53fa2527e1801e40a/serverless/src/releases/domain.mjs), [HTTP routes](https://github.com/LynxPardelle/logs-of-change/blob/db29c9fc2a7f5e08958ef1c53fa2527e1801e40a/serverless/src/releases/http.mjs) and [integration administration](https://github.com/LynxPardelle/logs-of-change/blob/db29c9fc2a7f5e08958ef1c53fa2527e1801e40a/serverless/src/identity/integrations.mjs). Verify active access in the chosen environment before a real handoff.

| Operation in Logs of Change | Required authority |
| --- | --- |
| List private releases, details, submitted revisions and project capabilities | Cognito **access** token with subject and `openid` scope, active membership, project and project permission. Roles are `editor`, `reviewer` or `administrator`. An ID token, QA session or integration key cannot read these resources. |
| Create, submit or revise a private release manually | Editor or administrator with writes open. Manual release review is available without Plus. Revision changes require an existing request for changes and the expected revision. |
| Decide an exact pending revision | Reviewer or administrator. The original creator, revision author and submitter cannot decide their own work. A request for changes needs a reason. |
| Inspect or revoke integration keys | Administrator. Revocation remains available if the plan expires or writes are frozen. |
| Issue a project integration key | Administrator with active Plus and writes open. Choose 1–90 days. The secret is returned once. Store it in a server-side secret manager and revoke a lost key. |
| Create a draft through this adapter | Active project, writes open, active Plus, unexpired and unrevoked key scoped to `releases:create` for that organization, project and environment. No personal access token or QA identity is forwarded. |
| Read the public history | The anonymous route `GET /api/v1/public/projects/{slug}` lists selected fields of published releases. Private QA and pending drafts are absent. A separate [administrator action](https://github.com/LynxPardelle/logs-of-change/blob/db29c9fc2a7f5e08958ef1c53fa2527e1801e40a/serverless/src/publications/domain.mjs) requires Plus, open writes and evidence of acceptance to publish. |

For a manual status check, an authorized person can open the Logs of Change workspace or use the private `GET /api/v1/orgs/{orgId}/projects/{projectId}/releases/{releaseId}` route. The [evidence service](https://github.com/LynxPardelle/logs-of-change/blob/db29c9fc2a7f5e08958ef1c53fa2527e1801e40a/serverless/src/evidence/index.mjs) checks access through the release service and requires a decision before issuing an acta. A QA status of `done` cannot establish formal acceptance.

## Private operator command

The [operator command](../scripts/delivery.mjs) uses the operator's configured AWS account and region. A preview performs real, strongly consistent **reads** from the selected QA environment. For an entirely offline exercise, run `node --test test/delivery.test.mjs test/logs-of-change.test.mjs` instead.

An authorized administrator must configure the destination outside this command. The command reads the `TableName` output of stack `zoolanding-qa-{environment}` and uses partition `PROJECT#{tenant}#{project}`. Its `BOARD` row holds the ticket list, and its `DELIVERY` row must contain `active: true`, `orgId` and `projectId`. Absent or inactive mappings stop delivery. This operator path uses AWS permissions independently of QA users. Restrict the operator to the intended stack and project partitions. Preview needs stack description and board/mapping reads. Sending additionally needs receipt reads, transaction condition checks, conditional puts and updates. Keep this command outside browser and Lambda request handlers.

Supply one UTF-8 JSON object on stdin (128 KiB maximum). Use separate ordered `ids` and `changes` arrays of equal length. The following input illustrates the shape only. Generate a fresh UUID v4 per new batch and retain it privately.

```json
{
  "tenant": "demo",
  "project": "demo-site",
  "environment": "testing",
  "batchId": "1048d20c-2e72-4dc3-a348-ba442163815e",
  "ids": ["QA-001"],
  "title": "Mobile navigation",
  "summary": "Verified the menu on narrow and wide screens.",
  "changes": ["The booking button now fits on a single line."]
}
```

1. Pipe the input to `node scripts/delivery.mjs`. Review the source, destination, IDs, revisions and release copy on a private terminal. Keep stdout out of CI logs.
2. Only after approval, add `reviewedDigest` to the same input, using the exact `reviewDigest` from the command's preview. This digest also binds the QA tenant and project. Supply `LOGSOFCHANGE_API_KEY` securely to the operator process, never through stdin, command arguments or source control.
3. Pipe the reviewed input to `node scripts/delivery.mjs --send`. Only this explicit mode permits writes. It reloads the board, checks the digest and conditionally reserves `DELIVERY#{batchId}` in one transaction with checks for the selected IDs, done states, revisions and active mapping. Changes after reservation cannot be made atomic with an external HTTP call.
4. The reservation stores a digest, a fingerprint of the integration actor ID and state. Acknowledgment adds only the release ID and revision. A completed batch returns its saved receipt even after credential rotation. Pending batches only allow retries by the same actor with the same reviewed input. Concurrent retries by that actor rely on provider idempotency. A new actor cannot resend a pending batch. Preserve the record and reconcile manually if the original credential is lost. The command never deletes reservations or edits delivery mappings.

## Adapter contract

1. Authorize the operator in the calling process. Resolve one QA project and its permitted target from trusted configuration. The adapter takes no arbitrary URL. The three destinations are `development`, `testing` and `production`, with no default. Keep credentials, batch records and destinations separate across environments.
2. Read the selected revisions from the authoritative QA store for that project. Require verified work, reduce each record to `{id, revision, status: 'done'}`, and keep this ordered selection private. The adapter validates the shape, uniqueness and status. The caller is responsible for checking membership, actual verification, project ownership and freshness. Never trust a browser-supplied selection as evidence.
3. Generate one UUID v4 batch ID and retain it in a private, durable operator record before delivery. Prepare a fresh title, summary and one change description per item, in the same order. Avoid names, issue IDs, raw reports, clarification text, notes, screenshots, attachments, URLs and account data. Text checks catch common mistakes. A human must assess whether the wording is safe to share.
4. Call `prepareDraft({environment, orgId, projectId, batchId}, {title, summary, changes}, verifiedRefs)`. Show the operator the destination, selected revisions, outgoing body and review digest. This step requires no credential or network. Keep the approved digest separately after explicit confirmation. Never fill approval automatically from the pending preview.
5. Immediately before delivery, reauthorize the operator, reload the selected revisions and repeat preparation with the same batch. Call `sendDraft(prepared, {reviewedDigest, apiKey, fetchImpl})` with the separately confirmed digest, the destination credential from secure storage and the trusted server-side transport. A serialized or modified preview is rejected. Changing the destination, selected revisions, order or normalized copy invalidates the previous confirmation.
6. Store only the returned `{environment, releaseId, revision: 1, status: 'draft'}` alongside the private batch record. Keep review and publication in Logs of Change. If Plus is unavailable, an authorized editor can manually enter the reviewed copy instead.

### Offline preparation example

Run inside a private operator process. This example prepares synthetic copy only.

```js
import { randomUUID } from 'node:crypto';
import { prepareDraft } from './src/integrations/logs-of-change.mjs';

const scope = { environment: 'testing', orgId: 'demo', projectId: 'demo-site', batchId: randomUUID() };
const refs = [{ id: 'QA-001', revision: 4, status: 'done' }];
const copy = {
  title: 'Mobile navigation',
  summary: 'Verified the updated menu at narrow and wide screen sizes.',
  changes: ['The booking button now fits on a single line.'],
};
const preview = prepareDraft(scope, copy, refs);
```

## Delivery and recovery

The only outbound operation is HTTPS `POST /api/v1/ingestions/orgs/{orgId}/projects/{projectId}/releases` with a 30-second timeout, no redirects and no cookies. The JSON contains only `title` (1–160), `summary` (1–8,000) and `changes` (1–30 strings of 1–700 each). Limits use JavaScript string lengths and the serialized body must fit 65,536 UTF-8 bytes. The provider allows optional provenance and an empty change list. This adapter omits provenance and requires a reviewed change for every item.

The stable `Idempotency-Key` derives from the batch UUID. Logs of Change also scopes receipts to the project, operation and integration actor. It rechecks authorization on retries. A successful replay returns the original revision-one draft receipt, even if later human actions have moved the release forward.

| Result | Operator action |
| --- | --- |
| HTTP 201 with matching project, organization, release ID, draft status and revision 1 | Record the receipt. |
| Timeout, malformed receipt, unexpected destination or server failure | Treat delivery as uncertain. Reconcile in the private workspace or retry explicitly with the same batch, credential and unchanged content. |
| 401, 403 or 423 | Check the project binding, key validity, Plus and write freeze. If rotating credentials after an uncertain result, first reconcile manually. A different key changes the actor and can duplicate work. |
| 409 | Compare against the saved batch. Never generate a replacement batch solely to bypass a conflict. |
| 400 or 413 | Review input and size, then obtain fresh approval for changed copy. |

Keep credentials and report content out of logs, command arguments, version control and client-side bundles. The [offline tests](../test/logs-of-change.test.mjs) use injected transports and freshly generated synthetic values. Run `node --test test/logs-of-change.test.mjs` from the repository root. They exercise the adapter contract without contacting a live environment.
