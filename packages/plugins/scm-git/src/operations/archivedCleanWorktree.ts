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
  if (!beforeFilesystemMutation || !request.expectedBranchName || !request.expectedRemoteUrl
      || !request.worktreePath || !parseScmRemoteUrl(request.expectedRemoteUrl)) return unavailable;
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
      const actual = parseScmRemoteUrl(origin.stdout.trim());
      const expected = parseScmRemoteUrl(request.expectedRemoteUrl);
      if (!actual || !expected || JSON.stringify(actual) !== JSON.stringify(expected)) return retained('checkout_mismatch');
      let verifiedHeadOid: string | null = null;
      const clean = async (): Promise<ScmArchivedCleanWorktreeResult | null> => {
        const [status, headRev] = await Promise.all([
          command(path, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching']),
          command(path, ['rev-parse', '--verify', 'HEAD']),
        ]);
        if (!status.success || status.outputLimitExceeded || !headRev.success || headRev.outputLimitExceeded) return unavailable;
        if (status.stdout.length !== 0) return retained('changed_files');
        const headOid = headRev.stdout.trim();
        if (!headOid) return unavailable;
        if (verifiedHeadOid !== null && headOid === verifiedHeadOid) return null;
        const published = await command(path, ['for-each-ref', '--format=%(refname)', '--contains', 'HEAD', 'refs/remotes']);
        if (!published.success || published.outputLimitExceeded) return unavailable;
        if (!published.stdout.trim()) {
          const remoteHeads = await command(path, ['for-each-ref', '--format=%(refname:short)%09%(symref:short)', 'refs/remotes/*/HEAD']);
          const defaultRemoteRef = remoteHeads.success
            ? resolveGitDefaultRef({ remoteHeadRefsOutput: remoteHeads.stdout, remotes: [], upstreamRef: null })
            : null;
          const candidateBaseRefs: string[] = [];
          if (defaultRemoteRef) {
            candidateBaseRefs.push(`refs/remotes/${defaultRemoteRef}`);
          } else {
            const originRefs = await command(path, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin']);
            if (originRefs.success && !originRefs.outputLimitExceeded) {
              for (const ref of originRefs.stdout.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)) {
                if (!ref.endsWith('/HEAD')) candidateBaseRefs.push(ref);
              }
            }
          }
          let mergedByPatchId = false;
          if (candidateBaseRefs.length === 1) {
            const patchIdResult = await detectPatchIdMergedInBase({ cwd: path, baseRef: candidateBaseRefs[0]!, signal });
            mergedByPatchId = patchIdResult.mergedByPatchId;
          } else if (candidateBaseRefs.length > 1) {
            const matchController = new AbortController();
            const probeSignal = signal ? AbortSignal.any([signal, matchController.signal]) : matchController.signal;
            const outcomes = await Promise.allSettled(
              candidateBaseRefs.map(async (baseRef) => {
                const patchIdResult = await detectPatchIdMergedInBase({ cwd: path, baseRef, signal: probeSignal });
                if (patchIdResult.mergedByPatchId) {
                  matchController.abort();
                  return true;
                }
                return false;
              }),
            );
            for (const outcome of outcomes) {
              if (outcome.status === 'fulfilled' && outcome.value) {
                mergedByPatchId = true;
                break;
              }
            }
            if (!mergedByPatchId) {
              for (const outcome of outcomes) {
                if (outcome.status === 'rejected') throw outcome.reason;
              }
            }
          }
          if (!mergedByPatchId) return retained('unpublished_commits');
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
      const removed = await command(mainPath, ['worktree', 'remove', '--', path]);
      return removed.success ? { status: 'removed' } : retained('changed_files');
    } catch { return unavailable; }
  });
}
