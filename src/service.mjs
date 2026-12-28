import { Board } from './board.mjs';
import { hash, nonce, ensure, exact, denied, parseBody, Refusal } from './validation.mjs';
import { resolveProject } from './catalog.mjs';
const sessionName = '__Host-qa';
const json = (value, cookie) => ({
  statusCode: 200,
  body: JSON.stringify(value),
  ...(cookie ? { cookies: [cookie] } : {}),
});
const cookie = (id, seconds) =>
  sessionName + '=' + id + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + seconds;
const conflict = 'La tarea cambió. Actualiza antes de continuar.';
const uuid = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const versionId = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const now = () => Math.floor(Date.now() / 1000);
const windowSeconds = 30 * 24 * 60 * 60;
const expired = 'Esta ronda de pruebas terminó. Contacta al equipo para solicitar otro espacio de revisión.';

function authorized(member, stage) {
  if (
    member?.active !== true ||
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

export function createService({ store, auth, origin, stage }) {
  return async function api({ method, path, headers, raw, cookies = [], query = '', source = '' }) {
    try {
      const read = method === 'GET' && path === '/api/state';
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
      if (read) ensure(params.size === 1 && params.has('project'));
      const body = read ? { project: params.get('project') } : parseBody(raw);
      const { project, ...input } = body;
      const cat = resolveProject(project, stage);
      ensure(cat && (stage !== 'testing' || project === 'zooberiah'), denied, 403);
      const { pk, pages } = cat;
      const matching = cookies
        .flatMap((row) => row.split(/;\s*/))
        .filter((v) => v.startsWith(sessionName + '='));
      const token = matching.length === 1 ? matching[0].slice(sessionName.length + 1) : '';
      const sessionKey = { pk: 'SESSION#' + hash(token), sk: 'AUTH' };
      if (path === '/api/login') {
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
        const sub = await auth.login(input.username, input.password);
        ensure(sub, denied, 401);
        const member = await store.get({ pk, sk: 'MEMBER#' + sub });
        ensure(authorized(member, stage), denied, 403);
        if (/^[a-f0-9]{64}$/.test(token)) await store.drop(sessionKey);
        const key = nonce(),
          csrf = nonce(),
          ttl = Math.min(now() + 1800, member.ttl);
        await store.put({
          pk: 'SESSION#' + hash(key),
          sk: 'AUTH',
          sub,
          project,
          csrf,
          role: member.role,
          ...(member.grantVersion && { grantVersion: member.grantVersion }),
          ttl,
        });
        return json({ role: member.role, csrf, expires: ttl * 1000 }, cookie(key, ttl - now()));
      }
      ensure(/^[a-f0-9]{64}$/.test(token), denied, 401);
      const session = await store.get(sessionKey);
      ensure(session && session.ttl > now() && session.project === project, denied, 401);
      if (!read) ensure(headers['x-qa-csrf'] === session.csrf, denied, 403);
      if (path === '/api/logout') {
        exact(input, []);
        await store.drop(sessionKey);
        return json({ ok: true }, cookie('', 0));
      }
      const { sub, role } = session,
        operator = role === 'operator';
      const grant = { pk, sk: 'MEMBER#' + sub };
      const member = await store.get(grant);
      ensure(
        authorized(member, stage) && member.role === role && member.grantVersion === session.grantVersion,
        denied,
        403,
      );
      const key = { pk, sk: 'BOARD' };
      let existing = await store.get(key);
      if (stage === 'testing') {
        // A permanent, content-free marker fences this namespace even after asynchronous TTL deletion.
        const window = await store.get({ pk, sk: 'PILOT_WINDOW' });
        if (!existing && window) existing = await store.get(key); // Concurrent first report.
        if (window || existing)
          ensure(
            existing &&
              Number.isSafeInteger(existing.ttl) &&
              existing.ttl > now() &&
              existing.ttl === window?.endsAt,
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
      const who = hash(pk + '#' + sub);
      const mine = (t) => current.owners[t.id] === who;
      if (read) {
        const tickets = board.list(operator).filter((t) => operator || mine(t));
        return json({
          project,
          title: cat.title,
          pages: pages.filter((p) => operator || p.id !== 'intake'),
          tickets,
          role,
          csrf: session.csrf,
          expires: Math.min(session.ttl, member.ttl, current.ttl ?? Infinity) * 1000,
          ...(stage === 'testing' && existing && { endsAt: current.ttl }),
          stage,
        });
      }
      await store.limit('WRITE#' + who, 45);
      let result;
      const importing = path === '/api/import';
      if (importing || path === '/api/report') {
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
          report = input;
        }
        const digest = hash(JSON.stringify(Object.entries(report).sort(([a], [b]) => a.localeCompare(b))));
        const seen = current.receipts[key];
        if (seen) {
          ensure(seen.digest === digest, conflict, 409);
          return json({ id: seen.id, status: 'new' });
        }
        result = board.report(report, crypto.randomUUID());
        current.owners[result.id] = importing ? 'integration' : who;
        current.receipts[key] = { id: result.id, digest };
      } else {
        ensure(['/api/ask', '/api/answer', '/api/update'].includes(path), denied, 404);
        ensure(typeof input.id === 'string' && /^QA-\d{3}$/.test(input.id), denied, 404);
        if (path === '/api/answer') {
          ensure(!operator && mine(input), denied, 403);
          result = board.answer(input);
        } else {
          ensure(operator, denied, 403);
          ensure(current.owners[input.id] !== 'integration' || path !== '/api/ask', denied, 409);
          result = path === '/api/ask' ? board.ask(input) : board.update(input);
        }
      }
      current.tickets = board.list(true).map((t) => (t.page === 'intake' ? { ...t, width: null } : t));
      current.lastTicket = board.lastTicket;
      if (stage === 'testing') {
        if (!existing) current.ttl = now() + windowSeconds;
        ensure(current.ttl > now(), expired, 410);
      }
      ensure(
        Buffer.byteLength(JSON.stringify(current)) < 330000,
        'Límite del piloto alcanzado. Contacta al equipo.',
        409,
      );
      await store.save(current, session, grant, {
        actor: who,
        action: path.slice(5),
        ticket: result.id,
        revision: result.revision,
        status: result.status,
        at: new Date().toISOString(),
        ...(stage === 'testing' && { ttl: current.ttl }),
      });
      return json({ id: result.id, status: result.status });
    } catch (error) {
      const known = error instanceof Refusal;
      const collision = error?.name === 'TransactionCanceledException';
      return {
        statusCode: known ? error.status : collision ? 409 : 503,
        body: JSON.stringify({
          error: known ? error.message : collision ? conflict : 'Servicio temporalmente no disponible.',
        }),
      };
    }
  };
}
