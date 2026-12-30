/** Shared by portable preparation and the daemon's container executor. */
export const CLOUDFLARE_BUILD_NODE_VERSION = '24.21.0';
export const CLOUDFLARE_BUILD_IMAGE_PIN = 'sha256:3d27e5c11e5786e309ec3e03f93ae536eb36e6e5eb3714d5eb3300a36157add0';
export const CLOUDFLARE_BUILD_IMAGE = `node:${CLOUDFLARE_BUILD_NODE_VERSION}-bookworm@${CLOUDFLARE_BUILD_IMAGE_PIN}`;
export const CLOUDFLARE_WRANGLER_VERSION = '4.156.0';

/** Executed only inside the pinned image, never by the importing host. */
export function cloudflareContainerToolchain(extraPackages: readonly string[] = []) {
  return `
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
function run(command, args, description) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (!result.error && result.status === 0) return;
  const termination = result.status !== null ? 'exit ' + result.status : result.signal ?? result.error?.code ?? 'not started';
  // Exec sends these lines to the same redacted stage log as the child output.
  // Write synchronously before exiting so the last line survives a piped stderr.
  writeSync(2, 'Cloudflare build command failed (' + termination + '): ' + description + '\\n');
  process.exit(result.status ?? 1);
}
process.env.HOME = '/tmp';
process.env.npm_config_cache = '/tmp/.npm';
process.env.COREPACK_DEFAULT_TO_LATEST = '0';
process.env.WRANGLER_SEND_METRICS = 'false';
const tools = '/tmp/happier-cloudflare';
process.env.PATH = join(tools, 'node_modules', '.bin') + ':' + process.env.PATH;
run('npm', ['install', '--prefix', tools, '--no-audit', '--no-fund', 'wrangler@${CLOUDFLARE_WRANGLER_VERSION}', ...${JSON.stringify(extraPackages)}], 'npm install Wrangler');
const require = createRequire(tools + '/package.json');
const wrangler = require('wrangler');
const cli = join(dirname(require.resolve('wrangler/package.json')), 'bin/wrangler.js');
function installProjectDependencies() {
  if (!existsSync('package.json')) return;
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const manager = pkg.packageManager;
  const name = typeof manager === 'string' ? manager.split('@')[0]
    : existsSync('pnpm-lock.yaml') ? 'pnpm' : existsSync('yarn.lock') ? 'yarn' : 'npm';
  if (name !== 'npm' || manager !== undefined) {
    run('corepack', ['enable', '--install-directory', join(tools, 'node_modules', '.bin'), name], 'corepack enable');
  }
  run(name, name === 'npm' ? [existsSync('package-lock.json') || existsSync('npm-shrinkwrap.json') ? 'ci' : 'install', '--no-audit', '--no-fund'] : ['install'], 'Install project dependencies');
}
`;
}
