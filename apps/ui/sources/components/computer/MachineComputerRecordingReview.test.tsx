import * as React from 'react';
import { expect, it, vi } from 'vitest';
import { COMPUTER_RECORDING_ACTION_IDS_V1 as ids } from '@happier-dev/protocol/actions/actionIds';
import { ComputerRecordingSessionV1Schema } from '@happier-dev/protocol/computer/recording';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { getCurrentAuth } from '@/auth/context/currentAuth';
import { renderScreen } from '@/dev/testkit';
import { installSignedOutAuthForTest } from '@/dev/testkit/fixtures/signedOutAuth';
import type { ComputerActionExecute } from '@/sync/domains/computer/computerControlClient';
import { t } from '@/text';
import { beginVoiceSessionRuntimePreparation, getGlobalVoiceVisualAttemptId, resetVoiceSessionStoreForTests, setVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';

import { MachineComputerRecordingReview } from './MachineComputerRecordingReview';

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

it('keeps a finished recording private until Play and reaches its Machine after Voice ends', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const snapshot = { adapterId: 'local_conversation', sessionId: 'voice-home', status: 'connecting', mode: 'idle', canStop: true } as const;
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
    const restoreAuth = installSignedOutAuthForTest();
    try {
        const registration = await preparation.visualFeature;
        preparation.adopt({ ...snapshot, status: 'connected' });
        const attemptId = getGlobalVoiceVisualAttemptId(scope);
        if (!attemptId) throw new Error('Global Voice did not connect for the selected Home and Account');
        const auth = getCurrentAuth();
        if (!auth) throw new Error('Expected the renderer auth fixture');
        const recording = ComputerRecordingSessionV1Schema.parse({
            v: 1, recordingId: 'clip', machineId: 'machine', sourceId: 'source',
            sourceIdentity: { kind: 'machine-person', personId: 'requester' },
            destination: { kind: 'capture' }, target: { kind: 'display', displayId: ':0' },
            captureKind: 'streamFrameCapture', startedAtMs: 1, stoppedAtMs: 7_001, status: 'finalized',
            outcomeReason: 'user_stopped', durationMs: 7_000, byteSize: 64, frameCount: 1, fps: 1,
            mimeType: 'video/mp4', retentionClass: 'preSend', redactionLevel: 'metadataOnly', policyState: 'allowed',
        });
        const execute = vi.fn<ComputerActionExecute>(async () => ({ ok: false, errorCode: 'action_forbidden', error: 'action_forbidden' }));
        const screen = await renderScreen(<InjectedAuthProvider credentials={auth.credentials}>
            <MachineComputerRecordingReview feature={registration?.available ? registration : null} recording={recording} execute={execute}
                accountLifetime={{ scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) }} onDiscard={() => {}} />
        </InjectedAuthProvider>);
        expect(execute).not.toHaveBeenCalled();
        // The clip says how long it is before anyone plays or discards it.
        expect(screen.getTextContent()).toContain('0:07');
        setVoiceSessionSnapshot({ ...snapshot, status: 'disconnected', canStop: false });
        expect(getGlobalVoiceVisualAttemptId(scope)).toBeNull();
        await screen.pressByTestIdAsync('machine-computer-recording-play');
        if (registration?.available) {
            expect(execute).toHaveBeenCalledWith(ids.attachToComposer, {
                machineId: 'machine', sourceId: 'source', recordingId: 'clip', destination: { kind: 'draft' },
            }, expect.objectContaining({ authority: 'present_user', surface: 'ui' }));
            expect(screen.tree.root.findAllByProps({ title: t('errors.permissionDenied') }).length).toBeGreaterThan(0);
        } else {
            expect(execute).not.toHaveBeenCalled();
        }
        expect(screen.tree.root.findAllByProps({ title: t('screenCapture.window.addToDraft') })).toEqual([]);
        await screen.unmount();
    } finally {
        preparation.dispose();
        resetVoiceSessionStoreForTests();
        restoreAuth();
    }
});
