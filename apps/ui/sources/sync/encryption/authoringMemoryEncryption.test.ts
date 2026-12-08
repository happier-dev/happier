import { describe, expect, it } from 'vitest';
import { createAuthoringMemoryCipher } from './authoringMemoryEncryption';
import { buildProjectLastOpenedMemoryKeyV1, buildWorkflowProjectMemoryKeyV1 } from '@happier-dev/protocol/account/authoringMemory';
import { sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';

describe('authoring memory Account envelope', () => {
    const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(3) };
    const randomBytes = (length: number) => new Uint8Array(length).fill(4);
    it.each(['plain', 'e2ee'] as const)('projects typed retained Workflow project memory in %s without relaxing writes', mode => {
        const key = buildWorkflowProjectMemoryKeyV1('workflow-one');
        const value = { machineId: 'machine-one', directory: '/workspace', retired: true };
        const cipher = createAuthoringMemoryCipher({ mode, material: mode === 'plain' ? null : material, randomBytes });
        const content = (retained: typeof value | Readonly<{ machineId: number; directory: string; retired: boolean }>) =>
            mode === 'plain' ? { t: 'plain' as const, v: retained } : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
                writeRule: 'predecessor',
                kind: 'authoring_memory', material, randomBytes, payload: { key, value: retained },
            }) };
        expect(cipher.open(key, content(value))).toEqual({ machineId: 'machine-one', directory: '/workspace' });
        expect(() => cipher.open(key, content({ ...value, machineId: 17 }))).toThrow();
        expect(() => cipher.seal(key, value)).toThrow();
    });
    it('binds qualified Project timestamps in Plain and E2EE and rejects malformed retained values', () => {
        const key = buildProjectLastOpenedMemoryKeyV1({ serverId: 'home:one', projectKey: 'project/one' });
        const other = buildProjectLastOpenedMemoryKeyV1({ serverId: 'home:two', projectKey: 'project/one' });
        for (const mode of ['plain', 'e2ee'] as const) {
            const cipher = createAuthoringMemoryCipher({ mode, material: mode === 'plain' ? null : material, randomBytes });
            expect(cipher.open(key, cipher.seal(key, 123))).toBe(123);
            expect(() => cipher.seal(key, -1)).toThrow();
            const invalid = mode === 'plain' ? { t: 'plain' as const, v: -1 } : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
                writeRule: 'predecessor',
                kind: 'authoring_memory', material, randomBytes, payload: { key, value: -1 },
            }) };
            expect(() => cipher.open(key, invalid)).toThrow();
            if (mode === 'e2ee') expect(() => cipher.open(other, cipher.seal(key, 123))).toThrow();
        }
    });
    it('reads and writes a genuinely keyless plain value', () => {
        const cipher = createAuthoringMemoryCipher({ mode: 'plain', material: null, randomBytes });
        expect(cipher.open('lastUsedProfile', cipher.seal('lastUsedProfile', 'p'))).toBe('p');
    });
    it('binds E2EE content to the exact row, rejecting wrong mode, key and missing material', () => {
        const cipher = createAuthoringMemoryCipher({ mode: 'e2ee', material, randomBytes });
        const content = cipher.seal('lastUsedProfile', 'p');
        expect(cipher.open('lastUsedProfile', content)).toBe('p');
        expect(() => cipher.open('recentMachinePaths', content)).toThrow();
        expect(() => cipher.open('lastUsedProfile', { t: 'plain', v: 'p' })).toThrow();
        const keyless = createAuthoringMemoryCipher({ mode: 'e2ee', material: null, randomBytes });
        expect(() => keyless.open('lastUsedProfile', content)).toThrow();
        expect(() => keyless.seal('lastUsedProfile', 'p')).toThrow();
        const plain = createAuthoringMemoryCipher({ mode: 'plain', material: null, randomBytes });
        expect(() => plain.open('lastUsedProfile', content)).toThrow();
    });
    it('opens persisted E2EE payloads with additive fields without weakening the row binding', () => {
        const cipher = createAuthoringMemoryCipher({ mode: 'e2ee', material, randomBytes });
        const content = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
            writeRule: 'predecessor',
            kind: 'authoring_memory', material, randomBytes,
            payload: { key: 'lastUsedProfile', value: 'p', futurePayloadField: { extra: true } },
        }), futureEnvelopeField: true };
        expect(cipher.open('lastUsedProfile', content)).toBe('p');
        expect(() => cipher.open('recentMachinePaths', content)).toThrow();
    });
});
