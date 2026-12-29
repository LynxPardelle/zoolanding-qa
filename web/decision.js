const when = new Intl.DateTimeFormat('es-MX', {
  timeZone: 'America/Chicago',
  dateStyle: 'medium',
  timeStyle: 'short',
});

function element(tag, text, style) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (style) node.className = style;
  return node;
}

function button(text, click, style) {
  const node = element('button', text, style);
  node.type = 'button';
  node.onclick = click;
  return node;
}

function reviewLink(reviewUrl) {
  // The caller resolves the destination against the current project catalogue.
  let url;
  try {
    url = new URL(reviewUrl);
  } catch {
    return;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return;
  const link = element('a', 'Revisar en la página ↗');
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.setAttribute('aria-label', 'Revisar en la página (abre otra pestaña)');
  return link;
}

function history(decisions) {
  const details = element('details');
  const list = element('ol');
  for (const row of decisions.slice().reverse()) {
    const entry = element('li');
    const time = element('time', when.format(new Date(row.at)) + ' CT');
    time.dateTime = row.at;
    entry.append(
      element(
        'strong',
        (row.decision === 'approve' ? 'Aprobación' : 'Ajustes solicitados') + ' · Revisión ' + row.revision,
      ),
      time,
      element('p', row.summary),
    );
    if (row.comment) entry.append(element('b', 'Comentario del cliente'), element('p', row.comment));
    list.append(entry);
  }
  details.append(element('summary', 'Historial de decisiones (' + decisions.length + ')'), list);
  return details;
}

function choices({ ticket, run, api, load }) {
  const { id, revision } = ticket;
  const area = element('div');
  const actions = element('div', null, 'qa-decision-actions');
  const approve = button('Aprobar cambio', () => edit('approve', approve));
  const changes = button('Pedir ajustes', () => edit('changes', changes), 'secondary');
  actions.append(approve, changes);
  area.append(actions);

  function edit(decision, opener) {
    // Refreshing after a decision rebuilds the list. Keep only one draft open.
    const draft = document.querySelector('.qa-deciding textarea');
    if (draft) return draft.focus();
    const accepting = decision === 'approve';
    area.classList.add('qa-deciding');
    const prompt = accepting
      ? '¿Apruebas el cambio de ' +
        id +
        '? Se cerrará este reporte de QA. La publicación se gestiona por separado.'
      : '¿Qué falta en ' + id + '? El equipo recibirá tu comentario y retomará el reporte.';
    const label = element('label', accepting ? 'Comentario (opcional)' : 'Ajustes necesarios (obligatorio)');
    const field = element('textarea');
    field.rows = 3;
    field.maxLength = 500;
    field.required = !accepting;
    field.autocomplete = 'off';
    const hint = element('p', 'Hasta 500 caracteres. Evita enlaces, código y datos privados.', 'fine');
    hint.id = 'decision-hint-' + id;
    field.setAttribute('aria-describedby', hint.id);
    label.append(field);
    const error = element('p');
    error.setAttribute('role', 'alert');
    const row = element('div', null, 'qa-decision-actions');
    const confirm = button(accepting ? 'Confirmar aprobación' : 'Confirmar ajustes', send);
    const cancel = button('Cancelar', close, 'secondary');
    row.append(confirm, cancel);
    area.replaceChildren(element('p', prompt), label, hint, error, row);
    field.oninput = () => {
      error.textContent = '';
      field.removeAttribute('aria-invalid');
    };
    field.onkeydown = (e) => {
      if (e.key === 'Escape' && !e.isComposing) close();
    };
    field.focus();

    function close() {
      if (confirm.disabled) return;
      field.value = '';
      area.classList.remove('qa-deciding');
      area.replaceChildren(actions);
      opener.focus();
    }

    function invalid(message) {
      error.textContent = message;
      field.setAttribute('aria-invalid', 'true');
      field.focus();
    }

    function send() {
      if (!confirm.isConnected || confirm.disabled) return;
      const comment = field.value.trim();
      if (!accepting && !comment) return invalid('Describe qué debe ajustar el equipo.');
      if (
        field.value.length > 500 ||
        /[\p{Cc}\p{Cf}\p{Cs}<>{}]/u.test(comment.normalize('NFKC').replaceAll('\n', ''))
      )
        return invalid('Usa texto sin código de hasta 500 caracteres.');
      run(async () => {
        confirm.disabled = cancel.disabled = field.disabled = true;
        error.textContent = '';
        let saved = false;
        try {
          await api('decision', { id, revision, decision, comment });
          if (!area.isConnected) return;
          saved = true;
          await load();
          document.getElementById('report-' + id)?.focus();
        } catch (e) {
          if (!area.isConnected) return;
          if ([401, 403, 410].includes(e.status)) throw e;
          if (!saved && [400, 429].includes(e.status)) {
            confirm.disabled = cancel.disabled = field.disabled = false;
            if (e.status === 400)
              return invalid('Revisa el comentario. Evita enlaces, código y datos privados.');
            error.textContent = 'Espera unos minutos antes de volver a intentarlo.';
            return;
          }
          // A failed refresh can follow a committed decision. Require fresh state before another try.
          error.textContent = saved
            ? 'Decisión guardada. Pulsa Actualizar para ver el reporte.'
            : e.status === 409
              ? 'El reporte cambió. Pulsa Actualizar para revisar la versión actual.'
              : 'No pudimos confirmar tu decisión. Pulsa Actualizar para comprobar el estado del reporte.';
          area.classList.remove('qa-deciding');
          field.readOnly = true;
          field.disabled = false;
          row.remove();
          field.focus();
        }
      });
    }
  }
  return area;
}

export function decisionPanel({ ticket, operator, locked, api, run, load, reviewUrl }) {
  const { roundId, status, decisions = [] } = ticket;
  if (!Number.isSafeInteger(roundId) || roundId < 0) return document.createDocumentFragment();
  const panel = element('section', null, 'qa-decision');
  panel.setAttribute('aria-label', 'Revisión de ' + ticket.id);
  const latest = decisions.at(-1);
  if (status === 'awaiting') {
    panel.append(element('h3', 'Cambio verificado por el equipo'), element('p', ticket.summary));
    const link = reviewLink(reviewUrl);
    if (link) panel.append(link);
    if (locked) panel.append(element('p', 'Esta ronda es de solo lectura.', 'fine'));
    else if (operator) panel.append(element('p', 'Esperando la decisión del cliente.', 'fine'));
    else panel.append(choices({ ticket, run, api, load }));
  } else if (status === 'done') {
    panel.append(element('strong', 'Aprobado por el cliente'));
  } else if (latest?.decision === 'changes') {
    panel.append(element('strong', 'Ajustes solicitados'), element('p', latest.comment));
  } else if (latest) {
    panel.append(element('strong', 'Reporte reabierto'));
  } else return document.createDocumentFragment();
  if (decisions.length) panel.append(history(decisions));
  return panel;
}
