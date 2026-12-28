import type { ActionId } from './actionIds.js';
import type { ActionSpec } from './specs/definition.js';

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
 * Contract: `create()` supplies a plain dense array, including ordinary frozen
 * arrays, without extra own properties, accessors, symbols, or custom per-index descriptor edits.
 */
export function lazyActionSpecArray<const T extends readonly unknown[]>(create: () => T): T {
  return lazyActionSpecValue([] as unknown as T, create);
}

export type LazyActionSpecRecordKeyLookup = (
  key: string,
) => Readonly<{ found: true; value: unknown } | { found: false }>;

/** Schema projections share the same first-consumer lifetime as their rows. */
export function lazyActionSpecRecord<T extends object>(
  create: () => T,
  resolveKey?: LazyActionSpecRecordKeyLookup,
): T {
  return lazyActionSpecValue({} as T, create, resolveKey);
}

/** Private native Map/Set indexes retain their own method receivers. */
export function memoizeActionSpecValue<T extends object>(create: () => T): () => T {
  let value: T | undefined;
  return () => value ??= create();
}

// Inputs already follow the plain dense array contract above.
function isPlainDenseArray(value: readonly unknown[]): boolean {
  if (Object.getPrototypeOf(value) !== Array.prototype) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!(i in value)) return false;
  }
  return true;
}

