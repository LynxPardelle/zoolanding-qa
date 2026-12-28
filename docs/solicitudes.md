# Import a confirmed Solicitudes proposal into QA

An operator can select a confirmed proposal, write a short QA summary and create a private task in the mapped project. The [adapter](../src/integrations/solicitudes.mjs) reads a small notification from an authenticated pilot callback. The [operator module](../scripts/import-solicitud.mjs) sends only the reviewed summary, an opaque reference and the QA project ID to QA. Neither component publishes a change, changes the proposal decision or adds an assistant tool.

## Connection boundary

The connected pilot in the separate `zoolanding-change-requests` repository owns the reviewer session, second factor, grant checks, request storage and outbox. Its `src/store/projects.ts` emits a `proposal.review_requested.v1` notification when the client confirms a specific revision. Preparing a proposal or asking for confirmation cannot create a candidate. The outbox is a record of confirmations. It does not certify that a proposal still needs work, that the owner approved it, or that any change shipped.

These modules are callable from a trusted operator process. The pilot must supply the authenticated callback at runtime. Installing QA alone does not connect to any live account. The connector does not open the pilot's private store. The pilot's local factory can create a key, enrollment storage and SQLite tables. Even its project read path can initialize a missing or expired project. Run the callback within a current, already open, authorized pilot operation. Never create an owner actor from QA input, collect a pilot session, or send a pilot password or bearer credential to QA.

## Operator flow

1. Configure one mapping per source tenant and project in trusted server configuration. Each has exactly `tenantId`, `projectId`, `recipientPolicyId` and `qaProjectId`. Confirm the target QA environment and the operator's right to access both projects. Configure `QA_ADMIN_ORIGINS` outside Git as a comma-separated list of exact HTTPS QA origins, without paths, credentials, query strings, fragments or trailing slashes. Use separate configuration and separate QA accounts per environment.
2. Bind `authorize(mapping, action)` to current operator membership and policy on both sides. It must return the boolean `true` explicitly for `list` or `prepare`. The adapter checks it before and after each read. Bind `readOutbox(mapping)` exclusively to a trusted, authenticated source. Pass the existing scoped pilot project into `readPilotOutbox` while its owner context is valid. Never accept an outbox array, mapping, transport, credential or API origin from a client or assistant.
3. Call `bridge.list()`. Each candidate contains `ref`, `qaProjectId`, `textCount`, `imageCount` and `scopeCount`. Show the operator the destination, counts and reference. Use the original reviewer interface to verify the actual revision and whether it is actionable. If there is any ambiguity, leave it pending. A source integration can compute the selected revision's reference inside its own trusted process by applying the rule below. Keep all source IDs private.
4. Ask the operator to choose the matching candidate and type the exact QA summary, including the expected result. Use one line of plain text, 1–500 characters. Do not include links, identities, private notes, file references, secrets or original conversation text. Show the selected destination, reference and summary for explicit review. Text filters only catch common mistakes.
5. After confirmation, pass the selected values to `importSolicitud`. The caller supplies QA-specific operator credentials from a protected runtime source, kept in memory. The function verifies the selection, opens a fresh QA session, verifies the selection again, requests the import and attempts logout in a finally block. It returns only `{id, status}`. Do not log request or response bodies or headers.

The following function illustrates the host boundary. The pilot supplies `withAuthorizedProject` and performs its own authorization and freshness checks on every invocation. Its implementation is deliberately outside this repository.

```js
import { createSolicitudesBridge, readPilotOutbox } from './src/integrations/solicitudes.mjs';
import { importSolicitud } from './scripts/import-solicitud.mjs';

export function bindReviewer({ mappings, authorize, withAuthorizedProject, apiOrigin, qaLogin }) {
  const bridge = createSolicitudesBridge({
    mappings,
    authorize,
    readOutbox: mapping => withAuthorizedProject(mapping, readPilotOutbox),
  });
  return {
    list: () => bridge.list(),
    async sendReviewedSelection({ ref, qaProjectId, summary }) {
      const { username, password } = await qaLogin();
      return importSolicitud({ bridge, ref, project: qaProjectId, summary, apiOrigin, username, password });
    },
  };
}
```

## Contract and failure handling

- The source DTO is the closed `Notification` review variant in the pilot's `contracts/v1.json`. Each of the three counts must be an integer from zero to five and the sum must be one to five. Unknown event kinds and events outside the mapping are ignored. Unexpected fields, incompatible redeliveries and unavailable permissions cannot create tasks. No source payload or provider error text is sent to the browser.
- The stable reference is the lowercase hexadecimal SHA-256 digest of the UTF-8 encoding of `JSON.stringify(['solicitudes:v1', tenantId, projectId, requestId])`. One source request ID denotes one immutable proposal revision. A new delivery envelope for that revision produces the same reference. A reference grants no authority. The QA receiver is responsible for durable deduplication within the target project.
- The HTTPS requests use `POST /api/login`, `POST /api/import` and `POST /api/logout` on the same pinned origin. All include `Origin`, reject redirects and time out after 15 seconds each. Only login receives the QA credentials. Import and logout use the single returned secure HttpOnly host cookie and CSRF proof. Other cookies are discarded. The module has no command-line password option or persistent cookie jar.
- If login fails or the session proof is malformed, import is skipped. A valid session must hold the operator role. If role, revocation or a missing event prevents revalidation, the session is closed without importing. After an uncertain write, check the QA board before retrying with the same reference, project and summary. A failed logout after a confirmed write requires checking session termination. Do not resubmit a confirmed task to fix logout.
- The [QA receiver](../src/service.mjs) associates imported tasks with the integration, so reporter accounts cannot read them. The operator supplies a summary with the acceptance criterion. These tasks lack browser capture metadata. The same reference and summary in a project return the original creation receipt. Changing the summary for that reference conflicts. Read the private board for the current task status.
- Status stays in QA. The pilot's existing requester-scoped `get_request` operation describes its own proposal and decisions. Its current contract has no authority to publish private QA status back to an assistant. Such a projection would require separate permission and explicit project, requester and revision binding.

## Verification

After `npm ci`, run `node --test test/solicitudes.test.mjs test/import-solicitud.test.mjs` on Node 24. The [adapter tests](../test/solicitudes.test.mjs) and [operator tests](../test/import-solicitud.test.mjs) use synthetic events, a simulated transport and the QA receiver with an in-memory store. They need no live services, account or neighboring checkout.

Optionally run `node test/pilot-compat.mjs` alongside a trusted, installed sibling pilot checkout. The [compatibility exercise](../test/pilot-compat.mjs) imports the pilot's actual project implementation and validates a generated event against its own schema using the pilot's installed Ajv. It uses fresh synthetic actors and a disposable in-memory store, checks that only confirmation produces a candidate, rejects client outbox reads and verifies that QA projection writes nothing. It does not start the portal, read enrollment or contact a cloud service. The pilot is excluded from normal QA test discovery.
