import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { buildSshWorkerArgs, posixQuote, powershellNativeArgument, resolveRemoteStackStatePaths, wrapRemoteScript } from './remote_commands.mjs';
import { resolveDevTargetSshConfigFile } from './mutagen_runtime.mjs';
import { buildDevTargetControlLaunch, runDevTargetControlProcess } from './sync_project.mjs';
import { defaultSpawnProcess } from './executor.mjs';
import { runDevTargetSshProcess } from './ssh_transport.mjs';
import { transferRuntimeFile } from './runtime_artifact_transfer.mjs';
import { createSourceRevisionArchive } from './source_revision_archive_transport.mjs';
import { parseSourceReloadRefusalLine, sourceReloadRefusalPrefix } from '../../runtime/shared/source_reload_refusal.mjs';
import { redactFailureDiagnostic } from '../proc/proc.mjs';

/** The native SSH worker can reach this bootstrap without loading the replica. */
async function prepareControlArchive({ archivePath, toolingRoot, mirrorRoot, stackBaseDir, revision, expectedIdentity, publisherCommand, refusalPrefix }, extractRevision) {
  const { rm } = await import('node:fs/promises');
  const { join, relative } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const released = new Promise(resolve => process.stdin.once('end', resolve));
  process.stdin.resume();
  const pins = [];
  let releaseRevisionInstallPins;
  try {
    await extractRevision({ repoDir: mirrorRoot, revision, outputDir: toolingRoot, archivePath });
    await rm(archivePath, { force: true });
    const fromTooling = path => import(pathToFileURL(join(toolingRoot, path)).href);
    const { readWorkspacePackages } = await fromTooling('packages/cli-common/sourceRuntimeEntries.mjs');
    const installOwner = await fromTooling('apps/stack/scripts/build/source_revision_install.mjs');
    releaseRevisionInstallPins = installOwner.releaseRevisionInstallPins;
    const workspaceDirs = [...(await readWorkspacePackages(toolingRoot)).values()]
      .map(workspace => relative(toolingRoot, workspace.root)).filter(Boolean);
    let install;
    try {
      if (expectedIdentity !== undefined) {
        const { inspectDependencyInputs } = await fromTooling('apps/stack/scripts/utils/proc/dependency_refresh.mjs');
        const { installIdentity } = await inspectDependencyInputs({ installDir: toolingRoot });
        if (installIdentity !== expectedIdentity) {
          throw Object.assign(new Error(`[source-tooling] expected dependency identity ${expectedIdentity}, found ${installIdentity}`),
            { code: installOwner.REVISION_DEPENDENCIES_MISMATCH_CODE, dependencyIdentity: installIdentity });
        }
      }
      install = await installOwner.prepareRevisionInstall({ repoDir: mirrorRoot, baseDir: toolingRoot,
        treesRoot: installOwner.sourceRevisionTreesRoot(stackBaseDir), workspaceDirs,
        snapshotOnly: expectedIdentity === undefined, pins });
    } catch (error) {
      if (error.code === installOwner.REVISION_DEPENDENCIES_MISMATCH_CODE) {
        process.stderr.write(refusalPrefix + JSON.stringify({ code: error.code,
          entryGraph: 'stack-launcher', phase: 'preparing', dependencyIdentity: error.dependencyIdentity,
          ...(expectedIdentity === undefined ? { reason: 'tooling_dependencies_unavailable', retryable: true,
            nextAction: `${publisherCommand} --dependency-identity=${error.dependencyIdentity}` }
            : { reason: 'tooling_dependency_identity_mismatch' }) }) + '\n');
      }
      throw error;
    }
    if (expectedIdentity === undefined) {
      await installOwner.mountRevisionWorkspaceDependencies({ sourceDir: install.dir, captureDir: toolingRoot,
        workspaceDirs, workspaceLinks: await installOwner.readRevisionInstallWorkspaceLinks(install.dir), capturedOnly: true });
      const { writeEmbeddedFeaturePolicies } = await fromTooling('packages/protocol/scripts/generate-embedded-feature-policies.mjs');
      await writeEmbeddedFeaturePolicies({ repoRoot: toolingRoot,
        env: { ...process.env, HAPPIER_REQUIRE_FEATURE_POLICY: '1' } });
    }
    process.stdout.write(`HSTACK_STACK_CONTROL_READY=${JSON.stringify(install.dir)}\n`);
    await released;
  } finally {
    await releaseRevisionInstallPins?.(pins);
    await rm(toolingRoot, { recursive: true, force: true }).catch(error =>
      console.error(`[source-tooling] control cleanup failed (${error.code ?? error.name})`));
  }
}

