import { ensure, exact } from './validation.mjs';
import { releaseCopy } from './integrations/logs-of-change.mjs';

export function eligibleDraft(t) {
  const decision = t.decisions?.at(-1);
  return (
    t.status === 'done' &&
    t.roundId !== undefined &&
    t.page !== 'intake' &&
    decision?.decision === 'approve' &&
    decision.revision + 1 === t.revision &&
    !!t.evidence?.trim()
  );
}

// Text only. Never use a private report, comment, attachment or note as copy.
// The manager can edit the suggestion on QA before explicitly sharing it.
export function releaseDraft(input, tickets, site, current) {
  const fields = ['id', 'revision', 'workVersion'];
  const reviewing = Object.hasOwn(input, 'title');
  exact(input, reviewing ? [...fields, 'title', 'summary', 'change', 'reviewed'] : fields);
  const t = tickets.find((row) => row.id === input.id);
  ensure(
    t &&
      eligibleDraft(t) &&
      t.revision === input.revision &&
      (current.work?.[t.id]?.workVersion ?? 0) === input.workVersion,
    'La aprobación o la tarea cambió. Actualiza el tablero antes de continuar.',
    409,
  );
  const page = site.pages.find((p) => p.id === t.page);
  const label = page?.controls.find((c) => c.id === t.target)?.label;
  const kind = { bug: 'Corrección', change: 'Ajuste', idea: 'Mejora' }[t.kind] ?? 'Actualización';
  const fallback = {
    title: kind + ' en la interfaz',
    summary: 'Cambio comprobado en pruebas y aprobado por el cliente.',
    changes: ['Se actualizó la interfaz de la página revisada.'],
  };
  const scope = page?.title || 'la interfaz';
  const suggestion = {
    ...fallback,
    title: (kind + ' en ' + scope).slice(0, 160),
    changes: [
      label ? 'Se actualizó «' + label + '» en ' + scope + '.' : 'Se aplicó una mejora en ' + scope + '.',
    ],
  };
  if (reviewing) ensure(input.reviewed === 'yes', 'Confirma la revisión del texto antes de compartirlo.');
  let copy;
  try {
    copy = releaseCopy(
      reviewing ? { title: input.title, summary: input.summary, changes: [input.change] } : suggestion,
    );
  } catch {
    ensure(
      !reviewing,
      'Revisa el texto. Evita datos de contacto, referencias privadas, enlaces y credenciales.',
    );
    copy = fallback;
  }
  return { type: 'qa-draft-v1', ...copy };
}
