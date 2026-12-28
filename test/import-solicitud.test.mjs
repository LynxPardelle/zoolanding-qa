import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { importSolicitud } from '../scripts/import-solicitud.mjs';
import { createSolicitudesBridge } from '../src/integrations/solicitudes.mjs';

const origin = 'https://qa.example.invalid';
const mapping = {
  tenantId: 'sandbox',
  projectId: 'landing',
  recipientPolicyId: 'review',
  qaProjectId: 'example',
};
const summary = 'Comprobar que el botón funciona en la demo.';

async function fixture(t) {
  const previous = process.env.QA_ADMIN_ORIGINS;
  t.after(() => {
    if (previous === undefined) delete process.env.QA_ADMIN_ORIGINS;
    else process.env.QA_ADMIN_ORIGINS = previous;
  });
  process.env.QA_ADMIN_ORIGINS = 'https://other.example.invalid, ' + origin;
  const { qaProjectId: project, ...source } = mapping;
  const events = [
    {
      ...source,
      type: 'proposal.review_requested.v1',
      version: 1,
      requestId: randomUUID(),
      eventId: randomUUID(),
      textCount: 1,
      imageCount: 0,
      scopeCount: 0,
    },
  ];
  const bridge = createSolicitudesBridge({
    mappings: [mapping],
    readOutbox: () => events,
    authorize: () => true,
  });
  const [{ ref }] = await bridge.list();
  const cookie = '__Host-qa=' + randomBytes(32).toString('hex');
  const csrf = randomBytes(32).toString('hex');
  const username = 'reviewer';
  const password = randomUUID();
  const receipt = { id: 'QA-001', status: 'new' };
  const calls = [];
  const handlers = {
    login: () =>
      Response.json(
        { csrf, role: 'operator' },
        { headers: { 'set-cookie': cookie + '; Path=/; Secure; HttpOnly; SameSite=Strict' } },
      ),
    import: () => Response.json({ ...receipt, note: 'omit' }, { status: 201 }),
    logout: () => new Response(null, { status: 204 }),
  };
  async function fetchImpl(url, options) {
    const endpoint = new URL(url).pathname.split('/').at(-1);
    calls.push({ endpoint, url, ...options, body: JSON.parse(options.body) });
    return handlers[endpoint]();
  }
  return {
    args: { bridge, ref, project, summary, apiOrigin: origin, username, password, fetchImpl },
    calls,
    handlers,
    receipt,
    cookie,
    csrf,
    events,
  };
}

test('one explicit selection uses a fresh QA login, a minimal import and a final logout', async (t) => {
  const { args, receipt, calls, csrf, cookie } = await fixture(t);
  assert.deepEqual(await importSolicitud(args), receipt);
  assert.deepEqual(
    calls.map((c) => c.endpoint),
    ['login', 'import', 'logout'],
  );
  const { project, username, password, ref } = args;
  assert.deepEqual(
    calls.map((c) => c.body),
    [{ username, password, project }, { ref, summary, project }, { project }],
  );
  for (const call of calls) {
    assert.equal(call.url, origin + '/api/' + call.endpoint);
    assert.equal(call.method, 'POST');
    assert.equal(call.redirect, 'error');
    assert.equal(call.credentials, 'omit');
    assert.ok(call.signal instanceof AbortSignal);
    assert.deepEqual(call.headers, {
      'content-type': 'application/json',
      origin,
      ...(call.endpoint === 'login' ? {} : { cookie, 'x-qa-csrf': csrf }),
    });
  }
});

test('deny unpinned origins and invalid selections before sending credentials', async (t) => {
  const { args, calls } = await fixture(t);
  for (const apiOrigin of [
    'http://qa.example.invalid',
    origin + '.other.invalid',
    origin + '/',
    origin + '/api',
    origin + '?x',
    origin + '#x',
    'https://operator@qa.example.invalid',
    origin + ':8080',
  ])
    await assert.rejects(importSolicitud({ ...args, apiOrigin }));
  await assert.rejects(importSolicitud({ ...args, project: 'elsewhere' }));
  await assert.rejects(importSolicitud({ ...args, summary: '' }));
  delete process.env.QA_ADMIN_ORIGINS;
  await assert.rejects(importSolicitud(args));
  assert.equal(calls.length, 0);
});

