const search = new URLSearchParams(location.search);
history.replaceState(null, '', '/github-return');
const text = document.querySelector('#result');
const code = search.get('code'),
  state = search.get('state');
const options = {
  credentials: 'same-origin',
  cache: 'no-store',
  redirect: 'error',
  referrerPolicy: 'no-referrer',
};
try {
  if (search.size !== 2 || !code || !state) throw Error();
  const current = await fetch('/api/work?project=zooberiah', options);
  if (!current.ok) throw Error();
  const { csrf } = await current.json();
  const saved = await fetch('/api/github-settings', {
    ...options,
    method: 'POST',
    mode: 'cors',
    headers: { 'content-type': 'application/json', 'x-qa-csrf': csrf },
    body: JSON.stringify({ action: 'finish', code, state, project: 'zooberiah' }),
  });
  if (!saved.ok) throw Error();
  const result = await saved.json();
  if (!result.connected || !/^[a-z0-9-]+$/.test(result.slug)) throw Error();
  const install = document.querySelector('#install');
  install.href = 'https://github.com/apps/' + result.slug + '/installations/new';
  install.hidden = false;
  text.textContent =
    'App registrada. Selecciona los repositorios en GitHub. Después vuelve a Mi trabajo, abre GitHub App y pulsa Verificar y activar para cada repositorio.';
} catch {
  text.textContent =
    'No se pudo confirmar el registro. Vuelve al tablero en el mismo navegador y comprueba tu sesión de administrador y el estado de la App antes de repetir el proceso.';
}
