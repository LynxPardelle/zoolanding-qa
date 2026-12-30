# Portal notifications in TEST

The [client portal](client-portal.md) gives a signed-in client a **Notificaciones** tab in **Mis proyectos**. Its count is the number of unread reports across all currently available projects. **Actualizar** fetches the latest activity. The inbox displays one entry for the latest revision of each owned report in descending update order. The history, answers, images and decision controls are available inside each report.

## Client walkthrough

1. Open **Notificaciones**. Check the project name, domain and report number. Two projects can use the same number.
2. Select a **Proyecto** or choose **Todos los proyectos**. Use **Mostrar** to see all items, unread items, questions, approvals or read items. **Ver más notificaciones** shows the next twelve entries.
3. Select **Abrir reporte**. A matching revision is marked read after a successful open. A newer revision stays unread. **Marcar como leída** and **Marcar como no leída** adjust the current revision from the list or opened report. Reading a notification leaves the question or approval pending until you explicitly respond.
4. Choose **← Notificaciones** to return with your filters intact. If the report changed or a read-state update failed, refresh the inbox and check its current state. A partial-results warning means some projects could not be included in the count.

## Scope and checks

The read index is bound to the current linked identity, project, grant and revision. It expires with access or the board window. The server checks ownership, session, origin and CSRF before accepting a write. Another device using the same linked identity receives the saved state on the next refresh. Changing the linked identity starts a fresh index. This view does not enroll clients in [email reminders](portal-reminders.md) or send a message.

Use `node test/inbox-browser.mjs` and `node test/inbox-browser.mjs --webkit` with synthetic sessions. Include duplicate report numbers across projects, pages of results, stale revisions, access withdrawal, partial results, blocked writes, an empty inbox and sign-out. Verify that a reply draft survives a read-state change and that neither local storage nor session storage contains inbox data.
