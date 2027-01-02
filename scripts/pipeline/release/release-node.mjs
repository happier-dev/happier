import { executeDockerNode, executeDeployRef, publishHomebrew, verifyServerDeployment } from './release-deploy-node.mjs';
import { executeDesktopNode } from './release-desktop-node.mjs';
import { executeMobileNode } from './release-mobile-node.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { mintReleaseAppToken } from '../github/mint-release-app-token.mjs';
import { createReleaseOutputRedactor } from '../lib/release-output-redaction.mjs';
import { resolveWindowsCommandInvocation } from '../lib/windows/resolveWindowsCommandInvocation.mjs';
import { allowlistReleaseBuildEnv } from '../secrets/load-secrets.mjs';
import { advanceIssueStage, snapshotOpenIssueNumbers } from '../github/reconcile-issue-stage.mjs';
import { resolveAuthorizedReleaseSource } from '../github/resolve-authorized-release-source.mjs';
import { resolvePublishedCandidate } from './verify-release-candidate-identity.mjs';
import { readAuthorizedServerBaseVersion } from './publishing/authorized-server-version.mjs';
import { releaseNodeVersion, RELEASE_PRODUCT_MANIFESTS } from './release-graph.mjs';
import { inspectImmutableReleaseCandidate, resolveImmutableCandidateIdentity } from './lib/immutable-release-candidate.mjs';
import { formatPublicReleaseChannel, getPublicReleaseRingEntry, normalizePublicReleaseChannel, resolveEmbeddedPolicyForChannel, resolveUiWebBuildEnvForChannel } from './lib/public-release-rings.mjs';
import { UI_WEB_SOURCEMAPS_ARCHIVE, UI_WEB_SOURCEMAPS_DIR } from './lib/ui-web-sourcemaps.mjs';

function rollingProductsForVerification(node, out, admitted) {
  return [...new Set([...Object.keys(admitted.resumeRollingComplete ?? {})
    .filter((product) => admitted.resumeRollingComplete[product] === true), ...node.deps.filter((id) => out(id) && !out(id).skipped)
    .map((id) => id === 'mobile:publish-apk' ? 'ui-mobile' : id === 'desktop:promote' ? 'ui-desktop' : id.split(':')[0])])];
}

export const nodeArtifact = (id) => `release-node-${id.replace(':', '-')}`;
const launcher = 'happier-service-launcher.exe';
const launcherPath = join('packages/cli-common/native/windows/bin/windows-x64', launcher);
const darwinTargets = ['darwin-arm64', 'darwin-x64'];
const isArchive = (name) => name.endsWith('.tar.gz');
const productPublishers = { cli: 'publish-cli-binaries', stack: 'publish-hstack-binaries', server: 'publish-server-runtime', 'ui-web': 'publish-ui-web' };
const releaseNotesAssetsRepository = 'happier-dev/happier-assets';
const linuxPtyPath = 'dist/native/node-pty/linux-arm64/pty.node';

export async function runReleaseProcess(command, args, { cwd, env, secretValues = [], stdin = 'inherit' }) {
  const filter = secretValues.length > 0;
  const invocation = resolveWindowsCommandInvocation({ command, args, env });
  const child = spawn(invocation.command, invocation.args, {
    cwd, env, windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    stdio: [stdin, filter ? 'pipe' : 'inherit', filter ? 'pipe' : 'inherit'],
  });
  const streams = filter ? [
    pipeline(child.stdout, createReleaseOutputRedactor(secretValues), process.stdout, { end: false }),
    pipeline(child.stderr, createReleaseOutputRedactor(secretValues), process.stderr, { end: false }),
  ] : [];
  const [[code, signal]] = await Promise.all([once(child, 'close'), ...streams]);
  if (code !== 0) {
    throw Object.assign(new Error(`[release] ${basename(command)} failed with ${signal ?? `exit ${code}`}`), { exitCode: code });
  }
}

async function stageFile(source, target) {
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target);
}

