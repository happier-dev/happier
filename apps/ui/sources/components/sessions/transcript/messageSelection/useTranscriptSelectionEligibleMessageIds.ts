import * as React from 'react';

import { isSessionDebugInformationEnabled } from '@/components/sessions/debug/sessionDebugInformation';
import { parseSessionMediaMessageMeta } from '@/sync/domains/session/media/sessionMediaMessageMeta';
import { settingsDefaults, type Settings } from '@/sync/domains/settings/settings';
import type { Message } from "@happier-dev/session-core/messages";
import { sortTranscriptMessagesOldestFirst } from "@happier-dev/session-core/messages";
import { getStorage, useStorage, useSetting } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import {
    registerSessionTranscriptDerivedCacheClear,
    registerSessionTranscriptDerivedCacheClearAll,
} from '@/sync/runtime/sessionTranscriptDerivedCaches';
import type { SessionMessages } from '@/sync/store/domains/messages';
import type { StorageState } from '@/sync/store/types';
import type { Metadata } from '@happier-dev/session-core/state';
import { useSessionDebugInformationEnabled } from '@/sync/runtime/useSessionDebugInformationEnabled';

import { isAgentTextMessageActivelyStreamingForSelection, resolveSelectableMessageText } from './resolveSelectableMessageText';
import {
    isTranscriptSelectionHiddenUnsupportedContent,
    normalizeTranscriptSelectionThinkingVisibility,
    shouldExcludeMessageFromTranscriptSelection,
} from './transcriptSelectionMessageVisibility';
import {
    TranscriptMessageSelectionProvider,
    useSyncTranscriptSelectionEligibleIds,
    useTranscriptSelectionState,
} from './TranscriptMessageSelectionContext';

const EMPTY_ELIGIBLE_MESSAGE_IDS: readonly string[] = Object.freeze([]);
const IDLE_SUBSCRIPTION_SCOPE: StorageSubscriptionScope = Object.freeze({
    sessionMessages: EMPTY_ELIGIBLE_MESSAGE_IDS,
});
const ELIGIBLE_IDS_CACHE_MAX = 100;
const MAX_VARIANTS_PER_TRANSCRIPT = 16;

// String-only auxiliary cache (zero references to SessionMessages, Message, reducerState, or messageIdsOldestFirst).
// Preserves array reference identity across equivalent scans and transiently-unloaded (`isLoaded === false`) transcripts,
// and clears on both per-session eviction/delete and server/account scope reset.
const eligibleIdsBySessionCache = new Map<string, Readonly<{
    signature: string;
    ids: readonly string[];
}>>();

// Weakly keyed on the SessionMessages wrapper: holds ZERO strong references to SessionMessages or decrypted messages.
const exactEligibleIdsBySessionMessages = new WeakMap<SessionMessages, Map<string, readonly string[]>>();

type StructuralEligibleIdsEntry = Readonly<{
    transcriptStructureVersion: number;
    isLoaded: boolean | undefined;
    ids: readonly string[];
}>;

// Weakly keyed on (reducerState -> messageIdsOldestFirst): serves O(1) hits across streaming text-only deltas
// (which replace the SessionMessages wrapper while preserving reducerState, messageIdsOldestFirst,
// transcriptStructureVersion, and isLoaded), while holding ZERO strong references to any transcript object.
const structuralEligibleIdsByTranscript = new WeakMap<
    object,
    WeakMap<readonly string[], Map<string, StructuralEligibleIdsEntry>>
>();

registerSessionTranscriptDerivedCacheClear((sessionId) => {
    const prefix = `${sessionId}\0`;
    for (const key of eligibleIdsBySessionCache.keys()) {
        if (key.startsWith(prefix)) eligibleIdsBySessionCache.delete(key);
    }
});

registerSessionTranscriptDerivedCacheClearAll(() => {
    eligibleIdsBySessionCache.clear();
});

function readDiscardedMessageLocalIds(metadata: Metadata | null | undefined): readonly string[] {
    const localIds = metadata?.discardedCommittedMessageLocalIds;
    if (!Array.isArray(localIds) || localIds.length === 0) return EMPTY_ELIGIBLE_MESSAGE_IDS;
    return localIds
        .map((localId) => (typeof localId === 'string' ? localId.trim() : ''))
        .filter((localId) => localId.length > 0)
        .sort();
}

