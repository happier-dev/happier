import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { createSourceRevisionArchiveRequests, respondToSourceRevisionArchiveRequest } from './source_revision_archive_transport.mjs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHappierTempDir, removeHappierTempDirAsync } from '../../../../../packages/cli-common/tempDirOwnership.mjs';
import { assertControllerDiskFloor } from '../../../../../scripts/workspaces/commitGateDiskFloor.mjs';
import { resolveRuntimeBuildAuthority } from '../../runtime/shared/runtime_build_authority.mjs';
import { emitSourceReloadRefusal, formatSourceReloadRefusal, parseSourceReloadRefusalLine } from '../../runtime/shared/source_reload_refusal.mjs';
import { emitSourceRuntimeSourceTimes } from '../../runtime/shared/source_bundle_record.mjs';
import { resolveDependencyRefreshMarkerPath } from '../proc/dependency_refresh.mjs';
import { resolveHeadReflogPath, resolveSourceRevisionIdentity } from '../../build/source_revision.mjs';
import { MIGRATION_CATALOG_PATHS, publishCommittedMigrationSelection } from '../../build/committed_migrations.mjs';
import { transferRuntimeFile } from './runtime_artifact_transfer.mjs';
import { removeSourceRevisionUpload, uploadSourceRevisionDescriptor } from './source_revision_upload.mjs';
import { getRootDir } from '../paths/paths.mjs';
import { redactFailureDiagnostic, runCapture } from '../proc/proc.mjs';
import { sourceBuildNodeArgs } from '../proc/sourceBuildNodeArgs.mjs';
import { defaultSpawnProcess, runDevTargetCommand } from './executor.mjs';
import { projectRemoteGuestCliPayloadEnvironment, resolveRemoteStackStatePaths } from './remote_commands.mjs';

const workerPath = 'apps/stack/scripts/utils/dev_targets/source_runtime_producer.mjs';

/** The launcher hosts the Stack proxy. Describing a revision scans every build
 * input synchronously (seconds on this repository), so the scan runs in a
 * child; its typed refusal crosses the same stderr line as the remote worker's. */
async function runInputScan(request, { env, signal }) {
  try {
    const output = await runCapture(process.execPath, sourceBuildNodeArgs({ repoDir: fileURLToPath(new URL('../../../../../', import.meta.url)),
      scriptPath: fileURLToPath(import.meta.url), args: ['--scan', JSON.stringify(request)] }),
    { cwd: request.repoDir, env, signal });
    return JSON.parse(output.trim().split('\n').at(-1));
  } catch (error) {
    if (signal?.aborted || typeof error.err !== 'string') throw error;
    const lines = error.err.split('\n');
    const refusal = lines.map(line => parseSourceReloadRefusalLine(line, env)).find(Boolean);
    throw Object.assign(new Error(lines.filter(line => line && !parseSourceReloadRefusalLine(line, env))[0] ?? error.message,
      { cause: error }), refusal);
  }
}

function unavailableTarget({ target, producerStackName, reason, cause, refusal }) {
  return Object.assign(new Error(
    `[source-producer] ${target.name} unavailable (${reason}); restore target source synchronization/producer inputs and retry the Stack reload`, { cause }), {
    code: 'source_runtime_producer_unavailable', reason, phase: 'source-producer', retryable: true,
    sourceStack: producerStackName, target: target.name,
    nextAction: 'Restore target source synchronization/producer inputs and retry the Stack reload',
    ...refusal,
  });
}

/** Use the existing source mirror/transport; the execution host's producer
 * owns compilation, matching and publication in its existing source-bundles. */
