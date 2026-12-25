import { readRecord } from '../../inputs/inputRecords.js';
import { parseScmUpstreamRef, SCM_OPERATION_ERROR_CODES, ScmStatusSnapshotResponseSchema } from '../../scm/index.js';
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
  const refuse = (errorCode: string, error: string) => spoken ? { ok: false as const, errorCode, error } : null;
  const operands = readRecord(input);
  // Chosen files are counted from the request itself.
  const counted = spoken && question === 'commits' && operands.mode !== 'amend' && !operands.patches
    ? operands.scope === undefined ? 'staged' : readRecord(operands.scope).kind === 'all-pending' ? 'all' : null : null;
  let answer: unknown;
  try {
    answer = await deps.scmActionExecute({ actionId: 'scm.status.snapshot', context,
      input: { detail: counted ? 'summary' : 'facts', ...(operands.cwd === undefined ? {} : { cwd: operands.cwd }),
        ...(operands.workspace === undefined ? {} : { workspace: operands.workspace }) },
      executeCanonicalAction: async () => ({ ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' }) });
  } catch (error) {
    context.signal?.throwIfAborted();
    answer = { error: error instanceof Error ? error.message : undefined };
  }
  const snapshot = ScmStatusSnapshotResponseSchema.safeParse(answer).data?.snapshot;
  if (!snapshot) {
    const { errorCode, error } = readRecord(answer);
    return refuse(typeof errorCode === 'string' ? errorCode : 'approval_context_unavailable',
      typeof error === 'string' ? error : 'The repository could not be read.');
  }
  const name = checkoutName(snapshot.repo.rootPath);
  if (!snapshot.repo.isRepo || !name) return refuse(SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY, 'This folder is not a repository.');
  const { head, upstream } = snapshot.branch;
  const changedFiles = counted === 'staged' ? snapshot.totals.includedFiles : counted ? snapshot.summary?.changedFiles : undefined;
  if (changedFiles === 0) {
    return refuse(SCM_OPERATION_ERROR_CODES.COMMIT_EMPTY, counted === 'staged' ? 'No changes are staged.' : 'There are no changes to commit.');
  }
  const repository = { name, branch: head, ...(changedFiles === undefined ? {} : { changedFiles }) };
  if (!spoken || question === 'named' || question === 'commits') return { input, repository };

  // Other callers keep the target that Git itself is configured with.
  if (!head) return refuse(SCM_OPERATION_ERROR_CODES.INVALID_REQUEST, 'No branch is checked out.');
  const tracked = parseScmUpstreamRef(upstream);
  const { remotes } = snapshot.repo;
  const remote = operands.remote ?? tracked?.remote ?? (remotes.length === 1 ? remotes[0]!.name : undefined);
  if (!remote) {
    return refuse(SCM_OPERATION_ERROR_CODES.REMOTE_NOT_FOUND, remotes.length
      ? `Name the remote: ${remotes.map(entry => entry.name).join(', ')}.` : 'This repository has no remote.');
  }
  if (question === 'publishes') return { input: { ...operands, remote }, repository };
  if (operands.remote === undefined && operands.branch === undefined && tracked?.branch !== head) {
    return refuse(SCM_OPERATION_ERROR_CODES.REMOTE_UPSTREAM_REQUIRED,
      'This branch has no branch of the same name on a remote yet. Publish it, or name the remote and the branch.');
  }
  return { input: { ...operands, remote, branch: operands.branch ?? head }, repository };
}
