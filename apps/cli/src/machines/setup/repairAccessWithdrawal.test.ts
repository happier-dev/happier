import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { resolvePrivateRepairBrokerKeyRemovalStep } from './repairAccessWithdrawal';

describe('repair access withdrawal observation', () => {
    it('derives the exact root-owned removal witness from the reviewed repair recipe', () => {
        const repairPublicKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h';

        expect(resolvePrivateRepairBrokerKeyRemovalStep({ repairPublicKey })).toMatchObject({
            id: 'repair-key',
            kind: 'file',
            state: 'absent',
            path: '/etc/ssh/happier-repair-keys/happier-repair',
            owner: 'root',
            group: 'root',
            mode: 0o644,
            expectedContentDigest: createHash('sha256')
                .update(`restrict,command=\"/opt/happier/bin/happier-repair\" ${repairPublicKey}\n`)
                .digest('hex'),
        });
    });
});
