// A private AWS-authorized terminal on Linux, macOS or Windows. No credential arguments.
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { Writable } from 'node:stream';
import { adminName, validPassword } from '../src/administrator.mjs';
import { provision, revoke, resetPassword } from './permanent-admin.mjs';

async function main() {
  const action = process.argv[2];
  if (
    !stdin.isTTY ||
    !stdout.isTTY ||
    process.env.CI ||
    process.argv.length !== 3 ||
    !['create', 'reset', 'revoke'].includes(action)
  ) {
    throw Error();
  }
  const silent = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  const rl = createInterface({ input: stdin, output: silent, terminal: true, historySize: 0 });
  const ask = async (question) => {
    stdout.write(question);
    const answer = await rl.question('');
    stdout.write('\n');
    return answer;
  };
  try {
    stdout.write('Administración de todos los sitios de QA en testing. Entrada oculta.\n');
    const name = (await ask('Usuario (prefijo qa-): ')).trim();
    if (!adminName(name)) throw Error();
    const verb = { create: 'Crear', reset: 'Restablecer contraseña de', revoke: 'Revocar' }[action];
    if ((await ask(verb + ' ' + name + '. Escribe CONFIRMAR para continuar: ')) !== 'CONFIRMAR') return;
    if (action === 'revoke') await revoke(name);
    else {
      const password = await ask(
        'Nueva contraseña de 16 a 128 caracteres sin espacios, con mayúscula, minúscula, número y símbolo: ',
      );
      if (!validPassword(password) || (await ask('Confirma la contraseña: ')) !== password) throw Error();
      await (action === 'create' ? provision : resetPassword)(name, password);
    }
    stdout.write('Operación completada.\n');
  } finally {
    rl.close();
    silent.destroy();
  }
}
main().catch(() => {
  console.error(
    'Operación sin confirmar. Verifica la terminal privada, la acción create, reset o revoke, los datos y los permisos de testing.',
  );
  process.exitCode = 1;
});
