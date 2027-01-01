import { randomUUID } from 'node:crypto';
import { runWithScmCommandOperation } from '../commandOperation';
import { rm, unlink } from 'node:fs/promises';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { canonicalAbsolutePathsEqual } from '@/utils/path/expandHomeDirPath';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createActionExecuteFailureError, isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';
import { ScmComparisonSchema, ScmComparisonSourceSchema, buildScmComparisonIdentity, classifyScmChangePath } from '@happier-dev/protocol/scm/comparison';
import type { ScmComparison, ScmComparisonFile, ScmComparisonSource, ScmDiffArea, ScmDiffSummaryMetadata } from '@happier-dev/protocol';
import type { ScmDiffSummaryTurnEvidenceMode } from '@happier-dev/protocol/scm';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { gitCheckpointAdapter, resolveGitCheckpointBackendContext } from '../checkpoints/gitCheckpointAdapter';
import { createGitCheckpointTemporaryIndex, createScmTemporaryIndex, GIT_CHECKPOINT_TEMPORARY_INDEX_ARGS, runGitCheckpointCommand } from '../checkpoints/gitCheckpointCommands';
import { buildRepositoryCheckpointRefs, encodeRepositoryCheckpointScope, parseRepositoryCheckpointRef } from '../checkpoints/refs';
import { findRepositoryCheckpointTurnEvidenceByReceipt, readRepositoryCheckpointInitialEvidence, readRepositoryCheckpointTurnEvidence } from '../checkpoints/sessionEvidence';
import { readGitComparisonFiles, type GitComparisonFile } from './readGitComparisonFiles';
import { disposeOwnedRepositoryCheckpointRef } from '../checkpoints/cleanup';
import type { RepositoryCheckpointRef } from '../checkpoints/types';
import { scmRpcOperationContextStorage } from '../rpc/operationContext';
import { runScmRoute } from '../rpc/dispatch';
import type { ScmBackendRegistry } from '../registry';
import type { ScmCommitTargetCaptureResponse } from '../types';
import type { ReadRepositoryCheckpointTranscriptPage } from '../checkpoints/readRepositoryCheckpointTranscriptPage';
import { recoverRepositoryCheckpointEvidence } from '../checkpoints/recoverRepositoryCheckpointEvidence';
import { readPullRequestComparison, type ReadPullRequestComparisonPage } from './readPullRequestComparisonPage';
import type { ScmDiffSummaryPromptFile } from '@/agent/runtime/bridges/executionRun/kinds/scmDiffSummary/buildDiffSummaryPrompt';
import { assertReadableGitRepositoryCheckpointTrees, materializeGitRepositoryCheckpoint } from '../checkpoints/materializeGitRepositoryCheckpoint';
import { groupGitComparisonPatchSections } from '@happier-dev/cli-common/scm/gitComparisonOutput';
import { parseUnifiedDiffHunks } from '@happier-dev/protocol/diff/hunks';
import { sourceBelongsToTurnEvidenceScope } from '@happier-dev/protocol/sessions/changes/mergeTurnChangeSets';
import { projectCapturedComparisonIndex } from './projectCapturedComparison';
import { resolveComparisonScopeSegments, StoredScmComparisonSchema, readStoredScmComparison, writeStoredScmComparison, withStoredScmComparison, resolveStoredScmComparisonPath, resolveStoredScmComparisonEndpointsPath } from './comparisonStorage';
import type { StoredScmComparison, StoredScmComparisonReader } from './comparisonStorage';
import type { ScmComparisonCaptureInput, ScmComparisonCaptureOutput } from '@happier-dev/protocol/scm/diffSummary';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readScmComparisonOperations } from './comparisonOperations';
import { readScmWorkflowOriginSessionId, resolveScmAccountStorageKey } from '../accountScope';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { copyWorkspaceTree } from '@/workspaces/source/copyWorkspaceTree';
import { assertWorkspaceMaterializationSymlinkTarget, resolveContainedWorkspaceMaterializationPath } from '../workspace/workspaceMaterializationSafety';

type ComparisonShelfScope = Readonly<{ comparisonId: string; sessionId?: string }>;
type EndpointWriter = Readonly<{
  directory(path: string): Promise<void>;
  file(path: string, bytes: Uint8Array): Promise<void>;
  link(path: string, target: string): Promise<void>;
}>;
export type ScmComparisonShelf = Readonly<{
  refNamespace: string;
  materializeEndpoints(scope: ComparisonShelfScope, writer: EndpointWriter): Promise<void>;
  withStored<T>(scope: ComparisonShelfScope,
    consume: (reader: StoredScmComparisonReader, sessionId: string | undefined) => Promise<T>): Promise<T>;
  write(scope: ComparisonShelfScope, stored: StoredScmComparison, identity?: Parameters<typeof buildScmComparisonIdentity>[0]): Promise<void>;
  remove(scope: ComparisonShelfScope, stored?: StoredScmComparison): Promise<void>;
}>;
const comparisonShelf = new AsyncLocalStorage<ScmComparisonShelf>();

/** The worker receives only this request's evidence shelf, never Account credentials. */
export function runWithScmComparisonShelf<T>(shelf: ScmComparisonShelf, effect: () => T): T {
  return comparisonShelf.run(shelf, effect);
}

export const hostScmComparisonShelf: ScmComparisonShelf = {
  get refNamespace() { return resolveScmAccountStorageKey(); },
  materializeEndpoints: async (scope, writer) => {
    const directory = resolveStoredScmComparisonEndpointsPath(comparisonPath(scope.comparisonId, scope.sessionId));
    const name = (path: string) => relative(directory, path).split(sep).join('/');
    // Reuse the tree owner's file and safe-link transfer; only its three writes cross the private bridge.
    await copyWorkspaceTree({ from: { source: localWorkspaceSource, path: directory },
      to: { path: directory, source: { ...localWorkspaceSource, kind: 'target', id: scope.comparisonId,
        mkdir: async path => writer.directory(name(path)),
        writeFile: async (path, bytes) => writer.file(name(path), bytes),
        symlink: async (target, path) => writer.link(name(path), target),
      } } });
  },
  withStored: (scope, consume) => withHostStoredComparison(scope, consume),
  write: (scope, stored) => writeStoredScmComparison(comparisonPath(scope.comparisonId, scope.sessionId), stored),
  remove: async (scope, stored) => {
    const path = comparisonPath(scope.comparisonId, scope.sessionId);
    await unlink(path);
    if (stored?.workspaceReturn) await rm(resolveStoredScmComparisonEndpointsPath(path), { recursive: true, force: true });
  },
};

function writeComparison(scope: ComparisonShelfScope, stored: StoredScmComparison, identity?: Parameters<typeof buildScmComparisonIdentity>[0]): Promise<void> {
  return (comparisonShelf.getStore() ?? hostScmComparisonShelf).write(scope, stored, identity);
}

export type CapturedScmComparison = Readonly<{
  metadata: ScmDiffSummaryMetadata;
  files: readonly ScmDiffSummaryPromptFile[];
  comparison: ScmComparison;
}>;
export type CaptureScmComparisonInput = Readonly<{
  signal?: AbortSignal;
  cwd: string; source: ScmComparisonSource; sessionId?: string; turnId?: string;
  registry?: ScmBackendRegistry;
  commitSelection?: ScmComparisonCaptureInput['commitSelection'];
  captureCommitTarget?: (cwd: string) => Promise<ScmCommitTargetCaptureResponse>;
  checkpointReceiptId?: string; turnEvidenceMode?: ScmDiffSummaryTurnEvidenceMode;
  readTranscriptPage?: ReadRepositoryCheckpointTranscriptPage;
  readPullRequestComparisonPage?: ReadPullRequestComparisonPage;
}>;

