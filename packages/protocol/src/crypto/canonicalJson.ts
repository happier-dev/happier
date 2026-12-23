import {
  cloneCanonicalStrictPluginJsonValue,
  isNormalizedStrictPluginJsonObject,
} from '../plugins/contributions/strictJsonValue.js';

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
  const leftStack: unknown[] = [decoded];
  const rightStack: unknown[] = [admitted];
  while (leftStack.length > 0) {
    const left = leftStack.pop();
    const right = rightStack.pop();
    if (left === null || typeof left !== 'object') {
      if (left !== right || (typeof left === 'number' && !Number.isFinite(left))) return false;
      continue;
    }
    if (right === null || typeof right !== 'object') return false;
    // Values already normalized and recursively frozen by strictJsonValue are
    // guaranteed to have only enumerable data properties, ordinary prototypes,
    // and no enumerable symbols, avoiding per-key property descriptor allocation.
    const rightProvenStrict = isNormalizedStrictPluginJsonObject(right);
    if (!rightProvenStrict
      && Object.getOwnPropertySymbols(right).some(key => Object.prototype.propertyIsEnumerable.call(right, key))) {
      return false;
    }
    if (Array.isArray(left)) {
      if (!Array.isArray(right) || left.length !== right.length) return false;
      if (!rightProvenStrict && (
        Object.getPrototypeOf(right) !== Array.prototype
        || Object.getOwnPropertyNames(right).length !== left.length + 1
      )) return false;
      for (let index = 0; index < left.length; index += 1) {
        let rightValue: unknown;
        if (rightProvenStrict) {
          rightValue = right[index];
        } else {
          const member = Object.getOwnPropertyDescriptor(right, index);
          if (!member?.enumerable || !('value' in member)) return false;
          rightValue = member.value;
        }
        const leftValue = left[index];
        if (leftValue === null || typeof leftValue !== 'object') {
          if (leftValue !== rightValue || (typeof leftValue === 'number' && !Number.isFinite(leftValue))) return false;
        } else {
          leftStack.push(leftValue);
          rightStack.push(rightValue);
        }
      }
      continue;
    }

    if (Array.isArray(right)) return false;
    if (!rightProvenStrict) {
      const prototype = Object.getPrototypeOf(right);
      if (prototype !== Object.prototype && prototype !== null) return false;
    }
    const record = left as Readonly<Record<string, unknown>>;
    const rightRecord = right as Readonly<Record<string, unknown>>;
    const keys = rightProvenStrict ? Object.keys(rightRecord) : Object.getOwnPropertyNames(rightRecord);
    let matched = 0;
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index]!;
      let rightValue: unknown;
      if (rightProvenStrict) {
        rightValue = rightRecord[key];
      } else {
        const member = Object.getOwnPropertyDescriptor(rightRecord, key);
        if (!member?.enumerable || !('value' in member)) return false;
        rightValue = member.value;
      }
      if (rightValue === undefined) continue;
      // The legacy publisher writer omits this special key; strict JSON retains it.
      if (key === '__proto__' || !Object.hasOwn(record, key)) return false;
      matched += 1;
      const leftValue = record[key];
      if (leftValue === null || typeof leftValue !== 'object') {
        if (leftValue !== rightValue || (typeof leftValue === 'number' && !Number.isFinite(leftValue))) return false;
      } else {
        leftStack.push(leftValue);
        rightStack.push(rightValue);
      }
    }
    if (matched !== Object.keys(record).length) return false;
  }
  return true;
}