function buildDiscardedMessageLocalIdsSignature(metadata: Metadata | null | undefined): string {
    return readDiscardedMessageLocalIds(metadata).join('\0');
}

function listMessagesByFallbackOrder(messagesById: Record<string, Message | undefined>): Message[] {
    return sortTranscriptMessagesOldestFirst(Object.values(messagesById)
        .filter((message): message is Message => message != null));
}

function areStringArraysEqual(left: readonly string[], right: readonly string[]): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
        if (left[index] !== right[index]) return false;
    }
    return true;
}

type MessageEligibilityResult = Readonly<{
    token: string;
    eligible: boolean;
}>;

type CachedMessageEligibilityEntry = Readonly<{
    text: unknown;
    meta: unknown;
    result: MessageEligibilityResult;
}>;

// Committed Message objects in messagesById retain identity across streaming deltas.
// Actively streaming messages are never cached (a streaming object may be reused in place when it
// completes), and cached entries validate `text`/`meta` references so in-place mutations never stale.
const messageEligibilityCache = new WeakMap<Message, Array<CachedMessageEligibilityEntry | undefined>>();

function resolveMessageEligibility(message: Message, discarded: boolean, hiddenThinking: boolean, debugInformationEnabled: boolean): MessageEligibilityResult {
    const isTextMessage = message.kind === 'user-text' || message.kind === 'agent-text';
    if (isTextMessage && !discarded && isAgentTextMessageActivelyStreamingForSelection(message)) {
        // Active assistant segments change text very frequently. Their selection eligibility cannot
        // change until the segment leaves the streaming state, so keep this token independent of text.
        return { token: `${message.id}:${message.kind}:streaming`, eligible: false };
    }

    const flagSlot = (discarded ? 4 : 0) | (hiddenThinking ? 2 : 0) | (debugInformationEnabled ? 1 : 0);
    const text = 'text' in message ? message.text : undefined;
    const meta = message.meta;
    let slots = messageEligibilityCache.get(message);
    const cached = slots?.[flagSlot];
    if (cached !== undefined && cached.text === text && cached.meta === meta) {
        return cached.result;
    }

    let token = `${message.id}:unsupported`;
    let eligible = false;

    if (isTextMessage) {
        if (discarded) {
            token = `${message.id}:${message.kind}:discarded`;
        } else if (isTranscriptSelectionHiddenUnsupportedContent(message, debugInformationEnabled)) {
            token = `${message.id}:${message.kind}:unsupported-content-hidden`;
        } else if (hiddenThinking && shouldExcludeMessageFromTranscriptSelection(message, {
            sessionThinkingDisplayMode: 'hidden',
            debugInformationEnabled,
        })) {
            token = `${message.id}:${message.kind}:thinking-hidden`;
        } else {
            const parsedSessionMediaMeta = message.kind === 'user-text'
                ? parseSessionMediaMessageMeta(message.meta)
                : null;
            const hasLegacyAttachments = parsedSessionMediaMeta != null
                && 'legacyAttachments' in parsedSessionMediaMeta
                && parsedSessionMediaMeta.legacyAttachments != null;
            const selectable = resolveSelectableMessageText({
                message,
                isStructuredOnly: false,
                hasAttachmentBlockToStrip: message.kind === 'user-text' && hasLegacyAttachments,
            });
            eligible = selectable != null;
            token = `${message.id}:${message.kind}:${eligible ? 'eligible' : 'empty'}`;
        }
    }

    const result: MessageEligibilityResult = { token, eligible };
    if (!slots) {
        slots = new Array<CachedMessageEligibilityEntry | undefined>(8);
        messageEligibilityCache.set(message, slots);
    }
    slots[flagSlot] = { text, meta, result };
    return result;
}

function readCachedEligibleIds(cacheKey: string): readonly string[] | null {
    const cached = eligibleIdsBySessionCache.get(cacheKey);
    if (!cached) return null;
    eligibleIdsBySessionCache.delete(cacheKey);
    eligibleIdsBySessionCache.set(cacheKey, cached);
    return cached.ids;
}

