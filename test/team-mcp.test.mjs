import test from 'node:test';
import assert from 'node:assert/strict';
import { teamMcp } from '../src/integrations/team-mcp.mjs';

const origin = 'https://qa.example.test';
const modern = '2026-07-28';
const first = { project: 'taller', id: 'QA-001', revision: 2 };
function fixture() {
  const ticket = {
    id: first.id,
    revision: first.revision,
    status: 'new',
    impact: 'medium',
    activity: 'reply',
    waiting: false,
    assigned: false,
    adjustments: false,
    approved: false,
    read: false,
    updatedAt: '2026-04-20T09:15:27.000Z',
    title: 'Private conversation',
    assignee: 'Private owner',
    actual: 'Private issue',
    note: 'Private note',
    summary: 'Private summary',
    evidence: 'Private files',
    screenshot: 'Private image',
  };
  return [
    { id: 'empty', enabled: true, tickets: [] },
    {
      id: 'taller',
      title: 'Private project',
      domain: 'private.example.test',
      enabled: true,
      tickets: [
        ticket,
        { ...ticket, id: 'QA-002', status: 'done', activity: 'approved', approved: true },
        { ...ticket, id: 'QA-003', status: 'blocked', activity: 'question', waiting: true },
      ],
    },
    {
      id: 'studio',
      enabled: false,
      tickets: [
        { ...ticket, status: 'doing', impact: 'low', activity: 'adjustments', adjustments: true, read: true },
        { ...ticket, id: 'QA-002', status: 'blocked', activity: 'blocked' },
      ],
    },
    { id: 'unavailable', enabled: true, unreadable: true, tickets: [ticket] },
    { id: 'expired', enabled: true, endsAt: 1, tickets: [ticket] },
  ];
}

function harness(options = {}) {
  const calls = [];
  const context = {
    origin,
    snapshot: async () => {
      calls.push('snapshot');
      return fixture();
    },
    mark: async (args) => {
      calls.push({ mark: args });
      return { ok: true, note: 'Private reminder' };
    },
    prepare: async (args) => {
      calls.push({ prepare: args });
      return {
        url:
          origin +
          '/assistants#project=' +
          args.project +
          '&ticket=' +
          args.id +
          '&revision=' +
          args.revision +
          '&status=' +
          args.status,
        title: 'Private',
      };
    },
    ...options,
  };
  async function rpc(method, params = {}, headers = {}, id = 1) {
    const raw = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    const response = await teamMcp({ ...context, raw, headers });
    const json = JSON.parse(response.body);
    assert.equal(json.jsonrpc, '2.0');
    assert.equal(json.id, id);
    assert.doesNotMatch(response.body, /private |private\.example|external\.example|session-id|@/i);
    return { ...json, statusCode: response.statusCode };
  }
  const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result;
  return { calls, rpc, call };
}
function data(result) {
  assert.equal(result.isError, false);
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  return result.structuredContent;
}

