import { releaseNodeVersion } from './release-graph.mjs';
import { normalizePipelineEnvAliases } from '../env/normalize-pipeline-env.mjs';
import { requireProductionAppKeys } from '../env/require-production-app-keys.mjs';
import { allowlistReleaseBuildEnv } from '../secrets/load-secrets.mjs';
import { readBoundStoreNotes } from './release-notes/project-release-notes.mjs';
import { requireGooglePlayCredential } from '../expo/google-play-publish.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizeMobileReleaseEnvironment, normalizeMobileReleaseProfile, resolveMobileNativeArtifactRelativePath } from '../expo/mobile-release-environments.mjs';
import { parseTestflightBuildRequest, readTestflightBuildRequest } from '../expo/testflight-build-request.mjs';
import { resolveTestflightDistributionConfig } from '../expo/testflight-distribution-config.mjs';

const platforms = ['android', 'ios'];
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));

export async function executeMobileNode(node, {
  admitted, out, dir, artifactDir, controlRoot, candidate, trusted, buildEnv, readAppKeys, run,
}) {
  const { id, platform } = node;
  const { environment, sourceSha, releaseNotesId } = admitted;
  const production = environment === 'production';
  const version = releaseNodeVersion(admitted, id);
  const result = { version, sourceSha };
  if (id === 'mobile:prepare-ota' || id === 'mobile:publish-ota') {
    const prepare = id === 'mobile:prepare-ota';
    const credentials = prepare ? { root: controlRoot, env: buildEnv } : await trusted();
    const { values, source } = prepare ? await readAppKeys() : {};
    const cwd = prepare ? await candidate() : credentials.root;
    for (const os of platforms) {
      await run(controlRoot, 'expo/ota-update', [
        '--phase', prepare ? 'prepare' : 'publish', '--environment', environment, '--platform', os,
        '--input-dir', join(prepare ? dir : artifactDir('mobile:prepare-ota'), os),
        prepare ? '--source-sha' : '--expected-source-sha', sourceSha,
        ...(prepare
          ? ['--release', ...(source ? ['--app-key-source', source] : [])]
          : [`--message=${admitted.expoReleaseMessage ?? admitted.releaseMessage ?? ''}`]),
      ], { ...credentials, cwd, env: { ...credentials.env, ...values, HAPPIER_RELEASE_SOURCE_CI_RESULT: 'success' } });
    }
    return result;
  }

  if (id.startsWith('mobile:build-')) {
    const credentials = await trusted();
    const { values, source } = await readAppKeys();
    const apk = id === 'mobile:build-apk';
    const { EXPO_TOKEN, SENTRY_AUTH_TOKEN } = credentials.env;
    // The local Keychain also holds publication keys. Native build scripts only
    // need Expo signing and Sentry upload credentials. gh uses the operator login for reads.
    const nativeEnv = admitted.entry === 'local'
      ? { ...allowlistReleaseBuildEnv(credentials.env), EXPO_TOKEN, SENTRY_AUTH_TOKEN, GH_REPO: admitted.repository }
      : credentials.env;
    const env = normalizePipelineEnvAliases({ ...nativeEnv, ...values });
    requireProductionAppKeys({ environment, env, release: true, source });
    const cwd = await candidate();
    const os = platform ?? 'android';
    const profile = normalizeMobileReleaseProfile(apk ? `${environment}-apk` : environment);
    const artifact = resolveMobileNativeArtifactRelativePath({
      environment: normalizeMobileReleaseEnvironment(environment), platform: os, appVersion: version, outDir: '', profile,
    });
    if (production && node.storeSubmit) {
      if (os === 'android') requireGooglePlayCredential(credentials.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON);
      const bundlePath = join(dir, 'store-release-notes.json');
      await run(controlRoot, 'release/release-notes/project-release-notes', [
        '--release-id', releaseNotesId, '--source-sha', sourceSha, '--component-version', `ui=${version}`,
        '--changelog', join(cwd, 'apps/ui/CHANGELOG.md'), '--out', bundlePath,
      ], { cwd, env: buildEnv });
      readBoundStoreNotes({ bundlePath, releaseId: releaseNotesId, sourceSha, appVersion: version, platform: os });
    }
    const output = join(dir, 'build.json');
    await run(controlRoot, 'expo/native-build', [
      '--platform', os, '--profile', profile, '--build-mode', 'local',
      '--out', output, '--artifact-out', join(dir, artifact),
      '--fingerprint-mode', environment === 'dev' ? 'if-changed' : 'always',
    ], { ...credentials, cwd, env });
    const metadata = await readJson(output);
    if (metadata.skipped === true) return { ...result, skipped: true };
    const storeBuild = os === 'ios' ? readTestflightBuildRequest({ buildJsonPath: output, env: buildEnv }) : undefined;
    return { ...result, artifact, ...(storeBuild && { storeBuild }) };
  }

  if (id === 'mobile:publish-apk') {
    const build = out('mobile:build-apk');
    if (build.skipped) return { ...result, skipped: true };
    const credentials = await trusted();
    const upstream = artifactDir('mobile:build-apk');
    await run(credentials.root, 'expo/publish-apk-release', [
      '--environment', environment, '--version', version, '--apk-path', join(upstream, build.artifact),
      '--build-json', join(upstream, 'build.json'), '--target-sha', sourceSha,
      `--release-message=${admitted.releaseMessage ?? ''}`,
    ], credentials);
    return result;
  }

  const os = platform ?? 'ios';
  const buildId = `mobile:build-${os}`;
  const build = out(buildId);
  if (build?.skipped || admitted.localIosBuild?.skipped) return { ...result, skipped: true };
  const credentials = await trusted();
  if (id === 'mobile:testflight') {
    const config = resolveTestflightDistributionConfig({
      environment: normalizeMobileReleaseEnvironment(environment), env: credentials.env,
    });
    if (!config.enabled) return { ...result, skipped: true };
    const storeBuild = admitted.localIosBuild ?? parseTestflightBuildRequest(build.storeBuild);
    await run(controlRoot, 'expo/testflight-distribute', [
      '--environment', environment, '--profile', environment,
      '--external-groups', config.externalGroups,
      '--eas-build-id', storeBuild.easBuildId, '--build-number', storeBuild.buildNumber, '--app-version', storeBuild.appVersion,
      '--submit-beta-review', config.submitBetaReview, '--wait-processing', String(config.waitProcessing),
      '--processing-timeout-seconds', String(config.processingTimeoutSeconds),
    ], { ...credentials, cwd: await candidate() });
    return { ...result, storeBuild };
  }

  const cwd = await candidate();
  const binding = production ? [
    '--release-notes-json', join(artifactDir(buildId), 'store-release-notes.json'), '--release-id', releaseNotesId,
    '--source-sha', sourceSha, '--app-version', version,
  ] : [];
  if (id === 'mobile:publish-app-store') {
    const storeBuild = parseTestflightBuildRequest(build.storeBuild);
    await run(controlRoot, 'expo/store-publish', [
      '--environment', environment, '--platform', 'ios', ...binding,
      '--eas-build-id', storeBuild.easBuildId, '--build-number', storeBuild.buildNumber,
    ], { ...credentials, cwd });
    return { ...result, storeBuild };
  }
  if (id !== `mobile:submit-${os}`) throw new Error(`[release] unsupported node ${id}`);
  const artifact = join(artifactDir(buildId), build.artifact);
  // Pass the exact file produced by the build. Store reconciliation uses its persisted identity.
  const { EXPO_TOKEN, APPLE_API_PRIVATE_KEY } = credentials.env;
  const submitEnv = admitted.entry === 'local' && os === 'ios'
    ? { ...allowlistReleaseBuildEnv(credentials.env), EXPO_TOKEN, APPLE_API_PRIVATE_KEY }
    : credentials.env;
  await run(controlRoot, 'expo/submit', [
    '--environment', environment, '--platform', os, '--path', artifact, '--wait', String(os === 'android'), ...binding,
  ], { ...credentials, cwd, env: submitEnv });
  return { ...result, ...(build.storeBuild && { storeBuild: build.storeBuild }) };
}