/** Capture publication authority through the SCM backend that owns the repository. */
export function captureScmComparisonCommitTarget(input: Readonly<{
  cwd: string; registry?: ScmBackendRegistry; comparisonRepositoryRoot?: string;
}>): Promise<ScmCommitTargetCaptureResponse> {
  return runScmRoute<{ cwd: string }, ScmCommitTargetCaptureResponse>({
    request: { cwd: input.cwd }, workingDirectory: input.cwd, registry: input.registry,
    onNonRepository: () => ({ success: false, errorCode: 'NOT_REPOSITORY' }),
    runWithBackend: async ({ context, selection }) => {
      // The runner's comparison can name a different repository. Only the daemon's SCM selection supplies the target.
      if (input.comparisonRepositoryRoot && (!context.detection.rootPath
        || !canonicalAbsolutePathsEqual(context.detection.rootPath, input.comparisonRepositoryRoot))) {
        return { success: false, errorCode: 'INVALID_PATH' };
      }
      return selection.backend.commitCaptureTarget
        ? selection.backend.commitCaptureTarget({ context })
        : { success: false, errorCode: 'FEATURE_UNSUPPORTED' };
    },
  });
}

function comparisonScope(sessionId?: string) {
  const sourceId = scmRpcOperationContextStorage.getStore()?.managedWorkspaceSourceId;
  const workspaceScopeKey = sourceId ? encodeRepositoryCheckpointScope(sourceId) : undefined;
  return { sessionId, workspaceScopeKey };
}

function comparisonNamespace(sessionId?: string): string {
  const account = (comparisonShelf.getStore() ?? hostScmComparisonShelf).refNamespace;
  return [account, ...resolveComparisonScopeSegments(comparisonScope(sessionId))].join('/');
}

export function resolveCapturedScmComparisonRefPrefix(input: Readonly<{ comparisonId: string; sessionId?: string }>): string {
  return `refs/happier/comparisons/${comparisonNamespace(input.sessionId)}/${input.comparisonId}/`;
}

function comparisonPath(id: string, sessionId?: string): string {
  return resolveStoredScmComparisonPath({ activeServerDir: configuration.activeServerDir, comparisonId: id, ...comparisonScope(sessionId) });
}

async function withStoredComparison<T>(input: Readonly<{ comparisonId: string; sessionId?: string }>,
  consume: (reader: StoredScmComparisonReader, sessionId: string | undefined) => Promise<T>): Promise<T> {
  return (comparisonShelf.getStore() ?? hostScmComparisonShelf).withStored(input, consume);
}