function lazyActionSpecValue<T extends object>(
  target: T,
  create: () => T,
  resolveKey?: LazyActionSpecRecordKeyLookup,
): T {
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
      if (resolveKey !== undefined && typeof key === "string") {
        const entry = resolveKey(key);
        if (entry.found) return entry.value;
        return Reflect.get(t, key, receiver);
      }
      resolve();
      return hasAccessors ? Reflect.get(t, key, receiver) : (t as Record<PropertyKey, unknown>)[key];
    },
    has(t, key): boolean {
      if (initialize !== undefined) {
        if (resolveKey !== undefined && typeof key === "string") {
          return resolveKey(key).found || key in t;
        }
        resolve();
      }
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

// Sync and family-lazy lookup share the same completed ActionSpec instance.
const completedActionSpecs = new Map<ActionId, ActionSpec>();

export function readCachedActionSpec(id: ActionId): ActionSpec | undefined {
  return completedActionSpecs.get(id);
}

export function materializeCachedActionSpec(id: ActionId, create: () => ActionSpec): ActionSpec {
  let spec = completedActionSpecs.get(id);
  if (!spec) {
    spec = create();
    completedActionSpecs.set(id, spec);
  }
  return spec;
}

let cachedActionSpecsNodeModule: unknown;

type ActionSpecLookup = typeof import("./actionSpecs.js").findActionSpec;

/** A synchronous grant check reads an evaluated catalog without triggering a module load. */
export function readLoadedActionSpecLookup(): ActionSpecLookup | undefined {
  return (cachedActionSpecsNodeModule as { findActionSpec?: ActionSpecLookup } | undefined)?.findActionSpec;
}

/** Register the already-evaluated `actionSpecs` module so synchronous lazy readers reuse it without a duplicate load. */
export function registerLoadedActionSpecsModule(mod: unknown): void {
  if (cachedActionSpecsNodeModule === undefined) {
    cachedActionSpecsNodeModule = mod;
  }
}

/**
 * Synchronously load the sibling `actionSpecs` module on Node without eagerly
 * importing it at cold module load.
 *
 * - Built `dist/`: loads `./actionSpecs.js` directly via `createRequire`.
 * - Exact source trees (no `dist/`, e.g. Vitest or source-run Node): installs a
 *   brief, `packages/protocol/src/`-scoped `registerHooks` resolver +
 *   default `stripTypeScriptTypes` (with `typescript.transpileModule` fallback
 *   for non-erasable syntax such as parameter properties) for the duration of
 *   `req("./actionSpecs.ts")`
 *   and deregisters it in `finally`.
 * - Non-Node runtimes (browser / Metro): returns `undefined` so the caller uses
 *   its bundler-static literal `require`.
 */
export function loadActionSpecsModuleFromNodeSync<T>(): T | undefined {
  if (cachedActionSpecsNodeModule !== undefined) return cachedActionSpecsNodeModule as T;
  if (typeof process === "undefined" || typeof process.getBuiltinModule !== "function") {
    return undefined;
  }
  const nodeModule = process.getBuiltinModule("node:module") as Readonly<{
    createRequire: (url: string | URL) => (id: string) => unknown;
    registerHooks?: (hooks: Readonly<{
      resolve?: (
        specifier: string,
        context: Readonly<{ parentURL?: string }>,
        nextResolve: (specifier: string, context: Readonly<{ parentURL?: string }>) => unknown,
      ) => unknown;
      load?: (
        url: string,
        context: Readonly<Record<string, unknown>>,
        nextLoad: (url: string, context: Readonly<Record<string, unknown>>) => unknown,
      ) => unknown;
    }>) => Readonly<{ deregister: () => void }>;
    stripTypeScriptTypes?: (code: string) => string;
  }> | undefined;
  if (!nodeModule) return undefined;

  const moduleUrl = typeof import.meta !== "undefined" ? import.meta.url : undefined;
  if (!moduleUrl) return undefined;

  const req = nodeModule.createRequire(moduleUrl);
  try {
    cachedActionSpecsNodeModule = req("./actionSpecs.js");
    return cachedActionSpecsNodeModule as T;
  } catch {
    // Source-mode runtimes without built dist resolve from sibling TypeScript source below.
  }

  if (
    moduleUrl.endsWith(".ts")
    && typeof nodeModule.registerHooks === "function"
    && typeof nodeModule.stripTypeScriptTypes === "function"
  ) {
    const nodeFs = process.getBuiltinModule("node:fs") as Readonly<{
      existsSync: (path: string) => boolean;
      readFileSync: (path: string, encoding: "utf8") => string;
    }> | undefined;
    const nodePath = process.getBuiltinModule("node:path") as Readonly<{
      dirname: (path: string) => string;
      resolve: (...paths: string[]) => string;
    }> | undefined;
    const nodeUrl = process.getBuiltinModule("node:url") as Readonly<{
      fileURLToPath: (url: string) => string;
      pathToFileURL: (path: string) => URL;
    }> | undefined;

    if (nodeFs && nodePath && nodeUrl) {
      const protocolSrcDir = nodePath.resolve(nodePath.dirname(nodeUrl.fileURLToPath(moduleUrl)), "..");
      const protocolSrcPrefix = nodeUrl.pathToFileURL(protocolSrcDir).href + "/";
      const strip = nodeModule.stripTypeScriptTypes;
      let tsTranspiler: Readonly<{
        ModuleKind: Readonly<{ ESNext: number }>;
        ScriptTarget: Readonly<{ ES2022: number }>;
        transpileModule: (
          input: string,
          transpileOptions: Readonly<{
            fileName?: string;
            compilerOptions?: Readonly<{ module?: number; target?: number }>;
          }>,
        ) => Readonly<{ outputText: string }>;
      }> | undefined;
      const hook = nodeModule.registerHooks({
        resolve(specifier, context, nextResolve) {
          if (
            context.parentURL
            && context.parentURL.startsWith(protocolSrcPrefix)
            && specifier.startsWith(".")
            && specifier.endsWith(".js")
          ) {
            const parentDir = nodePath.dirname(nodeUrl.fileURLToPath(context.parentURL));
            const jsPath = nodePath.resolve(parentDir, specifier);
            if (!nodeFs.existsSync(jsPath)) {
              const tsPath = nodePath.resolve(parentDir, specifier.slice(0, -3) + ".ts");
              if (nodeFs.existsSync(tsPath)) {
                return { url: nodeUrl.pathToFileURL(tsPath).href, shortCircuit: true };
              }
            }
          }
          return nextResolve(specifier, context);
        },
        load(url, context, nextLoad) {
          if (url.startsWith(protocolSrcPrefix) && url.endsWith(".ts")) {
            const filePath = nodeUrl.fileURLToPath(url);
            const source = nodeFs.readFileSync(filePath, "utf8");
            try {
              return {
                format: "module",
                source: strip(source),
                shortCircuit: true,
              };
            } catch {
              if (!tsTranspiler) {
                tsTranspiler = req("typescript") as typeof tsTranspiler;
              }
              return {
                format: "module",
                source: tsTranspiler!.transpileModule(source, {
                  fileName: filePath,
                  compilerOptions: {
                    module: tsTranspiler!.ModuleKind.ESNext,
                    target: tsTranspiler!.ScriptTarget.ES2022,
                  },
                }).outputText,
                shortCircuit: true,
              };
            }
          }
          return nextLoad(url, context);
        },
      });
      try {
        cachedActionSpecsNodeModule = req("./actionSpecs.ts");
        return cachedActionSpecsNodeModule as T;
      } catch {
        // Fall through to dist or bundler lookup below if source-mode load fails.
      } finally {
        hook.deregister();
      }
    }
  }

  try {
    cachedActionSpecsNodeModule = req("../../dist/actions/actionSpecs.js");
    return cachedActionSpecsNodeModule as T;
  } catch {
    return undefined;
  }
}
