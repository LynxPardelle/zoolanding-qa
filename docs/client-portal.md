# Client project portal in TEST

## Give a client access

1. Sign in as a [manager](administration.md). Open the correct project and choose **Clientes**. Verify that the site, project window and client grant are active. Use the alias that owns the client's existing reports. A new alias has a separate history.
2. Choose **Vincular correo**. Verify the recipient through a trusted channel. Enter the address twice, confirm permission to read that alias's history, respond and decide on proposed changes, then choose **Confirmar vínculo**. Anyone with access to that mailbox can exercise these permissions.
3. Repeat for the same address in each authorized project. Use the exact spelling before the @ sign. The domain is case-insensitive. One mailbox maps to at most one current alias per project and each alias has at most one mailbox. Invitations, alert subscriptions and similar alias names never create links.
4. Choose **Invitar al portal**, enter the linked address again and choose **Confirmar envío al portal**. Wait ten minutes before retrying an uncertain delivery. The invitation points to the public sign-in page and does not grant access by itself. Alternatively choose **Copiar enlace del portal** and share the public TEST path `/portal` only. There is no personal identifier, password, ticket number or token in this URL. Linking sends no mail and does not change notification preferences.

## Review

Enter the linked email, choose **Enviar código** and enter the eight digits in the requesting browser within ten minutes. Request a separate code on another device. Codes are single use with up to five attempts. The neutral response does not confirm enrollment or delivery. If nothing arrives, check spam, the exact address, project status and grant expiration with the team. Avoid repeated requests.

**Mis proyectos** shows enabled projects with valid grants. **Por responder** and **Por aprobar** go directly to the corresponding report within a project. Check the domain as report numbers repeat across projects. Use **Ver reportes** for history, the original request, available screenshots and the conversation. Inspect the change in TEST, approve it or describe the adjustments needed. The [round and approval rules](rounds.md) apply to every action. A decision changes the QA record only. The partial-results warning means the visible counts may be incomplete. Choose **Actualizar** to retry.

## Review on the page

If you subscribed to [project alerts](follow-up.md) with your linked mailbox, choose **Revisar cambio** in the approval email. Sign in if prompted. The portal opens the matching report over its TEST page when available, or the report itself for applications and unmapped pages. Inspect the result and select **Aprobar cambio** or **Pedir ajustes**, then confirm. Opening the email link never submits a decision. If the review has changed or ended, check the current status in **Mis proyectos**.

The portal removes the project alias, ticket number and revision from the URL fragment before checking the session. It can keep this reference in memory during the first sign-in in that tab. Reloading, changing the email or switching sessions discards it. Both the current project list and the latest authorized detail must match before the portal opens an approval. No ticket reference or credential is sent to the preview.

Choose **Ver reportes** and **Ver en la página**. Pick a page with reports. Tap a marker to open the discussion over the live TEST preview. Nearby points share one control. Read the status, reply to an open question or approve a verified change after inspecting it. Request adjustments instead if the result needs work. **Lista de reportes** includes unmarked reports. If a component disappears or the preview cannot connect, use the list. The saved position is relative to the component or document and can shift with layout changes.

The portal draws the markers. The embedded TEST preview sends public element bounds to the exact portal parent. The portal checks the frame, origin, project and page and can ask the landing to scroll to a point. Only the private portal displays ticket details or makes authenticated decisions. The preview requires the matching ZooLandingPage TEST bridge. Other pages keep the existing review flow.

## Optional immediate alerts

In **Mis proyectos**, choose **Ver reportes** for the intended project. Expand **Avisos inmediatos por correo**. Enter the address you used to sign in, check the consent box and choose **Activar avisos inmediatos**. This replaces the destination previously selected for your own alerts in that project. The portal never displays the saved address. Activation itself sends no email.

These [alerts](follow-up.md) cover new report receipts, status changes, questions and requests for approval. Use **Desactivar avisos inmediatos** in the same project to stop them. Your daily reminders stay unchanged. If the portal cannot confirm a preference change, choose **Actualizar** and check the current setting. If it reports an unconfirmed email delivery, review the reports directly in the portal.

## Optional daily reminders

