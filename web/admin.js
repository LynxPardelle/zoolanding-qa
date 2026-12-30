let mounted;
let session = 0;
const identifier = '[a-zA-Z][a-zA-Z0-9_\\-]{0,63}';
const types = [
  ['text', 'Texto'],
  ['link', 'Enlace'],
  ['button', 'Botón'],
  ['interaction-scope', 'Formulario'],
];
const validProject = (id) => typeof id === 'string' && /^[a-z][a-z0-9-]{0,49}$/.test(id);
const publicPath = (path) =>
  path.length <= 200 &&
  (path === '/' || /^(?:\/[a-z][a-z0-9-]*)+$/.test(path)) &&
  !/(?:^|[\/-])(?:login|logout|mfa|otp|2fa|token|verificar|verify|signin|sign-in|sign-up|iniciar-sesion|register|captcha|usuarios?|auth|admin|cuenta|account|password|contrasena|checkout|pagos?|payment|perfil|profile|oauth|signup|registro|recuperar|sesion|private|privado|billing|acceso|callback|reset|dashboard|carrito)(?=$|[\/-])|[0-9]{8}|[0-9a-f]{24}/i.test(
    path,
  );
const publicName = (text) =>
  text.trim() &&
  text.length <= 80 &&
  !/[\p{Cc}\p{Cf}\p{Cs}<>@{}\\]|https?:|www\.|[a-f0-9]{40}|(?:\d[ .()-]*){9}/iu.test(text);