async function withHostStoredComparison<T>(input: Readonly<{ comparisonId: string; sessionId?: string }>,
  consume: (reader: StoredScmComparisonReader, sessionId: string | undefined) => Promise<T>): Promise<T> {
  let opened = false;
  try { return await withStoredScmComparison(comparisonPath(input.comparisonId, input.sessionId), reader => {
    opened = true;
    return consume(reader, input.sessionId);
  }); }
  catch (error) {
    // Never search other Session namespaces or hide a corrupt/private capture.
    if (opened || !input.sessionId || !(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
    return withStoredScmComparison(comparisonPath(input.comparisonId), reader => {
      const stored = reader.stored;
      if (stored.sessionId !== undefined || stored.comparison.source.kind === 'session'
        || stored.comparison.source.kind === 'turnCheckpoint') throw new Error('Repository capture has Session-only scope');
      return consume(reader, undefined);
    });
  }
}

/** The capture owner supplies both immutable surrounding-file endpoints to an analysis Run. */
export async function prepareCapturedScmComparisonInvestigation(requested: Readonly<{
  cwd: string; comparisonId: string; sessionId?: string; directory: string;
}>): Promise<Readonly<{ beforeDirectory: string; afterDirectory: string }>> {
  const input = withAdmittedReadScope(requested);
  const selected = readScmComparisonOperations();
  if (selected) return selected.investigate(input);
  const { captured, stored, sessionId } = await withCapturedScmComparison(input, async (qualified, reader, storageSessionId) => {
    const needsFullFiles = !reader.stored.workspaceReturn && qualified.comparison.source.kind !== 'pullRequest';
    if (!needsFullFiles) return { captured: qualified, stored: reader.stored, sessionId: storageSessionId };
    const files = [];
    for (let position = 0; position < reader.totalFiles; position++) files.push(await reader.readFile(position, 'full'));
    return {
      captured: {
        ...qualified,
        comparison: { ...qualified.comparison, inventory: { ...qualified.comparison.inventory, files } },
      },
      stored: reader.stored,
      sessionId: storageSessionId,
    };
  });
  if (stored.workspaceReturn) {
    const shelf = comparisonShelf.getStore();
    if (shelf) {
      const path = (name: string) => name === '' ? input.directory : resolveContainedWorkspaceMaterializationPath({
        workspaceRoot: input.directory, candidatePath: name, pathRepresentation: 'native_literal',
        errorMessage: 'Captured endpoint path escapes its investigation directory' });
      await shelf.materializeEndpoints({ comparisonId: input.comparisonId, sessionId }, {
        directory: async name => { await localWorkspaceSource.mkdir(path(name), { recursive: true }); },
        file: async (name, bytes) => localWorkspaceSource.writeFile(path(name), bytes),
        link: async (name, target) => {
          const linkPath = path(name);
          assertWorkspaceMaterializationSymlinkTarget({ workspaceRoot: input.directory, linkPath, target, pathRepresentation: 'native_literal' });
          await localWorkspaceSource.symlink(target, linkPath);
        },
      });
      return { beforeDirectory: join(input.directory, 'before'), afterDirectory: join(input.directory, 'after') };
    }
    if (currentWorkspaceSource().kind === 'target') throw Object.assign(
      new Error('The captured native endpoints are unavailable on this execution target'), { code: 'DIFF_UNAVAILABLE' });
    const directory = resolveStoredScmComparisonEndpointsPath(comparisonPath(input.comparisonId, sessionId));
    return { beforeDirectory: join(directory, 'before'), afterDirectory: join(directory, 'after') };
  }
  const endpoints = captured.comparison.endpoints;
  if (!endpoints.before || !endpoints.after) throw Object.assign(new Error('Captured endpoint objects are unavailable for surrounding-file investigation'), { code: 'DIFF_UNAVAILABLE' });
  // Retained pre-fix captures may contain replacement-influenced patches under
  // original object IDs. The canonical raw reader must agree with their supplied
  // evidence before a Run combines that evidence with raw surrounding files.
  if (captured.comparison.source.kind !== 'pullRequest') {
    try {
      const repository = captured.comparison.repository.rootPath;
      let index: string | undefined;
      if (captured.comparison.source.kind === 'workingTree') {
        const indexRef = `${resolveCapturedScmComparisonRefPrefix({ ...input, sessionId: stored.sessionId })}index`;
        index = stored.retainedRefs.find(ref => ref.ref === indexRef)?.oid;
        if (!index) throw new Error('Captured staged lineage is unavailable');
      }
      const groups = new Map<string, { before: string; after: string; items: Array<{ section: string; paths: string[] }> }>();
      for (const file of captured.comparison.inventory.files) {
        if (file.evidence.state !== 'available') continue;
        const sections = groupGitComparisonPatchSections(file.evidence.unifiedDiff ?? '');
        const layers = [...new Set(file.occurrences.map(change => change.layer ?? 'combined'))];
        if (sections.length !== layers.length) throw new Error('Captured file lineage is unavailable');
        const paths = file.changeKind === 'renamed' && file.previousPath ? [file.previousPath, file.path] : [file.path];
        for (const [position, { patch: section }] of sections.entries()) {
          const layer = layers[position];
          const before = index && layer !== 'staged' ? index : endpoints.before;
          const after = index && layer === 'staged' ? index : endpoints.after;
          const key = `${before}\0${after}`;
          let group = groups.get(key);
          if (!group) {
            group = { before, after, items: [] };
            groups.set(key, group);
          }
          group.items.push({ section, paths });
        }
      }
      if (groups.size > 0) {
        const created = await createScmTemporaryIndex({ cwd: repository, seed: { kind: 'tree', treeOid: endpoints.before } });
        if (!created.success) throw new Error(created.error);
        const verifyBatch = async (before: string, after: string, items: readonly Readonly<{ section: string; paths: readonly string[] }>[]) => {
          const restored = await runGitCheckpointCommand({ cwd: repository, args: ['read-tree', before], env: created.tempIndex.env });
          if (!restored.success) throw new Error(restored.stderr);
          const stdin = items.map(item => item.section.endsWith('\n') ? item.section : `${item.section}\n`).join('');
          const applied = await runGitCheckpointCommand({ cwd: repository,
            args: ['apply', '--cached', '--binary', '--unidiff-zero', '--whitespace=nowarn'], stdin, env: created.tempIndex.env });
          if (!applied.success) throw new Error(applied.stderr);
          const allPaths = [...new Set(items.flatMap(item => item.paths))];
          // Native Git proves resulting object bytes/modes and rename/deletion
          // membership. Current diff context/formatting is not a data witness.
          for (let offset = 0; offset < allPaths.length; offset += 500) {
            const chunk = allPaths.slice(offset, offset + 500);
            const witness = await runGitCheckpointCommand({ cwd: repository,
              args: ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--raw', '--no-abbrev', '-z', after,
                '--', ...chunk.map(path => `:(literal)${path}`)], env: created.tempIndex.env });
            if (!witness.success || witness.stdout !== '') throw new Error('Captured comparison evidence does not agree with its raw endpoint lineage');
          }
        };
        try {
          for (const group of groups.values()) {
            const pathCounts = new Map<string, number>();
            for (const item of group.items) {
              for (const path of new Set(item.paths)) pathCounts.set(path, (pathCounts.get(path) ?? 0) + 1);
            }
            const batchable: Array<{ section: string; paths: string[] }> = [];
            const individual: Array<{ section: string; paths: string[] }> = [];
            for (const item of group.items) {
              if (item.paths.every(path => pathCounts.get(path) === 1)) batchable.push(item);
              else individual.push(item);
            }
            if (batchable.length > 0) await verifyBatch(group.before, group.after, batchable);
            for (const item of individual) await verifyBatch(group.before, group.after, [item]);
          }
        } finally { await created.tempIndex.cleanup(); }
      }
    } catch (error) {
      throw Object.assign(new Error('Captured comparison evidence is unavailable for surrounding-file investigation', { cause: error }), { code: 'DIFF_UNAVAILABLE' });
    }
  }
  const root = input.directory;
  // The pinned investigation tree lives where the Agent reads: the admitted workspace source.
  const source = currentWorkspaceSource();
  await source.mkdir(root, { recursive: true });
  if (!(await source.lstat(root)).isDirectory()) throw Object.assign(new Error('The pinned investigation root is unavailable'), { code: 'DIFF_UNAVAILABLE' });
  const pinned = join(root, 'pinned');
  const existing = await source.lstat(pinned).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
  if (existing) {
    const before = await source.lstat(join(pinned, 'before')).catch(() => null);
    const after = await source.lstat(join(pinned, 'after')).catch(() => null);
    if (!existing.isDirectory() || !before?.isDirectory() || !after?.isDirectory()) {
      throw Object.assign(new Error('The pinned investigation directory is unavailable'), { code: 'DIFF_UNAVAILABLE' });
    }
    return { beforeDirectory: join(pinned, 'before'), afterDirectory: join(pinned, 'after') };
  }
  const directory = join(root, `preparing-${randomUUID()}`);
  await source.mkdir(directory);
  const beforeDirectory = join(directory, 'before');
  const afterDirectory = join(directory, 'after');
  try {
    for (const [endpoint, target] of [[endpoints.before, beforeDirectory], [endpoints.after, afterDirectory]] as const) {
      await materializeGitRepositoryCheckpoint({ cwd: captured.comparison.repository.rootPath, endpoint, directory: target });
    }
    await source.rename(directory, pinned);
    return { beforeDirectory: join(pinned, 'before'), afterDirectory: join(pinned, 'after') };
  } catch (error) {
    await source.rm(directory, { recursive: true, force: true });
    throw Object.assign(new Error('Captured endpoint objects are unavailable for surrounding-file investigation', { cause: error }), { code: 'DIFF_UNAVAILABLE' });
  }
}

function promptFiles(comparison: ScmComparison): ScmDiffSummaryPromptFile[] {
  const { source } = comparison;
  const evidenceSource = source.kind === 'turnCheckpoint' ? source.evidenceMode ?? source.kind : source.kind;
  return comparison.inventory.files.map((file) => ({ path: file.path, changeKind: file.changeKind,
    source: evidenceSource, confidence: file.evidence.state === 'available'
      && comparison.inventory.state === 'complete' ? 'exact' : 'best_effort',
    ...(file.binary !== null ? { binary: file.binary } : {}), ...(file.evidence.unifiedDiff !== undefined ? { unifiedDiff: file.evidence.unifiedDiff } : {}),
    ...(file.evidence.state === 'unavailable' ? { description: file.evidence.reason } : {}) }));
}

/** The capture owner resolves contextual turn selectors before publishing or reading evidence. */
export function resolveCapturedScmComparisonSource(source: ScmComparisonSource, context: Readonly<{
  sessionId?: string; turnId?: string; checkpointReceiptId?: string; turnEvidenceMode?: ScmDiffSummaryTurnEvidenceMode;
}>): ScmComparisonSource {
  if (source.kind !== 'turnCheckpoint') return source;
  const sessionId = source.sessionId ?? context.sessionId;
  const turnId = source.turnId ?? context.turnId;
  const checkpointReceiptId = source.checkpointReceiptId ?? context.checkpointReceiptId;
  return { ...source, ...(sessionId ? { sessionId } : {}), ...(turnId ? { turnId } : {}),
    ...(checkpointReceiptId ? { checkpointReceiptId } : {}), evidenceMode: source.evidenceMode ?? context.turnEvidenceMode ?? 'checkpoint' };
}

type ReadCapturedScmComparisonInput = Readonly<{
  cwd: string; comparisonId: string; sessionId?: string; source?: ScmComparisonSource;
  turnId?: string; checkpointReceiptId?: string; turnEvidenceMode?: ScmDiffSummaryTurnEvidenceMode;
}>;

async function resolveCanonicalGitCommonDir(cwd: string): Promise<string | null> {
  const result = await runGitCheckpointCommand({ cwd, args: ['--no-replace-objects', 'rev-parse', '--git-common-dir'] });
  if (!result.success) return null;
  const raw = result.stdout.trim();
  if (!raw) return null;
  const source = currentWorkspaceSource();
  const addressed = isAbsolute(raw) ? source.commandPaths?.fromCommandPath(raw) ?? raw : resolve(cwd, raw);
  return await source.realpath(addressed).catch(() => null);
}

async function sharesGitCommonDir(leftCwd: string, rightCwd: string): Promise<boolean> {
  const [left, right] = await Promise.all([
    resolveCanonicalGitCommonDir(leftCwd),
    resolveCanonicalGitCommonDir(rightCwd),
  ]);
  return left !== null && left === right;
}

async function qualifyCapturedScmComparison(input: ReadCapturedScmComparisonInput, stored: StoredScmComparison,
  storageSessionId: string | undefined): Promise<CapturedScmComparison> {
  const projectedSourceIdentity = (source: ScmComparisonSource) => buildScmComparisonIdentity({ source,
    repositoryRootPath: stored.comparison.repository.rootPath, beforeOid: stored.comparison.endpoints.before,
    afterOid: stored.comparison.endpoints.after, sessionId: stored.sessionId, turnId: stored.metadata.turnId,
    checkpointReceiptId: stored.metadata.checkpointReceiptId, turnEvidenceMode: stored.metadata.turnEvidenceMode });
  const requestedSource = input.source ? ScmComparisonSourceSchema.parse(input.source) : undefined;
  const context = await resolveGitCheckpointBackendContext({ cwd: input.cwd });
  const requestedRoot = context?.detection.rootPath ?? resolve(input.cwd);
  const sameRepository = requestedRoot === stored.comparison.repository.rootPath
    || (context !== null && await sharesGitCommonDir(requestedRoot, stored.comparison.repository.rootPath));
  if (!sameRepository
    || stored.comparison.id !== input.comparisonId || stored.metadata.sourceKey !== input.comparisonId
    || stored.sessionId !== storageSessionId
    || ((requestedSource?.kind === 'session' || requestedSource?.kind === 'turnCheckpoint')
      && requestedSource.sessionId !== undefined && requestedSource.sessionId !== stored.sessionId)
    || (requestedSource && projectedSourceIdentity(requestedSource) !== projectedSourceIdentity(stored.comparison.source))
    || (requestedSource?.kind === 'pullRequest' && (
      (requestedSource.locator.baseOid !== undefined && requestedSource.locator.baseOid !== stored.comparison.pullRequest?.baseOid)
      || (requestedSource.locator.headOid !== undefined && requestedSource.locator.headOid !== stored.comparison.endpoints.after)))
    || (input.turnId && input.turnId !== stored.metadata.turnId)
    || (input.checkpointReceiptId && input.checkpointReceiptId !== stored.metadata.checkpointReceiptId)
    || (input.turnEvidenceMode && input.turnEvidenceMode !== stored.metadata.turnEvidenceMode)) {
    throw Object.assign(new Error('Captured comparison does not belong to this repository, session and source'), { code: 'DIFF_UNAVAILABLE' });
  }
  // Older captures retained these resolved selectors beside a bare source. Qualify their
  // read projection without changing comparison/occurrence identities or persisted marks.
  const source = resolveCapturedScmComparisonSource(stored.comparison.source, { sessionId: stored.sessionId,
    turnId: stored.metadata.turnId, checkpointReceiptId: stored.metadata.checkpointReceiptId,
    turnEvidenceMode: stored.metadata.turnEvidenceMode });
  const comparison = { ...stored.comparison, source };
  return { metadata: { ...stored.metadata, source }, comparison, files: [] };
}

async function withCapturedScmComparison<T>(input: ReadCapturedScmComparisonInput,
  consume: (captured: CapturedScmComparison, reader: StoredScmComparisonReader, storageSessionId: string | undefined) => Promise<T>): Promise<T> {
  try {
    return await withStoredComparison(input, async (reader, sessionId) => {
      // Validate the retained authority once before disclosing selected records.
      const captured = await qualifyCapturedScmComparison(input, reader.stored, sessionId);
      return await consume(captured, reader, sessionId);
    });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'DIFF_UNAVAILABLE') throw error;
    throw Object.assign(new Error('Captured comparison evidence is unavailable', { cause: error }), { code: 'DIFF_UNAVAILABLE' });
  }
}