function setBoundedVariantEntry<T>(map: Map<string, T>, variantKey: string, value: T): void {
    map.delete(variantKey);
    map.set(variantKey, value);
    while (map.size > MAX_VARIANTS_PER_TRANSCRIPT) {
        const oldestKey = map.keys().next().value;
        if (typeof oldestKey !== 'string') break;
        map.delete(oldestKey);
    }
}

function writeExactEligibleIds(
    sessionMessages: SessionMessages | undefined,
    variantKey: string,
    ids: readonly string[],
): void {
    if (!sessionMessages) return;
    let byVariant = exactEligibleIdsBySessionMessages.get(sessionMessages);
    if (!byVariant) {
        byVariant = new Map<string, readonly string[]>();
        exactEligibleIdsBySessionMessages.set(sessionMessages, byVariant);
    }
    setBoundedVariantEntry(byVariant, variantKey, ids);
}

function readStructuralEligibleIds(
    sessionMessages: SessionMessages | undefined,
    variantKey: string,
): readonly string[] | null {
    if (!sessionMessages) return null;
    const exactHit = exactEligibleIdsBySessionMessages.get(sessionMessages)?.get(variantKey);
    if (exactHit !== undefined) return exactHit;

    // Text-only streaming deltas bump messagesVersion and replace the SessionMessages wrapper,
    // while intentionally preserving transcriptStructureVersion, messageIdsOldestFirst, reducerState, and isLoaded.
    const structureVersion = sessionMessages.transcriptStructureVersion;
    const reducerState = sessionMessages.reducerState;
    const messageIdsOldestFirst = sessionMessages.messageIdsOldestFirst;
    if (
        typeof structureVersion !== 'number'
        || typeof reducerState !== 'object'
        || reducerState === null
        || !Array.isArray(messageIdsOldestFirst)
    ) {
        return null;
    }

    const entry = structuralEligibleIdsByTranscript.get(reducerState)?.get(messageIdsOldestFirst)?.get(variantKey);
    if (
        !entry
        || entry.transcriptStructureVersion !== structureVersion
        || entry.isLoaded !== sessionMessages.isLoaded
    ) {
        return null;
    }

    writeExactEligibleIds(sessionMessages, variantKey, entry.ids);
    return entry.ids;
}

function writeStructuralEligibleIds(
    sessionMessages: SessionMessages | undefined,
    variantKey: string,
    ids: readonly string[],
): void {
    if (!sessionMessages) return;
    writeExactEligibleIds(sessionMessages, variantKey, ids);

    const structureVersion = sessionMessages.transcriptStructureVersion;
    const reducerState = sessionMessages.reducerState;
    const messageIdsOldestFirst = sessionMessages.messageIdsOldestFirst;
    if (
        typeof structureVersion !== 'number'
        || typeof reducerState !== 'object'
        || reducerState === null
        || !Array.isArray(messageIdsOldestFirst)
    ) {
        return;
    }

    let byIds = structuralEligibleIdsByTranscript.get(reducerState);
    if (!byIds) {
        byIds = new WeakMap<readonly string[], Map<string, StructuralEligibleIdsEntry>>();
        structuralEligibleIdsByTranscript.set(reducerState, byIds);
    }
    let byVariant = byIds.get(messageIdsOldestFirst);
    if (!byVariant) {
        byVariant = new Map<string, StructuralEligibleIdsEntry>();
        byIds.set(messageIdsOldestFirst, byVariant);
    }
    setBoundedVariantEntry(byVariant, variantKey, {
        transcriptStructureVersion: structureVersion,
        isLoaded: sessionMessages.isLoaded,
        ids,
    });
}

function rememberEligibleIds(
    cacheKey: string,
    signature: string,
    ids: readonly string[],
    sessionMessages: SessionMessages | undefined,
    variantKey: string,
): readonly string[] {
    const cached = eligibleIdsBySessionCache.get(cacheKey);
    const nextIds = cached && (cached.signature === signature || areStringArraysEqual(cached.ids, ids))
        ? cached.ids
        : (ids.length === 0 ? EMPTY_ELIGIBLE_MESSAGE_IDS : ids);
    eligibleIdsBySessionCache.delete(cacheKey);
    eligibleIdsBySessionCache.set(cacheKey, {
        signature,
        ids: nextIds,
    });
    while (eligibleIdsBySessionCache.size > ELIGIBLE_IDS_CACHE_MAX) {
        const oldestKey = eligibleIdsBySessionCache.keys().next().value;
        if (typeof oldestKey !== 'string') break;
        eligibleIdsBySessionCache.delete(oldestKey);
    }
    writeStructuralEligibleIds(sessionMessages, variantKey, nextIds);
    return nextIds;
}

