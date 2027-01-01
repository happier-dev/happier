import { projectApprovalExecutionOutcomeUnknownV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { projectApprovalExecutionFailureV2 } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { settleApprovalRequestReplayInputs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { isRequesterAppSecondOpinionV1 } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';

import { randomUUID } from '@/platform/randomUUID';
import type { ArtifactHeader, DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { writeApprovalRequestArtifact } from './approvalArtifactWriter';

function claimKey(scope: ServerAccountScope, artifactId: string, claimId?: string): string {
    const subject = [scope.serverId, scope.accountId, artifactId];
    if (claimId) subject.push(claimId);
    return `happier:approval-claim:${JSON.stringify(subject)}`;
}

function claimRevision(artifact: DecryptedArtifact): string | null {
    return artifact.bodyVersion === undefined ? null
        : JSON.stringify([artifact.createdAt, artifact.headerVersion, artifact.bodyVersion]);
}

export type BrowserApprovalClaim = Readonly<{
    header: Readonly<{ browserApprovalClaimId: string }>;
    release: () => void;
    settled: () => void;
}>;

/** Record local custody before sending the exact executing CAS. */
export async function retainBrowserApprovalClaim(scope: ServerAccountScope, artifactId: string): Promise<BrowserApprovalClaim | null> {
    const locks = globalThis.navigator?.locks;
    if (!locks) return null;
    // Separate attempts may race to submit the Artifact CAS from the same origin.
    const browserApprovalClaimId = randomUUID();
    const key = claimKey(scope, artifactId, browserApprovalClaimId);
    return await new Promise<BrowserApprovalClaim | null>(resolve => {
        void locks.request(key, { ifAvailable: true }, lock => {
            if (!lock || !globalThis.localStorage) return resolve(null);
            const storage = globalThis.localStorage;
            return new Promise<void>(release => {
                storage.setItem(key, browserApprovalClaimId);
                resolve({
                    header: { browserApprovalClaimId },
                    release,
                    settled: () => {
                        try { storage.removeItem(key); } catch { /* The Home already acknowledged settlement. */ }
                        release();
                    },
                });
            });
        }).catch(() => resolve(null));
    });
}

/** Recovery requires the exact recorded claim and a released document lock. */
export async function recoverBrowserApprovalClaim(input: Readonly<{
    scope: ServerAccountScope;
    artifact: DecryptedArtifact;
    write: (basis: DecryptedArtifact, header: ArtifactHeader, body: string) => Promise<DecryptedArtifact | null>;
}>): Promise<DecryptedArtifact | null> {
    const { artifact } = input;
    const { rawHeader, body } = artifact;
    if (!artifact.isDecrypted || !rawHeader || typeof body !== 'string') return null;
    const locks = globalThis.navigator?.locks;
    if (!locks) return null;
    const claimId = typeof rawHeader.browserApprovalClaimId === 'string' ? rawHeader.browserApprovalClaimId : undefined;
    const key = claimKey(input.scope, artifact.id, claimId);
    // Older tabs indexed their exact revision witness by Artifact alone.
    const claim = claimId ?? claimRevision(artifact);
    try {
        const storage = globalThis.localStorage;
        if (!storage || !claim || storage.getItem(key) !== claim) return null;
        return await locks.request(key, { ifAvailable: true }, async lock => {
            if (!lock || storage.getItem(key) !== claim) return null;
            const parsed = approvalArtifactBodyMatchesHeaderV1(rawHeader, body);
            if (parsed?.family !== 'built_in' || parsed.request.v !== 2 || parsed.request.status !== 'executing') return null;

            const executedAtMs = Math.max(Date.now(), parsed.request.updatedAtMs);
            // An interrupted second opinion keeps the IDs of everything it made, so the same approval can be posted again.
            const request = isRequesterAppSecondOpinionV1(parsed.request)
                ? { ...parsed.request, status: 'approved' as const, updatedAtMs: executedAtMs } : {
                ...settleApprovalRequestReplayInputs(parsed.request),
                status: 'outcome_unknown', updatedAtMs: executedAtMs,
                execution: projectApprovalExecutionFailureV2({ request: parsed.request, executedAtMs,
                    failure: projectApprovalExecutionOutcomeUnknownV1() }),
            } as const;
            let committed: DecryptedArtifact | null = null;
            const result = await writeApprovalRequestArtifact({
                artifactId: artifact.id, request, expectedStatus: 'executing', read: async () => artifact,
                write: async (basis, header, body) => { committed = await input.write(basis, header, body); },
            });
            if (!result.ok || !committed) return null;
            try { storage.removeItem(key); } catch { /* The Home already acknowledged settlement. */ }
            return committed;
        });
    } catch {
        // Leave the local witness available for the next exact read if settlement fails.
        return null;
    }
}
