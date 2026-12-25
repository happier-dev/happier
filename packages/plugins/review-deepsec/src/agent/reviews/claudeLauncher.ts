import { readdir, realpath, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CLAUDE_CLOUD_SWITCH_ENV_KEYS, CLAUDE_CLOUD_SWITCH_NAME } from '@happier-dev/plugin-sdk/agents';

/**
 * DeepSec starts its nested Claude without a settings flag, so Claude applies the reviewed repository's
 * and the user's `env` settings above the process environment it was given (probe 12-07, DeepSec 2.3.16).
 * DeepSec reads `CLAUDE_CODE_EXECUTABLE` and starts that file in place of its bundled Claude. This launcher
 * starts the same Claude with one more `--settings` layer holding the route DeepSec itself passed in its
 * environment, so the credentials DeepSec chose (Provider, subscription or Gateway) are the ones Claude uses.
 * The flag layer outranks user, project and local settings, the same layer the Claude Agent uses for an
 * admitted Provider. A key DeepSec did not pass is set empty so a saved one cannot supply it. It also limits
 * Claude to the user's own settings, so the reviewed repository's hooks and helpers never run.
 */
export const DEEPSEC_CLAUDE_ROUTE_ENV_KEYS = Object.freeze([
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_OAUTH_TOKEN',
] as const);

/** Source of the launcher file; `executable` is the absolute Claude binary DeepSec bundles. */
export function buildDeepSecClaudeLauncherSource(input: Readonly<{ executable: string }>): string {
  return `import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const executable = ${JSON.stringify(input.executable)};
const routeKeys = ${JSON.stringify(DEEPSEC_CLAUDE_ROUTE_ENV_KEYS)};
const route = Object.fromEntries(routeKeys.map(key => [key, process.env[key] ?? '']));
const selected = routeKeys.some(key => route[key]);
const rest = [];
let settings = {};
const args = process.argv.slice(2);
// DeepSec passes its own inline --settings; keep it and layer the route over it, last.
for (let index = 0; index < args.length; index++) {
  const flag = args[index];
  // Only the user's own settings load: a reviewed repository's project and local settings carry hooks,
  // a status line and key helpers that would run with the route in their environment.
  if (flag === '--setting-sources') { index++; continue; }
  if (flag.startsWith('--setting-sources=')) continue;
  const value = flag === '--settings' ? args[++index] : flag.startsWith('--settings=') ? flag.slice(11) : undefined;
  if (value === undefined) { rest.push(flag); continue; }
  const parsed = JSON.parse(value.trimStart().startsWith('{') ? value : readFileSync(value, 'utf8'));
  settings = { ...settings, ...parsed, env: { ...settings.env, ...parsed.env } };
}
// A selected route names its own address, so that start uses no cloud, also none that only a later Claude knows.
if (selected) {
  let saved = {};
  try { saved = JSON.parse(readFileSync(join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json'), 'utf8')) ?? {}; } catch { /* Claude skips it too. */ }
  const names = [process.env, settings.env, saved.env].flatMap(env => Object.keys(env ?? {})).filter(name => ${CLAUDE_CLOUD_SWITCH_NAME}.test(name));
  for (const name of [...${JSON.stringify(CLAUDE_CLOUD_SWITCH_ENV_KEYS)}, ...names]) route[name] = '';
}
// It also comes with its own key, so it needs no key helper.
settings = { ...settings, env: { ...settings.env, ...route }, ...(selected ? { apiKeyHelper: '' } : {}) };
const merged = fileURLToPath(import.meta.url) + '.' + process.pid + '.settings.json';
writeFileSync(merged, JSON.stringify(settings), { mode: 0o600 });
const child = spawn(executable, [...rest, '--setting-sources', 'user', '--settings', merged], { stdio: 'inherit' });
child.on('error', () => process.exit(127));
child.on('exit', (code, signal) => { if (signal) process.kill(process.pid, signal); else process.exit(code ?? 1); });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
`;
}

async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function listDirectories(path: string): Promise<readonly string[]> {
  try {
    return (await readdir(path, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

async function findBinaryInScope(scope: string, prefix: string, binary: string): Promise<string | null> {
  for (const name of await listDirectories(scope)) {
    if (!name.startsWith(prefix)) continue;
    const candidate = join(scope, name, binary);
    if (await exists(candidate)) return candidate;
  }
  return null;
}

async function findBinaryInScopes(
  scopes: readonly string[],
  prefix: string,
  binary: string,
): Promise<string | null> {
  for (const scope of scopes) {
    const match = await findBinaryInScope(scope, prefix, binary);
    if (match !== null) return match;
  }
  return null;
}

/**
 * The Claude binary DeepSec's SDK would start: its platform package sits beside the SDK in an `@anthropic-ai`
 * scope, in a hoisted `node_modules` or beneath `.pnpm`. Looks in the Happier-managed layout
 * (`<install>/bin/deepsec` beside `<install>/workspace`) and above the executable's real path.
 */
export async function findDeepSecBundledClaude(
  deepsecExecutablePath: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): Promise<string | null> {
  const nodeModules = new Set<string>([
    join(dirname(dirname(deepsecExecutablePath)), 'workspace', 'node_modules'),
  ]);
  const real = await realpath(deepsecExecutablePath).catch(() => null);
  for (
    let directory = real ? dirname(real) : null;
    directory;
    directory = dirname(directory) === directory ? null : dirname(directory)
  ) {
    nodeModules.add(join(directory, 'node_modules'));
  }
  const binary = platform === 'win32' ? 'claude.exe' : 'claude';
  const prefix = `claude-agent-sdk-${platform}-${arch}`;
  for (const root of nodeModules) {
    const hoisted = await findBinaryInScope(join(root, '@anthropic-ai'), prefix, binary);
    if (hoisted !== null) return hoisted;
    const pnpmEntries = await listDirectories(join(root, '.pnpm'));
    if (pnpmEntries.length === 0) continue;
    const priorityScopes: string[] = [];
    const fallbackScopes: string[] = [];
    for (const entry of pnpmEntries) {
      const scope = join(root, '.pnpm', entry, 'node_modules', '@anthropic-ai');
      if (entry.startsWith('@anthropic-ai+')) priorityScopes.push(scope);
      else fallbackScopes.push(scope);
    }
    const prioritized = await findBinaryInScopes(priorityScopes, prefix, binary);
    if (prioritized !== null) return prioritized;
    const fallback = await findBinaryInScopes(fallbackScopes, prefix, binary);
    if (fallback !== null) return fallback;
  }
  return null;
}
