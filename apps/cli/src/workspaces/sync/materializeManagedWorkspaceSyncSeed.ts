import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdtemp, open, realpath, rm, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { Readable } from 'node:stream';
import { text as readStreamText } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { WriteEntry, create as createTar } from 'tar';
import { withPinnedDirectory, type PinnedUnixDirectory } from '@/utils/fs/unixPinnedPath';
import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { WorkspaceManifest } from '@happier-dev/protocol/workspaces/manifestSchema';
import type { WorkspaceContentPolicyV1 } from '@happier-dev/protocol';
import type { ActionOperationProgressUpdate } from '@/daemon/actionOperations/actionOperationTypes';
import type { ManagedSessionTarget } from '@/machines/managed/acquire';
import type { ScmWorkspaceIntegrationWorkspaceTransferRequestInput } from '@/scm/workspace/workspaceTransfer';
import { WorkspaceTransferUnsupportedPathError } from '@/scm/workspace/workspaceTransferErrors';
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
import { resolveWorkspaceSyncSeedTransfer, workspaceSyncSeedCopyProgress } from './workspaceSyncSeedTransfer';

export type ManagedWorkspaceSyncSeedTarget = Pick<ManagedSessionTarget, 'exec' | 'openChannel' | 'helperPath'>
  & Partial<Pick<ManagedSessionTarget, 'transportKind'>>;

