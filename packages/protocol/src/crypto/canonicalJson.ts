import { cloneCanonicalStrictPluginJsonValue } from '../plugins/contributions/strictJsonValue.js';

export function createCanonicalJsonSigningInput(value: unknown): string {
  const serialized = JSON.stringify(cloneCanonicalStrictPluginJsonValue(value, 'value'));
  if (typeof serialized !== 'string') {
    throw new TypeError('Canonical JSON serialization did not produce a string');
  }
  return serialized;
}
