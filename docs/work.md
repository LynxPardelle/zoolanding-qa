# Planning across projects in TEST

Managers can open **Mi trabajo** from [the project list](overview.md), [team notifications](team.md) or a project board. Bookmark `/projects#work`. To open the editor for one ticket, use **Planificar y vincular GitHub** on the card. The link includes the project key and folio. Neither grants access.

## Daily workflow

1. Start with **Pendientes** or **Sin asignar**. Search by project, domain, page, component, folio, assignee or GitHub reference. Filter by project, priority, assignee or GitHub status. By default, the closest commitments appear first.
2. Choose **Editar** and **Asignarme**, or enter the team alias displayed at the top of the other manager's work list. Suggestions include the active directory and existing assignments. An alias is a label. It grants no account, membership or permissions and sends no invitation.
3. Set an optional due date and internal priority. Dates use the Central calendar (America/Chicago) across time zones. Priority is independent of client impact. Save, then use **Míos**, **Vencidos** or **Para hoy**. **Finalizados** shows completed work, including accepted changes.
4. Open the ticket to read the private request, update workflow status, ask questions or review evidence. Manager cards show the due date, priority and presence of GitHub links. Refresh an already open board after edits in another tab.

## Assign work to an assistant

Open **Mi trabajo → Para implementar → Editar**. Under **Asignar a una IA**, choose Claude, ChatGPT, Gemini or Gemini CLI, then choose **Investigar**, **Implementar** or **Revisar**. Save the task. The assistant and its role appear alongside the human owner. Use **Asistente IA** in the filters to find these assignments or **Sin IA** to find unassigned tasks. **Mis tareas** and the directory continue to refer to people.

An assignment records a plan for the team. Connecting an assistant and sharing the approved instructions are separate actions. Use **Pedir un plan a mi IA → Asignadas a esta IA** to prepare a query for the [connected assistant](assistants.md). For an investigation or review the generated task requests findings without file edits. Changes to the assistant alone leave the human assignment and its notification markers intact.

Only eligible tasks can receive a new assignment. An existing assignment stays visible during a pause, question, review or closure and can be cleared by selecting **Sin IA**. Such tasks leave the implementation inbox until eligible again. The optional `assistant` and `assistantMode` fields in a work save are paired. Omitting both retains the prior choice and sending two empty strings removes it. Every change checks the same ticket revision and planning version as other work edits.

## Supervise AI work

Open **Mi trabajo → Ejecuciones de IA** (`/projects#executions`) as a TEST manager. The dashboard shows assignments across available projects and the latest execution on each ticket. A new assignment and its predecessor can appear as separate records. Filter by phase, project, assistant, folio or owner. Use **Cargar primero** when the summary deferred a project. The visible page reads the work summary once a minute. A failed read keeps the previous view and identifies the last successful check.

1. Choose a **Por iniciar** task. On the [assistant connection](assistants.md), enable management and explicitly allow execution reporting for that provider. Reauthorize an existing connection if needed. Check the provider, permissions and destination first.
2. Expand **Instrucciones para…**, check the scope and copy the instructions into the authorized assistant. The prompt identifies the project, folio, revision, plan version, assistant and task type. Share the approved objective and acceptance criteria separately. An assignment alone never invokes the assistant.
3. Follow **En curso** for development and tests. Open **Actividad reciente** for up to eight updates from the latest run. The values are assistant-reported totals at each update. Check actual test evidence, pull requests and deployments separately. A blocked run needs team input. A run marked **Por revisar** requires human review. Use **Revisar reporte** for the customer workflow and **Ver tarea** for the plan.
4. **Cancelar ejecución** stops QA from accepting further updates for the selected run. Stop external work in the assistant itself. If the version changes during cancellation, refresh and check the latest update before trying again. To repeat a blocked, cancelled or reviewed run, check eligibility and save the plan again. A changed plan or ticket revision makes the earlier report historical.

Open **Entregas** for approved changes. Execution reports grant no approval, publication, deployment or notification authority. To verify the supervisor with synthetic data, run `node test/executions-browser.mjs` and repeat with `--webkit` where available.

## Directory and personal alerts

In **Directorio**, choose **Registrar mi alias** or **Agregar colaborador**. Use each person's exact **Mi trabajo** alias and a short display name. Only existing authorized managers can sign in and receive assignment alerts. Names and aliases are internal labels. They do not provision identities or limit project access. Pausing a person prevents new assignments and preserves earlier work. Use **Ver tareas** to redistribute their pending work. Load counts reflect the available projects and the Central calendar.

