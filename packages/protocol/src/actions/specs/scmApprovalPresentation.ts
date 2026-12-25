/**
 * How a source-control approval or confirmation reads to the person deciding it: the exact files
 * affected and, for irreversible effects, that they cannot be restored. The Action specs keep their
 * technical descriptions for agents and forms. Without a summary the confirmation would repeat the
 * Action title as its own body.
 */
import { describeWorkspaceRelativePath } from './filesystemApprovalPresentation.js';
import { ScmChangeDiscardRequestSchema, type ScmCommitCreateRequest } from '../../scm/index.js';
import { readRecord } from '../../inputs/inputRecords.js';
import type { ApprovalPresentationContext } from './definition.js';

const NAMED_FILE_LIMIT = 3;

function readDiscardPaths(input: unknown): string[] {
  const entries = input && typeof input === 'object' ? (input as { entries?: unknown }).entries : null;
  if (!Array.isArray(entries)) return [];
  const paths: string[] = [];
  for (const entry of entries) {
    const path = entry && typeof entry === 'object' ? (entry as { path?: unknown }).path : null;
    const named = typeof path === 'string' ? describeWorkspaceRelativePath(null, path) : null;
    if (named) paths.push(named);
  }
  return paths;
}

/** "Discard your changes to a.ts on main in field-guide." and how many files are deleted because they are new; then, on its own line, "This can’t be undone." For many files, the first three are named. */
export function describeScmChangeDiscardApprovalSummary(input: unknown, context?: ApprovalPresentationContext): string | null {
  const paths = readDiscardPaths(input);
  if (!paths.length) return null;
  const parsed = ScmChangeDiscardRequestSchema.safeParse(input);
  const entries = parsed.success ? parsed.data.entries : [];
  if (entries.length && entries.every(entry => entry.kind === 'comparison')) {
    return entries.map((entry, index) => {
      if (entry.kind !== 'comparison') return '';
      const count = Array.isArray(entry.changeKeys) ? entry.changeKeys.length : Array.isArray(entry.changeRefs) ? entry.changeRefs.length : null;
      if (count !== null) return `Revert ${count} ${count === 1 ? 'change' : 'changes'} in ${nameFiles([paths[index]!], context)}.`;
      const source = entry.against?.source;
      return source?.kind === 'turnCheckpoint' && source.turnId
        ? `Restore ${nameFiles([paths[index]!], context)} to before turn ${source.turnId}.` : `Restore ${nameFiles([paths[index]!], context)} to its comparison before state.`;
    }).join('\n');
  }
  const created = entries.filter(entry => entry.kind === 'untracked' || entry.kind === 'added' || entry.kind === 'copied').length;
  const removed = !created ? '' : paths.length === 1 ? ' It is new and will be deleted.'
    : ` ${created === paths.length ? 'All' : created} of them ${created === 1 ? 'is' : 'are'} new and will be deleted.`;
  return `Discard your changes to ${nameFiles(paths, context)}${describePlace(context, 'on')}.${removed}\nThis can’t be undone.`;
}

const countFiles = (count: number): string => count === 1 ? '1 file' : `${count} files`;

/** "a.ts", "a.ts and b.ts", or for many files their number and the first three. */
function nameFiles(paths: readonly string[], context: ApprovalPresentationContext | undefined): string {
  if (context?.withoutFileNames) return countFiles(paths.length);
  const [first, second, third] = paths;
  if (paths.length === 1) return `${first}`;
  if (paths.length === 2) return `${first} and ${second}`;
  if (paths.length === NAMED_FILE_LIMIT) return `${first}, ${second} and ${third}`;
  return `${paths.length} files: ${first}, ${second}, ${third} and ${paths.length - NAMED_FILE_LIMIT} more`;
}

/** " on main in field-guide", as far as the repository was read. */
function describePlace(context: ApprovalPresentationContext | undefined, preposition: 'on' | 'to'): string {
  const { name, branch } = context?.scmRepository ?? {};
  return `${branch ? ` ${preposition} ${branch}` : ''}${name ? ` in ${name}` : ''}`;
}

/** "Commit all your changes in 3 files to main in field-guide." The message is a field of its own. */
export function describeScmCommitCreateApprovalSummary(input: unknown, context?: ApprovalPresentationContext): string {
  const { mode, scope, patches } = readRecord(input) as Partial<ScmCommitCreateRequest>;
  if (mode === 'amend') return `Replace the last commit${describePlace(context, 'on')}.`;
  const what = scope?.kind === 'all-pending' ? 'all your changes'
    : scope ? `your changes in ${nameFiles(scope.include.map(path => describeWorkspaceRelativePath(null, path) ?? path), context)}`
      : patches ? 'the selected changes' : 'the staged changes';
  const count = context?.scmRepository?.changedFiles;
  return `Commit ${what}${count === undefined ? '' : ` in ${countFiles(count)}`}${describePlace(context, 'to')}.`;
}

/** "Undo the last commit on main in field-guide." then, on its own line, that nothing written is lost. */
export function describeScmCommitUndoLastApprovalSummary(_input: unknown, context?: ApprovalPresentationContext): string {
  return `Undo the last commit${describePlace(context, 'on')}.\nIts changes stay staged.`;
}

