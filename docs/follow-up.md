# Screenshots and email follow-up in TEST

## Send a report

1. Enter the [private review](invitations.md) and use the visual picker or the list. Select a screenshot only if it adds useful context. The current location marker is independent of the image.
2. In the report, choose **Adjuntar imagen** or paste a screenshot. In supporting browsers you can share the landing tab for a single frame. Select only the tab being reviewed. The browser asks for permission. A screen, application window or unidentified surface is rejected. Audio is never requested. On mobile, take a screenshot with the device and attach it.
3. Mark the image with **Flecha** or **Rectángulo**. Use **Ocultar datos** to cover private content with an opaque area. Drag or mark the two endpoints separately. Keyboard users can use the arrow keys and Enter. Undo or remove before sending. Inspect the final preview at full size. Do not include private information, credentials, documents, unrelated tabs or people.
4. Review and send the report. Screenshots are optional. Only the flattened version is sent, once, together with the confirmed report. After saving, open **Ver captura** from your history or from the authorized operator's ticket detail. The preview can be enlarged. There is no public image URL.

One still image is supported per new report. Accepted source formats are JPEG, PNG and WebP up to 12 MiB, 20 megapixels and 10,000 pixels per side. The editor reduces the longest side to at most 1,600 pixels and fits the result in 240 KiB. Annotations are permanent after sending. The original file, undo history and display stream stay on the device. Refreshing or signing out can discard an unsent image.

The API validates the bounded baseline JPEG profile from canvas and removes application markers and comments. The image is a separate binary DynamoDB item committed with the ticket, receipt and event. The board holds only the attachment indicator. A fresh authenticated and CSRF-protected request returns bytes to the ticket owner or an authorized project operator. Project scope, current membership, owner and the fixed project deadline must match. The image expires with the ticket. Physical removal and backup retention follow the [testing policy](testing.md).

## Activate email for one site

- Administrators choose the project in the board and open **Avisos por correo**. The team has one shared destination per project. Choose a monitored team mailbox. Any authorized manager can replace it after verification or disable it. Only a manager can manage team settings.
- Each client may independently open **Avisos por correo** in their own project. Invitations and notification settings are separate. Neither an invitation nor the act of submitting a report enrolls an address.
- Review the mailbox, select **Enviar código** and enter the eight digits from the message in the same account and project. Select **Verificar y activar**. The code lasts up to ten minutes and permits five attempts. Requesting another replaces the pending code. The prior active destination remains until replacement is confirmed.
- Use **Desactivar avisos** and confirm to remove both the subscription and any pending change. A pending first request can also be cancelled. Subscriptions last up to 30 days, limited by access and the review window. After account rotation, expiry or renewal, recheck the setting. A suspended site sends no notifications.

| Event | Client with verified subscription | Verified team mailbox |
| --- | --- | --- |
| New client report | Receipt | New report |
| Operator asks a question | Request for an answer | — |
| Client replies | — | Response available |
| Operator changes status, including technical closure or reopening | New status | — |
| Operator requests approval | Prompt to [review the change](rounds.md) | — |
| Client approves or requests adjustments | — | Decision and link to the report |
| Manager changes round phase | — | — |
| Internal note, assignment, evidence, import or duplicate retry | — | — |

An event message uses only the site, ticket number, event label, public status and a link to the authenticated view. Approval links can also identify the requested revision. The message contains no image, report text, private correspondence, membership code or credential. If the session has expired, sign in normally.

A new request for approval uses the existing status alert once. The sender rechecks the saved owner, pending revision, subscription and grant. When the verified mailbox has a current [portal link](client-portal.md) for that same project and reporter, **Revisar cambio** opens the portal at the requested review. Other verified subscribers keep the normal report link. A portal invitation or an opt-in to daily reminders alone does not activate these alerts.

The private address is stored separately from the board, scoped by membership version. It is never returned by the API or included in the event log. DynamoDB retention and backup rules apply to these records as well. SES and mailbox providers process delivery data. The verification code is stored only as a salted digest. Requests, attempts and notification traffic are limited.

Delivery is best effort after a successful commit, with one SES attempt per eligible recipient. No retry job runs after a failure or an ambiguous outcome. An unconfirmed send is flagged in the recipient's settings when the failure can be recorded. Confirmation from SES does not guarantee inbox arrival. The portal remains authoritative. Verify mailbox ownership, bounce handling and retention before widening the pilot.

## Deployment and rollback

The testing manager, invitation sender and scoped SES permission are prerequisites. The separate private registry switch `followup` defaults to off. Enable it only on the verified testing stack with a conditional registry version change and a content-free audit entry. The existing `invitations` switch must also be on for email. No additional bucket, worker, IAM role or production change is required. Use a synthetic project and the SES mailbox simulator for smoke checks.

Disable the switch to stop sending and hide image submission and retrieval. This does not erase existing images or subscriptions. Remove test subscriptions before retiring their grants. Re-enable only after checking any previously confirmed subscriptions still in scope. Preserve the data table and the original round deadline during a code rollback.
