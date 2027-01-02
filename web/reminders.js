// Each project may expose either preference or both. They never share consent or an address field.
export function mountReminders(root, detail, api, run) {
  root.replaceChildren();
  if (detail.instantAlerts) mountPreference(root, detail, api, run, 'instantAlerts');
  if (detail.reminders) mountPreference(root, detail, api, run, 'reminders');
}

function mountPreference(root, detail, api, run, key) {
  const instant = key === 'instantAlerts';
  const section = document.createElement('details');
  section.id = instant ? 'instant-alerts' : 'daily-reminders';
  const summary = document.createElement('summary');
  const panel = document.createElement('div');
  const feedback = document.createElement('p');
  feedback.setAttribute('role', 'status');
  section.append(summary, panel, feedback);
  root.append(section);
  function render() {
    const { active, unconfirmed } = detail[key];
    summary.textContent = instant
      ? 'Avisos inmediatos por correo · ' + (active ? 'Activados' : 'Sin activar en este correo')
      : 'Recordatorios por correo · ' + (active ? 'Activados' : 'Desactivados');
    const explanation = document.createElement('p');
    explanation.textContent = instant
      ? 'Recibe un correo cuando envíes un reporte, cambie su estado, el equipo te haga una pregunta o te pida revisar un cambio. Estos avisos son independientes de los recordatorios diarios.'
      : 'Recibe como máximo un correo al día por este proyecto si tienes preguntas o cambios por revisar desde hace 24 horas. El último día de acceso también incluimos pendientes recientes.';
    panel.replaceChildren(explanation);
    if (instant && active && unconfirmed) {
      const warning = document.createElement('p');
      warning.textContent = 'No se pudo confirmar el envío de un aviso reciente. Consulta tus reportes aquí.';
      panel.append(warning);
    }
    const form = document.createElement('form');
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.textContent =
      (active ? 'Desactivar ' : 'Activar ') + (instant ? 'avisos inmediatos' : 'recordatorios');
    const email = document.createElement('input');
    if (!active) {
      const label = document.createElement('label');
      label.textContent = instant
        ? 'Correo con el que entraste al portal'
        : 'Confirma el correo con el que entraste';
      email.type = 'email';
      email.autocomplete = instant ? 'off' : 'email';
      email.required = true;
      email.maxLength = 254;
      label.append(email);
      form.append(label);
      if (instant) {
        const box = document.createElement('div');
        box.className = 'qa-testing';
        const consent = document.createElement('label');
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.required = true;
        check.autocomplete = 'off';
        consent.append(
          check,
          'Quiero recibir avisos inmediatos en este correo. Reemplazará al que usaba para mis avisos de este proyecto.',
        );
        box.append(consent);
        form.append(box);
      }
    }
    form.append(submit);
    panel.append(form);
    section.ontoggle = () => {
      if (!section.open) form.reset();
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      run(async () => {
        feedback.textContent = 'Guardando…';
        submit.disabled = true;
        try {
          const result = await api(instant ? '-alerts' : '-reminders', {
            project: detail.project,
            ...(active ? { action: 'disable' } : { action: 'enable', email: email.value.trim() }),
          });
          if (!root.isConnected) return;
          if (result?.active !== !active) throw new Error('preference');
          detail[key] = { active: result.active };
          form.reset();
          render();
          summary.focus();
          const name = instant ? 'avisos inmediatos' : 'recordatorios';
          feedback.textContent = result.active
            ? 'Recibirás ' + name + ' en tu correo.'
            : 'Dejaste de recibir ' + name + ' de este proyecto.';
        } catch (error) {
          if (!root.isConnected) return;
          feedback.textContent = '';
          form.reset();
          if (instant && ![400, 401, 403, 410, 429].includes(error.status)) {
            feedback.textContent =
              'No pudimos confirmar el cambio. Pulsa Actualizar para revisar tus avisos.';
            return;
          }
          if (error.status !== 400 || active) throw error;
          feedback.textContent = 'Escribe el mismo correo que usaste para entrar al portal.';
          email.focus();
        } finally {
          submit.disabled = false;
        }
      });
    };
  }
  render();
}
