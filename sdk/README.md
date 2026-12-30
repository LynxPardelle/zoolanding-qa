# ZooBeriah QA web integration

Use this dependency-free module in a trusted application bundle. The private package is installable from the checked-out folder with `npm install --save /path/to/zoolanding-qa/sdk`. For standalone repositories vendor the unmodified `index.mjs` and `index.d.mts` pair at the same reviewed version. Keep both files together when updating. No npm registry publication or hosted third-party script is necessary.

## Register an application in TEST

1. Choose a stable, unique project alias of lowercase letters, digits and hyphens, starting with a letter. Reserve the existing root and site aliases. The QA administrator controls recipients and permissions. Do not provision the QA account from an application identity.
2. Define a reviewed static `pages.json` in the host. Use up to 25 literal paths and up to 20 controls each. Never include a user or object ID, query, login, account, billing, recovery, private document, real app state or data from fields. Use short captions and non-sensitive selectors. A URL path template containing parameters is ineligible.
3. Run `node scripts/application-catalog.mjs sample test.example.test "Sample" path/to/pages.json` from the QA checkout. Review the output. Under **Conectar aplicación** paste this JSON, verify the hostname and register it paused. Use **Configuración** to enable the project when the matching code is ready. Grant a synthetic client access and link the mailbox before inviting a real tester. The current TEST contract accepts HTTPS hosts starting with `test.`. The project alias, domain and routes are fixed once registered. Plan changes to existing catalogs as compatible migrations.
4. Verify direct reports, keyboard navigation, tap selection, return to the portal, a second identity, revocation, read status and evidence before sharing. Use the dashboard's pause switch to stop access and disable the host-side flag to remove the launcher.

Example public pages file

```json
[{"id":"home","path":"/","title":"Inicio","controls":[{"id":"help","type":"button","label":"Ayuda"}]}]
```

## Mount after routing

```js
import { mountQa } from '@zooberiah/qa';
const dispose = mountQa({
  enabled: isTesting,
  origin: 'https://test.example.test',
  portal: trustedQaOrigin,
  project: 'sample',
  pages: approvedPages,
});
```

Mark a stable element with `data-qa-target="help"`. Keep the same IDs and display labels in the host and the registry. Supported control types are `button`, `text`, `link` and `interaction-scope`. The screen can also be selected as a whole. On a single-page app call `dispose()` before leaving the page and mount again after navigation. Use exact stage and host checks before importing the module. Preserve existing support links outside that opt-in. Hosting applications must permit local module scripts and the launcher's styles.

With `?qa=send`, the launcher offers a keyboard list and point selection. `reportUrl(config, location, innerWidth, target)` provides the plain handoff for an existing control or returns null for an ineligible context. Only public project, screen and target aliases, width and optional normalized geometry reach the QA form. The portal checks the session, current project membership, round, control and explicit submission. No iframe, application session, email, UI strings, account details or record identifiers are sent. Screenshots are separate optional uploads in the private QA form. The in-page marker overlay remains limited to compatible public ZooLandingPage previews.
