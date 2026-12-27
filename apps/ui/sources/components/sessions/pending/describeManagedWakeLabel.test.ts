import { describe, expect, it, vi } from 'vitest';
import type { ManagedWakeTargetV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';

vi.mock('@/components/sessions/agentInput/components/AgentInputContentPopover', () => ({ AgentInputContentPopover: () => null }));

import { describeManagedWakeLabel } from './ManagedWakePopover';
import type { ManagedWakeProjection } from '@/sync/domains/pending/managedWakeProjection';
import { t } from '@/text';

const names = { controllerName: 'Studio Mac', machineName: 'build-vm', homeName: 'Leeroy’s Home', agentName: 'Codex' };
const failed = (failureCode: ManagedWakeProjection['failureCode'], ready = false): ManagedWakeProjection => ({
    kind: 'agentStartFailed', failureCode, inputCustody: 'queued', canWithdraw: true,
    canRetryAgentStart: ready, canRequestWake: !ready, canResumeRuntime: false,
});
const wakeTarget: ManagedWakeTargetV1 = {
    homeId: 'home-a', managedId: 'managed-a', enrolledMachineId: 'guest-a', expectedIntentRevision: 10,
    origin: { kind: 'session-input', session: { homeId: 'home-a', sessionId: 'session-a' }, pendingRequestId: 'message-a', requestedAt: 1 },
    reason: 'admitted-work',
};
const refusedMachine = {
    homeId: 'home-a', id: 'managed-a', enrolledMachineId: 'guest-a', desired: 'stop' as const, intentRevision: 12,
    startRefusal: 'insufficient_credits',
};

describe('describeManagedWakeLabel', () => {
    it.each(['insufficient_credits', 'spend_limit_reached'] as const)('uses the recorded %s reason for this queued Start', code => {
        expect(describeManagedWakeLabel(failed('managed_start_failed'), names,
            { target: wakeTarget, machine: { ...refusedMachine, startRefusal: code } })).toBe(t(`session.startFailure.cause.${code}`));
    });

    it('keeps the general failure when the protected row belongs to another Start or machine', () => {
        const general = t('managedWake.startFailed', { machine: names.machineName });
        for (const machine of [null, { ...refusedMachine, intentRevision: 10 }, { ...refusedMachine, intentRevision: 14 },
            { ...refusedMachine, id: 'another-machine' }]) {
            expect(describeManagedWakeLabel(failed('managed_start_failed'), names, { target: wakeTarget, machine })).toBe(general);
        }
    });

    it('says which start failed: compute causes never blame the Agent, and each cause reads differently', () => {
        const compute = (['managed_start_refused', 'managed_start_denied', 'managed_start_expired', 'managed_start_failed'] as const)
            .map(code => describeManagedWakeLabel(failed(code), names));
        for (const label of compute) {
            expect(label).toContain('build-vm');
            expect(label).not.toContain('Codex');
        }
        expect(new Set(compute).size).toBe(4);
        // An Agent failure names the Agent, whether or not the machine is awake now.
        expect(describeManagedWakeLabel(failed('runtime_start_failed', true), names)).toContain('Codex');
        expect(describeManagedWakeLabel(failed('runtime_start_failed', false), names)).toContain('Codex');
    });

    it('waits for the computer the message is for, not for the one it runs on', () => {
        const label = describeManagedWakeLabel({ kind: 'waiting', inputCustody: 'queued', canWithdraw: true,
            canRetryAgentStart: false, canRequestWake: true, canResumeRuntime: false }, names);
        expect(label).toContain('build-vm');
        expect(label).not.toContain('Studio Mac');
    });

    it('never reads a bare "Status unknown" for queued input', () => {
        const unknown: ManagedWakeProjection = { kind: 'unknown', inputCustody: 'queued', canWithdraw: true,
            canRetryAgentStart: false, canRequestWake: false, canResumeRuntime: false };
        const label = describeManagedWakeLabel(unknown, names);
        expect(label).not.toBe(t('status.unknown'));
        expect(label).toContain('build-vm');
    });
});
