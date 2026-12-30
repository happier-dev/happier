import { readRecord } from '../../inputs/inputRecords.js';
import { isDirectoryLikeScmPath, readScmUpstreamTarget, resolveScmReviewBranchPushTarget, SCM_OPERATION_ERROR_CODES, ScmStatusSnapshotResponseSchema, type ScmSnapshotDetail, type ScmWorkingSnapshot } from '../../scm/index.js';
import { normalizeScmRepoRootRelativePath } from '../../scm/pathScope.js';
import type { ActionExecuteFailure, ActionExecutorContext, ActionExecutorDeps } from '../executor/types.js';
import type { ActionSpec } from './definition.js';
import { checkoutName } from './filesystemApprovalPresentation.js';

/** The repository a Git question is about, as it was when the question was asked. */
export type ScmApprovalRepository = Readonly<{ name: string; branch: string | null; /** What a spoken commit takes in. */ changedFiles?: number }>;

/** The card reads these facts back from the stored request. */
export function readScmApprovalRepository(preview: unknown): ScmApprovalRepository | null {
  const { name, branch, changedFiles } = readRecord(readRecord(preview).scmRepository);
  return typeof name === 'string' ? { name, branch: typeof branch === 'string' ? branch : null,
    ...(typeof changedFiles === 'number' ? { changedFiles } : {}) } : null;
}

/** Voice passes on `details`, never `error`; without the sentence it only knows a code and looks for another way. */
const refuseInWords = (errorCode: string, sentence: string): ActionExecuteFailure =>
  ({ ok: false, errorCode, error: sentence, details: { explanation: sentence } });

