import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { useSavedSecretCatalogPersonalSecrets } from '@/components/secrets/useSavedSecretCatalog';
import { AIBackendProfileSchema } from '@/sync/domains/profiles/profileCompatibility';
import { settingsParse } from '@/sync/domains/settings/settings';
import { refreshSavedSecretCatalog, resetSavedSecretCatalogEngineForTests } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { useNewSessionSecretSelectionState } from './useNewSessionSecretSelectionState';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

const MATERIALS = '/v1/account/saved-secrets/resources/materials';
const profile = AIBackendProfileSchema.parse({ id: 'bound-profile', name: 'Bound profile', createdAt: 0, updatedAt: 0, version: '1.0.0',
    envVarRequirements: [{ name: 'BOUND_API_KEY', kind: 'secret', required: true }] });
let dispose: (() => Promise<void> | void) | undefined;

afterEach(async () => {
    standardCleanup();
    resetSavedSecretCatalogEngineForTests();
    resetSavedSecretCatalogSnapshotsForTests();
    await dispose?.();
    dispose = undefined;
});

it.each([
    { bound: true, shared: false, values: 'arrive', prompts: 0 },
    { bound: true, shared: true, values: 'arrive', prompts: 0 },
    { bound: true, shared: false, values: 'fail', prompts: 1 },
    { bound: false, shared: false, values: 'arrive', prompts: 1 },
] as const)('asks for a profile secret only when one is really missing (bound: $bound, shared: $shared, values $values)', async ({ bound, shared, values, prompts }) => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let materialReads = 0;
    const home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }), handleRequest: async path => {
        if (!path.startsWith(MATERIALS)) return null;
        materialReads += 1;
        await held;
        return values === 'fail' ? Response.json({ error: 'temporarily_unavailable' }, { status: 503 }) : null;
    } });
    const { entry } = await home.addOwnerResource();
    const stored = home.resources.find(row => row.entry.ref === entry.ref)!;
    stored.entry = { ...stored.entry, audience: { accounts: [], groups: [], teams: shared ? [{ kind: 'team', teamId: 'team-a', name: 'Team A' }] : [] } };
    // The list already names the secret; only its value has not been asked for, as when New Session opens.
    await refreshSavedSecretCatalog(home.scope, { includeMaterial: false });
    const openPrompt = vi.fn();
    dispose = () => home.dispose();

    const hook = await renderHook(() => useNewSessionSecretSelectionState({
        persistedDraft: null, selectedProfileId: profile.id, selectedProfile: profile,
        secretBindingsByProfileId: bound ? { [profile.id]: { BOUND_API_KEY: entry.ref } } : {},
        setSecretBindingsByProfileId: async () => {}, secrets: useSavedSecretCatalogPersonalSecrets(), selectedMachineId: null,
        machineEnvPresence: { isLoading: false, isPreviewEnvSupported: false, meta: {}, refreshedAt: null, refresh: vi.fn() },
        useProfiles: true, setSelectedProfileId: vi.fn(), router: { push: openPrompt }, navigation: {}, routeBackendParams: {}, routeContextParams: {},
        secretIdParam: undefined, secretSessionOnlyId: undefined, secretRequirementResultId: undefined,
    }));
    await vi.waitFor(() => expect(materialReads).toBeGreaterThan(0));
    expect(openPrompt).toHaveBeenCalledTimes(bound ? 0 : 1);

    await act(async () => { release(); });
    if (bound && values === 'arrive') await vi.waitFor(() => expect(hook.getCurrent().selectedSavedSecret?.id).toBe(entry.ref));
    await vi.waitFor(() => expect(openPrompt).toHaveBeenCalledTimes(prompts));
});
