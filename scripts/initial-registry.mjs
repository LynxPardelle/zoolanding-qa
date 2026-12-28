import { configure, REGISTRY, rootProject, domainName } from '../src/landings.mjs';
import { resolveProject } from '../src/catalog.mjs';
import { ensure } from '../src/validation.mjs';

// Seed a new installation from the reviewed root project. Never replace a live registry.
export function initialRegistry(landingOrigin, domain) {
  const url = new URL(landingOrigin);
  ensure(url.origin === landingOrigin && url.protocol === 'https:' && !url.port && domainName(url.hostname));
  const project = resolveProject(rootProject, 'testing');
  const pages = project.pages
    .filter((p) => p.id !== 'intake')
    .map(({ id, title, path, targets }) => ({
      id,
      title,
      path,
      controls: targets
        .filter((t) => t.id !== 'page')
        .map((t) => ({
          id: t.id,
          type:
            t.kind === 'Texto'
              ? 'text'
              : t.kind === 'Formulario'
                ? 'interaction-scope'
                : id === 'home'
                  ? 'link'
                  : 'button',
          label: t.id === 'landingFilters' ? 'Formulario de filtros' : t.label,
        })),
    }));
  const { registry, site } = configure(
    { ...REGISTRY, version: 0, landingOrigin, projects: [] },
    JSON.stringify({
      id: '',
      domain,
      version: 0,
      enabled: true,
      title: project.title,
      pages,
    }),
  );
  site.id = rootProject;
  return registry;
}
