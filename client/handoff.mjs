// Dependency-free web adapter. Use an application-owned config and the router's matched page alias.
// Never pass window.location.href or derive identifiers from user data.
const id = (v) => typeof v === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(v);
export function qaDestination(config, { page, target = 'page', width }) {
  if (
    !config?.enabled ||
    !id(config.project) ||
    !/^[a-z][a-z0-9-]{0,49}$/.test(config.project) ||
    !id(page) ||
    !id(target) ||
    !Number.isInteger(width) ||
    width < 200 ||
    width > 10000
  )
    return null;
  if (
    !Object.hasOwn(config.pages ?? {}, page) ||
    !Array.isArray(config.pages[page]) ||
    !config.pages[page].includes(target)
  )
    return null;
  let u;
  try {
    u = new URL(config.portal);
  } catch {
    return null;
  }
  if (u.origin !== config.portal || u.protocol !== 'https:' || u.username || u.password) return null;
  u.pathname = '/report';
  u.search = new URLSearchParams({ project: config.project, page, target, width: String(width) }).toString();
  return u.href;
}
export function bindQaLink(anchor, config, context, search) {
  const p = new URLSearchParams(search);
  const url = p.getAll('qa').length === 1 && p.get('qa') === 'send' ? qaDestination(config, context) : null;
  anchor.hidden = !url;
  anchor.removeAttribute('href');
  if (!url) return false;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.referrerPolicy = 'no-referrer';
  anchor.href = url;
  return true;
}
