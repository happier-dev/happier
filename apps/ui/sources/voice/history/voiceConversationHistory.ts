import { normalizeSessionAddress, sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import type { StorageState } from '@/sync/store/types';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { getSessionName, isVoiceConversationFallbackName } from '@/utils/sessions/sessionUtils';
import { t } from '@/text';
import { isVoiceConversationHistorySessionMetadata, isVoiceConversationSystemSessionMetadata,
    shouldRetireLegacyVoiceConversationSession } from '@/voice/persistence/voiceConversationSystemSessionLookup';
import { readVoiceHistoryPendingRecovery } from './useVoiceHistoryPendingRecovery';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readSystemSessionMetadataFromMetadata } from '@happier-dev/protocol/sessions/metadata/systemSessionV1';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { deriveSessionListMeaningfulActivityAt } from '@/sync/domains/session/listing/deriveSessionListActivity';
import { isSessionListRenderableNewerThanSession } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import type { SessionRecordingVisibility } from '@/sync/domains/session/listing/recordingPrivacy';
import { readVoiceSessionOwnerMetadataFromState } from '@/voice/shared/readVoiceSessionOwnerMetadata';
import { isVoiceTranscriptHistorySessionMetadata } from '@/voice/persistence/voiceTranscriptHistorySession';

import {
    BUNDLED_VOICE_HOME_COLD_RESUME_EFFECTIVE, matchesVoiceConversationScope, readVoiceHomeColdResumeRefusal,
} from '@/voice/persistence/voiceConversationScopeMetadata';
import { usesBundledNativeVoiceHome } from '@/voice/settings/resolveVoiceProviderId';

type VoiceHistoryState = Pick<StorageState, 'sessions' | 'sessionListRowsByServerId'> & Partial<Pick<StorageState, 'sessionPending'>>
    & { settings?: Pick<StorageState['settings'], 'voice'> };

function canContinueNativeHome(metadata: unknown, active: boolean | undefined): boolean {
    return !matchesVoiceConversationScope(metadata, { kind: 'voice_home' })
        || readVoiceHomeColdResumeRefusal(active === false, BUNDLED_VOICE_HOME_COLD_RESUME_EFFECTIVE) === null;
}

