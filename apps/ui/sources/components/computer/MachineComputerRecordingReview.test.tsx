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

import { MachineComputerRecordingReview } from './MachineComputerRecordingReview';

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

it('keeps a finished recording private until Play and reaches its Machine without a Voice registration', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const restoreAuth = installSignedOutAuthForTest();
    try {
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
            <MachineComputerRecordingReview recording={recording} execute={execute}
                accountLifetime={{ scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) }} onDiscard={() => {}} />
        </InjectedAuthProvider>);
        expect(execute).not.toHaveBeenCalled();
        // The clip says how long it is before anyone plays or discards it.
        expect(screen.getTextContent()).toContain('0:07');
        await screen.pressByTestIdAsync('machine-computer-recording-play');
        expect(execute).toHaveBeenCalledWith(ids.attachToComposer, {
            machineId: 'machine', recordingId: 'clip', destination: { kind: 'draft' },
        }, expect.objectContaining({ authority: 'present_user', surface: 'ui' }));
        expect(screen.tree.root.findAllByProps({ title: t('errors.permissionDenied') }).length).toBeGreaterThan(0);
        expect(screen.tree.root.findAllByProps({ title: t('screenCapture.window.addToDraft') })).toEqual([]);
        await screen.unmount();
    } finally {
        restoreAuth();
    }
});
