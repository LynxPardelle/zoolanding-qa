// The browser's frame-src and this second check both use the server's exact TEST origin.
// Pages without a registered route stay available in the usual project view.
const alias = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
export function mapPages(detail, access, landingUrl) {
  const { project, reviewSite, pages, stage, tickets } = detail;
  if (
    !/^[a-z][a-z0-9-]{0,49}$/.test(project) ||
    !reviewSite ||
    reviewSite.application ||
    reviewSite.domain !== access.domain ||
    reviewSite.origin === location.origin ||
    reviewSite.origin !== document.documentElement.dataset.mapOrigin
  )
    return [];
  return pages.flatMap((page) => {
    if (page.id === 'intake' || !alias.test(page.id) || !tickets.some((t) => t.page === page.id)) return [];
    const url = landingUrl(reviewSite, page, stage);
    if (!url) return [];
    url.hash = 'qa-map';
    return [{ ...page, url }];
  });
}

function pin(ticket, page) {
  if (ticket.target !== 'page' && !page.targets.some((t) => t.id === ticket.target && alias.test(t.id)))
    return;
  const { pinX: px, pinY: py, pinWidth, pinHeight, target } = ticket;
  const values = [px, py, pinWidth, pinHeight];
  if (values.every((v, i) => Number.isInteger(v) && v >= (i < 2 ? 0 : 1) && v <= (i === 3 ? 200000 : 10000)))
    return { target, px, py };
}

function geometry(boxes, page) {
  if (!Array.isArray(boxes) || boxes.length > page.targets.length + 1) return;
  const result = new Map();
  for (const box of boxes) {
    if (
      !box ||
      result.has(box.target) ||
      (box.target !== 'page' && !page.targets.some((t) => t.id === box.target)) ||
      ![box.x, box.y, box.width, box.height].every((v) => Number.isFinite(v) && Math.abs(v) <= 1000000) ||
      box.width <= 0 ||
      box.height <= 0
    )
      return;
    result.set(box.target, box);
  }
  if (result.has('page')) return result;
}

function clusters(tickets, page, boxes, width, height) {
  const groups = [];
  for (const ticket of tickets) {
    const point = pin(ticket, page);
    const box = point && boxes.get(point.target);
    if (!box) continue;
    let x = box.x + (point.px * box.width) / 10000;
    let y = box.y + (point.py * box.height) / 10000;
    if (x < 0 || x > width || y < 0 || y > height) continue;
    x = Math.max(24, Math.min(width - 24, x));
    y = Math.max(24, Math.min(height - 24, y));
    const near = groups.find((g) => Math.abs(x - g.x) < 48 && Math.abs(y - g.y) < 48);
    if (near) near.items.push(ticket);
    else groups.push({ x, y, items: [ticket] });
  }
  return groups;
}

