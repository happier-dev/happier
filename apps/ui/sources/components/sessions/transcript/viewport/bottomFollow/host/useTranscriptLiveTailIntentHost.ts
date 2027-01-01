import * as React from 'react';
import { useCommittedTranscriptRef } from '@/components/sessions/transcript/viewport/lifecycle/host/useCommittedTranscriptRef';

import { sync } from '@/sync/sync';
import type { TranscriptViewportChangeState } from '@/components/sessions/transcript/chatListTypes';
import { resolveRendererAtEndViewportChange } from '@/components/sessions/transcript/scroll/rendererAtEndViewportChange';
import type {
    TranscriptBottomFollowModeState,
    TranscriptScrollPinEvent,
    TranscriptScrollPinState,
} from '@/components/sessions/transcript/scroll/transcriptBottomFollowMode';
import type { TranscriptLifecycleHost } from '@/components/sessions/transcript/viewport/lifecycle/lifecycleHost';
import type { TranscriptRendererAtEndState } from '@/components/sessions/transcript/viewport/shell/renderer/types';

import type {
    TranscriptUserScrollIntentOwner,
} from '@/components/sessions/transcript/viewport/driver/userScrollIntentOwner';

type MutableRef<T> = { current: T };

type LiveTailIntentHostDeps = Readonly<{
    commitBottomFollowModeState(next: TranscriptBottomFollowModeState): void;
    commitJumpToBottomDistanceForVisibilityRef: MutableRef<(distanceFromBottom: number) => void>;
    commitScrollPinEvent(event: TranscriptScrollPinEvent): void;
    commitScrollPinState(next: TranscriptScrollPinState): void;
    emitViewportChange(state: TranscriptViewportChangeState): boolean;
    isPinnedRef: MutableRef<boolean>;
    lastPinOffsetForIntentRef: MutableRef<number | null>;
    lifecycleHost: Pick<TranscriptLifecycleHost, 'planExplicitReturnToLiveTail'>;
    scrollPinRef: MutableRef<TranscriptScrollPinState>;
    persistViewport?: boolean;
    sessionId: string;
    targetWindowHasMoreNewer?: boolean;
    transcriptScrollPinEnabled: boolean;
    userScrollIntent: TranscriptUserScrollIntentOwner;
    wantsPinnedRef: MutableRef<boolean>;
}>;

export function useTranscriptLiveTailIntentHost(deps: LiveTailIntentHostDeps) {
    const depsRef = React.useRef(deps);
    useCommittedTranscriptRef(depsRef, deps);
    const handleRendererAtEndChange = React.useCallback((
        state: TranscriptRendererAtEndState,
        context: Readonly<{ cause: 'user' | 'layout' | 'command' }>,
    ): void => {
        const current = depsRef.current;
        if (state.isFollowing && current.targetWindowHasMoreNewer) return;
        const viewportChange = resolveRendererAtEndViewportChange(state, context);
        if (!viewportChange) {
            // New content can update the pill's distance after the return command. A physical
            // landing reconciles that distance for an existing pin without granting scroll intent.
            if (state.isAtEnd && state.isFollowing && current.scrollPinRef.current.isPinned) {
                current.commitJumpToBottomDistanceForVisibilityRef.current(0);
            }
            return;
        }
        const distanceFromLiveTailPx = state.isFollowing ? 0 : Number.MAX_SAFE_INTEGER;
        current.isPinnedRef.current = state.isFollowing;
        current.wantsPinnedRef.current = state.isFollowing;
        current.lastPinOffsetForIntentRef.current = distanceFromLiveTailPx;
        current.commitBottomFollowModeState({
            dragSession: null,
            mode: state.isFollowing ? 'following' : 'released',
        });
        current.commitJumpToBottomDistanceForVisibilityRef.current(distanceFromLiveTailPx);
        current.commitScrollPinEvent({
            type: 'rendererAtEnd',
            enabled: current.transcriptScrollPinEnabled,
            isAtEnd: state.isFollowing,
        });
        current.emitViewportChange(viewportChange);
    }, []);

    const commitExplicitReturnToLiveTailState = React.useCallback((
        intent: 'jump-to-bottom' | 'follow-bottom-intent',
    ) => {
        const current = depsRef.current;
        current.wantsPinnedRef.current = true;
        current.isPinnedRef.current = true;
        const plan = current.lifecycleHost.planExplicitReturnToLiveTail({
            intent,
            sessionId: current.sessionId,
        });
        current.commitBottomFollowModeState(plan.state.bottomFollowState);
        for (const effect of plan.explicitReturnEffects) {
            if (effect.sessionId !== current.sessionId) continue;
            if (effect.type === 'apply-explicit-return-clear-user-scroll-intent') {
                current.userScrollIntent.revokeInputEvidence();
                // Jump-to-bottom / follow-bottom intent IS the reader's consent to be followed
                // again. Without this the parked state outlives the deliberate return and every
                // subsequent automatic bottom-follow write stays refused for the life of the mount.
                current.userScrollIntent.releaseLiveTailParking();
                continue;
            }
            current.commitScrollPinState({ ...current.scrollPinRef.current, isPinned: effect.isPinned, newActivityCount: 0 });
            // Clear the previous detached distance. A later renderer landing can reconcile
            // the affordance again if the live projection changes size after this command.
            current.commitJumpToBottomDistanceForVisibilityRef.current(effect.distanceFromLiveTailPx);
            const emitted = current.emitViewportChange({
                isPinned: effect.isPinned,
                offsetY: effect.distanceFromLiveTailPx,
                shouldRestoreViewport: false,
            });
            if (!emitted && current.persistViewport !== false) sync.markSessionLiveTailIntent(current.sessionId);
        }
    }, []);

    return { commitExplicitReturnToLiveTailState, handleRendererAtEndChange };
}
