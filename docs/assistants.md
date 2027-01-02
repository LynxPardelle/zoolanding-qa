# Team assistants for QA testing

## Connect

Use the public HTTPS origin of the QA testing service with the path `/team-tools`. Copy it from **Conectar asistentes** on the [team notification screen](team.md). The manager page is `/assistants`. This is a separate grant from [customer proposals](solicitudes.md). Never paste a QA password, login code, session, token or private screenshot in a chat.

1. Open the QA board in your browser and sign in as a manager. Check the environment and the projects available to that manager. The authorization covers the entire managed registry, including paused and newly added projects.
2. In the chosen assistant add the remote HTTPS server. Select OAuth and automatic registration (DCR). Use a personal, authorized account. Your organization may restrict custom servers or require administrator approval.
3. Verify the QA origin, destination and permissions on the consent page. If you need to sign in, open the board with the provided link in a second tab, then return and choose **Ya inicié sesión**. Check the destination only for a connection you just initiated. Read access is the default. Management adds personal read markers and proposed transitions. To record progress, enable management and separately check **Permitir también el registro de ejecuciones**. Existing grants retain their previous permissions. Reconnect to opt in. One active grant per assistant per manager is supported. Reauthorizing replaces the preceding grant.
4. In the chat ask for pending reports grouped by project and the next action for each. Compare the list with the dashboard. A successful OAuth redirect alone does not demonstrate a working tool call. Revoke the grant on the manager page and remove the connector in the assistant when finished.

## Clients

