# Planning across projects in TEST

Managers can open **Mi trabajo** from [the project list](overview.md), [team notifications](team.md) or a project board. Bookmark `/projects#work`. To open the editor for one ticket, use **Planificar y vincular GitHub** on the card. The link includes the project key and folio. Neither grants access.

## Daily workflow

1. Start with **Pendientes** or **Sin asignar**. Search by project, domain, page, component, folio, assignee or GitHub reference. Filter by project, priority, assignee or GitHub status. By default, the closest commitments appear first.
2. Choose **Editar** and **Asignarme**, or enter the team alias displayed at the top of the other manager's work list. Suggestions come from current assignments. An alias is a label. It grants no account, membership or permissions and sends no invitation.
3. Set an optional due date and internal priority. Dates use the Central calendar (America/Chicago) across time zones. Priority is independent of client impact. Save, then use **Míos**, **Vencidos** or **Para hoy**. **Finalizados** shows completed work, including accepted changes.
4. Open the ticket to read the private request, update workflow status, ask questions or review evidence. Manager cards show the due date, priority and presence of GitHub links. Refresh an already open board after edits in another tab.

## GitHub

- Under **Repositorios de GitHub**, register up to three distinct owner/repository pairs per project. A repository can be shared by multiple projects. Remove its links from that project before detaching it.
- In the editor, paste the canonical HTTPS link of an existing Issue and/or pull request on github.com. Each ticket supports one of each. These may be in different configured repositories.
- **Preparar Issue** opens the GitHub form with a generic title containing the folio. **Preparar PR** opens the repository comparison. Confirm visibility and permissions in GitHub and review all content before submitting. Keep client data, screenshots and internal notes out of public repositories. Return to the editor, paste the final links and save.
- **Consultar estado en GitHub** reads the saved public references on demand. The service requests only the repository, resource type and number from the GitHub API. It sends no QA authorization or ticket content. It stores the resulting states and check time, never GitHub descriptions or author data. A changed link invalidates the cached states. If either lookup fails, the previous successful check remains unchanged. Refresh and try again later for timeouts or public API limits. Private links can be opened in a separately authorized GitHub session.
- This integration has no GitHub write credentials or background webhooks. Neither a closed Issue nor a merged PR approves a report, publishes a release, deploys code or sends a message. Continue the existing review and release process.

## Access, verification and recovery

Only active TEST managers can use the aggregate and planning writes. Existing project operators still see the assignee. The client views receive no planning metadata. Writes check the registry, project window, grant, session and board version. The ticket revision and work version detect concurrent edits. On conflict, keep the draft, refresh and reconcile the newer data before saving. Work changes have a separate audit record and leave the customer revision, read markers, dates of client activity and approvals intact. Unavailable or deferred projects have a visible warning. Open a deferred project first to prioritize it in the next response.

Run `npm test`, `npm run build`, `node test/work-browser.mjs` and `node test/overview-browser.mjs`. Repeat browser runs with `--webkit` where installed. Verify manager and client isolation, duplicate folios, conflicts, invalid links and status refresh with synthetic data. On a release regression, stop edits and redeploy the last verified QA build through the protected environment workflow. Preserve board and registry data. Check compatibility before resuming writes.
