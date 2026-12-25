/** One field of a captured request's `params` or `body`, which reach the HTTP boundary untyped. */
export function readCapturedField(source: unknown, name: string): unknown {
  return typeof source === 'object' && source !== null ? Reflect.get(source, name) : undefined;
}