export function mountMap(root, project, { el, button, report, status, navigate, select, leave }) {
  let page, tickets, active, frame, retry, fallback, frameUpdate, locateOnConnect, centerButton;
  let boxes = new Map();
  const tools = el('div', null, 'map-tools');
  const heading = el('h1');
  heading.tabIndex = -1;
  const label = el('label', 'Página con reportes');
  const picker = el('select');
  picker.id = 'map-page';
  label.append(picker);
  tools.append(
    button('← Volver al reporte', () => navigate(leave), 'secondary'),
    heading,
    label,
  );
  const view = el('div', null, 'map-view');
  const preview = el('section', null, 'map-preview');
  const stage = el('div', null, 'map-stage');
  const markers = el('div', null, 'map-markers');
  const hint = el('p', null, 'fine');
  hint.setAttribute('role', 'status');
  const legend = el('ul', null, 'map-legend');
  legend.setAttribute('aria-label', 'Estados de los reportes');
  const panel = el('section', null, 'map-panel');
  panel.setAttribute('aria-label', 'Reportes en esta página');
  preview.append(stage, legend, hint);
  view.append(preview, panel);
  root.classList.add('qa-map');
  root.replaceChildren(tools, view);

  function send(type, point) {
    frame.contentWindow?.postMessage({ type, project, page: page.id, ...point }, page.url.origin);
  }

  function locate(ticket) {
    const point = pin(ticket, page);
    if (!point) return;
    if (boxes.has(point.target)) send('qa-map:locate', point);
    else if (!boxes.size) locateOnConnect = ticket;
  }

  function connect(loaded) {
    clearInterval(retry);
    clearTimeout(fallback);
    boxes.clear();
    markers.replaceChildren();
    hint.textContent = 'Buscando puntos en la página…';
    if (centerButton) centerButton.disabled = true;
    if (loaded) {
      send('qa-map:connect');
      retry = setInterval(() => send('qa-map:connect'), 700);
    }
    fallback = setTimeout(() => {
      clearInterval(retry);
      hint.textContent =
        'No se pudieron situar los puntos. Abre un reporte de la lista y usa su enlace para visitar la página.';
    }, 9000);
  }

  // This channel can only position markers. It cannot select tickets, change views or write data.
  function onLayout(event) {
    if (event.origin !== page.url.origin || event.source !== frame.contentWindow) return;
    const msg = event.data;
    if (msg?.type !== 'qa-map:layout' || msg.project !== project || msg.page !== page.id) return;
    const next = geometry(msg.boxes, page);
    if (!next) return;
    clearTimeout(fallback);
    clearInterval(retry);
    boxes = next;
    if (locateOnConnect) {
      const ticket = locateOnConnect;
      locateOnConnect = undefined;
      locate(ticket);
    }
    if (!frameUpdate)
      frameUpdate = requestAnimationFrame(() => {
        frameUpdate = undefined;
        draw();
      });
  }

  const number = (t) => String(Number(t.id.slice(3)));
  const tone = (t) => (status(t) === 'Por responder' ? 'question' : t.status);
  function draw() {
    if (!boxes.size) return;
    const available = tickets.some((t) => boxes.has(pin(t, page)?.target));
    if (centerButton) centerButton.disabled = !boxes.has(active.target);
    const message = centerButton?.disabled
      ? 'Este elemento no está visible. Puedes revisar el reporte o abrir su enlace en otra pestaña.'
      : available
        ? 'Toca un punto para ver el reporte. El signo + agrupa reportes cercanos.'
        : 'No hay puntos visibles para esta página. Consulta la lista de reportes.';
    if (hint.textContent !== message) hint.textContent = message;
    const groups = clusters(tickets, page, boxes, stage.clientWidth, stage.clientHeight);
    // Keep focused buttons and pointer interactions intact while the landing scrolls.
    const previous = new Map(Array.from(markers.children, (node) => [node.dataset.group, node]));
    for (const { x, y, items } of groups) {
      const key = items.map((t) => t.id).join(',');
      const group = items.length > 1;
      const pressed = items.includes(active);
      const first = pressed ? active : items[0];
      let node = previous.get(key);
      if (node) previous.delete(key);
      else {
        node = button(null, () => navigate(() => (group ? list(items) : show(first))), 'qa-marker');
        node.dataset.group = key;
        node.title =
          (group ? items.length + ' reportes · ' : '') +
          items.map((t) => t.id + ' · ' + status(t)).join(', ');
        node.setAttribute('aria-label', node.title);
        markers.append(node);
      }
      const text = number(first) + (group ? '+' : '');
      if (node.textContent !== text) node.textContent = text;
      node.dataset.tone = tone(first);
      node.setAttribute('aria-pressed', String(pressed));
      node.style.left = x + 'px';
      node.style.top = y + 'px';
    }
    for (const node of previous.values()) node.remove();
  }

  function reveal(node) {
    if (matchMedia('(max-width: 860px)').matches) panel.scrollIntoView({ block: 'start' });
    else node.scrollIntoView({ block: 'nearest' });
  }

  function show(ticket, center = false) {
    active = ticket;
    centerButton = undefined;
    select(ticket.id);
    const actions = el('div', null, 'map-panel-tools');
    actions.append(button('Lista de reportes', () => navigate(() => list()), 'secondary'));
    if (pin(ticket, page)) {
      centerButton = button(
        'Centrar punto',
        () => {
          locate(ticket);
          stage.scrollIntoView({ block: 'nearest' });
        },
        'secondary',
      );
      centerButton.disabled = true;
      actions.append(centerButton);
    } else actions.append(el('span', 'Sin punto', 'fine'));
    const article = report(ticket);
    panel.replaceChildren(actions, article);
    panel.scrollTop = 0;
    article.focus({ preventScroll: true });
    reveal(actions);
    if (center) locate(ticket);
    draw();
  }

  function list(group, focusList = true) {
    active = locateOnConnect = centerButton = undefined;
    const rows = el('div', null, 'map-list');
    const title = el('h2', group ? 'En este punto' : 'Reportes de la página');
    title.tabIndex = -1;
    rows.append(title);
    if (group) rows.append(button('Lista de reportes', () => navigate(() => list()), 'secondary'));
    for (const t of group ?? tickets) {
      const row = button(null, () => navigate(() => show(t, true)), 'map-item');
      const badge = el('span', number(t), 'map-badge');
      badge.dataset.tone = tone(t);
      const copy = el('span');
      copy.append(el('strong', t.id + ' · ' + status(t)), el('span', t.expected));
      if (!pin(t, page)) copy.append(el('span', 'Sin punto', 'fine'));
      row.append(badge, copy);
      rows.append(row);
    }
    panel.replaceChildren(rows);
    panel.scrollTop = 0;
    if (focusList) {
      title.focus({ preventScroll: true });
      reveal(title);
    }
    draw();
  }

  function choose(next, detail, chosen) {
    const reload = page?.url.href !== next.url.href || page?.id !== next.id;
    page = next;
    picker.value = page.id;
    tickets = detail.tickets.filter((t) => t.page === page.id);
    legend.replaceChildren();
    const seen = new Set();
    for (const ticket of tickets) {
      const name = status(ticket);
      if (seen.has(name)) continue;
      seen.add(name);
      const item = el('li', name);
      item.dataset.tone = tone(ticket);
      legend.append(item);
    }
    markers.replaceChildren();
    locateOnConnect = undefined;
    if (reload) {
      if (frame) frame.onload = null;
      frame = el('iframe');
      frame.title = 'Página de pruebas · ' + page.title;
      frame.referrerPolicy = 'no-referrer';
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      frame.src = page.url.href;
      frame.onload = () => connect(true);
      stage.replaceChildren(frame, markers);
      connect(false);
    }
    const ticket = tickets.find((t) => t.id === chosen);
    if (ticket) show(ticket, reload);
    else list(undefined, false);
  }

  window.addEventListener('message', onLayout);
  return {
    project,
    sync(detail, pages, selected) {
      const entering = !page;
      heading.textContent = detail.title;
      picker.replaceChildren(...pages.map((p) => new Option(p.title + ' · ' + p.path, p.id)));
      picker.onchange = () => {
        const next = pages.find((p) => p.id === picker.value);
        picker.value = page.id;
        if (next) navigate(() => choose(next, detail));
      };
      const current = entering ? detail.tickets.find((t) => t.id === selected)?.page : page.id;
      choose(
        pages.find((p) => p.id === current) ?? pages[0],
        detail,
        entering || active ? selected : undefined,
      );
      if (entering) {
        heading.focus({ preventScroll: true });
        tools.scrollIntoView({ block: 'start' });
      }
    },
    destroy() {
      clearTimeout(fallback);
      clearInterval(retry);
      cancelAnimationFrame(frameUpdate);
      window.removeEventListener('message', onLayout);
      frame.onload = null;
      frame.remove();
      root.classList.remove('qa-map');
    },
  };
}
