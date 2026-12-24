/**
 * Only another Action can call it: a person is never offered it, so it has no settings of its own
 * and runs by what the Action that called it was allowed (owner 2026-11-15).
 */
export function pluginActionIsInternalStep(surfaces: readonly string[]): boolean {
  return surfaces.length > 0 && surfaces.every((surface) => surface === 'plugin');
}
