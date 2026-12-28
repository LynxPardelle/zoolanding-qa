import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { domainName } from './landings.mjs';
import { usableAddress, openings } from './invitation.mjs';
import { ensure } from './validation.mjs';

export function message(origin, { domain, url, ttl, email }) {
  const portal = new URL(origin);
  const link = new URL(url);
  ensure(
    origin === portal.origin &&
      portal.protocol === 'https:' &&
      portal.hostname.startsWith('qa-test.') &&
      domainName(portal.hostname) &&
      !portal.port &&
      domainName(domain) &&
      usableAddress(email) &&
      link.origin === origin &&
      link.pathname === '/invite' &&
      !link.search &&
      !link.username &&
      !link.password &&
      /^#[0-9a-f]{64}$/.test(link.hash),
  );
  const time = new Date(ttl * 1000).toLocaleString('es-MX', {
    timeZone: 'America/Chicago',
    dateStyle: 'long',
    timeStyle: 'short',
  });
  const intro = 'Te invitamos a revisar ' + domain + '.';
  const steps =
    'Abre el enlace en el dispositivo que quieras revisar. Pulsa «Entrar a la revisión», luego «Solicitar cambio» y «Señalar en la página». Toca el lugar, describe el cambio y confirma el envío.';
  const warning =
    'El enlace es privado. No lo reenvíes. Puedes entrar hasta ' +
    openings +
    ' veces antes del ' +
    time +
    ' (hora del centro de EE. UU.). Si no esperabas esta invitación, ignórala.';
  const html =
    '<html lang="es"><body style="background:#f3f6f3;color:#132e32;padding:24px;font:16px/1.6 Arial,sans-serif"><div style="background:white;padding:28px;border-radius:14px;max-width:510px;margin:auto">' +
    '<strong style="color:#00645a">ZooBeriah · QA</strong><h1 style="font-size:25px;line-height:1.2">Revisa tu sitio</h1><p>' +
    intro +
    '</p><p>' +
    steps +
    '</p>' +
    '<p style="margin:26px 0"><a style="color:white;background:#00645a;padding:14px 22px;display:inline-block;text-decoration:none;border-radius:8px;font-weight:bold" href="' +
    url +
    '">Abrir invitación</a></p><p style="font-size:14px;color:#4b6564">' +
    warning +
    '</p></div></body></html>';
  const part = (Data) => ({ Charset: 'UTF-8', Data });
  return {
    FromEmailAddress: 'qa@' + portal.hostname,
    Destination: { ToAddresses: [email] },
    Content: {
      Simple: {
        Subject: part('Invitación a revisar tu sitio · ZooBeriah QA'),
        Body: {
          Text: part([intro, steps, 'Abrir invitación', url, warning].join('\n\n')),
          Html: part(html),
        },
      },
    },
  };
}

export function sender(
  origin,
  client = new SESv2Client({ region: 'us-east-1', maxAttempts: 1, ignoreConfiguredEndpointUrls: true }),
) {
  return async (input) => {
    const res = await client.send(new SendEmailCommand(message(origin, input)), {
      abortSignal: AbortSignal.timeout(5000),
    });
    ensure(res.MessageId);
  };
}
