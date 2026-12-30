// This switch belongs to the selected project, independent of immediate alerts.
export function mountReminders(root, detail, api, run) {
  const section = document.createElement('details');
  const summary = document.createElement('summary');
  const panel = document.createElement('div');
  const feedback = document.createElement('p');
  feedback.setAttribute('role', 'status');
  section.append(summary, panel, feedback);
  root.replaceChildren(section);
  function render() {
    const active = detail.reminders.active;
    summary.textContent = 'Recordatorios por correo · ' + (active ? 'Activados' : 'Desactivados');
    const explanation = document.createElement('p');
    explanation.textContent =
      'Recibe como máximo un correo al día por este proyecto si tienes preguntas o cambios por revisar desde hace 24 horas. El último día de acceso también incluimos pendientes recientes.';
    const form = document.createElement('form');
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.textContent = active ? 'Desactivar recordatorios' : 'Activar recordatorios';
    const email = document.createElement('input');
    if (!active) {
      const label = document.createElement('label');
      label.textContent = 'Confirma el correo con el que entraste';
      email.type = 'email';
      email.autocomplete = 'email';
      email.required = true;
      email.maxLength = 254;
      label.append(email);
      form.append(label);
    }
    form.append(submit);
    panel.replaceChildren(explanation, form);
    section.ontoggle = () => {
      if (!section.open) form.reset();
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      run(async () => {
        feedback.textContent = 'Guardando…';
        submit.disabled = true;
        try {
          const result = await api('-reminders', {
            project: detail.project,
            ...(active ? { action: 'disable' } : { action: 'enable', email: email.value.trim() }),
          });
          if (!root.isConnected) return;
          detail.reminders = result;
          form.reset();
          render();
          summary.focus();
          feedback.textContent = result.active
            ? 'Recibirás recordatorios en tu correo.'
            : 'Dejaste de recibir recordatorios de este proyecto.';
        } catch (error) {
          feedback.textContent = '';
          if (error.status !== 400) throw error;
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
