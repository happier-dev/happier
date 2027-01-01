import { inTx } from '@/storage/inTx';
import { resolveArtifactAccessInTx } from '@/app/artifacts/artifactAccessService';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';

export type HostedDataViewInvalidationResult =
    | Readonly<{ ok: true; status: 'invalidated' | 'already_invalidated' }>
    | Readonly<{ ok: false; code: 'data_view_not_found' | 'data_view_access_denied' | 'data_view_revision_conflict' }>;

/** Stops the consented hosted copy before the view owner writes its new executable revision. */
export async function invalidateHostedDataView(input: Readonly<{
    hostedDataViewId: string;
    viewRevision: number;
    requesterAccountId: string;
    authentication?: SessionAccessAuthentication;
}>): Promise<HostedDataViewInvalidationResult> {
    return inTx(async tx => {
        const view = await tx.dataView.findUnique({ where: { id: input.hostedDataViewId },
            select: { id: true, accountId: true, viewArtifactId: true, revision: true,
                invalidatedAt: true, invalidatedForViewRevision: true } });
        if (!view) return { ok: false, code: 'data_view_not_found' };
        const access = await resolveArtifactAccessInTx(tx, {
            actorAccountId: input.requesterAccountId, authentication: input.authentication, artifactId: view.viewArtifactId,
        });
        if (!access || access.ownerAccountId !== view.accountId || access.level === 'view') {
            return { ok: false, code: 'data_view_access_denied' };
        }

        if (input.viewRevision <= view.revision) return { ok: false, code: 'data_view_revision_conflict' };
        // A mode conversion can invalidate the current revision. An edit advances that marker.
        if (view.invalidatedAt && view.invalidatedForViewRevision !== view.revision) {
            return view.invalidatedForViewRevision === input.viewRevision
                ? { ok: true, status: 'already_invalidated' }
                : { ok: false, code: 'data_view_revision_conflict' };
        }
        const updated = await tx.dataView.updateMany({
            where: { id: view.id, revision: view.revision, invalidatedAt: view.invalidatedAt,
                invalidatedForViewRevision: view.invalidatedForViewRevision },
            data: { invalidatedAt: view.invalidatedAt ?? new Date(), invalidatedForViewRevision: input.viewRevision },
        });
        if (updated.count === 1) return { ok: true, status: 'invalidated' };
        const concurrent = await tx.dataView.findUnique({ where: { id: view.id },
            select: { invalidatedForViewRevision: true } });
        return concurrent?.invalidatedForViewRevision === input.viewRevision
            ? { ok: true, status: 'already_invalidated' }
            : { ok: false, code: 'data_view_revision_conflict' };
    });
}
