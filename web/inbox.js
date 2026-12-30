// Keep the summary screen independent of private conversations, evidence and decisions.
// Each row is the most recent revision of a report, not a separate event archive.
const batch = 12;
export const inboxState = () => ({ project: '', filter: 'all', limit: batch });
export const trackable = (t) =>
  typeof t.read === 'boolean' && Number.isSafeInteger(t.revision) && t.revision > 0;
export const toggleLabel = (t) => (t.read ? 'Marcar como no leída' : 'Marcar como leída');

function activity(t) {
  if (t.waiting) return 'Tienes una pregunta del equipo';
  if (t.status === 'awaiting') return 'Cambio listo para tu aprobación';
  if (t.approved) return 'Aprobaste el cambio';
  if (t.adjustments) return 'Solicitaste ajustes';
  return (
    {
      new: 'Reporte en espera de revisión',
      doing: 'El equipo trabaja en tu reporte',
      blocked: 'Reporte en pausa',
      verify: 'El cambio está en pruebas',
      done: 'Reporte finalizado',
    }[t.status] || 'Reporte actualizado'
  );
}

export function mountInbox(root, session, state, { el, button, date, open, mark, changed }) {
  const feed = session.projects
    .flatMap((project) => project.tickets.filter(trackable).map((ticket) => ({ project, ticket })))
    .sort((a, b) => b.ticket.updatedAt.localeCompare(a.ticket.updatedAt));
  if (!session.projects.some((project) => project.id === state.project)) state.project = '';
  const section = el('section', null, 'inbox');
  const title = el('h2', 'Notificaciones');
  title.id = 'inbox-title';
  section.setAttribute('aria-labelledby', title.id);
  const info = el(
    'p',
    'La última actualización de cada reporte, de la más reciente a la más antigua.',
    'fine',
  );
  const controls = el('div', null, 'inbox-filters');
  const tally = el('p', null, 'inbox-count');
  tally.setAttribute('role', 'status');
  tally.tabIndex = -1;
  const list = el('ol');
  const tail = el('div');
  section.append(title, info, controls, tally, list, tail);
  root.append(section);
  function filter(key, text, options) {
    const label = el('label', text);
    const select = el('select');
    select.id = 'inbox-' + key;
    for (const [value, caption] of options)
      select.append(new Option(caption, value, false, state[key] === value));
    select.onchange = () => {
      state[key] = select.value;
      state.limit = batch;
      render();
    };
    label.append(select);
    controls.append(label);
  }
  filter('project', 'Proyecto', [
    ['', 'Todos los proyectos'],
    ...session.projects.map((p) => [p.id, p.title + ' · ' + p.domain]),
  ]);
  const matches = {
    all: ['Todas', () => true],
    unread: ['Sin leer', (t) => !t.read],
    waiting: ['Por responder', (t) => t.waiting],
    approvals: ['Por aprobar', (t) => t.status === 'awaiting'],
    read: ['Leídas', (t) => t.read],
  };
  filter(
    'filter',
    'Mostrar',
    Object.entries(matches).map(([id, [name]]) => [id, name]),
  );
  function render() {
    const rows = feed.filter(
      ({ project, ticket }) =>
        (!state.project || state.project === project.id) && matches[state.filter][1](ticket),
    );
    const visible = rows.slice(0, state.limit);
    list.replaceChildren();
    tail.replaceChildren();
    tally.textContent = rows.length
      ? 'Mostrando ' + visible.length + ' de ' + rows.length
      : session.partial
        ? 'Sin resultados entre los proyectos disponibles.'
        : !feed.length
          ? 'Aquí aparecerán las novedades de tus reportes.'
          : state.filter === 'unread'
            ? 'Estás al día. No tienes notificaciones sin leer.'
            : 'No hay notificaciones con estos filtros.';
    visible.forEach(({ project, ticket }, index) => {
      const row = el('li');
      row.dataset.read = String(ticket.read);
      const text = el('div', null, 'inbox-copy');
      const meta = el('div', null, 'inbox-meta');
      const time = el('time', date(ticket.updatedAt));
      time.dateTime = ticket.updatedAt;
      if (!ticket.read) meta.append(el('span', 'Sin leer', 'inbox-badge'));
      const caption = el('span', ticket.id);
      meta.append(caption, time);
      const heading = el('h3', activity(ticket));
      const identity = el('p', project.title + ' · ' + project.domain, 'fine');
      identity.id = 'inbox-project-' + index;
      caption.id = 'inbox-id-' + index;
      text.append(meta, heading, identity);
      const actions = el('div', null, 'inbox-actions');
      const review = button('Abrir reporte', () => open(project.id, ticket), 'inbox-open');
      const toggle = button(
        toggleLabel(ticket),
        () =>
          mark(project.id, ticket, () => {
            changed();
            render();
            const next = list.children[index] ?? list.lastElementChild;
            (next?.querySelector('.inbox-toggle') ?? tally).focus();
          }),
        'inbox-toggle',
      );
      for (const action of [review, toggle])
        action.setAttribute('aria-describedby', caption.id + ' ' + identity.id);
      actions.append(review, toggle);
      row.append(text, actions);
      list.append(row);
    });
    if (rows.length > visible.length)
      tail.append(
        button(
          'Ver más notificaciones',
          () => {
            state.limit += batch;
            render();
            list.children[visible.length]?.querySelector('button').focus();
          },
          'secondary',
        ),
      );
  }
  render();
}
