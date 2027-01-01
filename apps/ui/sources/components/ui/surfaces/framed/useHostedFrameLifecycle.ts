import * as React from 'react';

import { useUiSurfaceLifetimeEffect } from '@/components/plugins/hostApi/useUiSurfaceOwnerLifetime';
import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

export type HostedFrameFailure =
    | 'guest_error'
    | 'load_failed'
    | 'unexpected_navigation';

export type HostedFrameRetirementReason = HostedFrameFailure | 'reload' | 'replaced' | 'retired' | 'unmount';

type HostedFrameLifecycleState = Readonly<{
    lifetimeKey: string;
    attempt: number;
    loaded: boolean;
    ready: boolean;
    failure: HostedFrameFailure | null;
}>;

/** One source-neutral frame attempt lifecycle shared by installed and caller adapters. */
export function useHostedFrameLifecycle(input: Readonly<{
    lifetimeKey: string;
    /** The frame is keyed by `attempt`: a screen put away whole ends its connection for good, so back it starts a new one. */
    restartsWhenShownAgain?: boolean;
    onRetireAttempt?: (reason: HostedFrameRetirementReason) => void;
}>) {
    const [state, setState] = React.useState<HostedFrameLifecycleState>(() => ({
        lifetimeKey: input.lifetimeKey,
        attempt: 0,
        loaded: false,
        ready: false,
        failure: null,
    }));
    const onRetireAttemptRef = React.useRef(input.onRetireAttempt);
    onRetireAttemptRef.current = input.onRetireAttempt;
    const renderedState = state.lifetimeKey === input.lifetimeKey
        ? state
        : { lifetimeKey: input.lifetimeKey, attempt: 0, loaded: false, ready: false, failure: null };
    if (renderedState !== state) setState(renderedState);
    const attemptKey = `${renderedState.lifetimeKey}\u001f${renderedState.attempt}`;
    const activeAttemptKeyRef = React.useRef(attemptKey);
    activeAttemptKeyRef.current = attemptKey;
    const retiredAttemptKeyRef = React.useRef<string | null>(null);
    const retireAttempt = React.useCallback((key: string, reason: HostedFrameRetirementReason) => {
        if (retiredAttemptKeyRef.current === key) return false;
        retiredAttemptKeyRef.current = key;
        onRetireAttemptRef.current?.(reason);
        return true;
    }, []);
    const retireIfCurrent = React.useCallback((key: string, reason: HostedFrameRetirementReason) => (
        activeAttemptKeyRef.current === key && retireAttempt(key, reason)
    ), [retireAttempt]);
    const committedAttemptKeyRef = React.useRef(attemptKey);

    React.useLayoutEffect(() => {
        const previousAttemptKey = committedAttemptKeyRef.current;
        committedAttemptKeyRef.current = attemptKey;
        if (previousAttemptKey !== attemptKey) retireAttempt(previousAttemptKey, 'replaced');
    }, [attemptKey, retireAttempt]);

    const endedRef = React.useRef(false);
    const restartsWhenShownAgainRef = React.useRef(input.restartsWhenShownAgain);
    restartsWhenShownAgainRef.current = input.restartsWhenShownAgain;
    useUiSurfaceLifetimeEffect(() => {
        if (endedRef.current && restartsWhenShownAgainRef.current) {
            setState((current) => current.failure === null
                ? { ...current, attempt: current.attempt + 1, loaded: false, ready: false }
                : current);
        }
        endedRef.current = false;
        return () => {
            endedRef.current = true;
            const key = activeAttemptKeyRef.current;
            if (retiredAttemptKeyRef.current === key) return;
            retiredAttemptKeyRef.current = key;
            onRetireAttemptRef.current?.('unmount');
        };
    }, []);

    const presentation = useLayoutPresentationSignal();
    const lostUnseenKeyRef = React.useRef<string | null>(null);
    const fail = React.useCallback((reason: HostedFrameFailure) => {
        if (!retireIfCurrent(attemptKey, reason)) return;
        if (reason === 'load_failed' && !presentation.get()) lostUnseenKeyRef.current = attemptKey;
        setState((current) => current.lifetimeKey === renderedState.lifetimeKey && current.attempt === renderedState.attempt
            ? { ...current, failure: current.failure ?? reason }
            : current);
    }, [attemptKey, presentation, renderedState.attempt, renderedState.lifetimeKey, retireIfCurrent]);
    const reload = React.useCallback(() => {
        if (activeAttemptKeyRef.current !== attemptKey) return;
        retireIfCurrent(attemptKey, 'reload');
        setState((current) => current.lifetimeKey === renderedState.lifetimeKey && current.attempt === renderedState.attempt
            ? { ...current, attempt: current.attempt + 1, loaded: false, ready: false, failure: null }
            : current);
    }, [attemptKey, renderedState.attempt, renderedState.lifetimeKey, retireIfCurrent]);
    // A phone may take the process of a page nobody sees. Shown again, the page starts anew, without an error.
    React.useLayoutEffect(() => {
        const restartLostPage = () => {
            if (restartsWhenShownAgainRef.current && presentation.get() && lostUnseenKeyRef.current === attemptKey) reload();
        };
        restartLostPage();
        return presentation.subscribe(restartLostPage);
    }, [attemptKey, presentation, reload]);
    /** The frame's document is over. A page that went elsewhere has failed; one whose frame moved starts anew. */
    const endDocument = React.useCallback((cause?: 'frameMoved') => {
        if (cause === 'frameMoved') reload();
        else fail('unexpected_navigation');
    }, [fail, reload]);
    const retire = React.useCallback(() => {
        retireAttempt(attemptKey, 'retired');
    }, [attemptKey, retireAttempt]);
    const markLoaded = React.useCallback(() => {
        setState((current) => current.lifetimeKey === renderedState.lifetimeKey && current.attempt === renderedState.attempt
            && current.failure === null ? { ...current, loaded: true } : current);
    }, [renderedState.attempt, renderedState.lifetimeKey]);
    const markReady = React.useCallback(() => {
        setState((current) => current.lifetimeKey === renderedState.lifetimeKey && current.attempt === renderedState.attempt
            && current.failure === null ? { ...current, ready: true } : current);
    }, [renderedState.attempt, renderedState.lifetimeKey]);

    return Object.freeze({
        attempt: renderedState.attempt,
        loaded: renderedState.loaded,
        ready: renderedState.ready,
        failure: renderedState.failure,
        fail,
        reload,
        endDocument,
        retire,
        markLoaded,
        markReady,
    });
}
