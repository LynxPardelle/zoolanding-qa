const mounts = new WeakMap();
const phases = { open: 'En recepción', review: 'En revisión', closed: 'Cerrada' };

function element(tag, text, style) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (style) node.className = style;
  return node;
}

function actionButton(label, click, style = 'secondary') {
  const node = element('button', label, style);
  node.type = click ? 'button' : 'submit';
  if (click) node.onclick = click;
  return node;
}

function field(form, key, title, limit, required) {
  const label = element('label', title);
  const input = element('input');
  input.id = 'round-' + key;
  input.required = required;
  input.maxLength = limit;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-describedby', 'round-privacy');
  label.append(input);
  form.append(label);
  return input;
}

export function mountRounds({
  root,
  rounds,
  tickets,
  api,
  run,
  load,
  onFilter,
  selected = '',
  projectTitle,
}) {
  mounts.get(root)?.();
  if (!Array.isArray(rounds?.items)) {
    root.replaceChildren();
    return () => {};
  }
  const { items, version, manage } = rounds;
  const last = items.at(-1);
  const visible = last ? tickets.filter((t) => t.roundId === last.id) : [];
  const approved = visible.filter((t) => t.status === 'done').length;
  const awaiting = visible.filter((t) => t.status === 'awaiting').length;
  const section = element('section', '', 'qa-rounds');
  section.setAttribute('aria-label', 'Rondas de QA');
  const summary = element('div', '', 'qa-round-summary');
  const tools = element('div', '', 'qa-round-tools');
  const actions = element('div', '', 'qa-round-actions');
  const panel = element('div', '', 'qa-round-editor');
  const error = element('p');
  error.setAttribute('role', 'alert');
  panel.id = 'qa-round-editor';
  panel.hidden = true;
  let opener,
    sending = false;
  const current = () => mounts.get(root) === cleanup && root.contains(section);

  if (projectTitle) summary.append(element('small', projectTitle));
  if (last) {
    const line = element('div', '', 'qa-round-line');
    const label = (last.phase === 'closed' ? 'Última ronda ' : 'Ronda ') + last.id;
    line.append(element('small', label), element('span', phases[last.phase], 'qa-round-phase ' + last.phase));
    summary.append(line, element('h2', last.name));
    const dates = [last.release && 'Versión ' + last.release];
    for (const [label, value] of [
      ['Apertura', last.openedAt],
      ['Cierre', last.closedAt],
    ]) {
      if (value)
        dates.push(
          label +
            ' ' +
            new Date(value).toLocaleDateString('es-MX', { dateStyle: 'medium', timeZone: 'America/Chicago' }),
        );
    }
    if (dates.some(Boolean)) summary.append(element('p', dates.filter(Boolean).join(' · '), 'fine'));
    if (visible.length) {
      const progress = element('progress');
      progress.max = visible.length;
      progress.value = approved;
      progress.setAttribute('aria-label', 'Reportes aprobados en la ronda ' + last.id);
      summary.append(progress, element('strong', approved + ' de ' + visible.length + ' aprobados'));
      if (awaiting)
        summary.append(element('span', ' · Pendientes de aprobación del cliente (' + awaiting + ')'));
    } else summary.append(element('p', 'Sin reportes en esta ronda.', 'fine'));
    if (last.phase === 'review') {
      summary.append(
        element('p', 'Recepción en pausa. Aún se pueden revisar los cambios y responder.', 'fine'),
      );
    }
    if (last.phase === 'closed')
      summary.append(
        element(
          'p',
          last.id >= 100
            ? 'Se alcanzó el límite de 100 rondas. Los reportes se conservan para consulta.'
            : 'Los reportes se conservan para consulta. La recepción se reanudará al abrir otra ronda.',
          'fine',
        ),
      );
  } else {
    summary.append(
      element('h2', 'Recepción sin rondas'),
      element('p', 'Los nuevos reportes se guardan sin agrupar.', 'fine'),
    );
  }

  const filter = element('select');
  filter.id = 'round-filter';
  filter.add(new Option('Todas las rondas', ''));
  for (const item of items.slice().reverse()) {
    filter.add(
      new Option('Ronda ' + item.id + ' · ' + item.name + ' · ' + phases[item.phase], String(item.id)),
    );
  }
  if (tickets.some((t) => t.roundId === 0)) filter.add(new Option('Sin agrupar', '0'));
  if (tickets.some((t) => t.roundId == null)) filter.add(new Option('Reportes anteriores', 'legacy'));
  filter.value = selected;
  if (filter.selectedIndex < 0) filter.value = '';
  let previous = filter.value;
  filter.onchange = () => {
    if (!current()) return;
    // The host can refuse a filter change while a reply or decision is being edited.
    if (onFilter(filter.value) === false) filter.value = previous;
    else previous = filter.value;
  };
  if (filter.length > 1) {
    const label = element('label', 'Filtrar reportes');
    label.append(filter);
    tools.append(label);
  }
  function control(label, action) {
    const button = actionButton(label, () => edit(button, action));
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', panel.id);
    actions.append(button);
    return button;
  }

  if (manage === true) {
    if (!last || (last.phase === 'closed' && last.id < 100))
      control(last ? 'Abrir siguiente ronda' : 'Abrir primera ronda', 'open');
    if (last?.phase === 'open') control('Pasar a revisión', 'review');
    if (last?.phase === 'review') {
      control('Retomar recepción', 'resume');
      const close = control('Cerrar ronda', 'close');
      if (approved < visible.length) {
        const help = element(
          'p',
          'Para cerrar, todos los reportes de esta ronda deben estar aprobados.',
          'fine',
        );
        help.id = 'round-close-help';
        close.disabled = true;
        close.setAttribute('aria-describedby', help.id);
        summary.append(help);
      }
    }
    if (actions.childElementCount) tools.append(actions);
  }
  section.append(summary, tools, panel, error);
  root.replaceChildren(section);
  mounts.set(root, cleanup);

  function clear() {
    for (const input of panel.querySelectorAll('input')) input.value = '';
    error.textContent = '';
    panel.replaceChildren();
    panel.hidden = true;
    opener?.setAttribute('aria-expanded', 'false');
  }
  function cleanup() {
    clear();
    section.remove();
    if (mounts.get(root) === cleanup) mounts.delete(root);
  }
  function cancel() {
    if (sending) return;
    clear();
    opener.focus();
  }
  section.onkeydown = (event) => {
    if (event.key === 'Escape' && !panel.hidden) {
      event.preventDefault();
      cancel();
    }
  };
  function edit(button, action) {
    if (!current() || sending || button.disabled) return;
    if (opener === button && !panel.hidden) return cancel();
    clear();
    opener = button;
    button.setAttribute('aria-expanded', 'true');
    panel.hidden = false;
    const form = element('form');
    form.autocomplete = 'off';
    const back = actionButton('Cancelar', cancel);
    const titles = {
      open: 'Confirmar apertura',
      review: 'Confirmar revisión',
      resume: 'Confirmar recepción',
      close: 'Confirmar cierre',
    };
    const confirm = actionButton(titles[action], null, action === 'close' ? 'qa-round-close' : '');
    const row = element('div', '', 'qa-round-actions');
    row.append(back, confirm);
    const info = {
      open: 'Solo los nuevos reportes se asignarán a esta ronda. Los anteriores conservarán su grupo.',
      review:
        'Se pausarán los nuevos reportes. El cliente podrá revisar los cambios, aprobarlos o pedir ajustes.',
      resume: 'Se volverán a admitir reportes en la misma ronda.',
      close:
        'El cierre es definitivo. Esta ronda quedará disponible solo para consulta. ' +
        (last?.id >= 100
          ? 'Ya se alcanzó el límite de rondas.'
          : 'Abrir otra ronda permitirá recibir nuevos reportes.'),
    };
    const heading = element(
      'h3',
      action === 'open' ? button.textContent : button.textContent + ' · Ronda ' + last.id + ' · ' + last.name,
    );
    heading.id = 'round-title';
    const effect = element('p', info[action]);
    effect.id = 'round-effect';
    const deadline = element(
      'p',
      'Los 30 días de acceso al proyecto empiezan con el primer reporte o al abrir la primera ronda, lo que ocurra antes. Cambiar de ronda no amplía el plazo.',
      'fine',
    );
    deadline.id = 'round-deadline';
    panel.append(heading, effect, deadline);
    form.setAttribute('aria-labelledby', heading.id);
    confirm.setAttribute('aria-describedby', effect.id + ' ' + deadline.id);
    let name, release;
    if (action === 'open') {
      const privacy = element(
        'p',
        'Estos datos serán visibles para los clientes. Evita datos personales, enlaces y credenciales.',
        'fine',
      );
      privacy.id = 'round-privacy';
      panel.append(privacy);
      name = field(form, 'name', 'Nombre público de la ronda', 60, true);
      release = field(form, 'release', 'Versión (opcional)', 30, false);
      name.oninput = () => name.setCustomValidity('');
    }
    form.append(row);
    panel.append(form);
    form.onsubmit = (event) => {
      event.preventDefault();
      if (!current() || !panel.contains(form) || sending) return;
      if (name && !name.value.trim()) {
        name.setCustomValidity('Escribe el nombre de la ronda.');
        name.reportValidity();
        return;
      }
      const body = name
        ? { action, version, name: name.value.trim(), release: release.value.trim() }
        : { action, version, id: last.id };
      run(async () => {
        if (!current() || !panel.contains(form) || sending) return;
        sending = true;
        error.textContent = '';
        section.setAttribute('aria-busy', 'true');
        const enabled = section.querySelectorAll('button:enabled, input:enabled, select:enabled');
        for (const control of enabled) control.disabled = true;
        let saved = false;
        try {
          const result = await api('rounds', body);
          if (!current()) return;
          if (result?.ok !== true) throw Error();
          saved = true;
          clear();
          await load();
        } catch (e) {
          if (!current()) return;
          if ([401, 403, 410].includes(e?.status)) {
            clear();
            throw Object.assign(new Error('Revisa tu sesión y tu acceso al proyecto.'), { status: e.status });
          }
          if (!saved && e?.status === 400 && name) {
            for (const control of enabled) control.disabled = false;
            error.textContent = 'Revisa el nombre y la versión. Evita enlaces y datos privados.';
            name.focus();
            return;
          }
          // A lost response can follow a successful write. Require a fresh read before another change.
          clear();
          filter.disabled = false;
          error.textContent = saved
            ? 'Cambio guardado. Pulsa Actualizar para ver la ronda.'
            : e?.status === 409
              ? 'El proyecto cambió. Pulsa Actualizar para revisar la ronda.'
              : 'No se pudo confirmar la operación. Pulsa Actualizar para comprobar el estado de la ronda.';
          error.tabIndex = -1;
          error.focus();
        } finally {
          sending = false;
          section.removeAttribute('aria-busy');
        }
      });
    };
    (name || back).focus();
  }
  return cleanup;
}