In **Ver reportes**, expand **Recordatorios por correo**, confirm the signed-in email address and choose **Activar recordatorios**. Use **Desactivar recordatorios** in the same project to stop. This is separate from immediate notifications. [Scheduling and safeguards](portal-reminders.md) cover the delivery window, consent and TEST rollback.

## Create a report with the current session

1. In **Mis proyectos** or the project details, choose **Nuevo reporte**. Confirm the domain, then select a registered page. In a paused or closed round the portal shows a message until the team resumes intake or opens a new round.
2. Choose **Señalar en la página** to open the TEST site in a new tab. In the landing choose **Solicitar cambio**, then **Señalar en la página**. Tap the element, check the marker and choose **Confirmar y abrir reporte**. Keep all tabs in the same browser profile. Alternatively, **Escribir reporte** opens the form directly with the selected page and a list of elements. This also works without opening a new tab.
3. Review the page, element, viewport and any marker. Changing the page or element discards the marker. Describe the change and optionally [attach a screenshot](follow-up.md). Choose **Revisar reporte** and then **Enviar reporte**. The server checks membership, the current round and the submission key. A retry of the same confirmation returns the original receipt.
4. Choose **Ver en mis proyectos** to open the saved report. The original portal tab can refresh its list automatically when the browser supports cross-tab messages. Use **Actualizar** if needed. The return link carries only public aliases in its fragment and only opens a report already visible to this authenticated client.

The landing gets a public page path, the draft domain and the QA flag. It never receives a portal credential or an email address. On return, the QA site resolves the session using a same-origin request. When two reporter sessions are open for the same project, choose **Continuar con mi portal** or **Usar acceso del proyecto** explicitly. The latter uses a separate [invitation or project code](invitations.md). A portal report uses the same reporter identity, grant checks and board transaction as other reports without minting a standalone login. The portal sign-in remains separate from manager sessions.

Sign out with **Salir**. Each device session lasts up to 30 minutes, subject to project and membership deadlines. When the session expires, sign in again at **Mis proyectos** and return to the selection tab. Sign out and verify the address again to pick up newly linked projects. A portal form signs out of the portal. Separate project or manager sessions remain independent. Sign out of each on shared devices.

## Operations and withdrawal

- Use **Desvincular correo** even when a site is paused. It removes portal access to that project on the next request, preserves the reports and leaves other projects and standalone access intact. Use **Revocar** to withdraw the underlying grant. **Renovar** issues a new grant and requires linking again. Existing sessions cannot inherit a replacement link. A pause hides the project until it is re-enabled. The original grant limits and fixed testing window still apply.
- TEST requires a working dedicated [SES sender](invitations.md), invitations enabled and the private registry switch `clientPortal`. Use a version-checked registry change and a redacted audit event. Disable that switch and increment the registry version to suspend portal operations. Keep compatible roster readers and cleanup logic deployed while any binding remains. Before restoring a build that predates portal bindings, remove the links with the compatible version and verify that the rosters can still be read. Keep all real credentials, addresses and deployment values out of repositories and diagnostics.
- The roster retains a random binding reference. The time-limited directory uses a deterministic address digest, which is sensitive and must stay private. Reverse records, code verifiers and sessions have logical expiry plus asynchronous TTL cleanup. The portal neither stores mailbox text in its directory nor exports it to managers. SES processes the destination. Existing optional notifications have their own consent and retention policy.
- The server checks the current directory against the login snapshot and rechecks project, grant, ownership, role and timing. A separate secure HTTP-only cookie scopes portal calls. Writes require same-origin requests, CSRF, current revisions and transaction conditions. The directory version prevents relinking during a commit. The overview omits ticket content. Details and screenshots require the original owner. No model, publication, release or change-log permissions are granted.
- For acceptance run `npm test`, `npm run build`, `node test/admin-browser.mjs` and `node test/portal-browser.mjs`, plus `node test/portal-report-browser.mjs`. Run the browser tests again with `--webkit` where installed. Use two synthetic projects with identical report numbers and a second reporter. Check partial failures, an expired or withdrawn grant, concurrent revisions and sign-out. Use the SES simulator for transport checks. Simulator acceptance alone cannot establish inbox receipt.
