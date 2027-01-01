# Planning across projects in TEST

Managers can open **Mi trabajo** from [the project list](overview.md), [team notifications](team.md) or a project board. Bookmark `/projects#work`. To open the editor for one ticket, use **Planificar y vincular GitHub** on the card. The link includes the project key and folio. Neither grants access.

## Daily workflow

1. Start with **Pendientes** or **Sin asignar**. Search by project, domain, page, component, folio, assignee or GitHub reference. Filter by project, priority, assignee or GitHub status. By default, the closest commitments appear first.
2. Choose **Editar** and **Asignarme**, or enter the team alias displayed at the top of the other manager's work list. Suggestions include the active directory and existing assignments. An alias is a label. It grants no account, membership or permissions and sends no invitation.
3. Set an optional due date and internal priority. Dates use the Central calendar (America/Chicago) across time zones. Priority is independent of client impact. Save, then use **Míos**, **Vencidos** or **Para hoy**. **Finalizados** shows completed work, including accepted changes.
4. Open the ticket to read the private request, update workflow status, ask questions or review evidence. Manager cards show the due date, priority and presence of GitHub links. Refresh an already open board after edits in another tab.

## Directory and personal alerts

In **Directorio**, choose **Registrar mi alias** or **Agregar colaborador**. Use each person's exact **Mi trabajo** alias and a short display name. Only existing authorized managers can sign in and receive assignment alerts. Names and aliases are internal labels. They do not provision identities or limit project access. Pausing a person prevents new assignments and preserves earlier work. Use **Ver tareas** to redistribute their pending work. Load counts reflect the available projects and the Central calendar.

Assigning an open ticket from the work editor or project board creates one new assignment marker. **Ver avisos** isolates the recipient's current assignments. **Marcar como vista** records the receipt for that identity and assignment only. Reassignment replaces the old alert. Changes to dates, priority, GitHub state and client activity preserve assignment read state. This feed is separate from client and team revision marks.

To opt into personal mail, register your own alias and use **Avisos por correo**. Enter the eight-digit verification code in the same account. Permission expires after at most 30 days or when access ends. Disable it in the same panel. Project subscriptions remain separate. A committed assignment can generate one minimal mail for the verified recipient on an active site. Checks cover membership, delivery switches, alias, subscription, project, ticket and assignment. No automatic retry after an uncertain delivery. A mail outage cannot reverse a saved assignment.

## GitHub

- Under **Repositorios de GitHub**, register up to three distinct owner/repository pairs per project. A repository can be shared by multiple projects. Remove its links from that project before detaching it.
- In the editor, paste the canonical HTTPS link of an existing Issue and/or pull request on github.com. Each ticket supports one of each. These may be in different configured repositories.
- **Preparar Issue** opens the GitHub form with a generic title containing the folio. **Preparar PR** opens the repository comparison. Confirm visibility and permissions in GitHub and review all content before submitting. Keep client data, screenshots and internal notes out of public repositories. Return to the editor, paste the final links and save.
- **Consultar estado en GitHub** rechecks the saved references on demand. With automatic sync enabled, the scheduler checks batches of linked Issues and pull requests in active projects. Verified installations also receive signed webhook notifications. See [GitHub App setup and reconciliation](github-app.md).
- The board stores state and check times. A changed link invalidates the cached states. A lookup failure preserves the last successful result. No report text, attachment, QA authorization or client identifier is sent to GitHub.
- There are no GitHub write permissions. Neither a closed Issue nor a merged PR approves a report, publishes a release, deploys code or sends a message. Continue the existing review and release process.

## Access, verification and recovery

Only active TEST managers can use the aggregate and planning writes. Existing project operators still see the assignee. The client views receive no planning metadata. Writes check the registry, project window, grant, session and board version. The ticket revision and work version detect concurrent edits. On conflict, keep the draft, refresh and reconcile the newer data before saving. Work changes have a separate audit record and leave the customer revision, read markers, dates of client activity and approvals intact. Unavailable or deferred projects have a visible warning. Open a deferred project first to prioritize it in the next response.

Run `npm test`, `npm run build`, `node test/work-browser.mjs` and `node test/overview-browser.mjs`. Repeat browser runs with `--webkit` where installed. Verify manager and client isolation, duplicate folios, conflicts, invalid links and status refresh with synthetic data. On a release regression, stop edits and redeploy the last verified QA build through the protected environment workflow. Preserve board and registry data. Check compatibility before resuming writes.
