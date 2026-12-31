import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { markAccountsChanged } from '@/app/changes/markAccountChanged';
import { prismaRuntime } from '@/storage/prisma';
import { inTx } from '@/storage/inTx';
import { acquireArtifactPublicationLocksInTx, resolveArtifactAccessInTx, resolveArtifactAudienceInTx } from './artifactAccessService';
import { captureArtifactOrphanBlobsInTx, cleanupArtifactOrphanBlobsAfterCommit } from './artifactBlobService';

export async function deleteArtifactDesignBuild(input: Readonly<{
    actorAccountId: string; artifactId: string; number: number; authentication?: SessionAccessAuthentication;
}>): Promise<Readonly<{ ok: true; number: number }> | Readonly<{
    ok: false; error: 'artifact_not_found' | 'artifact_access_forbidden' | 'artifact_content_unavailable' | 'artifact_design_build_not_found';
}>> {
    const result = await inTx(async tx => {
        await acquireArtifactPublicationLocksInTx(tx, input.artifactId, [input.actorAccountId]);
        const access = await resolveArtifactAccessInTx(tx, input);
        if (!access || (access.owner.kind === 'account' && !access.canDelete)) {
            return { ok: false as const, error: 'artifact_not_found' as const };
        }
        if (!access.canDelete) return { ok: false as const, error: 'artifact_access_forbidden' as const };
        const where = { artifactId: input.artifactId, number: input.number };
        const changed = await tx.artifactDesignBuild.updateMany({ where: { ...where, deletedAt: null },
            data: {
                deletedAt: new Date(), manifest: Buffer.alloc(0), decisions: null,
                blobIds: [], audienceApproval: prismaRuntime.DbNull, storedSizeBytes: 0n,
            } });
        if (changed.count === 0) {
            const tombstone = await tx.artifactDesignBuild.findUnique({
                where: { artifactId_number: where }, select: { number: true },
            });
            if (!tombstone) return { ok: false as const, error: 'artifact_design_build_not_found' as const };
        } else {
            await markAccountsChanged(tx, { accountIds: await resolveArtifactAudienceInTx(tx, input.artifactId),
                kind: 'artifact', entityId: input.artifactId });
        }
        const obsolete = await captureArtifactOrphanBlobsInTx(tx, input.artifactId);
        return { ok: true as const, obsolete };
    });
    if (!result.ok) return result;
    await cleanupArtifactOrphanBlobsAfterCommit(input.artifactId, result.obsolete);
    return { ok: true, number: input.number };
}
