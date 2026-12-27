import { ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID } from '@happier-dev/protocol/sessions/follow/changes';
import type { ApiChangeEntry } from '@/sync/api/types/apiTypes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readDiscussionChangeHintV1 } from '@happier-dev/protocol/discussions';
import { decodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { isDeploymentArtifactKindV1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { readArtifactKindsChangeHintV1 } from '@happier-dev/protocol/changes';
import { retireConditionalHttpReadsForServerAccount } from '@/sync/api/httpConditionalCache';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

export type MountedDiscussionChangeWatch = Readonly<{
    dispose(): void;
}>;

export type DiscussionMessageChanges = Readonly<{
    seqs: ReadonlySet<number>;
    exactOnly: boolean;
    appendedSeq?: number;
}>;

type ActiveWatch = Readonly<{
    scope: ServerAccountScope;
    address: Readonly<{ serverId: string }>;
    onInvalidated(discussionIds: readonly string[], revisions: ReadonlyMap<string, number>, readStateOnlyIds?: ReadonlySet<string>,
        docArtifactIds?: ReadonlySet<string>, messageChanges?: ReadonlyMap<string, DiscussionMessageChanges>): void;
    onSettingsInvalidated?: (discussionId: string) => void;
    includeDocSourceChanges?: (artifactId?: string) => boolean;
    onSnapshotInvalidated?: (reconnected: boolean) => void;
    onDeliveryPolicyInvalidated?: () => void;
    readNotCurrent?: () => boolean;
}>;

const activeWatches = new Set<ActiveWatch>();
/** Equal Discussion reads of one Account share a request under this name. */
export const DISCUSSIONS_CACHE_NAMESPACE = 'discussions';

function mayAffectDiscussionSource(kinds: readonly string[] | null | undefined): boolean {
    // Deployment records do not supply broad Doc discovery. Exact mounted
    // sources and unclassified, legacy Artifacts can still require recovery.
    return kinds == null || kinds.some(encoded => {
        const { kindHint } = decodeArtifactKindV1(encoded);
        return kindHint === null || !isDeploymentArtifactKindV1(kindHint);
    });
}

/**
 * Observe detailed AccountChange pages and the incumbent Home's snapshot
 * revalidation for a mounted Discussion. The Home still owns its connection
 * and cursor; this only asks the repository to reread canonical HTTP state.
 */
export function watchMountedDiscussions(input: Readonly<{
    scope: ServerAccountScope;
    address: Readonly<{ serverId: string }>;
    onInvalidated: ActiveWatch['onInvalidated'];
    onSettingsInvalidated?: (discussionId: string) => void;
    includeDocSourceChanges?: (artifactId?: string) => boolean;
    onSnapshotInvalidated?: (reconnected: boolean) => void;
    onDeliveryPolicyInvalidated?: () => void;
    /**
     * Whether a mounted read did not succeed. Discussion and doc rows arrive through the changes
     * catch-up (`publishMountedDiscussionChanges`), so a primary-Home reconnect re-reads only then.
     */
    readNotCurrent?: () => boolean;
}>): MountedDiscussionChangeWatch {
    const watch: ActiveWatch = Object.freeze({
        scope: Object.freeze({ ...input.scope }),
        address: Object.freeze({ ...input.address }),
        onInvalidated: input.onInvalidated,
        onSettingsInvalidated: input.onSettingsInvalidated,
        includeDocSourceChanges: input.includeDocSourceChanges,
        onSnapshotInvalidated: input.onSnapshotInvalidated,
        onDeliveryPolicyInvalidated: input.onDeliveryPolicyInvalidated,
        readNotCurrent: input.readNotCurrent,
    });
    activeWatches.add(watch);
    const stopSnapshotWatch = (input.onSnapshotInvalidated || input.onDeliveryPolicyInvalidated) ? subscribeHomeAccountChange(event => {
        if (!areServerProfileIdentifiersEquivalent(event.serverId, watch.address.serverId) || event.feedPageConsumed) return;
        if (!event.changesCatchUp && event.changeKinds?.includes('account')
            && event.entityIds?.includes(ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID)) {
            retireConditionalHttpReadsForServerAccount(DISCUSSIONS_CACHE_NAMESPACE, watch.scope.serverId, watch.scope.accountId);
            watch.onDeliveryPolicyInvalidated?.();
        }
        if (event.discussionAffects === false || event.source === undefined) return;
        for (const id of event.discussionSettingsChangedIds ?? []) watch.onSettingsInvalidated?.(id);
        if (event.discussionAppend) {
            const { discussionId, seq } = event.discussionAppend;
            watch.onInvalidated([discussionId], new Map(), undefined, undefined,
                new Map([[discussionId, { seqs: new Set([seq]), exactOnly: false, appendedSeq: seq }]]));
            return;
        }
        // The focused Home delivers normal changes via detailed pages. The
        // recovery subscription admits cursor repairs, snapshots and reconnects.
        // A secondary Home socket must carry a relevant producer fact.
        if (event.source === 'socket' && event.discussionAffects !== true
            && !(event.changeKinds?.includes('artifact') && (
                (mayAffectDiscussionSource(event.artifactKinds) && watch.includeDocSourceChanges?.())
                || event.entityIds?.some(id => watch.includeDocSourceChanges?.(id))
            ))) return;
        watch.onSnapshotInvalidated?.(event.source === 'connected');
    }, { includeCatchUpPending: 'recovery', serverIds: [watch.address.serverId], reconnect: { readNotCurrent: () => watch.readNotCurrent?.() === true } }) : undefined;
    let disposed = false;
    return Object.freeze({
        dispose(): void {
            if (disposed) return;
            disposed = true;
            activeWatches.delete(watch);
            stopSnapshotWatch?.();
        },
    });
}

/**
 * Called by the one changes-page application path before checkpointing. A
 * narrow read is safe when the page follows any coalesced resource change.
 */
export function publishMountedDiscussionChanges(input: Readonly<{
    serverId: string;
    accountId: string;
    changes: readonly ApiChangeEntry[];
    afterCursor?: number;
}>): void {
    if (activeWatches.size === 0) return;
    const revisions = new Map<string, number>();
    const readStateOnly = new Map<string, boolean>();
    const settingsChangedIds = new Set<string>();
    const messageChanges = new Map<string, DiscussionMessageChanges>();
    const after = input.afterCursor ?? 0;
    const docArtifactIds = new Set<string>();
    const exactDocCandidates: string[] = [];
    let deliveryPolicyChanged = false;
    for (const change of input.changes) {
        if (change.kind === 'account' && change.entityId === ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID && change.cursor > after) {
            deliveryPolicyChanged = true;
        }
        if (change.kind === 'artifact') {
            if (mayAffectDiscussionSource(readArtifactKindsChangeHintV1(change.hint))) docArtifactIds.add(change.entityId);
            else exactDocCandidates.push(change.entityId);
        }
        if (change.kind !== 'discussion') continue;
        revisions.set(change.entityId, Math.max(revisions.get(change.entityId) ?? 0, change.cursor));
        const hint = readDiscussionChangeHintV1(change.hint);
        const settingsCursor = hint?.settingsChangedAt === true ? change.cursor : hint?.settingsChangedAt;
        if (settingsCursor !== undefined && settingsCursor > after) settingsChangedIds.add(change.entityId);
        readStateOnly.set(change.entityId, readStateOnly.get(change.entityId) !== false
            && hint?.changes.readState === true && hint.changes.resource !== true);
        const messages = hint?.messageChanges;
        if (!messages) continue;
        const seqs = new Set(messages.previous.filter(row => row.cursor > after).map(row => row.seq));
        if (messages.latestSeq !== undefined) seqs.add(messages.latestSeq);
        if (seqs.size > 0) messageChanges.set(change.entityId, {
            seqs,
            exactOnly: messages.append !== true && messages.latestSeq !== undefined && messages.previousResourceCursor <= after,
            ...(messages.append === true && messages.latestSeq !== undefined && messages.previousResourceCursor <= after
                && seqs.size === 1 ? { appendedSeq: messages.latestSeq } : {}),
        });
    }
    const readStateOnlyIds = new Set([...readStateOnly].filter(([, only]) => only).map(([id]) => id));
    const discussionIds = [...revisions.keys()];
    const discussionChanged = discussionIds.length > 0;
    if (!deliveryPolicyChanged && !discussionChanged && docArtifactIds.size === 0 && exactDocCandidates.length === 0) return;

    const watches = [...activeWatches].filter(watch => input.accountId === watch.scope.accountId
        && areServerProfileIdentifiersEquivalent(input.serverId, watch.address.serverId));
    // The reads these watches start must answer this change, so they join each other but no earlier read.
    if (discussionChanged || deliveryPolicyChanged) for (const { scope } of watches) {
        retireConditionalHttpReadsForServerAccount(DISCUSSIONS_CACHE_NAMESPACE, scope.serverId, scope.accountId);
    }
    for (const watch of watches) {
        const exactDocIds = exactDocCandidates.filter(id => watch.includeDocSourceChanges?.(id));
        const affectedDocIds = exactDocIds.length > 0 ? new Set([...docArtifactIds, ...exactDocIds]) : docArtifactIds;
        const docChanged = affectedDocIds.size > 0;
        try {
            if (deliveryPolicyChanged) watch.onDeliveryPolicyInvalidated?.();
            if (!discussionChanged && !(exactDocIds.length > 0 || (docChanged && watch.includeDocSourceChanges?.()))) continue;
            if (messageChanges.size > 0) watch.onInvalidated(discussionIds, revisions, readStateOnlyIds, affectedDocIds, messageChanges);
            else if (docChanged) watch.onInvalidated(discussionIds, revisions, readStateOnlyIds, affectedDocIds);
            else if (readStateOnlyIds.size > 0) watch.onInvalidated(discussionIds, revisions, readStateOnlyIds);
            else watch.onInvalidated(discussionIds, revisions);
            for (const id of settingsChangedIds) watch.onSettingsInvalidated?.(id);
        } catch {
            // A presentation refresh cannot suppress sibling observers or the
            // AccountChange owner's own canonical materialization/checkpoint.
        }
    }
}
