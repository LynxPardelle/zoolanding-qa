function element(tag, text, style) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (style) el.className = style;
  return el;
}

function button(text, onClick, style = 'secondary') {
  return Object.assign(element('button', text, style), { type: 'button', onclick: onClick });
}

export function openAssignmentMail({ root, request }) {
  if (root.querySelector('dialog[open]')) return;
  const dialog = element('dialog', '', 'work-dialog');
  const title = element('h2', 'Avisos de asignación');
  title.id = 'assignment-mail-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const close = button('×', () => dialog.close(), 'work-close');
  close.setAttribute('aria-label', 'Cerrar');
  const info = element('p', 'Consultando tus preferencias…', 'op-muted');
  info.setAttribute('role', 'status');
  info.tabIndex = -1;
  const area = element('div', '', 'work-fields');
  const alert = element('p', '', 'work-error');
  alert.setAttribute('role', 'alert');
  alert.tabIndex = -1;
  area.append(info, alert);
  dialog.append(close, element('small', 'Mi trabajo'), title, area);
  root.append(dialog);
  let busy = false;
  dialog.onclose = () => dialog.remove();
  dialog.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  dialog.addEventListener('beforeleave', (e) => {
    if (busy) e.preventDefault();
  });
  dialog.showModal();
  async function run(body) {
    if (busy || !dialog.open) return;
    busy = true;
    alert.textContent = '';
    const controls = [...dialog.querySelectorAll('button, input')];
    for (const c of controls) c.disabled = true;
    try {
      const result = await request(body);
      if (dialog.isConnected && dialog.open) paint(result, body.action);
    } catch (err) {
      if (!dialog.isConnected) return;
      alert.textContent =
        err.status && err.message
          ? err.message
          : 'No se pudo confirmar el cambio. Revisa tu conexión y vuelve a consultar.';
      if (body.action === 'status' && !area.querySelector('button'))
        area.append(button('Volver a consultar', () => run({ action: 'status' })));
      alert.focus();
    } finally {
      busy = false;
      for (const c of controls) c.disabled = false;
    }
  }
  function entry(proof) {
    const form = element('form');
    const fields = element('div', '', 'work-fields');
    const label = element('label', proof ? 'Código de 8 dígitos' : 'Tu correo de trabajo');
    const control = Object.assign(element('input'), {
      name: proof ? 'code' : 'email',
      type: proof ? 'text' : 'email',
      required: true,
      maxLength: proof ? 8 : 254,
      autocomplete: proof ? 'one-time-code' : 'email',
    });
    if (proof) Object.assign(control, { inputMode: 'numeric', pattern: '[0-9]{8}' });
    const submit = element('button', proof ? 'Confirmar avisos' : 'Enviar código');
    submit.type = 'submit';
    label.append(control);
    fields.append(label, submit);
    form.append(fields);
    form.onsubmit = (e) => {
      e.preventDefault();
      const value = control.value.trim();
      if (proof) control.value = '';
      run(proof ? { action: 'confirm', code: value } : { action: 'request', email: value });
    };
    return form;
  }
  function paint({ available, registered, active, pending, unconfirmed }, action) {
    area.replaceChildren(info);
    const ready = available && registered;
    info.textContent = !available
      ? 'Los envíos por correo están en pausa.'
      : !registered
        ? 'Para recibir avisos, registra tu alias en el directorio y comprueba que esté activo.'
        : active
          ? 'Avisos activos. Recibirás un correo cuando te asignen una tarea en cualquiera de tus proyectos activos.'
          : pending && action !== 'replace'
            ? 'Escribe el código que enviamos a tu correo. Vence en 10 minutos.'
            : action === 'disable'
              ? 'Avisos desactivados. Puedes seguir revisando tus asignaciones en Mi trabajo.'
              : 'Recibe un correo cuando te asignen una tarea en cualquiera de tus proyectos activos.';
    if (ready && active && unconfirmed)
      area.append(
        element(
          'p',
          'No pudimos confirmar el último envío. Revisa tus pendientes en Mi trabajo.',
          'work-error',
        ),
      );
    if (ready && !active) {
      area.append(
        element(
          'p',
          'Solo tú controlas estos avisos. La dirección no se muestra al equipo. La suscripción dura hasta 30 días o hasta que termine tu acceso, lo que ocurra primero.',
          'op-muted',
        ),
      );
      area.append(entry(pending && action !== 'replace'));
      if (pending && action !== 'replace')
        area.append(
          button('Usar otro correo o solicitar otro código', () => {
            alert.textContent = '';
            paint({ available, registered, active, pending }, 'replace');
            area.querySelector('input').focus();
          }),
        );
    }
    if (active || pending)
      area.append(
        button(active ? 'Desactivar avisos' : 'Cancelar verificación', () => run({ action: 'disable' })),
      );
    area.append(alert);
    info.focus();
  }
  run({ action: 'status' });
}