async function readCapturedFiles(input: ReadCapturedScmComparisonInput, kind: 'full' | 'index', path?: string): Promise<CapturedScmComparison> {
  return withCapturedScmComparison(input, async (captured, reader) => {
    const files = [];
    if (path !== undefined) {
      const position = await reader.findFile(path);
      if (position !== undefined) files.push(await reader.readFile(position, kind));
    } else {
      for (let position = 0; position < reader.totalFiles; position++) files.push(await reader.readFile(position, kind));
    }
    const comparison = { ...captured.comparison, inventory: { ...captured.comparison.inventory, files } };
    return { ...captured, comparison, files: kind === 'full' ? promptFiles(comparison) : [] };
  });
}

/**
 * A detached Workflow Run reads in its admitted origin Session's namespace: the
 * same selector, namespace and qualification as its starter's direct read of
 * that Session. An explicit selector wins; there is no other fallback.
 */
function withAdmittedReadScope<Input extends Readonly<{ sessionId?: string }>>(input: Input): Input {
  if (input.sessionId) return input;
  const sessionId = readScmWorkflowOriginSessionId();
  return sessionId ? { ...input, sessionId } : input;
}

export async function readCapturedScmComparison(requested: ReadCapturedScmComparisonInput): Promise<CapturedScmComparison> {
  const input = withAdmittedReadScope(requested);
  const selected = readScmComparisonOperations();
  if (selected) return selected.read(input);
  return readCapturedFiles(input, 'full');
}

export async function readCapturedScmComparisonIndex(requested: ReadCapturedScmComparisonInput): Promise<CapturedScmComparison> {
  const input = withAdmittedReadScope(requested);
  const selected = readScmComparisonOperations();
  if (selected) return selected.index(input);
  return readCapturedFiles(input, 'index');
}

export async function readCapturedScmComparisonPage(requested: ReadCapturedScmComparisonInput & Readonly<{
  projection: NonNullable<ScmComparisonCaptureInput['projection']>;
}>): Promise<ScmComparisonCaptureOutput> {
  const input = withAdmittedReadScope(requested);
  const selected = readScmComparisonOperations();
  if (selected) return selected.page(input);
  return withCapturedScmComparison(input, async (captured, reader) => {
    if (input.projection.openEndpoints) {
      const { endpoints, inventory, repository } = captured.comparison;
      try {
        if (reader.stored.workspaceReturn || !endpoints.before || !endpoints.after || inventory.state !== 'complete') {
          throw new Error(inventory.reasons.join('\n') || 'The captured comparison has no complete Git endpoints');
        }
        await assertReadableGitRepositoryCheckpointTrees({
          cwd: repository.rootPath, endpoints: [endpoints.before, endpoints.after],
        });
      } catch (error) {
        throw Object.assign(new Error(error instanceof Error ? error.message : 'The captured endpoint objects are unavailable'),
          { code: 'DIFF_UNAVAILABLE' });
      }
    }
    const position = input.projection.path ? await reader.findFile(input.projection.path) : undefined;
    const filtered = Boolean(input.projection.path);
    return projectCapturedComparisonIndex(captured, {
      totalFiles: filtered ? (position === undefined ? 0 : 1) : reader.totalFiles,
      cursor: input.projection.cursor,
      limit: input.projection.limit,
      readFile: index => reader.readFile(filtered ? position! : index, 'index'),
    });
  });
}

export async function readCapturedScmComparisonFile(requested: ReadCapturedScmComparisonInput & Readonly<{ path: string }>): Promise<CapturedScmComparison> {
  const input = withAdmittedReadScope(requested);
  const selected = readScmComparisonOperations();
  if (selected) return selected.file(input);
  return readCapturedFiles(input, 'full', input.path);
}

