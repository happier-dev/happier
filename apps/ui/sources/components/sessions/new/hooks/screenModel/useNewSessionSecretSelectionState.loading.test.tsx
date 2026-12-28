import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { useUsableSavedSecrets } from '@/components/secrets/useSavedSecretCatalog';
import { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { AIBackendProfileSchema } from '@/sync/domains/profiles/profileCompatibility';
import { settingsParse } from '@/sync/domains/settings/settings';
import { flushSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { resetSavedSecretCatalogEngineForTests } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { useNewSessionSecretSelectionState } from './useNewSessionSecretSelectionState';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

const CATALOG = '/v1/account/saved-secrets/resources';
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
    { bound: true, shared: false, list: 'arrives', prompts: 0 },
    { bound: true, shared: true, list: 'arrives', prompts: 0 },
    { bound: true, shared: false, list: 'fails', prompts: 1 },
    { bound: false, shared: false, list: 'arrives', prompts: 1 },
] as const)('asks for a profile secret only when one is really missing (bound: $bound, shared: $shared, list $list)', async ({ bound, shared, list, prompts }) => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let catalogReads = 0;
    const home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }), handleRequest: async path => {
        if (path !== CATALOG) return null;
        catalogReads += 1;
        await held;
        return list === 'fails' ? Response.json({ error: 'temporarily_unavailable' }, { status: 503 }) : null;
    } });
    const { entry } = await home.addOwnerResource();
    const index = home.resources.findIndex(row => 'resourceId' in row && row.entry.ref === entry.ref);
    const stored = home.resources[index];
    if (!stored || !('resourceId' in stored)) throw new Error('Expected the saved secret resource');
    home.resources[index] = { ...stored, entry: { ...stored.entry, audience: {
        accounts: [], groups: [], teams: shared ? [{ kind: 'team', teamId: 'team-a', name: 'Team A' }] : [],
    } } };
    const materialReads = () => home.request.mock.calls.filter(([url]) => String(url).includes(`${CATALOG}/materials`)).length;
    const openPrompt = vi.fn();
    dispose = () => home.dispose();

    const hook = await renderHook(() => useNewSessionSecretSelectionState({
        persistedDraft: null, selectedProfileId: profile.id, selectedProfile: profile,
        secretBindingsByProfileId: bound ? { [profile.id]: { BOUND_API_KEY: entry.ref } } : {},
        setSecretBindingsByProfileId: async () => {}, secrets: useUsableSavedSecrets(), selectedMachineId: null,
        machineEnvPresence: { isLoading: false, isPreviewEnvSupported: false, meta: {}, refreshedAt: null, refresh: vi.fn() },
        setSelectedProfileId: vi.fn(), router: { push: openPrompt }, navigation: {}, routeBackendParams: {}, routeContextParams: {},
        secretIdParam: undefined, secretSessionOnlyId: undefined, secretRequirementResultId: undefined,
    }));
    await vi.waitFor(() => expect(catalogReads).toBeGreaterThan(0));
    expect(openPrompt).toHaveBeenCalledTimes(bound ? 0 : 1);

    await act(async () => { release(); });
    if (bound && list === 'arrives') await vi.waitFor(() => expect(hook.getCurrent().resolveSavedSecretReference(entry.ref).status).toBe('ready'));
    await vi.waitFor(() => expect(openPrompt).toHaveBeenCalledTimes(prompts));
    // Choosing never reads a value: a secret linked to a vault has none here, and the computer reads it at the start.
    expect(materialReads()).toBe(0);
});

it.each([
    { kind: 'padded', value: '  draft-fixture\t', expected: '  draft-fixture\t' },
    { kind: 'whitespace only', value: ' \t ', expected: ' \t ' },
    { kind: 'empty', value: '', expected: null },
])('reopens a draft with a $kind Use once value', async ({ value, expected }) => {
    const home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
    dispose = () => home.dispose();
    const draftId = '00000000-0000-4000-8000-000000001099';
    const address = { kind: 'newSession', draftId } as const;
    const scope = home.scope;
    const openEditor = (persistedDraft: Parameters<typeof useNewSessionSecretSelectionState>[0]['persistedDraft']) =>
        renderHook(() => useNewSessionSecretSelectionState({
            persistedDraft, selectedProfileId: profile.id, selectedProfile: profile,
            secretBindingsByProfileId: {}, setSecretBindingsByProfileId: async () => {},
            secrets: [], selectedMachineId: null,
            machineEnvPresence: { isLoading: false, isPreviewEnvSupported: false, meta: {}, refreshedAt: null, refresh: vi.fn() },
            setSelectedProfileId: vi.fn(), router: { push: vi.fn() }, navigation: {},
            routeBackendParams: {}, routeContextParams: {},
            secretIdParam: undefined, secretSessionOnlyId: undefined, secretRequirementResultId: undefined,
        }));

    const editor = await openEditor(null);
    await act(async () => { editor.getCurrent().setSessionOnlySecretValue(value); });
    writeNewSessionDraftToRepository({ scope, draftId, draft: {
        input: 'Draft fixture', updatedAt: 10, selectedMachineId: null, selectedPath: null,
        selectedProfileId: profile.id, selectedSecretId: null,
        agentType: 'codex', permissionMode: 'default', acpSessionModeId: null,
        sessionOnlySecretValueEncByProfileIdByEnvVarName:
            editor.getCurrent().getSessionOnlySecretValueEncByProfileIdByEnvVarName(),
    } });
    await editor.unmount();
    await flushSessionDraft({ scope, address });

    const saved = readNewSessionDraftFromRepository({ scope, draftId });
    expect(saved).not.toBeNull();
    const reopened = await openEditor(saved);
    expect(reopened.getCurrent().sessionOnlySecretValue).toBe(expected);
});
