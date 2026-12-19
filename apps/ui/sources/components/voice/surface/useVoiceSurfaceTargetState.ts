import * as React from 'react';

import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { resolveSessionListPreferredSessionMetadataFromState } from '@/sync/domains/session/listing/sessionListLookupState';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { useFocusedSessionAddress } from '@/sync/domains/session/sessionSurfaceVisibility';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import {
    useVoiceTargetStore,
    resolveVoiceIdleTarget,
    type VoiceAssistantScope,
} from '@/voice/runtime/voiceTargetStore';
import { resolveVoiceAdapterSurfaceCapabilities } from '@/voice/session/voiceAdapterRegistry';
import { getVoiceSessionRestartTarget } from '@/voice/session/voiceSessionStore';
import { storage, useActiveServerAccountScope, useStorage } from '@/sync/domains/state/storage';

import type { VoiceSurfaceVariant } from './voiceSurfaceTypes';
import { normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { t } from '@/text';

const EMPTY_TARGET_LABEL_SCOPE = Object.freeze({
    sessions: Object.freeze([] as readonly string[]),
    sessionListRowsByServerId: Object.freeze([] as readonly string[]),
});

function resolveSessionIdFromPathname(pathname: string | null | undefined): string | null {
    const normalized = String(pathname ?? '').trim();
    const match = normalized.match(/^\/session\/([^/?#]+)/);
    const sessionId = typeof match?.[1] === 'string' ? decodeURIComponent(match[1]).trim() : '';
    return sessionId.length > 0 ? sessionId : null;
}

export function useVoiceSurfaceTargetState(params: Readonly<{
    pathname?: string | null | undefined;
    providerId: string;
    sessionAddress?: SessionAddress | null;
    sessionId: string | null | undefined;
    serverId?: string | null;
    variant: VoiceSurfaceVariant;
    voice: any;
}>) {
    const ui = params.voice?.ui ?? {};
    const accountScope = useActiveServerAccountScope();
    const scopeDefault = ui.scopeDefault === 'session' ? 'session' : 'global';
    const activityFeedEnabled = params.voice?.ui?.activityFeedEnabled === true;
    const exactFocusedSessionAddress = useFocusedSessionAddress();
    const lastFocusedSessionAddress = useVoiceTargetStore((state) => state.lastFocusedSessionAddress);
    const routeSessionId = params.variant === 'sidebar' ? resolveSessionIdFromPathname(params.pathname) : null;
    const surfaceCapabilities = resolveVoiceAdapterSurfaceCapabilities(params.providerId, params.voice);
    const allowsGlobalStart = surfaceCapabilities?.allowsGlobalStart === true;
    const statedSessionAddress = normalizeSessionAddress(
        params.sessionAddress?.serverId,
        params.sessionAddress?.sessionId,
    );
    const target = resolveVoiceIdleTarget({
        intent: params.variant === 'session'
            ? { kind: 'session', sessionAddress: params.sessionAddress !== undefined
                ? statedSessionAddress : normalizeSessionAddress(params.serverId, params.sessionId) }
            : { kind: 'default' },
        scopeDefault, allowsGlobalStart,
        restartTarget: getVoiceSessionRestartTarget(params.providerId, accountScope),
        focusedSessionAddress: exactFocusedSessionAddress, lastFocusedSessionAddress,
    });
    const bindingScope: VoiceAssistantScope = target.kind;
    const startSessionAddress = target.kind === 'session' ? target.sessionAddress : null;
    const startServerId = startSessionAddress?.serverId ?? null;
    const startSessionId = startSessionAddress?.sessionId ?? null;
    const targetMetadataScope = React.useMemo(
        () => (startServerId && startSessionId
            ? {
                sessions: [startSessionId] as const,
                sessionListRowsByServerId: resolveSessionListHomeSubscriptionKeys(startServerId),
            }
            : EMPTY_TARGET_LABEL_SCOPE),
        [startServerId, startSessionId],
    );
    const selectTargetDisplayName = React.useCallback(
        (state: ReturnType<typeof storage.getState>): string | null => {
            if (!startServerId || !startSessionId) return null;
            const metadata = resolveSessionListPreferredSessionMetadataFromState(state, {
                serverId: startServerId,
                sessionId: startSessionId,
            });
            if (!metadata) return null;
            return getSessionName({
                id: startSessionId,
                serverId: startServerId,
                metadata,
            }, startServerId);
        },
        [startServerId, startSessionId],
    );
    const targetDisplayName = useStorage(selectTargetDisplayName, targetMetadataScope);
    const isSessionVisible = useSessionRecordingVisibility();
    const voiceAgentEnabled = useFeatureEnabled(
        surfaceCapabilities?.requiresVoiceAgentFeature === true ? 'voice.agent' : null,
    );
    const bargeInEnabled = surfaceCapabilities?.bargeInEnabled === true;
    const cancelResponseSupported = surfaceCapabilities?.cancelResponse === 'immediate';
    const daemonLocalVoiceUnavailable =
        surfaceCapabilities?.requiresVoiceAgentFeature === true
        && voiceAgentEnabled !== true;

    /*
     * What this device shows its own user: the target Session's display name, from the same
     * display-name owner as every other Session label. Voice privacy limits what is shared with the
     * provider (`resolveVoiceSessionLabel`, for the model). Recording discretion masks this incidental
     * identity while keeping the configured target. A target absent on this device has no name to show.
     */
    const targetLabel = startSessionAddress && targetDisplayName !== null
        ? !isSessionVisible(startSessionAddress) ? t('message.provenanceSession') : targetDisplayName
        : null;

    return {
        activityFeedEnabled,
        allowsGlobalStart,
        bargeInEnabled,
        bindingScope,
        cancelResponseSupported,
        agentRuntime: surfaceCapabilities?.agentRuntime ?? null,
        daemonLocalVoiceUnavailable,
        routeSessionId,
        startSessionId,
        startSessionAddress,
        targetLabel,
    };
}