/** Explicit captured-comparison deletion disposes only pins recorded by this owner. */
export async function deleteCapturedScmComparison(input: Readonly<{
  cwd: string; comparisonId: string; sessionId?: string;
}>): Promise<void> {
  const selected = readScmComparisonOperations();
  if (selected) return selected.delete(input);
  const stored = await withCapturedScmComparison(input, async (_captured, reader) => reader.stored);
  const prefix = resolveCapturedScmComparisonRefPrefix(input);
  // Validate every target before deleting any of them; session checkpoint pins are never targets.
  for (const retained of stored.retainedRefs) {
    if (['before', 'after', 'index'].some((role) => retained.ref === `${prefix}${role}`)) continue;
    const captureId = retained.ref.split('/')[5];
    const temporary = captureId && /^[a-f0-9-]{36}$/.test(captureId)
      ? buildRepositoryCheckpointRefs({ scopeId: `comparison:${captureId}:${stored.comparison.repository.rootPath}`, turnId: captureId }).turnFinal : undefined;
    if (!temporary || temporary.ref !== retained.ref) throw new Error('Saved comparison pin is outside its owned namespace');
  }
  for (const retained of stored.retainedRefs) {
    const removed = await runGitCheckpointCommand({ cwd: stored.comparison.repository.rootPath,
      args: ['update-ref', '-d', retained.ref, retained.oid] });
    if (!removed.success) throw new Error(removed.stderr || 'Saved comparison pin could not be deleted');
  }
  await (comparisonShelf.getStore() ?? hostScmComparisonShelf).remove(input, stored);
}

type Layer = 'staged' | 'unstaged' | 'untracked' | 'combined';
type ComparisonFileEvidence = GitComparisonFile & Readonly<{ layer?: Layer }>;
function inventoryFiles(id: string, files: readonly ComparisonFileEvidence[]): ScmComparisonFile[] {
  let alias = 0;
  const positions = new Map<string, number>();
  const layeredFiles = files.map((file) => {
    const hunks = parseUnifiedDiffHunks(file.unifiedDiff ?? '');
    const occurrenceScope = JSON.stringify([file.path, file.previousPath ?? null, file.layer ?? 'combined']);
    const occurrences = (hunks.length ? hunks : [null]).map((hunk) => {
      const position = positions.get(occurrenceScope) ?? 0;
      positions.set(occurrenceScope, position + 1);
      const before = { startLine: hunk?.oldStart ?? 0, lineCount: hunk?.oldLines ?? 0 };
      const after = { startLine: hunk?.newStart ?? 0, lineCount: hunk?.newLines ?? 0 };
      return {
      id: `${id}:${JSON.stringify([file.path, file.previousPath ?? null, file.layer ?? 'combined',
        hunk ? 'hunk' : 'metadata', file.unavailableReason ? 'unavailable' : 'available', before, after, position])}`,
      alias: `c${++alias}`, path: file.path,
      ...(file.previousPath ? { previousPath: file.previousPath } : {}),
      ...(file.beforeBlobId ? { beforeBlobId: file.beforeBlobId } : {}),
      ...(file.afterBlobId ? { afterBlobId: file.afterBlobId } : {}),
      before, after,
      position, ...(file.layer ? { layer: file.layer } : {}),
      evidence: file.unavailableReason ? { state: 'unavailable' as const, reason: file.unavailableReason } : { state: 'available' as const },
    }; });
    return { path: file.path, ...(file.previousPath ? { previousPath: file.previousPath } : {}), changeKind: file.changeKind,
      binary: file.binary, ...classifyScmChangePath(file.path),
      ...(file.beforeBlobId ? { beforeBlobId: file.beforeBlobId } : {}), ...(file.afterBlobId ? { afterBlobId: file.afterBlobId } : {}),
      evidence: file.unavailableReason ? { state: 'unavailable' as const, reason: file.unavailableReason,
        ...(file.unifiedDiff ? { unifiedDiff: file.unifiedDiff } : {}) }
        : { state: 'available' as const, unifiedDiff: file.unifiedDiff ?? '' }, occurrences };
  });
  const byPath = new Map<string, ScmComparisonFile>();
  for (const file of layeredFiles) {
    const previous = byPath.get(file.path);
    if (!previous) { byPath.set(file.path, file); continue; }
    const reasons = [previous.evidence, file.evidence].flatMap((evidence) => evidence.state === 'unavailable' ? [evidence.reason] : []);
    const unifiedDiff = [previous.evidence, file.evidence].map((evidence) => evidence.unifiedDiff ?? '').join('');
    byPath.set(file.path, { ...previous, afterBlobId: file.afterBlobId,
      binary: previous.binary === true || file.binary === true ? true : previous.binary === null || file.binary === null ? null : false,
      changeKind: previous.changeKind === 'deleted' && file.changeKind === 'added' ? 'modified' : previous.changeKind,
      evidence: reasons.length ? { state: 'unavailable', reason: reasons.join('\n'), ...(unifiedDiff ? { unifiedDiff } : {}) }
        : { state: 'available', unifiedDiff },
      occurrences: [...previous.occurrences, ...file.occurrences] });
  }
  return [...byPath.values()];
}

async function revision(cwd: string, selector: string, env?: Parameters<typeof runGitCheckpointCommand>[0]['env']): Promise<string> {
  const result = await runGitCheckpointCommand({ cwd, env, args: ['rev-parse', '--verify', '--end-of-options', `${selector}^{commit}`] });
  if (!result.success || !result.stdout.trim()) throw new Error(result.stderr || 'Comparison endpoint is unavailable');
  return result.stdout.trim();
}
async function readCommitComparisonEndpoints(cwd: string, commit: string, parent?: string, exact = false) {
  const env = exact ? { GIT_NO_LAZY_FETCH: '1' } : undefined;
  const after = await revision(cwd, commit, env);
  if (exact && after !== commit) throw new Error('The recorded checkpoint commit is unavailable');
  // Git's revision walk omits a shallow commit's parents. The commit header retains them.
  const commitObject = await runGitCheckpointCommand({ cwd, env, args: ['cat-file', 'commit', after] });
  if (!commitObject.success) throw new Error(commitObject.stderr || 'Commit parent evidence is unavailable');
  const [headers] = commitObject.stdout.split('\n\n', 1);
  const parentOids = headers.split('\n').filter(line => line.startsWith('parent ')).map(line => line.slice('parent '.length));
  if (parent) {
    const before = /^\d+$/.test(parent) ? parentOids[Number(parent) - 1] : await revision(cwd, parent, env);
    if (!before || !parentOids.includes(before)) throw new Error('Selected commit parent does not belong to this commit');
    return { before, after };
  }
  if (parentOids.length > 1 && !exact) throw new Error('Merge commits require an explicitly selected parent');
  return { before: parentOids[0] ?? await emptyTree(cwd), after };
}
async function emptyTree(cwd: string): Promise<string> {
  const result = await runGitCheckpointCommand({ cwd, args: ['hash-object', '-w', '-t', 'tree', '--stdin'], stdin: '' });
  if (!result.success) throw new Error(result.stderr || 'Empty-tree comparison is unavailable');
  return result.stdout.trim();
}

/** Read the pending Git tree used to validate an accepted commit-plan step. */
export async function captureScmPendingTree(cwd: string): Promise<string> {
  const context = await resolveGitCheckpointBackendContext({ cwd });
  if (!context?.detection.rootPath) throw new Error('Pending evidence requires a Git repository');
  const pending = await gitCheckpointAdapter.readTree(context);
  if (!pending.success) throw new Error(pending.error);
  return pending.treeSha;
}

async function readWorkingTreeComparisonBase(rootPath: string, captureTarget: () => Promise<ScmCommitTargetCaptureResponse>) {
  const capturedTarget = await captureTarget();
  if (capturedTarget.success) {
    const { headOid, ref, baseTreeOid } = capturedTarget.target;
    return { before: headOid ?? baseTreeOid, baseTreeOid, commitTarget: { headOid, ref } };
  }
  // Read-only evidence remains available without a commit-capable backend.
  const head = await runGitCheckpointCommand({ cwd: rootPath, args: ['rev-parse', '--verify', 'HEAD^{commit}'] });
  if (head.success) return { before: head.stdout.trim(), commitTarget: undefined };
  const baseTreeOid = await emptyTree(rootPath);
  return { before: baseTreeOid, baseTreeOid, commitTarget: undefined };
}

