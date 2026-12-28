function page(id, title, path, rows) {
  return {
    id,
    title,
    path,
    targets: [['page', 'Página', 'Toda la página'], ...rows].map(([id, kind, label]) => ({
      id,
      kind,
      label,
    })),
  };
}
const registry = new Map([
  [
    'zooberiah',
    {
      tenant: 'zoo',
      title: 'ZooBeriah Systems',
      pages: [
        page('home', 'Inicio', '/', [
          ['heroTitle', 'Texto', 'Título principal'],
          ['heroPrimaryAction', 'Botón', 'Explorar consultoría B2B'],
          ['heroSecondaryAction', 'Botón', 'Probar un pedido'],
        ]),
        page('sites', 'Sitios web', '/sitios-web', [
          ['landingFilters', 'Formulario', 'Filtros'],
          ['landingApply', 'Botón', 'Buscar'],
          ['landingReset', 'Botón', 'Restablecer'],
        ]),
      ],
    },
  ],
  [
    'example',
    {
      tenant: 'sandbox',
      title: 'Ejemplo de aplicación',
      pages: [page('home', 'Inicio', '/', [['save', 'Botón', 'Guardar']])],
    },
  ],
]);
export function resolveProject(id, stage) {
  const p = registry.get(id);
  // The pilot is closed by default outside development. Enable additional stages deliberately.
  if (!p || stage !== 'development') return;
  return {
    id,
    pk: 'PROJECT#' + p.tenant + '#' + id,
    title: p.title,
    pages: [
      ...p.pages,
      page('intake', 'Solicitudes', '/', [['confirmed', 'Solicitud', 'Propuesta confirmada']]),
    ],
  };
}