export type SelectTranscriptSelectionEligibleMessageIdsParams = Readonly<{
    sessionId: string;
    metadata?: Metadata | null;
    discardedLocalIdsSignature?: string;
    sessionThinkingDisplayMode?: Settings['sessionThinkingDisplayMode'] | null;
    debugInformationEnabled: boolean;
}>;

export function selectTranscriptSelectionEligibleMessageIds(
    state: Pick<StorageState, 'sessionMessages'>,
    params: SelectTranscriptSelectionEligibleMessageIdsParams,
): readonly string[] {
    const thinkingVisibilitySignature = normalizeTranscriptSelectionThinkingVisibility(params.sessionThinkingDisplayMode);
    const hiddenThinking = thinkingVisibilitySignature === 'hidden';
    const discardedLocalIdsSignature = params.discardedLocalIdsSignature
        ?? buildDiscardedMessageLocalIdsSignature(params.metadata ?? null);
    const variantKey = `${discardedLocalIdsSignature}\0thinking:${thinkingVisibilitySignature}\0debug:${params.debugInformationEnabled ? 'on' : 'off'}`;
    const cacheKey = `${params.sessionId}\0${variantKey}`;
    const sessionMessages = state.sessionMessages[params.sessionId];

    const structuralHit = readStructuralEligibleIds(sessionMessages, variantKey);
    if (structuralHit !== null) {
        return structuralHit;
    }

    const messageIds = sessionMessages?.messageIdsOldestFirst;
    const messagesById = sessionMessages?.messagesById ?? {};
    const fallbackMessages = Array.isArray(messageIds) && messageIds.length > 0
        ? null
        : listMessagesByFallbackOrder(messagesById);
    if ((!Array.isArray(messageIds) || messageIds.length === 0) && (!fallbackMessages || fallbackMessages.length === 0)) {
        if (sessionMessages?.isLoaded === false) {
            const cachedIds = readCachedEligibleIds(cacheKey);
            if (cachedIds) return cachedIds;
        }
        return rememberEligibleIds(cacheKey, 'empty', EMPTY_ELIGIBLE_MESSAGE_IDS, sessionMessages, variantKey);
    }

    const discardedLocalIds = discardedLocalIdsSignature.length > 0
        ? new Set(discardedLocalIdsSignature.split('\0'))
        : null;
    const signatureParts: string[] = [];
    const eligibleIds: string[] = [];

    const appendMessageEligibility = (messageId: string, message: Message | undefined) => {
        if (!message) {
            signatureParts.push(`${messageId}:missing`);
            return;
        }

        const discarded = message.kind === 'user-text'
            && typeof message.localId === 'string'
            && discardedLocalIds !== null
            && discardedLocalIds.has(message.localId);
        const eligibility = resolveMessageEligibility(message, discarded, hiddenThinking, params.debugInformationEnabled);
        signatureParts.push(eligibility.token);
        if (eligibility.eligible) eligibleIds.push(message.id);
    };

    if (fallbackMessages) {
        for (const message of fallbackMessages) {
            appendMessageEligibility(message.id, message);
        }
    } else if (Array.isArray(messageIds)) {
        for (const messageId of messageIds) {
            appendMessageEligibility(messageId, messagesById[messageId]);
        }
    }

    return rememberEligibleIds(
        cacheKey,
        signatureParts.join('|'),
        eligibleIds,
        sessionMessages,
        variantKey,
    );
}

/**
 * Synchronously reads current selection-eligible message IDs from the canonical store snapshot
 * without establishing a React subscription. Used on selection entry from idle.
 */
export function readTranscriptSelectionEligibleMessageIds(
    sessionId: string,
    options?: Readonly<{
        enabled?: boolean;
        metadata?: Metadata | null;
    }>,
): readonly string[] {
    if (options?.enabled === false) return EMPTY_ELIGIBLE_MESSAGE_IDS;
    const state = getStorage().getState();
    return selectTranscriptSelectionEligibleMessageIds(state, {
        sessionId,
        metadata: options?.metadata ?? null,
        sessionThinkingDisplayMode: state.settings?.sessionThinkingDisplayMode ?? settingsDefaults.sessionThinkingDisplayMode,
        debugInformationEnabled: isSessionDebugInformationEnabled(state.localSettings?.devModeEnabled),
    });
}

