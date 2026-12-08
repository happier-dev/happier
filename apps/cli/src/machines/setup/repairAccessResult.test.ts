import { expect, it } from 'vitest';
import { createMachineSetupEffectPlan } from '@happier-dev/cli-common/machineSetup';
import { REPAIR_ACCESS_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';

import { projectRepairSetupReceipts } from './repairAccessResult';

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

it('publishes the installed repair address and only the host key witnessed by settled native Apply', () => {
    const plan = createMachineSetupEffectPlan({ basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0, selection },
        steps: [step], nativeFacts: [{ stepId: step.id, status: 'satisfied', facts: {
            sshHostKeyEvidence: { status: 'ready', publicKey: 'ssh-ed25519 stale', fingerprint: 'stale' },
        } }] });
    const entries = [{ sourceIndex: 0, itemIndex: 0, plan }];
    const input = { machineId: 'machine', installationId: 'install', entries, planIndexOffset: 0 };
    expect(projectRepairSetupReceipts({ ...input, nativeHostKeys: [] })).toEqual([]);
    expect(projectRepairSetupReceipts({ ...input, nativeHostKeys: [{ planIndex: 0, stepId: step.id,
        evidence: { status: 'ready', publicKey: hostKey, fingerprint: 'sha256:fingerprint' } }] })).toEqual([{
            machineId: 'machine', installationId: 'install', publicKey: repairKey,
            address: '203.0.113.8', port: 2202, hostKey,
        }]);
});
