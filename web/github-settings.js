const element = (tag, text, style = '') =>
  Object.assign(document.createElement(tag), { textContent: text, className: style });
const action = (label, fn, style = 'secondary') =>
  Object.assign(element('button', label, style), { onclick: fn, type: 'button' });

export function openGitHub({ root, state, request, refresh }) {
  if (root.querySelector('dialog[open]')) return;
  const dialog = element('dialog', '', 'work-dialog');
  const title = element('h2', 'GitHub App');
  title.id = 'github-settings-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const close = action('×', () => dialog.close(), 'work-close');
  close.setAttribute('aria-label', 'Cerrar');
  const info = element('p', '', 'work-error');
  info.setAttribute('role', 'alert');
  info.tabIndex = -1;
  const form = element('form', '');
  form.onsubmit = (e) => e.preventDefault();
  let busy = false;
  const flags = state.github ?? {};
  const repos = [...new Set(state.projects.flatMap((p) => p.repos ?? []))];
  const send = async (body) => {
    if (busy || !dialog.open) return;
    busy = true;
    info.textContent = '';
    const controls = [...dialog.querySelectorAll('button,input,select')];
    controls.forEach((c) => (c.disabled = true));
    try {
      const data = await request(body);
      if (!dialog.isConnected || !dialog.open) return;
      if (body.action === 'prepare') {
        const out = element('form', '');
        out.method = 'POST';
        out.action = 'https://github.com/settings/apps/new?state=' + encodeURIComponent(data.state);
        out.append(
          Object.assign(element('input', ''), {
            name: 'manifest',
            value: JSON.stringify(data.manifest),
            type: 'hidden',
          }),
        );
        document.body.append(out);
        out.submit();
        out.remove();
      } else {
        dialog.close();
        refresh();
      }
    } catch (e) {
      info.textContent = e.message || 'No se pudo completar la operación.';
      info.focus();
    } finally {
      busy = false;
      controls.forEach((c) => (c.disabled = false));
    }
  };
  form.append(
    element('h3', flags.automatic ? 'Sincronización activa' : 'Sincronización en pausa'),
    element(
      'p',
      'Con la sincronización activa, GitHub avisa de los cambios y cada 30 minutos se revisa un lote de enlaces como respaldo. El avance de desarrollo se muestra por separado de la aprobación de QA.',
      'op-muted',
    ),
    action(flags.automatic ? 'Pausar sincronización' : 'Activar sincronización', () =>
      send({
        action: 'automatic',
        enabled: flags.automatic ? 'no' : 'yes',
        registryVersion: state.registryVersion,
      }),
    ),
  );
  if (flags.connected && /^[a-z0-9-]+$/.test(flags.slug)) {
    form.append(
      element('h3', 'Aplicación registrada'),
      element(
        'p',
        'Instala la App solo en los repositorios que vas a usar. Verifica cada uno para activar sus eventos. Para crear Issues, concede lectura y escritura de Issues en GitHub, acepta el cambio de permisos y pulsa «Volver a verificar».',
        'op-muted',
      ),
    );
    const install = element('a', 'Instalar en GitHub ↗', 'work-gh-link');
    Object.assign(install, {
      href: 'https://github.com/apps/' + flags.slug + '/installations/new',
      target: '_blank',
      rel: 'noopener noreferrer',
    });
    form.append(install);
  } else {
    form.append(
      element('h3', 'Conectar una aplicación'),
      element(
        'p',
        'Los enlaces públicos se pueden consultar sin instalar la App. Con la App se reciben eventos de Issues y Pull Requests y se pueden leer estados en repositorios privados autorizados.',
        'op-muted',
      ),
    );
    if (flags.canRegister) {
      const select = element('select', '');
      select.name = 'visibility';
      select.add(new Option('Solo mi cuenta · App privada', 'private'));
      select.add(new Option('Varias cuentas · App pública', 'public'));
      const label = element('label', '¿Quién puede instalar la App?');
      label.append(select);
      form.append(
        label,
        element(
          'p',
          'Para cuentas distintas elige la opción pública. Conserva el nombre sugerido y elige los repositorios. La App solicita lectura y escritura de Issues y solo lectura de Pull Requests y metadatos.',
          'op-muted',
        ),
        action('Registrar en GitHub ↗', () => send({ action: 'prepare', visibility: select.value }), ''),
      );
    } else
      form.append(
        element('p', 'Para registrar la App entra con tu cuenta permanente de administrador.', 'op-muted'),
      );
  }
  form.append(element('h3', 'Repositorios del equipo'));
  if (!repos.length) form.append(element('p', 'Primero agrega un proyecto en Repositorios de GitHub.'));
  for (const repo of repos) {
    const installed = flags.installed?.includes(repo);
    const line = element('div', '', 'work-github-row');
    line.append(
      element('strong', repo),
      element(
        'span',
        installed
          ? 'App verificada · ' +
              (flags.writable?.includes(repo) ? 'Creación de Issues habilitada' : 'Solo lectura')
          : 'Consulta pública',
        'op-muted',
      ),
    );
    if (flags.connected && flags.canRegister) {
      const verify = action(installed ? 'Volver a verificar' : 'Verificar y activar', () =>
        send({ action: 'verify', repo, registryVersion: state.registryVersion }),
      );
      verify.setAttribute('aria-label', verify.textContent + ' ' + repo);
      line.append(verify);
    }
    form.append(line);
  }
  form.append(
    info,
    action('Cerrar panel', () => dialog.close()),
  );
  dialog.onclose = () => dialog.remove();
  const protect = (e) => {
    if (busy) e.preventDefault();
  };
  dialog.oncancel = protect;
  dialog.addEventListener('beforeleave', protect);
  dialog.append(close, element('small', 'Integraciones'), title, form);
  root.append(dialog);
  dialog.showModal();
}
