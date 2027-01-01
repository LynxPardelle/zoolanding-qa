import { plain } from './board.mjs';
import { boardCapacity, workRepos, workFields } from './work.mjs';
import { publishIssue } from './integrations/github-app.mjs';
import { githubSummary } from './github-settings.mjs';
import { denied, ensure, exact, hash, Refusal } from './validation.mjs';

const unknown =
  'Publicación sin confirmar. Actualiza el tablero y revisa Issues en GitHub antes de volver a intentar.';
const conflict = 'La tarea cambió. Actualiza el tablero y revisa los enlaces.';
const wait = 30000; // Longer than both Lambda and the GitHub request deadlines.
const now = () => Math.floor(Date.now() / 1000);

export function publicDraft(title, body) {
  const clean = (text, limit) => {
    const trimmed = plain(text, limit);
    const normalized = trimmed.normalize('NFKC');
    ensure(
      trimmed.length <= limit &&
        !/[@\u2028\u2029]|\]\s*[(\[]|(?:^|\s)\[[^\]\n]*\]:|(?:\w+):\/\/|\b(?:gh[pousr]_|github_pat_|AKIA|ASIA|eyJ)[\w.-]{8,}|\b[A-Za-z0-9_-]{32,}\b|-----BEGIN|\b[\w-]+\.[a-z]{2,}(?:\/|\b)/iu.test(
          normalized,
        ),
      'Escribe texto sin menciones, enlaces, datos de acceso ni documentos privados.',
    );
    return trimmed;
  };
  const result = { title: clean(title, 120), body: clean(body, 1500) };
  ensure(
    result.title.length >= 8 && !result.title.includes('\n'),
    'Escribe un título de al menos 8 caracteres en una línea.',
  );
  return result;
}

// Only the permanent manager's reviewed text is sent. Never serialize a QA ticket,
// an attachment, a page URL, a grant or a customer identity into a GitHub request.
export async function issueAction(ctx, board, input, reset = false) {
  const { store, session, grant, registry, site, window, who, auth, getGitHub, githubFetch } = ctx;
  ensure(
    session.permanent === true &&
      session.manager === true &&
      session.role === 'operator' &&
      !session.connector &&
      !session.invitation &&
      !session.portal &&
      site.enabled,
    denied,
    403,
  );
  const target = ['id', 'revision', 'workVersion', 'confirm'];
  exact(input, reset ? target : [...target, 'repo', 'title', 'body']);
  ensure(input.confirm === (reset ? 'checked' : 'publish'));
  ensure(typeof input.id === 'string' && /^QA-\d{3}$/.test(input.id), denied, 404);
  const ticket = board.tickets.find((t) => t.id === input.id);
  ensure(ticket, denied, 404);
  ensure(board.ttl > now() && board.ttl === window?.endsAt, denied, 410);
  const repos = workRepos(registry, site.id);
  const prior = workFields(board, ticket, repos);
  ensure(
    !prior.issue && prior.revision === input.revision && prior.workVersion === input.workVersion,
    conflict,
    409,
  );
  const original = board.work?.[ticket.id] ?? { workVersion: 0 };
  const commit = async (current, work, action) => {
    const record = { ...current, work: { ...current.work, [ticket.id]: work } };
    boardCapacity(record);
    ensure((await auth.current(session.username)) === session.sub, denied, 403);
    await store.save(
      record,
      session,
      grant,
      {
        actor: who,
        action,
        ticket: ticket.id,
        revision: ticket.revision,
        workVersion: work.workVersion,
        status: ticket.status,
        at: new Date().toISOString(),
        ttl: board.ttl,
      },
      registry.version,
    );
  };
  if (reset) {
    const { issuePending, ...remaining } = original;
    ensure(
      issuePending && Date.now() - issuePending.at >= wait,
      'Espera 30 segundos y verifica en GitHub si existe el Issue.',
      409,
    );
    await store.limit('WORK-ISSUE#' + hash(session.sub), 5);
    await commit(board, { ...remaining, workVersion: prior.workVersion + 1 }, 'work-issue-reset');
    return { ok: true };
  }
  ensure(!prior.issuePending && !['done', 'awaiting'].includes(ticket.status), conflict, 409);
  const { repo } = input;
  ensure(
    repos.includes(repo) && githubSummary(registry, session).writable.includes(repo),
    'Verifica la instalación y el permiso de escritura de Issues en este repositorio.',
    403,
  );
  const draft = publicDraft(input.title, input.body);
  await store.limit('WORK-ISSUE#' + hash(session.sub), 5);
  const version = prior.workVersion + 1;
  let reserved = false;
  try {
    const issue = await publishIssue(
      await getGitHub(),
      repo,
      draft,
      async () => {
        // Atomic board, membership, grant, project and registry guards. Concurrent
        // submissions cannot both reserve this task. Never persist the draft.
        await commit(
          board,
          { ...original, workVersion: version, issuePending: { repo, at: Date.now() } },
          'work-issue-start',
        );
        reserved = true;
      },
      githubFetch,
    );
    // Preserve unrelated updates while we were waiting on the GitHub API.
    const current = await store.get({ pk: board.pk, sk: 'BOARD' });
    const work = current?.work?.[ticket.id];
    ensure(
      current?.ttl === board.ttl &&
        current.tickets.some((t) => t.id === ticket.id && t.revision === ticket.revision) &&
        work?.workVersion === version &&
        work.issuePending?.repo === repo &&
        !work.issue,
      conflict,
      409,
    );
    const next = {
      ...work,
      issue,
      issueState: 'open',
      checkedAt: work.pr ? '' : new Date().toISOString(),
      workVersion: version + 1,
    };
    delete next.issuePending;
    delete next.prAuto;
    delete next.githubPoll;
    await commit(current, next, 'work-issue-created');
    return { ok: true, issue };
  } catch (e) {
    if (reserved) throw new Refusal(409, unknown);
    throw e;
  }
}
