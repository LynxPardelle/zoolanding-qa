// Break-glass access for an authorized testing administrator on any Node 24 host.
// Never run in CI, a recorded terminal or a shared session. No credential arguments or files.
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { accounts } from './testing-access.mjs';

if (!stdin.isTTY || !stdout.isTTY || process.env.CI || process.argv.length !== 2) {
  console.error('Usa una terminal interactiva privada sin grabación ni argumentos.');
  process.exitCode = 1;
} else {
  const rl = createInterface({ input: stdin, output: stdout });
  let service;
  const clear = () => stdout.write('\x1b[2J\x1b[H\x1b[?1049l');
  try {
    if (
      (await rl.question(
        '¿Generar un administrador de testing con acceso a TODOS los sitios? Escribe GENERAR para continuar. ',
      )) === 'GENERAR'
    ) {
      service = await accounts();
      const item = await service.issueManager();
      process.once('exit', clear);
      stdout.write('\x1b[?1049h\x1b[2J\x1b[H');
      stdout.write(
        'Guarda el código de administrador en tu gestor privado de contraseñas.\nVence el ' +
          new Date(item.expires * 1000).toLocaleString('es-MX', {
            timeZone: 'America/Chicago',
          }) +
          ' CT.\n\n' +
          item.code +
          '\n\n',
      );
      try {
        await rl.question('Pulsa Enter para ocultar. Se ocultará en un minuto.', {
          signal: AbortSignal.timeout(60000),
        });
      } catch (error) {
        if (error.name !== 'AbortError') throw error;
      } finally {
        clear();
        process.off('exit', clear);
      }
    }
  } catch {
    process.exitCode = 1;
    console.error('No se pudo completar la operación. Verifica la cuenta de testing y sus permisos.');
  } finally {
    service?.close();
    rl.close();
  }
}