- [Claude Desktop](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) supports custom remote connectors. Select OAuth and automatic client registration.
- [ChatGPT plugins](https://learn.chatgpt.com/docs/plugins) can add a custom MCP server when enabled. Check the intended workspace on desktop and web. Select dynamic registration, and review the permissions before use. A workspace may restrict write actions. The server advertises issuer identification for the [OpenAI OAuth callback](https://developers.openai.com/plugins/build/auth).
- [Gemini Apps](https://support.google.com/gemini/answer/17209137) provides custom apps under Connected Apps on the web for eligible accounts and regions. Only production callbacks on Google's documented redirect host are accepted. The service does not claim support for all Google products.
- For [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md), use `mcpServers` with an `httpUrl` matching the copied endpoint, keep trust disabled and use `/mcp auth zooberiah-qa`. A loopback address proves only that the callback is local. Verify the authorization was initiated on your own machine by your CLI. Never follow a third-party link asking you to authorize a local callback.

## Tool permissions

| Tool | Use |
| --- | --- |
| `qa_list_projects` | List project aliases, availability, unread and pending counts, and links. |
| `qa_list_tickets` | Filter tickets across projects by folio, status, activity, read flag or impact. Include the project with each folio. Follow `nextOffset` for more results. Report missing data when `partial` is true. |
| `qa_list_implementation` | Read the implementation inbox across active projects. Filter by project, assignment to the connected manager, unassigned work or priority. This uses the existing read permission. |
| `qa_get_work_context` | Read the technical progress of one task using its exact project alias and folio. See [the handoff](#read-a-work-handoff) below. |
| `qa_mark_read` | With management permission, set a personal read marker for the current revision only. |
| `qa_prepare_status` | With management permission, generate a review link for work in progress, a blocker or verification. The link has no authority by itself and stores no proposal. |
| `qa_start_execution` | With separate execution consent, register work on an eligible assignment for this assistant. Returns the run identifier and current sequence. |
| `qa_report_execution` | With the same consent and originating connection, report progress, test totals, a blocker or a request for human review. |

Tool results exclude customer text, internal notes, assignment names, images, identities, authentication material and arbitrary links. An administrator reviews the current report, state and revision on the QA origin before confirming a change. Blocking requires a reason. A confirmation is an ordinary human board update with normal opt-in notification rules. An assistant cannot ask the client questions, send messages, close or approve work, use customer credentials, deploy a change or publish a delivery. Keep the [Logs of Change](logs-of-change.md) review independent.

## Read a work handoff

With `qa.read`, ask the assistant to call `qa_get_work_context` with `{"project":"taller","id":"QA-001"}` using the pair from `qa_list_tickets` in place of these synthetic values. Ask for the next step and the link to **Mi trabajo**. For a specific work plan also include both version numbers as described below.

The response includes the QA status and revision, work version, implementation eligibility, priority, due date, technical state, known Issue and PR numbers, check times and a suggested next step. A reference's `repositorySlot` is its one-based position in the project's current repository list. Verify the destination in QA before using a number. Repository names, external URLs, assignee names and free-form text stay out of the response.

The tool reads a single project's stored metadata. It does not poll GitHub, mark a notification as read or change a task. A merged PR alone does not prove deployment. A null `deployment` means QA has no recorded deployment for this task. When available, `environment`, `state` and `checkedAt` describe what GitHub reported. Check the actual site separately and leave acceptance to the client.

## Prioritize the implementation inbox

In [Mi trabajo](work.md), choose **Para implementar**. The default order is internal priority, earliest due date, most recent activity, project and folio. This view includes new and in-progress tasks from active projects. Pending questions, uncertain Issue publication, open or merged pull requests, blocked work, verification, client review and completed work stay out of the implementation queue. Review them separately in **Pendientes** or **Finalizados**.

**Pedir un plan a mi IA** prepares a read-only query. Choose **Mis tareas**, **Sin asignar** or **Todo el equipo** and review the query before copying. This is an explicit scope across projects, independent of dashboard filters. The query contains no ticket content or assignment alias. The assistant must obtain an authorized objective and acceptance criteria from a person.

- Call `qa_list_implementation` with optional `project`, `assignment` (`mine`, `unassigned` or `all`), `priority` (`high`, `medium`, `low` or `none`), `offset` and `limit`. With no arguments, all eligible tasks are considered. Follow `nextOffset` until null and surface `partial` results. Large dashboard views can defer projects. Use the project filter to focus the assistant on the same project.
- Each row in `tasks` includes a direct editor link, repository slots, progress and version numbers. Before editing, call `qa_get_work_context` with the exact `project`, `id`, `revision` and `workVersion`. The two version fields must be supplied together. A stale ticket or changed work plan requires a fresh review. Without both versions the original context lookup remains available for status inquiries.
- Stop if the task is unavailable, `implementationReady` is false, the intended repository changed or the shared objective is unclear. The assistant may propose a plan and tests but the inbox never provides authority to change the board, claim work, open a pull request, message a client or start a deployment.

## Find tasks assigned to the connected assistant

Ask the assistant to call `qa_list_implementation` with `{"assistant":"current"}`. QA derives the provider from its active OAuth grant. This selects tasks for that provider across the manager's available projects. To see only the manager's own work include `"assignment":"mine"`. Without the provider filter, the existing team view includes all eligible tasks. An explicit `assistant` filter accepts `Claude`, `ChatGPT`, `Gemini`, `Gemini CLI` or `unassigned`. The human and assistant filters are independent.

Assigned tasks also include the provider and `assistantMode` in the list and `qa_get_work_context`. For `investigate` or `review`, return findings and tests without changing files. For `implement`, confirm the approved brief, destination and current task versions with the team before making local changes. If the assignment has changed, stop and refresh. An assignment is a filter on existing access. It does not grant additional access, link accounts, start a model, send the brief or change the ticket automatically.

## Record and supervise an execution

The execution center in **Mi trabajo** tracks progress reported by a connected assistant. A person starts the work with that assistant in an authorized workspace. QA never launches a model or shell, grants repository access, sends a message or starts a deployment through these tools. Test counts are self-reported. Check the tests and GitHub evidence before advancing the ticket or its delivery.

1. Save an assistant and task type on an eligible ticket. Confirm the brief with that assistant, then compare its `qa_get_work_context` response to the current plan. Verify the provider, task type, ticket revision, work version and availability. The optional `execution` in the context and inbox contains status, identifiers, timestamps and counts. The human timeline, actor, connection and summary are excluded.
2. When work actually starts, call `qa_start_execution` with the exact `project`, `id`, `revision` and `workVersion`. A repeated start by that connection while active returns the current run. A different manager using the same provider cannot take over. Renewing the access token within the grant keeps the run accessible. Reconnecting replaces the grant and requires a new plan for further work.
3. Call `qa_report_execution` with the same target plus the returned `executionId` and latest `sequence`. Supply `status` and the current totals for `passed`, `failed` and `skipped` as integers from 0 through 100,000. Use zero when no tests have run. Send totals for the current result, never increments. For the optional `summary`, choose `reproduced`, `cause_found`, `changes_prepared`, `tests_run`, `test_failure`, `needs_context`, `needs_access` or `needs_review`. The code `tests_run` requires at least one pass or failure and `test_failure` requires a failure. The board shows a translated phrase. Free-form text, code, logs and personal details are rejected.
4. Use `running` or `testing` while active. Use `blocked` to request help or `review` for human review. Both end that attempt. Review requires zero failed tests and, for `implement`, at least one passed test. The QA ticket, client approval and release remain unchanged.
5. A manager can cancel an active attempt in the execution center. Cancellation prevents further progress reports for that run. Stop any work outside QA separately. To try again after cancellation, a blocker or a review, confirm the next action and save the plan. A changed revision or work version makes the previous run stale. Start only after checking the new assignment. The dashboard shows the latest attempt with up to eight recent events. Audit events expire with the project window.

For example, on a synthetic assignment an assistant might call `qa_start_execution` with `{"project":"taller","id":"QA-001","revision":2,"workVersion":4}`. If the first test run has a failure, report `status` as `testing`, `passed` as 6, `failed` as 1, `skipped` as 0 and `summary` as `test_failure` with the exact target and run values above. If the next run passes all seven, submit 7, 0 and 0 with the new sequence and request review. Retry a lost response only with the identical last payload. On a conflict, read the context again and coordinate with the team before resuming.

## Prepare an implementation task

1. In **Para implementar**, choose **Preparar tarea** on an eligible row. Alternatively, open the task editor, save any pending edits, expand **Instrucciones para IA** and choose **Preparar implementación**. Resolve an uncertain Issue publication before preparing the task.
2. Choose the repository for this change. Names are visible only to the operator. The draft refers to each configured repository by its one-based position, including the Issue and PR when available. If references belong to different repositories, confirm the intended working copy separately with the developer.
3. Write a shareable objective and acceptance criteria in your own words. You can add reproduction steps, repository-relative paths and tests. Never paste the private report, names, contact details, credentials, logs, internal notes or screenshots. Local checks can reject common unsafe patterns but cannot identify every sensitive detail.
4. Choose **Vista previa**, review the exact instructions and check consent. **Editar texto** clears consent. **Copiar tarea** copies the reviewed text to the clipboard or selects it for manual copying. Paste it only into an authorized coding assistant with access to the intended workspace. Closing the editor discards the local draft. It never submits this text to QA, GitHub or a model.
5. The instructions ask the assistant to read `qa_get_work_context` for the project and folio and check the revision and links before making local edits. Stop and review in QA if the context is stale, unavailable or inconsistent. The prompt requests tests and a summary of local changes. It grants no repository access, release permissions or permission to send messages.

## Operations

The testing handler exposes protected-resource metadata at `/.well-known/oauth-protected-resource/team-tools` and root, issuer metadata at `/.well-known/oauth-authorization-server`, and DCR, consent and exchange under `/oauth`. Only pre-approved redirect forms are registered and the exact URI must match. It uses S256 PKCE, one-use codes (up to two minutes), opaque access tokens (up to thirty minutes) and rotating refresh tokens for offline grants (up to seven days). Membership and the current per-assistant authorization remain authoritative. Logging out ends a browser session. Disconnect the assistant to end an offline authorization immediately.

The existing testing table stores expiring client registration and grant state. Access, code and refresh references use digests. Never enable payload logging. Read markers share the project retention deadline. Every mark checks the project revision, session, registry, membership and connection where applicable. Revoking or replacing the management grant invalidates prior connector access. Each execution write commits the board and a unique audit event together, checking board version, window, registry, access and membership. A connector also requires the current authorization version, explicit execution consent and `qa.manage` on the active token. Progress tracking adds no IAM permission, external service credential or background job.

Run `npm test`, `npm run build`, `node test/team-browser.mjs`, `node test/work-browser.mjs`, `node test/executions-browser.mjs` and `node test/assistants-browser.mjs`. Repeat the browser trials with `--webkit`. Use synthetic accounts and intercepted callbacks. Check denial, code replay, wrong audience, session expiry, conflicts and revocation. In hosted acceptance use an isolated manager and synthetic task, restore each read marker, cancel any active test run, revoke test authorizations and confirm the unchanged ticket. Revoke grants before rollback to prevent their reuse if the feature returns before expiration.
