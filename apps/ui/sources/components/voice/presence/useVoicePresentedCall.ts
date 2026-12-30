import * as React from 'react';

import type { VoiceAttemptControlProjection } from '@/components/voice/attempt/useVoiceAttemptControl';

/** How long a container says "Voice ended": as long as the lab shows any change of state beside the Orb. */
export const VOICE_ENDED_SHOWN_MS = 3000;
/** The fade it then leaves with. */
export const VOICE_PRESENCE_EXIT_MS = 160;

/** The person ended this call themselves. An end they did not cause (a lost line, another device) stays until they saw it. */
export function isVoiceEndedByPerson(voice: Pick<VoiceAttemptControlProjection, 'ended'>): boolean {
    return voice.ended?.reason.kind === 'stopped';
}

const isOver = (endedAt: number): boolean => Date.now() >= endedAt + VOICE_ENDED_SHOWN_MS;

/**
 * The call as the Top bar, the Island and the Orb present it. A person's own End is an exit, not a state
 * (lab ST): they say "Voice ended" briefly and are then at rest again. The card and the Companion keep the ended
 * conversation with its next steps, and an open card keeps its container until it closes. A failure, a
 * lost line and a call that moved to another device stay until the person puts them away.
 */
export function useVoicePresentedCall(voice: VoiceAttemptControlProjection, cardOpen: boolean): VoiceAttemptControlProjection {
    const endedAt = !voice.live && isVoiceEndedByPerson(voice) ? voice.ended?.endedAt ?? null : null;
    const [leftAt, setLeftAt] = React.useState(() => endedAt !== null && isOver(endedAt) ? endedAt : null);
    React.useEffect(() => {
        if (endedAt === null || cardOpen) return;
        const timer = setTimeout(() => setLeftAt(endedAt), Math.max(0, endedAt + VOICE_ENDED_SHOWN_MS - Date.now()));
        return () => clearTimeout(timer);
    }, [cardOpen, endedAt]);
    const left = endedAt !== null && leftAt === endedAt;
    return React.useMemo(() => left ? { ...voice, ended: null } : voice, [left, voice]);
}
