// @ts-check

import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { resolvePnpmCommandInvocation } from '../../workspaces/execPnpmCommand.mjs';
import { createReleaseOutputRedactor } from '../lib/release-output-redaction.mjs';
import { resolveMobilePipelineDeployEnvironment } from '../expo/mobile-release-environments.mjs';
import { resolveEasBuildProfileEnv } from '../expo/resolve-eas-build-profile-env.mjs';
import { loadSecrets } from '../secrets/load-secrets.mjs';
import { planBundleCandidates } from '../tauri/bundle-candidate.mjs';
import { admitLocalAlphaRehearsal } from './admit-release.mjs';
import { resolveRollingPublishVersion } from './lib/rolling-version-allocation.mjs';
import { LOCAL_ALPHA_REHEARSAL_PRODUCTS } from './release-graph.mjs';
import { runRelease } from './release-runner.mjs';

/** @param {string[]} args @param {string} repoRoot */
export async function runLocalRelease(args, repoRoot) {
  const { values } = parseArgs({
    args,
    options: {
      run: { type: 'string' },
      channel: { type: 'string' },
      products: { type: 'string' },
      'source-sha': { type: 'string' },
      'ci-run-id': { type: 'string' },
      'dry-run': { type: 'boolean' },
    },
  });
  if (values.run !== 'local') throw new Error('[release] --run must be local for the native rehearsal');
  if (values.channel !== 'alpha') throw new Error('[release] v0.3 local release requires --channel alpha');
  if (!values['dry-run']) throw new Error('[release] local alpha supports build-only rehearsals (--dry-run)');
  const products = [...new Set(values.products?.split(',') ?? LOCAL_ALPHA_REHEARSAL_PRODUCTS)];
  if (products.some((product) => !LOCAL_ALPHA_REHEARSAL_PRODUCTS.includes(product))) {
    throw new Error(`[release] --products must select from ${LOCAL_ALPHA_REHEARSAL_PRODUCTS.join(',')}`);
  }

  const started = performance.now();
  const admitted = await admitLocalAlphaRehearsal({ repoRoot, sourceSha: values['source-sha'] ?? '', ciRunId: values['ci-run-id'] });
  console.log(`[release] admitted ${admitted.environment} ${admitted.sourceSha} with CI ${admitted.ciRunId} in ${elapsed(started)}`);
  if (process.platform !== 'darwin') throw new Error('[release] local iOS and desktop builds require macOS');
  const dir = await mkdtemp(join(tmpdir(), 'happier-alpha-rehearsal-'));
  const checkout = join(dir, 'source');
  try {
    const env = {
      ...Object.fromEntries(['HOME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'USER', 'SHELL', 'DEVELOPER_DIR']
        .flatMap((key) => process.env[key] === undefined ? [] : [[key, process.env[key]]])),
      HAPPIER_UI_VENDOR_WEB_ASSETS: '0',
      SENTRY_DISABLE_AUTO_UPLOAD: 'true',
    };
    const prepare = performance.now();
    execFileSync('git', ['clone', '--quiet', '--shared', '--no-checkout', repoRoot, checkout], { env, stdio: 'inherit' });
    execFileSync('git', ['checkout', '--quiet', '--detach', admitted.sourceSha], { cwd: checkout, env, stdio: 'inherit' });
    const { HAPPIER_INSTALL_SCOPE } = resolveEasBuildProfileEnv({
      easJsonPath: join(checkout, 'apps/ui/eas.json'), profileId: admitted.environment,
    });
    const install = resolvePnpmCommandInvocation(['install', '--frozen-lockfile', '--prod=false', '--prefer-offline']);
    execFileSync(install.command, install.args, {
      cwd: checkout, env: { ...env, HAPPIER_INSTALL_SCOPE }, stdio: 'inherit',
    });
    const uiVersion = JSON.parse(await readFile(join(checkout, 'apps/ui/package.json'), 'utf8')).version;
    console.log(`[release] prepared candidate checkout in ${elapsed(prepare)}`);
    const failures = [];
    // The two native producers share the candidate's UI workspace.
    for (const product of products) {
      try {
        const version = product === 'desktop'
          ? (await resolveRollingPublishVersion({ repoRoot, productId: 'desktop',
            channel: admitted.environment, baseVersion: uiVersion, publishSurface: 'github' })).version
          : uiVersion;
        await runRelease({ ...admitted, product, version }, {
          execute: async (node, request) => {
            const build = performance.now();
            console.log(`[release] starting ${node.id} on ${node.placement}`);
            try {
              if (node.product === 'ios') await buildIos(checkout, dir, env, request.environment);
              else buildDesktop(checkout, dir, env, request, uiVersion);
            } finally {
              console.log(`[release] ${node.id}: ${elapsed(build)}`);
            }
            return { sourceSha: request.sourceSha, version: request.version };
          },
        });
      } catch (error) {
        failures.push(error);
        console.error(`[release] ${product}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (failures.length) throw new AggregateError(failures, '[release] alpha rehearsal build failed');
  } finally {
    await rm(dir, { recursive: true, force: true }).catch((error) => console.error(`[release] rehearsal cleanup: ${error.message}`));
    console.log(`[release] rehearsal total: ${elapsed(started)}`);
  }
}

/** @param {number} since */
const elapsed = (since) => `${((performance.now() - since) / 1000).toFixed(1)}s`;

/** @param {string} cwd @param {string} dir @param {NodeJS.ProcessEnv} env @param {'alpha'} environment */
async function buildIos(cwd, dir, env, environment) {
  const { env: credentials } = loadSecrets({ baseEnv: {}, secretsSource: 'keychain',
    keychainService: 'happier/pipeline', deployEnvironment: resolveMobilePipelineDeployEnvironment(environment) });
  const token = credentials.EXPO_TOKEN;
  if (!token) throw new Error('[release] Expo build token is missing from the pipeline Keychain');
  const child = spawn(process.execPath, [
    'scripts/pipeline/run.mjs', 'ui-mobile-release', '--environment', environment,
    '--action', 'native', '--platform', 'ios', '--native-build-mode', 'local',
    '--rehearsal', '--secrets-source', 'env', '--build-json', join(dir, 'ios.json'), '--out-dir', join(dir, 'ios'),
  ], { cwd, env: { ...env, EXPO_TOKEN: token }, stdio: ['ignore', 'pipe', 'pipe'] });
  const [[code, signal]] = await Promise.all([
    once(child, 'close'),
    pipeline(child.stdout, createReleaseOutputRedactor([token]), process.stdout, { end: false }),
    pipeline(child.stderr, createReleaseOutputRedactor([token]), process.stderr, { end: false }),
  ]);
  if (code !== 0) throw new Error(`[release] iOS producer exited with ${signal ?? code}`);
}

/**
 * @param {string} cwd @param {string} dir @param {NodeJS.ProcessEnv} env
 * @param {{ sourceSha: string, version: string, environment: string }} request @param {string} uiVersion
 */
function buildDesktop(cwd, dir, env, request, uiVersion) {
  const platformKey = process.arch === 'arm64' ? 'darwin-aarch64' : 'darwin-x86_64';
  const { buildMatrix } = planBundleCandidates({});
  const target = buildMatrix.include.find((entry) => entry.platform_key === platformKey)?.tauri_target;
  if (!target) throw new Error(`[release] no Tauri candidate target for ${platformKey}`);
  const options = { cwd, env, stdio: /** @type {const} */ ('inherit') };
  const entry = 'scripts/pipeline/run.mjs';
  const common = ['--environment', request.environment, '--build-version', request.version, '--tauri-target', target];
  execFileSync(process.execPath, ['apps/ui/scripts/assertNormalUiBuild.mjs'], options);
  execFileSync(process.execPath, [entry, 'tauri-build-updater-artifacts', ...common, '--no-bundle', '--secrets-source', 'env'], options);
  execFileSync(process.execPath, [entry, 'tauri-bundle-candidate', ...common,
    '--mode', 'pack', '--platform-key', platformKey, '--source-sha', request.sourceSha, '--ui-version', uiVersion,
    '--out-dir', join(dir, 'desktop')], options);
}