async function stageFiles(source, target, predicate) {
  await mkdir(target, { recursive: true });
  await Promise.all((await readdir(source)).filter(predicate).map((name) => copyFile(join(source, name), join(target, name))));
}

export async function stageCliPublicationAssets(deps, artifactDir, assets) {
  await Promise.all(deps.flatMap((dep) => dep === 'cli:sign-darwin'
    ? darwinTargets.map((target) => stageFiles(join(artifactDir(dep), target), assets, (name) => !name.endsWith('.notary-log.json')))
    : [stageFiles(artifactDir(dep), assets, (name) => name.endsWith('.tar.gz'))]));
}

export function createReleaseNodeExecutor({
  controlRoot, candidateRoot, trustedRoot, env, secrets, artifactDir, readAppKeys = () => ({}),
}) {
  const sharedCandidate = (options) => candidateRoot(allowlistReleaseBuildEnv(env), options);
  const nodeScript = (root, script, args, environment, secretValues, cwd = root) =>
    runReleaseProcess(process.execPath, [join(root, script), ...args], { cwd, env: environment, secretValues });
  const run = (root, name, args, { cwd, env, secretValues }) =>
    nodeScript(root, `scripts/pipeline/${name}.mjs`, args, env, secretValues, cwd);
  const script = (root, name, args, environment, secretValues) => nodeScript(root, `scripts/pipeline/release/${name}.mjs`, args, environment, secretValues);
  const depsDirectory = (id) => artifactDir(id);
  let candidateLauncher;
  const stageLauncher = (root) => {
    if (candidateLauncher?.root !== root) {
      candidateLauncher = { root, copy: stageFile(join(depsDirectory('shared:windows-launcher'), launcher), join(root, launcherPath)) };
    }
    return candidateLauncher.copy;
  };
  const buildAndStageCliTargets = async (nodes, { admitted, env: nodeEnv = env, candidate = sharedCandidate }) => {
    const { sourceSha, environment } = admitted;
    const version = releaseNodeVersion(admitted, nodes[0].id);
    const channel = formatPublicReleaseChannel(normalizePublicReleaseChannel(environment));
    const buildEnv = allowlistReleaseBuildEnv(nodeEnv);
    const root = await candidate();
    const targets = nodes.map(({ target }) => target);
    if (targets.includes('windows-x64')) await stageLauncher(root);
    if (targets.includes('linux-arm64')) await stageFile(join(depsDirectory('cli:linux-arm64-pty'), 'pty.node'), join(root, linuxPtyPath));
    await script(root, 'build-cli-binaries', ['--channel', channel, '--version', version, '--targets', targets.join(',')], {
      ...buildEnv,
      HAPPIER_EMBEDDED_POLICY_ENV: environment === 'production' ? 'production' : 'preview',
    });
    const result = { version, sourceSha };
    await Promise.all(nodes.map(async ({ id, target }) => {
      const dir = artifactDir(id);
      await stageFiles(join(root, 'dist/release-assets/cli'), dir, (name) => name.endsWith(`-${target}.tar.gz`));
      await writeFile(join(dir, 'node-result.json'), JSON.stringify(result));
    }));
    return result;
  };
  // The candidate's CLI output remains shared until each build has staged its archives.
  let cliBuildTail = Promise.resolve();
  const buildCliTargets = (nodes, options) => {
    const build = () => buildAndStageCliTargets(nodes, options);
    // A failed build still releases the candidate for the next ready target.
    cliBuildTail = cliBuildTail.then(build, build);
    return cliBuildTail;
  };
  let desktopTail = Promise.resolve();
  let androidBuildTail = Promise.resolve();
  const execute = async (node, { admitted, env: nodeEnv = env, out = () => undefined, candidate = sharedCandidate }) => {
    if (node.target) return buildCliTargets([node], { admitted, env: nodeEnv, candidate });
    const { sourceSha, repository, environment } = admitted;
    const ring = normalizePublicReleaseChannel(environment);
    const channel = formatPublicReleaseChannel(ring);
    const [product, phase] = node.id.split(':');
    const version = releaseNodeVersion(admitted, node.id);
    const baseVersion = admitted.baseVersions?.[product];
    const assetsPath = `dist/release-assets/${product}`;
    const allowStable = String(environment === 'production');
    const policyEnv = { HAPPIER_EMBEDDED_POLICY_ENV: resolveEmbeddedPolicyForChannel(ring) };
    const sourceEvidence = {
      HAPPIER_RELEASE_SOURCE_CONTRACTS_RESULT: admitted.sourceContractsResult,
      HAPPIER_RELEASE_TRUST_ROOTS_RESULT: admitted.trustRootsResult,
    };
    const dir = artifactDir(node.id);
    await mkdir(dir, { recursive: true });
    const buildEnv = allowlistReleaseBuildEnv(nodeEnv);
    const trusted = async () => {
      const root = await trustedRoot(node.id);
      return { ...await secrets(), root };
    };
    const { id } = node;
    let result = { ...(version && { version }), sourceSha };
    if (id.startsWith('mobile:')) {
      const executeMobile = () => executeMobileNode(node, { admitted, out, dir, artifactDir, controlRoot,
        candidate, trusted, buildEnv, readAppKeys, run });
      if (node.placement === 'mobile-android') {
        // Gradle may install a missing NDK into the same SDK during both APK and AAB builds.
        androidBuildTail = androidBuildTail.then(executeMobile, executeMobile);
        result = await androidBuildTail;
      } else {
        result = await executeMobile();
      }
    } else if (id.startsWith('desktop:')) {
      const build = () => executeDesktopNode(node, { admitted, out, dir, artifactDir, controlRoot,
        candidate,
        trusted, buildEnv, githubReadToken: nodeEnv.GH_TOKEN, readAppKeys, run, runProcess: runReleaseProcess });
      // Tauri targets share generated frontend and sidecar paths in each desktop tree.
      desktopTail = desktopTail.then(build, build);
      result = await desktopTail;
    } else if (node.placement === 'docker') {
      result = await executeDockerNode(node, {
        admitted, channel, dir, candidate,
        run: (name, args, options) => run(controlRoot, name, args, options), credentials: await secrets(),
      });
    } else if (id.startsWith('deploy:ref-')) {
      await executeDeployRef(phase.slice('ref-'.length), {
        admitted, run: (name, args, options) => run(controlRoot, name, args, options), credentials: await secrets(),
      });
    } else if (id === 'deploy:verify-server') {
      result = await verifyServerDeployment({ sourceSha, env: nodeEnv });
    } else if (id === 'homebrew:publish') {
      result = await publishHomebrew({
        admitted, dir, run: (name, args, options) => run(controlRoot, name, args, options), credentials: await secrets(),
      });
    } else if (id === 'shared:windows-launcher') {
      const root = await candidate();
      await script(controlRoot, 'build-windows-service-launcher', ['--source-tree', root, '--out', join(root, launcherPath)], buildEnv);
      await runReleaseProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'packages/cli-common/native/windows/service-launcher.test.ps1')], { cwd: root, env: buildEnv });
      await copyFile(join(root, launcherPath), join(dir, launcher));
    } else if (id === 'cli:linux-arm64-pty') {
      if (process.platform !== 'linux' || process.arch !== 'arm64') throw new Error('[release] a Linux ARM64 runner is required');
      const root = await candidate();
      const require = createRequire(join(root, 'apps/cli/package.json'));
      require('node-pty');
      await copyFile(join(dirname(require.resolve('node-pty/package.json')), 'build/Release/pty.node'), join(dir, 'pty.node'));
    } else if (id === 'release-notes:build') {
      const root = await candidate();
      await runReleaseProcess('corepack', ['yarn', '--cwd', 'apps/ui', 'tsx', 'sources/scripts/parseReleaseNotes.ts'], { cwd: root, env: buildEnv });
      await run(root, 'release/release-notes/build-release-notes-assets', ['--out-dir', join(dir, 'assets')], { env: buildEnv });
    } else if (id === 'release-notes:publish') {
      const credentials = await secrets();
      const { token } = await mintReleaseAppToken(releaseNotesAssetsRepository, credentials.env, 'write', { actions: null });
      await run(controlRoot, 'release/release-notes/publish-release-notes-assets', [
        '--in-dir', join(depsDirectory('release-notes:build'), 'assets'), '--repo', releaseNotesAssetsRepository, '--tag', 'release-notes',
      ], { env: { ...buildEnv, GH_TOKEN: token }, secretValues: [...credentials.secretValues, token] });
    } else if (phase === 'build') {
      const root = await candidate();
      const buildArgs = ['--channel', channel, '--version', version];
      const buildPolicy = { ...buildEnv, ...policyEnv };
      if (product === 'stack') {
        await stageLauncher(root);
        await script(root, 'build-hstack-binaries', buildArgs, buildPolicy);
      } else if (product === 'server') {
        const authorizedBaseVersion = await readAuthorizedServerBaseVersion(root);
        await script(root, productPublishers.server, [...buildArgs, '--phase', 'build-candidate', '--base-version', authorizedBaseVersion,
          '--authorized-sha', sourceSha, '--allow-stable', allowStable, '--run-contracts', 'auto', '--check-installers', 'true',
          '--candidate-dir', assetsPath], buildPolicy);
      } else if (product === 'ui-web') {
        const webEnv = { ...buildPolicy, ...resolveUiWebBuildEnvForChannel(ring, {}),
          EXPO_APP_SCHEME: getPublicReleaseRingEntry(ring).appScheme, EXPO_PUBLIC_SENTRY_RELEASE: version };
        await runReleaseProcess('corepack', ['yarn', '--cwd', 'apps/ui', 'tsx', 'sources/scripts/parseReleaseNotes.ts'], { cwd: root, env: webEnv });
        await script(root, 'build-ui-web-bundle', ['--source-maps', ...buildArgs], webEnv);
      }
      await stageFiles(join(root, assetsPath), dir, isArchive);
    } else if (phase === 'sign-darwin') {
      const credentials = await trusted();
      const input = join(dir, 'unsigned');
      await Promise.all(node.deps.map((dep) => stageFiles(depsDirectory(dep), input, isArchive)));
      await nodeScript(credentials.root, 'scripts/pipeline/run.mjs', [
        'release-sign-darwin', '--secrets-source', 'env', '--deploy-environment', environment,
        '--product', product === 'stack' ? 'hstack' : product, '--version', version, '--in', input, '--out', dir,
        ...(env.RELEASE_SIGNING_IDENTITY ? ['--identity', env.RELEASE_SIGNING_IDENTITY] : []),
      ], credentials.env, credentials.secretValues);
    } else if (phase === 'publish' || phase === 'promote') {
      const credentials = await trusted();
      const checkInstallers = product !== 'server' && (product !== 'ui-web' || phase === 'publish');
      const args = ['--channel', channel, '--allow-stable', allowStable, '--version', version,
        '--base-version', baseVersion, '--authorized-sha', sourceSha, `--release-message=${admitted.releaseMessage ?? ''}`,
        '--run-contracts', 'false', '--check-installers', String(checkInstallers)];
      if (phase === 'publish') {
        const assets = join(credentials.root, assetsPath);
        if (product === 'cli') {
          await stageCliPublicationAssets(node.deps.filter((id) => id.startsWith('cli:')), depsDirectory, assets);
        } else {
          const build = depsDirectory(`${product}:build`);
          await stageFiles(build, assets, (name) => isArchive(name)
            && (product === 'ui-web' ? name !== UI_WEB_SOURCEMAPS_ARCHIVE : !name.includes('-darwin-')));
          if (product !== 'ui-web') {
            const signed = depsDirectory(`${product}:sign-darwin`);
            await Promise.all(darwinTargets.map((target) => stageFiles(join(signed, target), assets, (name) => !name.endsWith('.notary-log.json'))));
          } else if (credentials.env.SENTRY_AUTH_TOKEN) {
            const extractDir = join(dir, 'sourcemaps');
            try {
              await script(credentials.root, 'node-archive', [
                '--extract-archive-path', join(build, UI_WEB_SOURCEMAPS_ARCHIVE), '--extract-dir', extractDir,
              ], buildEnv);
              // The isolated install has the pinned uploader. Pass its project
              // identity directly so it never needs to start Expo configuration.
              const { SENTRY_PROJECT_CONFIG: project } = createRequire(import.meta.url)(join(credentials.root, 'apps/ui/appProjectConfig.cjs'));
              await nodeScript(credentials.root, 'scripts/pipeline/expo/sentry-upload-sourcemaps.mjs', [
                '--ui-dir', join(credentials.root, 'apps/ui'), '--dist-dir', join(extractDir, UI_WEB_SOURCEMAPS_DIR),
              ], {
                ...buildEnv, SENTRY_AUTH_TOKEN: credentials.env.SENTRY_AUTH_TOKEN, SENTRY_RELEASE: version,
                SENTRY_ORG: project.organization, SENTRY_PROJECT: project.project, SENTRY_URL: project.url,
              }, credentials.secretValues);
            } catch (error) {
              console.warn(`[release] web source maps could not be uploaded: ${error.message}`);
            } finally {
              await rm(extractDir, { recursive: true, force: true }).catch((error) => console.warn(`[release] source-map cleanup: ${error.message}`));
            }
          }
        }
        args.push('--phase', product === 'server' ? 'finalize-candidate' : 'publish-immutable', '--prepared-artifacts');
        if (product === 'server') args.push('--publish-rolling', 'false');
      } else {
        args.push('--phase', 'promote-rolling');
      }
      const publish = () => script(credentials.root, productPublishers[product], args, {
        ...credentials.env, ...policyEnv, ...sourceEvidence,
      }, credentials.secretValues);
      try {
        await publish();
      } catch (error) {
        if (id !== 'server:promote' || error.exitCode !== 75 || admitted.serverPromotionRetry) throw error;
        if (admitted.entry === 'node') {
          result.retryFreshRunner = true;
        } else {
          console.warn('[release] retrying server rolling promotion after transient upload connectivity failure');
          await publish();
        }
      }
      result.tag = resolveImmutableCandidateIdentity({ product, version }).sourceTag;
    } else if (id === 'terminal:verify') {
      const readEnv = { ...buildEnv, GH_TOKEN: env.GH_TOKEN || env.GITHUB_TOKEN };
      const products = rollingProductsForVerification(node, out, admitted);
      for (const product of products) {
        const tag = `${product}-${channel}`;
        const { sha } = await resolveAuthorizedReleaseSource({
          repoRoot: controlRoot, remoteUrl: 'origin', sourceRef: `refs/tags/${tag}`,
        });
        if (sha !== sourceSha) throw new Error(`[release] ${tag} tag does not match ${sourceSha}`);
        const { target_commitish: target } = JSON.parse(execFileSync('gh', ['api',
          `repos/${repository}/releases/tags/${tag}`], { env: readEnv, encoding: 'utf8' }));
        if (target !== sourceSha) throw new Error(`[release] ${tag} release target does not match ${sourceSha}`);
      }
    } else if (phase === 'verify') {
      const credentials = await trusted();
      result = await resolvePublishedCandidate({ product, repository, channel, version, sourceSha }, credentials.env);
      if (!result) throw new Error(`[release] ${product} immutable candidate is missing`);
      const downloaded = await mkdtemp(join(dir, 'verify-'));
      try {
        await nodeScript(controlRoot, 'scripts/pipeline/github/download-release-assets.mjs', [
          '--repository', repository, '--tag', result.tag, '--directory', downloaded,
        ], { ...buildEnv, GH_TOKEN: credentials.env.GH_TOKEN }, credentials.secretValues);
        const { checksumsName } = await inspectImmutableReleaseCandidate({
          directory: downloaded, sourceTag: result.tag, expectedProduct: product, expectedVersion: version,
        });
        await script(credentials.root, 'verify-artifacts', [
          '--artifacts-dir', downloaded, '--checksums', join(downloaded, checksumsName),
          '--public-key', join(controlRoot, 'scripts/release/installers/happier-release.pub'), '--skip-smoke',
        ], buildEnv);
      } finally {
        await rm(downloaded, { recursive: true, force: true }).catch((error) => console.warn(`[release] verification cleanup: ${error.message}`));
      }
    } else if (id === 'issues:snapshot' || id === 'terminal:issues') {
      const token = env.GH_TOKEN;
      if (!token) throw new Error('[release] the hosted issue-label identity is required');
      try {
        if (id === 'issues:snapshot') {
          const stages = environment === 'dev' ? ['stage:source']
            : admitted.sourceBranch === 'dev'
              ? ['stage:source', 'stage:dev', 'stage:preview'] : ['stage:preview'];
          const issues = await Promise.all(stages.map(async (fromStage) => [fromStage, await snapshotOpenIssueNumbers({
            repository, fromStage, token, candidateSha: sourceSha,
          })]));
          await writeFile(join(dir, 'issues.json'), JSON.stringify(Object.fromEntries(issues)));
        } else if (!out('issues:snapshot')?.skipped) {
          for (const [fromStage, issueNumbers] of Object.entries(JSON.parse(await readFile(join(depsDirectory('issues:snapshot'), 'issues.json'), 'utf8')))) {
            await advanceIssueStage({ repository, issueNumbers, fromStage, toStage: environment === 'dev' ? 'stage:dev' : 'stage:stable', token });
          }
        }
      } catch (error) {
        console.warn(`[release] ${id}: ${error.message}`);
        result.skipped = true;
      }
    } else if (id === 'terminal:main' || id === 'terminal:latest' || id === 'terminal:sync-dev') {
      const credentials = await secrets();
      if (id === 'terminal:latest') {
        const versions = Object.fromEntries(Object.keys(RELEASE_PRODUCT_MANIFESTS).map((product) => [
          `${product.toUpperCase().replace('-', '_')}_VERSION`,
          admitted.latestVersions?.[product] ?? out(`${product}:validate`)?.version,
        ]));
        await nodeScript(controlRoot, 'scripts/pipeline/github/promote-release-latest.mjs', [], { ...credentials.env, ...versions }, credentials.secretValues);
      } else {
        const token = admitted.entry === 'node' ? credentials.env.GH_TOKEN
          : (await mintReleaseAppToken(repository, credentials.env, 'write', { actions: null, workflows: 'write' })).token;
        const sync = id === 'terminal:sync-dev';
        const source = sync ? 'main' : admitted.profile === 'hotfix' ? sourceSha : admitted.sourceBranch;
        const target = sync ? 'dev' : 'main';
        const reset = !sync && (admitted.resetMain ?? admitted.dispatch?.mode.endsWith('_reset')) === true;
        await nodeScript(controlRoot, 'scripts/pipeline/github/promote-branch.mjs', ['--source', source, '--source-sha', sourceSha, '--target', target,
          '--mode', reset ? 'reset' : 'fast_forward', '--allow-reset', String(reset), '--confirm', `${reset ? 'reset' : 'promote'} ${target} from ${source}`,
          ...(sync ? ['--preserve-target-descendant'] : []),
        ], { ...credentials.env, GH_TOKEN: token }, [...credentials.secretValues, token]);
      }
    } else {
      throw new Error(`[release] unsupported node ${id}`);
    }
    await writeFile(join(dir, 'node-result.json'), JSON.stringify(result));
    return result;
  };
  return { execute, buildCliTargets };
}
