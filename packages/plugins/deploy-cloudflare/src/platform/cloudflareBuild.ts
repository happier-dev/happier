import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, posix, resolve, isAbsolute, sep } from 'node:path';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import { projectActionFailureCauseV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { createHappierTempDir } from '@happier-dev/plugin-sdk/fs';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import { CLOUDFLARE_BUILD_IMAGE, CLOUDFLARE_WRANGLER_VERSION } from './cloudflareToolchain.js';
export { CLOUDFLARE_BUILD_IMAGE, CLOUDFLARE_WRANGLER_VERSION } from './cloudflareToolchain.js';

export type CloudflareBuildInput = Readonly<{ rootPath: string; rootDirectory?: string; actionOperationId: string }>;
export type CloudflareBuildContext = Readonly<{ exec: Pick<ExecService, 'spawn' | 'systemTools'>; signal: AbortSignal }>;

export function stagedPath(root: string, path: string) {
  const full = resolve(root, path);
  if (isAbsolute(path) || full !== root && !full.startsWith(root + sep)) throw new Error('Invalid Cloudflare build output path');
  return full;
}
export async function stagedRealPath(root: string, path: string) {
  const full = await realpath(stagedPath(root, path));
  if (full !== root && !full.startsWith(root + sep)) throw new Error('Cloudflare build output escapes its staged root');
  return full;
}

/** Source materialization owns this operation scratch. Only its credential-free
 * child is mounted. Exec disposal owns cancellation and Docker --rm reaps it.
 * A failed build keeps its code-only cause and private diagnostic; the host's
 * deployment exception owner projects the remedy.
 */
export async function runCloudflareBuild<T>(input: CloudflareBuildInput, context: CloudflareBuildContext,
  product: 'pages' | 'workers', program: string, readOutput: (scratchRoot: string) => Promise<T>): Promise<T> {
  try {
    return await buildInContainer(input, context, product, program, readOutput);
  } catch (error) {
    context.signal.throwIfAborted();
    if (isPluginError(error)) throw error;
    const phase = 'deployment.cloudflare.build';
    throw withActionFailureDiagnostic(new PluginError({ code: product === 'pages' ? 'cloudflare_pages_build_failed' : 'deployment_failed',
      retryable: false, details: { phase: 'build' },
      failureCause: projectActionFailureCauseV1(error, phase) }), { phase, causeKind: 'native_failure', error });
  }
}

const EXCLUDED_STAGE_NAMES = new Set(['.git', '.wrangler', 'node_modules', '.npmrc', '.yarnrc', '.yarnrc.yml', '.env']);

function isAllowedStagePath(path: string): boolean {
  const name = basename(path);
  return !EXCLUDED_STAGE_NAMES.has(name)
    && !name.startsWith('.env.') && name !== '.dev.vars' && !name.startsWith('.dev.vars.')
    && !name.startsWith('.happier-pages-') && !name.startsWith('.happier-workers-');
}

async function buildInContainer<T>(input: CloudflareBuildInput, context: CloudflareBuildContext,
  product: 'pages' | 'workers', program: string, readOutput: (scratchRoot: string) => Promise<T>): Promise<T> {
  context.signal.throwIfAborted();
  const stageProject = async () => {
    const scratch = await createHappierTempDir({ purpose: `happier-${product}`, root: input.rootPath });
    const project = join(scratch, 'project');
    await mkdir(project);
    const tempNamespace = basename(dirname(scratch));
    const entries = (await readdir(input.rootPath)).filter(name => name !== tempNamespace && isAllowedStagePath(join(input.rootPath, name)));
    const concurrency = Math.min(8, entries.length);
    let nextIndex = 0;
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (nextIndex < entries.length) {
        const name = entries[nextIndex++]!;
        context.signal.throwIfAborted();
        await cp(join(input.rootPath, name), join(project, name), { recursive: true, filter: isAllowedStagePath, verbatimSymlinks: true });
      }
    }));
    return scratch;
  };
  const [tool, scratch] = await Promise.all([
    context.exec.systemTools.resolve({ toolId: 'docker', purpose: `Prepare the reviewed Cloudflare ${product} build`,
      cwd: input.rootPath, signal: context.signal }),
    stageProject(),
  ]);
  context.signal.throwIfAborted();
  const owner = await stat(scratch);
  const process = await context.exec.spawn({ executable: tool.executable, cwd: input.rootPath,
    args: ['run', '--rm', '--name', `happier-${product}-${createHash('sha256').update(input.actionOperationId).digest('hex')}`,
      '--user', `${owner.uid}:${owner.gid}`, '--interactive', '--mount', `type=bind,source=${scratch},target=/workspace`,
      '--workdir', posix.join('/workspace/project', input.rootDirectory ?? '.'), CLOUDFLARE_BUILD_IMAGE,
      'node', '--input-type=module'], stdin: new TextEncoder().encode(program) }, { signal: context.signal, outputDelivery: 'invocation' });
  let output: T;
  try {
    const result = await process.wait();
    context.signal.throwIfAborted();
    if (result.termination.observed.kind !== 'exit' || result.termination.observed.exitCode !== 0
      || result.termination.requestedBy.kind !== 'none') throw new Error('Cloudflare build container did not finish successfully');
    output = await readOutput(await realpath(scratch));
  } catch (error) {
    // The Exec supervisor retains custody when cleanup is unconfirmed.
    await process.dispose().catch(() => undefined);
    throw error;
  }
  await process.dispose();
  return output;
}

/** Executed only inside the pinned image, never by the importing host. */
export function cloudflareContainerToolchain(extraPackages: readonly string[] = []) {
  return `
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error || result.status !== 0) throw new Error('Cloudflare preparation command failed');
}
process.env.HOME = '/tmp';
process.env.npm_config_cache = '/tmp/.npm';
process.env.COREPACK_DEFAULT_TO_LATEST = '0';
process.env.WRANGLER_SEND_METRICS = 'false';
const tools = '/tmp/happier-cloudflare';
process.env.PATH = join(tools, 'node_modules', '.bin') + ':' + process.env.PATH;
run('npm', ['install', '--prefix', tools, '--no-audit', '--no-fund', 'wrangler@${CLOUDFLARE_WRANGLER_VERSION}', ...${JSON.stringify(extraPackages)}]);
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
    run('corepack', ['enable', '--install-directory', join(tools, 'node_modules', '.bin'), name]);
  }
  run(name, name === 'npm' ? [existsSync('package-lock.json') || existsSync('npm-shrinkwrap.json') ? 'ci' : 'install', '--no-audit', '--no-fund'] : ['install']);
}
`;
}