export function useTranscriptSelectionEligibleMessageIds(
    sessionId: string,
    options?: Readonly<{
        enabled?: boolean;
        /**
         * Gate storage subscriptions and scans to active selection mode. Defaults to `true` so
         * direct standalone callers preserve existing behavior; idle transcript boundaries pass `false`.
         */
        isSelectionMode?: boolean;
        metadata?: Metadata | null;
    }>,
): readonly string[] {
    const active = options?.enabled !== false && options?.isSelectionMode !== false;
    const sessionThinkingDisplayMode = useSetting('sessionThinkingDisplayMode');
    const debugInformationEnabled = useSessionDebugInformationEnabled();
    const discardedLocalIdsSignature = React.useMemo(
        () => (active ? buildDiscardedMessageLocalIdsSignature(options?.metadata ?? null) : ''),
        [active, options?.metadata],
    );
    // Only this Session's transcript can change the result while active; idle readers hold 0 subscriptions.
    const subscriptionScope = React.useMemo(
        () => (active ? { sessionMessages: [sessionId] } : IDLE_SUBSCRIPTION_SCOPE),
        [active, sessionId],
    );
    const selector = React.useCallback((state: StorageState): readonly string[] => {
        if (!active) return EMPTY_ELIGIBLE_MESSAGE_IDS;
        return selectTranscriptSelectionEligibleMessageIds(state, {
            sessionId,
            discardedLocalIdsSignature,
            sessionThinkingDisplayMode,
            debugInformationEnabled,
        });
    }, [active, debugInformationEnabled, discardedLocalIdsSignature, sessionId, sessionThinkingDisplayMode]);

    return useStorage(selector, subscriptionScope);
}

function SessionTranscriptSelectionEligibleActiveSync(props: Readonly<{
    sessionId: string;
    metadata?: Metadata | null;
}>): null {
    const eligibleMessageIds = useTranscriptSelectionEligibleMessageIds(props.sessionId, {
        enabled: true,
        isSelectionMode: true,
        metadata: props.metadata ?? null,
    });
    useSyncTranscriptSelectionEligibleIds(eligibleMessageIds);
    return null;
}

function SessionTranscriptSelectionEligibleSync(props: Readonly<{
    sessionId: string;
    metadata?: Metadata | null;
    enabled: boolean;
}>): React.ReactElement | null {
    const selection = useTranscriptSelectionState();
    if (!props.enabled || !selection.isSelectionMode) return null;
    return React.createElement(SessionTranscriptSelectionEligibleActiveSync, {
        sessionId: props.sessionId,
        metadata: props.metadata,
    });
}

export type SessionTranscriptSelectionBoundaryProps = Readonly<{
    sessionId: string;
    metadata?: Metadata | null;
    enabled: boolean;
    locked: boolean;
    children: React.ReactNode;
}>;

/**
 * Canonical session-level transcript selection boundary: holds zero transcript message subscriptions
 * while selection mode is idle, hydrates eligible IDs synchronously on selection entry, and tracks
 * live structural changes only while selection mode is active.
 */
export function SessionTranscriptSelectionBoundary(props: SessionTranscriptSelectionBoundaryProps): React.ReactElement {
    const selectionEnabled = props.enabled && !props.locked;
    const metadataRef = React.useRef(props.metadata ?? null);
    metadataRef.current = props.metadata ?? null;
    const resolveEligibleMessageIds = React.useCallback(
        () => readTranscriptSelectionEligibleMessageIds(props.sessionId, {
            enabled: selectionEnabled,
            metadata: metadataRef.current,
        }),
        [props.sessionId, selectionEnabled],
    );

    return React.createElement(
        TranscriptMessageSelectionProvider,
        {
            sessionId: props.sessionId,
            resolveEligibleMessageIds,
            enabled: selectionEnabled,
        },
        React.createElement(SessionTranscriptSelectionEligibleSync, {
            sessionId: props.sessionId,
            metadata: props.metadata,
            enabled: selectionEnabled,
        }),
        props.children,
    );
}
