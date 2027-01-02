# Client acceptance in ZooLanding QA

## Run a review

1. In TEST, select the correct project in **Tablero de QA**. Check the site, expiration and reviewer access. Choose **Abrir primera ronda**, enter a short public name and an optional version, and confirm. All reviewers of this site can see the current label. Use a release label such as “Navegación” and “v2.1”. Keep personal and internal information out of both fields.
2. Invite each reviewer with their own [client access](administration.md). The [landing link](testing.md) opens the reporting flow. The client can select an element, attach an [optional annotated screenshot](follow-up.md), review the destination round, and send. The filter changes the list view only. The client sees their own reports and counts.
3. Choose **Pasar a revisión** to pause new reports. Questions, answers, technical work and decisions continue. Choose **Retomar recepción** to collect more reports in this round. The landing launcher can remain visible during review and after closure so reviewers can reach **Mis reportes**. Use **Pausar sitio** separately to suspend client access.
4. Work through **En curso** and **En pruebas**. In the task, select **Solicitar aprobación**. Enter the internal assignee, note and evidence, then write a separate short summary for the client. Describe how to verify the change. Use the button to submit. Only the public summary appears with the proposal in **Por aprobar**. A team member can withdraw it by moving back to **En curso**.
5. The original client opens their report and follows **Revisar en la página** when the registered TEST page is available. A previously selected point is included when available. Return to the report and explicitly confirm **Aprobar cambio** or **Pedir ajustes**. Adjustments require a comment. The response returns the ticket to work with its decision history and clears the prior evidence. The team must verify again. A reopened approval also requires new evidence and another client decision.
6. In the review phase, **Cerrar ronda** is available once every report in that round has been approved. Check the count and confirm. Closing an empty round is also possible. A closed round is read-only for everyone. Open the next round to resume intake. The filter keeps historical work accessible while the project is active.

A reviewer who loses access can be renewed under the same alias to complete a decision. Never give an existing alias to a different person. There is no administrator override for client consent. When two reviewers act on a stale page, refresh and check the recorded result before retrying.

## Boundaries

- A project has at most one current round. The version label is descriptive. It does not pin a build or deploy a site. New reports submitted before the first named round require client approval and remain **Sin agrupar**. They do not count toward later rounds. Previously existing tickets and confirmed assistant imports follow the old technical verification path. They are never counted as client approvals.
- The first report, import or opening of a named round starts the fixed 30-day testing window. Existing deadlines apply unchanged. Later round openings, site activation, renewal and empty rounds do not extend the window. Up to 100 rounds and 100 tickets share the existing project storage limit. Pending proposals reserve space for decisions.
- [Optional verified notifications](follow-up.md) announce a proposal to the client and a decision to the team. The message never includes the summary, feedback, notes, images or access credentials. Round transitions send no group mail.
- The session, grant, invitation, site registry and versioned board checks apply to every write. Only the manager can change phases. A reporter can decide only their own pending proposal at its exact revision. The board and its audit event commit together. Retries of a previously recorded report with the same idempotency key and payload return the original receipt even after intake closes. A stale submission cannot move silently into another named round.
- Approval is specific to a ticket revision. [Logs of Change](logs-of-change.md) accepts a separately reviewed delivery draft only for completed work. A pending approval is ineligible. QA never publishes, deploys or sends release copy from a ticket. Model integrations have no acceptance or round management capability.

## Operations

The private testing registry flag `roundsEnabled` defaults to off. After deployment use a version-checked registry update with an atomic content-free audit entry. This enables rounds across the testing registry. Development and production do not use that registry. No new AWS resource, sender or permission is required.

To suspend a project, pause the site, restrict operator access and verify the board before restoring writes. Turning off the registry flag prevents rollout to untouched boards. Boards with rounds or approval data continue enforcing approvals. Never restore a pre-approval writer over those records. Roll forward with a compatible reader and writer or restore an isolated backup and reconcile changes before reopening. Keep deadline markers intact.

Run `npm test`, `npm run build` and each of `node test/rounds-browser.mjs`, `node test/decision-browser.mjs` and `node test/review-browser.mjs` with Chrome and again with `--webkit`. Use the existing isolated TEST rehearsal site and a separate browser context for each role for live acceptance. Confirm no live subscriptions before submitting, then revoke the rehearsal access and restore the prior site setting.

## Check TEST before asking for approval

From the report in verification, choose **Solicitar aprobación**, use **Comprobar TEST** and **Abrir TEST**, then confirm the visual result and complete the client summary and internal evidence. The check is available to authenticated human operators on enabled testing applications and ZooLandingPage projects with a configured TEST runtime. Existing unconfigured pilots and legacy tickets keep their original flow.

- The check resolves the page from the current registry. On a landing it reads the public catalog, exact published route and canonical HTML. Missing pages, redirects, private routes, fallbacks and inconsistent rendering stop the request. The browser link is separate and may carry a marker.
- For a linked, installed draft PR, a successful TEST deployment for its merge commit must match the published version, including run and attempt. The board distinguishes a matching server render from a shell without version evidence. If a newer deploy has replaced the linked release, review the actual deployed PR before continuing.
- A landing without verified draft attribution shows publication only. Application checks use only the fixed public frontend markers described below. Other applications show a verified workflow when available and require manual inspection. A known pending or failed deployment blocks the request. All paths still require human confirmation.
- The short-lived check expires after ten minutes. The service repeats the lookup before saving, verifies the session, project, ticket and work versions and keeps only the type of evidence in the audit. A change requires a new check. No check starts a deployment, approves a ticket or sends an email.
- After saving, the operator sees whether the mail service accepted the notification, delivery is uncertain or no email was sent. Reopen the report to check its status before taking action. Do not duplicate a proposal to retry an uncertain message.

Exercise `test/compare-browser.mjs` and `test/map-browser.mjs` in both browser engines. Test transient failures, stale revision links and an application without an embedded preview.

## Automatic frontend checks in My Work

For enabled DespensaLista and Roadmap2u TEST projects with the expected public repository registered, opening My Work compares the active frontend marker to the corresponding public Git ref. The promotion commit is the tip of `tst` in DespensaLista and the promoted `main` commit in Roadmap2u. A difference can be an intentional rollback or a newer commit awaiting promotion. A failed lookup is inconclusive. Open the summary to see each result. This read has a short in-process cache (90 seconds, 30 seconds for unavailable results) and requires a manager session. There is no scheduler, new secret or additional GitHub App installation.

A new application integration requires a reviewed, fixed HTTPS origin, repository and release branch in the server policy. The app deploys a non-cacheable `/.well-known/qa-release.json` containing only schema 1, stage `testing` and a lowercase SHA-256 version derived from UTF-8 `qa-v1:` and the 40-character lowercase deployment commit. The marker identifies a frontend release. It cannot certify an API, authenticate a client, or prove functional acceptance.

The approval check bypasses that cache. Link the actual promotion PR, not the feature PR. A linked frontend PR requires its own public merge commit on the approved branch and the matching hosted version. When a public PR response lacks a merge SHA, only its unambiguous GitHub merge event can supply it. No PR reference, QA data or credentials are sent to the application. A different linked repository (e.g. a separate backend) never inherits the frontend confirmation.