/** A demand-only projection of the existing Session list; never loads bodies or invents complete coverage. */
export function readVoiceConversationHistory(state: VoiceHistoryState,
    options?: Readonly<{
        serverId: string;
        coverageComplete?: boolean;
        sessionIds?: ReadonlySet<string>;
        nativeCarrierOnly?: boolean;
        isSessionVisible?: SessionRecordingVisibility;
        runningOnly?: boolean;
        excludeArchived?: boolean;
    }>) {
    const nativeHome = state.settings !== undefined && usesBundledNativeVoiceHome(state.settings.voice);
    let readableDisplays = true;
    const conversations = new Map<string, Readonly<{
        address: Readonly<{ serverId: string; sessionId: string }>;
        title: string;
        lastActivityAt: number;
        canContinue: boolean | null;
        hasBlockedInputs: boolean;
        pendingInputs: readonly Readonly<{ localId: string; reason: string | null }>[];
    }>>();
    for (const [serverId, rows] of Object.entries(state.sessionListRowsByServerId)) {
        if (options && !areServerProfileIdentifiersEquivalent(serverId, options.serverId)) continue;
        const pageRows = options?.sessionIds ? [...options.sessionIds].map(id => rows[id]) : Object.values(rows);
        for (const row of pageRows) {
            if (!row || (options?.runningOnly && row.active !== true) || (options?.excludeArchived && row.archivedAt != null)) continue;
            if (!isSessionAccessOwner(row.access, row.accessLevel)) continue;
            if (row.metadata === null || row.metadataUnavailable === true) readableDisplays = false;
            const address = normalizeSessionAddress(options?.serverId ?? serverId, row.id);
            if (!address) continue;
            const needsVoiceScope = nativeHome && row.active === false && !isVoiceTranscriptHistorySessionMetadata(row.metadata);
            const metadata = needsVoiceScope || !isVoiceConversationHistorySessionMetadata(row.metadata)
                ? readVoiceSessionOwnerMetadataFromState(state, address) ?? row.metadata : row.metadata;
            if (!isVoiceConversationHistorySessionMetadata(metadata)) continue;
            const transcriptHistory = isVoiceTranscriptHistorySessionMetadata(metadata);
            if (transcriptHistory && options?.nativeCarrierOnly) continue;
            if (options?.isSessionVisible && !options.isSessionVisible(address)) continue;
            conversations.set(sessionAddressKey(address), { address, title: getSessionName(row, serverId, { snapshotOnly: true }),
                lastActivityAt: deriveSessionListMeaningfulActivityAt({ sessionMeaningfulActivityAt: row.meaningfulActivityAt,
                    sessionCreatedAt: row.createdAt, latestCommittedMessageCreatedAt: null, latestPendingMessageCreatedAt: null }) ?? row.createdAt,
                canContinue: transcriptHistory ? row.active === false
                    : readSystemSessionMetadataFromMetadata({ metadata: needsVoiceScope ? metadata : row.metadata })
                        ? isVoiceConversationSystemSessionMetadata(metadata) && (!nativeHome || canContinueNativeHome(metadata, row.active)) : null,
                hasBlockedInputs: (row.pendingBlockedCount ?? 0) > 0, pendingInputs: [] });
        }
    }
    const pageSessions = options?.sessionIds ? [...options.sessionIds].map(id => state.sessions[id]) : Object.values(state.sessions);
    for (const session of pageSessions) {
        if (!session) continue;
        if (options && !areServerProfileIdentifiersEquivalent(session.serverId, options.serverId)) continue;
        const address = normalizeSessionAddress(options?.serverId ?? session.serverId, session.id);
        if (!address) continue;
        if (options?.isSessionVisible && !options.isSessionVisible(address)) continue;
        const row = readSessionListRowForServerId(state.sessionListRowsByServerId, address.serverId, address.sessionId);
        // The Session-list owner may have a newer display than the last opened body.
        if (row && isSessionListRenderableNewerThanSession(row, session)) continue;
        if (!isSessionAccessOwner(session.access, session.accessLevel)
            || (options?.runningOnly && session.active !== true) || (options?.excludeArchived && session.archivedAt != null)) {
            conversations.delete(sessionAddressKey(address));
            continue;
        }
        const metadata = readSessionOwnerMetadataView(session);
        const transcriptHistory = isVoiceTranscriptHistorySessionMetadata(metadata);
        if (!isVoiceConversationHistorySessionMetadata(metadata) || (transcriptHistory && options?.nativeCarrierOnly)) {
            conversations.delete(sessionAddressKey(address));
            continue;
        }
        const pendingInputs = (state.sessionPending?.[session.id]?.messages ?? [])
            .filter(row => row.pendingDeliveryStatus === 'blocked')
            .flatMap(row => row.localId === null ? [] : [{ localId: row.localId, reason: row.pendingDeliveryBlockedReason ?? null }]);
        conversations.set(sessionAddressKey(address), { address, title: getSessionName(session, address.serverId),
            lastActivityAt: deriveSessionListMeaningfulActivityAt({ sessionMeaningfulActivityAt: session.meaningfulActivityAt,
                sessionCreatedAt: session.createdAt, latestCommittedMessageCreatedAt: null, latestPendingMessageCreatedAt: null }) ?? session.createdAt,
            canContinue: transcriptHistory ? session.active === false
                : isVoiceConversationSystemSessionMetadata(metadata) && !shouldRetireLegacyVoiceConversationSession({ metadata })
                    && (!nativeHome || canContinueNativeHome(metadata, session.active)),
            hasBlockedInputs: conversations.get(sessionAddressKey(address))?.hasBlockedInputs === true
                || pendingInputs.length > 0 || readVoiceHistoryPendingRecovery(address, session) !== null, pendingInputs });
    }
    // Every row here is a Voice conversation, so "Voice" names none of them; the row's meta already says when.
    return { coverage: 'loaded' as const, coverageComplete: options?.coverageComplete === true && readableDisplays,
        conversations: [...conversations.values()]
        .map(conversation => isVoiceConversationFallbackName(conversation.title)
            ? { ...conversation, title: t('settingsVoice.history.conversationUntitled') }
            : conversation)
        .sort((a, b) => b.lastActivityAt - a.lastActivityAt || sessionAddressKey(a.address).localeCompare(sessionAddressKey(b.address))) };
}
