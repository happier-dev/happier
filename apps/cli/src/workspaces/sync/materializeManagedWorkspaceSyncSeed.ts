import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, posix, sep } from 'node:path';
import { Readable } from 'node:stream';
import { text as readStreamText } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { Header, Pack, ReadEntry, create as createTar } from 'tar';
import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { WorkspaceManifest } from '@happier-dev/protocol/workspaces/manifestSchema';
import type { WorkspaceContentPolicyV1 } from '@happier-dev/protocol';
import type { ActionOperationProgressUpdate } from '@/daemon/actionOperations/actionOperationTypes';
import type { ManagedSessionTarget } from '@/machines/managed/acquire';
import { logger } from '@/ui/logger';

import type { ScmBackendRegistry } from '@/scm/registry';
import { runWithScmBackendRegistryLease } from '@/scm/scmBackendCatalog';
import { assertPortableWorkspaceEntriesWithScmWorkspace } from '@/scm/workspace';
import {
  assertWorkspaceMaterializationSymlinkTarget,
  resolveContainedWorkspaceMaterializationPath,
} from '@/scm/workspace/workspaceMaterializationSafety';
import {
  buildWorkspaceExportArtifactsWithBlobProviderFromWorkspaceIntegration,
  resolveWorkspaceTransferRootWithScmWorkspace,
} from '@/scm/workspace/workspaceTransferResolution';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { materializeWorkspaceExportArtifactsWithScmWorkspace } from '@/scm/workspace/workspaceExportMaterialization';
import { resolveWorkspaceSyncSeedTransfer, WORKSPACE_SYNC_SEED_COPY_PROGRESS } from './workspaceSyncSeedTransfer';

export type ManagedWorkspaceSyncSeedTarget = Pick<ManagedSessionTarget, 'exec' | 'openChannel'>
  & Partial<Pick<ManagedSessionTarget, 'transportKind'>>;

function isContainedRealpath(canonicalRoot: string, candidate: string): boolean {
  return candidate === canonicalRoot || candidate.startsWith(`${canonicalRoot}${sep}`);
}

/**
 * Streams ONLY the validated manifest entries into a tar Pack without passing
 * string paths to `tar` (preventing `@archive` expansion and host traversal)
 * and binds every streamed file byte-for-byte to its manifest size and sha256.
 */
function createManifestBoundTarStream(input: Readonly<{
  hostRoot: string;
  manifest: WorkspaceManifest;
  useGzip: boolean;
  signal: AbortSignal;
}>): Readable {
  const pack = new Pack({
    portable: true,
    strict: true,
    ...(input.useGzip ? { gzip: { level: 1 } } : {}),
  });

  const produce = async () => {
    const canonicalHostRoot = await realpath(input.hostRoot);
    const chunk = Buffer.allocUnsafe(64 * 1024);
    const openFlags = constants.O_RDONLY | (typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0);

    for (const entry of input.manifest.entries) {
      input.signal.throwIfAborted();
      const entryPath = resolveContainedWorkspaceMaterializationPath({
        workspaceRoot: input.hostRoot,
        candidatePath: entry.relativePath,
        errorMessage: `Workspace transfer path escapes target: ${entry.relativePath}`,
      });
      if (entry.kind === 'directory') {
        const readEntry = new ReadEntry(new Header({
          path: entry.relativePath,
          type: 'Directory',
          mode: 0o755,
          size: 0,
        }));
        pack.add(readEntry);
        readEntry.end();
        continue;
      }
      if (entry.kind === 'symlink') {
        assertWorkspaceMaterializationSymlinkTarget({
          workspaceRoot: input.hostRoot,
          linkPath: entryPath,
          target: entry.target,
          installed: true,
        });
        const readEntry = new ReadEntry(new Header({
          path: entry.relativePath,
          type: 'SymbolicLink',
          linkpath: entry.target,
          mode: 0o777,
          size: 0,
        }));
        pack.add(readEntry);
        readEntry.end();
        continue;
      }

      const parentReal = await realpath(dirname(entryPath));
      if (!isContainedRealpath(canonicalHostRoot, parentReal)) {
        throw new Error(`Workspace transfer path escapes target: ${entry.relativePath}`);
      }
      const handle = await open(entryPath, openFlags);
      try {
        const stat = await handle.stat();
        if (!stat.isFile()) {
          throw new Error(`Workspace transfer entry is no longer a regular file: ${entry.relativePath}`);
        }
        if (stat.size !== entry.sizeBytes) {
          throw new Error(`Workspace transfer file size changed while streaming: ${entry.relativePath}`);
        }
        const readEntry = new ReadEntry(new Header({
          path: entry.relativePath,
          type: 'File',
          mode: entry.executable ? 0o755 : 0o644,
          size: entry.sizeBytes,
        }));
        pack.add(readEntry);
        const hash = createHash('sha256');
        let totalBytes = 0;
        for (let position = 0; ;) {
          input.signal.throwIfAborted();
          const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
          if (bytesRead === 0) break;
          totalBytes += bytesRead;
          if (totalBytes > entry.sizeBytes) {
            throw new Error(`Workspace transfer file grew while streaming: ${entry.relativePath}`);
          }
          const slice = Buffer.from(chunk.subarray(0, bytesRead));
          hash.update(slice);
          if (!readEntry.write(slice)) {
            await new Promise<void>((resolve, reject) => {
              const onDrain = () => { cleanup(); resolve(); };
              const onError = (err: unknown) => { cleanup(); reject(err); };
              const onAbort = () => { cleanup(); reject(input.signal.reason ?? new Error('Aborted')); };
              const cleanup = () => {
                readEntry.off('drain', onDrain);
                readEntry.off('error', onError);
                input.signal.removeEventListener('abort', onAbort);
              };
              readEntry.once('drain', onDrain);
              readEntry.once('error', onError);
              input.signal.addEventListener('abort', onAbort, { once: true });
            });
          }
          position += bytesRead;
        }
        if (totalBytes !== entry.sizeBytes || `sha256:${hash.digest('hex')}` !== entry.digest) {
          throw new Error(`Workspace transfer file digest changed while streaming: ${entry.relativePath}`);
        }
        readEntry.end();
      } finally {
        await handle.close();
      }
    }
    pack.end();
  };

  void produce().catch(error => {
    if (input.signal.aborted) {
      if (!pack.destroyed) pack.destroy();
      return;
    }
    if (!pack.destroyed) {
      pack.destroy(error instanceof Error ? error : new Error(String(error)));
    }
  });

  return Readable.from(pack);
}