async function readExactVerifiedFileBytes(
  handle: FileHandle,
  entry: Readonly<{ relativePath: string; sizeBytes: number; digest: string }>,
  signal: AbortSignal,
): Promise<Buffer> {
  const stat = await handle.stat();
  if (!stat.isFile()) {
    throw new Error(`Workspace transfer entry is no longer a regular file: ${entry.relativePath}`);
  }
  if (stat.nlink !== 1) {
    throw new Error(`Workspace transfer file has disallowed hardlink: ${entry.relativePath}`);
  }
  if (stat.size !== entry.sizeBytes) {
    throw new Error(`Workspace transfer file size changed while streaming: ${entry.relativePath}`);
  }
  const buffer = Buffer.allocUnsafe(entry.sizeBytes);
  let offset = 0;
  while (offset < entry.sizeBytes) {
    signal.throwIfAborted();
    const { bytesRead } = await handle.read(buffer, offset, entry.sizeBytes - offset, offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  const probe = Buffer.allocUnsafe(1);
  const trailing = await handle.read(probe, 0, 1, offset);
  if (offset !== entry.sizeBytes || trailing.bytesRead > 0) {
    throw new Error(`Workspace transfer file size changed while streaming: ${entry.relativePath}`);
  }
  const actualDigest = `sha256:${createHash('sha256').update(buffer).digest('hex')}`;
  if (actualDigest !== entry.digest) {
    throw new Error(`Workspace transfer file digest changed while streaming: ${entry.relativePath}`);
  }
  return buffer;
}

/**
 * Linux-only manifest-bound tar producer. Streams ONLY validated manifest
 * entries into `tar.Pack` without passing string paths to `tar` (preventing
 * `@archive` expansion and host traversal). Every regular file is opened via
 * fd-pinned per-component `O_NOFOLLOW` (`withPinnedDirectory`), verified for
 * `isFile()`, `nlink === 1`, exact `sizeBytes`, and `sha256 === entry.digest`
 * BEFORE a single byte is written to `pack` or the guest channel. A unique
 * completion sentinel entry is emitted last so mid-stream errors can never
 * publish a partial target tree.
 */
function createManifestBoundTarStream(input: Readonly<{
  hostRoot: string;
  pinnedRoot: PinnedUnixDirectory;
  manifest: WorkspaceManifest;
  useGzip: boolean;
  completionSentinel: string;
  signal: AbortSignal;
  beforeEntryOpen?: (relativePath: string) => Promise<void> | void;
}>): Readable {
  async function* entries() {
    for (const entry of input.manifest.entries) {
      input.signal.throwIfAborted();
      const entryPath = resolveContainedWorkspaceMaterializationPath({
        workspaceRoot: input.hostRoot,
        candidatePath: entry.relativePath,
        errorMessage: `Workspace transfer path escapes target: ${entry.relativePath}`,
      });
      if (entry.kind === 'directory') {
        yield new WriteEntry({ path: entry.relativePath, type: 'Directory', mode: 0o755 });
        continue;
      }
      if (entry.kind === 'symlink') {
        assertWorkspaceMaterializationSymlinkTarget({
          workspaceRoot: input.hostRoot,
          linkPath: entryPath,
          target: entry.target,
          installed: true,
        });
        yield new WriteEntry({ path: entry.relativePath, type: 'SymbolicLink', linkpath: entry.target, mode: 0o777 });
        continue;
      }

      await input.beforeEntryOpen?.(entry.relativePath);
      const verifiedBytes = await input.pinnedRoot.withEntry(entry.relativePath, false, false, async (entryHandle, pinnedPath) => {
        const stat = await entryHandle.stat();
        if (!stat.isFile()) {
          throw new Error(`Workspace transfer entry is no longer a regular file: ${entry.relativePath}`);
        }
        const readable = await open(pinnedPath, constants.O_RDONLY | constants.O_NONBLOCK);
        try {
          return await readExactVerifiedFileBytes(readable, entry, input.signal);
        } finally {
          await readable.close();
        }
      });
      input.signal.throwIfAborted();
      yield new WriteEntry({ path: entry.relativePath, mode: entry.executable ? 0o755 : 0o644 }, verifiedBytes);
    }

    // The guest publishes only after this entry follows every verified file.
    input.signal.throwIfAborted();
    yield new WriteEntry({ path: input.completionSentinel, mode: 0o600 });
  }

  return Readable.from(createTar({
    portable: true,
    strict: true,
    ...(input.useGzip ? { gzip: { level: 1 } } : {}),
  }, [entries()]));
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
  retainedTargetPath?: string;
  activeServerDir: string;
  signal: AbortSignal;
  registry?: ScmBackendRegistry;
  contentPolicy?: WorkspaceContentPolicyV1;
  onProgress?(progress: ActionOperationProgressUpdate): void;
  /** Override host platform for testing the Linux-only direct-stream gate. */
  platform?: NodeJS.Platform;
  /** Test-only hook invoked right before each pinned file entry open on Linux. */
  beforeEntryOpen?: (relativePath: string) => Promise<void> | void;
}>): Promise<Readonly<{ targetRoot: string; workspace: Readonly<{ hostRoot: string; targetRoot: string }>;
  baseline?: WorkspaceManifest; outcome: 'copied' | 'reused' }>> {
  const q = safeBashSingleQuote;
  let directory: string | undefined;
  let stagedTarget: string | undefined;
  try {
    return await runWithWorkspaceSource(localWorkspaceSource, () => runWithScmBackendRegistryLease(input.registry, async registry => {
      const workspaceTransfer: ScmWorkspaceIntegrationWorkspaceTransferRequestInput = input.contentPolicy
        ? resolveWorkspaceSyncSeedTransfer(input.contentPolicy)
        : { includeIgnoredMode: 'exclude' as const, ignoredIncludeGlobs: [] };
      const transferRoot = workspaceTransfer.contentOnly ? null
        : await resolveWorkspaceTransferRootWithScmWorkspace({ sessionCwd: input.sourcePath, registry });
      const hostRoot = transferRoot?.repositoryRoot ?? input.sourcePath;
      const defaultTargetPath = typeof input.targetPath === 'function' ? input.targetPath(hostRoot) : input.targetPath;
      const inspect = (targetPath: string) => inspectManagedWorkspaceSyncSeedTarget({ target: input.target, targetPath, signal: input.signal });
      const { retainedTargetPath } = input;
      const keptTargetPath = retainedTargetPath && retainedTargetPath !== defaultTargetPath
        && await inspect(retainedTargetPath) === 'reused' ? retainedTargetPath : undefined;
      const targetPath = keptTargetPath ?? defaultTargetPath;
      const workspace = { hostRoot, targetRoot: targetPath };
      const targetRoot = transferRoot?.sessionRelativeCwd
        ? posix.join(targetPath, transferRoot.sessionRelativeCwd) : targetPath;
      // Startup keeps the existing copy intact, including its Git directory.
      if (keptTargetPath || await inspect(targetPath) === 'reused') return { targetRoot, workspace, outcome: 'reused' as const };
      const publishProgress = (sizeBytes?: number) => {
        try { input.onProgress?.(workspaceSyncSeedCopyProgress(sizeBytes)); }
        catch { logger.warn('[managed] Project files progress publication failed'); }
      };
      publishProgress();

      const built = await buildWorkspaceExportArtifactsWithBlobProviderFromWorkspaceIntegration({
        activeServerDir: input.activeServerDir,
        sourcePath: input.sourcePath,
        workspaceTransfer,
        registry,
      });
      const manifest = built.workspaceExportArtifacts.manifest;
      publishProgress(manifest.entries.reduce((bytes, entry) => bytes + (entry.kind === 'file' ? entry.sizeBytes : 0), 0));
      // Fail closed on non-Linux: direct content-only host streaming relies on
      // Linux fd-pinned O_NOFOLLOW traversal (`withPinnedDirectory`) + POSIX
      // `nlink === 1` hardlink rejection. Follow-up: port descriptor-relative
      // containment and Windows hardlink verification before enabling on darwin/win32.
      const useDirectLinuxStream = !built.workspaceExportArtifacts.workspaceIntegrationMetadata
        && (input.platform ?? process.platform) === 'linux';
      let stagedSource: string | undefined;
      try {
        if (!useDirectLinuxStream) {
          // Git exports (for SCM reconciliation) and non-Linux hosts materialize
          // into a private staging tree before archiving.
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
          // Linux plain folders and content-only exports stream directly from
          // the fd-pinned host root without duplicating every byte to /tmp first.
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
      // atomic unpack + rename acknowledgement. Clear any empty placeholder
      // before unpacking so another staged copy's publication is left alone.
      input.signal.throwIfAborted();
      const useGzip = input.target.transportKind === 'ssh';
      const tarFlag = useGzip ? '-xzpf' : '-xpf';
      const targetParent = posix.dirname(targetPath);
      const stageName = `.happier-project-${randomUUID()}`;
      stagedTarget = posix.join(targetParent, stageName);
      const completionSentinel = stagedSource ? undefined : `.happier-seed-complete-${randomUUID()}`;
      const sentinelCheck = completionSentinel
        ? `test -f "$stage/${completionSentinel}"; rm -f "$stage/${completionSentinel}"`
        : undefined;
      const unpack = [
        // storage-rename requires a physical parent, even when the guest home is an alias.
        `set -eu; umask 077; mkdir -p ${q(targetParent)}; cd -P ${q(targetParent)}`,
        `stage="\${PWD%/}/"${q(stageName)}; target="\${PWD%/}/"${q(posix.basename(targetPath))}; mkdir "$stage"`,
        `cleanup() { rm -rf "$stage"; }; trap cleanup EXIT; trap 'exit 1' HUP INT TERM`,
        `if [ -d "$target" ]; then rmdir "$target" || exit 1; fi`,
        `tar --no-same-owner ${tarFlag} - -C "$stage"; chmod 700 "$stage"`,
        ...(sentinelCheck ? [sentinelCheck] : []),
        // The helper's byte-path encoding keeps shell-discovered path names safe in JSON.
        `storage_path_id() { printf 'bytes:'; printf '%s' "$1" | command -p base64 | command -p tr -d '\\n'; }`,
        `rename_result=$(printf '{"sourcePath":"%s","targetPath":"%s"}' "$(storage_path_id "$stage")" "$(storage_path_id "$target")" | ${q(input.target.helperPath)} storage-rename)`,
        `test "$rename_result" = '{"v":1,"status":"renamed"}'`,
        `trap - EXIT; printf 'published\n'`,
      ].join('\n');
      const channel = input.target.openChannel(['sh', '-c', unpack], input.signal);
      try {
        const sendArchive = (archive: Readable) => Promise.all([
          readStreamText(channel),
          pipeline(archive, channel, { signal: input.signal }),
        ]);
        const [reply] = stagedSource
          ? await sendArchive(Readable.from(createTar({
              cwd: stagedSource,
              follow: false,
              portable: true,
              strict: true,
              ...(useGzip ? { gzip: { level: 1 } } : {}),
            }, ['.'])))
          : await withPinnedDirectory(await realpath(hostRoot), pinnedRoot => sendArchive(createManifestBoundTarStream({
              hostRoot,
              pinnedRoot,
              manifest,
              useGzip,
              completionSentinel: completionSentinel!,
              signal: input.signal,
              ...(input.beforeEntryOpen ? { beforeEntryOpen: input.beforeEntryOpen } : {}),
            })));
        if (reply !== 'published\n') throw new Error('Managed workspace archive did not finish unpacking');
      } finally {
        channel.destroy();
      }
      stagedTarget = undefined;
      return { targetRoot, workspace, baseline: manifest, outcome: 'copied' as const };
    }, { includeHostingProviders: false }));
  } catch (cause) {
    input.signal.throwIfAborted();
    if (cause instanceof WorkspaceTransferUnsupportedPathError) throw cause;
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
