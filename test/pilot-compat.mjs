// Run directly only alongside a trusted, installed copy of the connected pilot.
// Automatic test discovery must never import code from a neighbouring checkout.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createSolicitudesBridge, readPilotOutbox } from '../src/integrations/solicitudes.mjs';

async function exercise() {
  const pilot = new URL('../../zoolanding-change-requests/', import.meta.url);
  const { Projects } = await import(new URL('src/store/projects.ts', pilot));
  const schema = JSON.parse(await readFile(new URL('contracts/v1.json', pilot), 'utf8'));
  const Ajv = createRequire(new URL('package.json', pilot))('ajv');
  const isNotification = new Ajv({ strict: true }).compile({ ...schema, $ref: '#/definitions/Notification' });

  // All pilot state, including the encrypted project, stays in this process.
  const records = new Map();
  let writes = 0;
  const projects = new Projects(
    {
      async read(key) {
        return records.get(key);
      },
      async write(key, version, bytes) {
        if ((records.get(key)?.version ?? 0) !== version) return false;
        records.set(key, { version: version + 1, bytes: Buffer.from(bytes) });
        writes++;
        return true;
      },
    },
    randomBytes(32),
  );
  const scope = { tenantId: 'fixture', projectId: 'demo-bike' };
  const owner = { ...scope, id: 'reviewer', role: 'owner' };
  const client = { ...scope, id: 'requester', role: 'client' };
  const cloud = process.argv.includes('--cloud-development');
  const route = { ...scope, qaProjectId: cloud ? 'example' : 'qa-demo', recipientPolicyId: 'pilot-owner' };
  const bridge = createSolicitudesBridge({
    mappings: [route],
    authorize: (mapping) => mapping.tenantId === owner.tenantId && mapping.projectId === owner.projectId,
    readOutbox: () => projects.read(owner, readPilotOutbox),
  });
  const command = (operation, input) => ({ operation, input, key: randomUUID() });
  const baselineId = await projects.read(client, (project) => project.context().baselineId);
  const proposal = {
    baselineId,
    items: [{ id: 'i1', kind: 'replace_text', fieldId: 'home.title', value: 'Un taller de ejemplo' }],
  };
  const { id } = await projects.mutate(client, command('prepare', proposal), (p) => p.prepare(proposal));
  assert.deepEqual(await bridge.list(), []);
  await projects.mutate(client, command('submit', id), (p) => p.submit(id));
  assert.deepEqual(await bridge.list(), []);
  await projects.mutate(client, command('confirm', id), (p) => p.confirm(id));
  const committed = writes;
  await assert.rejects(projects.read(client, readPilotOutbox), { status: 403 });
  const events = await projects.read(owner, readPilotOutbox);
  assert.equal(events.length, 1);
  assert.equal(isNotification(events[0]), true);
  assert.equal(events[0].requestId, id);
  const rows = await bridge.list();
  assert.equal(rows.length, 1);
  const { ref } = rows[0];
  assert.match(ref, /^[0-9a-f]{64}$/);
  assert.deepEqual(rows[0], {
    ref,
    qaProjectId: route.qaProjectId,
    textCount: 1,
    imageCount: 0,
    scopeCount: 0,
  });
  const selection = { ref, qaProjectId: route.qaProjectId, summary: 'Comprobar el encabezado en móvil.' };
  assert.deepEqual(await bridge.prepare(selection), selection);
  if (cloud) {
    const { provisionPilot } = await import('../scripts/pilot-accounts.mjs');
    const { importSolicitud } = await import('../scripts/import-solicitud.mjs');
    const credentials = await provisionPilot();
    try {
      process.env.QA_ADMIN_ORIGINS = credentials.origin;
      const run = () =>
        importSolicitud({
          bridge,
          ref,
          project: route.qaProjectId,
          summary: selection.summary,
          apiOrigin: credentials.origin,
          ...credentials.otherOperator,
        });
      const receipt = await run();
      assert.equal(receipt.status, 'new');
      assert.deepEqual(await run(), receipt);
      console.log('Verified confirmed pilot event into an isolated development ticket, including retry.');
    } finally {
      await credentials.close();
    }
  }
  assert.equal(writes, committed);
  console.log(
    'OK · authenticated outbox DTO, confirmation boundary, owner scope and read-only QA projection',
  );
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) await exercise();
