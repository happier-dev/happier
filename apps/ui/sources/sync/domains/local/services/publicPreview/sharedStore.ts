import type { LocalServicePublicExposureV1, LocalServicePublicPreviewSnapshotV1 } from '@happier-dev/protocol/local/services/public/v1';

import { createSharedSubscriptionStore } from '@/sync/runtime/subscriptions/sharedSubscriptionStore';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { subscribeMachineRpcRecovery } from '@/sync/runtime/orchestration/serverScopedRpc/subscribeMachineRpcRecovery';
import { subscribeLocalServiceCredentialRetirement } from '../inventory/sharedStore';
import { subscribeLocalServicePublicPreviewChanges } from './changes';
import type {
    LocalServicePublicPreviewStatusClientInput,
    LocalServicePublicPreviewStatusClientResult,
} from './api';
import { fetchLocalServicePublicPreviewStatusViaMachineRpc } from './machineRpc';
import {
    applyLocalServicePublicPreviewRefreshFailed,
    applyLocalServicePublicPreviewRefreshStarted,
    applyLocalServicePublicPreviewExposureReceipt,
    applyLocalServicePublicPreviewSnapshot,
    createLocalServicePublicPreviewState,
    type LocalServicePublicPreviewState,
} from './store';

export type LocalServicePublicPreviewStatusClient = (
    input: LocalServicePublicPreviewStatusClientInput,
) => Promise<LocalServicePublicPreviewStatusClientResult>;

export type LocalServicePublicPreviewStoreKeyInput = Readonly<{
    machineId: string;
    serverId?: string | null;
    accountId?: string | null;
    credentialKey?: string | null;
    sessionId?: string | null;
    previewId?: string | null;
    exposureId?: string | null;
}>;

export const EMPTY_LOCAL_SERVICE_PUBLIC_PREVIEW_STATE: LocalServicePublicPreviewState = (
    createLocalServicePublicPreviewState()
);

const defaultStatusClient: LocalServicePublicPreviewStatusClient = (input) => (
    fetchLocalServicePublicPreviewStatusViaMachineRpc(input)
);

function normalizeOptionalId(value: string | null | undefined): string | null {
    const trimmed = String(value ?? '').trim();
    return trimmed.length > 0 ? trimmed : null;
}

/**
 * SB-A: this was the fifth hand-rolled copy of the shared subscription lifecycle — 245 lines
 * re-implementing entry/refCount/in-flight/abort/notify that the other four local-service domains
 * had already collapsed onto `sharedSubscriptionStore.ts`. It was the only one of the five without
 * the factory import, and its unsubscribe lacked the factory's `subscribed` idempotency guard, so a
 * double unsubscribe decremented `refCount` twice.
 *
 * The one thing the factory genuinely lacked was refresh-on-publish-miss: an entry pinned to a
 * narrower scope than the publication (one `exposureId`) must re-fetch rather than adopt a snapshot
 * describing a different exposure. That is now the factory's `snapshotCoversEntry` hook, so this
 * file is a configuration and no longer a second implementation.
 */
function sameServerAndMachine(
    entry: LocalServicePublicPreviewStoreKeyInput,
    input: LocalServicePublicPreviewStoreKeyInput,
): boolean {
    return entry.machineId === input.machineId
        && (entry.accountId ?? null) === (input.accountId ?? null)
        && (entry.serverId ?? null) === (input.serverId ?? null);
}

function exposureCoversScope(exposure: LocalServicePublicExposureV1, entry: LocalServicePublicPreviewStoreKeyInput): boolean {
    return exposure.machineId === entry.machineId
        && (!entry.sessionId || exposure.sessionId === entry.sessionId)
        && (!entry.previewId || exposure.previewId === entry.previewId)
        && (!entry.exposureId || exposure.exposureId === entry.exposureId);
}

const store = createSharedSubscriptionStore<
    LocalServicePublicPreviewStoreKeyInput,
    LocalServicePublicPreviewState,
    LocalServicePublicPreviewSnapshotV1,
    LocalServicePublicPreviewStatusClient
