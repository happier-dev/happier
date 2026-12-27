/**
 * A CommonJS package loaded with `import()`: its named export, or the same object behind `default`.
 * The packaged program's split chunks keep only `default`; Node also names the exports.
 */
export function readCommonJsExport<T extends object>(module: unknown, name: keyof T): T {
  const value = module as T & { default?: T };
  return (value[name] ? value : value.default!) as T;
}
