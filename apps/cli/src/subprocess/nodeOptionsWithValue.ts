/** Node options whose next word is their value, so that word is never the script Node runs. */
export const NODE_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
  '--import', '--loader', '--require', '-r', '--conditions', '-C', '--env-file', '--env-file-if-exists',
]);