function readWorkingTreeComparisonIndex(rootPath: string, options: { indexPath?: string; allowUnmerged?: false }): Promise<string>;
function readWorkingTreeComparisonIndex(rootPath: string, options: { indexPath?: string; allowUnmerged: true }): Promise<string | undefined>;
async function readWorkingTreeComparisonIndex(rootPath: string, options: { indexPath?: string; allowUnmerged?: boolean }): Promise<string | undefined> {
  // Git write-tree can update the index's cache tree and take its lock.
  const snapshot = await createGitCheckpointTemporaryIndex({ cwd: rootPath, indexPath: options.indexPath });
  if (!snapshot.success) {
    logger.warn('[SCM] Could not snapshot the staged comparison index', { reason: snapshot.reason });
    throw new Error('Staged comparison endpoint is unavailable');
  }

  const { env, cleanup } = snapshot.tempIndex;
  try {
    const index = await runGitCheckpointCommand({ cwd: rootPath, env, args: [...GIT_CHECKPOINT_TEMPORARY_INDEX_ARGS, 'write-tree'] });
    const oid = index.stdout.trim();
    if (index.success && oid) return oid;
    if (!index.success && options.allowUnmerged) {
      // An unmerged index cannot match a captured tree, but the retained diff is still usable.
      const unmerged = await runGitCheckpointCommand({ cwd: rootPath, env, args: ['ls-files', '--unmerged'] });
      if (unmerged.success && unmerged.stdout.length > 0) return undefined;
    }
    logger.warn('[SCM] Could not write the staged comparison tree', { exitCode: index.exitCode });
    throw new Error('Staged comparison endpoint is unavailable');
  } finally {
    await cleanup().catch(() => logger.warn('[SCM] Could not remove the temporary comparison index'));
  }
}

/**
 * The current checkout identity and index status, without enumerating diffs or retaining a comparison.
 * A staged comparison ends in the checkout only when nothing else is pending.
 */
export async function readCurrentWholeWorkingTreeComparison(input: Readonly<{
  cwd: string; area?: ScmDiffArea; registry?: ScmBackendRegistry;
}>): Promise<Readonly<{ id: string; treeOid: string; hasStagedChanges?: boolean }> | undefined> {
  const context = await resolveGitCheckpointBackendContext({ cwd: input.cwd });
  const rootPath = context?.detection.rootPath;
  if (!context || !rootPath) return undefined;
  const { before, baseTreeOid, commitTarget } = await readWorkingTreeComparisonBase(rootPath, () =>
    captureScmComparisonCommitTarget({ cwd: rootPath, registry: input.registry }));
  if (commitTarget?.headOid === null) return undefined;
  const indexOid = await readWorkingTreeComparisonIndex(rootPath, { indexPath: context.checkpointGitPaths?.index, allowUnmerged: true });
  if (!indexOid) return undefined;
  const pending = await gitCheckpointAdapter.readTree(context);
  if (!pending.success) throw new Error(pending.error);
  let headTreeOid = baseTreeOid;
  if (!headTreeOid && input.area === 'pending') {
    // When commit-target capture is unavailable, compare two trees using the commit already read above.
    const tree = await runGitCheckpointCommand({ cwd: rootPath,
      args: ['--no-replace-objects', 'rev-parse', '--verify', '--end-of-options', `${before}^{tree}`] });
    if (tree.success) headTreeOid = tree.stdout.trim() || undefined;
  }
  const id = buildScmComparisonIdentity({ source: { kind: 'workingTree', ...(input.area ? { area: input.area } : {}) },
    repositoryRootPath: rootPath, beforeOid: input.area === 'pending' ? indexOid : before, afterOid: pending.treeSha, indexOid });
  return { id, treeOid: pending.treeSha, ...(input.area === 'pending' && headTreeOid ? { hasStagedChanges: headTreeOid !== indexOid } : {}) };
}

export async function captureScmComparison(input: CaptureScmComparisonInput): Promise<CapturedScmComparison> {
  const selected = readScmComparisonOperations();
  if (selected) return selected.capture(input);
  return runWithScmCommandOperation(input.signal, () => captureComparison(input));
}

