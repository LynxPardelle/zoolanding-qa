import { visit } from 'jsonc-parser';
import { createHash, randomBytes } from 'node:crypto';
export class Refusal extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function ensure(ok, message = 'Revisa la solicitud.', status = 400) {
  if (!ok) throw new Refusal(status, message);
}
export function exact(value, fields) {
  ensure(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).length === fields.length &&
      fields.every((k) => Object.hasOwn(value, k)),
  );
}
export const nonce = () => randomBytes(32).toString('hex');
export const hash = (value) => createHash('sha256').update(value).digest('hex');
export const denied = 'Acceso no disponible. Revisa tu sesión y el proyecto.';
export function parseBody(raw, limit = 12288, allowRead = false, delivery = false) {
  ensure(typeof raw === 'string' && Buffer.byteLength(raw) <= limit, 'El reporte es demasiado largo.', 413);
  try {
    const obj = JSON.parse(raw);
    const objects = [];
    visit(raw, {
      onObjectBegin() {
        if (objects.length >= (delivery ? 2 : 1)) throw Error();
        objects.push(new Set());
      },
      onObjectEnd() {
        objects.pop();
      },
      onObjectProperty(name) {
        const names = objects.at(-1);
        if (names.has(name) || ['__proto__', 'constructor', 'prototype'].includes(name)) throw Error();
        names.add(name);
      },
    });
    ensure(
      obj &&
        typeof obj === 'object' &&
        !Array.isArray(obj) &&
        Object.entries(obj).every(
          ([key, v]) =>
            typeof v === 'string' ||
            typeof v === 'number' ||
            (allowRead === true && key === 'read' && typeof v === 'boolean') ||
            (allowRead === 'publication' && key === 'published' && typeof v === 'boolean') ||
            (delivery &&
              ((['refs', 'changes'].includes(key) && Array.isArray(v)) ||
                (key === 'receipt' && v && typeof v === 'object' && !Array.isArray(v)))),
        ),
    );
    return obj;
  } catch {
    throw new Refusal(400, 'Formato incorrecto.');
  }
}
