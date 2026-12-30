import type { VoiceCarrierPreparation } from '@/voice/persistence/voiceConversationSession';
import { readVoiceConversationBindingMetadata } from './voiceConversationBindingMetadata';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { storage } from '@/sync/domains/state/storage';
import { readVoiceSessionOwnerMetadataFromState } from '@/voice/shared/readVoiceSessionOwnerMetadata';
import { isVoiceConversationSystemSessionMetadata } from '@/voice/persistence/voiceConversationSystemSessionLookup';
import type { VoiceAgentSelectionObserver } from '@/voice/binding/voiceConversationBindingTypes';
import type { StoreApi } from 'zustand/vanilla';

import { voiceSessionBindingStore } from './voiceConversationBindingStore';
import { normalizeNonEmptyString } from '@/voice/shared/normalizeNonEmptyString';
import type { VoiceConversationTargeting } from '@/voice/session/types';
import type { VoiceConversationBindingResolution, VoiceSessionBinding, VoiceConversationSelection } from './voiceConversationBindingTypes';
import { resolveVoiceConversationNavigationAddress } from './resolveVoiceConversationNavigationAddress';
import {
    areSessionAddressesEqual,
    normalizeSessionAddress,
    type SessionAddress,
} from '@/sync/domains/session/sessionAddress';

type VoiceSessionBindingStoreLike = StoreApi<Readonly<{
    bindingsByConversationSessionId: Record<string, VoiceSessionBinding>;
    bind: (binding: VoiceSessionBinding) => void;
    unbind: (conversationSessionId: string) => void;
    getByConversationSessionId: (conversationSessionId: string) => VoiceSessionBinding | null;
    getByControlSessionId: (controlSessionId: string) => VoiceSessionBinding | null;
    list: () => ReadonlyArray<VoiceSessionBinding>;
}>>;

function normalizeTargetSessionId(targetSessionId: string | null | undefined): string | null {
    return typeof targetSessionId === 'string' && targetSessionId.trim().length > 0 ? targetSessionId.trim() : null;
}

function haveSameTargetAddress(left: SessionAddress | null, right: SessionAddress | null): boolean {
    return left === null && right === null ? true : areSessionAddressesEqual(left, right);
}

function hasSameBindingSemantics(
    existing: VoiceSessionBinding,
    adapterId: string,
    resolution: VoiceConversationBindingResolution,
): boolean {
    return (
        existing.adapterId === adapterId
        && existing.controlSessionId === resolution.controlSessionId
        && existing.conversationSessionId === resolution.conversationSessionId
        && areSessionAddressesEqual(
            existing.conversationSessionAddress,
            resolution.conversationSessionAddress,
        )
        && existing.transcriptMode === resolution.transcriptMode
        && haveSameTargetAddress(existing.targetSessionAddress, resolution.targetSessionAddress)
    );
}

