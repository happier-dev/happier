import { expect, it } from 'vitest';
import { createMachineSetupEffectPlan } from '@happier-dev/cli-common/machineSetup';
import type { MachineRepairBrokerPublicEnrollmentV1 } from '@happier-dev/protocol/machines/managed/repairBrokerV1';
import { REPAIR_ACCESS_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';

import { matchesPrivateRepairBrokerEnrollmentForRepairSetup, projectRepairSetupReceipts } from './repairAccessResult';

const hostKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h';
const repairKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h';
const selection = { ref: REPAIR_ACCESS_RECIPE_REF_V1, inputs: {
    publicKey: repairKey, repairTarget: { address: '203.0.113.8', port: 2202 },
    administrator: { username: 'admin', host: 'server.example', address: '127.0.0.1' },
    sshServiceUnit: 'ssh.service',
} };
const step = { id: 'repair-ssh-policy', kind: 'file' as const, path: '/etc/ssh/sshd_config.d/00-happier-repair.conf',
    owner: 'root', group: 'root', mode: 0o644, content: { kind: 'literal' as const, value: 'policy' },
    probe: { kind: 'sshd' as const, contexts: [{ user: 'happier-repair', host: 'server.example', address: '127.0.0.1' }],
        publicHostKeyEvidence: true as const } };

const brokerEnrollment = {
    homeId: 'home', accountId: 'account', machineId: 'machine', installationId: 'install',
    repairPublicKey: repairKey,
    repairTarget: { address: '203.0.113.8', port: 2202, hostKey },
} satisfies Pick<MachineRepairBrokerPublicEnrollmentV1,
    'homeId' | 'accountId' | 'machineId' | 'installationId' | 'repairPublicKey' | 'repairTarget'>;

function repairEntry(observedHostKey: string | null = hostKey) {
    return { sourceIndex: 0, itemIndex: 0, plan: createMachineSetupEffectPlan({
        basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0, selection },
        steps: [step], nativeFacts: [{ stepId: step.id, status: 'drifted', facts: observedHostKey === null ? {} : {
            sshHostKeyEvidence: { status: 'ready', publicKey: observedHostKey, fingerprint: 'fixture' },
        } }],
    }) };
}

it('requires one independently pinned enrollment to match the reviewed repair key, target, host key, and installation before Apply', async () => {
    const scope = { homeId: 'home', accountId: 'account', machineId: 'machine', installationId: 'install' };
    const entries = [repairEntry()];
    const readDaemonService = async () => ({ mode: 'system' as const, startsAtBoot: true });
    const admission = { entries, scope, readDaemonService };

    await expect(matchesPrivateRepairBrokerEnrollmentForRepairSetup({ ...admission,
        readEnrollment: async () => brokerEnrollment })).resolves.toBe(true);
    await expect(matchesPrivateRepairBrokerEnrollmentForRepairSetup({ ...admission,
        readEnrollment: async () => null })).resolves.toBe(false);
    await expect(matchesPrivateRepairBrokerEnrollmentForRepairSetup({ ...admission,
        readEnrollment: async () => ({ ...brokerEnrollment, repairPublicKey: `${repairKey} changed` }) })).resolves.toBe(false);
    await expect(matchesPrivateRepairBrokerEnrollmentForRepairSetup({ ...admission,
        readEnrollment: async () => ({ ...brokerEnrollment, repairTarget: { ...brokerEnrollment.repairTarget, port: 2203 } }) })).resolves.toBe(false);
    await expect(matchesPrivateRepairBrokerEnrollmentForRepairSetup({ ...admission, entries: [repairEntry(null)],
        readEnrollment: async () => brokerEnrollment })).resolves.toBe(false);
    await expect(matchesPrivateRepairBrokerEnrollmentForRepairSetup({ ...admission, entries: [repairEntry('ssh-ed25519 different-host-key')],
        readEnrollment: async () => brokerEnrollment })).resolves.toBe(false);
    await expect(matchesPrivateRepairBrokerEnrollmentForRepairSetup({ ...admission,
        readEnrollment: async () => brokerEnrollment, scope: { ...scope, installationId: 'other-installation' } })).resolves.toBe(false);
    await expect(matchesPrivateRepairBrokerEnrollmentForRepairSetup({ ...admission,
        readEnrollment: async () => brokerEnrollment,
        scope: { ...scope, homeId: 'other-home', accountId: 'other-account', machineId: 'other-machine' } })).resolves.toBe(false);
    await expect(matchesPrivateRepairBrokerEnrollmentForRepairSetup({ ...admission, entries: [repairEntry(), repairEntry()],
        readEnrollment: async () => brokerEnrollment })).resolves.toBe(false);

    let reads = 0;
    await expect(matchesPrivateRepairBrokerEnrollmentForRepairSetup({ ...admission, entries: [],
        readEnrollment: async () => {
            reads++;
            return null;
        } })).resolves.toBe(true);
    expect(reads).toBe(0);
});

it('refuses repair setup when the native observation only establishes a user service', async () => {
    await expect(matchesPrivateRepairBrokerEnrollmentForRepairSetup({
        entries: [repairEntry()],
        readEnrollment: async () => brokerEnrollment,
        readDaemonService: async () => ({ mode: 'user', startsAtBoot: true }),
        scope: { homeId: 'home', accountId: 'account', machineId: 'machine', installationId: 'install' },
    })).resolves.toBe(false);
});

it('publishes the installed repair address and only the host key witnessed by settled native Apply', () => {
    const plan = createMachineSetupEffectPlan({ basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0, selection },
        steps: [step], nativeFacts: [{ stepId: step.id, status: 'satisfied', facts: {
            sshHostKeyEvidence: { status: 'ready', publicKey: 'ssh-ed25519 stale', fingerprint: 'stale' },
        } }] });
    const entries = [{ sourceIndex: 0, itemIndex: 0, plan }];
    const daemonObservation = { kind: 'dedicated-linux-v1' } as const;
    const input = { machineId: 'machine', installationId: 'install', entries, planIndexOffset: 0, daemonObservation };
    expect(projectRepairSetupReceipts({ ...input, nativeHostKeys: [] })).toEqual([]);
    expect(projectRepairSetupReceipts({ ...input, nativeHostKeys: [{ planIndex: 0, stepId: step.id,
        evidence: { status: 'ready', publicKey: hostKey, fingerprint: 'sha256:fingerprint' } }] })).toEqual([{
            machineId: 'machine', installationId: 'install', publicKey: repairKey,
            address: '203.0.113.8', port: 2202, hostKey, daemonObservation,
        }]);
});