>({
    emptyState: EMPTY_LOCAL_SERVICE_PUBLIC_PREVIEW_STATE,
    createState: createLocalServicePublicPreviewState,
    normalizeInput: (input) => ({
        machineId: input.machineId,
        serverId: resolveServerProfileScopeIdForIdentifier(input.serverId) || null,
        accountId: input.accountId ?? null,
        credentialKey: input.credentialKey ?? null,
        sessionId: normalizeOptionalId(input.sessionId),
        previewId: normalizeOptionalId(input.previewId),
        exposureId: normalizeOptionalId(input.exposureId),
    }),
    storeKey: (input) => [
        input.serverId ?? '',
        input.accountId ?? '',
        input.machineId,
        input.sessionId ?? '',
        input.previewId ?? '',
        input.exposureId ?? '',
    ].join('::'),
    defaultSnapshotClient: defaultStatusClient,
    subscribeRetirement: subscribeLocalServiceCredentialRetirement,
    subscribeRecovery: (input, recover) => {
        const unsubscribeChanges = subscribeLocalServicePublicPreviewChanges(input, () => recover(true));
        const unsubscribeRecovery = subscribeMachineRpcRecovery({ ...input, expectedAccountId: input.accountId }, () => recover(true));
        return () => { unsubscribeChanges(); unsubscribeRecovery(); };
    },
    beginRefresh: (state) => applyLocalServicePublicPreviewRefreshStarted(state),
    refresh: async ({ input, state, snapshotClient, signal }) => {
        const receivedAt = state.generatedAt;
        const result = await snapshotClient({
            request: {
                machineId: input.machineId,
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(input.previewId ? { previewId: input.previewId } : {}),
                ...(input.exposureId ? { exposureId: input.exposureId } : {}),
            },
            serverId: input.serverId ?? null,
            accountId: input.accountId ?? null,
            signal,
        });
        return (current: LocalServicePublicPreviewState) => result.ok
            ? applyLocalServicePublicPreviewSnapshot(current, result.snapshot, state.exposuresById)
            : current.generatedAt !== receivedAt ? current : applyLocalServicePublicPreviewRefreshFailed(current);
    },
    failRefresh: (state) => applyLocalServicePublicPreviewRefreshFailed(state),
    applySnapshot: applyLocalServicePublicPreviewSnapshot,
    // Which entries a publication can affect: same server + machine, and no contradicting scope.
    matchesPublish: (entryInput, publishInput) => {
        if (!sameServerAndMachine(entryInput, publishInput)) return false;
        const sessionId = normalizeOptionalId(publishInput.sessionId);
        const previewId = normalizeOptionalId(publishInput.previewId);
        const exposureId = normalizeOptionalId(publishInput.exposureId);
        return (!entryInput.sessionId || !sessionId || entryInput.sessionId === sessionId)
            && (!entryInput.previewId || !previewId || entryInput.previewId === previewId)
            && (!entryInput.exposureId || !exposureId || entryInput.exposureId === exposureId);
    },
    // Whether the payload actually describes this entry. A miss refreshes instead of applying.
    snapshotCoversEntry: (entryInput, snapshot, publishInput) => {
        if (entryInput.machineId !== snapshot.machineId) return false;
        if (publishInput.exposureId && !entryInput.exposureId) return false;
        if (snapshot.sessionId && entryInput.sessionId !== snapshot.sessionId) return false;
        if (snapshot.previewId && entryInput.previewId !== snapshot.previewId) return false;
        if (entryInput.exposureId) {
            return snapshot.exposures.length > 0
                && snapshot.exposures.every((exposure) => exposure.exposureId === entryInput.exposureId);
        }
        return true;
    },
    applyPartialSnapshot: (state, entry, snapshot, published) => {
        if (!published.exposureId) return state;
        const revoked = snapshot.exposures.find(row => row.state === 'revoked'
            && row.exposureId === published.exposureId && exposureCoversScope(row, entry));
        return revoked ? applyLocalServicePublicPreviewExposureReceipt(state, revoked) : state;
    },
});

export type SubscribeLocalServicePublicPreviewStoreOptions = Readonly<{
    statusClient?: LocalServicePublicPreviewStatusClient;
    nowMs?: () => number;
}>;

export function getLocalServicePublicPreviewState(
    input: LocalServicePublicPreviewStoreKeyInput,
): LocalServicePublicPreviewState {
    return store.getState(input);
}

export function subscribeLocalServicePublicPreviewStore(
    input: LocalServicePublicPreviewStoreKeyInput,
    listener: () => void,
    options?: SubscribeLocalServicePublicPreviewStoreOptions,
): () => void {
    return store.subscribe(input, listener, {
        ...(options?.statusClient ? { snapshotClient: options.statusClient } : {}),
        ...(options?.nowMs ? { nowMs: options.nowMs } : {}),
    });
}

export function invalidateLocalServicePublicPreviewStore(
    input: LocalServicePublicPreviewStoreKeyInput,
): void {
    store.invalidate(input);
}

export function publishLocalServicePublicPreviewSnapshot(
    input: LocalServicePublicPreviewStoreKeyInput,
    snapshot: LocalServicePublicPreviewSnapshotV1,
): void {
    store.publish(input, snapshot);
}

export function publishLocalServicePublicPreviewCreation(
    scope: Pick<LocalServicePublicPreviewStoreKeyInput, 'serverId' | 'accountId' | 'credentialKey'>,
    exposure: LocalServicePublicExposureV1,
): void {
    store.publishUpdate({
        ...scope,
        machineId: exposure.machineId,
        sessionId: exposure.sessionId,
        previewId: exposure.previewId,
        exposureId: exposure.exposureId,
    }, (state, entry) => {
        // A later lifecycle update may already have reached this scope.
        if (state.exposuresById.has(exposure.exposureId) || !exposureCoversScope(exposure, entry)) return state;
        return applyLocalServicePublicPreviewExposureReceipt(state, exposure);
    });
}

export function resetLocalServicePublicPreviewStoreForTests(): void {
    store.reset();
}
