import assert from 'node:assert/strict';
import test from 'node:test';
import { compileProjects, resolveProject } from '../src/catalog.mjs';
import { qaDestination } from '../client/handoff.mjs';
const row = {
  id: 'example',
  title: 'Aplicación',
  tenant: 'sandbox',
  stages: ['development'],
  pages: [{ id: 'tree', title: 'Ruta', path: '/tree/:id', controls: [['add', 'Botón', 'Agregar']] }],
};
test('explicit stages, reserved IDs, duplicate mappings and raw paths are enforced', () => {
  const read = compileProjects([row]);
  assert.equal(read(row.id, 'development').pages[0].targets[1].id, 'add');
  for (const stage of ['production', 'testing', 'unknown']) assert.equal(read(row.id, stage), undefined);
  const change = (r) => [{ ...row, ...r }];
  for (const list of [
    [row, row],
    change({ id: 'Internal' }),
    change({ tenant: 'other#id' }),
    change({ stages: ['live'] }),
    change({ key: 'unexpected' }),
    change({ pages: [row.pages[0], row.pages[0]] }),
  ]) {
    assert.throws(() => compileProjects(list));
  }
  for (const page of [
    { id: 'intake' },
    { path: '/?data=1' },
    { path: '//domain' },
    { path: '/../private' },
    { path: '/tree/12345' },
    { controls: [['page', 'Botón', 'Otro']] },
    {
      controls: [
        ['id', 'Texto', 'Dato'],
        ['id', 'Texto', 'Otro'],
      ],
    },
  ]) {
    assert.throws(() => compileProjects(change({ pages: [{ ...row.pages[0], ...page }] })));
  }
});
test('an app hands off aliases without including route parameters or tenant data', () => {
  const page = compileProjects([row])('example', 'development').pages[0];
  const destination = qaDestination(
    {
      enabled: true,
      project: 'example',
      portal: 'https://qa.example.invalid',
      pages: { tree: page.targets.map((t) => t.id) },
    },
    { page: page.id, target: 'add', width: 375 },
  );
  assert.equal(
    destination,
    'https://qa.example.invalid/report?project=example&page=tree&target=add&width=375',
  );
  assert.equal(resolveProject('zooberiah', 'production'), undefined);
});
