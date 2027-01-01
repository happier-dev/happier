import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import type { SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Modal } from '@/modal';
import { t } from '@/text';
import { describeInlineMachineAgentStartRefusal, presentMachineAgentStartRefusal } from './presentMachineAgentStartRefusal';

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

beforeEach(() => vi.clearAllMocks());

describe('presentMachineAgentStartRefusal', () => {
    const names = { agentTitle: 'Claude', machineName: 'Guest' };

    it('stays informational when the person cannot open the Machine, and leaves any other code to the caller', () => {
        const openSetup = vi.fn();
        expect(presentMachineAgentStartRefusal({ code: 'agent_signed_out', ...names, setupTarget: null, openSetup })).toBe(true);
        const buttons = vi.mocked(Modal.alert).mock.calls[0]?.[2] ?? [];
        expect(buttons.some(button => typeof button.onPress === 'function')).toBe(false);
        expect(presentMachineAgentStartRefusal({ code: 'not_authenticated', ...names, setupTarget: null, openSetup })).toBe(false);
        expect(Modal.alert).toHaveBeenCalledTimes(1);
    });

    it("says why the installer failed and keeps the message", () => {
        const refusal = { code: 'agent_cli_not_ready', installFailureCode: 'download_failed', ...names } as const;
        presentMachineAgentStartRefusal({ ...refusal, setupTarget: null, openSetup: vi.fn() });
        const body = vi.mocked(Modal.alert).mock.calls[0]?.[1];
        expect(body).toContain(t('agentInstallJob.downloadBody'));
        expect(body).toContain(t('machineAgents.draftKept'));
        expect(describeInlineMachineAgentStartRefusal(refusal)).toContain(t('agentInstallJob.downloadBody'));
        expect(describeInlineMachineAgentStartRefusal({ ...refusal, installFailureCode: 'agent_cli_update_required' }))
            .toBe(t('machineAgents.spawnCliNotReady', { agent: 'Claude', machine: 'Guest' }));
    });

    it('says why the computer started no install', () => {
        const refusal = { code: 'agent_cli_not_ready', ...names } as const;
        const line = describeInlineMachineAgentStartRefusal({ ...refusal, installFailureCode: 'daemon_stopping' });
        expect(line).toContain(t('agentInstallJob.daemonStoppingBody'));
        expect(line).not.toContain('daemon_stopping');
        expect(describeInlineMachineAgentStartRefusal({ ...refusal, installFailureCode: 'member_install_unavailable' }))
            .toContain(t('agentInstallJob.jobMissingBody'));
    });

    it('says once that the Agent is signed out, then what to do about it', () => {
        const refusal = { code: 'agent_signed_out', ...names, setupTarget: null, openSetup: vi.fn() } as const;
        const signedOut = t('machineAgents.spawnSignedOut', { agent: 'Claude', machine: 'Guest' });
        presentMachineAgentStartRefusal(refusal);
        presentMachineAgentStartRefusal({ ...refusal, setupOwnerName: 'Avery' });
        const [own, shared] = vi.mocked(Modal.alert).mock.calls;
        expect(own?.slice(0, 2)).toEqual([signedOut,
            `${t('machineAgents.signInOrSwitchMachine', { agent: 'Claude' })}\n\n${t('machineAgents.draftKept')}`]);
        expect(shared?.slice(0, 2)).toEqual([signedOut,
            `${t('machineAgents.sharedSignInRecovery', { agent: 'Claude' })}\n\n${t('machineAgents.draftKept')}`]);
    });

    it("opens the Machine's Agents, where the Agent can sign in", () => {
        const openSetup = vi.fn();
        presentMachineAgentStartRefusal({ code: 'agent_signed_out', ...names, setupTarget: { machineId: 'guest-1', serverId: 'home-1' }, openSetup });
        vi.mocked(Modal.alert).mock.calls[0]?.[2]?.find(button => button.style !== 'cancel')?.onPress?.();
        expect(openSetup).toHaveBeenCalledWith('/machines/guest-1/agents?serverId=home-1');
    });
});

it("leads a person whose own credential is missing to that Agent's accounts in one press", () => {
    const openSetup = vi.fn();
    presentMachineAgentStartRefusal({ code: 'agent_signed_out', agentId: 'codex', agentTitle: 'Codex', machineName: 'Build box', setupOwnerName: 'Avery',
        failureCause: { code: 'requester_agent_credential_required', phase: 'authentication', failureReason: 'authentication_required' },
        setupTarget: { machineId: 'guest-1', serverId: 'home-1' }, openSetup });
    vi.mocked(Modal.alert).mock.calls[0]?.[2]?.find(button => button.style !== 'cancel')?.onPress?.();
    expect(openSetup).toHaveBeenCalledWith('/machines/guest-1/agents?serverId=home-1&agentId=codex');
});

describe('Machine Agent start refusal recovery', () => {
    const sharedMachine = {
        code: SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT,
        agentTitle: 'Claude',
        machineName: 'Build box',
        requesterMachine: { owner: 'Avery', machine: 'Build box' },
    };

    it('sends a scoped requester to their own credential while preserving the Machine name', () => {
        const failureCause: SessionSpawnLaunchErrorV1['failureCause'] = {
            code: 'requester_agent_credential_required',
            phase: 'authentication',
            failureReason: 'authentication_required',
        };
        const refusal = { ...sharedMachine, failureCause };
        const line = describeInlineMachineAgentStartRefusal(refusal);
        expect(line).toMatch(/Avery[’']s Build box/u);
        expect(line).toMatch(/your own (?:Claude )?credential/i);
        expect(line).not.toMatch(/ask .*owner/i);
    });

    it('keeps the previous Machine-owner recovery when the daemon gives no requester-specific cause', () => {
        expect(describeInlineMachineAgentStartRefusal(sharedMachine)).toMatch(/ask .*owner.*sign in/i);
    });
});
