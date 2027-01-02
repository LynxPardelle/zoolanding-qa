// Private manager view. Keep editable copy and the open transfer in this tab only.
const destination = 'https://test.logsofchange.lynxpardelle.com';
const clock = new Intl.DateTimeFormat('es-MX', {
  timeZone: 'America/Chicago',
  dateStyle: 'medium',
  timeStyle: 'short',
  hourCycle: 'h23',
});
const when = (iso) => clock.format(new Date(iso)) + ' CT';
const states = {
  draft: 'Borrador',
  pending_review: 'En revisión',
  accepted: 'Aceptada',
  changes_requested: 'Cambios solicitados',
};
function status(row) {
  if (!row) return 'Por vincular';
  if (row.published === true) return 'Publicada';
  return states[row.status] || 'Sin confirmar';
}
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function block(cls, ...items) {
  const node = el('div', null, cls);
  node.append(...items);
  return node;
}
function button(label, click, cls) {
  const b = el('button', label, cls);
  b.type = 'button';
  b.onclick = click;
  return b;
}
function label(text, input) {
  const wrap = el('label', text);
  wrap.append(input);
  return wrap;
}
function link(text, url) {
  const a = el('a', text);
  a.href = url;
  return a;
}
function ticketLink(project, id) {
  const a = link(
    id,
    '/board?project=' + encodeURIComponent(project.id) + '#ticket=' + encodeURIComponent(id),
  );
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}
function note(message = '') {
  const p = el('p', message, 'dl-note');
  p.setAttribute('role', 'status');
  return p;
}
function feedback(p, message, error = false) {
  p.classList.toggle('dl-error', error);
  p.textContent = message;
}
function reason(e) {
  return e.status
    ? e.message
    : 'No pudimos confirmar la operación. Actualiza el historial antes de repetirla.';
}
function unavailable(p, now) {
  return !p.enabled || p.unreadable || (p.endsAt !== null && p.endsAt <= now);
}
function available(p) {
  return p.tickets.filter((t) => t.deliveryReady === true);
}
function key(t) {
  return { id: t.id, revision: t.revision, workVersion: t.workVersion ?? 0 };
}
function destinationHint(project, item) {
  const receipt = item.receipt ?? project.deliveries?.find((entry) => entry.receipt)?.receipt;
  const text = receipt
    ? 'Destino en Logs of Change · ' +
      receipt.orgId +
      ' / ' +
      receipt.projectId +
      (item.receipt ? ' · Entrega ' + receipt.releaseId : '')
    : 'Comprueba la organización y el proyecto en Logs of Change. La primera vinculación fija el destino de las siguientes entregas de este proyecto de QA.';
  return el('p', text, 'dl-destination');
}
function focus(node) {
  node.tabIndex = -1;
  node.focus({ preventScroll: true });
  node.scrollIntoView({ block: 'nearest' });
}

