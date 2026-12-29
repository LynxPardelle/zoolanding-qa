# Testing a live landing page

The public [home](https://test.zoolandingpage.com.mx/?draftDomain=zooberiahsystems.com&qa=send) and [website filters](https://test.zoolandingpage.com.mx/sitios-web?draftDomain=zooberiahsystems.com&qa=send) are hosted by ZooLandingPage TEST. They link to the testing portal. Use the testing stack’s ApiOrigin output and the path `/board?project=zooberiah` for the operator. A URL never grants access. Use a separate code per person and send it privately, separate from the landing link. Keep the operator code on trusted devices only. Do not use this pilot for regulated data, personal information, file uploads or confidential material.

## Release

Promote the QA implementation with pull requests through development then testing. Provision the dedicated stack as described in [operations](operations.md), supplying TestingZone and TestingPortalHost for the delegated public zone in testing. Set the protected testing environment variable QA_TEST_ORIGIN to the ApiOrigin stack output. The template creates an ACM DNS validated certificate, a regional HTTPS API mapping and a Route 53 alias specifically for the test portal. Execute the deployment workflow on testing. The testing gateway's default hostname is disabled. Confirm health, headers, no anonymous board access and the workflow digest. Activate the independent public SSR TEST release only after verifying its candidate manifest and rollback ID. Never set either private admin approval. Unregistered sites and the production build must not expose the launcher.

## Private accounts

Use the [manager overview](overview.md) to search projects and review pending work. Use [browser administration](administration.md) for site enrollment and client access, including renewal, pause and revocation. Use the permanent administrator recovery procedure there for named accounts. Temporary operator provisioning remains separate. Neither client administration nor code entry needs Windows. Renewing an existing alias retains its history. Older codes in a local vault become invalid when a client is renewed online.

## Legacy local provisioning

These commands are for legacy accounts outside the managed roster. Do not use this procedure to create or rotate dashboard clients.

Use Node 24, installed dependencies, PowerShell 7 and a trusted Windows profile with an approved AWS identity scoped to the testing pool, table and CloudFormation outputs. Run the commands from this repository. Each alias is a local non-personal label, separate from the server login.

```powershell
node --use-system-ca scripts/testing-access.mjs issue cliente-02 reporter
node --use-system-ca scripts/testing-access.mjs issue equipo-02 operator
node --use-system-ca scripts/testing-access.mjs verify cliente-02
```

The [provisioner](../scripts/testing-access.mjs) creates separate random Cognito credentials and a versioned grant for one project. Messaging is suppressed. The reusable code contains a random username suffix and 128 independent random bits for the password. Possession grants access until expiry or revocation. It is a single factor. Never put a code in source, a URL, a report, chat history, logs or a screenshot. The application accepts a paste in the private login form. The server continues to check the project, role and grant at every operation.

Open [Abrir-accesos.cmd](../Abrir-accesos.cmd) in the original Windows profile. The local store uses Windows DPAPI CurrentUser outside the repository. The clipboard clears after a minute if unchanged. Disable clipboard history and device sync and avoid untrusted software. The local tool is not needed to use a previously issued code on another device. An existing alias cannot be overwritten.

For a lost code or withdrawal, revoke its membership immediately. Revoke before expiry when possible. The command removes that identity and its local encrypted record. If the local vault is unavailable, disable the corresponding testing membership and disable the Cognito user through the authorized administrative account. Never rely solely on a pool password change. Rotating a grant version invalidates existing sessions. A newly issued identity cannot see the prior identity's requests. Operators retain project history during the active round.

```powershell
node --use-system-ca scripts/testing-access.mjs revoke cliente-02
```

Codes last up to seven days by default and sessions last up to 30 minutes. The first report or the opening of the [first named round](rounds.md), whichever comes first, starts a fixed 30-day window for the project. The API stops serving its records at expiry. DynamoDB TTL purges records asynchronously. Point-in-time recovery can retain prior states under the stack recovery policy. A content-free deadline marker prevents accidental reuse of an expired namespace. Delete expired Cognito identities and their local records after the round. [Email invitations](invitations.md) require explicit manager confirmation and a separately enabled TEST sender. AI synchronization and release publication remain disabled. The pilot is limited to 100 tickets and a serialized board below 330,000 bytes.

## Verification

For Safari compatibility use the matching Playwright WebKit build (`node node_modules/playwright-core/cli.js install webkit`), then run `node test/testing-browser.mjs --webkit` and `node test/admin-browser.mjs --webkit`, then check `node test/account-browser.mjs --webkit` and `node test/discovery-browser.mjs --webkit`. Check Chrome with the same commands without the flag. The portal's relative POST requests must include its exact Origin and omit Referer. Reject requests with a missing or null origin. Browser engine emulation complements a physical device check.

Exercise both landing routes with and without opt-in at desktop and mobile widths, then try the report and board from different browser profiles. Check that the selected element is correct, the form is not submitted by the launcher, no referrer or extra query data reaches the portal, a second reporter cannot read the first reporter's task and a revoked account cannot refresh a session. Restarting a local preview must never be required. Restore the previous TEST SSR release through a fresh review and execute pair to remove the launcher. Revoke testing memberships separately to close access to the portal.
