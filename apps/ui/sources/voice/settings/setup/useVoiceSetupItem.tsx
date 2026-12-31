import * as React from 'react';
import { useHomeHubSetupStepHidden } from '@/components/hub/layout/useHomeHubArtifactLayout';
import { useHomeSetupDismissals } from '@/components/hub/layout/useHomeSetupDismissals';
import type { SetupBlockItem } from '@/components/ui/setupBlocks/SetupBlockGrid';
import { useStorage } from '@/sync/domains/state/storage';
import { readStoredSessionMessagesForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useFinishedVoiceCall } from './useFinishedVoiceCall';
import { deriveVoiceSetupFacts, type VoiceSetupFacts, type VoiceSetupInput } from './voiceSetupFacts';

export const VOICE_SETUP_STEP_ID = 'setup:voice';
type SetupRendererFacts = Readonly<{ facts: VoiceSetupFacts; dismiss: () => void }>;

/** Whether the person dismissed "Set up voice" (Home's "Get set up" dismissal; Customize brings it back). */
export function useVoiceSetupDismissed(): boolean {
    return useHomeHubSetupStepHidden(VOICE_SETUP_STEP_ID);
}

/** Passive exact-conversation read shared by historical setup facts and current-turn observation. */
export function useVoiceSetupConversationMessages(address: SessionAddress | null) {
    // Only the bound conversation's slice can trigger this consumer. Reading has no hydration/RPC effects.
    const slice = useStorage((state) => address ? state.sessionMessages[address.sessionId] : undefined,
        { sessionMessages: address ? [address.sessionId] : [] });
    const session = useStorage((state) => address ? state.sessions[address.sessionId] : undefined,
        { sessions: address ? [address.sessionId] : [] });
    const messages = React.useMemo(() => readStoredSessionMessagesForAddress({
        sessions: address && session ? { [address.sessionId]: session } : {},
        sessionMessages: address && slice ? { [address.sessionId]: slice } : {},
    }, address), [address?.serverId, address?.sessionId, session, slice]);
    const sessionSeq = session?.serverId === address?.serverId && typeof session?.seq === 'number' ? session.seq : null;
    return React.useMemo(() => ({ messages, sessionSeq }), [messages, sessionSeq]);
}

/** Home and settings share facts and dismissal; the surface supplies its real tile and steps panel. */
export function useVoiceSetupItem(input: Omit<VoiceSetupInput, 'messages' | 'finishedCall'> & Readonly<{
    conversationSessionAddress: SessionAddress | null;
    renderTile?: (controls: Parameters<SetupBlockItem['renderTile']>[0] & SetupRendererFacts) => React.ReactNode;
    renderPanel?: (controls: Readonly<{ close: () => void }> & SetupRendererFacts) => React.ReactNode;
}>) {
    const dismissals = useHomeSetupDismissals();
    const hidden = dismissals.hidden.has(VOICE_SETUP_STEP_ID);
    const { messages } = useVoiceSetupConversationMessages(hidden ? null : input.conversationSessionAddress);
    const finishedCall = useFinishedVoiceCall(!hidden);
    const facts = React.useMemo(() => deriveVoiceSetupFacts({
        providerId: input.providerId, readiness: input.readiness, microphonePermission: input.microphonePermission, messages, finishedCall,
    }), [input.providerId, input.readiness, input.microphonePermission, messages, finishedCall]);
    const dismiss = React.useCallback(() => dismissals.dismiss(VOICE_SETUP_STEP_ID), [dismissals.dismiss]);
    const item = React.useMemo((): SetupBlockItem | null => hidden || !input.renderTile ? null : {
        id: VOICE_SETUP_STEP_ID,
        renderTile: (controls) => input.renderTile!({ ...controls, facts, dismiss }),
        ...(input.renderPanel ? { renderPanel: (controls: Readonly<{ close: () => void }>) => input.renderPanel!({ ...controls, facts, dismiss }) } : {}),
    }, [hidden, input.renderTile, input.renderPanel, facts, dismiss]);
    return React.useMemo(() => ({ facts, hidden, dismiss, item }), [facts, hidden, dismiss, item]);
}
