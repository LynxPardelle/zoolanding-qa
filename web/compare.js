import { previewShot } from './screenshot.js';

const style = document.createElement('link');
style.rel = 'stylesheet';
style.href = '/compare.css';
document.head.append(style);

function el(tag, text, css) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (css) node.className = css;
  return node;
}

function button(text, action) {
  const node = el('button', text, 'secondary');
  node.type = 'button';
  node.onclick = action;
  return node;
}

function panel(after, image) {
  const node = el('figure');
  const label = after ? 'Después' : 'Antes';
  const caption = el('figcaption');
  caption.append(el('strong', label), el('span', after ? 'Propuesta del equipo' : 'Reporte original'));
  const view = previewShot(image);
  view.querySelector('img').alt = after
    ? 'Resultado propuesto por el equipo'
    : 'Captura original del cliente';
  view
    .querySelector('[role="region"]')
    .setAttribute('aria-label', label + '. Usa las flechas para explorar la imagen ampliada.');
  const zoom = view.querySelector('button');
  const rename = () => zoom.setAttribute('aria-label', zoom.textContent + ' · ' + label);
  zoom.addEventListener('click', rename);
  rename();
  node.append(caption, view);
  return node;
}

function render(before, after, hide) {
  const group = el('section', null, 'compare-body');
  group.setAttribute('aria-label', before ? 'Comparación de capturas' : 'Resultado del cambio');
  const gallery = el('div', null, 'compare-images');
  const next = panel(true, after);
  if (before) {
    const original = panel(false, before);
    const modes = el('div', null, 'compare-modes');
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', 'Mostrar capturas');
    function select(index) {
      Array.from(modes.children).forEach((item, i) => item.setAttribute('aria-pressed', String(i === index)));
      original.hidden = index === 2;
      next.hidden = index === 0;
    }
    ['Antes', 'Ambas', 'Después'].forEach((text, i) => modes.append(button(text, () => select(i))));
    select(1);
    group.append(modes);
    gallery.append(original);
  } else group.append(el('p', 'Este reporte no incluye una captura original.', 'fine'));
  gallery.append(next);
  group.append(gallery, hide);
  return group;
}

// A result belongs to the reviewed proposal. Never reuse bytes across revisions or sessions.
export function mountComparison(root, ticket, run, read) {
  const { id, revision, hasScreenshot } = ticket;
  const toggle = button(hasScreenshot ? 'Comparar antes y después' : 'Ver resultado', () =>
    run(async () => {
      message.textContent = 'Cargando capturas…';
      toggle.disabled = true;
      try {
        const before = hasScreenshot ? (await read({ id })).screenshot : null;
        if (!root.isConnected) return;
        // Check the changeable proposal last so a withdrawn result cannot be paired with the original.
        const { screenshot: after } = await read({ id, revision, side: 'after' });
        if (!root.isConnected) return;
        const hide = button(hasScreenshot ? 'Ocultar comparación' : 'Ocultar resultado', () => {
          root.replaceChildren(toggle, message);
          toggle.focus();
        });
        const content = render(before, after, hide);
        message.textContent = '';
        root.replaceChildren(content);
        content.querySelector('button').focus({ preventScroll: true });
      } catch (e) {
        if ([401, 403, 410].includes(e.status)) throw e;
        message.textContent = [404, 409].includes(e.status)
          ? 'La propuesta cambió. Actualiza el proyecto antes de continuar.'
          : 'No se pudieron cargar las capturas. Vuelve a intentarlo.';
      } finally {
        toggle.disabled = false;
      }
    }),
  );
  const message = el('div', null, 'fine');
  message.setAttribute('role', 'status');
  root.classList.add('compare');
  root.replaceChildren(toggle, message);
}