async function captureComparison(input: CaptureScmComparisonInput): Promise<CapturedScmComparison> {
  input.signal?.throwIfAborted();
  const source = ScmComparisonSourceSchema.parse(input.source);
  const evidenceMode = source.kind === 'turnCheckpoint' ? source.evidenceMode ?? input.turnEvidenceMode ?? 'checkpoint' : undefined;
  // Exact comparisons attest existing objects; promisor fallback is not fetch authority.
  const rangeEnvironment = source.kind === 'revisionRange' || evidenceMode === 'committed' ? { GIT_NO_LAZY_FETCH: '1' } : undefined;
  if ((source.kind === 'session' || source.kind === 'turnCheckpoint') && input.sessionId && source.sessionId && source.sessionId !== input.sessionId) {
    throw Object.assign(new Error('Comparison session does not match the authenticated session'), { code: 'CHECKPOINT_NOT_FOUND' });
  }
  const context = await resolveGitCheckpointBackendContext({ cwd: input.cwd });
  const rootPath = context?.detection.rootPath ?? resolve(input.cwd);
  const sessionId = source.kind === 'session' || source.kind === 'turnCheckpoint' ? input.sessionId ?? source.sessionId : input.sessionId;
  const captureId = randomUUID();
  const reasons: string[] = [];
  let state: ScmComparison['inventory']['state'] = 'complete';
  let enumerationComplete: boolean | undefined;
  let before: string | undefined;
  let after: string | undefined;
  let indexOid: string | undefined;
  let commitTarget: ScmComparison['commitTarget'];
  let pullRequest: ScmComparison['pullRequest'];
  let evidenceIdentity: string | undefined;
  let files: ComparisonFileEvidence[] = [];
  let attributionScope: ScmComparison['attributionScope'] = 'unknown';
  let freshness: ScmComparison['freshness'] = 'current';
  let unavailableCode: ScmComparison['inventory']['unavailableCode'];
  const temporaryRefs: Array<{ checkpointRef: RepositoryCheckpointRef; expectedOid: string }> = [];
  let turnId = source.kind === 'turnCheckpoint' ? source.turnId ?? input.turnId : undefined;
  const receiptId = source.kind === 'turnCheckpoint' ? source.checkpointReceiptId ?? input.checkpointReceiptId : undefined;
  try {
    if (source.kind !== 'pullRequest' && !context?.detection.rootPath) {
      throw createActionExecuteFailureError({
        ok: false, errorCode: SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY,
        error: 'Git comparison evidence is unavailable outside a Git repository',
      });
    }
    const snapshot = async (): Promise<string> => {
      const checkpointRef = buildRepositoryCheckpointRefs({ scopeId: `comparison:${captureId}:${rootPath}`, turnId: captureId }).turnFinal;
      if (!checkpointRef) throw new Error('Comparison checkpoint ref is unavailable');
      if (!context) throw new Error('Git comparison capture is unavailable');
      const captured = await gitCheckpointAdapter.capture({ context, checkpointRef });
      if (!captured.success) throw new Error(captured.error);
      temporaryRefs.push({ checkpointRef, expectedOid: captured.commitSha });
      return captured.treeSha;
    };
    if (source.kind === 'pullRequest') {
      const hosted = await readPullRequestComparison({ source, readPage: input.readPullRequestComparisonPage,
        cwd: context?.detection.rootPath ?? undefined });
      before = hosted.before; after = hosted.after; files = [...hosted.files];
      pullRequest = hosted.pullRequest;
      reasons.push(...hosted.reasons); state = hosted.state; freshness = hosted.freshness;
    } else if (source.kind === 'session') {
      if (!sessionId) throw new Error('Session comparison requires an authenticated session');
      const scopeId = `${sessionId}:${rootPath}`;
      let initial = await readRepositoryCheckpointInitialEvidence({ cwd: rootPath, scopeId });
      if ((!initial || (initial.state === 'unavailable' && initial.recoverable)) && input.readTranscriptPage) {
        await recoverRepositoryCheckpointEvidence({ cwd: rootPath, scopeId, sessionId, readTranscriptPage: input.readTranscriptPage });
        initial = await readRepositoryCheckpointInitialEvidence({ cwd: rootPath, scopeId });
      }
      if (!initial || initial.state !== 'available') {
        // No start was ever saved, and recovery found none. A capture that failed keeps its own reason.
        if (!initial || initial.recoverable) unavailableCode = 'session_start_not_saved';
        throw new Error(initial?.reason ?? 'Initial pre-dispatch checkpoint is unavailable; inspect individual turns');
      }
      before = await revision(rootPath, initial.ref);
      if (before !== initial.commitSha) throw new Error('Initial checkpoint no longer matches its retained receipt');
      after = await snapshot();
    } else if (source.kind === 'turnCheckpoint') {
      if (!sessionId || (!turnId && !receiptId)) throw new Error('Turn comparison requires authenticated session and turn or receipt selectors');
      const scopeId = `${sessionId}:${rootPath}`;
      const readTurn = () => turnId ? readRepositoryCheckpointTurnEvidence({ cwd: rootPath, scopeId, turnId })
        : findRepositoryCheckpointTurnEvidenceByReceipt({ cwd: rootPath, scopeId, receiptId: receiptId! });
      let turn = await readTurn();
      if ((!turn || evidenceMode === 'agent_reported') && input.readTranscriptPage) {
        await recoverRepositoryCheckpointEvidence({ cwd: rootPath, scopeId, sessionId, readTranscriptPage: input.readTranscriptPage });
        turn = await readTurn();
      }
      turnId ??= turn?.turnId;
      if (!turn || turn.sessionId !== sessionId || turn.turnId !== turnId) throw new Error('Canonical turn evidence is unavailable');
      const checkpoint = turn.repositoryCheckpoint;
      if (receiptId && !checkpoint?.receipts.some((receipt) => receipt.id === receiptId || receipt.ref === receiptId)) throw new Error('Canonical turn checkpoint receipt was not found');
      attributionScope = checkpoint?.attributionScope ?? 'unknown';
      if (evidenceMode === 'committed') {
        const commit = checkpoint?.scopeId === scopeId ? checkpoint.turnCommitSha : undefined;
        if (!commit) throw new Error('The triggering turn did not retain a checkpoint commit');
        ({ before, after } = await readCommitComparisonEndpoints(rootPath, commit, undefined, true));
      } else if (evidenceMode === 'agent_reported') {
        const reported = turn.files.filter((file) => sourceBelongsToTurnEvidenceScope(file.source, 'agent_reported'));
        evidenceIdentity = JSON.stringify([turn.provider, turn.seqRange, reported]);
        files = reported.map((file) => ({ path: file.filePath,
          ...(file.previousFilePath ? { previousPath: file.previousFilePath } : {}), changeKind: file.changeKind,
          binary: file.binary ?? false, ...(file.unifiedDiff ? { unifiedDiff: file.unifiedDiff } : {}),
          ...(file.truncated ? { unavailableReason: 'Canonical agent-reported fragment was truncated before capture' }
            : !file.unifiedDiff ? { unavailableReason: 'Canonical agent-reported tool did not retain textual diff evidence' } : {}) }));
        if (!files.length) throw new Error('Canonical agent-reported evidence for this turn is unavailable');
        reasons.push('Agent-reported tool fragments do not establish complete repository endpoints');
        reasons.push(...files.flatMap((file) => file.unavailableReason ? [`${file.path}: ${file.unavailableReason}`] : []));
        state = 'incomplete';
      } else if (turnId && turn.toolFreeStartCommitSha) {
        const { turnStart } = buildRepositoryCheckpointRefs({ scopeId, turnId });
        if (!turnStart || await revision(rootPath, turnStart.ref) !== turn.toolFreeStartCommitSha) {
          throw new Error('Tool-free turn no longer matches its retained opening checkpoint');
        }
        // The lifecycle proved the empty inventory without taking a final snapshot.
        // Leave the endpoints absent so the comparison grants no restore authority.
        evidenceIdentity = JSON.stringify(['tool-free', turn.toolFreeStartCommitSha]);
      } else {
        if (!checkpoint || checkpoint.scopeId !== scopeId) throw new Error('Canonical turn checkpoint receipt is unavailable');
        if (checkpoint.unavailableReason) throw new Error(`Canonical turn checkpoint is unavailable (${checkpoint.unavailableReason})`);
        if (!checkpoint.startRef || !checkpoint.finalRef
          || !parseRepositoryCheckpointRef({ scopeId, ref: checkpoint.startRef })
          || !parseRepositoryCheckpointRef({ scopeId, ref: checkpoint.finalRef })) throw new Error('Canonical turn checkpoint endpoints are unavailable');
        before = await revision(rootPath, checkpoint.startRef); after = await revision(rootPath, checkpoint.finalRef);
        for (const [ref, oid] of [[checkpoint.startRef, before], [checkpoint.finalRef, after]] as const) {
          const receipt = checkpoint.receipts.find((item) => item.ref === ref && item.commitSha);
          if (!receipt || receipt.commitSha !== oid) throw new Error('Turn checkpoint object does not match its canonical receipt');
        }
      }
    } else if (source.kind === 'revisionRange') {
      before = await revision(rootPath, source.baseOid, rangeEnvironment);
      after = await revision(rootPath, source.headOid, rangeEnvironment);
      if (before !== source.baseOid || after !== source.headOid) throw new Error('Immutable comparison endpoints did not match the requested range');
    } else if (source.kind === 'branch') {
      after = await revision(rootPath, source.head);
      const base = await revision(rootPath, source.base);
      const mergeBase = await runGitCheckpointCommand({ cwd: rootPath, args: ['merge-base', base, after] });
      if (!mergeBase.success || !mergeBase.stdout.trim()) throw new Error(mergeBase.stderr || 'Branch merge base is unavailable');
      before = mergeBase.stdout.trim();
    } else if (source.kind === 'commit') {
      ({ before, after } = await readCommitComparisonEndpoints(rootPath, source.commit, source.parent));
    } else if (source.baseOid) {
      // A correction can commit and leave more edits pending. Compare the exact
      // resulting tree with the Review's retained base across both kinds of change.
      before = source.baseOid;
      after = await snapshot();
      const read = await readGitComparisonFiles({ cwd: rootPath, before, after });
      files = [...read.files];
      reasons.push(...read.reasons);
      enumerationComplete = read.enumerationComplete;
      if (!read.enumerationComplete) state = files.length ? 'incomplete' : 'unavailable';
    } else {
      ({ before, commitTarget } = await readWorkingTreeComparisonBase(rootPath, () => input.captureCommitTarget
        ? input.captureCommitTarget(rootPath)
        : captureScmComparisonCommitTarget({ cwd: rootPath, registry: input.registry })));
      const area = source.area ?? 'both';
      if (input.commitSelection && context) {
        const { paths, patches } = input.commitSelection;
        const selected = await gitCheckpointAdapter.captureCommitSelectionTree(context, {
          baseTree: before,
          selection: { ...(paths.length ? { scope: { kind: 'paths', include: paths } } : {}), patches },
          reportCleanupFailure: diagnostic => logger.debug('Failed to remove commit selection index', { diagnostic }),
        });
        if (!selected.success) throw createActionExecuteFailureError({
          ok: false, errorCode: selected.errorCode, error: selected.error ?? 'Commit selection is unavailable',
        });
        indexOid = selected.treeOid;
      } else {
        indexOid = await readWorkingTreeComparisonIndex(rootPath, { indexPath: context?.checkpointGitPaths?.index });
      }
      after = area === 'included' ? indexOid : await snapshot();
      if (area === 'pending') before = indexOid;
      const staged = area === 'pending' ? undefined : await readGitComparisonFiles({ cwd: rootPath, before, after: indexOid });
      const unstaged = area === 'included' ? undefined : await readGitComparisonFiles({ cwd: rootPath, before: indexOid, after });
      files = [...(staged?.files ?? []).map((file) => ({ ...file, layer: 'staged' as const })),
        ...(unstaged?.files ?? []).map((file) => ({ ...file, layer: file.beforeBlobId ? 'unstaged' as const : 'untracked' as const }))];
      reasons.push(...(staged?.reasons ?? []), ...(unstaged?.reasons ?? []));
      if (staged?.enumerationComplete === false || unstaged?.enumerationComplete === false) state = files.length ? 'incomplete' : 'unavailable';
    }
    if (source.kind !== 'workingTree' && source.kind !== 'pullRequest' && before && after) {
      const read = await readGitComparisonFiles({ cwd: rootPath, before, after, env: rangeEnvironment });
      if (source.kind === 'revisionRange') enumerationComplete = read.enumerationComplete;
      files = [...read.files]; reasons.push(...read.reasons);
      if (!read.enumerationComplete) {
        if (evidenceMode === 'committed') throw new Error('Files for the triggering checkpoint commit are unavailable');
        state = files.length ? 'incomplete' : 'unavailable';
      }
    }
    if (reasons.length && state === 'complete') state = 'incomplete';
  } catch (error) {
    input.signal?.throwIfAborted();
    if (isActionExecuteFailure(error)) throw error;
    if (evidenceMode === 'committed') {
      throw Object.assign(new Error('The triggering turn’s checkpoint commit is unavailable', { cause: error }), { code: 'CHECKPOINT_UNAVAILABLE' });
    }
    reasons.push(error instanceof Error ? error.message : 'Comparison evidence is unavailable'); state = files.length ? 'incomplete' : 'unavailable';
  }
  if (source.kind === 'turnCheckpoint' && state === 'unavailable') unavailableCode = 'turn_checkpoint_unavailable';
  const identity = { source, repositoryRootPath: rootPath, beforeOid: before, afterOid: after, indexOid,
    ...((source.kind === 'session' || source.kind === 'turnCheckpoint') && sessionId ? { sessionId } : {}),
    turnId, checkpointReceiptId: receiptId, turnEvidenceMode: evidenceMode, evidenceIdentity };
  const id = buildScmComparisonIdentity(identity);
  const capturedSource = resolveCapturedScmComparisonSource(source, { sessionId, turnId, checkpointReceiptId: receiptId, turnEvidenceMode: evidenceMode });
  const comparison = ScmComparisonSchema.parse({ id, source: capturedSource, repository: { rootPath },
    ...(commitTarget ? { commitTarget } : {}),
    endpoints: { ...(before ? { before } : {}), ...(after ? { after } : {}) },
    ...(pullRequest ? { pullRequest } : {}),
    inventory: { state, ...(enumerationComplete === undefined ? {} : { enumerationComplete }),
      files: inventoryFiles(id, files), reasons, ...(unavailableCode ? { unavailableCode } : {}) }, freshness, attributionScope });
  const metadata: ScmDiffSummaryMetadata = { source: capturedSource,
    sourceKey: comparison.id,
    ...(turnId ? { turnId } : {}), ...(receiptId ? { checkpointReceiptId: receiptId } : {}),
    ...(evidenceMode ? { turnEvidenceMode: evidenceMode } : {}), contentConfidence: state === 'complete' ? 'exact' : 'unavailable', attributionScope };
  const retainedRefs: Array<{ ref: string; oid: string }> = [];
  for (const [role, oid] of [['before', before], ['after', after], ['index', indexOid]] as const) {
    if (!oid || source.kind === 'pullRequest') continue;
    const ref = `${resolveCapturedScmComparisonRefPrefix({ comparisonId: id, sessionId })}${role}`;
    retainedRefs.push({ ref, oid });
  }
  const pinRefs = async (disposeTemporary: boolean) => {
    const previous = await runGitCheckpointCommand({ cwd: rootPath, env: rangeEnvironment,
      args: ['for-each-ref', '--format=%(refname) %(objectname)', resolveCapturedScmComparisonRefPrefix({ comparisonId: id, sessionId })] });
    if (!previous.success) throw new Error(previous.stderr || 'Comparison endpoints could not be read');
    const existing = new Map(previous.stdout.trim().split('\n').filter(Boolean).map(line => {
      const [ref, oid] = line.split(' ');
      return [ref, oid] as const;
    }));
    const commands = retainedRefs.map(({ ref, oid }) => {
      const previousOid = existing.get(ref);
      if (previousOid && previousOid !== oid) throw new Error('Retained comparison endpoint conflicts with its exact identity');
      return `${previousOid ? 'verify' : 'create'} ${ref} ${oid}`;
    });
    if (disposeTemporary) commands.push(...temporaryRefs.map(temporary => `delete ${temporary.checkpointRef.ref} ${temporary.expectedOid}`));
    return runGitCheckpointCommand({ cwd: rootPath, env: rangeEnvironment, args: ['update-ref', '--stdin'],
      stdin: ['start', ...commands, 'prepare', 'commit', ''].join('\n') });
  };
  try {
  if (retainedRefs.length) {
    const pinned = await pinRefs(true);
    if (pinned.success) temporaryRefs.length = 0;
    else {
      // A concurrent identical capture can win creation, or temporary cleanup can fail.
      // Re-read once and pin without disposal; the existing cleanup path retains any refused temporary ref.
      const recovered = await pinRefs(false);
      if (!recovered.success) throw new Error(pinned.stderr || 'Comparison endpoint could not be retained');
    }
  }
  await writeComparison({ comparisonId: id, sessionId }, StoredScmComparisonSchema.parse({
    ...(sessionId ? { sessionId } : {}), comparison, metadata, retainedRefs }), identity);
  let retainedTemporary = false;
  for (const temporary of temporaryRefs) {
    try { await disposeOwnedRepositoryCheckpointRef({ cwd: rootPath, ...temporary }); }
    catch {
      // Retain ownership for explicit deletion if Git refuses to dispose this exact temporary ref.
      retainedRefs.push({ ref: temporary.checkpointRef.ref, oid: temporary.expectedOid }); retainedTemporary = true;
    }
  }
  if (retainedTemporary) await writeComparison({ comparisonId: id, sessionId }, StoredScmComparisonSchema.parse({
    ...(sessionId ? { sessionId } : {}), comparison, metadata, retainedRefs }), identity);
  } catch (error) {
    const cleanupFailures: unknown[] = [];
    for (const temporary of temporaryRefs) {
      try { await disposeOwnedRepositoryCheckpointRef({ cwd: rootPath, ...temporary }); }
      catch (cleanupError) { cleanupFailures.push(cleanupError); }
    }
    if (cleanupFailures.length) throw new AggregateError([error, ...cleanupFailures], 'Comparison capture failed and its temporary checkpoint could not be disposed');
    throw error;
  }
  return { metadata, comparison, files: promptFiles(comparison) };
}
