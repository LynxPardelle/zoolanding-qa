// Reopen only the freshly mounted panel for the same project after a successful refresh.
// No destination, confirmation code or server message is kept in this map.
const panels = new WeakMap();

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(text, click, style = 'secondary') {
  const node = element('button', text, style);
  node.type = click ? 'button' : 'submit';
  if (click) node.onclick = click;
  return node;
}

function feedback(action, status) {
  if (status === 429) return 'Espera unos minutos antes de intentarlo de nuevo.';
  if (status === 409)
    return action === 'confirm'
      ? 'La solicitud cambió o el código ya no está disponible. Si hace falta, pide otro código.'
      : 'La configuración cambió. Comprueba que el proyecto y el acceso sigan activos.';
  if (status === 502 && action === 'request')
    return 'No se confirmó el envío. Revisa tu correo antes de pedir otro código.';
  if (status === 400)
    return action === 'confirm'
      ? 'El código no coincide. Revisa los 8 dígitos del último correo.'
      : 'Revisa la dirección de correo.';
  return 'No pudimos confirmar la operación. Actualiza el proyecto antes de volver a intentarlo.';
}

export function mountAlerts({ root, alerts, api, load, run }) {
  panels.get(root)?.destroy();
  if (!['team', 'client'].includes(alerts?.scope)) {
    root.replaceChildren();
    return () => {};
  }
  const { active, pending, scope } = alerts;
  const team = scope === 'team';
  const status = pending
    ? active
      ? 'Cambio pendiente'
      : 'Por confirmar'
    : active
      ? 'Activos'
      : 'Sin activar';
  const toggle = button('Avisos por correo', () => (panel.hidden ? show() : close()));
  const indicator = element('span', status, pending ? 'pending' : active ? 'on' : '');
  const heading = element('div', '', 'qa-alerts-bar');
  const panel = element('section', '', 'qa-alerts-panel');
  const info = element('p', '', 'qa-alerts-info');
  const error = element('p');
  const body = element('div');
  const block = element('div', '', team ? 'qa-alerts' : 'qa-alerts qa-alerts-client');
  const project = new URLSearchParams(location.search).get('project');
  const instance = { destroy, show, scope };
  const current = () => panels.get(root) === instance && root.contains(block);
  panels.set(root, instance);
  indicator.id = 'qa-alerts-state';
  toggle.setAttribute('aria-describedby', indicator.id);
  toggle.setAttribute('aria-expanded', 'false');
  panel.id = 'qa-alerts-panel';
  panel.onkeydown = (event) => {
    if (event.key === 'Escape' && !toggle.disabled) {
      event.preventDefault();
      close();
    }
  };
  panel.hidden = true;
  toggle.setAttribute('aria-controls', panel.id);
  heading.append(toggle, indicator);
  block.append(heading);
  if (alerts.unconfirmed) {
    const warning = element(
      'p',
      'No se confirmó el envío del último aviso. Revisa el seguimiento en este portal.',
      'qa-alerts-warning',
    );
    warning.setAttribute('role', 'status');
    block.append(warning);
  }
  const title = element('h2', team ? 'Buzón del equipo' : 'Seguimiento de mis reportes');
  title.id = 'qa-alerts-title';
  panel.setAttribute('aria-labelledby', title.id);
  info.setAttribute('role', 'status');
  error.setAttribute('role', 'alert');
  const description = team
    ? 'Un solo buzón recibe los avisos de nuevos reportes y respuestas de clientes de este proyecto.'
    : 'Recibe la confirmación de tus reportes, las preguntas del equipo y los cambios de estado.';
  panel.append(
    title,
    element('p', description),
    info,
    error,
    body,
    element(
      'p',
      'Guardamos tu correo para estos avisos. Las capturas y los comentarios se consultan en el portal. Los avisos duran hasta 30 días o hasta que venza el acceso o el plazo del proyecto. Al renovar, comprueba si debes activarlos de nuevo.',
      'fine',
    ),
    element('p', 'Aunque falle un aviso, el folio y las respuestas se conservan en el portal.', 'fine'),
  );
  block.append(panel);
  root.replaceChildren(block);

  function clear() {
    for (const input of body.querySelectorAll('input')) input.value = '';
    for (const address of body.querySelectorAll('strong')) address.textContent = '';
    body.replaceChildren();
    info.textContent = error.textContent = '';
  }
  function destroy() {
    clear();
    if (!current()) return;
    panels.delete(root);
    block.remove();
  }
  function close() {
    clear();
    panel.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    toggle.focus();
  }
  function show(action, failure = '') {
    clear();
    panel.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    if (action === 'disable' && !pending && !active) {
      info.textContent = 'Avisos desactivados. No quedan solicitudes pendientes.';
    }
    if (pending) {
      info.textContent =
        'Escribe el último código que recibiste por correo. Dura hasta 10 minutos y admite 5 intentos.' +
        (active ? ' El buzón actual seguirá activo hasta que confirmes el cambio.' : '');
      field(true);
    } else if (active) {
      info.textContent =
        action === 'confirm' ? 'Correo verificado. Los avisos están activos.' : 'Los avisos están activos.';
      body.append(
        actions(
          button('Cambiar correo', () => field(false)),
          cancelButton(),
          button('Cerrar', close),
        ),
      );
      body.querySelector('button').focus();
    } else field(false);
    error.textContent = failure;
  }

  function actions(...nodes) {
    const row = element('div', '', 'qa-alerts-actions');
    row.append(...nodes);
    return row;
  }
  function cancelButton() {
    return button(active ? 'Desactivar avisos' : 'Cancelar solicitud', () => {
      clear();
      const question = active
        ? '¿Desactivar los avisos y cancelar cualquier cambio de correo pendiente' +
          (team ? ' para todo el equipo?' : '?')
        : '¿Cancelar la solicitud? El código dejará de funcionar.';
      const back = button('Volver', () => show());
      body.append(
        element('p', question),
        actions(
          back,
          button(
            active ? 'Confirmar baja' : 'Confirmar cancelación',
            () => send({ action: 'disable' }),
            'qa-alerts-danger',
          ),
        ),
      );
      back.focus();
    });
  }
  function field(verify, value = '') {
    if (!verify && (pending || active)) {
      clear();
      info.textContent =
        'Cuando pidas un código nuevo, usa el del último correo.' +
        (active ? ' El buzón actual seguirá activo hasta que verifiques el nuevo.' : '');
    }
    const form = element('form');
    form.autocomplete = 'off';
    const label = element('label', verify ? 'Código de 8 dígitos' : team ? 'Correo del equipo' : 'Tu correo');
    const input = element('input');
    input.type = verify ? 'text' : 'email';
    input.required = true;
    input.autocomplete = verify ? 'one-time-code' : 'off';
    input.autocapitalize = 'none';
    input.spellcheck = false;
    input.maxLength = verify ? 8 : 254;
    input.value = value;
    if (verify) {
      input.inputMode = 'numeric';
      input.pattern = '[0-9]{8}';
    }
    label.append(input);
    const row = actions(button(verify ? 'Verificar y activar' : 'Revisar correo', null, ''));
    if (verify)
      row.append(
        button('Pedir otro código', () => field(false)),
        cancelButton(),
      );
    row.append(verify || (!pending && !active) ? button('Cerrar', close) : button('Volver', () => show()));
    form.append(label, row);
    form.onsubmit = (event) => {
      event.preventDefault();
      if (!current() || !body.contains(form)) return;
      const value = input.value.trim();
      if (verify) {
        if (/^\d{8}$/.test(value)) send({ action: 'confirm', code: value });
        return;
      }
      if (!input.validity.valid || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        error.textContent = 'Escribe una dirección completa de correo.';
        input.focus();
        return;
      }
      clear();
      const destination = element('strong', value);
      const confirm = button(
        'Enviar código',
        () => {
          if (body.contains(destination)) send({ action: 'request', email: destination.textContent });
        },
        '',
      );
      body.append(
        element('p', 'Comprueba el destinatario antes de enviar el código de verificación.'),
        destination,
        actions(
          confirm,
          button('Corregir correo', () => field(false, destination.textContent)),
          button('Cerrar', close),
        ),
      );
      confirm.focus();
    };
    body.replaceChildren(form);
    input.focus();
  }

  function send(payload) {
    run(async () => {
      if (!current() || toggle.disabled) return;
      const { action } = payload;
      clear();
      toggle.disabled = true;
      info.textContent = action === 'request' ? 'Solicitando código…' : 'Guardando preferencias…';
      try {
        let failure;
        try {
          const response = await api('alerts', payload);
          if (response?.ok !== true) throw Error();
        } catch (e) {
          // Stale proofs and ambiguous deliveries can change the server state.
          if (e?.status !== 409 && e?.status !== 502) throw e;
          failure = feedback(action, e.status);
        }
        if (!current()) return;
        await load();
        const next = panels.get(root);
        if (
          next !== instance &&
          next?.scope === scope &&
          project === new URLSearchParams(location.search).get('project')
        ) {
          next.show(failure ? undefined : action, failure);
        } else if (current()) throw Error();
      } catch (e) {
        if (!current()) return;
        if ([401, 403, 410].includes(e?.status)) {
          throw Object.assign(new Error('Revisa tu sesión y tu acceso al proyecto.'), { status: e.status });
        }
        show(undefined, feedback(action, e?.status));
      } finally {
        toggle.disabled = false;
      }
    });
  }
  return destroy;
}
