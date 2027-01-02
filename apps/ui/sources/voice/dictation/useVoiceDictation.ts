import * as React from 'react';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import type {
    VoiceDictationController,
    VoiceDictationDelivery,
    VoiceDictationFailure,
    VoiceDictationMountedDelivery,
    VoiceDictationSnapshot,
    VoiceDictationToggleResult,
} from './VoiceDictationController';
import { voiceDictationController } from './voiceDictationRuntime';
export { voiceDictationController } from './voiceDictationRuntime';

const IDLE_DICTATION_SNAPSHOT: VoiceDictationSnapshot = Object.freeze({
    sessionId: null,
    status: 'idle',
});
const readIdleDictationSnapshot = () => IDLE_DICTATION_SNAPSHOT;
const subscribeToNothing = (): (() => void) => () => {};

export function useVoiceDictation(
    composerControlId: string | undefined,
    isPresented = true,
    isEditable = true,
    transcriptionSessionId?: string | null,
    {
        deliver,
        handBack,
        enabled = true,
        releaseOnUnmount = voiceDictationController.releaseComposer,
    }: Readonly<{
        deliver?: VoiceDictationMountedDelivery;
        handBack?: VoiceDictationDelivery;
        enabled?: boolean;
        releaseOnUnmount?: VoiceDictationController['releaseComposer'];
    }> = {},
): Readonly<{
    cancel: () => Promise<void>;
    discard: () => Promise<void>;
    retry: (invocation?: ActionExecutorContext) => Promise<VoiceDictationToggleResult>;
    getSnapshot: () => VoiceDictationSnapshot;
    dismissFailure: (failureId: number) => void;
    failure: VoiceDictationFailure | null;
    status: VoiceDictationSnapshot['status'];
    toggle: (invocation?: ActionExecutorContext, canStartAfterHandoff?: () => boolean) => Promise<VoiceDictationToggleResult>;
}> {
    // The capture runtime retains its historical `sessionId` field name, but
    // Dictation only needs one exact live Composer correlation identity. It may
    // therefore be a real Session id or an origin-neutral Composer reference key.
    const normalizedSessionId = composerControlId?.trim() ?? '';
    const presentedSessionId = isPresented ? normalizedSessionId : '';
    const voiceEnabled = useFeatureEnabled('voice') && enabled;
    const getSnapshot = React.useCallback(() => {
        const current = voiceDictationController.getSnapshot();
        return current.sessionId === normalizedSessionId || current.failure?.sessionId === normalizedSessionId
            ? current : IDLE_DICTATION_SNAPSHOT;
    }, [normalizedSessionId]);
    const readPresentedSnapshot = presentedSessionId ? getSnapshot : readIdleDictationSnapshot;
    const snapshot = React.useSyncExternalStore(
        presentedSessionId ? voiceDictationController.subscribe : subscribeToNothing,
        readPresentedSnapshot,
        readPresentedSnapshot,
    );

    React.useLayoutEffect(() => {
        if (!normalizedSessionId) return;
        if (!voiceEnabled) {
            void voiceDictationController.cancel(normalizedSessionId);
            return;
        }
        if (!isEditable) {
            void voiceDictationController.suspendComposer(normalizedSessionId);
            return;
        }
        if (deliver) return voiceDictationController.attachComposer(normalizedSessionId, deliver, handBack);
    }, [deliver, handBack, isEditable, normalizedSessionId, voiceEnabled]);

    React.useEffect(() => {
        if (!normalizedSessionId) return;
        return () => {
            void releaseOnUnmount(normalizedSessionId);
        };
    }, [normalizedSessionId, releaseOnUnmount]);

    React.useEffect(() => {
        if (normalizedSessionId && !isPresented) {
            void voiceDictationController.releaseComposer(normalizedSessionId);
        }
    }, [isPresented, normalizedSessionId]);

    const toggle = React.useCallback(async (invocation?: ActionExecutorContext, canStartAfterHandoff?: () => boolean) => {
        if (!normalizedSessionId || !voiceEnabled || !isPresented || !isEditable) {
            return { kind: 'cancelled' } as const;
        }
        return await voiceDictationController.toggle({
            controlId: normalizedSessionId,
            // Preserve the released Session-addressed hook call shape. Only an
            // explicit null declares that this authoring surface has no Session.
            transcriptionSessionId: transcriptionSessionId === undefined
                ? normalizedSessionId
                : transcriptionSessionId?.trim() || null,
        }, invocation, canStartAfterHandoff);
    }, [isEditable, isPresented, normalizedSessionId, transcriptionSessionId, voiceEnabled]);

    const dismissFailure = React.useCallback((failureId: number) => {
        voiceDictationController.dismissFailure(failureId);
    }, []);

    const cancel = React.useCallback(() => voiceDictationController.cancel(normalizedSessionId), [normalizedSessionId]);
    const discard = React.useCallback(() => voiceDictationController.discard(normalizedSessionId), [normalizedSessionId]);
    const retry = React.useCallback((invocation?: ActionExecutorContext) =>
        voiceDictationController.retry(normalizedSessionId, invocation), [normalizedSessionId]);

    return {
        cancel,
        discard,
        retry,
        getSnapshot,
        status: snapshot.sessionId === presentedSessionId
            ? snapshot.status
            : 'idle',
        dismissFailure,
        failure: snapshot.failure?.sessionId === presentedSessionId
            ? snapshot.failure
            : null,
        toggle,
    };
}
