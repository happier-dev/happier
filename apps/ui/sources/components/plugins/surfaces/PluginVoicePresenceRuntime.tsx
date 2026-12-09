import * as React from 'react';
import type {
    VoicePresenceProps,
    VoiceMarkProps,
    VoiceStatusLineProps,
    VoiceTransportProps,
    VoiceCompactTranscriptProps,
} from '@happier-dev/plugin-ui';
import { useVoiceAttemptControl } from '@/components/voice/attempt/useVoiceAttemptControl';
import { VoiceMark } from '@/components/voice/presence/VoiceMark';
import { VoiceStatusLine } from '@/components/voice/presence/VoiceStatusLine';
import { VoiceTransport } from '@/components/voice/presence/VoiceTransport';
import { VoiceCompactTranscript } from '@/components/voice/presence/VoiceCompactTranscript';
import {
    useVoiceReadAloud,
    VoiceReadAloudGlyph,
    VoiceReadAloudStatus,
    VoiceReadAloudStop,
} from '@/components/voice/presence/VoiceReadAloud';
import { resolveVoicePresenceReadAloud } from '@/components/voice/presence/resolveVoicePresenceReadAloud';
import { PluginVoiceContext, PluginReadAloudContext } from './PluginVoicePresence';

/** Context only: lifecycle, subscription and presentation decisions stay in the existing hook. */
export function PluginVoicePresenceRuntime({ target, children }: VoicePresenceProps): React.ReactElement {
    const voice = useVoiceAttemptControl(target);
    const readAloud = useVoiceReadAloud();
    return (
        <PluginVoiceContext.Provider value={voice}>
            <PluginReadAloudContext.Provider value={readAloud}>
                {children}
            </PluginReadAloudContext.Provider>
        </PluginVoiceContext.Provider>
    );
}

export function PluginVoiceMarkRuntime(props: VoiceMarkProps): React.ReactElement | null {
    const voice = React.useContext(PluginVoiceContext);
    const readAloud = React.useContext(PluginReadAloudContext);
    if (voice && resolveVoicePresenceReadAloud(voice, readAloud)?.alone) {
        return <VoiceReadAloudGlyph size={props.size} testID={props.testID} />;
    }
    return voice ? <VoiceMark voice={voice} size={props.size} testID={props.testID} /> : null;
}

export function PluginVoiceStatusLineRuntime(props: VoiceStatusLineProps): React.ReactElement | null {
    const voice = React.useContext(PluginVoiceContext);
    const readAloud = React.useContext(PluginReadAloudContext);
    const reading = voice ? resolveVoicePresenceReadAloud(voice, readAloud) : null;
    const standalone = reading?.alone ? reading.readAloud : null;
    if (standalone) return <VoiceReadAloudStatus phase={standalone.phase} size={props.size} testID={props.testID} />;
    return voice ? <VoiceStatusLine voice={voice} size={props.size} testID={props.testID} /> : null;
}

export function PluginVoiceCompactTranscriptRuntime(props: VoiceCompactTranscriptProps): React.ReactElement | null {
    const voice = React.useContext(PluginVoiceContext);
    return voice ? <VoiceCompactTranscript voice={voice} testID={props.testID} /> : null;
}

export function PluginVoiceTransportRuntime(props: VoiceTransportProps): React.ReactElement | null {
    const voice = React.useContext(PluginVoiceContext);
    const readAloud = React.useContext(PluginReadAloudContext);
    const size = props.size === 'touch' ? 'island' : props.size;
    const reading = voice ? resolveVoicePresenceReadAloud(voice, readAloud) : null;
    const standalone = reading?.alone ? reading.readAloud : null;
    if (standalone) {
        return (
            <VoiceReadAloudStop
                readAloud={standalone}
                size={size}
                testID={`${props.testID ?? 'voice-transport'}-read-aloud-stop`}
            />
        );
    }
    // The public `touch` size predates hit areas: the controls draw at the Island size under every pointer and a
    // finger reaches the platform target through the shared hit area.
    return voice ? <VoiceTransport voice={voice} readAloud={readAloud ?? undefined} size={size} testID={props.testID} /> : null;
}
