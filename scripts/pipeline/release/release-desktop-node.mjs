import { releaseNodeVersion } from './release-graph.mjs';
import { normalizePipelineEnvAliases } from '../env/normalize-pipeline-env.mjs';
import { requireProductionAppKeys } from '../env/require-production-app-keys.mjs';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { materializeBundleCandidate, packBundleCandidate, planBundleCandidates } from '../tauri/bundle-candidate.mjs';
import { resolveDesktopSetupCliSource } from '../release-validation/registry.mjs';
import { normalizePublicReleaseChannel } from './lib/public-release-rings.mjs';
import { resolveRollingPublishVersion } from './lib/rolling-version-allocation.mjs';

const targets = new Map(planBundleCandidates({}).buildMatrix.include.map(({ platform_key, tauri_target }) => [platform_key, tauri_target]));

export async function executeDesktopNode(node, {
  admitted, out, dir, artifactDir, controlRoot, candidate, trusted, buildEnv, githubReadToken, readAppKeys, run, runProcess,
}) {
  const { id, platform } = node;
  const { environment, repository, sourceSha } = admitted;
  const version = releaseNodeVersion(admitted, id);
  const uiVersion = admitted.baseVersions.desktop;
  const result = { version, sourceSha };
  const tag = `ui-desktop-v${version}`;
  const rollingTag = environment === 'production' ? 'ui-desktop-stable' : 'ui-desktop-dev';
  const dev = environment === 'dev';
  const releaseMessage = admitted.releaseMessage ?? '';
  const env = {
    ...buildEnv,
    HAPPIER_EMBEDDED_POLICY_ENV: dev ? 'preview' : 'production',
    EXPO_PUBLIC_HAPPIER_SERVER_URL: 'https://api.happier.dev',
    EXPO_PUBLIC_HAPPY_SERVER_URL: 'https://api.happier.dev',
    EXPO_PUBLIC_SERVER_URL: 'https://api.happier.dev',
  };
  if (id.startsWith('desktop:build-')) {
    const { values, source } = await readAppKeys();
    const compileEnv = normalizePipelineEnvAliases({ ...env, ...values });
    requireProductionAppKeys({ environment, env: compileEnv, release: true, source });
    const cwd = await candidate();
    const tauriTarget = targets.get(platform);
    await run(cwd, 'tauri/build-updater-artifacts', [
      '--environment', environment, '--build-version', version, '--tauri-target', tauriTarget, '--no-bundle',
    ], { cwd, env: compileEnv });
    packBundleCandidate({ platformKey: platform, tauriTarget, uiDir: join(cwd, 'apps/ui'), sourceSha,
      environment, uiVersion, buildVersion: version, outDir: dir });
    return result;
  }

  if (id.startsWith('desktop:finalize-')) {
    const credentials = await trusted();
    const cwd = await candidate();
    const tauriTarget = targets.get(platform);
    const mac = platform.startsWith('darwin-');
    const linux = platform.startsWith('linux-');
    const signingIdentity = credentials.env.APPLE_SIGNING_IDENTITY || credentials.env.RELEASE_SIGNING_IDENTITY;
    const runTauri = (name, args, settings = credentials) => run(controlRoot, `tauri/${name}`, args, { ...settings, cwd });
    if (!credentials.env.TAURI_SIGNING_PRIVATE_KEY) throw new Error('[release] missing Tauri updater signing key');
    if (mac && !signingIdentity) throw new Error('[release] the installed Apple signing identity is required');
    if (!dev) await runTauri('validate-updater-pubkey', ['--config-path', 'apps/ui/src-tauri/tauri.conf.json'], { env });
    materializeBundleCandidate({ platformKey: platform, tauriTarget, uiDir: join(cwd, 'apps/ui'), sourceSha,
      environment, uiVersion, buildVersion: version, candidateDir: artifactDir(`desktop:build-${platform}`) });

    // Tauri needs a key to bundle, but only the final updater payload gets the release signature.
    const ephemeralKey = join(cwd, `tauri-${randomUUID()}.key`);
    const ephemeralPassword = randomUUID();
    try {
      await runProcess('bash', [
        '-c', 'yarn "$@"', '--', '--silent', 'tauri', 'signer', 'generate', '--ci', '--password', ephemeralPassword, '--write-keys', ephemeralKey,
      ], { cwd, env, secretValues: [ephemeralPassword] });
      await runTauri('build-updater-artifacts', [
        '--environment', environment, '--build-version', version, '--tauri-target', tauriTarget, '--bundle-only',
      ], { env: { ...env, APPLE_SIGNING_IDENTITY: signingIdentity,
        TAURI_SIGNING_PRIVATE_KEY: ephemeralKey, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ephemeralPassword },
      secretValues: [ephemeralPassword] });
    } finally {
      for (const file of [ephemeralKey, `${ephemeralKey}.pub`]) {
        await rm(file, { force: true }).catch((error) => console.warn(`[release] updater key cleanup: ${error.message}`));
      }
    }

    if (mac) {
      await runTauri('relayout-macos-dmg', [
        '--ui-dir', join(cwd, 'apps/ui'), '--tauri-target', tauriTarget,
      ], { env: { ...env, APPLE_SIGNING_IDENTITY: signingIdentity } });
      await runTauri('notarize-macos-artifacts', ['--tauri-target', tauriTarget]);
    } else {
      await runTauri('sign-updater-artifacts', ['--tauri-target', tauriTarget]);
    }
    await runTauri('collect-updater-artifacts', [
      '--environment', environment, '--platform-key', platform, '--ui-version', uiVersion, '--tauri-target', tauriTarget,
    ], { env });
    const output = join(cwd, 'dist/tauri/updates', platform);
    if (linux) {
      const files = await readdir(output);
      const appimageName = files.find((name) => name.endsWith('.AppImage'));
      if (!appimageName) throw new Error('[release] desktop finalizer produced no AppImage');
      const appimage = join(output, appimageName);
      const packages = files.filter((name) => /\.(deb|rpm)$/u.test(name)).flatMap((name) => ['--package', join(output, name)]);
      await runTauri('audit-linux-desktop-artifacts', ['--appimage', appimage, ...packages], { env });
      await runTauri('smoke-linux-appimage', ['--appimage', appimage], { env });
      await runTauri('smoke-linux-appimage-wayland', ['--appimage', appimage], { env });
    }
    await cp(output, dir, { recursive: true });
    return result;
  }

  if (id === 'desktop:validate') {
    const input = artifactDir('desktop:finalize-linux-x86_64');
    const deb = (await readdir(input)).find((name) => name.endsWith('.deb'));
    if (!deb) throw new Error('[release] desktop setup validation requires the finalized Debian package');
    const cli = resolveDesktopSetupCliSource({
      candidateChannel: environment, candidateCliVersion: out('cli:validate')?.version ?? admitted.desktopCliVersion ?? '',
    });
    // Anonymous GitHub reads share 60 requests an hour with every other job on the same runner address.
    await run(controlRoot, 'release-validation/validate-release', ['--suite', 'desktop-setup', '--platform', 'linux',
      '--source', cli.kind, '--ref', cli.ref, '--desktop-artifact', join(input, deb)], {
      cwd: controlRoot, env: { ...env, ...(githubReadToken && { GH_TOKEN: githubReadToken }) },
    });
    return result;
  }

  const credentials = await trusted();
  if (id === 'desktop:publish') {
    const updates = join(dir, 'updates');
    const publish = join(dir, 'publish');
    try {
      await mkdir(updates, { recursive: true });
      for (const target of targets.keys()) {
        // Only finalized payloads go into the manifest. The node identity stays in its own artifact.
        const source = artifactDir(`desktop:finalize-${target}`);
        await cp(source, join(updates, target), { recursive: true, filter: (path) => !path.endsWith('node-result.json') });
      }
      await run(controlRoot, 'tauri/prepare-publish-assets', [
        '--environment', environment, '--ui-version', uiVersion, '--version', version, '--repo', repository,
        '--artifacts-dir', updates, '--publish-dir', publish,
      ], credentials);
      await run(controlRoot, 'tauri/verify-updater-manifest', [
        '--environment', environment, '--latest-json', join(publish, 'latest.json'), '--artifacts-dir', updates,
      ], credentials);
      const title = `Happier UI Desktop v${version}`;
      await run(controlRoot, 'github/publish-release', [
        '--tag', tag, '--title', title, '--target-sha', sourceSha, '--rolling-tag', 'false',
        '--prerelease', String(dev), '--generate-notes', 'false', '--clobber', 'false',
        `--notes=${releaseMessage || (dev ? title : '')}`, '--assets-dir', join(publish, 'ui-desktop-v'),
      ], credentials);
    } finally {
      for (const path of [updates, publish]) {
        await rm(path, { recursive: true, force: true }).catch((error) => console.warn(`[release] desktop publication cleanup: ${error.message}`));
      }
    }
  } else if (id === 'desktop:promote') {
    if (dev) await resolveRollingPublishVersion({
      productId: 'ui-desktop', channel: normalizePublicReleaseChannel(environment), baseVersion: uiVersion,
      explicitVersion: version, allowExistingExactVersion: true, repoRoot: controlRoot, env: credentials.env,
    });
    await run(credentials.root, 'github/promote-rolling-release', [
      '--source-tag', tag, '--expected-product', 'ui-desktop', '--expected-version', version, '--rolling-tag', rollingTag,
      '--title', `Happier UI Desktop ${dev ? 'Dev' : 'Stable'}`, '--target-sha', sourceSha, '--prerelease', String(dev),
      `--notes=${releaseMessage}`, `--release-message=${releaseMessage}`, '--repo', repository,
      '--public-key', 'scripts/release/installers/happier-release.pub',
    ], credentials);
  } else {
    throw new Error(`[release] unsupported node ${id}`);
  }
  return { ...result, tag: id === 'desktop:promote' ? rollingTag : tag };
}
