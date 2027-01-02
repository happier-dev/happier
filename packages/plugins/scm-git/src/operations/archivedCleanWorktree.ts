import type { ScmArchivedCleanWorktreeRequest, ScmArchivedCleanWorktreeResult } from '@happier-dev/plugin-sdk/scm';
import { parseScmRemoteUrl } from '@happier-dev/plugin-sdk/scm';
import { canonicalAbsolutePathsEqual, isCanonicalAbsolutePathInsideRoot } from '@happier-dev/plugin-sdk/fs';
import type { ScmBackendContext } from '../types.js';
import { inspectGitCheckoutIdentity, isGitLinkedWorktreeIdentity, resolveGitMainWorktreePath } from '../checkoutIdentity.js';
import { canonicalizeRepositoryPath, readRepositoryFileSystem } from '../repositoryFileSystem.js';
import { runScmCommand } from '../runtime.js';
import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { parseGitWorktreeListPorcelain } from '../worktreeListParser.js';
import { resolveGitDefaultRef } from '../statusSnapshot.js';
import { withGitWorktreeMutation } from './worktreeMutationQueue.js';
import { mayAnyGitBaseContainEquivalentPatch } from './branchIntegration.js';
import { countGitAssumeUnchangedFiles, GIT_WORKTREE_REMOVAL_STATUS_OPTIONS, gitWorktreeRemoveUnforcedArgs } from '../worktreeRemovalIndex.js';
import { detectPatchIdMergedInBase } from './worktreePatchIdMerged.js';

const unavailable: ScmArchivedCleanWorktreeResult = { status: 'unavailable' };
const retained = (reason: Extract<ScmArchivedCleanWorktreeResult, { status: 'retained' }>['reason']): ScmArchivedCleanWorktreeResult =>
  ({ status: 'retained', reason });

