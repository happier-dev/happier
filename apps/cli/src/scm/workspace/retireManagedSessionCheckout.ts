import { posix } from 'node:path';
import type { ScmHostingRepositoryIdentityV1 } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import type { ScmArchivedCleanWorktreeResult } from '@happier-dev/plugin-sdk/scm';
import type { ManagedSessionTarget } from '@/machines/managed/acquire';
import { runWithHolderWorkspaceSource } from '@/workspaces/source/holderWorkspaceSource';
import { runScmRoute } from '@/scm/rpc/dispatch';
import type { ScmBackendRegistry } from '@/scm/registry';
import { managedSessionBranchName } from '@/scm/rpc/repositoryProvisioningDispatch';
import { managedOriginMatchesRepository } from '@/scm/hostingProviders/resolveAddress';

const unavailable: ScmArchivedCleanWorktreeResult = { status: 'unavailable' };

type RetireRequest = Readonly<{
  checkoutPath: string;
  repository: ScmHostingRepositoryIdentityV1;
  verifyArchivedAndCheckoutUnused(): Promise<boolean>;
  registry?: ScmBackendRegistry;
  signal: AbortSignal;
}>;

async function retireAtScmOwner(input: RetireRequest & Readonly<{ allowedRoot: string }>): Promise<ScmArchivedCleanWorktreeResult> {
  const routed = await runScmRoute<{ cwd: string }, { success: boolean; result?: ScmArchivedCleanWorktreeResult }>({
    request: { cwd: input.checkoutPath }, workingDirectory: input.checkoutPath,
    accessPolicy: { kind: 'restrictedRoots', roots: [input.allowedRoot] },
    onNonRepository: () => ({ success: false }), registry: input.registry, signal: input.signal,
    runWithBackend: async ({ context, selection }) => {
      if (!selection.backend.worktreeRemoveArchivedClean) return { success: false };
      const result = await selection.backend.worktreeRemoveArchivedClean({ context: {
        ...context, beforeFilesystemMutation: async () => {
          if (!await input.verifyArchivedAndCheckoutUnused()) throw new Error('Checkout is in use');
        },
      }, request: { worktreePath: input.checkoutPath,
        expectedBranchName: managedSessionBranchName(input.checkoutPath),
        matchesOrigin: (remote, signal) => managedOriginMatchesRepository(remote, input.repository, signal),
      } });
      return { success: true, result };
    },
  });
  return routed.success ? routed.result ?? unavailable : unavailable;
}

/** Archive consumes the exact private checkout provenance, then SCM owns the final clean verdict. */
export async function retireManagedSessionCheckout(input: Readonly<{
  target: Pick<ManagedSessionTarget, 'id' | 'home' | 'holderPath' | 'helperPath' | 'openChannel'>;
}> & RetireRequest): Promise<ScmArchivedCleanWorktreeResult> {
  if (!posix.isAbsolute(input.target.home) || !posix.isAbsolute(input.checkoutPath)
      || posix.relative(input.target.home, input.checkoutPath).startsWith('..')) return unavailable;
  return runWithHolderWorkspaceSource({ target: input.target, rootPath: input.target.home, signal: input.signal },
    () => retireAtScmOwner({ ...input, allowedRoot: input.target.home })).catch(() => unavailable);
}