export function createVoiceSessionBindingManager(deps: Readonly<{
    store?: VoiceSessionBindingStoreLike;
    nowMs?: () => number;
    resolveBinding: (params: Readonly<{
        adapterId: string;
        controlSessionId: string;
        conversationSelection?: VoiceConversationSelection;
        onConversationSelection?: (selection: VoiceConversationSelection) => void;
        onAgentSelection?: VoiceAgentSelectionObserver;
        requestedTargetSessionId?: string | null;
        requestedTargetServerId?: string | null;
        continueAtRequestedRoot?: boolean;
        signal?: AbortSignal;
    }>) => Promise<(VoiceConversationBindingResolution & { carrierPreparation?: VoiceCarrierPreparation }) | null>;
    resolveExistingBindingByConversationSessionId?: (
        conversationSessionId: string,
    ) => VoiceSessionBinding | null;
    resolveConversationTargeting?: (
        adapterId: string,
    ) => VoiceConversationTargeting;
    appendTargetSwitchNote?: (params: Readonly<{
        conversationSessionId: string;
        previousTargetSessionAddress: SessionAddress | null;
        targetSessionAddress: SessionAddress | null;
    }>) => void;
    persistBinding?: (binding: VoiceSessionBinding) => Promise<void> | void;
}>) {
    const store = deps.store ?? voiceSessionBindingStore;
    const nowMs = deps.nowMs ?? (() => Date.now());
    const appendTargetSwitchNote = deps.appendTargetSwitchNote ?? (() => {});
    const persistBinding = deps.persistBinding ?? (() => {});
    const resolveExistingBindingByConversationSessionId =
        deps.resolveExistingBindingByConversationSessionId ?? (() => null);
    const resolveConversationTargeting =
        deps.resolveConversationTargeting ?? (() => 'route_target');

    const pendingPersistence = new Map<string, { binding: VoiceSessionBinding; completion: Promise<void> }>();
    const persistenceKey = (address: SessionAddress, accountId: string | undefined) =>
        JSON.stringify([address.serverId, accountId, address.sessionId]);
    const persistInOrder = (binding: VoiceSessionBinding): Promise<void> => {
        const lifetime = captureActiveServerAccountScopeLifetime();
        const key = persistenceKey(binding.conversationSessionAddress, lifetime?.scope.accountId);
        const pending = pendingPersistence.get(key);
        if (pending && hasSameBindingSemantics(pending.binding, binding.adapterId, binding)) {
            return pending.completion;
        }
        const write = async () => {
            if (lifetime && !lifetime.isCurrent()) return;
            await persistBinding(binding);
        };
        // A subsequent route change must reach persistence after this Start's write.
        const completion = (pending ? pending.completion.catch(() => {}).then(write) : write()).finally(() => {
            if (pendingPersistence.get(key)?.completion === completion) pendingPersistence.delete(key);
        });
        pendingPersistence.set(key, { binding, completion });
        return completion;
    };

    const ensureBound = async (params: Readonly<{
        adapterId: string;
        controlSessionId: string;
        conversationSelection?: VoiceConversationSelection;
        onConversationSelection?: (selection: VoiceConversationSelection) => void;
        onAgentSelection?: VoiceAgentSelectionObserver;
        requestedTargetSessionId?: string | null;
        requestedTargetServerId?: string | null;
        continueAtRequestedRoot?: boolean;
        signal?: AbortSignal;
        deferPersistence?: boolean;
    }>): Promise<(VoiceSessionBinding & {
        carrierPreparation?: VoiceCarrierPreparation;
        /** Deferred admissions only: settles when the carrier metadata holds this binding. */
        persistence?: Promise<void>;
    }) | null> => {
        const adapterId = normalizeNonEmptyString(params.adapterId);
        const controlSessionId = normalizeNonEmptyString(params.controlSessionId);
        const requestedTargetSessionId = normalizeTargetSessionId(params.requestedTargetSessionId);
        if (!adapterId || !controlSessionId) return null;

        const existing = store.getState().getByControlSessionId(controlSessionId);
        const resolution = await deps.resolveBinding({
            adapterId,
            controlSessionId,
            requestedTargetSessionId,
            requestedTargetServerId: params.requestedTargetServerId,
            ...(params.continueAtRequestedRoot ? { continueAtRequestedRoot: true } : {}),
            signal: params.signal,
            conversationSelection: params.conversationSelection,
            onConversationSelection: params.onConversationSelection,
            onAgentSelection: params.onAgentSelection,
        });
        params.signal?.throwIfAborted();
        if (!resolution) return null;
        return await admitResolvedBinding(adapterId, resolution, existing, params);
    };

    const admitResolvedBinding = async (
        adapterId: string,
        resolution: VoiceConversationBindingResolution & { carrierPreparation?: VoiceCarrierPreparation },
        existing: VoiceSessionBinding | null,
        params: Readonly<{
            signal?: AbortSignal;
            deferPersistence?: boolean;
            onConversationSelection?: (selection: VoiceConversationSelection) => void;
        }>,
    ) => {
        const { controlSessionId } = resolution;
        const persisted = readVoiceConversationBindingMetadata(
            resolution.conversationSessionId,
            readVoiceSessionOwnerMetadataFromState(storage.getState(), resolution.conversationSessionAddress),
            { sourceServerId: resolution.conversationSessionAddress.serverId },
        );
        const accountId = captureActiveServerAccountScopeLifetime()?.scope.accountId;
        const pending = pendingPersistence.get(persistenceKey(resolution.conversationSessionAddress, accountId));
        const latestWrite = pending ? pending.binding : persisted;
        const matchingWrite = latestWrite && hasSameBindingSemantics(latestWrite, adapterId, resolution) ? latestWrite : null;
        const admit = (binding: VoiceSessionBinding) => {
            store.getState().bind(binding);
            const admitted = store.getState().getByControlSessionId(controlSessionId);
            const preparation = resolution.carrierPreparation;
            if (admitted && preparation) Object.assign(admitted, { carrierPreparation: preparation });
            let persistence: Promise<void> | undefined;
            if (params.deferPersistence) {
                // Metadata persistence owns conflict retries. The caller overlaps this
                // write with its own preparation and must await it before starting a
                // Run that reads the carrier binding; a later Start retries a failure.
                persistence = matchingWrite ? pending?.completion ?? Promise.resolve() : persistInOrder(binding);
                fireAndForget(persistence, { tag: 'VoiceConversation.persistBinding', logError: false });
            }
            params.onConversationSelection?.({ kind: 'continue', conversationSessionAddress: binding.conversationSessionAddress });
            return preparation || persistence
                ? { ...binding, ...(preparation ? { carrierPreparation: preparation } : {}), ...(persistence ? { persistence } : {}) }
                : binding;
        };
        const previous = store.getState().getByConversationSessionId(resolution.conversationSessionId);
        const matchingLocal = existing && hasSameBindingSemantics(existing, adapterId, resolution) ? existing : null;
        const nextBinding: VoiceSessionBinding = matchingLocal ?? matchingWrite ?? {
            adapterId,
            controlSessionId: resolution.controlSessionId,
            conversationSessionId: resolution.conversationSessionId,
            conversationSessionAddress: resolution.conversationSessionAddress,
            transcriptMode: resolution.transcriptMode,
            targetSessionAddress: resolution.targetSessionAddress,
            updatedAt: nowMs(),
        };

        if (!params.deferPersistence) {
            // Local admission can outlive a rejected deferred write. Retry whenever
            // neither the persisted metadata nor the pending write has this binding.
            if (!matchingWrite) await persistInOrder(nextBinding);
            else await pending?.completion;
        }
        params.signal?.throwIfAborted();
        const admitted = admit(nextBinding);

        if (
            previous
            && previous.conversationSessionId === nextBinding.conversationSessionId
            && !haveSameTargetAddress(previous.targetSessionAddress, nextBinding.targetSessionAddress)
        ) {
            appendTargetSwitchNote({
                conversationSessionId: nextBinding.conversationSessionId,
                previousTargetSessionAddress: previous.targetSessionAddress,
                targetSessionAddress: nextBinding.targetSessionAddress,
            });
        }

        return admitted;
    };

    const replaceConversation = async (params: Readonly<{
        controlSessionId: string;
        conversationSessionAddress: SessionAddress;
        signal?: AbortSignal;
    }>) => {
        params.signal?.throwIfAborted();
        const existing = store.getState().getByControlSessionId(params.controlSessionId);
        if (!existing) return null;
        return await admitResolvedBinding(existing.adapterId, {
            ...existing,
            conversationSessionId: params.conversationSessionAddress.sessionId,
            conversationSessionAddress: params.conversationSessionAddress,
        }, existing, params);
    };

    /**
     * Owns the "should we rebind when opening the conversation?" policy that used
     * to live inline in the voice surface action handler. Given the currently
     * resolved open-conversation session and the requested route target, it
     * decides whether the existing binding still matches; if not (or none exists)
     * it rebinds through `ensureBound` and returns the conversation session id the
     * caller should navigate to. The UI only requests "open conversation X for
     * control session Y targeting Z" — it no longer encodes binding decisions.
     */
    const ensureBoundForOpenConversation = async (params: Readonly<{
        openConversationSessionId: string;
        fallbackControlSessionId: string | null;
        activeAdapterId: string | null;
        providerId: string;
        requestedTargetSessionId: string | null;
        requestedTargetServerId?: string | null;
    }>): Promise<{ conversationSessionId: string | null; conversationServerId: string | null } | null> => {
        const openConversationSessionId = normalizeNonEmptyString(params.openConversationSessionId);
        if (!openConversationSessionId) return null;

        const requestedTargetSessionId = normalizeTargetSessionId(params.requestedTargetSessionId);
        const requestedTargetSessionAddress = normalizeSessionAddress(
            params.requestedTargetServerId,
            requestedTargetSessionId,
        );
        const existing = resolveExistingBindingByConversationSessionId(openConversationSessionId);
        // The binding already holds the Home of both the target and the conversation
        // carrier, so the caller never has to re-derive one from the active Home.
        const existingConversationServerId = existing?.conversationSessionAddress?.serverId ?? null;
        if (existing?.lifetime === 'runtime_attempt') {
            const address = resolveVoiceConversationNavigationAddress(existing);
            return {
                conversationSessionId: address?.sessionId ?? null,
                conversationServerId: address?.serverId ?? null,
            };
        }
        if (
            existing
            && resolveConversationTargeting(existing.adapterId) === 'bound_conversation'
        ) {
            return { conversationSessionId: openConversationSessionId, conversationServerId: existingConversationServerId };
        }
        const shouldRebind =
            !existing
            || !haveSameTargetAddress(existing.targetSessionAddress, requestedTargetSessionAddress);
        if (!shouldRebind) {
            return { conversationSessionId: openConversationSessionId, conversationServerId: existingConversationServerId };
        }

        const rebindAdapterId =
            normalizeNonEmptyString(existing?.adapterId)
            ?? normalizeNonEmptyString(params.activeAdapterId)
            ?? normalizeNonEmptyString(params.providerId);
        const controlSessionId = normalizeNonEmptyString(params.fallbackControlSessionId);
        if (!rebindAdapterId || !controlSessionId) {
            return { conversationSessionId: openConversationSessionId, conversationServerId: existingConversationServerId };
        }

        const rebound = await ensureBound({
            adapterId: rebindAdapterId,
            controlSessionId,
            requestedTargetSessionId,
            requestedTargetServerId: params.requestedTargetServerId,
        });
        return rebound
            ? {
                conversationSessionId: rebound.conversationSessionId,
                conversationServerId: rebound.conversationSessionAddress?.serverId ?? null,
            }
            : { conversationSessionId: openConversationSessionId, conversationServerId: existingConversationServerId };
    };

    const syncTargetSession = async (params: Readonly<{
        controlSessionId: string;
        targetSessionAddress: SessionAddress | null;
    }>): Promise<VoiceSessionBinding | null> => {
        const controlSessionId = normalizeNonEmptyString(params.controlSessionId);
        if (!controlSessionId) return null;
        const previous = store.getState().getByControlSessionId(controlSessionId);
        if (!previous) return null;
        const targetSessionAddress = params.targetSessionAddress
            ? normalizeSessionAddress(
                params.targetSessionAddress.serverId,
                params.targetSessionAddress.sessionId,
            )
            : null;
        if (targetSessionAddress && (
            areSessionAddressesEqual(previous.conversationSessionAddress, targetSessionAddress)
            || isVoiceConversationSystemSessionMetadata(
                readVoiceSessionOwnerMetadataFromState(storage.getState(), targetSessionAddress),
            )
        )) return previous;
        if (haveSameTargetAddress(previous.targetSessionAddress, targetSessionAddress)) return previous;

        const nextBinding: VoiceSessionBinding = {
            ...previous,
            targetSessionAddress,
            updatedAt: nowMs(),
        };
        store.getState().bind(nextBinding);
        // The call acts on the new target at once. A Home that is slow or away only delays the saved copy;
        // when saving fails, a later Start writes it again.
        fireAndForget(persistInOrder(nextBinding), { tag: 'VoiceConversation.persistBinding', logError: false });
        appendTargetSwitchNote({
            conversationSessionId: nextBinding.conversationSessionId,
            previousTargetSessionAddress: previous.targetSessionAddress,
            targetSessionAddress,
        });
        return nextBinding;
    };

    return {
        ensureBound,
        ensureBoundForOpenConversation,
        replaceConversation,
        syncTargetSession,
        getByConversationSessionId: (conversationSessionId: string) => store.getState().getByConversationSessionId(conversationSessionId),
        getByControlSessionId: (controlSessionId: string) => store.getState().getByControlSessionId(controlSessionId),
        list: () => store.getState().list(),
    };
}
