import { cloneCanonicalStrictPluginJsonValue } from '../plugins/contributions/strictJsonValue.js';
import { sameStrictJsonValue } from './sameStrictJsonValue.js';

function readStoredRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

type StoredFieldsOptions = Readonly<{
  listIdentityFields?: ReadonlyMap<readonly unknown[], string>;
  compareObjectKeyOrder?: true;
}>;

function retainStoredList(
  raw: readonly unknown[], previous: readonly unknown[], next: readonly unknown[],
  options?: StoredFieldsOptions,
): readonly unknown[] {
  const comparison = { omitUndefinedObjectMembers: true } as const;
  if (sameStrictJsonValue(previous, next, options?.compareObjectKeyOrder
    ? { ...comparison, compareObjectKeyOrder: true } : comparison)) return raw;
  const identityField = options?.listIdentityFields?.get(previous);
  const equalityKey = (item: unknown) => {
    const identity = identityField === undefined ? undefined : readStoredRecord(item)?.[identityField];
    return typeof identity === 'string' ? `id:${identity}`
      : JSON.stringify(cloneCanonicalStrictPluginJsonValue(item, 'stored list element', comparison));
  };
  const matches = new Map<string, number[]>();
  // Reverse insertion lets each match consume the earliest remaining element with pop().
  for (let index = previous.length - 1; index >= 0; index--) {
    const key = equalityKey(previous[index]);
    const indices = matches.get(key);
    if (indices) indices.push(index);
    else matches.set(key, [index]);
  }
  return next.map((item) => {
    const index = matches.get(equalityKey(item))?.pop();
    return index === undefined ? item : retainStoredFields(raw[index], previous[index], item, options);
  });
}

/** Carry only extensions of the admitted source, keeping known removals and replacements. */
export function retainStoredFields<T>(raw: unknown, previous: unknown, next: T, options?: StoredFieldsOptions): T {
  if (Array.isArray(raw) && Array.isArray(previous) && Array.isArray(next)) {
    // The stored read projection preserves list order and pairs each row with its raw element.
    return raw.length === previous.length ? retainStoredList(raw, previous, next, options) as T : next;
  }
  const rawRecord = readStoredRecord(raw);
  const previousRecord = readStoredRecord(previous);
  const nextRecord = readStoredRecord(next);
  if (!rawRecord || !previousRecord || !nextRecord) return next;
  const fields: [string, unknown][] = [];
  for (const [key, value] of Object.entries(rawRecord)) {
    if (!Object.hasOwn(previousRecord, key) && !Object.hasOwn(nextRecord, key)) {
      fields.push([key, value]);
    } else if (Object.hasOwn(previousRecord, key) && Object.hasOwn(nextRecord, key)) {
      const retained = retainStoredFields(value, previousRecord[key], nextRecord[key], options);
      if (retained !== nextRecord[key]) fields.push([key, retained]);
    }
  }
  return fields.length === 0 ? next : { ...next, ...Object.fromEntries(fields) };
}