/** Shared-kept targets keep their own work; source transport runs only for an empty target. */
export async function inspectManagedWorkspaceSyncSeedTarget(input: Readonly<{
  target: Pick<ManagedWorkspaceSyncSeedTarget, 'exec'>; targetPath: string; signal: AbortSignal;
}>): Promise<'copy' | 'reused'> {
  const q = safeBashSingleQuote;
  input.signal.throwIfAborted();
  const result = await input.target.exec(`if [ -L ${q(input.targetPath)} ] || { [ -e ${q(input.targetPath)} ] && [ ! -d ${q(input.targetPath)} ]; }; then exit 1; fi; `
    + `for p in ${q(input.targetPath)}/* ${q(input.targetPath)}/.[!.]* ${q(input.targetPath)}/..?*; do `
    + 'if [ -e "$p" ] || [ -L "$p" ]; then printf reused; exit 0; fi; done; printf copy', input.signal);
  if (result.status !== 0) throw Object.assign(new Error('Project files target could not be inspected'), { code: 'project_files_copy_failed' });
  return result.stdout === 'reused' ? 'reused' : 'copy';
}

export async function materializeManagedWorkspaceSyncSeed(input: Readonly<{
  target: ManagedWorkspaceSyncSeedTarget;
  sourcePath: string;
  targetPath: string | ((sourceRoot: string) => string);
  activeServerDir: string;
  signal: AbortSignal;
  registry?: ScmBackendRegistry;
  contentPolicy?: WorkspaceContentPolicyV1;
  onProgress?(progress: ActionOperationProgressUpdate): void;
}>): Promise<Readonly<{ targetRoot: string; workspace: Readonly<{ hostRoot: string; targetRoot: string }>;
  baseline?: WorkspaceManifest; outcome: 'copied' | 'reused' }>> {
  const q = safeBashSingleQuote;
  let directory: string | undefined;
  let stagedTarget: string | undefined;
  try {
    return await runWithWorkspaceSource(localWorkspaceSource, () => runWithScmBackendRegistryLease(input.registry, async registry => {
      const transferRoot = await resolveWorkspaceTransferRootWithScmWorkspace({ sessionCwd: input.sourcePath, registry });
      const hostRoot = transferRoot?.repositoryRoot ?? input.sourcePath;
      const targetPath = typeof input.targetPath === 'function' ? input.targetPath(hostRoot) : input.targetPath;
      const workspace = { hostRoot, targetRoot: targetPath };
      const targetRoot = transferRoot?.sessionRelativeCwd
        ? posix.join(targetPath, transferRoot.sessionRelativeCwd) : targetPath;
      // A shared-kept target is already its own working copy. Session startup
      // never grants replacement of its contents, including its Git directory.
      const state = await inspectManagedWorkspaceSyncSeedTarget({ target: input.target, targetPath, signal: input.signal });
      if (state === 'reused') return { targetRoot, workspace, outcome: 'reused' as const };
      input.onProgress?.(WORKSPACE_SYNC_SEED_COPY_PROGRESS);

      const workspaceTransfer = input.contentPolicy
        ? resolveWorkspaceSyncSeedTransfer(input.contentPolicy)
        : { includeIgnoredMode: 'exclude' as const, ignoredIncludeGlobs: [] };
      const built = await buildWorkspaceExportArtifactsWithBlobProviderFromWorkspaceIntegration({
        activeServerDir: input.activeServerDir,
        sourcePath: input.sourcePath,
        workspaceTransfer,
        registry,
      });
      const manifest = built.workspaceExportArtifacts.manifest;
      let stagedSource: string | undefined;
      try {
        if (built.workspaceExportArtifacts.workspaceIntegrationMetadata) {
          // Git's portable export is reconciled by the same SCM materialization
          // owner as handoff before any bytes are delivered. Only this private,
          // independent tree is copied.
          directory = await mkdtemp(join(tmpdir(), 'happier-managed-seed-'));
          stagedSource = join(directory, 'workspace');
          const materialized = await materializeWorkspaceExportArtifactsWithScmWorkspace({
            workspaceExportArtifacts: built.workspaceExportArtifacts,
            targetPath: stagedSource,
            conflictPolicy: 'replace_existing',
            blobProvider: built.blobProvider ?? { getBlobFilePath: () => undefined },
            naming: {
              siblingCopySuffixBase: 'happier-sync-seed',
              backupDirectoryPrefix: '.happier-sync-backup',
              stagingIdPrefix: 'workspace-sync-seed',
            },
            registry,
            sourcePath: input.sourcePath,
          });
          await materialized.custody.commit();
        } else {
          // Plain folders and content-only exports stream directly from the
          // validated host root without duplicating every byte to /tmp first.
          await assertPortableWorkspaceEntriesWithScmWorkspace({
            entries: manifest.entries,
            registry,
          });
          for (const entry of manifest.entries) {
            const entryPath = resolveContainedWorkspaceMaterializationPath({
              workspaceRoot: hostRoot,
              candidatePath: entry.relativePath,
              errorMessage: `Workspace transfer path escapes target: ${entry.relativePath}`,
            });
            if (entry.kind !== 'symlink') continue;
            assertWorkspaceMaterializationSymlinkTarget({
              workspaceRoot: hostRoot,
              linkPath: entryPath,
              target: entry.target,
              installed: true,
            });
          }
        }
      } finally {
        await built.blobProvider?.dispose?.();
      }

      // Publication follows both the producer's completion and the guest's
      // atomic unpack + rename acknowledgement. An empty destination can have
      // been created by the native target; rmdir refuses newly populated work.
      input.signal.throwIfAborted();
      const useGzip = input.target.transportKind === 'ssh';
      const tarFlag = useGzip ? '-xzpf' : '-xpf';
      const targetParent = posix.dirname(targetPath);
      stagedTarget = posix.join(targetParent, `.happier-project-${randomUUID()}`);
      const stage = q(stagedTarget);
      const target = q(targetPath);
      const unpack = [
        `set -eu; umask 077; mkdir -p ${q(targetParent)}; mkdir ${stage}`,
        `cleanup() { rm -rf ${stage}; }; trap cleanup EXIT; trap 'exit 1' HUP INT TERM`,
        `tar --no-same-owner ${tarFlag} - -C ${stage}; chmod 700 ${stage}`,
        `if [ -d ${target} ]; then rmdir ${target} || exit 1; fi; mv ${stage} ${target}`,
        `trap - EXIT; printf 'published\n'`,
      ].join('\n');
      const channel = input.target.openChannel(['sh', '-c', unpack], input.signal);
      try {
        const archive = stagedSource
          ? Readable.from(createTar({
              cwd: stagedSource,
              follow: false,
              portable: true,
              strict: true,
              ...(useGzip ? { gzip: { level: 1 } } : {}),
            }, ['.']))
          : createManifestBoundTarStream({
              hostRoot,
              manifest,
              useGzip,
              signal: input.signal,
            });
        const [reply] = await Promise.all([readStreamText(channel), pipeline(archive, channel, { signal: input.signal })]);
        if (reply !== 'published\n') throw new Error('Managed workspace archive did not finish unpacking');
      } finally {
        channel.destroy();
      }
      stagedTarget = undefined;
      return { targetRoot, workspace, baseline: manifest, outcome: 'copied' as const };
    }, { includeHostingProviders: false }));
  } catch (cause) {
    input.signal.throwIfAborted();
    throw Object.assign(new Error('Project files could not be copied into the target', { cause }), {
      code: 'project_files_copy_failed',
      failureCause: projectActionFailureCauseV1(cause, 'session.target.prepare'),
    });
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => logger.warn('[managed] Local Project files staging cleanup failed'));
    if (stagedTarget) {
      try {
        // The copy's cancellation and the target's admission are separate.
        const result = await input.target.exec(`rm -rf ${q(stagedTarget)}`, new AbortController().signal);
        if (result.status !== 0) throw new Error('Guest cleanup refused');
      } catch {
        logger.warn('[managed] Guest Project files staging cleanup failed');
      }
    }
  }
}
