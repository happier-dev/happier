/**
 * Zero-dependency plain-value DTO validation primitives with Zod 4.6.7 boundary parity.
 *
 * Shared canonical owner for zero-Zod plugins so Unicode code-point counting,
 * plain-object checks, loose-object cloning, and JSON `__proto__` stripping
 * live in one place rather than per plugin.
 */

export type PlainSafeParseResult<T> =
  | Readonly<{ success: true; data: T }>
  | Readonly<{ success: false; error: Error }>;

export type PlainValidator<T> = Readonly<{
  safeParse(value: unknown): PlainSafeParseResult<T>;
  parse(value: unknown): T;
}>;

export type PlainJsonValue =
  | string
  | number
  | boolean
  | null
  | PlainJsonValue[]
  | { [key: string]: PlainJsonValue };

const HIGH_SURROGATE_PATTERN = /[\uD800-\uDBFF]/;

/** Wraps a typed parser returning `null` on invalid input into a frozen `safeParse`/`parse` validator. */
export function createPlainValidator<T>(
  validate: (value: unknown) => T | null,
  label: string,
): PlainValidator<T> {
  const safeParse = (value: unknown): PlainSafeParseResult<T> => {
    const data = validate(value);
    return data === null
      ? { success: false, error: new Error(`Invalid ${label}`) }
      : { success: true, data };
  };
  return Object.freeze({
    safeParse,
    parse(value: unknown): T {
      const result = safeParse(value);
      if (!result.success) throw result.error;
      return result.data;
    },
  });
}

/** Checks whether a value is any non-null, non-array object (matching Zod `z.object`/`z.strictObject`/`z.looseObject`). */
export function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Checks whether a value is a plain object (`Object.prototype` or `null` prototype), rejecting `Date`, `RegExp`, `Map`, `Set`, class instances, and custom prototypes. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isObjectRecord(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Verifies every own enumerable key of `record` is present in `allowed`. */
export function hasOnlyAllowedKeys(
  record: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>,
): boolean {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

/** Clones enumerable properties from `source` while stripping `__proto__` keys, then applies normalized `known` fields (matching Zod `z.looseObject`). */
export function cloneLooseObjectRecord<TKnown extends Record<string, unknown>>(
  source: Readonly<Record<string, unknown>>,
  known: TKnown,
): TKnown & Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key in source) {
    if (key === '__proto__') continue;
    out[key] = source[key];
  }
  for (const [key, val] of Object.entries(known)) {
    if (key === '__proto__') continue;
    out[key] = val;
  }
  return out as TKnown & Record<string, unknown>;
}

/** Counts Unicode code points (each valid UTF-16 surrogate pair counts as 1), matching Zod 4.6.7 `util.codePointLength`. */
export function countUnicodeCodePoints(value: string): number {
  const units = value.length;
  if (!HIGH_SURROGATE_PATTERN.test(value)) return units;
  let count = units;
  for (let index = 0; index < units - 1; index += 1) {
    if (
      (value.charCodeAt(index) & 0xfc00) === 0xd800
      && (value.charCodeAt(index + 1) & 0xfc00) === 0xdc00
    ) {
      count -= 1;
      index += 1;
    }
  }
  return count;
}

/** Tests whether `value` has between `minCodePoints` and `maxCodePoints` (inclusive) Unicode code points. */
export function isWithinCodePointLength(
  value: string,
  minCodePoints: number,
  maxCodePoints: number,
): boolean {
  const units = value.length;
  if (units < minCodePoints || units > maxCodePoints * 2) return false;
  if (units >= minCodePoints * 2 && units <= maxCodePoints) return true;
  const count = countUnicodeCodePoints(value);
  return count >= minCodePoints && count <= maxCodePoints;
}

/** Validates a string without trimming against inclusive Unicode code-point bounds. */
export function parseBoundedString(
  value: unknown,
  minCodePoints: number,
  maxCodePoints: number,
): string | null {
  if (typeof value !== 'string') return null;
  return isWithinCodePointLength(value, minCodePoints, maxCodePoints) ? value : null;
}

/** Trims a string and validates its length against inclusive Unicode code-point bounds. */
export function parseTrimmedString(
  value: unknown,
  minCodePoints: number,
  maxCodePoints: number,
): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return isWithinCodePointLength(trimmed, minCodePoints, maxCodePoints) ? trimmed : null;
}

/** Checks whether a value is a finite JavaScript number. */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Validates a finite number within inclusive `[min, max]` bounds. */
export function parseFiniteNumberInRange(value: unknown, min: number, max: number): number | null {
  if (!isFiniteNumber(value) || value < min || value > max) return null;
  return value;
}

/** Validates a safe integer within inclusive `[min, max]` bounds (matching Zod `z.int()`). */
export function parseSafeIntegerInRange(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return null;
  return value;
}

function isZodPlainJsonObject(value: unknown): value is Record<string, unknown> {
  if (!isObjectRecord(value)) return false;
  const ctor = value.constructor;
  if (ctor === undefined || typeof ctor !== 'function') return true;
  const proto = ctor.prototype;
  if (!isObjectRecord(proto)) return false;
  return Object.prototype.hasOwnProperty.call(proto, 'isPrototypeOf');
}

function cloneJsonValue(value: unknown, seen: WeakSet<object>): PlainJsonValue | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'object' || seen.has(value)) return undefined;
  seen.add(value);
  if (Array.isArray(value)) {
    const out: PlainJsonValue[] = new Array(value.length);
    for (let index = 0; index < value.length; index += 1) {
      const cloned = cloneJsonValue(value[index], seen);
      if (cloned === undefined) {
        seen.delete(value);
        return undefined;
      }
      out[index] = cloned;
    }
    seen.delete(value);
    return out;
  }
  if (!isZodPlainJsonObject(value)) {
    seen.delete(value);
    return undefined;
  }
  const out: { [key: string]: PlainJsonValue } = {};
  for (const key of Object.keys(value)) {
    if (key === '__proto__') continue;
    const cloned = cloneJsonValue(value[key], seen);
    if (cloned === undefined) {
      seen.delete(value);
      return undefined;
    }
    out[key] = cloned;
  }
  seen.delete(value);
  return out;
}

/**
 * Validates and clones a JSON value matching Zod 4.6.7 `z.json()`:
 * rejects non-finite numbers, cycles, `Date`/`RegExp`/`Map`/`Set`/class instances,
 * and strips own `__proto__` keys from objects. Returns `undefined` when invalid.
 */
export function parsePlainJsonValue(value: unknown): PlainJsonValue | undefined {
  return cloneJsonValue(value, new WeakSet<object>());
}

/**
 * Validates a plain top-level JSON record (rejecting `Date`, `RegExp`, `Map`, `Set`,
 * class instances, and custom prototypes) whose values are cloned via `parsePlainJsonValue`
 * (stripping nested `__proto__` keys). Matches `createVoiceRecordSchema(z.json())`.
 */
export function parsePlainJsonRecord(value: unknown): Readonly<Record<string, PlainJsonValue>> | null {
  if (!isPlainObject(value)) return null;
  const entries: [string, PlainJsonValue][] = [];
  for (const [key, entry] of Object.entries(value)) {
    const cloned = parsePlainJsonValue(entry);
    if (cloned === undefined) return null;
    entries.push([key, cloned]);
  }
  return Object.freeze(Object.fromEntries(entries));
}
