import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { compileProjects, resolveProject } from './catalog.mjs';
import { ensure, exact, denied } from './validation.mjs';

export const REGISTRY = { pk: 'CONTROL#zoo', sk: 'LANDINGS' };
export const rootProject = 'zooberiah';
export const rootPk = resolveProject(rootProject, 'testing').pk;
const kinds = { text: 'Texto', button: 'Botón', link: 'Enlace', 'interaction-scope': 'Formulario' };
const alias = (value) => typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(value);
function caption(value) {
  ensure(
    typeof value === 'string' &&
      value.trim() === value &&
      value.length >= 1 &&
      value.length <= 80 &&
      !/[\p{Cc}\p{Cf}\p{Cs}<>@{}\\]|https?:|www\.|[a-f0-9]{40}|(?:\d[ .()-]*){9}/iu.test(value),
    'Usa un título breve sin datos personales, claves ni enlaces.',
  );
}
export function domainName(value) {
  return (
    typeof value === 'string' &&
    value.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value) &&
    !/(?:^|\.)(?:localhost|internal|local|invalid)$/.test(value)
  );
}
export function safePath(path) {
  return (
    typeof path === 'string' &&
    path.length <= 200 &&
    (path === '/' || /^(?:\/[a-z][a-z0-9-]*)+$/.test(path)) &&
    !/(?:^|[\/-])(?:login|logout|mfa|otp|2fa|token|verificar|verify|signin|sign-in|sign-up|iniciar-sesion|register|captcha|usuarios?|auth|admin|cuenta|account|password|contrasena|checkout|pagos?|payment|perfil|profile|oauth|signin|signup|registro|recuperar|sesion|private|privado|billing|acceso|callback|reset|dashboard|carrito)(?=$|[\/-])|[0-9]{8}|[0-9a-f]{24}/i.test(
      path,
    )
  );
}
function validateSite(site) {
  exact(site, [
    'id',
    'title',
    'domain',
    'enabled',
    'pages',
    'version',
    ...(site.application === true ? ['application'] : []),
  ]);
  if (site.application)
    ensure(
      typeof site.id === 'string' &&
        /^[a-z][a-z0-9-]{0,49}$/.test(site.id) &&
        !site.id.startsWith('site-') &&
        site.id !== rootProject &&
        typeof site.domain === 'string' &&
        site.domain.startsWith('test.'),
      'Usa un alias de aplicación y el dominio de pruebas test.',
    );
  ensure(
    typeof site.id === 'string' &&
      (site.id === '' || /^[a-z][a-z0-9-]{0,49}$/.test(site.id)) &&
      Number.isSafeInteger(site.version) &&
      site.version >= 0,
  );
  ensure(domainName(site.domain), 'Indica el dominio público sin protocolo, ruta ni parámetros.');
  caption(site.title);
  ensure(
    typeof site.enabled === 'boolean' &&
      Array.isArray(site.pages) &&
      site.pages.length >= 1 &&
      site.pages.length <= 25,
    'Elige entre 1 y 25 páginas públicas.',
  );
  const ids = new Set(['intake']),
    paths = new Set();
  for (const page of site.pages) {
    exact(page, ['id', 'title', 'path', 'controls']);
    ensure(alias(page.id) && !ids.has(page.id), 'Asigna un identificador único a cada página.');
    ensure(
      safePath(page.path) && !paths.has(page.path),
      'Usa rutas públicas distintas, sin identificadores, consultas ni pantallas privadas.',
    );
    caption(page.title);
    ids.add(page.id);
    paths.add(page.path);
    ensure(
      Array.isArray(page.controls) && page.controls.length <= 20,
      'Cada página admite hasta 20 elementos.',
    );
    const controls = new Set(['page']);
    for (const control of page.controls) {
      exact(control, ['id', 'type', 'label']);
      ensure(
        alias(control.id) &&
          !controls.has(control.id) &&
          typeof control.type === 'string' &&
          Object.hasOwn(kinds, control.type),
        'Revisa el tipo y el identificador de cada elemento.',
      );
      caption(control.label);
      controls.add(control.id);
    }
  }
}
export function configure(registry, raw, current) {
  let site;
  try {
    site = JSON.parse(raw);
  } catch {}
  ensure(site && JSON.stringify(site) === raw, 'Configuración de página inválida.');
  validateSite(site);
  const next = structuredClone(registry);
  const old = next.projects.find((p) => p.id === site.id);
  if (site.id === '' || (site.application && !old)) {
    if (site.application) ensure(site.enabled === false, 'Registra la aplicación en pausa.');
    ensure(site.version === 0 && next.projects.length < 100, 'Límite de proyectos o versión no válida.', 409);
    ensure(
      !next.projects.some((p) => p.domain === site.domain),
      'Este dominio ya tiene un proyecto. Selecciónalo desde el tablero.',
      409,
    );
    if (!site.application) site.id = 'site-' + randomUUID();
    site.version = 1;
    next.projects.push(site);
  } else {
    ensure(
      old && old.id === current && site.domain === old.domain && old.application === site.application,
      denied,
      403,
    );
    ensure(old.version === site.version, 'La configuración cambió. Actualiza el tablero.', 409);
    ensure(
      old.pages.every((p) => site.pages.some((q) => q.id === p.id && q.path === p.path)),
      'Conserva las rutas y alias anteriores para mantener el historial.',
    );
    if (old.application)
      ensure(
        isDeepStrictEqual(old.pages, site.pages),
        'La aplicación usa el catálogo de su paquete de QA.',
        409,
      );
    site.version++;
    next.projects[next.projects.indexOf(old)] = site;
  }
  next.version++;
  ensure(Buffer.byteLength(JSON.stringify(next)) < 295000, 'Capacidad del catálogo alcanzada.', 409);
  return { registry: next, site };
}
export function compiled(site) {
  return compileProjects([
    {
      id: site.id,
      title: site.title,
      tenant: 'zoo',
      stages: ['testing'],
      pages: site.pages.map(({ id, title, path, controls }) => ({
        id,
        title,
        path,
        controls: controls.map((c) => [c.id, kinds[c.type], c.label]),
      })),
    },
  ])(site.id, 'testing');
}
export async function publicLanding(store, registry, headers, query, cookies) {
  const origin = registry?.landingOrigin;
  ensure(origin && headers.origin === origin && !headers.authorization && !cookies.length, denied, 403);
  const params = new URLSearchParams(query);
  const domain = params.get('domain'),
    path = params.get('path');
  ensure(params.size === 2 && domainName(domain) && safePath(path), denied, 404);
  const site = registry.projects.find((p) => !p.application && p.domain === domain && p.enabled === true);
  const page = site?.pages.find((p) => p.path === path);
  ensure(page, denied, 404);
  const window = await store.get({ pk: compiled(site).pk, sk: 'PILOT_WINDOW' });
  ensure(!window || window.endsAt > Math.floor(Date.now() / 1000), denied, 404);
  return {
    statusCode: 200,
    headers: { 'access-control-allow-origin': origin, vary: 'Origin' },
    body: JSON.stringify({
      project: site.id,
      domain,
      page: {
        id: page.id,
        title: page.title,
        path: page.path,
        controls: page.controls.map(({ id, type, label }) => ({ id, type, label })),
      },
      pages: site.pages.map(({ id, title, path }) => ({ id, title, path })),
    }),
  };
}
