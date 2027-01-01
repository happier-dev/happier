import { StrictJsonValueSchema, type JsonValue } from '../json/strictJsonValue.js';
import { InputPathSchema } from '../inputs/inputPredicates.js';
import { matchesConfidentialInputPath } from './actionInputHintsRuntime.js';
import { z } from '../zodRuntimePolicy.js';

/**
 * Installed Actions have no built-in ActionSpec. Their admitted JSON supplies
 * the operand values; confirmation declarations supply paths and titles.
 * Declared confidential inputs remain opaque. Value-free Connected Account and
 * Saved Secret bindings retain their exact identity like every other admitted
 * operand; diagnostic key spelling cannot decide what an effect may hide.
 */
export function projectTargetActionApprovalInput(input: unknown, secretInputPaths: readonly string[] | undefined,
  isDeferredValue?: (value: JsonValue) => boolean): Readonly<{
  input: JsonValue;
  confidentialPaths: readonly string[];
  isConfidential: (path: string) => boolean;
}> | null {
  const parsed = StrictJsonValueSchema.safeParse(input);
  const parsedSecretPaths = z.safeParse(z.array(InputPathSchema), secretInputPaths);
  if (!parsed.success || !parsedSecretPaths.success) return null;
  const secretPaths = parsedSecretPaths.data.map(path => path.split('.'));
  const isJsonArray = (value: JsonValue): value is readonly JsonValue[] => Array.isArray(value);
  const confidentialPaths: string[] = [];
  const pending: Array<Readonly<{ source: JsonValue; destination: JsonValue[] | Record<string, JsonValue>; path: readonly string[] }>> = [];
  const project = (value: JsonValue, path: readonly string[]): JsonValue => {
    if (isDeferredValue?.(value)) return value;
    if (secretPaths.some(secret => matchesConfidentialInputPath(secret, path))) {
      confidentialPaths.push(path.join('.'));
      return '[REDACTED]';
    }
    if (value === null || typeof value !== 'object') return value;
    if (!isJsonArray(value) && value._isSecretValue === true) {
      confidentialPaths.push(path.join('.'));
      // Preserve the carrier's value-free identity so later readers can still
      // recognize a confidential operand, including a root-level carrier.
      return { _isSecretValue: true };
    }
    const destination: JsonValue[] | Record<string, JsonValue> = isJsonArray(value) ? [] : Object.create(null);
    pending.push({ source: value, destination, path });
    return destination;
  };
  const redacted = project(parsed.data, []);
  while (pending.length) {
    const next = pending.pop()!;
    if (isJsonArray(next.source) && Array.isArray(next.destination)) {
      for (const [index, value] of next.source.entries()) {
        next.destination.push(project(value, [...next.path, String(index)]));
      }
    } else if (!isJsonArray(next.source) && next.source !== null && typeof next.source === 'object' && !Array.isArray(next.destination)) {
      for (const [key, value] of Object.entries(next.source)) {
        next.destination[key] = project(value, [...next.path, key]);
      }
    }
  }
  const isConfidential = (path: string) => {
    const segments = path.split('.');
    // A declaration is private even when the operand is absent. Otherwise its presence could select different copy.
    return secretPaths.some(secret => segments.some((_, index) =>
      matchesConfidentialInputPath(secret, segments.slice(0, index + 1))))
      || confidentialPaths.some(concealed => !concealed || path === concealed || path.startsWith(`${concealed}.`));
  };
  return { input: redacted, confidentialPaths, isConfidential };
}
