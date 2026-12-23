import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { adoptParsedNativeJsonValueForTransport as adoptParsedNativeJsonValueForTransportOwner, cloneNativeJsonValueForTransport, cloneStrictPluginJsonValue } from '../plugins/contributions/strictJsonValue.js';

/**
 * The one Protocol-owned strict JSON value: data that has already passed
 * `normalizeStrictJsonValue`, so it carries the prototype, accessor,
 * dense-array, finite-number, and immutable-snapshot guarantees that owner
 * enforces. Strict JSON preserves lone UTF-16 surrogates for `JSON.stringify`;
 * raw UTF-8 and aggregate-byte requirements belong to their named boundary
 * owners. Every other strict
 * spelling in this repository is an alias of this type (`ProtocolJsonValue`)
 * or a declaration-neutral SDK projection of it; the mutable
 * pre-normalization vocabulary is `PluginJsonValueV2` in
 * `plugins/contributions/jsonSchema.ts`.
 */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** A strict JSON object member of `JsonValue`. */
export type JsonObject = { readonly [key: string]: JsonValue };

/**
 * Narrows a strict JSON value to its object member. `Array.isArray` alone does
 * not narrow `readonly JsonValue[]` out of the union, so callers use this guard.
 */
export function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeStrictJsonValue(input: unknown): JsonValue {
  return cloneStrictPluginJsonValue(input, 'value') as JsonValue;
}

/** Projects native optional object members; unsupported JSON data still fails closed. */
export function projectNativeJsonValueForTransport(input: unknown): JsonValue {
  return cloneNativeJsonValueForTransport(input, 'value') as JsonValue;
}

/**
 * Admits a value its caller just parsed and exclusively owns (a schema parse
 * output) as the immutable transport snapshot in place: the same strict rules and
 * undefined-member omission as `projectNativeJsonValueForTransport`, without a copy.
 * The returned value is the input, frozen; later projections share it by identity.
 */
export function adoptParsedNativeJsonValueForTransport<T>(input: T): T {
  return adoptParsedNativeJsonValueForTransportOwner(input, 'value');
}

/**
 * Compares admitted JSON without depending on object insertion order. Native
 * carriers can opt into transport's omission of undefined object members;
 * comparison never validates, clones or re-admits either input.
 */
export function sameStrictJsonValue(left: unknown, right: unknown,
  options?: Readonly<{ omitUndefinedObjectMembers: true }>): boolean {
  if (left === right) return true;
  // Keep one reusable frame per nesting level. A wide Usage curve must not
  // allocate a pending pair for every point and each of its scalar fields.
  const frames: Array<{
    left: object; right: object; keys: string[] | undefined; index: number; length: number;
  }> = [];
  let depth = 0;
  let currentLeft = left;
  let currentRight = right;
  for (;;) {
    if (
      currentLeft === null
      || currentRight === null
      || typeof currentLeft !== 'object'
      || typeof currentRight !== 'object'
    ) {
      return false;
    }
    const leftIsArray = Array.isArray(currentLeft);
    if (leftIsArray !== Array.isArray(currentRight)) return false;
    let keys: string[] | undefined;
    let length: number;
    if (leftIsArray) {
      const leftItems = currentLeft as readonly unknown[];
      const rightItems = currentRight as readonly unknown[];
      if (leftItems.length !== rightItems.length) return false;
      length = leftItems.length;
    } else {
      keys = Object.keys(currentLeft);
      let rightKeys = Object.keys(currentRight);
      if (options?.omitUndefinedObjectMembers) {
        const leftRecord = currentLeft as Readonly<Record<string, unknown>>;
        const rightRecord = currentRight as Readonly<Record<string, unknown>>;
        keys = keys.filter(key => leftRecord[key] !== undefined);
        rightKeys = rightKeys.filter(key => rightRecord[key] !== undefined);
      }
      length = keys.length;
      if (length !== rightKeys.length) return false;
    }
    const frame = frames[depth];
    if (frame) {
      frame.left = currentLeft; frame.right = currentRight; frame.keys = keys; frame.index = 0; frame.length = length;
    } else frames.push({ left: currentLeft, right: currentRight, keys, index: 0, length });
    depth++;
    let different = false;
    while (depth > 0) {
      const active = frames[depth - 1]!;
      if (active.index === active.length) { depth--; continue; }
      const index = active.index++;
      if (active.keys) {
        const key = active.keys[index]!;
        if (!Object.prototype.hasOwnProperty.call(active.right, key)) return false;
        currentLeft = (active.left as Readonly<Record<string, unknown>>)[key];
        currentRight = (active.right as Readonly<Record<string, unknown>>)[key];
      } else {
        currentLeft = (active.left as readonly unknown[])[index];
        currentRight = (active.right as readonly unknown[])[index];
      }
      if (currentLeft !== currentRight) { different = true; break; }
    }
    if (!different) return true;
  }
}

const decodedJsonValidationOnly = Symbol('happier.strictJsonValue.decodedJsonValidationOnly');

/**
 * Internal parse context for values freshly returned by `JSON.parse` during
 * validation-only checks whose caller discards the parsed value. `JSON.parse`
 * output already satisfies every strict-JSON invariant (plain objects, dense
 * arrays, finite numbers, enumerable data properties, acyclic).
 */
export function createDecodedJsonValidationParseContext(): z.core.ParseContext<z.core.$ZodIssue> {
  return { [decodedJsonValidationOnly]: true } as z.core.ParseContext<z.core.$ZodIssue>;
}

export function isDecodedJsonValidationParseContext(context: unknown): boolean {
  return Boolean(context && typeof context === 'object' && (context as Record<symbol, unknown>)[decodedJsonValidationOnly] === true);
}

const StrictJsonValueNormalizationSchema = z.transform((value, context): JsonValue => {
  try {
    return normalizeStrictJsonValue(value);
  } catch (error) {
    context.issues.push({
      code: 'custom',
      message: error instanceof Error ? error.message : 'Invalid strict JSON value', input: context.value });
    return z.NEVER;
  }
});
const strictJsonValueNormalizationRun = StrictJsonValueNormalizationSchema._zod.run;
StrictJsonValueNormalizationSchema._zod.run = (payload, context) => {
  if (isDecodedJsonValidationParseContext(context)) {
    return payload;
  }
  return strictJsonValueNormalizationRun(payload, context);
};

export const StrictJsonValueSchema = lazyZodSchema(() => z.pipe(z.unknown(), StrictJsonValueNormalizationSchema));

/** Normalize before parsing while letting JSON Schema discovery see the typed input. */
export function withStrictJsonInput<TSchema extends z.core.$ZodType>(schema: TSchema): z.ZodMiniPipe<z.ZodMiniType, TSchema> {
  // The downstream parser checks the normalized input itself, including fields
  // whose input type is unknown and whose parsed output is strict JSON.
  return z.pipe<z.ZodMiniType, TSchema>(StrictJsonValueNormalizationSchema, schema);
}