export function renderDeliveries(root, state, { post, refresh, snapshot }) {
  const panel = el('section', null, 'deliveries');
  const projects = state.projects.filter((p) => !p.unreadable && (p.endsAt === null || p.endsAt > state.now));
  const active = projects.filter((p) => !unavailable(p, state.now));
  let current =
    active.find((p) => p.id === state.project && available(p).length) ??
    active.find((p) => available(p).length) ??
    active[0];
  const picker = el('section', null, 'dl-panel');
  const history = el('section', null, 'dl-history');
  const heading = el('h2', 'Historial de entregas');
  const connection = block('dl-connection');
  connection.hidden = true;
  const cards = block('dl-cards');
  const projectFilter = el('select');
  projectFilter.add(new Option('Todos los proyectos', ''));
  projects.forEach((p) => projectFilter.add(new Option(p.title, p.id)));
  const find = el('input');
  find.type = 'search';
  find.placeholder = 'Nombre o folio';
  find.maxLength = 160;
  const stats = el('p', null, 'dl-muted');
  stats.setAttribute('role', 'status');
  const nav = el('nav');
  nav.append(
    link('← Mi trabajo', '#work'),
    link('Ejecuciones de IA', '#executions'),
    button('Ver historial ↓', () => focus(heading), 'secondary'),
  );
  const title = el('h1', 'Entregas');
  panel.append(
    nav,
    title,
    el(
      'p',
      'Agrupa las aprobaciones de un proyecto y da seguimiento a la entrega en Logs of Change.',
      'dl-muted',
    ),
  );
  if (projects.length !== state.projects.length)
    panel.append(
      note('Hay proyectos vencidos o no disponibles. Solo se muestran los que pudimos consultar.'),
    );
  history.append(
    heading,
    el(
      'p',
      'Para recibir cambios automáticamente, abre la entrega en Logs of Change y activa el seguimiento al compartir su estado. También puedes actualizarla manualmente.',
      'dl-muted',
    ),
    block('dl-filters', label('Filtrar por proyecto', projectFilter), label('Buscar entrega', find)),
    stats,
    connection,
    cards,
  );
  panel.append(block('dl-grid', picker, history));
  root.replaceChildren(panel);
  const live = () => panel.isConnected && location.hash === '#deliveries';
  let transfer,
    early,
    checkedAt = state.now,
    polling = false,
    generation = 0;
  const pollMessage = note();
  history.insertBefore(pollMessage, cards);
  async function poll() {
    if (
      !live() ||
      !snapshot ||
      document.hidden ||
      polling ||
      transfer ||
      !projects.some(
        (p) =>
          p.enabled && p.deliveries?.some((d) => d.tracking && !d.stale && d.tracking.expiresAt > checkedAt),
      )
    )
      return;
    const prior = generation;
    polling = true;
    try {
      const next = await snapshot();
      if (!live() || transfer || generation !== prior) return;
      let partial = false;
      for (const project of projects) {
        const source = next.projects.find((p) => p.id === project.id);
        if (!source || source.unreadable || (source.endsAt !== null && source.endsAt <= next.now)) {
          partial = true;
          continue;
        }
        // Update only watched cards. Never replace an in-progress draft,
        // filters or focused controls, even if a request finishes late.
        for (const [i, old] of (project.deliveries ?? []).entries()) {
          if (!old.tracking) continue;
          const fresh = source.deliveries?.find((d) => d.id === old.id);
          if (!fresh) {
            partial = true;
            continue;
          }
          const row = [...cards.children].find((n) => n.dataset.delivery === old.id);
          if (
            row &&
            (row.inert ||
              row.querySelector('.dl-cancel[open]') ||
              (row !== document.activeElement && row.contains(document.activeElement)))
          )
            continue;
          if (
            JSON.stringify(fresh) === JSON.stringify(old) &&
            old.tracking.expiresAt > checkedAt === old.tracking.expiresAt > next.now
          )
            continue;
          project.deliveries[i] = fresh;
          if (row) {
            const replacement = card(project, fresh, '', next.now);
            replacement.querySelector('details').open = row.querySelector('details').open;
            const focused = row === document.activeElement;
            row.replaceWith(replacement);
            if (focused) {
              replacement.tabIndex = -1;
              replacement.focus({ preventScroll: true });
            }
          }
        }
      }
      checkedAt = next.now;
      feedback(
        pollMessage,
        partial ? 'Algunos proyectos no se pudieron consultar. Actualiza el tablero.' : '',
        partial,
      );
    } catch {
      if (live() && generation === prior)
        feedback(
          pollMessage,
          'No pudimos actualizar el historial. Conservamos el último estado recibido.',
          true,
        );
    } finally {
      polling = false;
    }
  }
  const interval = setInterval(poll, 60000);
  document.addEventListener('visibilitychange', poll);
  function disconnect() {
    if (transfer) clearTimeout(transfer.timer);
    transfer = undefined;
    connection.hidden = true;
    connection.replaceChildren();
  }
  // Each transfer is scoped to one authorized window and one QA reservation.
  function start(project, item, rowMessage) {
    if (transfer?.busy) return feedback(rowMessage, 'Espera a que termine la sincronización.', true);
    disconnect();
    const child = window.open(destination + '/', '_blank');
    if (!child) {
      feedback(
        rowMessage,
        'El navegador bloqueó la ventana. Permite las ventanas emergentes para vincular el estado.',
        true,
      );
      return;
    }
    feedback(rowMessage, '');
    const message = note();
    const stop = button('Desconectar ventana', disconnect, 'secondary');
    connection.replaceChildren(
      el('b', project.title + ' · ' + item.title),
      destinationHint(project, item),
      message,
      stop,
    );
    connection.hidden = false;
    const timer = setTimeout(() => {
      transfer = undefined;
      stop.textContent = 'Cerrar';
      feedback(message, 'La conexión venció. Vuelve a abrir Logs of Change desde esta entrega.', true);
    }, 600000);
    transfer = {
      project,
      item,
      child,
      message,
      timer,
      stop,
      expires: Date.now() + 600000,
      imported: false,
      busy: false,
    };
    const steps = item.receipt
      ? 'Elige el mismo proyecto y abre la entrega vinculada.'
      : 'Si ya guardaste la entrega, selecciónala. Si es nueva, elige el proyecto, pulsa Nueva entrega → Importar desde QA y guarda el borrador sin cambiar el texto.';
    feedback(
      message,
      steps +
        ' Pulsa Compartir estado con QA en la entrega. Mantén esta pestaña abierta durante el proceso. Tienes 10 minutos.',
    );
    connection.scrollIntoView({ block: 'nearest' });
  }
  async function receive(event) {
    const channel = transfer;
    const { type, request, receipt, automatic } = event.data ?? {};
    if (
      !channel ||
      !live() ||
      channel.busy ||
      event.origin !== destination ||
      event.source !== channel.child ||
      Date.now() > channel.expires ||
      typeof request !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request)
    )
      return;
    const { item, project, child, message } = channel;
    const valid = () => live() && channel === transfer && Date.now() <= channel.expires;
    const send = (data) => child.postMessage({ ...data, request }, destination);
    if (type === 'qa-draft-request' && !item.receipt && !channel.imported) {
      channel.busy = true;
      channel.stop.disabled = true;
      try {
        const { copy } = await post('delivery-copy', project.id, { id: item.id });
        if (!valid()) return;
        channel.imported = true;
        send({ type: 'qa-draft-response', copy });
        feedback(
          message,
          'Texto enviado al editor. Guarda el borrador y pulsa Compartir estado con QA para vincularlo.',
        );
      } catch (e) {
        if (valid()) {
          send({ type: 'qa-draft-response', copy: null });
          feedback(message, reason(e), true);
        }
      } finally {
        channel.busy = false;
        channel.stop.disabled = false;
      }
    } else if (type === 'qa-release-status' && receipt && typeof receipt === 'object') {
      if (automatic !== undefined && !['release', 'both'].includes(automatic)) return;
      channel.busy = true;
      channel.stop.disabled = true;
      try {
        const { delivery, watch } = await post('delivery-sync', project.id, {
          id: item.id,
          receipt,
          ...(automatic && { automatic, watchId: item.tracking?.id ?? '' }),
        });
        if (!valid()) return;
        send({ type: 'qa-release-ack', ok: true, ...(automatic && watch && { watch }) });
        disconnect();
        saved(project, delivery, 'Estado actualizado desde Logs of Change.');
        if (watch) {
          clearTimeout(early);
          early = setTimeout(poll, 3000);
        }
      } catch (e) {
        if (valid()) {
          send({ type: 'qa-release-ack', ok: false });
          feedback(message, reason(e), true);
        }
      } finally {
        channel.busy = false;
        channel.stop.disabled = false;
      }
    }
  }
  window.addEventListener('message', receive);
  function saved(p, item, notice) {
    generation++;
    const items = (p.deliveries ??= []);
    const index = items.findIndex((v) => v.id === item.id);
    if (index < 0) items.push(item);
    else items[index] = item;
    projectFilter.value = '';
    find.value = '';
    draw(item.id, notice);
  }
  function choose() {
    picker.replaceChildren(el('small', 'Paso 1 de 2'), el('h2', 'Selecciona los cambios'));
    if (!current) {
      picker.append(note('No hay proyectos activos disponibles.'));
      return;
    }
    const projectsList = el('select');
    for (const p of active) projectsList.add(new Option(p.title + ' · ' + available(p).length, p.id));
    projectsList.value = current.id;
    projectsList.onchange = () => {
      current = active.find((p) => p.id === projectsList.value);
      choose();
    };
    picker.append(label('Proyecto de origen', projectsList));
    const selected = new Set();
    const ready = available(current);
    if (!ready.length) {
      picker.append(
        el(
          'p',
          'Sin cambios disponibles. Aquí aparecen los reportes aprobados por el cliente que todavía no forman parte de una entrega.',
          'dl-muted',
        ),
      );
      return;
    }
    const list = block('dl-pick');
    const tally = note();
    const message = note();
    const next = button('Preparar entrega', async () => {
      const p = current;
      const refs = Array.from(selected, (t) => key(t));
      picker.inert = true;
      try {
        const { copy } = await post('delivery-preview', p.id, { refs });
        if (live()) edit(p, refs, copy);
      } catch (e) {
        feedback(message, reason(e), true);
      } finally {
        picker.inert = false;
      }
      if (live() && picker.querySelector('h2')) focus(picker.querySelector('h2'));
    });
    function count() {
      tally.textContent = 'Folios seleccionados · ' + selected.size + ' de 30 permitidos';
      next.disabled = !selected.size;
      for (const input of list.querySelectorAll('input'))
        input.disabled = selected.size === 30 && !input.checked;
    }
    for (const t of ready) {
      const check = el('input');
      check.type = 'checkbox';
      check.onchange = () => {
        if (check.checked) selected.add(t);
        else selected.delete(t);
        count();
      };
      const text = block(
        'dl-context',
        el('b', t.id + ' · Revisión ' + t.revision),
        el('span', t.context || 'Cambio aprobado'),
      );
      const wrap = el('label', null, 'dl-choice');
      wrap.append(check, text);
      const view = ticketLink(current, t.id);
      view.textContent = 'Ver';
      view.setAttribute('aria-label', 'Consultar ' + t.id + ' en otra pestaña');
      list.append(block('dl-row', wrap, view));
    }
    count();
    picker.append(list, tally, message, next);
  }
  function edit(project, refs, copy) {
    const h = el('h2', 'Revisa el borrador');
    picker.replaceChildren(
      el('small', 'Paso 2 de 2 · ' + project.title),
      h,
      el('p', 'Describe el resultado sin datos privados, enlaces ni referencias internas.', 'dl-muted'),
    );
    const form = el('form');
    form.autocomplete = 'off';
    const field = (title, value, max, tag = 'textarea') => {
      const input = el(tag);
      input.value = value;
      input.maxLength = max;
      input.required = true;
      if (tag === 'textarea') input.rows = 3;
      form.append(label(title, input));
      return input;
    };
    const title = field('Nombre de la entrega', copy.title, 160, 'input');
    const summary = field('Alcance', copy.summary, 5000);
    const changes = refs.map((t, i) => field('Cambio de ' + t.id, copy.changes[i], 700));
    const consent = el('input');
    consent.type = 'checkbox';
    consent.required = true;
    const review = el('label', null, 'dl-choice');
    review.append(consent, el('span', 'Revisé el texto para compartirlo con Logs of Change.'));
    const message = note();
    const submit = el('button', 'Guardar en QA');
    submit.disabled = true;
    const prior = button(
      'Volver',
      () => {
        choose();
        focus(picker.querySelector('h2'));
      },
      'secondary',
    );
    form.oninput = (e) => {
      if (e.target !== consent) consent.checked = false;
      submit.disabled = !consent.checked;
      feedback(message, '');
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (!consent.checked || form.inert) return;
      const lines = changes.map((c) => c.value.trim());
      if (lines.some((s) => /[\n\u2028\u2029]/u.test(s)) || lines.join('\n').length > 16000) {
        feedback(
          message,
          'Escribe una sola línea por cambio. El conjunto admite hasta 16 000 caracteres.',
          true,
        );
        return;
      }
      form.inert = true;
      try {
        const { delivery } = await post('delivery-prepare', project.id, {
          refs,
          title: title.value.trim(),
          summary: summary.value.trim(),
          changes: lines,
          reviewed: 'yes',
        });
        if (!live()) return;
        const ids = new Set(refs.map((t) => t.id));
        for (const t of project.tickets) if (ids.has(t.id)) t.deliveryReady = false;
        choose();
        saved(
          project,
          delivery,
          'Guardada en QA. Abre Logs of Change para crear el borrador y vincular su estado.',
        );
      } catch (e) {
        feedback(message, reason(e), true);
      } finally {
        form.inert = false;
      }
    };
    form.append(
      review,
      el(
        'p',
        'Al guardar se reservan estos folios en QA. El editor creará el borrador en Logs of Change.',
        'dl-muted',
      ),
      message,
      block('dl-actions', submit, prior),
    );
    picker.append(form);
  }

  function card(project, item, notice, now = Math.max(state.now, Math.floor(Date.now() / 1000))) {
    const row = el('article', null, 'dl-card');
    row.dataset.delivery = item.id;
    const { receipt, refs } = item;
    const log = item.history;
    const last = log.at(-1);
    const badge = el('b', status(receipt), 'dl-badge');
    badge.dataset.status = receipt?.published ? 'published' : (receipt?.status ?? 'unlinked');
    row.append(block('dl-row', el('small', project.title), badge), el('h3', item.title));
    const links = block('dl-links');
    for (const ref of refs) links.append(ticketLink(project, ref.id));
    row.append(links);
    const info = last
      ? (last.automatic ? 'Actualización automática del ' : 'Compartido el ') +
        when(last.at) +
        ' · Revisión ' +
        last.revision
      : 'Preparada el ' + when(item.createdAt);
    row.append(el('p', info, 'dl-muted'));
    if (receipt?.status === 'accepted' && !receipt.published)
      row.append(
        el(
          'p',
          receipt.published === false ? 'Sin publicación activa.' : 'No se pudo confirmar la publicación.',
          'dl-muted',
        ),
      );
    if (item.changed)
      row.append(
        note('El texto en Logs of Change cambió desde la primera vinculación. Revisa la versión actual.'),
      );
    const detail = el('details');
    detail.append(el('summary', 'Ver actividad'));
    const timeline = el('ol');
    for (const event of [...log].reverse()) {
      const entry = el('li', status(event) + ' · Revisión ' + event.revision);
      entry.append(el('span', when(event.at) + (event.automatic ? ' · Automática' : ''), 'dl-muted'));
      timeline.append(entry);
    }
    const initial = el('li', 'Preparada en QA');
    initial.append(el('span', when(item.createdAt), 'dl-muted'));
    timeline.append(initial);
    detail.append(timeline);
    row.append(detail);
    const message = note(notice);
    row.append(message);
    if (item.tracking) {
      const w = item.tracking;
      const active = project.enabled && !item.stale && w.expiresAt > now;
      const status =
        w.expiresAt <= now
          ? 'Sincronización vencida'
          : !active
            ? 'Sincronización en pausa'
            : !w.releaseAt
              ? 'Pendiente de confirmar la conexión'
              : w.publication && !w.publicationAt
                ? 'Revisiones conectadas · Publicación pendiente de conexión'
                : w.publication
                  ? 'Revisiones y publicación conectadas'
                  : 'Revisiones conectadas';
      row.append(
        el('b', status),
        el(
          'p',
          (w.releaseAt ? 'Último aviso de revisión · ' + when(w.releaseAt) + '. ' : '') +
            (w.publicationAt ? 'Último aviso de publicación · ' + when(w.publicationAt) + '. ' : '') +
            'Vencimiento · ' +
            when(w.expiresAt * 1000) +
            '.',
          'dl-muted',
        ),
      );
      if (active && (!w.releaseAt || (w.publication && !w.publicationAt)))
        row.append(
          note(
            'Espera la confirmación. Si no llega, vuelve a activar la sincronización desde Logs of Change.',
          ),
        );
      const cancel = el('details', null, 'dl-cancel');
      cancel.append(
        el('summary', 'Detener sincronización'),
        el('p', 'QA dejará de recibir avisos de esta entrega. El historial se conserva.', 'dl-muted'),
        button(
          'Confirmar detención',
          async () => {
            if (transfer?.busy) return feedback(message, 'Espera a que termine la sincronización.', true);
            disconnect();
            row.inert = true;
            try {
              const { delivery } = await post('delivery-stop', project.id, { id: item.id, watchId: w.id });
              if (live()) saved(project, delivery, 'Sincronización detenida.');
            } catch (e) {
              row.inert = false;
              feedback(message, reason(e), true);
            }
          },
          'secondary',
        ),
      );
      row.append(cancel);
    }
    if (!project.enabled || item.stale) {
      row.append(
        note(
          !project.enabled
            ? 'Proyecto en pausa. Solo lectura.'
            : 'La aprobación o la tarea cambió. Revisa los folios antes de volver a preparar la entrega.',
        ),
      );
      if (!project.enabled || receipt) return row;
    }
    const actions = block('dl-actions');
    row.append(actions);
    if (!item.stale) {
      row.insertBefore(destinationHint(project, item), actions);
      actions.append(
        button(receipt ? 'Actualizar desde Logs of Change' : 'Abrir Logs of Change', () =>
          start(project, item, message),
        ),
      );
      if (!receipt) {
        const fallback = el('textarea');
        fallback.hidden = true;
        fallback.readOnly = true;
        fallback.setAttribute('aria-label', 'Texto para copiar a Logs of Change');
        const copy = button(
          'Copiar borrador',
          async () => {
            copy.disabled = true;
            fallback.hidden = true;
            fallback.value = '';
            try {
              const { copy: body } = await post('delivery-copy', project.id, { id: item.id });
              if (!live() || !row.isConnected) return;
              const text = JSON.stringify(body);
              try {
                await navigator.clipboard.writeText(text);
                feedback(
                  message,
                  'Pega el borrador en el campo de QA de Nueva entrega. Comprueba que el texto siga vigente.',
                );
              } catch {
                fallback.value = text;
                fallback.hidden = false;
                fallback.focus();
                fallback.select();
                feedback(message, 'Copia el texto seleccionado y pégalo en el campo de QA de Nueva entrega.');
              }
            } catch (e) {
              feedback(message, reason(e), true);
            } finally {
              copy.disabled = false;
            }
          },
          'secondary',
        );
        actions.append(copy);
        row.append(fallback);
      }
    }
    if (!receipt) {
      const cancel = el('details', null, 'dl-cancel');
      const confirm = button(
        'Confirmar liberación',
        async () => {
          if (transfer?.busy) return feedback(message, 'Espera a que termine la sincronización.', true);
          disconnect();
          row.inert = true;
          try {
            await post('delivery-cancel', project.id, { id: item.id });
            if (live()) refresh();
          } catch (e) {
            feedback(message, reason(e), true);
            row.inert = false;
          }
        },
        'secondary',
      );
      cancel.append(
        el('summary', 'Liberar folios'),
        el(
          'p',
          'Confirma que no guardaste el borrador en Logs of Change. Esta acción elimina la reserva de QA y vuelve a habilitar los folios vigentes.',
          'dl-muted',
        ),
        confirm,
      );
      row.append(cancel);
    }
    return row;
  }
  function draw(target, notice) {
    const all = projects.flatMap((project) => (project.deliveries ?? []).map((item) => ({ project, item })));
    const term = find.value.trim().toLowerCase();
    const rows = all.filter(
      ({ project, item }) =>
        (!projectFilter.value || project.id === projectFilter.value) &&
        (!term ||
          item.title.toLowerCase().includes(term) ||
          item.refs.some((t) => t.id.toLowerCase().includes(term))),
    );
    const latest = (item) => item.history.at(-1)?.at ?? item.createdAt;
    rows.sort((a, b) => latest(b.item).localeCompare(latest(a.item)));
    cards.replaceChildren();
    stats.textContent = rows.length + ' de ' + all.length + ' entregas';
    if (!rows.length) {
      cards.append(
        el(
          'p',
          all.length
            ? 'No hay entregas que coincidan con los filtros.'
            : 'Cuando guardes tu primera entrega en QA, aquí podrás vincularla y consultar su historial.',
          'dl-empty',
        ),
      );
      return;
    }
    for (const { project, item } of rows) {
      const row = card(project, item, target === item.id ? notice : '');
      cards.append(row);
      if (target === item.id) focus(row);
    }
  }
  projectFilter.onchange = () => draw();
  find.oninput = () => draw();
  choose();
  draw();
  return () => {
    disconnect();
    clearTimeout(early);
    clearInterval(interval);
    document.removeEventListener('visibilitychange', poll);
    window.removeEventListener('message', receive);
  };
}
