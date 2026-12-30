import * as React from 'react';

import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { scmStatusSync } from '@/scm/scmStatusSync';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { useSessionProjectScmSummarySnapshot, useWorkspaceScmSummarySnapshot } from '@/sync/store/scmHooks';
import { fireAndForget } from '@/utils/system/fireAndForget';

type Round = ReviewArtifactV1['rounds'][number];

/** The checkout a round was started from: a Session's, or its folder's own. */
export type ReviewCheckout = Readonly<{ serverId: string; sessionId?: string; folder?: WorkspaceScopeBase }>;

export function readReviewCheckout(round: Round | undefined, serverId: string): ReviewCheckout | null {
  const capture = round?.comparisonCapture;
  if (!capture) return null;
  const { sessionId, cwd } = capture.input;
  return { serverId, ...(sessionId ? { sessionId }
    : capture.target.kind === 'machine' ? { folder: { serverId, machineId: capture.target.machineId, rootPath: cwd } } : {}) };
}

/** Its Git state, read once when the owner of this opens. */
export function useReviewCheckout(checkout: ReviewCheckout | null) {
  const { sessionId = null, serverId, folder = null } = checkout ?? {};
  React.useEffect(() => {
    const target = sessionId ?? folder;
    if (target && serverId) fireAndForget(scmStatusSync.invalidateFromUserAndAwait(target, serverId), { tag: 'reviews.checkout.open' });
  }, [folder, serverId, sessionId]);
  const ofSession = useSessionProjectScmSummarySnapshot(sessionId, serverId);
  const ofFolder = useWorkspaceScmSummarySnapshot(sessionId ? null : folder);
  return sessionId ? ofSession : ofFolder;
}

/** What the next round's testers get to see: a commit that is already certain, or a checkout that says so itself. */
export type ReviewNextCode = Readonly<{ commit: string } | { checkout: ReviewCheckout; branch: string | null }>;

export function readReviewNextCode(round: Round | undefined, serverId: string, observedHead: string | undefined): ReviewNextCode | null {
  const source = round?.comparisonCapture?.input.source;
  if (source?.kind === 'commit' || source?.kind === 'revisionRange') return round?.reviewedHead ? { commit: round.reviewedHead } : null;
  if (source?.kind === 'pullRequest') return observedHead ? { commit: observedHead } : null;
  const checkout = readReviewCheckout(round, serverId);
  return checkout && { checkout, branch: source?.kind === 'branch' ? source.head : null };
}

/** The commit another round would run on. Null while it isn't known, and where changes that aren't in any commit are part of it. */
export function useReviewNextCommit(code: ReviewNextCode | null): string | null {
  const checkout = useReviewCheckout(code && 'checkout' in code ? code.checkout : null);
  if (!code || 'commit' in code) return code?.commit ?? null;
  if (!checkout) return null;
  const { branch, totals } = checkout;
  if (code.branch !== null && code.branch !== branch.head) return null;
  return totals.includedFiles + totals.pendingFiles + totals.untrackedFiles === 0 ? branch.headOid ?? null : null;
}
