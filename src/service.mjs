import { acknowledge, collaborators, configureCollaborator, recordAssignment } from './directory.mjs';
import { assignmentMail, notifyAssignment } from './assignment-mail.mjs';
import { manageGitHub, githubSummary } from './github-settings.mjs';
import { issueAction } from './github-issues.mjs';
import { boardCapacity, changeWork, configureRepos, fitWorkResponse, workIdentity } from './work.mjs';
import { markTeam } from './team.mjs';
import { manageAssistant } from './assistants.mjs';
import { markRead } from './inbox.mjs';
import { invitePortal } from './portal-invite.mjs';
import { reminderEnabled, reminderSettings } from './reminders.mjs';
import { requestPortal, confirmPortal, validLink } from './portal-auth.mjs';
import { portalContext, portalList, linkPortal, removeBinding } from './portal.mjs';
import { overview } from './overview.mjs';
import { preferences, deliver, portalAlerts } from './alerts.mjs';
import { sanitizeShot } from './screenshot.mjs';
import { changeRound, roundView, intakeRound, writable } from './rounds.mjs';
import { Board } from './board.mjs';
import { invite, redeem, latestKey, unavailable } from './invitation.mjs';
import { adminName, permanentAdmin, validPassword } from './administrator.mjs';
import { discover } from './discovery.mjs';
import { checkTesting, testingMode } from './testing-check.mjs';
import { applicationReleases } from './application-releases.mjs';
import { releaseDraft, eligibleDraft } from './release-draft.mjs';
import { deliveryAction, deliveryPaths, reserved } from './deliveries.mjs';
import { cancelExecution } from './executions.mjs';
import { REGISTRY, rootPk, configure, compiled, publicLanding } from './landings.mjs';
import { lookupClient, changeClient, publicClients } from './clients.mjs';
import { hash, nonce, ensure, exact, denied, parseBody, Refusal } from './validation.mjs';
import { resolveProject } from './catalog.mjs';
const sessionName = '__Host-qa';
const json = (value, cookie) => ({
  statusCode: 200,
  body: JSON.stringify(value),
  ...(cookie ? { cookies: [cookie] } : {}),
});
const portalCookie = '__Host-qa-portal';
const cookie = (id, seconds, name = sessionName) =>
  name + '=' + id + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + seconds;
const conflict = 'La tarea cambió. Actualiza antes de continuar.';
const uuid = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const versionId = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const now = () => Math.floor(Date.now() / 1000);
const windowSeconds = 30 * 24 * 60 * 60;
const expired =
  'El plazo de pruebas del proyecto terminó. Contacta al equipo para solicitar otro espacio de revisión.';

function authorized(member, stage) {
  if (
    member?.active !== true ||
    Object.hasOwn(member, 'permanent') ||
    !Number.isSafeInteger(member.ttl) ||
    member.ttl <= now() ||
    !['reporter', 'operator'].includes(member.role)
  )
    return false;
  const { grantVersion } = member;
  return (
    (stage === 'development' && grantVersion === undefined) ||
    (typeof grantVersion === 'string' && versionId.test(grantVersion))
  );
}

// This is a routing hint only. The selected access path still authenticates
// and rechecks the grant, project window and invitation on the actual request.
async function hasProjectAccess(store, session, site, pk) {
  if (
    !site.enabled ||
    session?.role !== 'reporter' ||
    session.project !== site.id ||
    !Number.isSafeInteger(session.ttl) ||
    session.ttl <= now()
  )
    return false;
  const [member, window, latest] = await Promise.all([
    store.get({ pk, sk: 'MEMBER#' + session.sub }),
    store.get({ pk, sk: 'PILOT_WINDOW' }),
    session.invitation && store.get(latestKey(pk, session.sub)),
  ]);
  return (
    authorized(member, 'testing') &&
    member.role === 'reporter' &&
    member.grantVersion === session.grantVersion &&
    (!window || window.endsAt > now()) &&
    (!session.invitation || (latest?.entry === session.invitation && latest.ttl > now()))
  );
}