function nativeNodeCommand(target, source) {
  const windows = target.platform === 'windows';
  const quote = windows ? powershellNativeArgument : posixQuote;
  return wrapRemoteScript(target,
    windows ? `$env:NODE_OPTIONS = ''; node --input-type=module -e ${quote(source)}; exit $LASTEXITCODE`
      : `exec env -u NODE_OPTIONS node --input-type=module -e ${quote(source)}`);
}

async function startControlArchiveWorker({ input, target, env, signal, spawnProcess }) {
  const ready = Promise.withResolvers();
  let child;
  let refusal;
  let diagnostic = '';
  let published = false;
  const abandon = () => {
    child?.stdin.end();
    ready.reject(signal.reason);
  };
  signal?.throwIfAborted();
  const completion = runDevTargetSshProcess(input, ({ command, args }) => {
    child = spawnProcess({ label: `source-tooling:${target.name}`, ...buildDevTargetControlLaunch({ command, args }),
      env, lifetimeStdin: true, silent: true, onLine: ({ stream, line }) => {
        if (stream === 'stdout' && line.startsWith('HSTACK_STACK_CONTROL_READY=')) {
          try {
            const dependencyRootDir = JSON.parse(line.slice('HSTACK_STACK_CONTROL_READY='.length));
            published = true;
            ready.resolve(dependencyRootDir);
          } catch (error) {
            ready.reject(error);
          }
        }
        if (stream === 'stderr') {
          refusal ??= parseSourceReloadRefusalLine(line, env);
          diagnostic = line.trim() ? redactFailureDiagnostic(line, env) : diagnostic;
        }
      } });
    child.stdin.on('error', () => {});
    return child.completion;
  });
  signal?.addEventListener('abort', abandon, { once: true });
  const close = async () => {
    signal?.removeEventListener('abort', abandon);
    child?.stdin.end();
    try {
      const result = await completion;
      if (published && result.code !== 0) throw new Error(diagnostic || `exit ${result.code ?? result.signal}`);
    } catch (error) { console.error(`[source-tooling] ${target.name} control teardown failed: ${error.message}`); }
  };
  try {
    const dependencyRootDir = await Promise.race([ready.promise, completion.then(result => {
      throw Object.assign(new Error(`[source-tooling] ${target.name} committed Stack tooling failed (${result.code ?? result.signal}): ${refusal?.dependencyIdentity ?? diagnostic}`), refusal);
    })]);
    signal?.removeEventListener('abort', abandon);
    return { dependencyRootDir, cleanup: close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Stage a finite committed control root before the placed worker evaluates its
 * entry, native command policy, or workspace module imports. */
async function prepareRemoteStackControl({ target, archive, stackBaseDir, paths, revision, expectedIdentity,
  runProcess, spawnProcess, transferFile, env, signal }) {
  const toolingRoot = `${paths.stackStorageDir}/source-tooling-${randomUUID()}`;
  const archivePath = `${toolingRoot}/revision.tar.gz`;
  const sshConfigFile = resolveDevTargetSshConfigFile(target, { stackBaseDir, env });
  const sshArgs = sshConfigFile ? ['-F', sshConfigFile] : [];
  const input = source => ({ command: 'ssh', env,
    args: buildSshWorkerArgs(target, { remoteCommand: nativeNodeCommand(target, source), sshArgs, tty: false }),
  });
  try {
    // SCP cannot create a first-start Stack's remote directories.
    const allocated = await runProcess({ ...input(`import { mkdir } from 'node:fs/promises';
      await mkdir(${JSON.stringify(toolingRoot)}, { recursive: true });`), signal });
    if (allocated.code !== 0) throw new Error(`[source-tooling] ${target.name} could not allocate committed Stack tooling (${allocated.code})`);
    const { localPath } = await archive();
    signal?.throwIfAborted();
    await transferFile({ target: { ...target, sshConfigFile }, direction: 'upload', localPath, remotePath: archivePath, signal });
    const { extractRevision } = await import('../../build/source_revision_install.mjs');
    const publisherCommand = 'node --conditions=happier-source --import=./apps/stack/bin/localSourceRuntimeBootstrap.mjs'
      + ' ./apps/stack/scripts/utils/dev_targets/source_stack_control.mjs --publish-dependencies'
      + ` --stack=${posixQuote(paths.stackName)} --target=${posixQuote(target.name)} --revision=${revision}`;
    const request = { archivePath, toolingRoot, mirrorRoot: target.repoDir, stackBaseDir: paths.stackBaseDir,
      revision, expectedIdentity, publisherCommand, refusalPrefix: sourceReloadRefusalPrefix };
    const worker = await startControlArchiveWorker({
      input: input(`await (${prepareControlArchive.toString()})(${JSON.stringify(request)}, (${extractRevision.toString()}));`),
      target, env, signal, spawnProcess,
    });
    return { stackControl: { root: toolingRoot, revision, dependencyRootDir: worker.dependencyRootDir }, cleanup: worker.cleanup };
  } catch (error) {
    try {
      const result = await runProcess(input(`import { rm } from 'node:fs/promises';
        await rm(${JSON.stringify(toolingRoot)}, { recursive: true, force: true });`));
      if (result.code !== 0) throw new Error(`exit ${result.code}`);
    } catch (cleanupError) {
      console.error(`[source-tooling] ${target.name} temporary control cleanup failed: ${cleanupError.message}`);
    }
    throw error;
  }
}

/** Reuse the same admitted control root for all preparation on one host. The
 * enclosing source reload owns cancellation and closes it after its workers. */
export function createRemoteStackControlPreparation({ repoDir, stackBaseDir, stackName, revision, env, signal },
  dependencies) {
  return createControlPreparation({ repoDir, stackBaseDir, stackName, revision, env, signal }, dependencies);
}

function createControlPreparation({ repoDir, stackBaseDir, stackName, revision, env, signal }, dependencies, expectedIdentity) {
  const { runProcess = runDevTargetControlProcess, spawnProcess = defaultSpawnProcess, transferFile = transferRuntimeFile } = dependencies ?? {};
  const pending = new Map();
  let capturedArchive;
  const archive = () => capturedArchive ??= createSourceRevisionArchive({ repoDir, revision });
  return {
    async forTarget(target) {
      if (!pending.has(target.name)) {
        const paths = resolveRemoteStackStatePaths(target, { stackName, runtimeMode: 'source-snapshot' });
        pending.set(target.name, prepareRemoteStackControl({ target, archive, stackBaseDir, paths,
          revision, expectedIdentity, env, signal, runProcess, spawnProcess, transferFile }));
      }
      return (await pending.get(target.name)).stackControl;
    },
    async close() {
      const results = await Promise.allSettled(pending.values());
      await Promise.all(results.filter(result => result.status === 'fulfilled').map(result => result.value.cleanup()));
      await capturedArchive?.then(captured => captured.close(), () => undefined);
    },
  };
}

/** Explicit operator action. Regular preparation only snapshots published dependencies. */
export async function publishRemoteStackControlDependencies({ target, dependencyIdentity, ...input }, dependencies) {
  if (!/^[a-f0-9]{64}$/.test(dependencyIdentity ?? '')) throw new Error('an exact dependency identity is required');
  const operation = createControlPreparation(input, dependencies, dependencyIdentity);
  try { return (await operation.forTarget(target)).dependencyRootDir; }
  finally { await operation.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: {
    'publish-dependencies': { type: 'boolean' }, stack: { type: 'string' }, target: { type: 'string' },
    revision: { type: 'string' }, 'dependency-identity': { type: 'string' },
  } });
  const { stack: stackName, target: targetName, revision, 'dependency-identity': dependencyIdentity } = values;
  if (!values['publish-dependencies'] || !stackName || !targetName || !/^[a-f0-9]{40,64}$/.test(revision ?? '')
    || !/^[a-f0-9]{64}$/.test(dependencyIdentity ?? '')) {
    throw new Error('Usage: source_stack_control.mjs --publish-dependencies --stack=NAME --target=NAME --revision=SHA --dependency-identity=IDENTITY');
  }
  const repoDir = fileURLToPath(new URL('../../../../../', import.meta.url));
  const { loadControlledRuntimeConfig } = await import('./service_placement.mjs');
  const { authority, config } = await loadControlledRuntimeConfig({ stackName, sourceDir: repoDir,
    initializeQaDaemonPlacement: false });
  const target = config.targets.find(candidate => candidate.name === targetName);
  if (!target) throw new Error(`[source-tooling] ${targetName} is not configured for ${stackName}`);
  await publishRemoteStackControlDependencies({ repoDir, stackBaseDir: authority.producerStackBaseDir,
    stackName, target, revision, dependencyIdentity, env: process.env });
  process.stdout.write(JSON.stringify({ revision, dependencyIdentity, target: targetName }) + '\n');
}
