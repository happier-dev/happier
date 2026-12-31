import * as React from 'react';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useVoiceAttemptControl, VOICE_ATTEMPT_IDLE_TARGET_GLOBAL, type VoiceAttemptControlProjection } from '@/components/voice/attempt/useVoiceAttemptControl';
import { useInboxModel } from '@/hooks/inbox/useInboxModel';
import { useVoiceBriefNeedsYou } from './useVoiceBriefNeedsYou';
import { captureActiveServerAccountScopeCurrentness, getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { useSetting } from '@/sync/store/settingsReadHooks';
import { buildVoiceBrief } from '@/voice/context/buildVoiceBrief';
import { voiceHooks } from '@/voice/context/voiceHooks';
import { useVoiceSessionSnapshot } from '@/voice/session/voiceSession';
import { getVoiceSessionAttemptId, getVoiceSessionPresentedAttemptId, getVoiceSessionSnapshot, subscribeToVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import type { VoiceSessionSnapshot, VoiceSessionStatus } from '@/voice/session/types';

import { registerVoiceBriefOperations, resumeVoiceBriefHomeRequest, voiceBriefOperationResult, voiceBriefUnavailable, type VoiceBriefOperation, type VoiceBriefOperationOutcome, type VoiceBriefScope } from './voiceBriefActionRuntime';

type Delivery = 'waiting' | 'sent' | 'refused' | 'stopped';
type PendingBrief = { attemptId: string | null; scope: VoiceBriefScope; accountLifetime: ReturnType<typeof captureActiveServerAccountScopeCurrentness> };

function observeBriefControlResult(result: void | Promise<boolean>, settle: (accepted: boolean) => void): 'waiting' | 'settled' {
    if (result) {
        void result.then(settle, () => settle(false));
        return 'waiting';
    }
    settle(true);
    return 'settled';
}

function briefNeedsRecovery(delivery: Delivery, voice: Pick<VoiceAttemptControlProjection, 'availability' | 'live'>,
    status: VoiceSessionStatus, retryRequired: boolean, started: boolean): boolean {
    return (delivery !== 'stopped' && (status === 'error' || retryRequired))
        || (delivery === 'waiting' && (voice.availability !== 'ready' || (!voice.live && (retryRequired || started))));
}

/** One request owner for the visible Brief and agent Actions; lifecycle and output remain incumbent. */
export function useVoiceBriefRequest(onClose?: () => void): {
    brief: ReturnType<typeof buildVoiceBrief>;
    voice: VoiceAttemptControlProjection;
    delivery: Delivery;
    waitingUnavailable: boolean;
    actionReady: boolean;
    canStopReply: boolean;
    retry: () => Promise<ActionExecuteResult>;
    stopReply: () => Promise<ActionExecuteResult>;
    closeBrief: () => Promise<ActionExecuteResult>;
} {
    const sourceInbox = useInboxModel();
    const needsYouShelf = useVoiceBriefNeedsYou();
    const inboxByScope = React.useMemo(() => ({ account: sourceInbox, sidebar: { ...sourceInbox, needsYouShelf } }),
        [sourceInbox, needsYouShelf]);
    const [scope, setScope] = React.useState<VoiceBriefScope>('sidebar');
    const inbox = inboxByScope[scope];
    const voiceSettings = useSetting('voice');
    const brief = React.useMemo(() => buildVoiceBrief({ inbox, settings: { voice: voiceSettings } }), [inbox, voiceSettings]);
    const voice = useVoiceAttemptControl(VOICE_ATTEMPT_IDLE_TARGET_GLOBAL);
    const snapshot = useVoiceSessionSnapshot();
    const { execute: executeAction, isCurrent: isActionCurrent, ready: actionReady } = useMountedActionExecution(getActiveServerAccountScope());
    const [delivery, setDelivery] = React.useState<Delivery>('waiting');
    const [retryRequired, setRetryRequired] = React.useState(false);
    const pending = React.useRef<PendingBrief | null>(null);
    const sentBrief = React.useRef<{ request: PendingBrief; previous: VoiceSessionSnapshot | null; ended: boolean } | null>(null);
    const [canStopReply, setCanStopReply] = React.useState(false);
    const started = React.useRef(false);
    const initialized = React.useRef(false);
    const current = React.useRef({ inboxByScope, scope, voice, delivery, retryRequired, onClose, attemptId: getVoiceSessionAttemptId(), accountLifetime: captureActiveServerAccountScopeCurrentness() });
    current.current = { inboxByScope, scope, voice, delivery, retryRequired, onClose, attemptId: getVoiceSessionAttemptId(), accountLifetime: captureActiveServerAccountScopeCurrentness() };

    const deliverWhenConnected = React.useCallback((): Delivery | null => {
        const request = pending.current;
        if (!request) return null;
        const attemptId = getVoiceSessionAttemptId();
        const snapshot = getVoiceSessionSnapshot();
        if (!request.accountLifetime.isCurrent()
            || (request.attemptId !== null && request.attemptId !== attemptId)) {
            pending.current = null;
            setRetryRequired(true);
            setDelivery('refused');
            return 'refused';
        }
        if (attemptId !== null && request.attemptId === null) request.attemptId = attemptId;
        if (snapshot.status !== 'connected' || !snapshot.sessionId) return null;
        // Retire before transport delivery: synchronous provider publication cannot send twice.
        pending.current = null;
        started.current = true;
        const reply: NonNullable<typeof sentBrief.current> = { request, previous: null, ended: false };
        sentBrief.current = reply;
        const next = voiceHooks.onBriefRequested(snapshot.sessionId, current.current.inboxByScope[request.scope], () => {
            if (sentBrief.current !== reply || reply.ended || !request.accountLifetime.isCurrent()) return false;
            reply.previous = getVoiceSessionSnapshot();
            return true;
        }) ? 'sent' : 'refused';
        if (next === 'refused') sentBrief.current = null;
        setCanStopReply(next === 'sent' && !reply.ended);
        setDelivery(next);
        return next;
    }, []);

    // Observe every canonical transition, including replacement before React can commit another render.
    React.useLayoutEffect(() => {
        const observe = () => {
            const reply = sentBrief.current;
            if (reply && !reply.ended) {
                const next = getVoiceSessionSnapshot();
                const previous = reply.previous;
                const speaking = next.mode === 'speaking';
                const newInput = previous && ((next.inputHeld && !previous.inputHeld)
                    || (next.mode !== previous.mode && (next.mode === 'listening' || next.mode === 'transcribing'))
                    || (!speaking && next.silentSince != null && next.silentSince !== previous.silentSince));
                if (next.status !== 'connected' || getVoiceSessionAttemptId() !== reply.request.attemptId
                    || !reply.request.accountLifetime.isCurrent() || newInput || (previous?.mode === 'speaking' && !speaking)) {
                    reply.ended = true;
                    setCanStopReply(false);
                }
                if (previous) reply.previous = next;
            }
            deliverWhenConnected();
        };
        const dispose = subscribeToVoiceSessionSnapshot(observe);
        observe();
        return dispose;
    }, [deliverWhenConnected]);

    const execute = React.useCallback((operation: VoiceBriefOperation, requestedScope: VoiceBriefScope): VoiceBriefOperationOutcome => {
        const owner = current.current;
        if (!owner.accountLifetime.isCurrent()) {
            return voiceBriefUnavailable('ui.voice_global.brief.account_scope');
        }
        if (owner.attemptId !== getVoiceSessionAttemptId()) return { ok: false, errorCode: 'stale_voice_attempt' };
        if (operation === 'request') initialized.current = true;
        if (operation === 'close') {
            if (!owner.onClose) return voiceBriefUnavailable('ui.voice_global.brief.close');
            pending.current = null;
            sentBrief.current = null;
            setCanStopReply(false);
            owner.onClose();
            return voiceBriefOperationResult('closed');
        }
        if (operation === 'stop') {
            const reply = sentBrief.current;
            if (!reply || reply.ended) return { ok: false, errorCode: 'voice_brief_stop_unavailable' };
            if (!reply.previous) {
                reply.ended = true;
                setCanStopReply(false);
                setDelivery('stopped');
                return voiceBriefOperationResult('stopped');
            }
            const stop = owner.voice.canBargeIn ? owner.voice.onBargeIn
                : owner.voice.canCancelTurn ? owner.voice.onCancelTurn : null;
            if (!stop) return { ok: false, errorCode: 'voice_brief_stop_unavailable' };
            const status = observeBriefControlResult(stop(), (accepted) => {
                if (!accepted || sentBrief.current !== reply || !isActionCurrent() || !owner.accountLifetime.isCurrent()
                    || owner.attemptId !== getVoiceSessionAttemptId()) return;
                reply.ended = true;
                setCanStopReply(false);
                setDelivery('stopped');
            });
            return voiceBriefOperationResult(status === 'waiting' ? 'waiting' : 'stopped');
        }
        const unavailable = briefNeedsRecovery(owner.delivery, owner.voice, getVoiceSessionSnapshot().status, owner.retryRequired, started.current);
        const retryAvailable = owner.voice.primaryAction === 'start' || owner.voice.primaryAction === 'setup' || owner.voice.recoveryAvailable;
        if (operation === 'retry' && ((!unavailable && owner.delivery !== 'refused')
            || (!retryAvailable && !(owner.delivery === 'refused' && owner.voice.canStop)))) {
            return { ok: false, errorCode: 'voice_brief_not_retryable' };
        }
        if (operation === 'request' && pending.current) return voiceBriefOperationResult(deliverWhenConnected() ?? 'waiting');
        const request = { attemptId: getVoiceSessionAttemptId(), scope: operation === 'retry' ? owner.scope : requestedScope,
            accountLifetime: captureActiveServerAccountScopeCurrentness() };
        pending.current = request;
        sentBrief.current = null;
        setCanStopReply(false);
        setScope(request.scope);
        const settleControl = (accepted: boolean) => {
            if (accepted || pending.current !== request || !isActionCurrent() || !request.accountLifetime.isCurrent()) return;
            pending.current = null;
            setRetryRequired(true);
            setDelivery('refused');
        };
        setDelivery('waiting');
        setRetryRequired(false);
        if (owner.voice.primaryAction === 'start') {
            started.current = true;
            observeBriefControlResult(owner.voice.onPrimaryAction(), settleControl);
        } else if (operation === 'retry' && owner.voice.recoveryAvailable) {
            const recovery = getVoiceSessionSnapshot().errorRecoveryAction;
            observeBriefControlResult(owner.voice.onRecover(), settleControl);
            // Settings/OS repairs do not admit audio; returning still requires an explicit Retry.
            if (recovery !== 'retry' && recovery !== 'reconnect' && !getVoiceSessionAttemptId()) {
                pending.current = null;
                setRetryRequired(true);
            }
        } else if (operation === 'retry' && owner.voice.primaryAction === 'setup') {
            pending.current = null;
            setRetryRequired(true);
            observeBriefControlResult(owner.voice.onPrimaryAction(), settleControl);
        } else if (!owner.voice.canStop) {
            pending.current = null;
            setRetryRequired(true);
        }
        return voiceBriefOperationResult(deliverWhenConnected() ?? 'waiting');
    }, [deliverWhenConnected, isActionCurrent]);

    React.useLayoutEffect(() => registerVoiceBriefOperations(execute), [execute]);
    const dispatch = React.useCallback(async (operation: Exclude<VoiceBriefOperation, 'request'>) => {
        const expectedAttemptId = getVoiceSessionPresentedAttemptId();
        const result = await executeAction(`ui.voice_global.brief.${operation}`, expectedAttemptId ? { expectedAttemptId } : {});
        if (!result.ok && operation === 'retry' && isActionCurrent() && !pending.current) {
            setRetryRequired(true);
            setDelivery('refused');
        }
        return result;
    }, [executeAction, isActionCurrent]);
    React.useEffect(() => {
        if (!actionReady || initialized.current) return;
        let active = true;
        // Effect replay retires mounted Action interest. Admit only from the surviving mount.
        void Promise.resolve().then(() => {
            if (!active || initialized.current) return;
            initialized.current = true;
            // Home may mount its open list again at any time; only a brief that was asked for is spoken.
            const resumed = resumeVoiceBriefHomeRequest();
            if (resumed && !resumed.ok) {
                setRetryRequired(true);
                setDelivery('refused');
            }
        });
        return () => { active = false; };
    }, [actionReady]);

    const waitingUnavailable = briefNeedsRecovery(delivery, voice, snapshot.status, retryRequired, started.current);
    return {
        brief, voice, delivery, waitingUnavailable, actionReady,
        canStopReply: canStopReply && (!sentBrief.current?.previous || voice.canCancelTurn || voice.canBargeIn),
        retry: () => dispatch('retry'),
        stopReply: () => dispatch('stop'),
        closeBrief: () => dispatch('close'),
    };
}
