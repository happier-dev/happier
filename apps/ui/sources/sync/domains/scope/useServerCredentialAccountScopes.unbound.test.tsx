import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { storage } from '@/sync/domains/state/storage';
import { markDemoRuntimeInstalled } from '@/sync/domains/state/demoRuntimeInstallation';
import { DEMO_UNAVAILABLE } from '@/sync/runtime/demoUnavailable';

beforeEach(async () => {
    await seedPersistedHomeProfilesForTests({ activeServerId: 'home-a', profiles: [
        { id: 'home-a', name: 'home-a', serverUrl: 'https://home-a.example.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
    ] });
});
afterEach(() => {
    standardCleanup();
    storage.setState(storage.getInitialState(), true);
});

describe('useServerCredentialAccountScopeBinding without a bound Account scope', () => {
    // Order matters: the Demo installation is process-wide, so the real-Home case runs first.
    it('settles a Home with no credential as signed out instead of waiting', async () => {
        const { useServerCredentialAccountScopeBinding } = await import('./useServerCredentialAccountScopes');
        const hook = await renderHook(() => useServerCredentialAccountScopeBinding('home-a'));
        await vi.waitFor(() => expect(hook.getCurrent().resolution).toEqual({ kind: 'signed_out' }));
        expect(hook.getCurrent().binding).toBeNull();
    });

    it('names the Demo refusal as the typed reason for a Home the Demo has no Account scope for', async () => {
        markDemoRuntimeInstalled();
        const { useServerCredentialAccountScopeBinding } = await import('./useServerCredentialAccountScopes');
        const hook = await renderHook(() => useServerCredentialAccountScopeBinding('home-a'));
        expect(hook.getCurrent().resolution).toEqual({ kind: 'unavailable', reason: DEMO_UNAVAILABLE });
        expect(hook.getCurrent().binding).toBeNull();
    });
});
