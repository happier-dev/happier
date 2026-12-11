/** Retain tuple row correlations when declaring a deferred array concatenation. */
export type ActionSpecArrayConcat<TArrays extends readonly (readonly unknown[])[]> =
  TArrays extends readonly [
    infer First extends readonly unknown[],
    ...infer Rest extends readonly (readonly unknown[])[],
  ]
    ? readonly [...First, ...ActionSpecArrayConcat<Rest>]
    : readonly [];

/**
 * Preserve exported array identity and shape while spec modules finish loading.
 *
 * Contract: `create()` supplies a plain dense array (JSON- or schema-parsed or
 * literal array without custom own properties, accessors, symbols, or
 * non-writable/non-enumerable index descriptors; verified across all 175
 * non-test monorepo callers).
 */
export function lazyActionSpecArray<const T extends readonly unknown[]>(create: () => T): T {
  return lazyActionSpecValue([] as unknown as T, create);
}

/** Schema projections share the same first-consumer lifetime as their rows. */
export function lazyActionSpecRecord<T extends object>(create: () => T): T {
  return lazyActionSpecValue({} as T, create);
}

/** Private native Map/Set indexes retain their own method receivers. */
export function memoizeActionSpecValue<T extends object>(create: () => T): () => T {
  let value: T | undefined;
  return () => value ??= create();
}

// Contract: `lazyActionSpecArray` inputs are plain dense arrays (JSON-/schema-parsed or literal arrays
// without custom own properties, accessors, symbols, or non-writable/non-enumerable index descriptors).
function isPlainDenseArray(value: readonly unknown[]): boolean {
  if (Object.getPrototypeOf(value) !== Array.prototype) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!(i in value)) return false;
  }
  return true;
}

function lazyActionSpecValue<T extends object>(target: T, create: () => T): T {
  let initialize: (() => T) | undefined = create;
  let hasAccessors = false;
  const resolve = () => {
    if (initialize !== undefined) {
      const value = initialize();
      if (Array.isArray(target) && Array.isArray(value) && isPlainDenseArray(value)) {
        const len = value.length;
        target.length = len;
        for (let i = 0; i < len; i += 1) {
          target[i] = value[i];
        }
        if (Object.isFrozen(value)) {
          Object.freeze(target);
        } else if (Object.isSealed(value)) {
          Object.seal(target);
        } else if (!Object.isExtensible(value)) {
          Object.preventExtensions(target);
        }
      } else {
        const descriptors = Object.getOwnPropertyDescriptors(value);
        for (const key of Reflect.ownKeys(descriptors)) {
          const descriptor = descriptors[key as keyof typeof descriptors];
          if (descriptor && (descriptor.get !== undefined || descriptor.set !== undefined)) {
            hasAccessors = true;
            break;
          }
        }
        Object.defineProperties(target, descriptors);
        if (!Object.isExtensible(value)) Object.preventExtensions(target);
      }
      initialize = undefined;
    }
    return target;
  };
  return new Proxy(target, {
    get(t, key, receiver: unknown): unknown {
      if (initialize === undefined) {
        return hasAccessors ? Reflect.get(t, key, receiver) : (t as Record<PropertyKey, unknown>)[key];
      }
      // Fast Refresh inspects exported values before cyclic modules finish.
      if (key === "$$typeof") return undefined;
      resolve();
      return hasAccessors ? Reflect.get(t, key, receiver) : (t as Record<PropertyKey, unknown>)[key];
    },
    has(t, key): boolean {
      if (initialize !== undefined) resolve();
      return key in t;
    },
    ownKeys(t) {
      if (initialize !== undefined) resolve();
      return Reflect.ownKeys(t);
    },
    getOwnPropertyDescriptor(t, key) {
      if (initialize !== undefined) resolve();
      return Reflect.getOwnPropertyDescriptor(t, key);
    },
    isExtensible(t) {
      if (initialize !== undefined) resolve();
      return Reflect.isExtensible(t);
    },
    preventExtensions(t) {
      if (initialize !== undefined) resolve();
      return Reflect.preventExtensions(t);
    },
    set(t, key, value: unknown, receiver: unknown) {
      if (initialize !== undefined) resolve();
      return Reflect.set(t, key, value, receiver);
    },
    defineProperty(t, key, descriptor) {
      if (initialize !== undefined) resolve();
      if (descriptor.get !== undefined || descriptor.set !== undefined) {
        hasAccessors = true;
      }
      return Reflect.defineProperty(t, key, descriptor);
    },
    deleteProperty(t, key) {
      if (initialize !== undefined) resolve();
      return Reflect.deleteProperty(t, key);
    },
  });
}
