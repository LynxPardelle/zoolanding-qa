// Explicit, opt-in development qualification. Uses no existing logins or application data.
import assert from 'node:assert/strict';
import { provisionPilot } from '../scripts/pilot-accounts.mjs';
import { randomUUID } from 'node:crypto';
const p = await provisionPilot();
try {
  async function session(person, project) {
    let cookie, csrf;
    const call = async (path, input, key) => {
      const h = { origin: p.origin, 'content-type': 'application/json' };
      if (cookie) h.cookie = cookie;
      if (csrf) h['x-qa-csrf'] = csrf;
      if (key) h['idempotency-key'] = key;
      const response = await fetch(p.origin + '/api/' + path + (input ? '' : '?project=' + project), {
        redirect: 'error',
        method: input ? 'POST' : 'GET',
        headers: h,
        body: input ? JSON.stringify({ project, ...input }) : undefined,
      });
      const data = await response.json();
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      csrf = data.csrf ?? csrf;
      return { code: response.status, data };
    };
    const { username, password } = p[person];
    const login = await call('login', { username, password });
    return { call, code: login.code };
  }
  for (const [user, project] of [
    ['reporter', 'example'],
    ['operator', 'example'],
    ['otherReporter', 'zooberiah'],
    ['otherOperator', 'zooberiah'],
  ]) {
    assert.equal((await session(user, project)).code, 403);
  }
  const a = await session('otherReporter', 'example'),
    b = await session('otherOperator', 'example');
  assert.equal(a.code, 200);
  assert.equal(b.code, 200);
  const key = randomUUID();
  const request = {
    page: 'home',
    target: 'save',
    width: 390,
    impact: 'low',
    kind: 'change',
    actual: '',
    expected: 'Comprobación de aislamiento en desarrollo.',
  };
  const r = await a.call('report', request, key);
  console.log('Cloud submission', r.code, r.data.error || 'ok');
  assert.equal(r.code, 200);
  assert.equal((await a.call('report', request, key)).data.id, r.data.id);
  assert.equal((await a.call('report', { ...request, width: 391 }, key)).code, 409);
  const { id } = r.data;
  assert.equal((await a.call('ask', { id, revision: 1, question: '¿Se revisó?' })).code, 403);
  const internal = {
    id,
    revision: 1,
    status: 'doing',
    assignee: 'Equipo QA',
    note: 'Uso interno',
    evidence: '',
  };
  const edited = await b.call('update', internal);
  assert.equal(edited.code, 200);
  assert.equal((await b.call('update', internal)).code, 409);
  const mine = await a.call('state');
  assert.equal(mine.data.tickets.length, 1);
  assert.ok(!('note' in mine.data.tickets[0]));
  assert.equal(mine.data.tickets[0].status, 'doing');
  assert.equal((await b.call('update', { ...internal, revision: 2, status: 'verify' })).code, 200);
  assert.equal(
    (
      await b.call('update', {
        ...internal,
        revision: 3,
        status: 'done',
        evidence: 'Verificación funcional con identidades de ejemplo.',
      })
    ).code,
    200,
  );
  assert.equal((await a.call('logout', {})).code, 200);
  assert.equal((await b.call('logout', {})).code, 200);
  console.log(
    'Development: two isolated tenants, private fields, stale versions, idempotency and status transitions OK',
  );
} finally {
  await p.close();
  console.log('Test memberships revoked and accounts removed');
}