export async function prepareSourceRuntimeProducerOnTarget({ target, repoDir, syncSourceDir = repoDir, producerStackBaseDir,
  producerStackName, components, sourceCapturedAfter, sourceRevisionDescriptorPath, web, controlPreparation,
  env = process.env, signal, logger = console },
  executorDependencies, { transferFile = transferRuntimeFile } = {}) {
  const paths = resolveRemoteStackStatePaths(target, { stackName: producerStackName, runtimeMode: 'source-snapshot' });
  let result;
  let refusal;
  let sourceRevision;
  let child;
  let upload;
  try {
    const toolingRepoDir = (await controlPreparation?.forTarget(target))?.root;
    if (sourceRevisionDescriptorPath) {
      // The mirror has no Git metadata; the worker deletes this description after use.
      const descriptorPath = `${dirname(paths.stackBaseDir)}/source-revision-${randomUUID()}.json.gz`;
      upload = await uploadSourceRevisionDescriptor({ target, localPath: sourceRevisionDescriptorPath, remotePath: descriptorPath,
        repoDir, stackBaseDir: producerStackBaseDir, toolingRepoDir, env, signal, logger }, executorDependencies, transferFile);
      sourceRevision = { descriptorPath };
    }
    result = await runDevTargetCommand({ target, stackBaseDir: producerStackBaseDir, sourceDir: repoDir,
      toolingRepoDir,
      commandArgs: ['node', '--conditions=happier-source', '--import=./apps/stack/bin/localSourceRuntimeBootstrap.mjs',
        `./${workerPath}`, '--worker', JSON.stringify({ repoDir: target.repoDir, stackBaseDir: paths.stackBaseDir,
          components, sourceCapturedAfter, sourceRevision, web })],
      environment: { HAPPIER_STACK_REPO_DIR: target.repoDir, HAPPIER_STACK_STACK: producerStackName,
        HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: producerStackName,
        HAPPIER_STACK_STORAGE_DIR: paths.stackStorageDir,
        ...(target.hostDiskFloorBytes === undefined ? {}
          : { HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES: String(target.hostDiskFloorBytes) }),
        HAPPIER_DEV_TARGET_EXECUTION: '1', HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES: '0', HAPPIER_STACK_SOURCE_MIRROR: '1',
        // On a cache miss the publisher owns the same finite reload work as the serving host.
        ...(env.HAPPIER_SOURCE_RELOAD_QUEUE_FIRST === '1' ? { HAPPIER_SOURCE_RELOAD_QUEUE_FIRST: '1' } : {}),
        ...(env.HAPPIER_ADMISSION_PREPARATION_QUEUE_FIRST === '1' ? { HAPPIER_ADMISSION_PREPARATION_QUEUE_FIRST: '1' } : {}),
        ...(env.HAPPIER_COMMIT_GATE_ARRIVED_AT ? { HAPPIER_COMMIT_GATE_ARRIVED_AT: env.HAPPIER_COMMIT_GATE_ARRIVED_AT } : {}),
        ...projectRemoteGuestCliPayloadEnvironment(env) },
      controlStdin: true, dependencyAdmission: 'skip', workspacePreparation: 'skip', provenance: 'skip',
      env: { ...env, HAPPIER_STACK_SYNC_SOURCE_DIR: syncSourceDir, HAPPIER_STACK_PROCESS_KIND: 'infra' },
      signal, silent: true, onLine: ({ stream, line }) => {
        if (respondToSourceRevisionArchiveRequest({ stream, line, target, repoDir, transferFile, signal,
          control: child?.stdin })) return;
        if (stream === 'stderr') refusal ??= parseSourceReloadRefusalLine(line, env);
        logger[stream === 'stderr' ? 'error' : 'log']?.(`[source-producer:${target.name}] ${redactFailureDiagnostic(line, env)}`);
      },
    }, { ...executorDependencies, spawnProcess: input => {
      child = (executorDependencies?.spawnProcess ?? defaultSpawnProcess)({ ...input, lifetimeStdin: true });
      child.stdin?.on('error', () => {});
      return child;
    } });
  } catch (cause) {
    if (signal?.aborted) throw cause;
    throw unavailableTarget({ target, producerStackName, reason: cause.code ?? 'source_sync_or_transport_unavailable', cause });
  } finally { await upload?.cleanup(); }
  if (result.code !== 0) throw unavailableTarget({ target, producerStackName, refusal,
    reason: result.error?.code ?? result.signal ?? `exit_${result.code}`, cause: result.error });
  return result;
}

/** Register one executor with dev's existing source watcher. Commands-only
 * hosts are actual execution hosts; configured targets outside its eligible
 * service plans remain on-demand rather than speculative cold producers. */