/** "Add a commit that reverses 1a2b3c4 on main in field-guide." */
export function describeScmCommitBackoutApprovalSummary(input: unknown, context?: ApprovalPresentationContext): string | null {
  const commit = readNonEmptyString(input, 'commit');
  return commit ? `Add a commit that reverses ${/^[a-f0-9]{40,64}$/iu.test(commit) ? commit.slice(0, 7) : commit}${describePlace(context, 'on')}.` : null;
}

/** "Publish main in field-guide to origin." */
export function describeScmRemotePublishApprovalSummary(input: unknown, context?: ApprovalPresentationContext): string {
  const remote = readNonEmptyString(input, 'remote');
  const { name, branch } = context?.scmRepository ?? {};
  return `Publish ${branch ?? 'your current branch'}${name ? ` in ${name}` : ''}${remote ? ` to ${remote}` : ''}.`;
}

function readNonEmptyString(input: unknown, key: string): string | null {
  const value = input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : null;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

const OPERATION_LABELS: Readonly<Record<string, string>> = {
  merge: 'merge', rebase: 'rebase', revert: 'revert', cherry_pick: 'cherry-pick',
};

/** "Merge topic into your current branch." */
export function describeScmBranchMergeApprovalSummary(input: unknown): string | null {
  const source = readNonEmptyString(input, 'sourceRef');
  return source ? `Merge ${source} into your current branch.` : null;
}

/** "Rebase your current branch onto topic." then, on its own line, that its commits are rewritten. */
export function describeScmBranchRebaseApprovalSummary(input: unknown): string | null {
  const source = readNonEmptyString(input, 'sourceRef');
  return source ? `Rebase your current branch onto ${source}.\nThis rewrites the commits on this branch.` : null;
}

/** "Skip this step of the rebase in progress." then, on its own line, what is left out. */
export function describeScmBranchOperationSkipApprovalSummary(input: unknown): string | null {
  const operation = readNonEmptyString(input, 'operation');
  const label = operation ? OPERATION_LABELS[operation] : undefined;
  return label ? `Skip this step of the ${label} in progress.\nThe changes it was applying are left out.` : null;
}

export function describeScmWorktreePruneApprovalSummary(): string {
  return 'Forget worktrees whose folders no longer exist.\nWorktrees that are still there are left alone.';
}

/** "Remove the worktree at <folder>." then, on its own line, that its folder is deleted for good. */
export function describeScmWorktreeRemoveApprovalSummary(input: unknown): string | null {
  const path = readNonEmptyString(input, 'worktreePath');
  return path ? `Remove the worktree at ${path}.\nIts folder is deleted and this can’t be undone.` : null;
}

/** "Abort the merge in progress." then, on its own line, that the resolution so far is thrown away. */
export function describeScmBranchOperationAbortApprovalSummary(input: unknown): string | null {
  const operation = readNonEmptyString(input, 'operation');
  const label = operation ? OPERATION_LABELS[operation] : undefined;
  return label ? `Abort the ${label} in progress.\nThe resolution so far is thrown away and this can’t be undone.` : null;
}

/** "Delete stash@{0}." then, on its own line, that the stashed changes are lost. */
export function describeScmStashDropApprovalSummary(input: unknown): string | null {
  const ref = readNonEmptyString(input, 'stashRef');
  return ref ? `Delete ${ref}.\nThe changes saved in it are lost and this can’t be undone.` : null;
}

function describeRemoteTarget(input: unknown): string | null {
  const remote = readNonEmptyString(input, 'remote');
  const branch = readNonEmptyString(input, 'branch');
  return remote && branch ? `${remote}/${branch}` : remote;
}

/** "Pull origin/main into your current branch." */
export function describeScmRemotePullApprovalSummary(input: unknown): string {
  const target = describeRemoteTarget(input);
  return target ? `Pull ${target} into your current branch.` : 'Pull the latest changes into your current branch.';
}

/**
 * "Push your commits in field-guide to origin/main." For a force push with lease, the commits other people pushed
 * since the observed remote position can be replaced, so it reads as the replacement it is.
 */
export function describeScmRemotePushApprovalSummary(input: unknown, context?: ApprovalPresentationContext): string {
  const target = describeRemoteTarget(input);
  if (readNonEmptyString(input, 'pushMode') === 'force_with_lease') {
    const oid = readNonEmptyString(input, 'expectedRemoteOid');
    return `Replace ${target ?? 'the remote branch'} with your local history${oid ? ` only if it still points to ${oid.slice(0, 7)}` : ''}.\nOther people’s commits may be removed from that branch. If it has changed, Git refuses the push.`;
  }
  const name = context?.scmRepository?.name;
  return `Push your commits${name ? ` in ${name}` : ''} to ${target ?? 'the remote'}.`;
}

/** A force push with lease replaces remote history, so it is confirmed whatever the person's remote-confirmation preference. */
export function isScmRemoteForcePush(input: unknown): boolean {
  return readNonEmptyString(input, 'pushMode') === 'force_with_lease';
}
