import { describe, expect, it } from 'vitest';
import { createAuthoringMemoryCipher } from './authoringMemoryEncryption';
import { buildProjectLastOpenedMemoryKeyV1, buildWorkflowProjectMemoryKeyV1 } from '@happier-dev/protocol/account/authoringMemory';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';

describe('authoring memory Account envelope', () => {
    const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(3) };
    const randomBytes = (length: number) => new Uint8Array(length).fill(4);
    it.each(['plain', 'e2ee'] as const)('projects typed retained Workflow project memory in %s without relaxing writes', async mode => {
        const key = buildWorkflowProjectMemoryKeyV1('workflow-one');
        const value = { machineId: 'machine-one', directory: '/workspace', retired: true };
        const cipher = createAuthoringMemoryCipher({ mode, writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }), material: mode === 'plain' ? null : material, randomBytes });
        const content = (retained: typeof value | Readonly<{ machineId: number; directory: string; retired: boolean }>) =>
            mode === 'plain' ? { t: 'plain' as const, v: retained } : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                kind: 'authoring_memory', material, randomBytes, payload: { key, value: retained },
            }) };
        await expect(cipher.open(key, content(value))).resolves.toEqual({ machineId: 'machine-one', directory: '/workspace' });
        await expect(cipher.open(key, content({ ...value, machineId: 17 }))).rejects.toThrow();
        expect(() => cipher.seal(key, value)).toThrow();
    });
    it('binds qualified Project timestamps in Plain and E2EE and rejects malformed retained values', async () => {
        const key = buildProjectLastOpenedMemoryKeyV1({ serverId: 'home:one', projectKey: 'project/one' });
        const other = buildProjectLastOpenedMemoryKeyV1({ serverId: 'home:two', projectKey: 'project/one' });
        for (const mode of ['plain', 'e2ee'] as const) {
            const cipher = createAuthoringMemoryCipher({ mode, writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }), material: mode === 'plain' ? null : material, randomBytes });
            await expect(cipher.open(key, cipher.seal(key, 123))).resolves.toBe(123);
            expect(() => cipher.seal(key, -1)).toThrow();
            const invalid = mode === 'plain' ? { t: 'plain' as const, v: -1 } : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                kind: 'authoring_memory', material, randomBytes, payload: { key, value: -1 },
            }) };
            await expect(cipher.open(key, invalid)).rejects.toThrow();
            if (mode === 'e2ee') await expect(cipher.open(other, cipher.seal(key, 123))).rejects.toThrow();
        }
    });
    it('uses the admitted current Account root to seal a memory row', async () => {
        const mode = 'e2ee' as const;
        const storage = { mode, material: { ...material, contentRoot: new Uint8Array(32).fill(7) }, randomBytes,
            writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: 12 }) };
        const cipher = createAuthoringMemoryCipher(storage);
        const content = cipher.seal('lastUsedProfile', 'p');
        expect(content).toMatchObject({ t: 'encrypted', c: expect.stringMatching(/^pqc2:/) });
        await expect(cipher.open('lastUsedProfile', content)).resolves.toBe('p');
    });
    it('reads and writes a genuinely keyless plain value', async () => {
        const cipher = createAuthoringMemoryCipher({ mode: 'plain', writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), material: null, randomBytes });
        await expect(cipher.open('lastUsedProfile', cipher.seal('lastUsedProfile', 'p'))).resolves.toBe('p');
    });
    it('binds E2EE content to the exact row, rejecting wrong mode, key and missing material', async () => {
        const cipher = createAuthoringMemoryCipher({ mode: 'e2ee', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material, randomBytes });
        const content = cipher.seal('lastUsedProfile', 'p');
        await expect(cipher.open('lastUsedProfile', content)).resolves.toBe('p');
        await expect(cipher.open('recentMachinePaths', content)).rejects.toThrow();
        await expect(cipher.open('lastUsedProfile', { t: 'plain', v: 'p' })).rejects.toThrow();
        const keyless = createAuthoringMemoryCipher({ mode: 'e2ee', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: null, randomBytes });
        await expect(keyless.open('lastUsedProfile', content)).rejects.toThrow();
        expect(() => keyless.seal('lastUsedProfile', 'p')).toThrow();
        const plain = createAuthoringMemoryCipher({ mode: 'plain', writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), material: null, randomBytes });
        await expect(plain.open('lastUsedProfile', content)).rejects.toThrow();
    });
    it('opens persisted E2EE payloads with additive fields without weakening the row binding', async () => {
        const cipher = createAuthoringMemoryCipher({ mode: 'e2ee', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material, randomBytes });
        const content = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'authoring_memory', material, randomBytes,
            payload: { key: 'lastUsedProfile', value: 'p', futurePayloadField: { extra: true } },
        }), futureEnvelopeField: true };
        await expect(cipher.open('lastUsedProfile', content)).resolves.toBe('p');
        await expect(cipher.open('recentMachinePaths', content)).rejects.toThrow();
    });
});
