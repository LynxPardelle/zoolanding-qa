# Team notifications in TEST

## Daily review

Open **Notificaciones** from a project board or [Todos los proyectos](overview.md). Managers can bookmark `/projects#notifications`. The optional `project` query identifies the entry site. It never grants access to another project. Use **Conectar asistentes** to review external integrations.

1. Choose **Sin leer** to see the latest unseen revision of each accessible report. The counts reflect the project, search and activity filters. At most 12 reports appear per page.
2. Use **Filtros y orden** on small screens. Search by folio, project or domain. **Respuestas, ajustes y aprobaciones** isolates recent client responses, returned changes and approvals. A new report has its own filter. Sort by date, unread first or highest impact.
3. Choose **Abrir reporte** to inspect the full ticket on its project board. Identical folios on different projects open separate tickets. Viewing the board leaves the notification unchanged.
4. Choose **Marcar como leída** when you have reviewed an item. Use **Marcar como no leída** to bring it back. Read state follows your manager identity and the current ticket revision across devices. It does not change anyone else's notifications, task state or client access.
5. Choose **Actualizar** to retrieve changes, including marks from another device or a connected assistant. If a report changed during a write, review the refreshed list before retrying. A failed write leaves the local mark unchanged. A partial result identifies how many projects were omitted.

This feed shows the last activity per report. Later work supersedes earlier activity. The [task queue](overview.md) retains broader filters such as unresolved adjustments. The [client inbox](inbox.md) has separate access and read state. No email is sent by reading, opening or filtering team notifications.

## Scope and verification

The page requests `GET /api/team?project=<entry>` using the current testing manager session. It includes authorized paused sites and omits expired reports. Task metadata includes the project, folio, impact, assigned flag, round, latest activity, time in Central Time, revision and read flag. Report text, private notes, images, names of assignees and customer conversations stay off this page. Filter values are held in memory.

The mark action posts `project`, `id`, `revision` and `read` to `/api/team-read` with the session's CSRF header. It targets the project on the row, even when the entry site differs. The server checks the active manager grant and board revision. A new grant starts fresh. Marks expire with the board.

Run `node test/team-browser.mjs` and repeat with `--webkit`. Also run the [overview tests](overview.md#validation-and-rollback). The isolated browser fixture covers desktop and mobile, duplicate folios, partial results, filtering, retries, revision conflicts, authorization loss and logout. For hosted verification use a synthetic manager and a rehearsal project. Verify a mark from a second session and restore its prior value before signing out.
