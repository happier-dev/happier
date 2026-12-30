import { describe, expect, it } from 'vitest';

import { MACHINE_RPC_UNREACHABLE_ERROR_CODE, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import { t } from '@/text';
import type { WorkspaceSyncRelationshipStateLabelKey } from '@/sync/domains/sessionHandoff/workspaceSyncPresentation';

import { presentWorkspaceSyncStatusLine } from './WorkspaceSyncStatusLine';

function present(stateKey: WorkspaceSyncRelationshipStateLabelKey, overrides: Partial<Parameters<typeof presentWorkspaceSyncStatusLine>[0]> = {}) {
    return presentWorkspaceSyncStatusLine({ stateKey, status: null, readError: null, pending: false, lastCheckedLabel: null, ...overrides });
}

describe('presentWorkspaceSyncStatusLine', () => {
    it('keeps routine states quiet, with the last check beside them', () => {
        expect(present('workspaceSync.state.watching', { lastCheckedLabel: 'Last checked 10:44' }))
            .toEqual({ text: `${t('workspaceSync.state.watching')} · Last checked 10:44`, tone: 'quiet', busy: false, action: null });
        expect(present('workspaceSync.state.paused')).toMatchObject({ tone: 'quiet', action: null });
        expect(present('workspaceSync.state.flushing')).toMatchObject({ tone: 'quiet', busy: true });
    });

    it('names why the status is unavailable and offers to ask again', () => {
        const unreachable = Object.assign(new Error('rpc failed'), { code: 'controller_unavailable' });
        expect(present('workspaceSync.state.controllerUnavailable', { readError: unreachable }))
            .toMatchObject({ text: t('workspaceSync.error.machineOffline'), tone: 'warn', busy: false, action: 'retry' });
        // An unclassified read failure still says what is wrong and keeps the same next step.
        expect(present('workspaceSync.state.controllerUnavailable', { readError: new Error('boom') }))
            .toEqual({ text: t('workspaceSync.state.controllerUnavailable'), tone: 'warn', busy: false, action: 'retry' });
    });

    it('names the offline computer when the status read got no answer, and only then', () => {
        const offlineMachineName = 'Alpha Mac';
        const failed = (code: string) => Object.assign(new Error('read failed'), { code });
        for (const code of ['controller_unavailable', 'outcome_unknown', MACHINE_RPC_UNREACHABLE_ERROR_CODE, RPC_ERROR_CODES.METHOD_NOT_AVAILABLE]) {
            expect(present('workspaceSync.state.controllerUnavailable', { readError: failed(code), offlineMachineName }))
                .toMatchObject({ text: t('sessionAgentActivity.roster.machineOffline', { machine: offlineMachineName }), action: 'retry' });
        }
        // What Home answers for an offline computer: the machine fact is only in the carried cause.
        const refusedByHome = Object.assign(new Error('machine_unavailable'), { code: 'target_unavailable', effectAttempted: false,
            details: { reason: 'machine_offline' },
            failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: null } });
        expect(present('workspaceSync.state.controllerUnavailable', { readError: refusedByHome, offlineMachineName }))
            .toMatchObject({ text: t('sessionAgentActivity.roster.machineOffline', { machine: offlineMachineName }), action: 'retry' });
        expect(present('workspaceSync.state.controllerUnavailable', { readError: failed('custodian_only'), offlineMachineName }))
            .toMatchObject({ text: t('errors.custodianOnly') });
        // Reading a status changes nothing: a lost answer never asks whether something finished.
        expect(present('workspaceSync.state.controllerUnavailable', { readError: failed('outcome_unknown') }))
            .toMatchObject({ text: t('workspaceSync.state.controllerUnavailable'), action: 'retry' });
    });

    it('carries a custody refusal to the existing failure presenter', () => {
        const readError = { code: 'custodian_only', requestId: 'status-request', effectAttempted: false,
            failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'custodian_only', httpStatus: 403 } };
        expect(present('workspaceSync.state.controllerUnavailable', { readError }))
            .toMatchObject({ text: t('errors.custodianOnly'), action: 'retry', technicalDetails: expect.arrayContaining([
                expect.objectContaining({ key: 'requestId', value: 'status-request' }),
                expect.objectContaining({ key: 'causePhase', value: 'rpc.admission.machine' }),
                expect.objectContaining({ key: 'effectAttempted', value: 'false' }),
            ]) });
    });

    it('shows work in progress instead of the state while an action settles', () => {
        expect(present('workspaceSync.state.controllerUnavailable', { pending: true }))
            .toEqual({ text: t('workspaceSync.state.working'), tone: 'quiet', busy: true, action: null });
    });
});
