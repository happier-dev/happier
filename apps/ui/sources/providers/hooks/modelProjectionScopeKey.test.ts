import { describe, expect, it, vi } from 'vitest';
import { modelProjectionScopeKey } from './modelProjectionScopeKey';

describe('model projection query identity', () => {
    it('isolates selected connected-account catalogs while retaining equal selections', () => {
        const scope = { enabled: true, machineId: 'machine', agentTargetKey: 'agent', selectionKey: '',
            favoriteKeys: [], accountScopeKey: 'account', credentialKey: 'credential' };
        const selection = (profileId: string) => ({ v: 2 as const, bindingsByServiceId: {
            'source/accounts': { source: 'connected' as const, selection: 'profile' as const, profileId },
        } });
        const first = modelProjectionScopeKey({ ...scope, connectedServices: selection('first') });
        expect(modelProjectionScopeKey({ ...scope, connectedServices: selection('first') })).toBe(first);
        expect(modelProjectionScopeKey({ ...scope, connectedServices: selection('second') })).not.toBe(first);
        expect(modelProjectionScopeKey(scope)).not.toBe(first);
    });
    it('does not serialize admitted catalog bodies on repeated renders and changes identity with the admitted input', () => {
        const resources = Array.from({ length: 400 }, (_, id) => ({ id: `resource-${id}`, displayName: `Resource ${id}` }));
        const input = { enabled: true, machineId: 'machine', agentTargetKey: 'agent', selectionKey: '',
            favoriteKeys: [], teamCredentialResources: resources,
            accountScopeKey: 'home-account', credentialKey: 'credential' };
        const stringify = JSON.stringify;
        let catalogSerializations = 0;
        const serialization = vi.spyOn(JSON, 'stringify').mockImplementation((...args: Parameters<typeof stringify>) => {
            const result = stringify(...args);
            if (result?.includes('resource-399')) catalogSerializations += 1;
            return result;
        });
        try {
            const first = modelProjectionScopeKey(input);
            for (let i = 0; i < 22; i += 1) expect(modelProjectionScopeKey(input)).toBe(first);
            const changed = resources.map((row, id) => id === 200 ? { ...row, displayName: 'Renamed' } : row);
            expect(modelProjectionScopeKey({ ...input, teamCredentialResources: changed })).not.toBe(first);
            expect(catalogSerializations).toBe(0);
        } finally { serialization.mockRestore(); }
    });
});