test('handshake clients negotiate a supported version, ping, list tools and acknowledge notifications without a board read', async () => {
  const { rpc, calls } = harness();
  for (const v of ['2025-03-26', '2025-06-18', '2025-11-25', 'future']) {
    const { result } = await rpc(
      'initialize',
      { protocolVersion: v, capabilities: {}, clientInfo: { name: 'Demo', version: '1' } },
      {},
      'request',
    );
    assert.deepEqual(result.capabilities, { tools: {} });
    assert.equal(result.protocolVersion, v === 'future' ? '2025-11-25' : v);
    assert.equal(result.serverInfo.name, 'zooberiah-qa');
  }
  const n = await teamMcp({ raw: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  assert.equal(n.statusCode, 202);
  assert.equal(n.body, '');
  assert.deepEqual((await rpc('ping')).result, {});
  const { tools } = (await rpc('tools/list')).result;
  assert.deepEqual(
    tools.map((t) => t.name),
    ['qa_list_projects', 'qa_list_tickets', 'qa_get_work_context', 'qa_list_implementation'],
  );
  assert.deepEqual(tools[2].inputSchema.required, ['project', 'id']);
  assert.deepEqual(tools[2]._meta.securitySchemes[0].scopes, ['qa.read']);
  assert.ok(tools.every((t) => t.inputSchema.additionalProperties === false && t.annotations.readOnlyHint));
  assert.equal(
    (await rpc('tools/call', { name: 'qa_mark_read', arguments: { ...first, read: true } })).error.code,
    -32602,
  );
  assert.equal(
    (await rpc('tools/call', { name: 'qa_prepare_status', arguments: { ...first, status: 'doing' } })).error
      .code,
    -32602,
  );
  assert.equal((await rpc('tools/call', { name: 'email' })).error.code, -32602);
  assert.equal((await rpc('publish')).error.code, -32601);
  assert.equal(calls.length, 0);
});

test('current MCP supports stateless discovery and validates all standard header mirrors before dispatch', async () => {
  const { rpc, calls } = harness({ canWrite: true });
  const headers = { 'mcp-protocol-version': modern, 'mcp-method': 'server/discover' };
  const params = {
    _meta: {
      'io.modelcontextprotocol/protocolVersion': modern,
      'io.modelcontextprotocol/clientCapabilities': {},
    },
  };
  const { result } = await rpc('server/discover', params, headers);
  assert.ok(result.supportedVersions.includes(modern));
  assert.equal(result.resultType, 'complete');
  assert.equal(result.cacheScope, 'private');
  assert.equal(result.ttlMs, 0);
  assert.equal(result._meta['io.modelcontextprotocol/serverInfo'].name, 'zooberiah-qa');
  const schema = (await rpc('tools/list', params, { ...headers, 'mcp-method': 'tools/list' })).result;
  assert.equal(schema.tools.length, 6);
  assert.equal(schema.tools[3].annotations.readOnlyHint, true);
  assert.deepEqual(schema.tools[3]._meta.securitySchemes[0].scopes, ['qa.read']);
  assert.equal(schema.tools[4].annotations.readOnlyHint, false);
  assert.deepEqual(schema.tools[5].inputSchema.required, ['project', 'id', 'revision', 'status']);
  const command = { ...params, name: 'qa_mark_read', arguments: { ...first, read: true } };
  const mcp = { ...headers, 'mcp-method': 'tools/call', 'mcp-name': command.name };
  for (const changes of [
    { 'mcp-name': 'qa_list_tickets' },
    { 'mcp-name': undefined },
    { 'mcp-method': 'ping' },
    { 'mcp-protocol-version': '2025-11-25' },
  ]) {
    const e = await rpc('tools/call', command, { ...mcp, ...changes });
    assert.equal(e.statusCode, 400);
    assert.equal(e.error.code, -32020);
  }
  const badVersion = '2030-01-01';
  const unsupported = await rpc(
    'tools/call',
    { ...command, _meta: { ...params._meta, 'io.modelcontextprotocol/protocolVersion': badVersion } },
    { ...mcp, 'mcp-protocol-version': badVersion },
  );
  assert.equal(unsupported.error.code, -32022);
  assert.equal(unsupported.error.data.requested, badVersion);
  assert.deepEqual(unsupported.error.data.supported, result.supportedVersions);
  assert.equal(calls.length, 0);
  const encoded = '=?base64?' + Buffer.from(command.name).toString('base64') + '?=';
  const updated = await rpc('tools/call', command, { ...mcp, 'mcp-name': encoded });
  assert.equal(updated.result.resultType, 'complete');
  assert.deepEqual(data(updated.result), { ...first, read: true, ok: true });
  assert.deepEqual(calls, ['snapshot', { mark: command.arguments }]);
});

function workFixture() {
  const p = fixture()[1];
  p.endsAt = Math.floor(Date.now() / 1000) + 1200;
  p.repos = ['Team/First', 'Team/Second'];
  p.tickets = [
    {
      ...p.tickets[0],
      workVersion: 4,
      due: '2028-02-29',
      priority: 'high',
      issue: 'https://github.com/Team/Second/issues/15',
      issueState: 'closed',
      pr: 'https://github.com/Team/Second/pull/39',
      prState: 'merged',
      checkedAt: '2026-05-01T10:00:00.000Z',
      developmentState: 'validation',
      deployment: {
        environment: 'testing',
        state: 'success',
        checkedAt: '2026-05-01T10:01:00.000Z',
        url: 'https://external.example/',
        details: 'Private details',
      },
    },
  ];
  return p;
}
const request = { project: first.project, id: first.id };
const contextTool = 'qa_get_work_context';

test('execution tools require both management and the distinct grant, validate bounds and omit private fields', async () => {
  const start = 'qa_start_execution',
    report = 'qa_report_execution';
  const target = { ...first, workVersion: 4 };
  const progress = {
    ...target,
    executionId: '00000000-0000-4000-8000-000000000001',
    sequence: 1,
    status: 'testing',
    passed: 100000,
    failed: 0,
    skipped: 0,
  };
  const execution = {
    ...progress,
    assistant: 'Claude',
    assistantMode: 'implement',
    stale: false,
    startedAt: '2026-04-20T09:15:27.000Z',
    updatedAt: '2026-04-20T09:16:27.000Z',
    owner: 'Private owner',
    summary: 'Private summary',
    history: [{ note: 'Private note' }],
  };
  for (const config of [{ canWrite: true }, { canExecute: true }, { canWrite: true, canExecute: 'true' }]) {
    const { call, rpc, calls } = harness(config);
    assert.ok(!(await rpc('tools/list')).result.tools.some((t) => t.name === start || t.name === report));
    assert.equal(await call(start, target), undefined);
    assert.equal(await call(report, progress), undefined);
    assert.deepEqual(calls, []);
  }
  const requests = [];
  const { call, rpc, calls } = harness({
    canWrite: true,
    canExecute: true,
    execution: async (args, start) => {
      requests.push({ args, start });
      return execution;
    },
  });
  const listed = (await rpc('tools/list')).result.tools.filter((t) => t.name === start || t.name === report);
  assert.equal(listed.length, 2);
  assert.ok(listed.every((t) => !t.annotations.readOnlyHint && !t.inputSchema.additionalProperties));
  assert.ok(!listed[1].inputSchema.required.includes('summary'));
  for (const bad of [
    { sequence: 0 },
    { sequence: '1' },
    { status: 'done' },
    { status: 'cancelled' },
    { summary: 'Private information' },
    { summary: '__proto__' },
    { summary: null },
    { failed: undefined },
    { passed: 100001 },
    { failed: -1 },
    { skipped: 0.01 },
    { executionId: 'Private note' },
    { assistant: 'Gemini' },
    { owner: 'other' },
    { workVersion: undefined },
    { project: 'x/y' },
  ])
    assert.equal((await call(report, { ...progress, ...bad })).isError, true);
  assert.equal((await call(start, { ...target, status: 'running' })).isError, true);
  assert.deepEqual(requests, []);
  const claim = data(await call(start, target));
  assert.equal(claim.executionId, progress.executionId);
  assert.equal(data(await call(report, progress)).sequence, 1);
  assert.deepEqual(requests, [
    { args: target, start: true },
    { args: progress, start: false },
  ]);
  assert.deepEqual(calls, []);
  const project = workFixture();
  project.tickets[0].execution = execution;
  const readOnly = harness({ snapshot: async () => [project] });
  assert.equal(data(await readOnly.call(contextTool, request)).execution.passed, 100000);
  const item = project.tickets[0];
  delete item.deployment;
  item.prState = 'draft';
  for (const [patch, expected] of [
    [{}, /activa/],
    [{ stale: true }, /anterior/],
    [{ status: 'review' }, /comprobar/],
    [{ status: 'cancelled' }, /actualizar el plan/],
  ]) {
    item.execution = { ...execution, ...patch };
    assert.match(data(await readOnly.call(contextTool, request)).nextStep, expected);
  }
  for (const bad of [
    { status: 'Private status' },
    { assistant: 'Private name' },
    { sequence: -1 },
    { executionId: 'Private owner' },
    { updatedAt: 'Private text' },
    { stale: 0 },
    { passed: -5 },
  ]) {
    project.tickets[0].execution = { ...execution, ...bad };
    assert.equal((await readOnly.call(contextTool, request)).isError, true);
  }
});

test('work context reads one project and separates GitHub deployment from the QA decision', async () => {
  const p = workFixture();
  const t = p.tickets[0];
  const { calls, call } = harness({
    snapshot: async (project) => {
      assert.equal(project, p.id);
      return [p];
    },
  });
  const result = data(await call(contextTool, request));
  assert.deepEqual(result, {
    ...first,
    workVersion: 4,
    implementationReady: false,
    enabled: true,
    status: 'new',
    priority: 'high',
    due: t.due,
    issue: { repositorySlot: 2, number: 15, state: 'closed' },
    pr: { repositorySlot: 2, number: 39, state: 'merged' },
    developmentState: 'validation',
    checkedAt: t.checkedAt,
    deployment: { environment: 'testing', state: 'success', checkedAt: t.deployment.checkedAt },
    nextStep: 'Comprueba el cambio en el ambiente indicado. La aprobación sigue en QA.',
    url: origin + '/projects?project=taller#work/QA-001',
  });
  t.deployment.state = 'failure';
  assert.match(data(await call(contextTool, request)).nextStep, /fallo/);
  t.deployment.state = 'pending';
  assert.match(data(await call(contextTool, request)).nextStep, /Espera/);
  delete t.deployment;
  const unknown = data(await call(contextTool, request));
  assert.equal(unknown.deployment, null);
  assert.match(unknown.nextStep, /Confirma el despliegue/);
  t.status = 'done';
  assert.match(data(await call(contextTool, request)).nextStep, /cerrada/);
  p.enabled = false;
  assert.match(data(await call(contextTool, request)).nextStep, /pausa/);
  assert.deepEqual(calls, []);
});

test('work context rejects unscoped input, unavailable boards and untrusted metadata', async () => {
  const { call, calls } = harness({ canWrite: true });
  for (const args of [
    {},
    { id: first.id },
    { project: first.project },
    first,
    { ...request, deploy: true },
    { ...request, id: 'QA-1' },
  ])
    assert.equal((await call(contextTool, args)).isError, true);
  assert.deepEqual(calls, []);
  const fails = async (rows) => {
    const op = harness({ snapshot: async () => rows });
    assert.equal((await op.call(contextTool, request)).isError, true);
  };
  const p = workFixture();
  for (const patch of [
    { endsAt: 1 },
    { id: 'another' },
    { unreadable: true },
    { tickets: [] },
    { repos: ['Team/First'] },
  ])
    await fails([{ ...p, ...patch }]);
  await fails([p, p]);
  const ticket = p.tickets[0];
  for (const patch of [
    { status: 'Private text' },
    { priority: 'Private text' },
    { due: '2028-02-30' },
    { developmentState: 'Private text' },
    { pr: 'https://external.example/' },
    { issue: 'https://github.com/Team/Third/issues/1' },
    { prState: 'Private text' },
    { deployment: { ...ticket.deployment, environment: 'Private text' } },
    { deployment: { ...ticket.deployment, state: 'Private text' } },
    { deployment: { ...ticket.deployment, checkedAt: 'Private text' } },
  ])
    await fails([{ ...p, tickets: [{ ...ticket, ...patch }] }]);
});

test('implementation inbox routes by validated assistant independently of the human alias', async () => {
  const site = workFixture();
  const ready = {
    ...site.tickets[0],
    prState: 'draft',
    developmentState: 'development',
    deployment: undefined,
  };
  site.tickets = [
    { ...ready, assistant: 'Claude', assistantMode: 'review' },
    { ...ready, id: 'QA-002', assignee: '', assistant: 'Gemini CLI', assistantMode: 'investigate' },
    { ...ready, id: 'QA-003', assignee: '' },
  ];
  const options = { me: ready.assignee, snapshot: async () => [site] };
  const { call, calls } = harness({ ...options, provider: 'Claude' });
  const query = async (args) => data(await call('qa_list_implementation', args));
  const result = await query({ assistant: 'current', assignment: 'mine' });
  assert.equal(result.total, 1);
  assert.equal(result.tasks[0].assistantMode, 'review');
  assert.equal(result.tasks[0].assistant, 'Claude');
  assert.equal((await query({ assistant: 'Gemini CLI' })).tasks[0].id, 'QA-002');
  assert.equal((await query({ assistant: 'Gemini' })).total, 0);
  assert.equal((await query({ assistant: 'unassigned' })).tasks[0].id, 'QA-003');
  assert.equal((await query({ assignment: 'unassigned' })).total, 2);
  assert.equal((await query({})).total, 3);
  assert.equal(data(await call('qa_get_work_context', { ...first, workVersion: 4 })).assistantMode, 'review');
  assert.equal((await call('qa_list_implementation', { assistant: 'unknown' })).isError, true);
  assert.equal(
    (await harness(options).call('qa_list_implementation', { assistant: 'current' })).isError,
    true,
  );
  site.tickets[0].assistantMode = 'Private text';
  assert.equal((await call('qa_get_work_context', { ...first, workVersion: 4 })).isError, true);
  assert.deepEqual(calls, []);
});

test('implementation inbox is ordered, read only and excludes paused, waiting, review and completed work', async () => {
  const a = workFixture();
  const ready = {
    ...a.tickets[0],
    prState: 'draft',
    issueState: 'open',
    developmentState: 'development',
    deployment: undefined,
  };
  a.tickets = [
    ready,
    ...[
      { status: 'done' },
      { status: 'blocked' },
      { status: 'awaiting' },
      { status: 'verify' },
      { waiting: true },
      { issuePending: true },
      { prState: 'open' },
      { prState: 'merged' },
    ].map((patch, i) => ({ ...ready, id: 'QA-00' + (i + 2), ...patch })),
  ];
  const b = {
    ...a,
    id: 'studio',
    tickets: [
      { ...ready, priority: '', assignee: '', due: '2027-01-01' },
      {
        ...ready,
        id: 'QA-002',
        due: '2027-10-06',
        assignee: 'Other Alias',
        status: 'doing',
        adjustments: true,
      },
    ],
  };
  const scope = [];
  const { call, calls } = harness({
    me: 'private OWNER',
    snapshot: async (project, implementation) => {
      scope.push([project, implementation]);
      const projects = [
        a,
        b,
        { ...a, id: 'paused', enabled: false },
        { ...a, id: 'expired', endsAt: 10 },
        { ...a, id: 'missing', unreadable: true },
      ];
      return projects.filter((p) => !project || p.id === project);
    },
  });
  const tool = 'qa_list_implementation';
  const query = async (args) => data(await call(tool, args));
  const result = await query({ limit: 2 });
  assert.deepEqual(scope, [[undefined, true]]);
  assert.equal(result.total, 3);
  assert.equal(result.partial, true);
  assert.equal(result.unavailable, 2);
  assert.equal(result.nextOffset, 2);
  assert.deepEqual(
    result.tasks.map((t) => [t.project, t.id, t.assignment, t.adjustments]),
    [
      ['studio', 'QA-002', 'other', true],
      ['taller', 'QA-001', 'mine', false],
    ],
  );
  assert.ok(result.tasks.every((t) => t.implementationReady && t.workVersion === 4));
  assert.equal(result.tasks[1].url, origin + '/projects?project=taller#work/QA-001');
  assert.deepEqual(result.tasks[1].pr, { number: 39, repositorySlot: 2, state: 'draft' });
  assert.doesNotMatch(JSON.stringify(result), /private|other alias|github\.com|team\/|\.example\.test\/\//i);
  assert.deepEqual((await query({ assignment: 'mine' })).tasks, [result.tasks[1]]);
  assert.equal((await query({ project: 'studio', priority: 'none' })).tasks[0].assignment, 'unassigned');
  assert.deepEqual(scope.at(-1), ['studio', true]);
  const tail = await query({ offset: 2 });
  assert.equal(tail.nextOffset, null);
  assert.deepEqual(tail.tasks, (await query({ assignment: 'unassigned' })).tasks);
  assert.equal((await call(tool, { project: 'gone' })).isError, true);
  const fresh = { ...first, workVersion: 4 };
  assert.equal(data(await call(contextTool, fresh)).implementationReady, true);
  for (const change of [{ revision: 1 }, { workVersion: 2 }])
    assert.equal((await call(contextTool, { ...fresh, ...change })).isError, true);
  const n = scope.length;
  for (const fields of [
    { assignment: 'other' },
    { assignee: 'Private owner' },
    { limit: 26 },
    { priority: 'now' },
    { copy: true },
  ])
    assert.equal((await call(tool, fields)).isError, true);
  assert.equal((await call(contextTool, { ...request, workVersion: 1 })).isError, true);
  assert.equal(scope.length, n);
  assert.deepEqual(calls, []);
});

test('project summary includes empty and paused projects, redacts expired and unavailable counts', async () => {
  const result = data(await harness().call('qa_list_projects'));
  assert.equal(result.total, 5);
  assert.equal(result.partial, true);
  assert.equal(result.unavailable, 2);
  assert.deepEqual(
    result.projects.map((p) => [p.project, p.available, p.enabled, p.total, p.pending, p.unread]),
    [
      ['empty', true, true, 0, 0, 0],
      ['taller', true, true, 3, 2, 3],
      ['studio', true, false, 2, 2, 1],
      ['unavailable', false, true, null, null, null],
      ['expired', false, true, null, null, null],
    ],
  );
  assert.equal(result.projects[2].url, origin + '/board?project=studio');
});

test('prioritized tasks retain project identity and support explicit filters, read flags and bounded pages', async () => {
  const list = async (args) => data(await harness().call('qa_list_tickets', args));
  const pending = await list();
  assert.equal(pending.total, 4);
  assert.equal(pending.partial, true);
  assert.deepEqual(
    pending.tickets.map((t) => t.activity),
    ['adjustments', 'blocked', 'reply', 'question'],
  );
  assert.equal(pending.tickets[0].url, origin + '/board?project=studio#ticket=QA-001');
  const repeated = await list({ id: 'QA-001' });
  assert.deepEqual(
    repeated.tickets.map((t) => t.project),
    ['studio', 'taller'],
  );
  const next = await list({ limit: 2 });
  assert.equal(next.nextOffset, 2);
  assert.deepEqual((await list({ offset: next.nextOffset })).tickets, pending.tickets.slice(2));
  assert.equal((await list({ activity: 'approved' })).total, 1);
  assert.equal((await list({ status: 'done', project: 'taller' })).total, 1);
  assert.equal((await list({ project: 'studio', impact: 'low', read: true })).total, 1);
  assert.equal((await list({ project: 'taller', read: false })).total, 3);
  assert.equal((await list({ project: 'expired' })).total, 0);
  assert.equal((await list({ status: 'all' })).total, 5);
});
test('rejects malformed and ambiguous RPC, invalid arguments and undeclared operations without touching storage', async () => {
  const { calls, call } = harness({ canWrite: true });
  for (const args of [
    null,
    0,
    [],
    { project: 'NOT REGISTERED' },
    { id: 'QA-01' },
    { limit: 0 },
    { limit: 26 },
    { limit: 1.5 },
    { offset: 10001 },
    { read: 'yes' },
    { activity: 'secret' },
    { status: 'publish' },
    { impact: 'none' },
    { note: 'a' },
  ]) {
    assert.equal((await call('qa_list_tickets', args)).isError, true);
  }
  for (const extra of [
    { read: 1 },
    { read: 'false' },
    { read: null },
    { read: true, id: 1 },
    { read: true, revision: 0 },
    { read: true, revision: '2' },
    { read: true, project: 'taller?x' },
    { read: true, url: 'https://external.example' },
  ]) {
    assert.equal((await call('qa_mark_read', { ...first, ...extra })).isError, true);
  }
  for (const status of ['new', 'done', 'awaiting', 'verify\n', true, 123, null]) {
    assert.equal((await call('qa_prepare_status', { ...first, status })).isError, true);
  }
  assert.equal(calls.length, 0);
  for (const raw of [
    '{',
    'null',
    '[]',
    '[{}]',
    '{"id":1,"jsonrpc":"2.0","method":"tools/list","method":"tools/call"}',
    '{"jsonrpc":"2.0","method":"tools/call","id":1,"params":{"name":"qa_mark_read","arguments":{"id":"QA-001","project":"taller","revision":2,"read":true,"read":false}}}',
    '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"qa_mark_read","arguments":{"id":"QA-001","project":"taller","revision":2,"read":true}}}',
  ]) {
    const response = await teamMcp({
      raw,
      origin,
      canWrite: true,
      snapshot: async () => {
        calls.push('snapshot');
        return fixture();
      },
    });
    assert.equal(response.statusCode, 400);
  }
  assert.equal((await teamMcp({ raw: 'x'.repeat(33000) })).statusCode, 413);
  assert.equal(calls.length, 0);
});

test('only the exact current notification can be marked and invalid transitions never produce a link', async () => {
  const { call, calls } = harness({ canWrite: true });
  for (const change of [
    { revision: 1 },
    { project: 'unavailable' },
    { project: 'unknown' },
    { id: 'QA-999' },
  ]) {
    assert.equal((await call('qa_mark_read', { ...first, read: true, ...change })).isError, true);
  }
  for (const change of [
    { revision: 1 },
    { status: 'verify' },
    { id: 'QA-002' },
    { id: 'QA-003' },
    { project: 'studio' },
  ]) {
    assert.equal((await call('qa_prepare_status', { ...first, status: 'doing', ...change })).isError, true);
  }
  assert.ok(calls.every((c) => c === 'snapshot'));
  assert.deepEqual(data(await call('qa_mark_read', { ...first, read: true })), {
    ...first,
    read: true,
    ok: true,
  });
  assert.deepEqual(data(await call('qa_mark_read', { ...first, read: false })), {
    ...first,
    read: false,
    ok: true,
  });
  const args = { ...first, project: 'studio', status: 'verify' };
  const review = data(await call('qa_prepare_status', args));
  assert.deepEqual(review, {
    ...args,
    applied: false,
    requiresConfirmation: true,
    url: origin + '/assistants#project=studio&ticket=QA-001&revision=2&status=verify',
  });
  assert.deepEqual(
    calls.filter((c) => c !== 'snapshot'),
    [{ mark: { ...first, read: true } }, { mark: { ...first, read: false } }, { prepare: args }],
  );
});

test('a failed callback, substituted URL or invalid metadata cannot leak content or claim success', async () => {
  const foreign = async () => ({ url: 'https://external.example/Private' });
  const fail = async () => {
    throw new Error('Private text');
  };
  for (const danger of [
    { prepare: foreign },
    { prepare: fail },
    { snapshot: fail },
    { origin: 'https://external.example/board' },
  ]) {
    const { call } = harness({ canWrite: true, ...danger });
    assert.equal((await call('qa_prepare_status', { ...first, status: 'doing' })).isError, true);
  }
  for (const status of [409, 429, 500]) {
    const { call } = harness({
      canWrite: true,
      mark: async () => {
        throw Object.assign(new Error('Private text'), { status });
      },
    });
    assert.equal((await call('qa_mark_read', { ...first, read: true })).isError, true);
  }
  const projects = fixture();
  projects[1].tickets[0].activity = 'Private text';
  projects[2].tickets[0].assigned = 'Private name';
  projects[0].id = 'Private project';
  const result = data(await harness({ snapshot: async () => projects }).call('qa_list_tickets'));
  assert.equal(result.total, 0);
  assert.equal(result.unavailable, 5);
});

test('maximum catalog still returns a bounded response with deterministic paging', async () => {
  const ticket = fixture()[1].tickets[0];
  const snapshot = async () =>
    Array.from({ length: 100 }, (_, index) => ({
      id: 'site-' + String(index).padStart(2, '0'),
      enabled: true,
      tickets: Array.from({ length: 100 }, (_, i) => ({
        ...ticket,
        id: 'QA-' + String(i + 1).padStart(3, '0'),
      })),
    }));
  const { call } = harness({ snapshot });
  const last = data(await call('qa_list_tickets', { offset: 9975, limit: 25 }));
  assert.equal(last.total, 10000);
  assert.equal(last.tickets.length, 25);
  assert.equal(last.tickets.at(-1).id, 'QA-100');
  assert.equal(last.tickets.at(-1).project, 'site-99');
  assert.equal(last.nextOffset, null);
  assert.ok(Buffer.byteLength(JSON.stringify(last)) < 16384);
});
