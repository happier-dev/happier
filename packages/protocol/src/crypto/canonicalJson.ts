import { cloneCanonicalStrictPluginJsonValue } from '../plugins/contributions/strictJsonValue.js';

export function createCanonicalJsonSigningInput(value: unknown): string {
  const serialized = JSON.stringify(cloneCanonicalStrictPluginJsonValue(value, 'value'));
  if (typeof serialized !== 'string') {
    throw new TypeError('Canonical JSON serialization did not produce a string');
  }
  return serialized;
}


/**
 * Prove that decoded, unmodified transport JSON and an admitted value have the
 * same canonical spelling without building and sorting a second snapshot.
 * This only permits reuse when neither side needs further normalization.
 */
export function matchesDecodedJsonCanonicalSigningInput(decoded: unknown, admitted: unknown): boolean {
  const pending = [{ decoded, admitted }];
  while (pending.length > 0) {
    const { decoded: left, admitted: right } = pending.pop()!;
    if (left === null || typeof left !== 'object') {
      if (left !== right || (typeof left === 'number' && !Number.isFinite(left))) return false;
      continue;
    }
    if (right === null || typeof right !== 'object') return false;
    if (Object.getOwnPropertySymbols(right).some(key => Object.prototype.propertyIsEnumerable.call(right, key))) {
      return false;
    }
    if (Array.isArray(left)) {
      if (!Array.isArray(right) || Object.getPrototypeOf(right) !== Array.prototype
        || left.length !== right.length || Object.getOwnPropertyNames(right).length !== left.length + 1) return false;
      for (let index = 0; index < left.length; index += 1) {
        const member = Object.getOwnPropertyDescriptor(right, index);
        if (!member?.enumerable || !('value' in member)) return false;
        pending.push({ decoded: left[index], admitted: member.value });
      }
      continue;
    }

    const prototype = Object.getPrototypeOf(right);
    if (prototype !== Object.prototype && prototype !== null) return false;
    const record = left as Readonly<Record<string, unknown>>;
    let matched = 0;
    for (const key of Object.getOwnPropertyNames(right)) {
      const member = Object.getOwnPropertyDescriptor(right, key);
      if (!member?.enumerable || !('value' in member)) return false;
      if (member.value === undefined) continue;
      // The legacy publisher writer omits this special key; strict JSON retains it.
      if (key === '__proto__' || !Object.hasOwn(record, key)) return false;
      matched += 1;
      pending.push({ decoded: record[key], admitted: member.value });
    }
    if (matched !== Object.keys(record).length) return false;
  }
  return true;
}