export function createService({
  store,
  auth,
  origin,
  stage,
  send,
  notify,
  githubFetch,
  getGitHub,
  saveGitHub,
  discovery = discover,
  readPage,
  releaseFetch,
}) {
  return async function api({ method, path, headers, raw, cookies = [], query = '', source = '' }) {
    let landingHeaders;
    try {
      const testing = stage === 'testing';
      const registry = testing ? await store.get(REGISTRY) : undefined;
      if (method === 'GET' && path === '/api/landing') {
        ensure(testing && registry, denied, 404);
        if (
          registry.landingOrigin &&
          headers.origin === registry.landingOrigin &&
          !headers.authorization &&
          !cookies.length
        )
          landingHeaders = {
            'access-control-allow-origin': registry.landingOrigin,
            vary: 'Origin',
          };
        return await publicLanding(store, registry, headers, query, cookies);
      }
      const enabled = testing && registry?.clientPortal === true && registry.invitations === true && !!notify;
      const portal =
        path.startsWith('/api/portal') && !['/api/portal-link', '/api/portal-invite'].includes(path);
      const portalHome = path === '/api/portal';
      if (portal) {
        ensure(enabled && (!headers.origin || headers.origin === origin), denied, 403);
        const action = new Map([
          ['/api/portal-state', '/api/state'],
          ['/api/portal-report', '/api/report'],
          ['/api/portal-reminders', '/api/reminders'],
          ['/api/portal-alerts', '/api/instant-alerts'],
          ['/api/portal-read', '/api/read'],
          ['/api/portal-answer', '/api/answer'],
          ['/api/portal-decision', '/api/decision'],
          ['/api/portal-screenshot', '/api/screenshot'],
        ]).get(path);
        ensure(
          action ||
            portalHome ||
            ['/api/portal-request', '/api/portal-confirm', '/api/portal-logout'].includes(path),
          denied,
          404,
        );
        ensure(method === (portalHome || action === '/api/state' ? 'GET' : 'POST'), denied, 405);
        if (action) path = action;
      }
      const team = path === '/api/team';
      const assistants = path === '/api/assistants';
      const work = path === '/api/work';
      const releases = path === '/api/app-releases';
      const aggregate = path === '/api/overview' || team || work || releases;
      if (aggregate) {
        ensure(method === 'GET', denied, 405);
        ensure(testing && registry && (!headers.origin || headers.origin === origin), denied, 403);
      }
      const read = method === 'GET' && (path === '/api/state' || aggregate || portalHome || assistants);
      ensure(read || method === 'POST', denied, 405);
      if (!read) {
        ensure(
          !query &&
            headers.origin === origin &&
            (!headers['sec-fetch-site'] || headers['sec-fetch-site'] === 'same-origin'),
          denied,
          403,
        );
        ensure(headers['content-type']?.split(';')[0] === 'application/json', denied, 415);
      } else {
        ensure(!headers['sec-fetch-site'] || headers['sec-fetch-site'] === 'same-origin', denied, 403);
      }
      const params = new URLSearchParams(query);
      if (read) ensure(portalHome ? !query : params.size === 1 && params.has('project'));
      const followup = registry?.followup === true;
      const largeReport = followup && (path === '/api/report' || path === '/api/update');
      const deliveryRequest = testing && deliveryPaths.has(path);
      const body = read
        ? { project: params.get('project') }
        : parseBody(
            raw,
            path === '/api/configure'
              ? 120000
              : largeReport
                ? 340000
                : deliveryRequest && path === '/api/delivery-prepare'
                  ? 80000
                  : 12288,
            (portal && path === '/api/read') || path === '/api/team-read',
            deliveryRequest,
          );
      if (largeReport && !Object.hasOwn(body, path === '/api/report' ? 'screenshot' : 'afterScreenshot'))
        ensure(Buffer.byteLength(raw) <= 12288, 'El reporte es demasiado largo.', 413);
      const cookieName = portal ? portalCookie : sessionName;
      const parts = cookies.flatMap((row) => row.split(/;\s*/));
      const matching = parts.filter((v) => v.startsWith(cookieName + '='));
      const token = matching.length === 1 ? matching[0].slice(cookieName.length + 1) : '';
      const sessionKey = { pk: (portal ? 'PORTALSESSION#' : 'SESSION#') + hash(token), sk: 'AUTH' };
      let context;
      if (portal) {
        if (path === '/api/portal-request')
          return json(await requestPortal({ store, registry, notify, input: body, source }));
        const known = /^[a-f0-9]{64}$/.test(token);
        if (path === '/api/portal-confirm') {
          const result = await confirmPortal({
            store,
            registry,
            input: body,
            source,
            previous: known ? sessionKey : undefined,
          });
          return json({ ok: true }, cookie(result.key, result.seconds, portalCookie));
        }
        ensure(known, denied, 401);
        const login = await store.get(sessionKey);
        ensure(
          login?.role === 'reporter' &&
            !login.manager &&
            Number.isSafeInteger(login.ttl) &&
            login.ttl > now() &&
            /^[a-f0-9]{64}$/.test(login.csrf) &&
            /^PORTAL#[a-f0-9]{64}$/.test(login.address) &&
            Array.isArray(login.links),
          denied,
          401,
        );
        if (!read) ensure(headers['x-qa-csrf'] === login.csrf, denied, 403);
        if (path === '/api/portal-logout') {
          exact(body, []);
          await store.drop(sessionKey);
          return json({ ok: true }, cookie('', 0, portalCookie));
        }
        context = await portalContext(store, registry, sessionKey, login);
        if (portalHome) return json(await portalList(store, registry, context, login));
      }
      if (path === '/api/open-invite') {
        ensure(registry && registry.invitations === true && send, denied, 403);
        await store.limit('INVITED#IP#' + hash(source), 20);
        const result = await redeem({
          registry,
          body,
          store,
          previous: /^[a-f0-9]{64}$/.test(token) ? sessionKey : undefined,
        });
        return json({ target: result.target }, cookie(result.key, result.seconds));
      }
      const { project, ...input } = body;
      const site = registry?.projects.find((p) => p?.id === project);
      const cat = registry ? site && compiled(site) : resolveProject(project, stage);
      ensure(cat, denied, 403);
      const { pk, pages } = cat;

      // The landing can only supply public catalog hints. On the private QA origin
      // choose an identity before reading a board. The hint never exchanges sessions.
      if (
        enabled &&
        !portal &&
        path === '/api/state' &&
        read &&
        headers['x-qa-entry'] === 'landing' &&
        parts.some((v) => v.startsWith(portalCookie + '='))
      ) {
        ensure(!headers.origin || headers.origin === origin, denied, 403);
        const other = /^[a-f0-9]{64}$/.test(token) ? await store.get(sessionKey) : null;
        return json({
          portalEntry: true,
          choice: await hasProjectAccess(store, other, site, pk),
        });
      }
      const rosterKey = { pk, sk: 'ROSTER' };
      const personal = path === '/api/administrator';
      if (path === '/api/login' || personal) {
        exact(input, ['username', 'password']);
        ensure(
          typeof input.username === 'string' &&
            /^[a-zA-Z0-9_-]{3,100}$/.test(input.username) &&
            typeof input.password === 'string' &&
            input.password.length >= 16 &&
            input.password.length <= 256,
          denied,
          401,
        );
        await store.limit('LOGIN#' + hash(source), 20);
        if (personal) {
          ensure(site && testing && adminName(input.username), denied, 401);
          await store.limit('ADMINLOGIN#' + hash(input.username), 10);
        } else if (testing) ensure(!adminName(input.username.toLowerCase()), denied, 401);
        const namedSubject = personal ? await auth.current(input.username) : undefined;
        const before = namedSubject
          ? await store.get({ pk: rootPk, sk: 'MEMBER#' + namedSubject })
          : undefined;
        const client =
          site && !personal
            ? lookupClient(await store.get(rosterKey), input.username, input.password)
            : undefined;
        const sub = client?.sub ?? (await auth.login(input.username, input.password));
        ensure(sub, denied, 401);
        const sk = 'MEMBER#' + sub;
        const root = site && !client ? await store.get({ pk: rootPk, sk }) : null;
        const permanent = personal && permanentAdmin(root, stage, sub, input.username);
        if (personal)
          ensure(
            permanent &&
              namedSubject === sub &&
              permanentAdmin(before, stage, sub, input.username) &&
              before.grantVersion === root.grantVersion &&
              !(before.changingUntil > now()) &&
              !(root.changingUntil > now()),
            denied,
            401,
          );
        const manager =
          permanent ||
          !!(root?.manageLandings === true && root.role === 'operator' && authorized(root, stage));
        const member = manager ? root : await store.get({ pk, sk });
        ensure(permanent || authorized(member, stage), denied, 403);
        if (client)
          ensure(
            member.webOnly === true &&
              member.role === 'reporter' &&
              member.grantVersion === client.grantVersion,
            denied,
            403,
          );
        else ensure(!member.webOnly, denied, 403);
        ensure(
          !site || site.enabled || member.role === 'operator',
          'El equipo pausó el acceso a esta landing.',
          403,
        );
        if (/^[a-f0-9]{64}$/.test(token)) await store.drop(sessionKey);
        const key = nonce(),
          csrf = nonce(),
          ttl = permanent ? now() + 1800 : Math.min(now() + 1800, member.ttl);
        await store.put({
          pk: 'SESSION#' + hash(key),
          sk: 'AUTH',
          sub,
          project,
          csrf,
          ...(manager && { manager: true }),
          ...(permanent && { permanent: true, username: input.username }),
          role: member.role,
          ...(member.grantVersion && { grantVersion: member.grantVersion }),
          ttl,
        });
        return json({ role: member.role, csrf, expires: ttl * 1000 }, cookie(key, ttl - now()));
      }
      ensure(/^[a-f0-9]{64}$/.test(token), denied, 401);
      const session = portal ? context.forProject(project) : await store.get(sessionKey);
      const manager = !!(site && session?.manager === true && session.role === 'operator');
      ensure(
        session &&
          Number.isSafeInteger(session.ttl) &&
          session.ttl > now() &&
          (manager || session.project === project),
        denied,
        401,
      );
      if (!read) ensure(headers['x-qa-csrf'] === session.csrf, denied, 403);
      if (path === '/api/logout') {
        exact(input, []);
        await store.drop(sessionKey);
        return json({ ok: true }, cookie('', 0));
      }
      const { sub, role } = session,
        operator = role === 'operator';
      const grant = { pk: manager ? rootPk : pk, sk: 'MEMBER#' + sub };
      const member = await store.get(grant);
      if (portal)
        ensure(
          validLink(
            context.links.find((l) => l.project === project),
            member,
            now(),
          ),
          denied,
          403,
        );
      const permanent = session.permanent === true;
      ensure(
        (permanent
          ? manager && permanentAdmin(member, stage, sub, session.username)
          : authorized(member, stage)) &&
          member.role === role &&
          member.grantVersion === session.grantVersion &&
          (!manager || member.manageLandings === true),
        denied,
        403,
      );
      ensure(!site || site.enabled || operator, 'El equipo pausó el acceso a esta landing.', 403);
      if (permanent) ensure((await auth.current(session.username)) === sub, denied, 403);
      if (session.invitation) {
        const latest = await store.get(latestKey(pk, sub));
        ensure(
          registry?.invitations === true && latest?.entry === session.invitation && latest.ttl > now(),
          unavailable,
          403,
        );
      }
      if (
        assistants ||
        ['/api/assistant-inspect', '/api/assistant-authorize', '/api/assistant-revoke'].includes(path)
      ) {
        ensure(testing && manager && !session.invitation && !portal, denied, 403);
        ensure(assistants ? read : method === 'POST', denied, 405);
        return json(await manageAssistant({ store, session, grant, member, origin, path, input }));
      }
      if (aggregate) {
        ensure(manager && !session.invitation, denied, 403);
        ensure(!releases || (!portal && !session.connector), denied, 403);
        await store.limit((releases ? 'APP-RELEASES#' : 'OVERVIEW#') + hash(sub), 12);
        const projects = releases
          ? await applicationReleases(registry, releaseFetch)
          : await overview({
              store,
              registry,
              now: now(),
              team: team ? session : undefined,
              work: work && { session, ...workIdentity(session, now()) },
            });
        // A multi-project read may outlive a session, permission change or project deadline.
        if (permanent) ensure((await auth.current(session.username)) === sub, denied, 403);
        const [latest, still, sites] = await Promise.all([
          store.get(grant),
          store.get(sessionKey),
          store.get(REGISTRY),
        ]);
        const timestamp = now();
        ensure(
          still &&
            still.manager === true &&
            still.sub === sub &&
            still.role === role &&
            still.csrf === session.csrf &&
            still.grantVersion === session.grantVersion &&
            still.ttl === session.ttl &&
            still.ttl > timestamp &&
            still.permanent === session.permanent &&
            still.username === session.username &&
            !still.invitation,
          denied,
          401,
        );
        ensure(
          latest?.manageLandings === true &&
            latest.role === role &&
            latest.grantVersion === session.grantVersion &&
            (permanent ? permanentAdmin(latest, stage, sub, session.username) : authorized(latest, stage)),
          denied,
          403,
        );
        ensure(
          sites && sites.version === registry.version,
          'La lista de proyectos cambió. Pulsa Actualizar.',
          409,
        );
        if (releases) return json({ releases: projects, registryVersion: registry.version });
        for (const row of projects)
          if (row.endsAt !== null && row.endsAt <= timestamp) {
            delete row.deliveries;
            row.tickets = [];
            row.round = null;
          }
        if (work) fitWorkResponse(projects, project);
        return json({
          stage,
          role,
          project,
          csrf: session.csrf,
          ...(work && {
            registryVersion: registry.version,
            ...(registry.projects.some((site) => site.enabled && site.application) && { appReleases: true }),
            collaborators: collaborators(registry),
            github: githubSummary(registry, session),
            ...workIdentity(session, timestamp),
          }),
          now: timestamp,
          expires: Math.min(still.ttl, permanent ? Infinity : latest.ttl) * 1000,
          projects,
        });
      }
      const isAdminAction = [
        '/api/portal-link',
        '/api/portal-invite',
        '/api/invite',
        '/api/configure',
        '/api/work-repo',
        '/api/work-collaborator',
        '/api/assignment-mail',
        '/api/github-settings',
        '/api/clients',
        '/api/discover',
        '/api/password',
      ].includes(path);
      const who = hash(pk + '#' + sub);
      const window = testing ? await store.get({ pk, sk: 'PILOT_WINDOW' }) : null;
      if (isAdminAction) {
        ensure(manager, denied, 403);
        await store.limit('ADMIN#' + hash(sub), 24);
        const audit = {
          actor: who,
          at: new Date().toISOString(),
          ttl: now() + 30 * 86400,
        };
        if (['/api/assignment-mail', '/api/work-collaborator', '/api/github-settings'].includes(path)) {
          ensure(testing && manager && !session.invitation && !portal && !session.connector, denied, 403);
          const management = {
            store,
            session,
            grant,
            registry,
            window,
            pk,
            who,
            member,
            site,
            notify,
            source,
            auth,
            audit,
            input,
          };
          if (path === '/api/assignment-mail') return json(await assignmentMail(management, input));
          if (path === '/api/github-settings')
            return json(await manageGitHub({ ...management, origin, getGitHub, saveGitHub, githubFetch }));
          return json(await configureCollaborator(management));
        }
        if (path === '/api/portal-invite') {
          ensure(enabled, denied, 403);
          return json(
            await invitePortal({
              input,
              site,
              pk,
              window,
              registry,
              store,
              session,
              grant,
              audit,
              notify,
              auth,
            }),
          );
        }
        if (path === '/api/portal-link') {
          ensure(enabled, denied, 403);
          return json(await linkPortal({ input, site, pk, window, registry, store, session, grant, audit }));
        }
        if (path === '/api/invite') {
          ensure(!site.application, 'Utiliza la invitación al portal para esta aplicación.', 403);
          ensure(
            registry.invitations === true && send,
            'Las invitaciones por correo están desactivadas.',
            503,
          );
          return json(
            await invite({ input, site, slot: window, registry, session, grant, store, origin, send, audit }),
          );
        }
        if (path === '/api/discover') {
          ensure(!site.application, denied, 403);
          exact(input, Object.hasOwn(input, 'path') ? ['path'] : []);
          if (Object.hasOwn(input, 'path'))
            ensure(
              site.pages.some((p) => p.path === input.path),
              'Primero registra la página.',
            );
          ensure(registry.runtimeBase, 'La detección aún no está configurada para este entorno.', 503);
          const result = await discovery({
            runtimeBase: registry.runtimeBase,
            landingOrigin: registry.landingOrigin,
            domain: site.domain,
            path: input.path,
          });
          // Discovery can take several seconds. Check the grant, project and session again.
          const [latest, still, sites] = await Promise.all([
            store.get(grant),
            store.get(sessionKey),
            store.get(REGISTRY),
          ]);
          ensure(
            still &&
              still.ttl > now() &&
              latest?.active &&
              latest.grantVersion === session.grantVersion &&
              latest.manageLandings === true &&
              latest.role === 'operator' &&
              (permanent ? permanentAdmin(latest, stage, sub, session.username) : authorized(latest, stage)),
            denied,
            403,
          );
          ensure(sites?.version === registry.version, 'El proyecto cambió. Actualiza el tablero.', 409);
          return json(result);
        }
        if (path === '/api/password') {
          ensure(permanent, denied, 403);
          exact(input, ['current', 'password']);
          await store.limit('PASSWORD#' + hash(sub), 5);
          ensure(
            validPassword(input.current) && validPassword(input.password) && input.password !== input.current,
            'Usa una contraseña distinta con 16 a 128 caracteres, mayúscula, minúscula, número y símbolo, sin espacios.',
          );
          const proof = await auth.login(session.username, input.current, true);
          ensure(proof?.sub === sub, 'Revisa tu contraseña actual.', 400);
          // Invalidate all sessions and fence concurrent logins across the Cognito request.
          const rotate = crypto.randomUUID();
          await store.manage({
            session,
            grant,
            registry,
            rotate,
            event: { ...audit, action: 'password', project },
          });
          try {
            await proof.change(input.password);
          } catch {
            throw new Refusal(401, 'No se confirmó el cambio de contraseña. Vuelve a iniciar sesión.');
          } finally {
            // If clearing fails, the short fence still expires without reactivating a revoked grant.
            await store.endPassword(grant, rotate).catch(() => {});
          }
          return json({ ok: true }, cookie('', 0));
        }
        if (path === '/api/work-repo') {
          ensure(testing && manager && !session.invitation && !portal, denied, 403);
          return json(await configureRepos({ store, session, grant, registry, pk, site, input, audit }));
        }
        if (path === '/api/configure') {
          exact(input, ['config']);
          const next = configure(registry, input.config, project);
          await store.manage({
            session,
            grant,
            registry,
            nextRegistry: next.registry,
            event: {
              ...audit,
              action: 'configure',
              project: next.site.id,
              version: next.site.version,
            },
          });
          return json({ project: next.site.id });
        }
        const { action, version, ...args } = input;
        exact(args, action === 'create' ? ['alias', 'days'] : action === 'renew' ? ['id', 'days'] : ['id']);
        if (action !== 'revoke') ensure(site.enabled, 'Primero activa el QA de esta landing.', 409);
        const roster = (await store.get(rosterKey)) || {
          ...rosterKey,
          version: 0,
          clients: [],
        };
        ensure(version === roster.version, conflict, 409);
        const changed = changeClient({
          roster,
          pk,
          action,
          ...args,
          endsAt: window?.endsAt,
        });
        const prior = roster.clients.find((client) => client.id === changed.id);
        await store.manage({
          session,
          grant,
          registry,
          roster: changed.roster,
          portalChange: await removeBinding(store, pk, project, prior),
          member: changed.member,
          prior,
          window,
          event: {
            ...audit,
            action,
            project,
            client: changed.id,
            version: changed.roster.version,
          },
        });
        return json({
          id: changed.id,
          expires: changed.member.ttl,
          ...(changed.code && { code: changed.code }),
        });
      }
      const key = { pk, sk: 'BOARD' };
      let existing = await store.get(key);
      if (stage === 'testing') {
        // A permanent, content-free marker fences this namespace even after asynchronous TTL deletion.
        const round = window || (existing ? await store.get({ pk, sk: 'PILOT_WINDOW' }) : null);
        if (!existing && round) existing = await store.get(key);
        if (manager && read && round?.endsAt <= now()) existing = undefined;
        else if (round || existing)
          ensure(
            existing &&
              Number.isSafeInteger(existing.ttl) &&
              existing.ttl > now() &&
              existing.ttl === round?.endsAt,
            expired,
            410,
          );
      }
      const current = existing || {
        pk,
        sk: 'BOARD',
        tickets: [],
        owners: {},
        receipts: {},
        version: 0,
      };
      const board = new Board(pages, current.tickets, current.lastTicket);
      // Never downgrade a project already using approvals to technical closure.
      const rounds =
        testing &&
        site &&
        (registry.roundsEnabled === true ||
          !!current.rounds ||
          current.tickets.some((t) => t.roundId !== undefined));
      const mine = (t) => current.owners[t.id] === who;
      const alerts =
        !portal && followup && registry.invitations === true && !!notify && (manager || !operator);
      const ctx = { store, session, grant, registry, window, pk, who, member, site, notify, source, auth };
      const checkContext = { ...ctx, getGitHub, githubFetch, readPage, releaseFetch };
      const human = testing && operator && !portal && !session.connector && !session.invitation;
      if (path === '/api/execution-cancel') {
        ensure(human && manager && site.enabled, denied, 403);
        return json(await cancelExecution(ctx, current, input));
      }
      if (deliveryRequest) {
        ensure(human && manager && (site.enabled || path === '/api/delivery-stop'), denied, 403);
        return json(await deliveryAction(ctx, current, board.list(true), path.slice(5), input));
      }
      if (path === '/api/release-draft') {
        ensure(human && manager && site.enabled, denied, 403);
        ensure(
          !reserved(current, input),
          'Este folio ya forma parte de una entrega. Abre Entregas para continuar.',
          409,
        );
        await store.limit('RELEASE-DRAFT#' + who, 30);
        return json(releaseDraft(input, board.list(true), site, current));
      }
      if (path === '/api/testing-check') {
        ensure(human && site?.enabled, denied, 403);
        exact(input, ['id', 'revision', 'workVersion']);
        const ticket = current.tickets.find((t) => t.id === input.id);
        ensure(
          ticket &&
            ticket.revision === input.revision &&
            (current.work?.[ticket.id]?.workVersion ?? 0) === input.workVersion,
          conflict,
          409,
        );
        const result = await checkTesting(checkContext, current, ticket);
        const [access, still, sites, fresh] = await Promise.all([
          store.get(grant),
          store.get(sessionKey),
          store.get(REGISTRY),
          store.get(key),
        ]);
        ensure(
          still?.ttl > now() &&
            access?.grantVersion === session.grantVersion &&
            access?.role === 'operator' &&
            (!manager || access.manageLandings === true) &&
            (permanent ? permanentAdmin(access, stage, sub, session.username) : authorized(access, stage)),
          denied,
          403,
        );
        ensure(
          sites?.version === registry.version && fresh?.version === current.version && fresh?.ttl > now(),
          conflict,
          409,
        );
        return json(result);
      }
      if (
        [
          '/api/work-save',
          '/api/work-sync',
          '/api/work-ack',
          '/api/work-issue',
          '/api/work-issue-reset',
        ].includes(path)
      ) {
        ensure(testing && manager && !session.invitation && !portal && !session.connector, denied, 403);
        if (path === '/api/work-issue' || path === '/api/work-issue-reset') {
          ensure(permanent && site.enabled, denied, 403);
          return json(
            await issueAction(
              { ...ctx, getGitHub, githubFetch },
              current,
              input,
              path === '/api/work-issue-reset',
            ),
          );
        }
        if (path === '/api/work-ack')
          return json(await acknowledge(ctx, current, input, workIdentity(session, now()).me));
        const previous = current.work?.[input.id]?.assignmentId;
        const response = await changeWork(
          { ...ctx, getGitHub },
          current,
          input,
          path === '/api/work-sync',
          githubFetch,
        );
        const assignmentId = current.work?.[input.id]?.assignmentId;
        if (assignmentId && assignmentId !== previous)
          await notifyAssignment(
            { ...ctx, assignmentId },
            current.tickets.find((t) => t.id === input.id),
          ).catch(() => {});
        return json(response);
      }
      if (path === '/api/team-read') {
        ensure(testing && manager && !portal, denied, 403);
        return json(await markTeam(ctx, current, input));
      }
      if (path === '/api/read') {
        ensure(portal, denied, 403);
        return json(await markRead(ctx, current, input));
      }
      if (path === '/api/reminders') {
        ensure(portal && reminderEnabled(registry), denied, 403);
        return json(await reminderSettings(ctx, input));
      }
      if (path === '/api/instant-alerts') {
        ensure(portal && followup, denied, 403);
        return json(await portalAlerts(ctx, input));
      }
      if (path === '/api/alerts') {
        ensure(alerts, denied, 403);
        await store.limit('ALERT#' + who, 20);
        return json(await preferences(ctx, input));
      }
      if (path === '/api/screenshot') {
        const after = input.side === 'after';
        exact(input, after ? ['id', 'side', 'revision'] : ['id']);
        const proposal = after ? current.after?.[input.id] : undefined;
        ensure(
          followup &&
            typeof input.id === 'string' &&
            /^QA-\d{3}$/.test(input.id) &&
            (operator || mine(input)) &&
            (after
              ? Number.isSafeInteger(proposal) &&
                current.tickets.some(
                  (t) =>
                    t.id === input.id &&
                    t.revision === input.revision &&
                    ['awaiting', 'done'].includes(t.status),
                )
              : current.shots?.includes(input.id)),
          denied,
          404,
        );
        await store.limit('SHOT#' + who, 30);
        const file = await store.get({
          pk,
          sk: after ? 'AFTER#' + input.id + '#' + proposal : 'SHOT#' + input.id,
        });
        if (after) {
          const fresh = await store.get({ pk, sk: 'BOARD' });
          ensure(fresh?.version === current.version && fresh.after?.[input.id] === proposal, conflict, 409);
        }
        ensure(
          file &&
            file.ttl > now() &&
            file.ttl === current.ttl &&
            file.owner === current.owners[input.id] &&
            file.bytes instanceof Uint8Array,
          denied,
          404,
        );
        if (portal) await context.recheck(Math.min(current.ttl, member.ttl), grant, project);
        return json({ screenshot: Buffer.from(file.bytes).toString('base64') });
      }
      if (read) {
        const reminders = portal && reminderEnabled(registry) ? await reminderSettings(ctx) : null;
        const instantAlerts = portal && followup ? await portalAlerts(ctx) : null;
        if (portal) await context.recheck(Math.min(current.ttl ?? Infinity, member.ttl), grant, project);
        const tickets = board.list(operator).filter((t) => operator || mine(t));
        if (human && site?.enabled)
          for (const t of tickets)
            if (t.roundId !== undefined && testingMode(registry, site, t)) t.testingCheck = true;
        if (followup && current.after)
          for (const t of tickets)
            if (current.after[t.id] && ['awaiting', 'done'].includes(t.status)) t.hasAfterScreenshot = true;
        if (followup && current.shots)
          for (const t of tickets) if (current.shots.includes(t.id)) t.hasScreenshot = true;
        if (operator && current.work) {
          for (const t of tickets) if (current.work[t.id]) t.workVersion = current.work[t.id].workVersion;
        }
        let admin;
        if (manager) {
          const roster = await store.get(rosterKey);
          const clients = publicClients(roster);
          const aliases = new Map(roster?.clients.map((c) => [hash(pk + '#' + c.sub), c.alias]));
          for (const t of tickets) {
            const plan = current.work?.[t.id];
            if (human && site.enabled && eligibleDraft(t) && !reserved(current, t)) t.releaseDraft = true;
            if (plan && (plan.priority || plan.due || plan.issue || plan.pr)) {
              t.plan = {
                due: plan.due,
                priority: plan.priority,
                hasIssue: !!plan.issue,
                hasPr: !!plan.pr,
              };
            }
            const alias = aliases.get(current.owners[t.id]);
            if (alias) t.clientAlias = alias;
          }
          admin = {
            projects: registry.projects,
            ...(enabled && { portal: true }),
            ...(registry.invitations === true && send && { invitations: true }),
            ...(permanent && { username: session.username }),
            clients,
            clientVersion: roster?.version ?? 0,
            landingOrigin: registry.landingOrigin,
            endsAt: window?.endsAt,
          };
        }
        return json({
          project,
          ...(admin && { admin }),
          ...(rounds && {
            rounds: roundView(
              current,
              tickets,
              operator,
              manager && site.enabled && !(window?.endsAt <= now()),
            ),
            ...((!operator || (human && !manager)) &&
              site.enabled && {
                reviewSite: {
                  domain: site.domain,
                  ...(site.application
                    ? { application: true, origin: 'https://' + site.domain }
                    : { origin: registry.landingOrigin }),
                },
              }),
          }),
          ...(followup && { screenshots: true }),
          ...(followup && rounds && { comparison: true }),
          ...(reminders && { reminders }),
          ...(instantAlerts && { instantAlerts }),
          ...(alerts && (!window || window.endsAt > now()) && { alerts: await preferences(ctx) }),
          title: cat.title,
          pages: pages.filter((p) => operator || p.id !== 'intake'),
          tickets,
          role,
          csrf: session.csrf,
          expires: Math.min(session.ttl, permanent ? Infinity : member.ttl, current.ttl ?? Infinity) * 1000,
          ...(stage === 'testing' && existing && { endsAt: current.ttl }),
          stage,
        });
      }
      await store.limit('WRITE#' + who, 45);
      let result, bytes, testingKind;
      const ticket = current.tickets.find((t) => t.id === input.id);
      const priorStatus = ticket?.status;
      const changingRound = path === '/api/rounds';
      const importing = path === '/api/import';
      if (changingRound) {
        ensure(rounds && manager && site.enabled, denied, 403);
        result = changeRound(current, input);
      } else if (importing || path === '/api/report') {
        ensure(importing === operator, denied, 403);
        let key, report;
        if (importing) {
          exact(input, ['ref', 'summary']);
          ensure(typeof input.ref === 'string' && /^[a-f0-9]{64}$/.test(input.ref));
          key = hash('confirmed:' + input.ref);
          report = {
            page: 'intake',
            target: 'confirmed',
            kind: 'change',
            impact: 'medium',
            actual: '',
            expected: input.summary,
            width: 200,
          };
        } else {
          ensure(typeof headers['idempotency-key'] === 'string' && uuid.test(headers['idempotency-key']));
          ensure(input.page !== 'intake', denied, 403);
          key = hash(who + ':' + headers['idempotency-key'].toLowerCase());
          const { screenshot, ...fields } = input;
          if (screenshot !== undefined) {
            ensure(followup, denied, 403);
            bytes = sanitizeShot(screenshot);
          }
          report = fields;
        }
        const digest = hash(
          JSON.stringify(
            Object.entries(bytes ? { ...report, screenshot: hash(bytes) } : report).sort(([a], [b]) =>
              a.localeCompare(b),
            ),
          ),
        );
        const seen = current.receipts[key];
        if (seen) {
          if (portal) await context.recheck(Math.min(current.ttl ?? Infinity, member.ttl), grant, project);
          ensure(seen.digest === digest, conflict, 409);
          return json({ id: seen.id, status: 'new' });
        }
        let roundId;
        if (!importing && rounds) {
          roundId = intakeRound(current, report.roundId);
          delete report.roundId;
        }
        result = board.report(report, crypto.randomUUID(), roundId);
        if (bytes) (current.shots ??= []).push(result.id);
        current.owners[result.id] = importing ? 'integration' : who;
        current.receipts[key] = { id: result.id, digest };
      } else {
        ensure(['/api/ask', '/api/answer', '/api/update', '/api/decision'].includes(path), denied, 404);
        ensure(typeof input.id === 'string' && /^QA-\d{3}$/.test(input.id), denied, 404);
        if (path === '/api/answer' || path === '/api/decision') {
          ensure(!operator && mine(input), denied, 403);
          writable(current, ticket);
          if (path === '/api/decision') {
            ensure(rounds, denied, 403);
            result = board.decide(input);
          } else result = board.answer(input);
        } else {
          ensure(operator, denied, 403);
          writable(current, ticket);
          ensure(current.owners[input.id] !== 'integration' || path !== '/api/ask', denied, 409);
          if (path === '/api/update' && testing) {
            ensure((input.workVersion ?? 0) === (current.work?.[input.id]?.workVersion ?? 0), conflict, 409);
            if (
              input.status === 'awaiting' &&
              ticket?.roundId !== undefined &&
              testingMode(registry, site, ticket)
            ) {
              ensure(human && site.enabled, denied, 403);
              ensure(ticket.status === 'verify' && ticket.revision === input.revision, conflict, 409);
              testingKind = (await checkTesting(checkContext, current, ticket, input)).kind;
              delete input.reviewed;
              delete input.testingStamp;
            }
            delete input.workVersion;
          }
          if (path === '/api/update' && Object.hasOwn(input, 'afterScreenshot')) {
            ensure(
              rounds && followup && input.status === 'awaiting' && ticket?.roundId !== undefined,
              denied,
              403,
            );
            bytes = sanitizeShot(input.afterScreenshot);
            delete input.afterScreenshot;
          }
          result = path === '/api/ask' ? board.ask(input) : board.update(input);
          if (bytes) (current.after ??= {})[result.id] = result.revision;
        }
      }
      // Only the current proposal or its final approval may expose the result.
      // A withdrawal or adjustment invalidates it even if the next proposal has no file.
      if (current.after?.[result.id] && !bytes && !(path === '/api/decision' && result.status === 'done'))
        delete current.after[result.id];
      current.tickets = board.list(true).map((t) => (t.page === 'intake' ? { ...t, width: null } : t));
      current.lastTicket = board.lastTicket;
      let assignmentId;
      if (testing && registry && path === '/api/update' && ticket) {
        const next = current.tickets.find((t) => t.id === ticket.id);
        if (next.assignee !== ticket.assignee) {
          const plan = ((current.work ??= {})[ticket.id] ??= { workVersion: 0 });
          assignmentId = recordAssignment(registry, ticket.assignee, next, plan);
        }
      }
      if (stage === 'testing') {
        if (!existing) current.ttl = now() + windowSeconds;
        ensure(current.ttl > now(), expired, 410);
      }
      boardCapacity(current);
      await store.save(
        current,
        session,
        grant,
        {
          actor: who,
          action: path.slice(5),
          ticket: result.id,
          revision: result.revision,
          status: result.status,
          ...(testingKind && { testingKind }),
          at: new Date().toISOString(),
          ...(stage === 'testing' && { ttl: current.ttl }),
        },
        registry?.version,
        bytes
          ? {
              pk,
              sk: path === '/api/update' ? 'AFTER#' + result.id + '#' + result.revision : 'SHOT#' + result.id,
              bytes,
              owner: current.owners[result.id],
              ttl: current.ttl,
            }
          : undefined,
      );
      if (assignmentId)
        await notifyAssignment(
          { ...ctx, assignmentId },
          current.tickets.find((t) => t.id === result.id),
        ).catch(() => {});
      // An SES outage cannot roll back a ticket or turn a committed write into a retry.
      let delivery;
      if (followup && registry.invitations === true && notify && !importing && !changingRound) {
        delivery = await deliver(ctx, {
          action: path.slice(5),
          id: result.id,
          revision: result.revision,
          status: result.status,
          owner: current.owners[result.id],
          priorStatus,
        }).catch(() => 'unconfirmed');
      }
      return json(
        changingRound
          ? { ok: true, ...result }
          : {
              id: result.id,
              status: result.status,
              ...(path === '/api/update' &&
                result.status === 'awaiting' && { delivery: delivery ?? 'skipped' }),
            },
      );
    } catch (error) {
      const known = error instanceof Refusal;
      const collision = error?.name === 'TransactionCanceledException';
      return {
        ...(landingHeaders && { headers: landingHeaders }),
        statusCode: known ? error.status : collision ? 409 : 503,
        body: JSON.stringify({
          error: known ? error.message : collision ? conflict : 'Servicio temporalmente no disponible.',
        }),
      };
    }
  };
}