const captionHint = 'Escribe un nombre breve sin enlaces, claves ni datos personales.';

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function group(cls, ...children) {
  const div = el('div', null, cls);
  div.append(...children);
  return div;
}
function action(label, fn, cls = 'secondary') {
  const node = el('button', label, cls);
  node.type = 'button';
  node.onclick = fn;
  return node;
}
function field(label, name, value = '', properties = {}) {
  const input = el('input');
  Object.assign(input, { name, value, required: true, maxLength: 80 }, properties);
  input.autocomplete = 'off';
  input.oninput = () => input.setCustomValidity('');
  const wrap = el('label', label);
  wrap.append(input);
  return { wrap, input };
}
function invalid(input, text) {
  input.setCustomValidity(text);
  input.reportValidity();
}
function validRecipient(value) {
  const [local, host] = value.trim().split('@');
  return (
    local.length <= 64 &&
    /^[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*$/i.test(local) &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host)
  );
}
function form(label, save) {
  const node = el('form');
  node.autocomplete = 'off';
  node.setAttribute('aria-label', label);
  node.onsubmit = (event) => {
    event.preventDefault();
    save();
  };
  return node;
}
const help = (text) => el('p', text, 'ad-help');
const submit = (text) => el('button', text);
function switchProject(id) {
  if (validProject(id)) location.assign('/board?project=' + encodeURIComponent(id));
}
function date(seconds) {
  return (
    new Intl.DateTimeFormat('es-MX', {
      timeZone: 'America/Chicago',
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(seconds * 1000)) + ' CT'
  );
}
function landingLink(origin, domain, path) {
  try {
    const base = new URL(origin);
    if (base.protocol !== 'https:' || base.origin !== origin || !publicPath(path)) return;
    const url = new URL(path, base);
    url.search = new URLSearchParams({ draftDomain: domain, qa: 'send' }).toString();
    return url.href;
  } catch {
    return;
  }
}

// Project only the reviewed fields. Existing aliases, paths and manual captions always win.
function discoveredPages(items, pages) {
  const paths = new Set(pages.map((page) => page.path));
  const aliases = new Set(['intake', ...pages.map((page) => page.id)]);
  const rows = [];
  for (const item of items) {
    const { path, title } = item || {};
    if (
      typeof path !== 'string' ||
      !publicPath(path) ||
      paths.has(path) ||
      typeof title !== 'string' ||
      !publicName(title)
    )
      continue;
    const base = (path === '/' ? 'home' : path.slice(1).replaceAll('/', '-')).slice(0, 64);
    let id = base;
    for (let n = 2; aliases.has(id); n++) {
      const suffix = '-' + n;
      id = base.slice(0, 64 - suffix.length) + suffix;
    }
    aliases.add(id);
    paths.add(path);
    rows.push({ id, title: title.trim(), path, controls: [] });
  }
  return rows;
}

function discoveredControls(items, controls) {
  const ids = new Set(['page', ...controls.map((control) => control.id.value)]);
  const rows = [];
  for (const item of items) {
    const { id, type, label } = item || {};
    if (
      typeof id !== 'string' ||
      !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(id) ||
      ids.has(id) ||
      !types.some(([kind]) => kind === type) ||
      typeof label !== 'string' ||
      !publicName(label)
    )
      continue;
    ids.add(id);
    rows.push({ id, type, label: label.trim() });
  }
  return rows;
}

function chooseDetected(root, { rows, capacity, scope, pages, apply }) {
  const dialog = el('dialog', null, 'ad-discovery');
  const title = el('h2', pages ? 'Páginas nuevas' : 'Controles nuevos');
  title.id = 'ad-discovery-title';
  dialog.setAttribute('aria-labelledby', title.id);
  dialog.onclose = () => dialog.remove();
  const close = action('Cerrar', () => dialog.close());
  dialog.append(
    group('ad-row', group('ad-stack', el('small', 'Detección en el sitio'), title), close),
    help(scope),
  );
  if (rows.length === 0) {
    dialog.append(
      help(
        pages
          ? 'No encontramos más páginas públicas. Puedes añadir una ruta manualmente.'
          : 'No encontramos más controles compatibles. Puedes agregar uno manualmente o revisar la página completa.',
      ),
    );
  } else {
    const helpText = pages
      ? 'Elige las páginas que quieres registrar. El alias se genera automáticamente.'
      : 'Después de agregar los controles, revisa los nombres y elige «Guardar página».';
    const search = el('input');
    search.type = 'search';
    search.autocomplete = 'off';
    search.placeholder = pages ? 'Buscar por nombre, ruta o alias' : 'Buscar por nombre, ID o tipo';
    search.setAttribute('aria-label', 'Buscar');
    const normalize = (value) => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
    const list = group('ad-options');
    const empty = help('Sin resultados. Prueba con otra búsqueda.');
    const counter = el('span', null, 'ad-selection');
    counter.setAttribute('role', 'status');
    const options = rows.map((row) => {
      const checkbox = el('input');
      checkbox.type = 'checkbox';
      checkbox.onchange = update;
      const label = el('label');
      const description = pages
        ? row.path + ' · Alias ' + row.id
        : types.find(([type]) => type === row.type)[1] + ' · ' + row.id;
      label.append(
        checkbox,
        group('ad-stack', el('strong', pages ? row.title : row.label), el('span', description)),
      );
      list.append(label);
      return { checkbox, label, keywords: normalize(label.textContent + ' ' + (row.type || '')) };
    });
    list.append(empty);
    const max = Math.min(capacity, rows.length);
    const selected = () => rows.filter((_, index) => options[index].checkbox.checked);
    let visible = options;
    search.oninput = () => {
      const term = normalize(search.value.trim());
      visible = options.filter(({ label, keywords }) => {
        label.hidden = !keywords.includes(term);
        return !label.hidden;
      });
      list.scrollTop = 0;
      update();
    };
    const all = action('Seleccionar todo', () => {
      let available = max - selected().length;
      for (const { checkbox } of visible) {
        if (!available) break;
        if (checkbox.checked) continue;
        checkbox.checked = true;
        available--;
      }
      update();
    });
    const none = action('Quitar selección', () => {
      for (const { checkbox } of visible) checkbox.checked = false;
      update();
    });
    const confirm = action(
      pages ? 'Guardar páginas' : 'Agregar seleccionados',
      () => {
        const chosen = selected();
        if (!chosen.length || chosen.length > max) return;
        dialog.close();
        apply(chosen);
      },
      '',
    );
    function update() {
      const total = selected().length;
      const checked = visible.filter(({ checkbox }) => checkbox.checked).length;
      const available = max - total;
      const filtered = visible.length < rows.length;
      for (const { checkbox } of options) checkbox.disabled = !checkbox.checked && !available;
      empty.hidden = visible.length > 0;
      all.disabled = !available || checked === visible.length;
      all.textContent =
        !all.disabled && visible.length - checked > available
          ? 'Seleccionar los primeros ' + available
          : filtered
            ? 'Seleccionar visibles'
            : 'Seleccionar todo';
      none.disabled = checked === 0;
      none.textContent = filtered ? 'Desmarcar visibles' : 'Quitar selección';
      confirm.disabled = total === 0;
      counter.textContent =
        'Selección ' + total + '/' + capacity + ' · Visibles ' + visible.length + '/' + rows.length;
    }
    update();
    dialog.append(
      help(helpText),
      search,
      group('ad-actions', all, none),
      list,
      group('ad-row', counter, confirm),
    );
  }
  root.append(dialog);
  dialog.showModal();
}

export function clearAdmin() {
  session++;
  mounted?.root.replaceChildren();
  mounted = undefined;
}

export function mountAdmin({ root, admin, project, run, api, load, initialMode }) {
  const site = admin?.projects.find((row) => row.id === project);
  if (!root || !site) {
    clearAdmin();
    return;
  }
  const generation = session;
  const same = mounted?.root === root && mounted.project === project;
  const previous = same ? mounted.mode : '';
  const selected = same ? mounted.selected : undefined;
  const panel = el('div', null, 'ad-panel');
  panel.id = 'ad-settings';
  const feedback = el('p', '', 'ad-feedback');
  feedback.setAttribute('role', 'status');
  const picker = el('select');
  picker.setAttribute('aria-label', 'Cambiar de proyecto');
  for (const row of admin.projects) {
    picker.add(new Option(row.title + (row.enabled ? '' : ' · En pausa'), row.id));
  }
  picker.value = project;
  picker.onchange = () => switchProject(picker.value);
  const indicators = group(
    'ad-current',
    el('small', 'Proyecto'),
    picker,
    el('span', site.enabled ? 'Activo' : 'En pausa', 'ad-tag' + (site.enabled ? '' : ' ad-off')),
  );
  const buttons = new Map();
  for (const [mode, label] of [
    ['settings', 'Configuración'],
    ['clients', 'Clientes'],
    ['new', '+ Agregar sitio'],
    ['application', 'Conectar aplicación'],
  ]) {
    const button = action(label, () => show(ui.mode === mode ? '' : mode));
    button.setAttribute('aria-controls', panel.id);
    buttons.set(mode, button);
  }
  const ui = { root, project, show, reveal, tell, mode: '', selected };
  mounted?.root.replaceChildren();
  mounted = ui;
  root.replaceChildren(group('ad-bar', indicators, group('ad-tools', ...buttons.values())), feedback, panel);
  show(initialMode || previous);

  function tell(text, reveal = false) {
    feedback.textContent = text;
    if (reveal) feedback.scrollIntoView({ block: 'nearest' });
  }
  function show(mode, id = ui.selected) {
    ui.mode = mode;
    ui.selected = id;
    panel.replaceChildren();
    panel.hidden = !mode;
    tell('');
    for (const [key, button] of buttons) button.setAttribute('aria-expanded', String(key === mode));
    if (mode === 'settings') settings();
    if (mode === 'new') siteEditor(true);
    if (mode === 'application') applicationEditor();
    if (mode === 'clients') clients();
  }
  async function copy(node, done) {
    try {
      await navigator.clipboard.writeText(node.textContent);
      tell(done);
    } catch {
      if (!node.isConnected) return;
      const range = document.createRange();
      range.selectNodeContents(node);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      tell('El navegador bloqueó la copia. Copia el texto seleccionado manualmente.');
    }
  }
  function active() {
    return generation === session && mounted?.root === root && mounted.project === project;
  }
  function save(config, pageId) {
    run(async () => {
      tell('');
      const result = await api('configure', { config: JSON.stringify(config) });
      if (!active()) return;
      if (!config.id || (config.application && !config.version)) return switchProject(result.project);
      await load();
      if (!active()) return;
      mounted.show('settings', pageId);
      mounted.tell('Configuración guardada.');
    });
  }
  function discoveryButton(page, { suggestions, remaining, apply }) {
    const pages = !page;
    const label = pages ? 'Detectar páginas' : 'Detectar controles';
    const control = action(
      label,
      () =>
        run(async () => {
          tell('');
          control.disabled = true;
          control.textContent = 'Buscando…';
          try {
            const result = await api('discover', pages ? {} : { path: page.path });
            if (mounted !== ui || !control.isConnected) return;
            const records = pages ? result.pages : result.controls;
            if (!Array.isArray(records)) throw new Error('Invalid discovery response');
            const capacity = remaining();
            if (capacity > 0) {
              chooseDetected(panel, {
                rows: suggestions(records),
                capacity,
                pages,
                scope: site.domain + (page?.path || ''),
                apply,
              });
            }
          } finally {
            control.disabled = remaining() <= 0;
            control.textContent = label;
          }
        }),
      '',
    );
    control.disabled = remaining() <= 0;
    return control;
  }
  function siteEditor(create) {
    const title = field('Nombre del sitio', 'title', create ? '' : site.title, {
      placeholder: 'Mi proyecto',
    });
    const domain = field('Dominio', 'domain', create ? '' : site.domain, {
      readOnly: !create,
      placeholder: 'ejemplo.com',
      maxLength: 253,
      spellcheck: false,
    });
    const first = field('Nombre de la página inicial', 'pageTitle', 'Inicio');
    const alias = field('Alias de la página', 'pageId', 'home', { pattern: identifier, maxLength: 64 });
    const path = field('Ruta inicial', 'path', '/', { readOnly: true });
    const editor = form(create ? 'Agregar sitio' : 'Editar sitio', () => {
      const host = domain.input.value.trim().toLowerCase();
      if (
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
        /\.(?:localhost|internal|local|invalid)$/.test(host)
      ) {
        return invalid(domain.input, 'Usa solo el dominio, sin protocolo, ruta ni parámetros.');
      }
      if (!publicName(title.input.value)) return invalid(title.input, captionHint);
      if (create && !publicName(first.input.value)) return invalid(first.input, captionHint);
      if (create && alias.input.value === 'intake') return invalid(alias.input, 'Elige otro alias.');
      const config = create
        ? {
            id: '',
            version: 0,
            enabled: true,
            domain: host,
            title: title.input.value.trim(),
            pages: [{ id: alias.input.value, path: '/', title: first.input.value.trim(), controls: [] }],
          }
        : { ...site, title: title.input.value.trim() };
      save(config);
    });
    editor.append(
      el('h2', create ? 'Agregar sitio' : 'Datos del sitio'),
      help(
        create
          ? 'Registra un dominio ya disponible en el entorno de pruebas. Podrás agregar controles después.'
          : 'El dominio y el identificador del proyecto se conservan.',
      ),
      group('ad-fields', title.wrap, domain.wrap),
    );
    if (create) editor.append(group('ad-fields', first.wrap, alias.wrap, path.wrap));
    editor.append(
      group(
        'ad-actions',
        submit(create ? 'Crear proyecto' : 'Guardar nombre'),
        action('Cancelar', () => show(create ? '' : 'settings')),
      ),
    );
    panel.replaceChildren(editor);
  }
  function applicationEditor() {
    const area = el('textarea');
    area.rows = 8;
    area.required = true;
    area.maxLength = 100000;
    area.spellcheck = false;
    area.setAttribute('aria-label', 'Catálogo de la aplicación');
    area.oninput = () => area.setCustomValidity('');
    const editor = form('Conectar aplicación', () => {
      let app;
      try {
        app = JSON.parse(area.value);
      } catch {}
      if (
        !app ||
        Object.keys(app).sort().join(',') !== 'domain,id,pages,title' ||
        !Array.isArray(app.pages) ||
        !app.pages.length ||
        typeof app.domain !== 'string' ||
        !app.domain.startsWith('test.') ||
        typeof app.title !== 'string' ||
        !publicName(app.title) ||
        typeof app.id !== 'string' ||
        !/^[a-z][a-z0-9-]{0,49}$/.test(app.id) ||
        app.pages.some((p) => !p || !publicPath(p.path) || !Array.isArray(p.controls))
      ) {
        return invalid(area, 'Revisa el catálogo JSON, el nombre, las rutas y el dominio test.');
      }
      if (admin.projects.some((s) => s.id === app.id || s.domain === app.domain))
        return invalid(area, 'Ese alias o dominio ya está registrado.');
      if (
        window.confirm(
          '¿Registrar ' +
            app.title +
            ' en ' +
            app.domain +
            ' con ' +
            app.pages.length +
            ' páginas? Empezará en pausa.',
        )
      )
        save({ ...app, application: true, enabled: false, version: 0 });
    });
    editor.append(
      el('h2', 'Conectar aplicación'),
      help(
        'Pega el catálogo generado por el paquete de QA. Incluye solo el alias, el título, el dominio de pruebas y las páginas autorizadas. Nunca pegues claves ni datos de usuarios.',
      ),
      area,
      group(
        'ad-actions',
        submit('Registrar en pausa'),
        action('Cancelar', () => show('')),
      ),
    );
    panel.replaceChildren(editor);
  }
  function settings() {
    const editor = group('ad-editor');
    const detect = discoveryButton(null, {
      suggestions: (items) => discoveredPages(items, site.pages),
      remaining: () => 25 - site.pages.length,
      apply: (selected) => {
        if (
          editor.querySelector('[data-dirty]') &&
          !window.confirm('Guardar las páginas nuevas descartará las ediciones pendientes. ¿Continuar?')
        )
          return;
        save({ ...site, pages: [...site.pages, ...selected] }, selected[0].id);
      },
    });
    const toggle = action(
      site.enabled ? 'Pausar sitio' : 'Habilitar sitio',
      () => {
        if (site.enabled && !window.confirm('¿Pausar las revisiones de ' + site.domain + '?')) return;
        save({ ...site, enabled: !site.enabled });
      },
      site.enabled ? 'ad-danger' : '',
    );
    panel.append(
      group(
        'ad-row',
        group('ad-stack', el('h2', site.title), help(site.domain)),
        group(
          'ad-actions',
          ...(site.application ? [] : [detect]),
          action('Editar sitio', () => siteEditor(false)),
          toggle,
        ),
      ),
    );
    const list = group('ad-pages', el('small', 'Páginas · ' + site.pages.length + ' de 25'));
    const pageButtons = [];
    function edit(page) {
      ui.selected = page?.id;
      pageButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(site.pages[i] === page)));
      editor.replaceChildren();
      pageEditor(editor, page);
    }
    for (const page of site.pages) {
      const button = action('', () => edit(page), 'ad-page');
      button.append(el('strong', page.title), el('span', page.path));
      list.append(button);
      pageButtons.push(button);
    }
    const add = action('+ Agregar página', () => edit());
    add.disabled = site.pages.length >= 25;
    if (!site.application) list.append(add);
    panel.append(group('ad-columns', list, editor));
    edit(site.pages.find((p) => p.id === ui.selected) || site.pages[0]);
  }
  function pageEditor(editor, page) {
    const url =
      page &&
      (site.application
        ? 'https://' + site.domain + page.path + '?qa=send'
        : landingLink(admin.landingOrigin, site.domain, page.path));
    if (url && site.enabled) {
      const link = el('a', url);
      Object.assign(link, { href: url, target: '_blank', rel: 'noopener noreferrer' });
      editor.append(
        group(
          'ad-link',
          group('ad-stack', el('small', 'Enlace de revisión'), link),
          action('Copiar enlace', () =>
            copy(link, 'Enlace copiado. Comparte el código de acceso por separado.'),
          ),
        ),
      );
    }
    if (site.application) {
      editor.append(
        help('El paquete de la aplicación define los elementos de esta página.'),
        ...page.controls.map((c) => el('p', c.label)),
      );
      return;
    }
    const title = field('Nombre de página', 'pageTitle', page?.title, { placeholder: 'Servicios' });
    const path = field('Ruta pública', 'path', page?.path, {
      readOnly: !!page,
      maxLength: 200,
      placeholder: '/servicios',
    });
    const alias = field('Alias estable', 'pageId', page?.id, {
      readOnly: !!page,
      maxLength: 64,
      pattern: identifier,
      placeholder: 'servicios',
    });
    const rows = group('ad-rows');
    const count = el('h3');
    const add = action('+ Agregar control', () => {
      appendControl();
      entry.dataset.dirty = 'true';
    });
    const controls = [];
    const detect =
      page &&
      discoveryButton(page, {
        suggestions: (items) => discoveredControls(items, controls),
        remaining: () => 20 - controls.length,
        apply: (selected) => {
          const first = controls.length;
          for (const control of selected) appendControl(control);
          entry.dataset.dirty = 'true';
          pending.textContent = 'Revisa los controles nuevos y elige «Guardar página» para confirmar.';
          controls[first].label.focus();
        },
      });
    const pending = help('');
    pending.setAttribute('role', 'status');
    function updateCount() {
      count.textContent = 'Controles · ' + controls.length + ' de 20';
      add.disabled = controls.length >= 20;
      if (detect) detect.disabled = controls.length >= 20;
    }
    function appendControl(control) {
      if (controls.length >= 20) return;
      const id = field('ID del control', 'controlId', control?.id, {
        pattern: identifier,
        readOnly: !!control,
        maxLength: 64,
        placeholder: 'botonEnviar',
      });
      const label = field('Nombre visible', 'controlLabel', control?.label, { placeholder: 'Enviar' });
      const type = el('select');
      type.name = 'controlType';
      for (const [value, text] of types) type.add(new Option(text, value));
      type.value = control?.type || 'text';
      const choice = el('label', 'Tipo');
      choice.append(type);
      const current = { id: id.input, type, label: label.input };
      const remove = action(
        'Quitar',
        () => {
          if (control && !window.confirm('¿Quitar este control de los nuevos reportes?')) return;
          controls.splice(controls.indexOf(current), 1);
          entry.dataset.dirty = 'true';
          row.remove();
          updateCount();
        },
        'ad-danger',
      );
      const row = group('ad-control', id.wrap, choice, label.wrap, remove);
      controls.push(current);
      rows.append(row);
      updateCount();
      if (!control) id.input.focus();
    }
    const entry = form(page ? 'Editar página' : 'Agregar página', () => {
      const id = alias.input.value;
      const route = path.input.value.trim();
      const others = site.pages.filter((p) => p !== page);
      if (!publicName(title.input.value)) return invalid(title.input, captionHint);
      if (!publicPath(route)) return invalid(path.input, 'Usa / o una ruta pública como /servicios.');
      if (others.some((p) => p.path === route)) return invalid(path.input, 'La ruta ya está registrada.');
      if (id === 'intake' || others.some((p) => p.id === id))
        return invalid(alias.input, 'Elige otro alias.');
      const next = { id, title: title.input.value.trim(), path: route, controls: [] };
      const seen = new Set(['page']);
      for (const c of controls) {
        if (seen.has(c.id.value)) return invalid(c.id, 'Elige un identificador único.');
        if (!publicName(c.label.value)) return invalid(c.label, captionHint);
        seen.add(c.id.value);
        next.controls.push({ id: c.id.value, type: c.type.value, label: c.label.value.trim() });
      }
      const pages = page ? site.pages.map((p) => (p === page ? next : p)) : [...site.pages, next];
      save({ ...site, pages }, id);
    });
    entry.oninput = () => {
      entry.dataset.dirty = 'true';
    };
    entry.append(
      el('h3', page ? 'Editar página' : 'Nueva página'),
      group('ad-fields', title.wrap, path.wrap, alias.wrap),
      help('Cada página se registra por su ruta pública. La ruta y el alias quedan fijos al guardar.'),
      group('ad-row', count, detect ? group('ad-actions', detect, add) : add),
      help(
        page
          ? 'El cliente siempre puede comentar toda la página. Detecta botones, textos, enlaces y formularios para que también pueda señalarlos.'
          : 'Primero guarda la página. Después podrás buscar controles automáticamente.',
      ),
      pending,
      rows,
      group(
        'ad-actions',
        submit('Guardar página'),
        action('Cancelar', () => show('settings')),
      ),
    );
    editor.append(entry);
    for (const control of page?.controls || []) appendControl(control);
    updateCount();
    if (!page) title.input.focus();
  }
  function canInvite(row, portal = false) {
    return (
      (portal
        ? admin.portal === true && row?.portalLinked === true
        : !site.application && admin.invitations === true && site.pages.length > 0) &&
      site.enabled &&
      row?.active === true &&
      Math.min(row.expires, admin.endsAt ?? Infinity) > Math.floor(Date.now() / 1000) + 60
    );
  }
  function inviteButton(row) {
    return action('Invitar por correo', () => invite(row), '');
  }
  function invite(row, portal = false) {
    if (!canInvite(row, portal))
      return tell('No queda tiempo para otra invitación. Actualiza la lista de clientes.');
    tell('');
    const dialog = el('dialog', null, 'ad-invitation');
    if (portal) dialog.classList.add('ad-portal-access');
    const title = el('h2', 'Invitar a ' + row.alias + (portal ? ' al portal' : ''));
    title.id = 'ad-invitation-title';
    dialog.setAttribute('aria-labelledby', title.id);
    const recipient = field(portal ? 'Correo vinculado' : 'Correo del destinatario', '', '', {
      type: 'email',
      maxLength: 254,
      autocapitalize: 'none',
      spellcheck: false,
    });
    const email = recipient.input;
    const page = el('select');
    const pageLabel = el('label', 'Página inicial');
    for (const p of site.pages) page.add(new Option(p.title + ' · ' + p.path, p.id));
    if (site.pages.some((p) => p.id === ui.selected)) page.value = ui.selected;
    pageLabel.append(page);
    const preview = group('ad-invitation-review');
    function clearRecipient() {
      email.value = '';
      preview.replaceChildren();
    }
    const close = action('Cancelar', () => {
      clearRecipient();
      dialog.close();
    });
    dialog.oncancel = clearRecipient;
    dialog.onclose = () => {
      clearRecipient();
      dialog.remove();
    };
    const notice = el('p', '', 'ad-help');
    notice.setAttribute('role', 'status');
    const actions = group('ad-actions');
    function result(heading, message) {
      title.textContent = heading;
      notice.textContent = message;
      close.textContent = 'Cerrar';
      dialog.replaceChildren(title, notice, close);
      close.focus();
    }
    function send() {
      run(async () => {
        if (!dialog.open || mounted !== ui) return;
        const payload = {
          id: row.id,
          version: admin.clientVersion,
          email: email.value.trim(),
          ...(!portal && { page: page.value }),
        };
        clearRecipient();
        if (!canInvite(row, portal))
          return result('No queda tiempo para otra invitación', 'Actualiza la lista de clientes.');
        result('Enviando invitación…', 'Espera la confirmación antes de intentar otro envío.');
        try {
          const sent = await api(portal ? 'portal-invite' : 'invite', payload);
          if (mounted !== ui || !dialog.open) return;
          if (sent.ok !== true) throw new Error();
          if (portal)
            return result(
              'Invitación al portal enviada',
              'El servicio de correo aceptó el envío. El cliente deberá verificar su correo al entrar.',
            );
          if (!Number.isSafeInteger(sent.expires)) throw new Error();
          result(
            'Invitación enviada',
            'El enlace privado de ' + row.alias + ' vence el ' + date(sent.expires) + '.',
          );
        } catch (error) {
          // An upstream error might contain the recipient. Only expose local messages.
          if (mounted !== ui) return;
          if ([401, 403, 410].includes(error.status)) {
            dialog.close();
            throw Object.assign(new Error('Vuelve a iniciar sesión para verificar el acceso.'), {
              status: error.status,
            });
          }
          if (!dialog.open) return;
          if (portal) {
            const message = {
              400: 'Revisa el formato del correo vinculado.',
              409: 'Comprueba que el correo sea el vinculado y que el acceso siga vigente. Actualiza la lista de clientes.',
              429: 'Se alcanzó el límite de invitaciones. Comprueba si llegó el correo antes de volver a intentarlo más tarde.',
            }[error.status];
            return result(
              'Envío sin confirmar',
              message ||
                'Comprueba si llegó el correo y espera al menos diez minutos antes de volver a intentarlo.',
            );
          }
          const message = {
            400: 'Revisa el correo del destinatario y la página elegida.',
            409: 'No se pudo confirmar la activación del enlace. Actualiza la lista de clientes.',
            429: 'Espera unos minutos antes de solicitar otra invitación.',
          }[error.status];
          result(
            'Envío sin confirmar',
            message || 'Comprueba si se recibió el correo antes de volver a enviarlo.',
          );
        }
      });
    }
    const review = submit('Revisar invitación');
    const edit = action('Editar', () => {
      preview.replaceChildren();
      recipient.wrap.hidden = pageLabel.hidden = false;
      email.readOnly = page.disabled = false;
      notice.textContent = '';
      actions.replaceChildren(review, close);
      email.focus();
    });
    const confirm = action(portal ? 'Confirmar envío al portal' : 'Confirmar envío', send, '');
    const editor = form('Invitación por correo', () => {
      if (email.readOnly) return;
      if (!validRecipient(email.value)) return invalid(email, 'Indica una sola dirección de correo válida.');
      email.readOnly = page.disabled = true;
      recipient.wrap.hidden = pageLabel.hidden = true;
      // A disabled input can truncate the recipient or route on small screens.
      preview.replaceChildren(
        el('small', 'Destinatario'),
        el('strong', email.value.trim()),
        el('small', portal ? 'Destino' : 'Página inicial'),
        el('span', portal ? 'Portal de clientes' : page.selectedOptions[0].textContent),
      );
      notice.textContent = portal
        ? 'Comprueba que sea el correo vinculado a este cliente.'
        : 'Comprueba el destinatario y la página antes de enviar.';
      actions.replaceChildren(confirm, edit, close);
      edit.focus();
    });
    editor.method = 'dialog';
    actions.append(review, close);
    editor.append(recipient.wrap);
    if (!portal) editor.append(pageLabel);
    editor.append(preview);
    if (portal)
      editor.append(
        help('Vuelve a escribir el correo vinculado. La invitación incluye el enlace público del portal.'),
        help(
          'El cliente verificará su correo para ver todos sus proyectos vigentes. Sus permisos y códigos se conservan.',
        ),
      );
    else
      editor.append(
        help(
          'El enlace privado dura hasta 24 horas o hasta que venza el acceso. Se puede abrir hasta 5 veces, incluso en distintos dispositivos. Cada apertura requiere confirmación manual.',
        ),
        help('El envío reemplaza la invitación anterior y conserva el código habitual.'),
      );
    editor.append(notice, actions);
    dialog.append(group('ad-stack', el('small', site.title), title), editor);
    panel.append(dialog);
    dialog.showModal();
  }
  function portalInfo() {
    const url = new URL('/portal', location.origin).href;
    const link = el('a', url);
    Object.assign(link, { href: url, target: '_blank', rel: 'noopener noreferrer' });
    return group(
      'ad-link ad-portal',
      group(
        'ad-stack',
        el('h3', 'Portal de clientes'),
        help(
          'Comparte este enlace público. Al verificar su correo, cada cliente verá los proyectos vigentes vinculados a esa dirección. Para cambiarla, desvincula el correo anterior.',
        ),
        link,
      ),
      action('Copiar enlace del portal', () => copy(link, 'Enlace público del portal copiado.')),
    );
  }
  function canLink(row) {
    return (
      admin.portal === true &&
      site.enabled === true &&
      row.active === true &&
      row.portalLinked !== true &&
      Math.min(row.expires, admin.endsAt ?? Infinity) * 1000 > Date.now()
    );
  }
  function portalAccess(row) {
    const unlink = row.portalLinked === true;
    if (!unlink && !canLink(row)) return tell('Actualiza la lista y revisa la vigencia del acceso.', true);
    tell('');
    const dialog = el('dialog', null, 'ad-invitation ad-portal-access');
    const title = el('h2', unlink ? 'Desvincular correo' : 'Vincular correo');
    title.id = 'ad-portal-title';
    dialog.setAttribute('aria-labelledby', title.id);
    const cancel = action('Cancelar', () => {
      editor.reset();
      dialog.close();
    });
    const editor = form(title.textContent, () => {
      if (!dialog.open || mounted !== ui) return;
      if (!unlink) {
        if (!validRecipient(email.value))
          return invalid(email, 'Indica una sola dirección de correo válida.');
        if (email.value.trim() !== repeat.value.trim())
          return invalid(repeat, 'Los correos deben coincidir.');
      }
      run(async () => {
        const body = { action: unlink ? 'unlink' : 'link', id: row.id, version: admin.clientVersion };
        if (!unlink) body.email = email.value.trim();
        editor.reset();
        if (!unlink && !canLink(row)) {
          dialog.close();
          return tell('El acceso venció. Actualiza la lista de clientes.', true);
        }
        dialog.oncancel = (event) => event.preventDefault();
        const status = help('Guardando el acceso al portal…');
        status.setAttribute('role', 'status');
        dialog.replaceChildren(title, status);
        try {
          const result = await api('portal-link', body);
          if (mounted !== ui) return;
          if (result.ok !== true) throw new Error();
          await load();
          if (!active()) return;
          mounted.tell(
            unlink ? 'Correo desvinculado de ' + row.alias + '.' : 'Correo vinculado a ' + row.alias + '.',
            true,
          );
        } catch (error) {
          if (mounted !== ui) return;
          dialog.close();
          // Never display a server error that may contain the recipient.
          if ([401, 403, 410].includes(error.status)) {
            throw Object.assign(new Error('Vuelve a iniciar sesión para verificar el acceso.'), {
              status: error.status,
            });
          }
          const message = {
            400: 'Revisa los datos del acceso al portal.',
            409: 'No se pudo cambiar el vínculo. Actualiza la lista. Cada correo admite un solo acceso por proyecto.',
            429: 'Espera unos minutos antes de cambiar el vínculo.',
          }[error.status];
          tell(message || 'Cambio sin confirmar. Actualiza la lista antes de volver a intentarlo.', true);
        }
      });
    });
    editor.method = 'dialog';
    let email, repeat;
    if (unlink) {
      editor.append(
        help(
          'El correo dejará de tener acceso a este historial desde el portal. Los demás proyectos y el código privado se conservan.',
        ),
        group('ad-actions', cancel, el('button', 'Confirmar desvinculación', 'ad-danger')),
      );
    } else {
      const options = { type: 'email', maxLength: 254, autocapitalize: 'none', spellcheck: false };
      const recipient = field('Correo del cliente', '', '', options);
      const confirmation = field('Repite el correo', '', '', options);
      email = recipient.input;
      repeat = confirmation.input;
      const grant = el('label', null, 'ad-grant');
      const check = el('input');
      check.type = 'checkbox';
      check.required = true;
      grant.append(
        check,
        'Confirmo que este correo puede acceder al historial de ' +
          row.alias +
          ', responder y aprobar cambios.',
      );
      for (const input of [email, repeat]) {
        input.addEventListener('input', () => {
          repeat.setCustomValidity('');
          check.checked = false;
        });
      }
      editor.append(
        help(
          'El acceso vence el ' +
            date(row.expires) +
            '. Vincular el correo no envía una invitación ni activa los avisos.',
        ),
        recipient.wrap,
        confirmation.wrap,
        grant,
        group('ad-actions', submit('Confirmar vínculo'), cancel),
      );
    }
    dialog.oncancel = () => editor.reset();
    dialog.onclose = () => {
      editor.reset();
      dialog.remove();
    };
    dialog.append(group('ad-stack', el('small', site.title + ' · ' + row.alias), title), editor);
    panel.append(dialog);
    dialog.showModal();
  }
  function clients() {
    const alias = field('Alias del cliente', 'alias', '', {
      placeholder: 'cliente-02',
      minLength: 2,
      maxLength: 31,
      spellcheck: false,
      pattern: '[a-z][a-z0-9]*(?:-[a-z0-9]+)*',
      title: 'Usa letras minúsculas, números y guiones entre palabras.',
    });
    const days = field('Vigencia en días', 'days', '7', { type: 'number', min: 1, max: 14, step: 1 });
    function change(actionName, row) {
      const body = { action: actionName, version: admin.clientVersion };
      if (row) body.id = row.id;
      else body.alias = alias.input.value.trim();
      if (actionName !== 'revoke') {
        if (!days.input.reportValidity()) return;
        body.days = days.input.valueAsNumber;
      }
      if (
        row &&
        !window.confirm(
          (actionName === 'renew'
            ? '¿Generar un código nuevo para ' +
              row.alias +
              ' por ' +
              body.days +
              ' días? El anterior dejará de funcionar.'
            : '¿Revocar el acceso de ' + row.alias + '? Su código dejará de funcionar.') +
            (row.portalLinked === true ? ' También se desvinculará el correo del portal.' : ''),
        )
      )
        return;
      run(async () => {
        const result = await api('clients', body);
        if (!active()) return;
        await load();
        if (!active()) return;
        mounted.show('clients');
        if (result.code) mounted.reveal(result, row?.alias || body.alias);
        else mounted.tell('Acceso revocado.');
      });
    }
    const create = form('Nuevo acceso', () => {
      if (alias.input.value.length < 2 || /(?:\d-*){7}/.test(alias.input.value)) {
        return invalid(alias.input, 'Usa un alias breve como cliente-02, sin datos personales.');
      }
      if (admin.clients.some((c) => c.alias === alias.input.value.trim()))
        return invalid(alias.input, 'Ese alias ya está en uso.');
      change('create');
    });
    const add = submit('Crear acceso');
    const closed = !!admin.endsAt && admin.endsAt * 1000 <= Date.now();
    const canIssue = site.enabled && !closed;
    if (!canIssue) {
      alias.input.disabled = days.input.disabled = add.disabled = true;
      create.append(
        help(
          closed
            ? 'Terminó el plazo de pruebas de este sitio. Los accesos ya no se pueden renovar.'
            : 'Activa el sitio en Configuración para crear o renovar accesos.',
        ),
      );
    }
    if (admin.clients.length >= 50) {
      alias.input.disabled = add.disabled = true;
      create.append(help('Ya hay 50 clientes. Puedes renovar o revocar los accesos de la lista.'));
    }
    create.append(
      group('ad-create', alias.wrap, days.wrap, add),
      help(
        'Usa un alias sin datos personales, por ejemplo cliente-02. Elige de 1 a 14 días para altas y renovaciones.',
      ),
    );
    panel.append(el('h2', 'Clientes de ' + site.title), create);
    if (admin.portal === true) panel.append(portalInfo());
    if (!admin.clients.length) panel.append(help('Este proyecto aún no tiene accesos de cliente.'));
    for (const row of admin.clients) {
      const expired = row.expires * 1000 <= Date.now();
      const tag = !row.active ? 'Revocado' : expired ? 'Vencido' : 'Activo';
      const buttons = group('ad-actions');
      const linked = admin.portal === true && row.portalLinked === true;
      if (canInvite(row, true)) buttons.append(action('Invitar al portal', () => invite(row, true), ''));
      if (linked) buttons.append(action('Desvincular correo', () => portalAccess(row), 'ad-danger'));
      else if (canLink(row)) buttons.append(action('Vincular correo', () => portalAccess(row), ''));
      if (canInvite(row)) buttons.append(inviteButton(row));
      if (canIssue) buttons.append(action('Renovar', () => change('renew', row)));
      if (row.active) buttons.append(action('Revocar', () => change('revoke', row), 'ad-danger'));
      panel.append(
        group(
          'ad-client',
          group(
            'ad-stack',
            group(
              'ad-actions',
              el('strong', row.alias),
              el('span', tag, 'ad-tag' + (tag === 'Activo' ? '' : ' ad-off')),
              ...(linked ? [el('span', 'Correo vinculado', 'ad-tag')] : []),
            ),
            help((expired ? 'Venció el ' : 'Vence el ') + date(row.expires)),
          ),
          buttons,
        ),
      );
    }
  }
  function reveal(result, name) {
    const code = el('code', result.code);
    const row = admin.clients.find((client) => client.id === result.id);
    const invitation = canInvite(row);
    const box = group(
      'ad-once',
      el('strong', 'Código nuevo de ' + name),
      help(
        'Se muestra una sola vez. Vence el ' +
          date(result.expires) +
          (invitation
            ? '. Puedes invitar por correo sin compartir este código.'
            : '. Envíalo por un canal privado, separado del enlace.'),
      ),
      code,
      group(
        'ad-actions',
        ...(invitation ? [inviteButton(row)] : []),
        action('Copiar código', () => copy(code, 'Código copiado.'), invitation ? 'secondary' : ''),
        action('Ocultar código', () => {
          code.textContent = '';
          box.remove();
          tell('Código oculto. Para obtener otro, renueva el acceso.');
          buttons.get('clients').focus();
        }),
      ),
    );
    box.tabIndex = -1;
    panel.prepend(box);
    box.focus();
  }
}
