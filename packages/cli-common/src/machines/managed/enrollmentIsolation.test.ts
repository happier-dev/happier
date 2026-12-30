import { expect, it } from 'vitest';
import type { MachineAgentIsolationPolicyV1, MachineAgentIsolationStatusV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { applyManagedMachineEnrollmentPolicies } from './enrollmentPolicy.js';
import { applyManagedMachineEnrollmentIsolation, type ManagedEnrollmentIsolationRequest } from './enrollmentIsolation.js';

it.each(['conflict', 'plan_changed'] as const)('retains %s facts without native plan contents', async kind => {
    const preview = { kind: 'ready', policy: { enabled: false }, metadataVersion: 4, status: { kind: 'disabled' },
        plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: true, planDigest: 'reviewed' } };
    const current = { ...preview, policy: { enabled: true, memberProvisioning: 'linuxUsersV1' }, metadataVersion: 5,
        plan: { ...preview.plan, roots: [{ rootId: 'private-root', path: '/private/workspace', changes: [] }], planDigest: 'changed' } };
    const failure = await applyManagedMachineEnrollmentIsolation({ target: { machineId: 'guest' }, policy: { enabled: true },
        // The guest response is the transport boundary. Projection and policy comparison stay real.
        dispatch: async request => request.actionId === 'machines.agentIsolation.preview' ? preview
            : kind === 'conflict' ? { kind, policy: current.policy, metadataVersion: current.metadataVersion } : { kind, current },
    }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: kind, details: { kind: 'managedAgentIsolation', phase: 'machines.agentIsolation.set',
        code: kind, expectedMetadataVersion: 4, metadataVersion: 5, expectedPolicy: preview.policy, policy: current.policy } });
    expect(JSON.stringify(failure)).not.toContain('/private/workspace');
});

it.each([
    { name: 'effective shared Agent', policy: { enabled: true }, status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' }, writes: 0 },
    { name: 'already disabled', policy: { enabled: false }, status: { kind: 'disabled' }, writes: 0 },
    { name: 'unavailable equal policy', policy: { enabled: true }, status: { kind: 'unavailable', code: 'provisioning_unavailable' }, writes: 0 },
    { name: 'member policy differs', policy: { enabled: true, memberProvisioning: 'linuxUsersV1' }, status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' }, writes: 1 },
] satisfies { name: string; policy: MachineAgentIsolationPolicyV1; status: MachineAgentIsolationStatusV1; writes: number }[])(
    'bootstrap $name requests only necessary isolation changes', async ({ policy, status, writes }) => {
        const requests: ManagedEnrollmentIsolationRequest[] = [];
        // The guest Action transport is the system boundary; policy matching stays real.
        await applyManagedMachineEnrollmentIsolation({ target: { serverId: 'home', machineId: 'guest' }, policy,
            dispatch: async request => {
                requests.push(request);
                if (request.actionId === 'machines.agentIsolation.preview') return { kind: 'ready',
                    policy: { enabled: policy.enabled }, metadataVersion: 17, status,
                    plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: false, planDigest: 'review' } };
                return { kind: 'accepted', metadataVersion: 18, operationId: 'change', status: { kind: 'applying', phase: 'account' } };
            } });
        expect(requests.filter(request => request.actionId === 'machines.agentIsolation.set')).toHaveLength(writes);
    });

it('retained separate-users review survives a CLI update with pending native setup', async () => {
    const policy = { enabled: true, memberProvisioning: 'linuxUsersV1' } as const;
    const requests: ManagedEnrollmentIsolationRequest[] = [];
    await applyManagedMachineEnrollmentIsolation({ target: { machineId: 'guest' }, policy,
        // Guest preview transport: global shared-user readiness is independent
        // of the committed per-person policy and member launch readiness.
        dispatch: async request => {
            requests.push(request);
            if (request.actionId === 'machines.agentIsolation.preview') return { kind: 'ready', policy, metadataVersion: 17,
                status: { kind: 'applying', phase: 'account' }, plan: { roots: [], ancestorAcls: [],
                    sessionsToReplace: 2, requiresAdmin: true, planDigest: 'updated-cli' } };
            throw new Error('action_interactive_review_required');
        } });
    expect(requests.map(request => request.actionId)).toEqual(['machines.agentIsolation.preview']);
});

it('retains the typed Tailscale refusal when enrolment Apply fails after a ready review', async () => {
    const code = 'local_admin_api_accessible';
    await expect(applyManagedMachineEnrollmentIsolation({ target: { machineId: 'guest' }, policy: { enabled: true },
        // The guest Action transport is the system boundary.
        dispatch: async request => request.actionId === 'machines.agentIsolation.preview'
            ? { kind: 'ready', policy: { enabled: false }, metadataVersion: 4, status: { kind: 'disabled' },
                plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: true, planDigest: 'reviewed' } }
            : { kind: 'failed', code: 'unavailable', status: { kind: 'unavailable', code } },
    })).rejects.toMatchObject({ code: 'unavailable', failureCause: { phase: 'machines.agentIsolation.set', errorCode: code } });
});

it('finishes isolation on Retry and leaves an administrator choice its person saved meanwhile', async () => {
    const machine = ManagedMachineFullV1Schema.parse({
        id: 'managed', homeId: 'home', custodianAccountId: 'owner', enrolledMachineId: 'guest',
        launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'guest', choices: {} },
        enrollmentIdentity: { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'deployTarget',
            adminAccessAtCreation: 'preauthorized' },
        allocation: 'unsubmitted', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
    });
    const requests: string[] = [];
    await applyManagedMachineEnrollmentPolicies({ machine, resumeCreation: true,
        // The guest Action transport is the system boundary. The guest answers a stored choice with a conflict.
        dispatch: async request => {
            requests.push(request.actionId);
            if (request.actionId === 'machines.setup.adminAccess.set') return { ok: true,
                result: { status: 'conflict', policy: { version: 1, mode: 'none' }, metadataVersion: 7 } };
            if (request.actionId === 'machines.agentIsolation.preview') return { ok: true, result: { kind: 'ready',
                policy: { enabled: false }, metadataVersion: 7, status: { kind: 'disabled' },
                plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: false, planDigest: 'review' } } };
            return { ok: true, result: { kind: 'accepted', metadataVersion: 8, operationId: 'change', status: { kind: 'applying', phase: 'account' } } };
        } });
    expect(requests).toEqual(['machines.setup.adminAccess.set', 'machines.agentIsolation.preview', 'machines.agentIsolation.set']);
});
