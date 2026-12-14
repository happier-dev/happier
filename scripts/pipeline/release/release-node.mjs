import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createReleaseOutputRedactor } from '../lib/release-output-redaction.mjs';
import { allowlistReleaseBuildEnv } from '../secrets/load-secrets.mjs';
import { advanceIssueStage, snapshotOpenIssueNumbers } from '../github/reconcile-issue-stage.mjs';
import { main as bindCandidateSource, resolvePublishedCandidate } from './verify-release-candidate-identity.mjs';
import { inspectImmutableReleaseCandidate } from './lib/immutable-release-candidate.mjs';
import { formatPublicReleaseChannel, normalizePublicReleaseChannel } from './lib/public-release-rings.mjs';

export const nodeArtifact = (id) => `release-node-${id.replace(':', '-')}`;
const launcher = 'happier-service-launcher.exe';
const launcherPath = join('packages/cli-common/native/windows/bin/windows-x64', launcher);
const linuxPtyPath = 'dist/native/node-pty/linux-arm64/pty.node';

export async function runReleaseProcess(command, args, { cwd, env, secretValues = [], stdin = 'inherit' }) {
  const filter = secretValues.length > 0;
  const child = spawn(command, args, { cwd, env, stdio: [stdin, filter ? 'pipe' : 'inherit', filter ? 'pipe' : 'inherit'] });
  const streams = filter ? [
    pipeline(child.stdout, createReleaseOutputRedactor(secretValues), process.stdout, { end: false }),
    pipeline(child.stderr, createReleaseOutputRedactor(secretValues), process.stderr, { end: false }),
  ] : [];
  const [[code, signal]] = await Promise.all([once(child, 'close'), ...streams]);
  if (code !== 0) throw new Error(`[release] ${basename(command)} failed with ${signal ?? `exit ${code}`}`);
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
    ? ['darwin-arm64', 'darwin-x64'].map((target) => stageFiles(join(artifactDir(dep), target), assets, (name) => !name.endsWith('.notary-log.json')))
    : [stageFiles(artifactDir(dep), assets, (name) => name.endsWith('.tar.gz'))]));
}

