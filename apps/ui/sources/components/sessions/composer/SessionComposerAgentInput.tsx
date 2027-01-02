import * as React from 'react';
import { AgentInput } from '@/components/sessions/agentInput';
import { useComposerTextSelector, useComposerTextSource } from '@/components/sessions/agentInput/composerTextStore';
import { resolveComposerReferenceChipLabel } from '@/components/sessions/agentInput/composerReferenceChipLabel';
import { SessionPeerWakeLine } from '@/components/sessions/peerWake/SessionPeerWakeLine';
import { useSessionPeerWake } from '@/components/sessions/peerWake/useSessionPeerWake';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useFullScreenLandscapeKeyboard } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardContext';
import {
    useSessionComposerStructuredInputMentions,
    type SessionAgentInputComposerPersistence,
} from '@/hooks/session/useSessionAgentInputComposerPersistence';
import { useSessionComposerColumn } from './SessionComposerColumn';
import { readSessionComposerMessageIntent } from './sessionComposerMessaging';

/** The live text is subscribed by the composer's text leaf, outside the Session screen's and the chrome's render graph. */
export function SessionComposerAgentInput({
    structuredInputPersistence,
    mentionedSessionScope,
    ...props
}: Omit<React.ComponentPropsWithoutRef<typeof AgentInput>, 'maxPanelHeight' | 'inputMaxHeight' | 'inputExpansion' | 'fullScreenLandscapeKeyboard' | 'statusCard'> & Readonly<{
    structuredInputPersistence: SessionAgentInputComposerPersistence['structuredInputPersistence'];
    /** The Home and Account a leading `@Session` is addressed in; null where Send goes elsewhere. */
    mentionedSessionScope?: ServerAccountScope | null;
}>) {
    const mentions = useSessionComposerStructuredInputMentions(structuredInputPersistence);
    // Only the chosen Session's id leaves the text here, so typing on renders nothing.
    const mention = mentionedSessionScope ? mentions[0] : undefined;
    const reference = React.useMemo(() => mention && 'ref' in mention && typeof mention.ref === 'string'
        ? { kind: mention.kind, ref: mention.ref, token: mention.tokenText, start: mention.start, end: mention.end,
            ...('label' in mention && typeof mention.label === 'string' ? { label: mention.label } : {}) } : null, [mention]);
    const textSource = useComposerTextSource(props.value);
    const target = useComposerTextSelector(textSource, React.useCallback((text: string) => {
        const intent = reference && readSessionComposerMessageIntent({ text, references: [reference] });
        return intent?.kind === 'ask' && typeof intent.target === 'string' && intent.target !== props.sessionId ? intent.target : null;
    }, [props.sessionId, reference]));
    const peerWake = useSessionPeerWake(mentionedSessionScope ?? null, target);
    const name = target && reference ? resolveComposerReferenceChipLabel(reference) : undefined;
    const statusCard = React.useMemo(() => peerWake
        ? <SessionPeerWakeLine wake={peerWake} name={name} composerInset testID="session-composer-peer-wake" /> : undefined, [name, peerWake]);
    // The column owner (under the keyboard scaffold) decides the caps; the input reports what it holds to it.
    const column = useSessionComposerColumn();
    const caps = column?.caps;
    const fullScreenLandscapeKeyboard = useFullScreenLandscapeKeyboard();
    return <AgentInput {...props}
        statusCard={statusCard}
        maxPanelHeight={caps?.maxPanelHeight}
        // The column's room holds the whole card on every platform: pieces that don't fit fold, so Send stays in reach.
        panelMaxHeightMode="host-constrained"
        fullScreenLandscapeKeyboard={column !== null && fullScreenLandscapeKeyboard}
        inputMaxHeight={caps?.inputMaxHeight}
        inputExpansion={caps?.inputExpansion}
        onTextlessHeightChange={column?.reportTextlessHeight}
        onTextHeightChange={column?.reportTextHeight}
        structuredInputMentions={props.structuredInputMentions ?? mentions} />;
}
