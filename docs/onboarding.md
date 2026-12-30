# Add a site or application

For an independent application in TEST use the [web package and application catalog](../sdk/README.md). The testing registry is authoritative. Use the original static adapter below only for its existing integration path.

For an existing ZooLandingPage TEST site, follow [dashboard administration](administration.md). Adding routes and clients there needs no code deployment. The steps below cover independent integrations and the initial static catalog.

1. Select an environment, organization, public project alias, supported languages, and a small set of non-sensitive routes. Assign public page and control aliases in the project's own configuration. Never map account, authentication, payment or personal-data screens by default.
2. Add a row to the [project manifest](../config/projects.json) and run `npm test` and `npm run build` before deploying. Use public aliases only. The manifest is public, so never put a customer identifier or credential there. Use unique project aliases across tenants and a stable opaque tenant alias. List each enabled stage explicitly. Each page has a public path template such as `/tree/:id` and controls in the form `[alias, kind, label]`. The [server validator](../src/catalog.mjs) reserves `intake` and `page`. Retain aliases used by existing tickets when changing labels. Development enables both pilots. Before registry initialization, testing uses the reviewed root project. After initialization the testing registry is authoritative. Production stays disabled.
3. Onboard private QA accounts through the target Cognito pool with self-registration disabled. Independently grant reporter or operator access for that project in the QA membership table. No application's own session, QA query parameter, assistant subject or release role automatically grants access.
4. Use the [browser helper](../client/handoff.mjs) from the host application's own bundle after hydration. Supply the trusted QA HTTPS origin from deployment configuration and the router's approved alias. Provide a keyboard-accessible list of registered controls. Never gather their live text or form values. Re-evaluate on navigation and remove the link before private transitions.

```js
import { bindQaLink } from './client/handoff.mjs';

const config = {
  enabled: featureFlags.qa,
  project: 'example',
  portal: trustedQaOrigin,
  pages: { home: ['page', 'save'] }
};
bindQaLink(anchor, config, { page: 'home', target: 'save', width: window.innerWidth }, location.search);
```

Only `project`, `page`, `target` and `width` reach the destination. These are untrusted hints. The operator's catalog and authenticated membership determine eligibility. The portal resolves the labels, asks for a desired outcome and shows a confirmation before creating a ticket.

## Existing sources

- The ZooLandingPage pilot uses a local-only Angular adapter with the same four fields, a disjoint loopback origin and two reviewed page aliases. The generic helper above accepts HTTPS origins only.
- For mobile applications, use an equivalent URL builder and open the system browser. For an existing feedback form, keep the original receipt and use an authorized server adapter with a stable source reference. Never forward raw device traces, user graphs or household contents.
- For assistant-originated proposals, follow [the Solicitudes contract](solicitudes.md). Claude, ChatGPT and Gemini must each qualify their own OAuth callback and tool support with the source service. Adding a host to this QA project never authorizes it on another system.
- A private release draft is a separate [delivery operation](logs-of-change.md). No QA task, approval or assistant confirmation triggers a public release.

Test the opt-in link, the off state, registered and unknown controls, two reporters, revoked membership and a separate project. Verify both desktop and mobile, no activation of selected controls, no referrer or extra parameters and no access to other projects. Disable the feature flag and remove the mapping to roll back the host integration. Preserve original support channels through adoption.
