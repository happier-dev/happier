import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { parseSessionMediaMessageMeta } from '@/sync/domains/session/media/sessionMediaMessageMeta';
import type { Message } from "@happier-dev/session-core/messages";
import { sortTranscriptMessagesOldestFirst } from "@happier-dev/session-core/messages";
import { useStorage, useSetting } from '@/sync/domains/state/storage';
import type { Metadata } from '@happier-dev/session-core/state';
import { useSessionDebugInformationEnabled } from '@/sync/runtime/useSessionDebugInformationEnabled';

import { isAgentTextMessageActivelyStreamingForSelection, resolveSelectableMessageText } from './resolveSelectableMessageText';
import {
    isTranscriptSelectionHiddenUnsupportedContent,
    normalizeTranscriptSelectionThinkingVisibility,
    shouldExcludeMessageFromTranscriptSelection,
} from './transcriptSelectionMessageVisibility';

const EMPTY_ELIGIBLE_MESSAGE_IDS: readonly string[] = Object.freeze([]);
const ELIGIBLE_IDS_CACHE_MAX = 100;

const eligibleIdsBySessionCache = new Map<string, Readonly<{
    signature: string;
    ids: readonly string[];
}>>();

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

function rememberEligibleIds(cacheKey: string, signature: string, ids: readonly string[]): readonly string[] {
    const cached = eligibleIdsBySessionCache.get(cacheKey);
    if (cached?.signature === signature) {
        eligibleIdsBySessionCache.delete(cacheKey);
        eligibleIdsBySessionCache.set(cacheKey, cached);
        return cached.ids;
    }

    const nextIds = ids.length === 0 ? EMPTY_ELIGIBLE_MESSAGE_IDS : ids;
    eligibleIdsBySessionCache.delete(cacheKey);
    eligibleIdsBySessionCache.set(cacheKey, { signature, ids: nextIds });
    while (eligibleIdsBySessionCache.size > ELIGIBLE_IDS_CACHE_MAX) {
        const oldestKey = eligibleIdsBySessionCache.keys().next().value;
        if (typeof oldestKey !== 'string') break;
        eligibleIdsBySessionCache.delete(oldestKey);
    }
    return nextIds;
}

export function useTranscriptSelectionEligibleMessageIds(
    sessionId: string,
    options?: Readonly<{
        enabled?: boolean;
        metadata?: Metadata | null;
    }>,
): readonly string[] {
    const enabled = options?.enabled !== false;
    const sessionThinkingDisplayMode = useSetting('sessionThinkingDisplayMode');
    const debugInformationEnabled = useSessionDebugInformationEnabled();
    const thinkingVisibilitySignature = normalizeTranscriptSelectionThinkingVisibility(sessionThinkingDisplayMode);
    const hiddenThinking = thinkingVisibilitySignature === 'hidden';
    const discardedLocalIdsSignature = React.useMemo(
        () => buildDiscardedMessageLocalIdsSignature(options?.metadata ?? null),
        [options?.metadata],
    );
    // Only this Session's transcript can change the result: other Sessions' traffic must not rescan it.
    const subscriptionScope = React.useMemo(
        () => ({ sessionMessages: enabled ? [sessionId] : EMPTY_ELIGIBLE_MESSAGE_IDS }),
        [enabled, sessionId],
    );

    return useStorage(useShallow((state) => {
        if (!enabled) return EMPTY_ELIGIBLE_MESSAGE_IDS;

        const sessionMessages = state.sessionMessages[sessionId];
        const messageIds = sessionMessages?.messageIdsOldestFirst;
        const messagesById = sessionMessages?.messagesById ?? {};
        const fallbackMessages = Array.isArray(messageIds) && messageIds.length > 0
            ? null
            : listMessagesByFallbackOrder(messagesById);
        const cacheKey = `${sessionId}\0${discardedLocalIdsSignature}\0thinking:${thinkingVisibilitySignature}\0debug:${debugInformationEnabled ? 'on' : 'off'}`;
        if ((!Array.isArray(messageIds) || messageIds.length === 0) && (!fallbackMessages || fallbackMessages.length === 0)) {
            if (sessionMessages?.isLoaded === false) {
                const cachedIds = readCachedEligibleIds(cacheKey);
                if (cachedIds) return cachedIds;
            }
            return rememberEligibleIds(cacheKey, 'empty', EMPTY_ELIGIBLE_MESSAGE_IDS);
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
            const eligibility = resolveMessageEligibility(message, discarded, hiddenThinking, debugInformationEnabled);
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
        );
    }), subscriptionScope);
}