test('do not forward malformed login sessions, redirects or provider messages', async (t) => {
  const { args, handlers, calls, cookie, csrf } = await fixture(t);
  const attributes = '; Secure; HttpOnly; Path=/';
  for (const login of [
    () => Response.json({ csrf }, { headers: { 'set-cookie': cookie } }),
    () =>
      Response.json(
        { csrf },
        { headers: { 'set-cookie': cookie + attributes + '; Domain=example.invalid' } },
      ),
    () => Response.json({ csrf: 'invalid' }, { headers: { 'set-cookie': cookie + attributes } }),
    () => ({ redirected: true, ok: true }),
    () => new Response(args.password, { status: 403 }),
    () => {
      throw new Error(args.password);
    },
  ]) {
    handlers.login = login;
    await assert.rejects(importSolicitud(args), { message: 'No se pudo verificar la sesión de QA.' });
  }
  assert.ok(calls.every((c) => c.endpoint === 'login'));
});

test('a non-operator session is closed without sending the summary', async (t) => {
  const { args, calls, handlers, csrf, cookie } = await fixture(t);
  handlers.login = () =>
    Response.json(
      { csrf, role: 'reporter' },
      {
        headers: { 'set-cookie': cookie + '; Path=/; Secure; HttpOnly; SameSite=Strict' },
      },
    );
  await assert.rejects(importSolicitud(args), /acceso de operador/);
  assert.deepEqual(
    calls.map((c) => c.endpoint),
    ['login', 'logout'],
  );
});

test('a source revision removed during login cannot be imported, and the QA session is closed', async (t) => {
  const { args, handlers, calls, events } = await fixture(t);
  const login = handlers.login;
  handlers.login = () => {
    events.length = 0;
    return login();
  };
  await assert.rejects(importSolicitud(args), { status: 404 });
  assert.deepEqual(
    calls.map((c) => c.endpoint),
    ['login', 'logout'],
  );
});

test('unknown receipts and transport failures trigger logout and suppress upstream data', async (t) => {
  const { args, handlers, calls, cookie, csrf } = await fixture(t);
  for (const failure of [
    () => {
      throw new Error(cookie);
    },
    () => new Response(csrf, { status: 500 }),
    () => Response.json({ id: 'QA-001', status: 'deployed' }),
    () => Response.json({ id: args.password, status: 'new' }),
  ]) {
    handlers.import = failure;
    await assert.rejects(importSolicitud(args), /^Error: No se confirmó la importación/);
    assert.equal(calls.at(-1).endpoint, 'logout');
  }
});

test('logout failure distinguishes a confirmed write from uncertainty', async (t) => {
  const { args, handlers } = await fixture(t);
  handlers.logout = () => new Response(null, { status: 503 });
  await assert.rejects(importSolicitud(args), /^Error: La tarea quedó registrada/);
  handlers.import = () => new Response(null, { status: 503 });
  await assert.rejects(importSolicitud(args), /^Error: Comprueba el tablero/);
});

test('QA service authenticates, imports exactly once and closes sessions with no network', async (t) => {
  const { createService } = await import('../src/service.mjs');
  const { args, receipt } = await fixture(t);
  const sub = randomUUID();
  const sessions = new Map();
  let board;
  let writes = 0;
  const store = {
    async limit() {},
    async put(session) {
      sessions.set(session.pk, session);
    },
    async drop(key) {
      sessions.delete(key.pk);
    },
    async get({ pk, sk }) {
      if (sk === 'AUTH') return sessions.get(pk);
      if (pk !== 'PROJECT#sandbox#example') return;
      if (sk === 'MEMBER#' + sub)
        return { role: 'operator', active: true, ttl: Math.floor(Date.now() / 1000) + 60 };
      if (sk === 'BOARD') return structuredClone(board);
    },
    async save(record) {
      board = structuredClone(record);
      writes++;
    },
  };
  const auth = {
    async login(user, pass) {
      return user === args.username && pass === args.password ? sub : null;
    },
  };
  const api = createService({ origin, stage: 'development', store, auth });
  args.fetchImpl = async (url, { method, headers, body }) => {
    const res = await api({
      path: new URL(url).pathname,
      method,
      headers,
      raw: body,
      cookies: headers.cookie ? [headers.cookie] : [],
    });
    return new Response(res.body, {
      status: res.statusCode,
      headers: res.cookies ? { 'set-cookie': res.cookies[0] } : {},
    });
  };
  assert.deepEqual(await importSolicitud(args), receipt);
  assert.deepEqual(await importSolicitud(args), receipt);
  await assert.rejects(importSolicitud({ ...args, summary: 'Una tarea distinta.' }), /No se confirmó/);
  assert.equal(sessions.size, 0);
  assert.equal(writes, 1);
  assert.equal(board.tickets[0].expected, summary);
  assert.equal(board.owners[receipt.id], 'integration');
  assert.equal(JSON.stringify(board).includes(args.password), false);
});