async function readRepository(deps: Pick<ActionExecutorDeps, 'scmActionExecute'>, operands: Readonly<Record<string, unknown>>,
  context: ActionExecutorContext, view: Readonly<{ detail: ScmSnapshotDetail; mayWrite?: readonly string[] } | { operationStateVersion: 1 }>): Promise<Readonly<{ snapshot: ScmWorkingSnapshot; name: string }> | ActionExecuteFailure> {
  if (!deps.scmActionExecute) return refuseInWords('unsupported_action', 'The repository cannot be read from here.');
  let answer: unknown;
  try {
    answer = await deps.scmActionExecute({ actionId: 'scm.status.snapshot', context,
      input: { ...view, ...(operands.cwd === undefined ? {} : { cwd: operands.cwd }),
        ...(operands.workspace === undefined ? {} : { workspace: operands.workspace }) },
      executeCanonicalAction: async () => ({ ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' }) });
  } catch (error) {
    context.signal?.throwIfAborted();
    answer = { error: error instanceof Error ? error.message : undefined };
  }
  const snapshot = ScmStatusSnapshotResponseSchema.safeParse(answer).data?.snapshot;
  if (!snapshot) {
    const { errorCode, error } = readRecord(answer);
    return { ok: false, errorCode: typeof errorCode === 'string' ? errorCode : 'approval_context_unavailable',
      error: typeof error === 'string' ? error : 'The repository could not be read.' };
  }
  const name = checkoutName(snapshot.repo.rootPath);
  return snapshot.repo.isRepo && name ? { snapshot, name }
    : refuseInWords(SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY, 'This folder is not a repository.');
}

/**
 * A file name or "discard everything" becomes exact Git entries before approval. A file that
 * changes afterward is kept. The approval and its replay use the same entries.
 */
export async function listPendingScmDiscard({ deps, input, context }: Readonly<{
  deps: Pick<ActionExecutorDeps, 'scmActionExecute'>; input: unknown; context: ActionExecutorContext;
}>): Promise<Readonly<{ ok: true; input: unknown }> | ActionExecuteFailure> {
  const { file, scope, ...operands } = readRecord(input);
  if (file === undefined && scope === undefined) return { ok: true, input };
  const repository = await readRepository(deps, operands, context, { operationStateVersion: 1 });
  if ('ok' in repository) return repository;
  const { entries, fetchedAt, operationState, hasConflicts } = repository.snapshot;
  // The open merge would stay, and the next commit would finish it without the other side's changes.
  if (operationState || hasConflicts) {
    return refuseInWords(SCM_OPERATION_ERROR_CODES.BRANCH_OPERATION_IN_PROGRESS, operationState
      ? `A ${operationState.kind.replace('_', '-')} is in progress. Finish or cancel it first.` : 'Some files are in conflict. Resolve them first.');
  }
  let selected = entries.filter(({ path }) => !isDirectoryLikeScmPath(path));
  if (typeof file === 'string') {
    const qualified = /[\\/]/u.test(file);
    const exact = qualified ? selected.find(({ path }) => path === file || `./${path}` === file) : undefined;
    const names = qualified ? (['posix', 'win32'] as const).flatMap(style => {
      const path = normalizeScmRepoRootRelativePath(file, style);
      return path.ok ? [path.relativePath.toLowerCase()] : [];
    }) : [file.toLowerCase()];
    const matches = (path: string) => {
      const lowercase = path.toLowerCase();
      const lastSlash = lowercase.lastIndexOf('/');
      const name = qualified ? lowercase : lowercase.slice(lastSlash + 1);
      const extension = name.lastIndexOf('.');
      const basenameStart = qualified ? lastSlash + 1 : 0;
      return names.includes(name) || (extension > basenameStart && names.includes(name.slice(0, extension)));
    };
    selected = exact ? [exact] : selected.filter(({ path, previousPath, kind }) =>
      matches(path) || (kind === 'renamed' && previousPath && matches(previousPath)));
    if (selected.length !== 1) {
      const candidates = selected.map(({ path }) => path).sort().map(path => ({ path: path.includes('/') ? path : `./${path}` }));
      const refusal = candidates.length
        ? refuseInWords(SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, 'More than one changed file matches. Ask which file the person means. Prefix the file name with a dot followed by a slash to choose a file in the repository’s own folder.')
        : refuseInWords(SCM_OPERATION_ERROR_CODES.NOT_FOUND, 'No changed file matches. Ask which file the person means.');
      return { ...refusal, details: { ...readRecord(refusal.details), candidates } };
    }
  }
  // A renamed file comes back under its old name only when that name is discarded too.
  const listed = selected.flatMap(({ path, previousPath, kind }) =>
    [{ path, kind }, ...(kind === 'renamed' && previousPath ? [{ path: previousPath, kind: 'deleted' as const }] : [])]);
  if (!listed.length) return refuseInWords(SCM_OPERATION_ERROR_CODES.NOT_FOUND, 'There are no changes to discard.');
  return { ok: true, input: { ...operands, entries: listed, unchangedSince: fetchedAt } };
}

/**
 * Reads the repository before somebody is asked about it or hears it read back. What is said must be exact: Voice cannot know which
 * remote a push goes to, so the target is read here and becomes part of the request, or nothing is asked.
 */
export async function prepareScmApproval({ deps, spec, input, context }: Readonly<{
  deps: Pick<ActionExecutorDeps, 'scmActionExecute'>; spec: ActionSpec; input: unknown; context: ActionExecutorContext;
}>): Promise<Readonly<{ input: unknown; repository: ScmApprovalRepository }> | ActionExecuteFailure | null> {
  const question = spec.approvalPresentation?.scmRepository;
  // A person's own press in the App already stands in front of the repository, so its question waits for no read.
  if (!question || !deps.scmActionExecute || context.surface === 'ui') return null;
  const spoken = context.surface === 'voice';
  const refuse = (errorCode: string, error: string) => spoken ? refuseInWords(errorCode, error) : null;
  const operands = readRecord(input);
  // Chosen files are counted from the request itself.
  const counted = spoken && question === 'commits' && operands.mode !== 'amend' && !operands.patches
    ? operands.scope === undefined ? 'staged' : readRecord(operands.scope).kind === 'all-pending' ? 'all' : null : null;
  // Nobody is asked about files that would then be refused; the computer decides which those are.
  const discarded = Array.isArray(operands.entries) ? operands.entries.flatMap(entry => {
    const { path } = readRecord(entry);
    return typeof path === 'string' && path ? [path] : [];
  }) : [];
  const read = await readRepository(deps, operands, context, { detail: counted ? 'summary' : 'facts', ...(discarded.length ? { mayWrite: discarded } : {}) });
  if ('ok' in read) {
    if (discarded.length && read.errorCode === SCM_OPERATION_ERROR_CODES.INVALID_PATH) {
      return refuseInWords(read.errorCode, 'Not every one of these files is in a folder you may change, so nothing was discarded.');
    }
    if (spoken) return read;
    // A caller that may commit isn't always allowed to read first. The request itself still names its folder.
    const folder = typeof operands.cwd === 'string' && /[\\/]/u.test(operands.cwd) ? checkoutName(operands.cwd) : null;
    return folder && read.errorCode !== SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY ? { input, repository: { name: folder, branch: null } } : null;
  }
  const { snapshot, name } = read;
  const { head } = snapshot.branch;
  const changedFiles = counted === 'staged' ? snapshot.totals.includedFiles : counted ? snapshot.summary?.changedFiles : undefined;
  if (changedFiles === 0) {
    return refuse(SCM_OPERATION_ERROR_CODES.COMMIT_EMPTY, counted === 'staged' ? 'No changes are staged.' : 'There are no changes to commit.');
  }
  const repository = { name, branch: head, ...(changedFiles === undefined ? {} : { changedFiles }) };
  if (!spoken || question === 'named' || question === 'commits') return { input, repository };

  // Other callers keep the target that Git itself is configured with.
  if (!head) return refuse(SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, 'No branch is checked out.');
  const tracked = readScmUpstreamTarget(snapshot.branch);
  const { remotes } = snapshot.repo;
  const remote = operands.remote ?? tracked?.remote ?? (remotes.length === 1 ? remotes[0]!.name : undefined);
  if (!remote) {
    return refuse(SCM_OPERATION_ERROR_CODES.REMOTE_NOT_FOUND, remotes.length
      ? `Name the remote: ${remotes.map(entry => entry.name).join(', ')}.` : 'This repository has no remote.');
  }
  const review = resolveScmReviewBranchPushTarget(snapshot, {
    remote: typeof operands.remote === 'string' ? operands.remote : undefined,
    branch: typeof operands.branch === 'string' ? operands.branch : undefined,
    pushMode: operands.pushMode === 'force_with_lease' ? 'force_with_lease' : undefined,
  });
  // A review folder publishes to the branch it follows, so that name is said.
  if (question === 'publishes') return { input: { ...operands, remote }, repository: review ? { ...repository, branch: review.branch } : repository };
  if (review) return { input: { ...operands, ...review }, repository };
  if (operands.remote === undefined && operands.branch === undefined && tracked?.branch !== head) {
    return refuse(SCM_OPERATION_ERROR_CODES.REMOTE_UPSTREAM_REQUIRED,
      'This branch has no branch of the same name on a remote yet. Publish it, or name the remote and the branch.');
  }
  return { input: { ...operands, remote, branch: operands.branch ?? head }, repository };
}
