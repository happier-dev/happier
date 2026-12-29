import * as React from 'react';

import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import { ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';
import { getDesktopHostWindowLabel, isDesktopHost } from '@/utils/platform/desktopHost';
import { DESKTOP_VOICE_HOLD, DESKTOP_VOICE_TOGGLE, emitDesktopWindowActionResult, executeDesktopWindowActionWithResult, listenDesktopWindowAction } from '@/utils/platform/desktopWindowActionBridge';
import { readHostWindowFocus, subscribeToHostWindowFocus } from '@/utils/runtime/readHostWindowFocus';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { VoiceHeldInput } from '@/voice/runtime/controller/VoiceConversationController';
import { useVoiceTransportAvailability } from './useVoiceTransportAvailability';
import {
    useVoiceAttemptControl,
    VOICE_ATTEMPT_IDLE_TARGET_DEFAULT,
} from './useVoiceAttemptControl';

/** One app-level registration; composers never register or retarget the active command. */
export const VoiceKeyboardRuntime = React.memo(function VoiceKeyboardRuntime() {
    return resolveDesktopWindowContext().role === 'primary' ? <PrimaryVoiceKeyboardRuntime /> : <SecondaryVoiceKeyboardRuntime />;
});

function PrimaryVoiceKeyboardRuntime() {
    const { showControls } = useVoiceTransportAvailability();
    if (!showControls) return null;
    return <PrimaryVoiceKeyboardControls />;
}

function PrimaryVoiceKeyboardControls() {
    const control = useVoiceAttemptControl(VOICE_ATTEMPT_IDLE_TARGET_DEFAULT);
    const current = React.useRef(control);
    current.current = control;
    const held = React.useRef<VoiceHeldInput | null>(null);
    const finishHold = React.useCallback((phase: 'release' | 'cancel') => {
        const gesture = held.current;
        held.current = null;
        if (!gesture) return false;
        fireAndForget(gesture[phase](), { tag: 'VoiceKeyboardRuntime.hold' });
        return true;
    }, []);
    useEscapeLayer({
        enabled: isDesktopHost(),
        priority: ESCAPE_LAYER_PRIORITIES.voiceHold,
        allowEditableTarget: true,
        passive: true,
        onEscape: () => finishHold('cancel'),
    });
    React.useEffect(() => {
        if (!isDesktopHost()) return;
        let disposed = false;
        let stop: (() => void) | undefined;
        const stopWatchingFocus = subscribeToHostWindowFocus(() => {
            if (readHostWindowFocus() === false) finishHold('cancel');
        });
        fireAndForget(listenDesktopWindowAction(request => {
            if (disposed) return;
            const latest = current.current;
            if (!request.requestId && request.windowLabel === 'main') {
                if (request.actionIdentifier === DESKTOP_VOICE_HOLD) {
                    const phase = request.data?.phase;
                    if (phase === 'press' && !held.current) held.current = latest.beginHoldToTalk();
                    else if (phase === 'release' || phase === 'cancel') finishHold(phase);
                } else if (request.actionIdentifier === DESKTOP_VOICE_TOGGLE) {
                    fireAndForget(Promise.resolve(latest.onToggle()), { tag: 'VoiceKeyboardRuntime.toggle' });
                }
                return;
            }
            if (request.actionIdentifier !== DESKTOP_VOICE_TOGGLE || !request.requestId) return;
            const requestId = request.requestId;
            fireAndForget((async () => {
                const ok = await latest.onToggle();
                await emitDesktopWindowActionResult({ windowLabel: request.windowLabel, requestId,
                    phase: 'settled', ok: ok === true, ...(ok ? {} : { errorCode: 'target_unavailable', error: 'target_unavailable' }) });
            })(), { tag: 'VoiceKeyboardRuntime.toggle' });
        }).then(release => { if (disposed) release(); else stop = release; }), { tag: 'VoiceKeyboardRuntime.listen' });
        return () => { disposed = true; stop?.(); stopWatchingFocus(); finishHold('cancel'); };
    }, [finishHold]);
    useKeyboardShortcutHandlers({ 'voice.toggle': control.onToggle });
    return null;
}

function SecondaryVoiceKeyboardRuntime() {
    const enabled = useFeatureEnabled('voice');
    const lifetime = React.useMemo(() => new AbortController(), []);
    React.useEffect(() => () => lifetime.abort(), [lifetime]);
    const toggle = React.useCallback(() => {
        const label = getDesktopHostWindowLabel();
        if (!label?.startsWith('destination_')) return;
        fireAndForget(executeDesktopWindowActionWithResult({ windowLabel: label as `destination_${string}`,
            actionIdentifier: DESKTOP_VOICE_TOGGLE, data: {} }, { signal: lifetime.signal }), { tag: 'VoiceKeyboardRuntime.forward' });
    }, [lifetime]);
    useKeyboardShortcutHandlers(enabled ? { 'voice.toggle': toggle } : {});
    return null;
}
