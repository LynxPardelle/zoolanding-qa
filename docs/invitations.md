# Invite a reviewer and locate a change in TEST

## Manager

1. [Register the landing](administration.md), check its pages and enable review. In **Clientes**, create one non-personal alias per reviewer or renew the intended existing identity. An alias retains its history, so use a fresh alias for a different person.
2. Choose **Invitar por correo** for that active client. Enter a single recipient address, select the starting page, check both and use **Confirmar envío**. The page is a starting point. The client can report on other registered pages of that same site. Creating a code alone sends nothing.
3. Provider acceptance does not prove inbox delivery. Verify the recipient independently. If sent in error, revoke the client immediately. A new successful invitation replaces the previous one and its sessions. A separately issued client code still works. Renewal or revocation invalidates both methods on the next request. A paused landing blocks client access while paused.

## Reviewer

Clients already signed in to the [client portal](client-portal.md) can also start a report there, point to a change in the same browser and return to the form with their portal session. A separate invitation is optional for those clients.

Open the original email in a trusted browser on the device to review and press **Entrar a la revisión**. Stay in that browser for the landing and the report. Entry replaces the current QA session in that browser. An email preview or ordinary GET does not use an entry. Anyone with the full link can use it. Never forward it, paste it into tickets, share screenshots of it or open it on a shared device. If a mail gateway removes the fragment, request another invitation or use the separate code.

Use **Solicitar cambio** and **Señalar en la página**. Scroll to a visible control or area and tap once. Check the selected position and open the report. Describe the desired change and confirm. The list of controls and whole-page feedback are also available. Changing the page or target discards the point. Use only synthetic, non-personal review content.

The reviewer and the team can see the point in the ticket. The team can open a marked preview from the board. A point is relative to the registered control when possible, otherwise to the page. The position can shift with layout changes, dynamic content and different viewport sizes. Compare at the reported width. The marker contains an identifier, two relative coordinates and the original reference dimensions. It contains no DOM, screenshot, field value, email address, client code or ticket text.

## Operating limits

- Up to five explicit entries per invitation, up to 24 hours, cut short by client expiry and the fixed project deadline. Each session lasts up to 30 minutes. Return to the original email to enter again. Opening the fifth session does not end it.
- The invitation page removes the private fragment before activation. The browser posts it only to the portal. DynamoDB stores a digest, scope, grant version, expiration and use count. The QA roster, responses, board and audit do not retain the recipient address or the private link. SES and the recipient's mail provider process the message and address. Avoid tracking and request-body logging.
- Only an authorized testing manager may initiate mail. Current per-minute limits are two attempts per client, four per manager and eight per site. A provider error leaves the previous invitation in place. If authorization changes during sending, a received link may be inactive. Check the current grant before retrying.

## Infrastructure owner

Deploy [the dedicated sender](../infra/testing-mail.yaml) separately in the QA testing region after the runtime exists. Bind the verified testing portal, its authoritative Route 53 zone and the testing Lambda execution role. Review the three DKIM CNAME records and the identity-scoped SendEmail permission with a fixed From address. This stack does not provision an inbox. Verify identity, signing status and absence of tracking. Use the SES mailbox simulator for technical checks. Check bounce handling and suppression before wider use.

Enable the private registry's boolean `invitations` only after deployment and verification. Use a conditional version increment with a content-free audit event. Disable it the same way to suspend sending, redemption and invited sessions. Revoke or renew grants before re-enabling to permanently retire outstanding links. The separate client code flow remains available. Never enable this feature on a production route.