export async function createSourceRuntimeProducerReload({ repoDir, syncSourceDir, stackBaseDir, stackName, servicePlans, localServicePlan,
  localComponents, remoteComponents, env = process.env, signal, logger = console }, executorDependencies, transport) {
  // Each watched revision starts its own admission after the request that launched dev.
  env = { ...env };
  delete env.HAPPIER_SOURCE_RELOAD_QUEUE_FIRST;
  delete env.HAPPIER_ADMISSION_PREPARATION_QUEUE_FIRST;
  delete env.HAPPIER_COMMIT_GATE_ARRIVED_AT;
  await publishCommittedMigrationSelection({ repoDir, env });
  const authority = resolveRuntimeBuildAuthority({ rootDir: getRootDir(import.meta.url), consumerStackName: stackName,
    env: { ...env, HAPPIER_STACK_REPO_DIR: repoDir }, createRepoIdentityIfMissing: false });
  if (authority.producerStackName !== stackName) return null;
  const placedLocalComponents = localComponents.filter(({ component }) => localServicePlan[component]);
  const targets = servicePlans.filter(plan => plan.commands || plan.services.server || plan.services.daemon)
    .map(plan => plan.target).sort((left, right) => Number(right.name === 'nl3') - Number(left.name === 'nl3'));
  // Keep the latest offered revision per optional host. The host can finish
  // its admitted publication while other hosts and the serving Stack advance.
  const optionalPublishers = (targets.length ? targets : [{ name: 'local' }]).map(target => {
    let running = false;
    let pending;
    async function publishPending() {
      running = true;
      while (pending) {
        const { revision, publish, settle } = pending;
        pending = null;
        try {
          if (!signal?.aborted) await publish(target);
        } catch (error) {
          if (!signal?.aborted) {
            const refusal = error.code != null ? error : unavailableTarget({
              target, producerStackName: authority.producerStackName, reason: 'publication_failed', cause: error,
            });
            logger.error(`[source-producer:${target.name}] revision=${revision}${formatSourceReloadRefusal(refusal, env)} ${redactFailureDiagnostic(refusal.message, env)}`);
          }
        } finally {
          settle();
        }
      }
      running = false;
    }
    return (revision, publish) => {
      pending?.settle();
      const completion = Promise.withResolvers();
      pending = { revision, publish, settle: completion.resolve };
      if (!running) void publishPending();
      return completion.promise;
    };
  });

  function offerOptionalPublication(revision) {
    // All participating hosts share one immutable descriptor for the revision.
    // Allocate it only if a host starts the request, and keep it through its
    // last consumer's completion or supersession.
    let descriptorDir;
    let descriptor;
    const describe = async () => {
      const scratch = tmpdir();
      assertControllerDiskFloor(scratch);
      // The publisher owns this input through all uploads. The existing
      // process lifetime owner retires inputs abandoned by an exited publisher.
      descriptorDir = process.platform === 'win32' ? await mkdtemp(join(scratch, 'hstack-source-revision-'))
        : createHappierTempDir({ purpose: 'hstack-source-revision', root: scratch, lifetime: 'process' });
      return (await runInputScan({ kind: 'describe', repoDir, identity: revision, outputDir: descriptorDir,
        components: ['server', 'daemon', 'expo'] }, { env, signal })).descriptorPath;
    };
    const publish = async target => {
      let web;
      if (target.name === (targets[0]?.name ?? 'local')) {
        const { publishProducerSourceWebUi } = await import('../../build/build_source_web_ui.mjs');
        const uiInputDigest = await runInputScan({ kind: 'web-digest', repoDir, revision: revision.revision }, { env, signal })
          .then(({ uiInputDigest }) => uiInputDigest).catch(error => {
            if (signal?.aborted) throw error;
            logger.error(`[source-producer] shared web export skipped for ${revision.revision}: ${redactFailureDiagnostic(error.message, env)}`);
            return null;
          });
        if (uiInputDigest != null) web = { revision: revision.revision, uiInputDigest };
        if (!targets.length) {
          if (web) await publishProducerSourceWebUi({ repoDir, stackBaseDir, revision: web, uiInputDigest,
            sourceRevision: { rev: revision.revision }, env, signal, logger });
          return;
        }
      }
      await prepareSourceRuntimeProducerOnTarget({
        target, repoDir, syncSourceDir, producerStackBaseDir: authority.producerStackBaseDir, producerStackName: authority.producerStackName,
        components: remoteComponents, sourceRevisionDescriptorPath: await (descriptor ??= describe()), web,
        env, signal, logger,
      }, executorDependencies, transport);
    };
    void Promise.all(optionalPublishers.map(offer => offer(revision.revision, publish))).then(async () => {
      if (descriptorDir) await removeHappierTempDirAsync(descriptorDir);
    }).catch(error => {
      logger.error(`[source-producer] revision ${revision.revision} descriptor cleanup failed: ${redactFailureDiagnostic(error.message, env)}`);
    });
  }

  // The reload coordinator follows HEAD/dependencies and coalesces bursts.
  // Migration inputs refresh committed selection without choosing draft code.
  const headLog = await resolveHeadReflogPath(repoDir);
  const descriptors = [{ id: 'source-producer:revision', target: 'source-runtime',
    paths: [headLog, resolveDependencyRefreshMarkerPath(repoDir), ...MIGRATION_CATALOG_PATHS.map(path => join(repoDir, path))] }];
  return {
    descriptors,
    executor: {
      target: 'source-runtime',
      async build({ sourceRevision } = {}) {
        await publishCommittedMigrationSelection({ repoDir, env });
        const revision = await resolveSourceRevisionIdentity({ repoDir, rev: sourceRevision?.rev });
        logger.error(`[source-producer] revision ${revision.revision}`);
        offerOptionalPublication(revision);
        if (placedLocalComponents.length) {
          const { prepareSourceRuntimeProducer } = await import('../../build/build_source_runtime.mjs');
          await prepareSourceRuntimeProducer({ repoDir, stackBaseDir, components: placedLocalComponents, env, signal,
            sourceRevision: sourceRevision ?? { rev: revision.revision }, logger });
        }
      },
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === '--scan') {
  try {
    const { kind, ...request } = JSON.parse(process.argv[3]);
    const result = kind === 'describe'
      ? { descriptorPath: await (await import('../../build/source_revision.mjs')).writeSourceRevisionDescriptor(request) }
      : { uiInputDigest: await (await import('../../build/build_source_web_ui.mjs')).readSourceWebRevisionInputDigest(request) };
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    emitSourceReloadRefusal(error);
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === '--worker') {
  const control = createInterface({ input: process.stdin });
  const requestBaseArchive = createSourceRevisionArchiveRequests({ control });
  try {
    const { prepareSourceRuntimeProducer } = await import('../../build/build_source_runtime.mjs');
    const { releaseRevisionInstallPins, resolveRevisionDependencyRoot, sourceRevisionTreesRoot } = await import('../../build/source_revision_install.mjs');
    const request = JSON.parse(process.argv[3]);
    const installPins = [];
    let prepared = {};
    let failure;
    try {
      if (request.sourceRevision?.descriptorPath) {
        const { readSourceRevisionDescriptor } = await import('../../build/source_revision.mjs');
        request.dependencyRootDir = await resolveRevisionDependencyRoot({ pins: installPins, repoDir: request.repoDir,
          descriptor: await readSourceRevisionDescriptor(request.sourceRevision.descriptorPath),
          treesRoot: sourceRevisionTreesRoot(request.stackBaseDir), requestBaseArchive, env: process.env });
      }
      try { if (request.components?.length) prepared = await prepareSourceRuntimeProducer({ ...request, requestBaseArchive, env: process.env }); }
      catch (error) { failure = error; }
      // The web export follows the runtime bundles in this same worker, so the two
      // heavyweight admissions run one after the other, never side by side; a
      // runtime refusal does not withhold the independent web publication.
      if (request.web) await (await import('../../build/build_source_web_ui.mjs')).publishProducerSourceWebUi({
        repoDir: request.repoDir, stackBaseDir: request.stackBaseDir, revision: request.web,
        uiInputDigest: request.web.uiInputDigest, functionalQa: request.web.functionalQa, sourceRevision: request.sourceRevision, env: process.env });
    } finally {
      await releaseRevisionInstallPins(installPins);
      if (request.sourceRevision?.descriptorPath) await removeSourceRevisionUpload(request.sourceRevision.descriptorPath);
    }
    if (failure) throw failure;
    const sourceCaptures = Object.fromEntries(Object.entries(prepared).map(([component, built]) => [component, built.sourceCapture]));
    emitSourceRuntimeSourceTimes(Object.fromEntries(Object.entries(sourceCaptures).map(([component, capture]) => [component, capture?.capturedAt])), sourceCaptures);
  } catch (error) {
    emitSourceReloadRefusal(error);
    console.error(error);
    process.exitCode = 1;
  } finally { control.close(); }
}
