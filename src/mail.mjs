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

const statusLabels = {
  new: 'Nuevo',
  doing: 'En curso',
  blocked: 'Bloqueado',
  verify: 'En pruebas',
  awaiting: 'Verificado · Pendiente de aprobación',
  done: 'Verificado',
};
export function noticeMessage(
  origin,
  {
    email,
    kind,
    code,
    scope,
    domain,
    project,
    id,
    status,
    questions,
    approvals,
    finalDay,
    reviewRevision,
    portalAlert,
  },
) {
  const portal = new URL(origin);
  const signIn = kind === 'portal';
  const assignment = kind === 'assignment';
  const assignmentProof = kind === 'assignment-verify';
  ensure(
    origin === portal.origin &&
      portal.protocol === 'https:' &&
      portal.hostname.startsWith('qa-test.') &&
      domainName(portal.hostname) &&
      !portal.port &&
      (signIn ? scope === 'client' : assignment || assignmentProof ? scope === 'team' : domainName(domain)) &&
      usableAddress(email),
  );
  ensure(['team', 'client'].includes(scope));
  const team = scope === 'team',
    verification = kind === 'verify' || assignmentProof;
  const invite = kind === 'portal-invite',
    reminder = kind === 'portal-reminder';
  const review = reviewRevision !== undefined;
  if (review)
    ensure(
      scope === 'client' &&
        kind === 'status' &&
        status === 'awaiting' &&
        /^[a-z][a-z0-9-]{0,49}$/.test(project) &&
        id !== 'QA-000' &&
        Number.isSafeInteger(reviewRevision) &&
        reviewRevision > 0,
    );
  let heading, body, link;
  if (assignmentProof) {
    ensure(typeof code === 'string' && /^\d{8}$/.test(code));
    heading = 'Confirma tus avisos de asignación';
    body =
      'Escribe ' +
      code +
      ' en Mi trabajo para recibir un aviso cuando te asignen una tarea. El código dura hasta 10 minutos. No lo compartas. Si no lo solicitaste, ignora este mensaje.';
  } else if (assignment) {
    ensure(
      typeof id === 'string' &&
        /^QA-\d{3}$/.test(id) &&
        typeof project === 'string' &&
        /^[a-z][a-z0-9-]{0,49}$/.test(project),
    );
    heading = 'Tienes una nueva asignación';
    body =
      'Te asignaron la tarea ' +
      id +
      '. Entra en Mi trabajo con tu cuenta de equipo para revisar el proyecto y los detalles.';
    link = origin + '/projects?project=' + project + '#work/' + id;
  } else if (invite || reminder) {
    ensure(!team);
    link = origin + '/portal';
    if (invite) {
      heading = 'Te invitamos al portal de proyectos';
      body =
        'El equipo te invita a revisar ' +
        domain +
        '. Abre el portal y escribe el correo que recibió esta invitación. Recibirás un código de un solo uso para entrar. Podrás señalar cambios, responder preguntas y revisar propuestas. Si no reconoces el proyecto, ignora este mensaje.';
    } else {
      ensure(
        [questions, approvals].every((n) => Number.isSafeInteger(n) && n >= 0) &&
          questions + approvals > 0 &&
          questions + approvals <= 100 &&
          typeof finalDay === 'boolean',
      );
      heading = 'Tienes pendientes en tu proyecto';
      body =
        domain +
        ' · ' +
        questions +
        (questions === 1 ? ' pregunta por responder' : ' preguntas por responder') +
        ' y ' +
        approvals +
        (approvals === 1 ? ' cambio por revisar.' : ' cambios por revisar.') +
        (finalDay ? ' El acceso vence en menos de 24 horas.' : '') +
        ' Entra a Mis proyectos para responder, aprobar o pedir ajustes.';
    }
  } else if (signIn) {
    ensure(typeof code === 'string' && /^\d{8}$/.test(code));
    heading = 'Tu código para entrar al portal de clientes';
    body =
      'Escribe ' +
      code +
      ' en la ventana donde lo solicitaste. El código sirve una sola vez y dura hasta 10 minutos. No lo compartas. Si no pediste entrar, ignora este mensaje.';
  } else if (verification) {
    ensure(typeof code === 'string' && /^\d{8}$/.test(code));
    heading = 'Confirma tus avisos por correo';
    body =
      'Escribe ' +
      code +
      ' en Avisos por correo para activar ' +
      (team ? 'los avisos del equipo' : 'el seguimiento de tus reportes') +
      ' en ' +
      domain +
      '. El código dura hasta 10 minutos. No lo compartas. Si no lo solicitaste, ignora este mensaje.';
  } else {
    ensure(
      typeof id === 'string' &&
        /^QA-\d{3}$/.test(id) &&
        typeof project === 'string' &&
        /^[a-z0-9-]{1,50}$/.test(project) &&
        Object.hasOwn(statusLabels, status),
    );
    ensure(
      (team ? ['report', 'answer', 'approved', 'changes'] : ['receipt', 'ask', 'status']).includes(kind),
    );
    heading =
      id +
      ' · ' +
      {
        report: 'Nuevo reporte',
        answer: 'El cliente respondió',
        approved: 'El cliente aprobó el cambio',
        changes: 'El cliente pidió ajustes',
        ask: 'El equipo necesita tu respuesta',
        receipt: 'Recibimos tu reporte',
        status: status === 'awaiting' ? 'Revisa y aprueba el cambio o pide ajustes' : 'Cambio de estado',
      }[kind];
    body =
      domain +
      ' · ' +
      statusLabels[status] +
      '. Entra al portal para consultar el reporte y la conversación. Si tu sesión terminó, usa tu acceso habitual.';
    link = origin + (team ? '/board' : '/report') + '?project=' + project + '#ticket=' + id;
    if (portalAlert && !team) link = origin + '/portal#project=' + project + '&ticket=' + id;
    if (review) {
      body =
        domain +
        ' · Tu cambio está listo para revisar. Si el portal te pide iniciar sesión, usa este correo. Revisa el cambio en la página o en el reporte y elige «Aprobar cambio» o «Pedir ajustes».';
      link = origin + '/portal#review=' + project + '/' + id + '/' + reviewRevision;
    }
  }
  const footer = assignment
    ? 'Para desactivar estos avisos, abre Mi trabajo y elige «Avisos por correo».'
    : reminder
      ? 'Puedes desactivar los recordatorios en Mis proyectos, dentro de Ver reportes.'
      : invite
        ? 'Este enlace no concede acceso por sí solo. Nunca compartas tu código.'
        : signIn
          ? 'ZooBeriah QA · Acceso al portal de clientes'
          : verification
            ? 'ZooBeriah QA · Verificación de correo'
            : portalAlert
              ? 'En Mis proyectos, abre Ver reportes para desactivar los avisos inmediatos por correo.'
              : 'Puedes desactivar estos mensajes en Avisos por correo dentro del proyecto.';
  const html =
    '<html lang="es"><body style="background:#f3f6f3;color:#132e32;padding:20px;font:16px/1.55 Arial,sans-serif"><div style="background:white;padding:24px;border-radius:14px;max-width:510px;margin:auto"><strong style="color:#00645a">ZooBeriah · QA</strong><h1 style="font-size:24px;line-height:1.2">' +
    heading +
    '</h1><p>' +
    body +
    '</p>' +
    (link
      ? '<p><a style="background:#00645a;color:white;padding:12px 20px;border-radius:8px;display:inline-block;text-decoration:none" href="' +
        link +
        '">' +
        (review
          ? 'Revisar cambio'
          : assignment
            ? 'Abrir Mi trabajo'
            : invite || reminder
              ? 'Abrir el portal'
              : 'Ver reporte') +
        '</a></p>'
      : '') +
    '<p style="font-size:14px;color:#4b6564">' +
    footer +
    '</p></div></body></html>';
  const part = (Data) => ({ Charset: 'UTF-8', Data });
  return {
    FromEmailAddress: 'qa@' + portal.hostname,
    Destination: { ToAddresses: [email] },
    Content: {
      Simple: {
        Subject: part(heading + ' · ZooBeriah QA'),
        Body: { Text: part([heading, body, link, footer].filter(Boolean).join('\n\n')), Html: part(html) },
      },
    },
  };
}
export function notifier(
  origin,
  client = new SESv2Client({ region: 'us-east-1', maxAttempts: 1, ignoreConfiguredEndpointUrls: true }),
) {
  return async (input) => {
    const accepted = await client.send(new SendEmailCommand(noticeMessage(origin, input)), {
      abortSignal: AbortSignal.timeout(3000),
    });
    ensure(accepted.MessageId);
  };
}
