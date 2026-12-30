import { PublicProfileAppearanceV1Schema, type PublicProfileMutationResultV1, type PublicProfileUpdateBodyV1 } from '@happier-dev/protocol/account/publicProfilePublication';
import { mergePublicProfilePolicy } from '@happier-dev/protocol/account/publicProfile';
import { projectPublicProfileSnapshot, projectPublicProfileMetadata } from '@happier-dev/protocol/account/projectPublicProfile';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { getUsageQueryKey, normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { inTx } from '@/storage/inTx';
import { parsePublicProfileRecord, publicProfileUnavailable, publicProfileUpdated, readPublicProfileForMutationInTx, updatePublicProfileInTx } from './publicProfileStorage';
import { preparePublicProfilePicture, completePublicProfilePictureInTx, retirePublicProfilePictureInTx,
    discardPublicProfilePicture, cleanupPublicProfilePicturesAfterCommit } from './publicProfilePicture';
import { log } from '@/utils/logging/log';

/** Commits disclosure edits and any freshly prepared facts together, preserving omitted consent. */
export async function updatePublicProfile(accountId: string, body: PublicProfileUpdateBodyV1): Promise<PublicProfileMutationResultV1> {
    const candidate = body.appearance && await preparePublicProfilePicture({ accountId, atmosphere: body.appearance.atmosphere });
    if (candidate && !candidate.ok) return publicProfileUnavailable('asset_unavailable');
    const prepared = candidate?.ok ? candidate.prepared : undefined;
    try {
        const appearance = prepared && PublicProfileAppearanceV1Schema.parse({ ...body.appearance, atmosphere: prepared.atmosphere });
        return await inTx(async tx => {
            const row = await readPublicProfileForMutationInTx(tx, accountId);
            if (!row || row.state === 'draft') return publicProfileUnavailable('not_published');
            if (row.removedAt) return publicProfileUnavailable('restricted');
            const current = parsePublicProfileRecord(row);
            if (!current?.policy || !current.metadata || !current.query) return publicProfileUnavailable('invalid_stored_content');
            if (prepared) {
                const settled = await completePublicProfilePictureInTx(tx, prepared);
                if (!settled.ok) return publicProfileUnavailable('asset_unavailable');
                if (current.appearance?.atmosphere.source === 'picture') {
                    await retirePublicProfilePictureInTx(tx, accountId, current.appearance.atmosphere.picture.ref.id);
                }
            }
            const policy = mergePublicProfilePolicy(current.policy, body.policy);
            // Undo fills withdrawn content against the current edition in this transaction.
            // A value another device has already published takes precedence.
            const metadata = projectPublicProfileMetadata(body.metadata ?? { ...body.restoreMetadata, ...current.metadata }, policy);
            const incomingSelections = body.restoreMetadata && current.metadata.projects !== undefined ? undefined : body.projectSelections;
            let projectSelections = policy.fields.projects ? incomingSelections ?? current.projectSelections : [];
            const retained = body.metadata && body.metadata.projects === undefined ? body.projectSelections : undefined;
            if (policy.fields.projects && retained?.length) {
                // A removal prepared while paused can only retain pairs present at the write.
                const links = current.metadata.projects ?? [];
                const projects = current.projectSelections.flatMap((selector, index) => {
                    const link = links[index];
                    return link && retained.some(selection => sameStrictJsonValue(selector, selection)) ? [{ selector, link }] : [];
                });
                metadata.projects = projects.map(({ link }) => link);
                projectSelections = projects.map(({ selector }) => selector);
            }
            const query = body.query ? normalizeUsageQuery(body.query) : current.query;
            const queryChanged = getUsageQueryKey(query) !== getUsageQueryKey(current.query);
            return publicProfileUpdated(await updatePublicProfileInTx(tx, row, {
                policyJson: JSON.stringify(policy), metadataJson: JSON.stringify({ disclosure: metadata,
                    projectSelections }),
                queryJson: JSON.stringify(query), snapshotJson: body.snapshot ? JSON.stringify(projectPublicProfileSnapshot(body.snapshot, policy))
                    : queryChanged || !current.snapshot ? null : JSON.stringify(projectPublicProfileSnapshot(current.snapshot, policy)),
                ...(body.layout ? { layoutJson: JSON.stringify(body.layout) } : {}), ...(appearance ? { appearanceJson: JSON.stringify(appearance) } : {}),
            }));
        }, { isolationLevel: 'ReadCommitted' });
    } finally {
        if (prepared) await discardPublicProfilePicture(prepared).catch(() => {
            log({ module: 'api', level: 'warn', accountId }, 'Public-profile picture candidate cleanup failed');
        });
        await cleanupPublicProfilePicturesAfterCommit(accountId);
    }
}
