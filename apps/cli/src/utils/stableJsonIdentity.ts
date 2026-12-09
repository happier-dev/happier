import { createHash } from 'node:crypto';

export type StableJson = null | boolean | number | string | StableJson[] | { [key: string]: StableJson };

function isSortedKeys(keys: readonly string[]): boolean {
  for (let i = 1; i < keys.length; i += 1) {
    if (keys[i - 1]! > keys[i]!) return false;
  }
  return true;
}

function toStableJson(value: unknown, seen: WeakSet<object> | null): StableJson {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string') return value as string;
  if (type === 'number') return Number.isFinite(value as number) ? (value as number) : null;
  if (type === 'boolean') return value as boolean;
  if (Array.isArray(value)) {
    const out = new Array<StableJson>(value.length);
    for (let i = 0; i < value.length; i += 1) {
      out[i] = toStableJson(value[i], seen);
    }
    return out;
  }
  if (type !== 'object') return null;

  const objectValue = value as Record<string, unknown>;
  const activeSeen = seen ?? new WeakSet<object>();
  if (activeSeen.has(objectValue)) return null;
  activeSeen.add(objectValue);

  const keys = Object.keys(objectValue);
  if (keys.length > 1 && !isSortedKeys(keys)) {
    keys.sort();
  }
  const result: Record<string, StableJson> = {};
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    const child = objectValue[key];
    if (child === undefined) continue;
    result[key] = toStableJson(child, activeSeen);
  }
  // `seen` tracks the current path only: a cycle collapses to null, while an
  // object shared by two fields still serializes in full under each of them.
  activeSeen.delete(objectValue);
  return result;
}

function stringifyStableJson(value: unknown, seen: WeakSet<object> | null): string {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string') return JSON.stringify(value);
  if (type === 'number') return Number.isFinite(value as number) ? String(value) : 'null';
  if (type === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) {
    const len = value.length;
    if (len === 0) return '[]';
    let out = '[';
    for (let i = 0; i < len; i += 1) {
      if (i > 0) out += ',';
      out += stringifyStableJson(value[i], seen);
    }
    return out + ']';
  }
  if (type !== 'object') return 'null';

  const objectValue = value as Record<string, unknown>;
  const activeSeen = seen ?? new WeakSet<object>();
  if (activeSeen.has(objectValue)) return 'null';
  activeSeen.add(objectValue);

  const keys = Object.keys(objectValue);
  if (keys.length > 1 && !isSortedKeys(keys)) {
    keys.sort();
  }
  let out = '{';
  let first = true;
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    const child = objectValue[key];
    if (child === undefined) continue;
    if (!first) out += ',';
    first = false;
    out += `${JSON.stringify(key)}:${stringifyStableJson(child, activeSeen)}`;
  }
  activeSeen.delete(objectValue);
  return out + '}';
}

/** Sorted-key JSON value: undefined fields dropped, non-finite numbers and cycles become null. */
export function toStableJsonValue(value: unknown): StableJson {
  return toStableJson(value, null);
}

export function stableJsonStringify(value: unknown): string {
  return stringifyStableJson(value, null);
}

export function hashStableJsonIdentity(value: unknown): string {
  return createHash('sha256').update(stableJsonStringify(value), 'utf8').digest('hex');
}