/** Git owns the final clean verdict and mutation, in one repository mutation queue. */
export async function gitWorktreeRemoveArchivedClean(input: Readonly<{
  context: ScmBackendContext;
  request: ScmArchivedCleanWorktreeRequest;
  signal?: AbortSignal;
}>): Promise<ScmArchivedCleanWorktreeResult> {
  const { context, request, signal } = input;
  const beforeFilesystemMutation = context.beforeFilesystemMutation;
  const expectedRemote = request.expectedRemoteUrl ? parseScmRemoteUrl(request.expectedRemoteUrl) : null;
  if (!beforeFilesystemMutation || !request.expectedBranchName || !request.worktreePath
      || (!request.matchesOrigin && !expectedRemote)) return unavailable;
  return withGitWorktreeMutation(context.cwd, async () => {
    try {
      signal?.throwIfAborted();
      const files = readRepositoryFileSystem();
      const path = await canonicalizeRepositoryPath(request.worktreePath);
      context.assertFilesystemPathAuthorized?.(path);
      const source = await files.lstat(path);
      if (!source.isDirectory() || source.isSymbolicLink()) return retained('checkout_mismatch');
      const checkout = await inspectGitCheckoutIdentity({ cwd: path });
      if (!checkout || !isGitLinkedWorktreeIdentity(checkout)
          || !canonicalAbsolutePathsEqual(checkout.worktreePath, path)) return retained('checkout_mismatch');
      const command = (cwd: string, args: string[]) => runScmCommand({ bin: 'git', cwd, args,
        env: buildScmNonInteractiveEnv(), signal });
      const listed = await command(context.cwd, ['worktree', 'list', '--porcelain', '-z']);
      if (!listed.success || listed.outputLimitExceeded) return unavailable;
      const worktrees = parseGitWorktreeListPorcelain({ worktreesOutput: listed.stdout, currentWorktreePath: null });
      const mainPath = await resolveGitMainWorktreePath({ worktreesOutput: listed.stdout,
        currentWorktreePath: path, signal });
      if (!mainPath || canonicalAbsolutePathsEqual(mainPath, path)) return retained('checkout_mismatch');
      const repository = await inspectGitCheckoutIdentity({ cwd: mainPath });
      if (!repository || !canonicalAbsolutePathsEqual(repository.commonDirPath, checkout.commonDirPath))
        return retained('checkout_mismatch');
      if (!worktrees.some(entry => canonicalAbsolutePathsEqual(entry.path, path))
          || worktrees.some(entry => !canonicalAbsolutePathsEqual(entry.path, path)
            && isCanonicalAbsolutePathInsideRoot(path, entry.path))) return retained('checkout_mismatch');
      const [branch, origin] = await Promise.all([
        command(path, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
        command(mainPath, ['remote', 'get-url', 'origin']),
      ]);
      if (!branch.success || !origin.success || branch.stdout.trim() !== request.expectedBranchName)
        return retained('checkout_mismatch');
      const remote = origin.stdout.trim();
      const matchesOrigin = request.matchesOrigin
        ? await request.matchesOrigin(remote, signal)
        : JSON.stringify(parseScmRemoteUrl(remote)) === JSON.stringify(expectedRemote);
      if (!matchesOrigin) return retained('checkout_mismatch');
      let verifiedHeadOid: string | null = null;
      const clean = async (): Promise<ScmArchivedCleanWorktreeResult | null> => {
        const [status, headRev] = await Promise.all([
          command(path, [...GIT_WORKTREE_REMOVAL_STATUS_OPTIONS, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching']),
          command(path, ['rev-parse', '--verify', 'HEAD']),
        ]);
        if (!status.success || status.outputLimitExceeded || !headRev.success || headRev.outputLimitExceeded) return unavailable;
        if (status.stdout.length !== 0) return retained('changed_files');
        const hidden = await countGitAssumeUnchangedFiles({ cwd: path, signal });
        if (hidden === null) return unavailable;
        if (hidden > 0) return retained('changed_files');
        const headOid = headRev.stdout.trim();
        if (!headOid) return unavailable;
        if (verifiedHeadOid !== null && headOid === verifiedHeadOid) return null;
        const published = await command(path, ['for-each-ref', '--format=%(refname)', '--contains', 'HEAD', 'refs/remotes']);
        if (!published.success || published.outputLimitExceeded) return unavailable;
        if (!published.stdout.trim()) {
          const originHead = await command(path, ['for-each-ref', '--format=%(refname:short)%09%(symref:short)', 'refs/remotes/origin/HEAD']);
          const defaultRemoteRef = originHead.success && !originHead.outputLimitExceeded
            ? resolveGitDefaultRef({ remoteHeadRefsOutput: originHead.stdout, remotes: [], upstreamRef: null })
            : null;
          let candidateBaseRefs: string[];
          // Without every answer, only a positive match is proof.
          let incomplete = false;
          if (defaultRemoteRef) {
            candidateBaseRefs = [`refs/remotes/${defaultRemoteRef}`];
          } else {
            const originRefs = await command(path, ['for-each-ref', '--format=%(objectname)%09%(refname)', 'refs/remotes/origin']);
            const tips = new Set<string>();
            incomplete = !originRefs.success || originRefs.outputLimitExceeded === true;
            if (!incomplete) {
              for (const row of originRefs.stdout.trim().split(/\r?\n/u)) {
                const [tip, ref] = row.split('\t');
                if (tip && ref && !ref.endsWith('/HEAD')) tips.add(tip);
              }
            }
            candidateBaseRefs = [...tips];
            if (candidateBaseRefs.length > 1) {
              const mayMatch = await mayAnyGitBaseContainEquivalentPatch({
                cwd: path, signal, head: headOid, baseTips: candidateBaseRefs,
              });
              signal?.throwIfAborted();
              if (!mayMatch) return retained('unpublished_commits');
            }
          }
          let mergedByPatchId = false;
          // Each distinct tip is one proof candidate. Exit as soon as one proves publication.
          for (const baseRef of candidateBaseRefs) {
            signal?.throwIfAborted();
            try {
              const result = await detectPatchIdMergedInBase({ cwd: path, baseRef, signal });
              if (result.mergedByPatchId) {
                mergedByPatchId = true;
                break;
              }
              if (result.incomplete) incomplete = true;
            } catch {
              incomplete = true;
            }
          }
          if (!mergedByPatchId) return incomplete ? unavailable : retained('unpublished_commits');
        }
        verifiedHeadOid = headOid;
        return null;
      };
      const first = await clean();
      if (first) return first;
      try { await beforeFilesystemMutation(); }
      catch { return retained('in_use'); }
      const second = await clean();
      if (second) return second;
      const current = await files.lstat(path);
      if (source.dev !== current.dev || source.ino !== current.ino) return retained('checkout_mismatch');
      // Never force: Git also refuses a checkout that acquired edits after the last read.
      const removed = await command(mainPath, gitWorktreeRemoveUnforcedArgs(path));
      return removed.success ? { status: 'removed' } : retained('changed_files');
    } catch { return unavailable; }
  });
}
