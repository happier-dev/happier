import type { DeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { describe, expect, it, vi } from 'vitest';

const readOrCreateDeviceLocalSecretStorage = vi.hoisted(() => vi.fn());

vi.mock('@/daemon/deviceLocalSecretStorage', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/daemon/deviceLocalSecretStorage')>(),
    readOrCreateDeviceLocalSecretStorage,
}));

import { createNativeAgentUsageAccountingWitnessResolver } from './nativeAgentSession';

const storage = {
    sealJson: () => 'sealed',
    openJson: () => null,
    deriveOpaqueIdentity: () => 'opaque',
    deriveSecretKey: () => new Uint8Array(),
} satisfies DeviceLocalSecretStorage;

describe('createNativeAgentUsageAccountingWitnessResolver', () => {
    it('shares source identity and device-local storage for repeated native-session observations', async () => {
        readOrCreateDeviceLocalSecretStorage.mockResolvedValue(storage);
        const resolveSourceKey = vi.fn(async (nativeSessionId: string) => `source:${nativeSessionId}`);
        const resolver = createNativeAgentUsageAccountingWitnessResolver({
            token: 'header.eyJzdWIiOiJhY2NvdW50LTEifQ.signature',
            agent: { pluginId: 'example.agent', localId: 'native' },
            machineId: 'machine-1',
            readServerId: () => 'server-1',
            signal: new AbortController().signal,
            isCurrent: () => true,
            resolveSourceKey,
        });

        const [first, repeated, another] = await Promise.all([
            resolver('native-session-1'),
            resolver('native-session-1'),
            resolver('native-session-2'),
        ]);

        expect(first).toMatchObject({ nativeSessionId: 'native-session-1', sourceKey: 'source:native-session-1', storage });
        expect(repeated).toMatchObject({ nativeSessionId: 'native-session-1', sourceKey: 'source:native-session-1', storage });
        expect(another).toMatchObject({ nativeSessionId: 'native-session-2', sourceKey: 'source:native-session-2', storage });
        expect(resolveSourceKey).toHaveBeenCalledTimes(2);
        expect(readOrCreateDeviceLocalSecretStorage).toHaveBeenCalledOnce();
    });

    it('retries a later valid observation after device-local storage temporarily rejects', async () => {
        readOrCreateDeviceLocalSecretStorage.mockReset();
        readOrCreateDeviceLocalSecretStorage
            .mockRejectedValueOnce(new Error('temporary key-store failure'))
            .mockResolvedValueOnce(storage);
        const resolver = createNativeAgentUsageAccountingWitnessResolver({
            token: 'header.eyJzdWIiOiJhY2NvdW50LTEifQ.signature',
            agent: { pluginId: 'example.agent', localId: 'native' },
            machineId: 'machine-1',
            readServerId: () => 'server-1',
            signal: new AbortController().signal,
            isCurrent: () => true,
            resolveSourceKey: async () => 'source:native-session-1',
        });

        await expect(resolver('native-session-1')).rejects.toThrow('temporary key-store failure');
        await expect(resolver('native-session-1')).resolves.toMatchObject({
            nativeSessionId: 'native-session-1',
            sourceKey: 'source:native-session-1',
            storage,
        });

        expect(readOrCreateDeviceLocalSecretStorage).toHaveBeenCalledTimes(2);
    });

    it('retries source identity through the plugin boundary when the first observation is unavailable', async () => {
        readOrCreateDeviceLocalSecretStorage.mockReset();
        readOrCreateDeviceLocalSecretStorage.mockResolvedValue(storage);
        const resolveSourceKey = vi.fn()
            .mockResolvedValueOnce(undefined)
            .mockResolvedValueOnce('source:native-session-1');
        const resolver = createNativeAgentUsageAccountingWitnessResolver({
            token: 'header.eyJzdWIiOiJhY2NvdW50LTEifQ.signature',
            agent: { pluginId: 'example.agent', localId: 'native' },
            machineId: 'machine-1',
            readServerId: () => 'server-1',
            signal: new AbortController().signal,
            isCurrent: () => true,
            resolveSourceKey,
        });

        await expect(resolver('native-session-1')).resolves.not.toHaveProperty('sourceKey');
        await expect(resolver('native-session-1')).resolves.toMatchObject({
            nativeSessionId: 'native-session-1',
            sourceKey: 'source:native-session-1',
            storage,
        });

        expect(resolveSourceKey).toHaveBeenCalledTimes(2);
        expect(readOrCreateDeviceLocalSecretStorage).toHaveBeenCalledOnce();
    });
});