export function createReleaseNodeExecutor({ controlRoot, candidateRoot, trustedRoot, env, secrets, artifactDir }) {
  const candidate = () => candidateRoot(allowlistReleaseBuildEnv(env));
  const nodeScript = (root, script, args, environment, secretValues) => runReleaseProcess(process.execPath, [join(root, script), ...args], {
    cwd: root, env: environment, secretValues,
  });
  const script = (root, name, args, environment, secretValues) => nodeScript(root, `scripts/pipeline/release/${name}.mjs`, args, environment, secretValues);
  const depsDirectory = (id) => artifactDir(id);
  const buildAndStageCliTargets = async (nodes, { admitted, env: nodeEnv = env }) => {
    const { cliVersion: version, sourceSha, environment } = admitted;
    const channel = formatPublicReleaseChannel(normalizePublicReleaseChannel(environment));
    const buildEnv = allowlistReleaseBuildEnv(nodeEnv);
    const root = await candidate();
    const targets = nodes.map(({ target }) => target);
    if (targets.includes('windows-x64')) await stageFile(join(depsDirectory('shared:windows-launcher'), launcher), join(root, launcherPath));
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
  const execute = async (node, { admitted, env: nodeEnv = env }) => {
    if (node.target) return buildCliTargets([node], { admitted, env: nodeEnv });
    const { cliVersion: version, baseVersion, sourceSha, repository, environment } = admitted;
    const channel = formatPublicReleaseChannel(normalizePublicReleaseChannel(environment));
    const dir = artifactDir(node.id);
    await mkdir(dir, { recursive: true });
    const buildEnv = allowlistReleaseBuildEnv(nodeEnv);
    const trusted = async () => ({ ...await secrets(), root: await trustedRoot() });
    const { id } = node;
    let result = { version, sourceSha };
    if (id === 'shared:windows-launcher') {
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
    } else if (id === 'cli:sign-darwin') {
      const credentials = await trusted();
      const input = join(dir, 'unsigned');
      await Promise.all(node.deps.map((dep) => stageFiles(depsDirectory(dep), input, (name) => name.endsWith('.tar.gz'))));
      await nodeScript(credentials.root, 'scripts/pipeline/run.mjs', [
        'release-sign-darwin', '--secrets-source', 'env', '--deploy-environment', environment,
        '--product', 'cli', '--version', version, '--in', input, '--out', dir,
        ...(env.RELEASE_SIGNING_IDENTITY ? ['--identity', env.RELEASE_SIGNING_IDENTITY] : []),
      ], credentials.env, credentials.secretValues);
    } else if (id === 'cli:publish' || id === 'cli:promote') {
      const credentials = await trusted();
      const args = ['--channel', channel, '--allow-stable', String(environment === 'production'), '--version', version,
        '--base-version', baseVersion, '--authorized-sha', sourceSha, `--release-message=${admitted.releaseMessage ?? ''}`,
        '--run-contracts', 'false', '--check-installers', 'true'];
      if (id === 'cli:publish') {
        const assets = join(credentials.root, 'dist/release-assets/cli');
        await stageCliPublicationAssets(node.deps, depsDirectory, assets);
        args.push('--phase', 'publish-immutable', '--prepared-artifacts');
      } else {
        args.push('--phase', 'promote-rolling');
      }
      await script(credentials.root, 'publish-cli-binaries', args, {
        ...credentials.env, HAPPIER_RELEASE_SOURCE_CONTRACTS_RESULT: admitted.sourceContractsResult,
      }, credentials.secretValues);
      result = { ...result, tag: `cli-v${version}` };
    } else if (id === 'cli:verify') {
      const credentials = await trusted();
      result = await resolvePublishedCandidate({ product: 'cli', repository, channel, version, sourceSha }, credentials.env);
      if (!result) throw new Error('[release] CLI immutable candidate is missing');
      const downloaded = await mkdtemp(join(dir, 'verify-'));
      try {
        await nodeScript(controlRoot, 'scripts/pipeline/github/download-release-assets.mjs', [
          '--repository', repository, '--tag', result.tag, '--directory', downloaded,
        ], { ...buildEnv, GH_TOKEN: credentials.env.GH_TOKEN }, credentials.secretValues);
        await bindCandidateSource([
          '--repository', repository, '--channel', channel, '--candidate-cli-version', version,
          '--candidate-source-sha', sourceSha,
        ], credentials.env);
        const { checksumsName } = await inspectImmutableReleaseCandidate({
          directory: downloaded, sourceTag: result.tag, expectedProduct: 'cli', expectedVersion: version,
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
      if (id === 'issues:snapshot') {
        const stages = admitted.sourceBranch === 'dev' ? ['stage:source', 'stage:dev', 'stage:preview'] : ['stage:preview'];
        const issues = await Promise.all(stages.map(async (fromStage) => [fromStage, await snapshotOpenIssueNumbers({
          repository, fromStage, token, candidateSha: sourceSha,
        })]));
        await writeFile(join(dir, 'issues.json'), JSON.stringify(Object.fromEntries(issues)));
      } else {
        for (const [fromStage, issueNumbers] of Object.entries(JSON.parse(await readFile(join(depsDirectory('issues:snapshot'), 'issues.json'), 'utf8')))) {
          await advanceIssueStage({ repository, issueNumbers, fromStage, toStage: 'stage:stable', token });
        }
      }
    } else if (id === 'terminal:main' || id === 'terminal:latest') {
      const credentials = await secrets();
      if (id === 'terminal:main') {
        const source = admitted.profile === 'hotfix' ? sourceSha : admitted.sourceBranch;
        const reset = admitted.dispatch?.mode.endsWith('_reset') === true;
        await nodeScript(controlRoot, 'scripts/pipeline/github/promote-branch.mjs', ['--source', source, '--source-sha', sourceSha, '--target', 'main',
          '--mode', reset ? 'reset' : 'fast_forward', '--allow-reset', String(reset), '--confirm', `${reset ? 'reset' : 'promote'} main from ${source}`], credentials.env, credentials.secretValues);
      } else {
        await nodeScript(controlRoot, 'scripts/pipeline/github/promote-release-latest.mjs', [], { ...credentials.env, CLI_VERSION: version }, credentials.secretValues);
      }
    } else {
      throw new Error(`[release] unsupported node ${id}`);
    }
    await writeFile(join(dir, 'node-result.json'), JSON.stringify(result));
    return result;
  };
  return { execute, buildCliTargets };
}
