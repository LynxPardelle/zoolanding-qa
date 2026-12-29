# Cross-project QA overview

## Daily review in TEST

Open `/projects` on the testing portal, or use **Todos los proyectos** on a project board. Sign in with your existing [manager account](administration.md). The optional `project` query parameter identifies the entry site. It never grants access.

1. Use the indicators to open matching tasks. They count the entire accessible registry, including paused sites. One ticket can be pending, unassigned and blocked at the same time. **Por responder** means that the team asked the reviewer a question. **Por aprobar** means the team submitted a verified revision to the reviewer. **Con ajustes** shows work returned by a client until the next proposal. Completed work and client approvals are separate filters, so earlier technical closures stay distinct.
2. **Proyectos** shows the newest [round](rounds.md), its approval progress, pending tasks across all rounds, client access counts and the fixed project deadline. Filter by site name, domain, active, paused, due within seven days, expired or unavailable. **Sin datos** means that the project could not be summarized. Its tasks are omitted from totals. Use **Actualizar** to retry.
3. Choose **Tablero**, **Clientes** or **Configuración** on the relevant row to open that site's controls. **+ Agregar sitio** opens the existing enrollment form. Opening a section never changes settings, renews access or sends an invitation. Saving requires the usual explicit action and permission checks.
4. **Tareas** searches by folio, domain or project name. Combine project, state and impact filters. Sort by priority or update time. The default order puts actionable adjustments, blockers and new work first, before requests waiting on the client. Each page shows up to 12 rows. A folio can repeat across sites. Its link carries both the registered project and the ticket number and opens the authorized task.
5. **Actualizar** fetches a new snapshot and retains the current filters. **Limpiar filtros** clears them. The timestamps use Central Time. Statements about live client access always depend on the individual project and membership checks. Paused sites remain available to operators. An expired project exposes neither reports nor rounds.

## Technical contract

The testing-only page loads its own scripts and styles. It requests `GET /api/overview?project=<registered-id>` once per load or explicit refresh. Only the testing root operator with an active `manageLandings` grant may read it. Project operators, reporters and invitations cannot query other boards. The API verifies the session, grant, registry revision and any permanent identity again after aggregation. It enforces a limit of 12 requests per manager per minute across sessions.

Only registered project keys are read. No table scan or new AWS permission is required. Up to four projects are queried concurrently. The existing limit is 100 sites with up to 100 tickets each. Project results are independent reads. A project with a missing or inconsistent window or invalid board is marked unavailable. The permanent deadline marker suppresses expired data even before asynchronous deletion.

The response contains the project label and domain, enabled flag, page and client counts, latest round summary, deadline and minimal ticket metadata. It excludes report text, internal notes, evidence, screenshots, answers, client aliases, assignment names, invitation details and mail settings. The summary stays in the signed-in page. The portal loads the individual authorized board to inspect or change a task. No report data is stored in browser storage or URL parameters.

## Validation and rollback

Run `npm test`, `npm run build`, `node test/overview-browser.mjs` and `node test/queue-browser.mjs`. Repeat the browser checks with `--webkit`. Test desktop and mobile, duplicate ticket IDs, partial and failed reads, authorization loss, filters, direct links and logout. Check anonymous rejection of the API after deployment. The large synthetic fixture validates serialization and concurrency in memory. Monitor latency and capacity in AWS as the registry grows.

Use the existing [promotion and rollback process](operations.md). This read-only addition creates no schema migration, subscription or QA event. A rollback to the preceding rounds-compatible build removes the overview and keeps the underlying boards intact.
