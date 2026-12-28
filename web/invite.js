const enter = document.querySelector('#enter');
const notice = document.querySelector('#notice');
const invalid =
  'El enlace está incompleto, venció o se agotaron las entradas. Abre la invitación original o solicita una nueva.';
let entry = !location.search && /^#[a-f0-9]{64}$/.test(location.hash) ? location.hash.slice(1) : '';
history.replaceState(null, '', '/invite');
notice.textContent = entry
  ? 'Tienes hasta cinco entradas desde tus dispositivos. El enlace personal vence en un máximo de 24 horas.'
  : invalid;
enter.hidden = !entry;
function clear() {
  entry = '';
  enter.hidden = true;
  notice.textContent = 'Para volver a entrar, abre la invitación desde tu correo.';
}
window.addEventListener('pagehide', clear);
enter.addEventListener('click', async () => {
  if (!entry || enter.disabled) return;
  enter.disabled = true;
  notice.textContent = 'Abriendo la página…';
  try {
    const response = await fetch('/api/open-invite', {
      method: 'POST',
      mode: 'cors',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entry }),
    });
    if (!response.ok) {
      if (response.status === 403 || response.status === 400) {
        clear();
        notice.textContent = invalid;
        return;
      }
      throw Error();
    }
    const target = new URL((await response.json()).target);
    if (
      target.protocol !== 'https:' ||
      !target.hostname.startsWith('test.') ||
      target.port ||
      target.username ||
      target.password ||
      target.hash ||
      target.searchParams.size !== 2 ||
      target.searchParams.get('qa') !== 'send' ||
      !target.searchParams.has('draftDomain')
    )
      throw Error();
    if (!entry) return;
    clear();
    if ('BroadcastChannel' in window) {
      const channel = new BroadcastChannel('qa-session');
      channel.postMessage('refresh');
      channel.close();
    }
    location.replace(target.href);
  } catch {
    notice.textContent = 'No se pudo abrir la revisión. Espera un minuto e inténtalo de nuevo.';
    enter.disabled = false;
  }
});
