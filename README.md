# ZooLanding QA

Private change requests for websites and software. A reporter picks a catalogued element, reviews the proposed change and receives a ticket. An operator triages it on a private board. The code is public. Organizations, tickets, credentials, memberships, evidence and customer discussions stay out of the repository.

## Environments

| Branch | Environment | Purpose |
| --- | --- | --- |
| development | development | Isolated pilot with synthetic users |
| testing | testing | Acceptance testing after promotion |
| main | production | Approved releases only |

Start with the [development branch](https://github.com/LynxPardelle/zoolanding-qa/tree/development) for the implementation and pilot instructions. The initial main branch is a bootstrap only. Testing is a private, time-limited round for configured sites. Each promotion requires its own pull request. A code push does not automatically deploy.

The QA service owns the private backlog. Confirmed proposals from an authorized Solicitudes reviewer can become individual QA tasks. Only completed, verified work is eligible for a separate operator-reviewed draft in [Logs of Change](https://github.com/LynxPardelle/logs-of-change). QA has no authority to accept or publish deliveries.


## Development quick start

Use Node 24. Run `npm ci`, `npm test` and `npm run build`. The browser trial uses synthetic identities, isolated AWS development resources and a trusted local gateway. Read the operational boundary before launching it.

- [Review team notifications across projects](docs/team.md)
- [Plan work across projects and link GitHub Issues and pull requests](docs/work.md)
- [Connect manager assistants with OAuth and MCP](docs/assistants.md)
- [Supervise assigned implementations and reported tests](docs/work.md)
- [Review notifications and manage read state](docs/inbox.md)
- [Compare an original screenshot with the proposed change](docs/comparison.md)
- [Connect an independent application in TEST](sdk/README.md)
- [Review all projects and prioritize tasks in TEST](docs/overview.md)
- [Link a client mailbox, report changes and review projects in TEST](docs/client-portal.md)
- [Manage landing pages and client access in a browser](docs/administration.md)
- [Invite reviewers by email and pinpoint a change](docs/invitations.md)
- [Attach annotated screenshots and opt into follow-up emails](docs/follow-up.md)
- [Run QA rounds and request client approval](docs/rounds.md)
- [Private testing access](docs/testing.md)
- [Setup, limits, release checks and rollback](docs/operations.md)
- [Connect a website or application](docs/onboarding.md)
- [Bring in confirmed assistant proposals](docs/solicitudes.md)
- [Group client approvals and opt into automatic updates from Logs of Change](docs/logs-of-change.md)
