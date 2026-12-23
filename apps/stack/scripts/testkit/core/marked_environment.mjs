import { appendFileSync, readFileSync } from 'node:fs';

export const MARKED_ENVIRONMENT_VALUE = 'made-up-fixture-value';

/** Record the names, never the values, of the marked settings this process was started with. */
export function recordMarkedEnvironment(role, args = []) {
  const path = process.env.HAPPIER_TEST_MARKED_ENV_CAPTURE_PATH;
  if (!path) return;
  const names = Object.keys(process.env).filter(name => process.env[name].includes(MARKED_ENVIRONMENT_VALUE));
  appendFileSync(path, `${JSON.stringify({ role, args, home: process.env.HAPPIER_HOME_DIR ?? null, names })}\n`);
}

export function readMarkedEnvironments(path) {
  return readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
}