Assigning an open ticket from the work editor or project board creates one new assignment marker. **Ver avisos** isolates the recipient's current assignments. **Marcar como vista** records the receipt for that identity and assignment only. Reassignment replaces the old alert. Changes to dates, priority, GitHub state and client activity preserve assignment read state. This feed is separate from client and team revision marks.

To opt into personal mail, register your own alias and use **Avisos por correo**. Enter the eight-digit verification code in the same account. Permission expires after at most 30 days or when access ends. Disable it in the same panel. Project subscriptions remain separate. A committed assignment can generate one minimal mail for the verified recipient on an active site. Checks cover membership, delivery switches, alias, subscription, project, ticket and assignment. No automatic retry after an uncertain delivery. A mail outage cannot reverse a saved assignment.

## GitHub

- Under **Repositorios de GitHub**, register up to three distinct owner/repository pairs per project. A repository can be shared by multiple projects. Remove its links from that project before detaching it.
- In the editor, paste the canonical HTTPS link of an existing Issue and/or pull request on github.com. Each ticket supports one of each. These may be in different configured repositories.
- **Crear Issue** is available to permanent administrators with a verified writable installation. If the verified repository still shows read-only access, **Verificar y crear Issue** rechecks its permission on demand before opening a draft. See [review and recovery](github-app.md#publish-an-issue). Without write access, **Preparar Issue** opens the GitHub form with a generic title containing the folio. **Preparar PR** opens the repository comparison. Confirm visibility and permissions in GitHub and review all content before submitting. Keep client data, screenshots and internal notes out of public repositories. Return to the editor, paste the final links and save.
- **Consultar estado en GitHub** rechecks the saved references on demand. With automatic sync enabled, the scheduler checks batches of linked Issues and pull requests in active projects. Verified installations also receive signed webhook notifications. See [GitHub App setup and reconciliation](github-app.md).
- The board stores state and check times. A changed link invalidates the cached states. A lookup failure preserves the last successful result. No report text, attachment, QA authorization or client identifier is sent to GitHub.
- Neither a closed Issue nor a merged PR approves a report, publishes a release, deploys code or sends a message. Continue the existing review and release process.

## Automatic technical progress

For installed repositories, [link a PR to an Issue](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue) in GitHub. For example, include `Closes #31` in the description of a PR targeting the default branch. A single unambiguous closing relationship inside the same repository is eligible. Ambiguous matches and forks require a manual link. Manually removing a PR suppresses automatic detection for the same Issue. Changing the Issue clears that preference. A failed relationship lookup falls back to an authenticated state check.

The GitHub filter shows **Por iniciar** for an open Issue, **En desarrollo** for a draft PR, **En revisión de código** for an open PR and **Para validar** for a merge. A closed unmerged PR or an Issue closed without a known PR outcome shows **Requiere atención**. These technical states reflect the most recent successful checks. Reopening can move them backwards. QA workflow, client approval and deployment stay separate.

## Deployment and validation

After a merge, use the **GitHub** filter to find successful deployments by environment, pending attempts, failures or **Despliegue sin confirmar**. This last label means QA has no matching evidence for that PR. Open **Editar** to check the last observation time in Central Time. GitHub may report a successful job for artifact generation alone. Check the actual page or application in the target environment before requesting validation. These indicators cannot start a deployment or approve a report.

## Ask an authorized assistant

Open **Editar → Instrucciones para IA**. Review the project alias and folio and select **Copiar instrucciones**. If the browser blocks clipboard access, copy the preview manually. Paste it into an [authorized team assistant](assistants.md). The prompt asks the read-only `qa_get_work_context` tool to summarize technical progress, deployment and QA separately. Only the project key and folio are inserted into the standard prompt. The button neither sends a message nor supplies an access token. The assistant reads the saved task after authorization. Save any local edits first if they should be reflected.

## Access, verification and recovery

Only active TEST managers can use the aggregate and planning writes. Existing project operators still see the assignee. The client views receive no planning metadata. Writes check the registry, project window, grant, session and board version. The ticket revision and work version detect concurrent edits. On conflict, keep the draft, refresh and reconcile the newer data before saving. Work changes have a separate audit record and leave the customer revision, read markers, dates of client activity and approvals intact. Unavailable or deferred projects have a visible warning. Open a deferred project first to prioritize it in the next response.

Run `npm test`, `npm run build`, `node test/work-browser.mjs` and `node test/overview-browser.mjs`. Repeat browser runs with `--webkit` where installed. Verify manager and client isolation, duplicate folios, conflicts, invalid links and status refresh with synthetic data. On a release regression, stop edits and redeploy the last verified QA build through the protected environment workflow. Preserve board and registry data. Check compatibility before resuming writes.
