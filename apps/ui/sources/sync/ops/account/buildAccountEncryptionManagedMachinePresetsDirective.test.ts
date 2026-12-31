import { describe, expect, it } from 'vitest';
import { buildAccountEncryptionManagedMachinePresetsDirective } from './buildAccountEncryptionManagedMachinePresetsDirective';

describe('personal preset Account transition', () => {
    it('converts legacy Plain recipes and retained snapshots during an E2EE to Plain transition without acquiring keys', async () => {
        const content = { t: 'plain' as const, v: { v: 1 as const, name: 'Legacy private recipe',
            setup: { scripts: [{ body: 'echo legacy' }] } } };
        const result = await buildAccountEncryptionManagedMachinePresetsDirective({
            accountId: 'owner', fromMode: 'e2ee', toMode: 'plain',
            openSourceDataKey: async () => { throw new Error('Legacy Plain has no source DEK'); },
            inventory: { presets: [{ presetId: 'legacy', expectedRevision: 4,
                contentEncryptionMode: 'plain', content, recipientEnvelope: null }],
                snapshots: [{ managedId: 'retained', presetId: 'legacy',
                    contentEncryptionMode: 'plain', content, recipientEnvelope: null }] },
        });
        expect(result).toEqual({ presets: [{ presetId: 'legacy', expectedRevision: 4,
            replacement: { content, recipients: [] } }], snapshots: [{ managedId: 'retained', presetId: 'legacy',
                expectedContentEncryptionMode: 'plain', expectedContent: content, expectedRecipientEnvelope: null,
                replacement: { content, recipients: [] } }] });
    });

    it('names a Preset that stays closed, but neither a Machine’s own copy nor a lost connection', async () => {
        const row = { presetId: 'preset', contentEncryptionMode: 'e2ee' as const, content: { t: 'encrypted' as const, c: 'closed' },
            recipientEnvelope: { encryptedDataKey: 'key', recipientContentPublicKeyFingerprint: 'fingerprint' } };
        const turnOff = (inventory: Parameters<typeof buildAccountEncryptionManagedMachinePresetsDirective>[0]['inventory'],
            openSourceDataKey: () => Promise<Uint8Array | null>) => buildAccountEncryptionManagedMachinePresetsDirective({
            accountId: 'owner', fromMode: 'e2ee', toMode: 'plain', inventory, openSourceDataKey });
        const presets = { presets: [{ ...row, expectedRevision: 4 }], snapshots: [] };
        await expect(turnOff(presets, async () => null)).rejects.toMatchObject({ item: { kind: 'machinePreset' } });
        await expect(turnOff(presets, async () => new Uint8Array(32))).rejects.toMatchObject({ item: { kind: 'machinePreset' } });
        await expect(turnOff({ presets: [], snapshots: [{ ...row, managedId: 'machine' }] }, async () => null))
            .rejects.toThrow('managed_preset_migration_unavailable');
        const lostConnection = new TypeError('Failed to fetch');
        await expect(turnOff(presets, async () => { throw lostConnection; })).rejects.toBe(lostConnection);
    });
});
