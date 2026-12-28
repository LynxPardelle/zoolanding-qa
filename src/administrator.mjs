import { rootPk } from './landings.mjs';
import { ensure, denied } from './validation.mjs';

export function adminName(value) {
  return typeof value === 'string' && /^qa-[a-z][a-z0-9-]{2,27}$/.test(value);
}

export function validPassword(value) {
  return (
    typeof value === 'string' &&
    value.length >= 16 &&
    value.length <= 128 &&
    !/[\s\p{C}]/u.test(value) &&
    /[A-Z]/.test(value) &&
    /[a-z]/.test(value) &&
    /[0-9]/.test(value) &&
    /[!-/:-@[-\x60{-~]/.test(value)
  );
}

// Only a dedicated testing identity granted through trusted provisioning may omit its TTL.
export function permanentAdmin(row, stage, subject, username) {
  return (
    stage === 'testing' &&
    adminName(username) &&
    row?.username === username &&
    row.pk === rootPk &&
    row.sk === 'MEMBER#' + subject &&
    row.permanent === true &&
    row.manageLandings === true &&
    row.active === true &&
    row.role === 'operator' &&
    !Object.hasOwn(row, 'ttl') &&
    !Object.hasOwn(row, 'webOnly') &&
    typeof row.grantVersion === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(row.grantVersion)
  );
}

// Substitute the membership deadline only. A SESSION row always requires its own finite expiry.
export function guardMembership(check, session) {
  if (session.permanent !== true) return check;
  ensure(
    session.manager === true &&
      session.role === 'operator' &&
      session.grantVersion &&
      adminName(session.username) &&
      check.Key.pk === rootPk &&
      check.Key.sk === 'MEMBER#' + session.sub,
    denied,
    403,
  );
  const { ':now': unused, ...values } = check.ExpressionAttributeValues;
  return {
    ...check,
    ConditionExpression: check.ConditionExpression.replace(
      '#t > :now',
      'attribute_not_exists(#t) AND #perm = :perm AND #user = :user AND attribute_not_exists(#web)',
    ),
    ExpressionAttributeNames: {
      ...check.ExpressionAttributeNames,
      '#perm': 'permanent',
      '#user': 'username',
      '#web': 'webOnly',
    },
    ExpressionAttributeValues: { ...values, ':perm': true, ':user': session.username },
  };
}
