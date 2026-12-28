import manifest from '../config/projects.json' with { type: 'json' };

function check(condition) {
  if (!condition) throw new Error('Invalid QA project catalog');
}
function fields(row, names) {
  check(
    row &&
      typeof row === 'object' &&
      Object.keys(row).length === names.length &&
      names.every((name) => Object.hasOwn(row, name)),
  );
}
function caption(s) {
  check(
    typeof s === 'string' &&
      s.length > 0 &&
      s.length <= 100 &&
      s === s.trim() &&
      !/[\u0000-\u001f\u007f]/u.test(s),
  );
}
function alias(s) {
  check(typeof s === 'string' && /^[a-z][a-z0-9-]{0,49}$/.test(s));
}
function take(s, seen) {
  check(typeof s === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(s) && !seen.has(s));
  seen.add(s);
}
function page({ id, title, path, controls }) {
  const targets = [{ id: 'page', kind: 'Página', label: 'Toda la página' }];
  const seen = new Set(['page']);
  caption(title);
  check(
    typeof path === 'string' &&
      path.length <= 200 &&
      (path === '/' || /^(?:\/:?[a-z][a-z0-9-]*)+$/.test(path)),
  );
  check(Array.isArray(controls) && controls.length <= 100);
  for (const row of controls) {
    check(Array.isArray(row) && row.length === 3);
    const [id, kind, label] = row;
    take(id, seen);
    caption(kind);
    caption(label);
    targets.push({ id, kind, label });
  }
  return { id, title, path, targets };
}

export function compileProjects(rows) {
  check(Array.isArray(rows));
  const registry = new Map();
  for (const p of rows) {
    fields(p, ['id', 'tenant', 'title', 'stages', 'pages']);
    alias(p.id);
    alias(p.tenant);
    caption(p.title);
    check(!registry.has(p.id));
    check(
      Array.isArray(p.stages) &&
        p.stages.length > 0 &&
        new Set(p.stages).size === p.stages.length &&
        p.stages.every((s) => ['development', 'testing', 'production'].includes(s)),
    );
    check(Array.isArray(p.pages) && p.pages.length > 0 && p.pages.length <= 100);
    const seen = new Set(['intake']);
    const pages = p.pages.map((item) => {
      fields(item, ['id', 'title', 'path', 'controls']);
      take(item.id, seen);
      return page(item);
    });
    pages.push(
      page({
        id: 'intake',
        title: 'Solicitudes',
        path: '/',
        controls: [['confirmed', 'Solicitud', 'Propuesta confirmada']],
      }),
    );
    registry.set(p.id, {
      stages: new Set(p.stages),
      project: { id: p.id, pk: 'PROJECT#' + p.tenant + '#' + p.id, title: p.title, pages },
    });
  }
  return (id, stage) => {
    const entry = registry.get(id);
    if (entry?.stages.has(stage)) return structuredClone(entry.project);
  };
}
export const resolveProject = compileProjects(manifest);
