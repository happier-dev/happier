import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeEntry } from '@happier-dev/protocol/changes';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { createAccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import {
    readAccountSettingsChangedKeysForVersion,
    retainAccountSettingsRawSnapshot,
    resetAccountSettingsRawSnapshotsForTests,
} from '@/sync/engine/settings/accountSettingsRawSnapshot';
import { bindAccountEncryptionObservation, type AccountEncryptionObservationBinding } from '@/sync/http/accountEncryptionObservationBinding';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { isAccountFollowConfigurationChangeRelevant } from '@/components/sessions/follow/sessionFollowAccountChange';
import {
    homeAccountChangeAffectsSavedSecretCatalog,
    planSyncActionsFromChanges,
    plannedChangesAffectProfileCatalog,
    plannedChangesAffectWorkflowPluginSources,
    plannedChangesAffectWorkflowTriggers,
} from './changesPlanner';
import {
    isHomeAdministrationAccountChange,
    publishHomeAccountChangeWake,
} from './homeAccountChange';
import { accountCatalogSettingsSourceChanged } from '@/sync/engine/settings/accountCatalogInvalidation';

vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('expo-notifications', () => ({
    getPermissionsAsync: vi.fn(),
    requestPermissionsAsync: vi.fn(),
    getExpoPushTokenAsync: vi.fn(),
}));

function buildChange(partial: Partial<ChangeEntry> & Pick<ChangeEntry, 'cursor' | 'kind' | 'entityId'>): ChangeEntry {
    return { changedAt: 1000, hint: null, ...partial };
}

describe('Account settings write performance (favorite toggle sync storm)', () => {
    beforeEach(() => {
        resetAccountSettingsRawSnapshotsForTests();
    });

    it('skips applyProfile when a socket update-account payload carries only settingsV2', async () => {
        const { handleUpdateAccountSocketUpdate } = await import('@/sync/engine/account/syncAccount');
        const applyProfile = vi.fn();
        const applySettings = vi.fn();
        const scope = createAccountSettingsScope('server-a', 'account-a')!;

        await handleUpdateAccountSocketUpdate({
            accountUpdate: {
                settingsV2: {
                    content: { t: 'plain', v: { favoriteMachines: ['machine-1'] } },
                    version: 5,
                },
            },
            updateCreatedAt: 123,
            currentProfile: { ...profileDefaults, username: 'alice' },
            encryption: null,
            credentials: { token: 'plain-account' },
            settingsScope: scope,
            applyProfile,
            applySettings,
            getLocalSettings: () => ({}),
            log: { log: vi.fn() },
        });

        expect(applySettings).toHaveBeenCalledTimes(1);
        expect(applyProfile).not.toHaveBeenCalled();
    });

    it('still calls applyProfile when a socket update-account payload carries a profile field', async () => {
        const { handleUpdateAccountSocketUpdate } = await import('@/sync/engine/account/syncAccount');
        const applyProfile = vi.fn();
        const applySettings = vi.fn();

        await handleUpdateAccountSocketUpdate({
            accountUpdate: { username: 'bob' },
            updateCreatedAt: 456,
            currentProfile: { ...profileDefaults, username: 'alice' },
            encryption: null,
            credentials: { token: 'plain-account' },
            applyProfile,
            applySettings,
            getLocalSettings: () => ({}),
            log: { log: vi.fn() },
        });

        expect(applyProfile).toHaveBeenCalledTimes(1);
        expect(applyProfile.mock.calls[0]?.[0]?.username).toBe('bob');
    });

    it('keeps favoriteMachines-only settingsVersion changes off profile, workflow triggers, and plugin sources while staying conservative when changed keys are unknown', () => {
        const settingsOnly = planSyncActionsFromChanges(
            [buildChange({ cursor: 101, kind: 'account', entityId: 'self', hint: { settingsVersion: 11 } })],
            { afterCursor: 100 },
        );

        expect(settingsOnly.invalidate.settings).toBe(true);
        expect(settingsOnly.invalidate.profile).toBe(false);
        expect(settingsOnly.invalidate.publicProfile).toBe(false);
        expect(plannedChangesAffectWorkflowTriggers(settingsOnly, undefined, ['favoriteMachines'])).toBe(false);
        expect(plannedChangesAffectWorkflowPluginSources(settingsOnly, undefined, ['favoriteMachines'])).toBe(false);
        // Unknown changed keys or workflow-relevant keys stay conservative.
        expect(plannedChangesAffectWorkflowTriggers(settingsOnly)).toBe(true);
        expect(plannedChangesAffectWorkflowPluginSources(settingsOnly)).toBe(true);
        expect(plannedChangesAffectWorkflowTriggers(settingsOnly, undefined, ['featureToggles'])).toBe(true);
    });

    it('keeps favoriteMachines account-settings-changed wakes off Home administration, Session Follow, workflow triggers, and saved-secret refreshes', () => {
        const event = publishHomeAccountChangeWake(
            'home-a',
            { t: 'account-settings-changed', settingsVersion: 12 },
            'catch-up-pending',
            undefined,
            undefined,
            { changedAccountSettingsKeys: ['favoriteMachines'] },
        );

        expect(isHomeAdministrationAccountChange(event)).toBe(false);
        expect(isAccountFollowConfigurationChangeRelevant(event)).toBe(false);
        expect(event.workflowTriggersAffect).toBe(false);
        expect(event.workflowPluginSourcesAffect).toBe(false);
        expect(homeAccountChangeAffectsSavedSecretCatalog(event)).toBe(false);
    });

    it('does not statically import SETTINGS_PAGE_CATALOG in settingsDeclarationAction.ts', () => {
        const source = readFileSync(
            resolve(process.cwd(), 'sources/sync/ops/actions/settingsDeclarationAction.ts'),
            'utf8',
        );
        expect(source).not.toMatch(/^import\s+[^;]*from\s+['"]@\/components\/settings\/catalog\/pageCatalog['"]/m);
    });

    it('reuses a live-observed retained raw snapshot in createAccountSettingsMutation without fetching GET /v2/account/settings', async () => {
        const { createAccountSettingsMutation } = await import('@/sync/ops/actions/accountSettingsMutation');
        const scope = createAccountSettingsScope('server-a', 'account-a')!;
        const credentials = { token: 'token-a' };
        retainAccountSettingsRawSnapshot(scope, 7, { favoriteMachines: [] });

        const seenRequests: Array<{ method: string; path: string }> = [];
        const baseRequest = vi.fn(async (path: string, init?: RequestInit) => {
            const method = (init?.method ?? 'GET').toUpperCase();
            seenRequests.push({ method, path });
            if (path === '/v1/account/encryption/currentness') {
                return new Response(
                    JSON.stringify(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 7 })),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                );
            }
            if (path === '/v2/account/settings' && method === 'POST') {
                return new Response(JSON.stringify({
                    success: true,
                    version: 8,
                }), { status: 200, headers: { 'content-type': 'application/json' } });
            }
            return new Response(JSON.stringify({
                content: { t: 'plain', v: { favoriteMachines: [] } },
                version: 7,
            }), { status: 200, headers: { 'content-type': 'application/json' } });
        });
        bindAccountEncryptionObservation(baseRequest, {
            credentials,
            credentialScopeKey: resolveAuthCredentialsScopeKey(credentials),
            isCurrent: () => true,
        } as AccountEncryptionObservationBinding);

        const controller = new AbortController();
        const mutate = createAccountSettingsMutation({
            scope,
            credentials,
            endpointUrl: 'https://server-a',
            request: baseRequest,
            scopeSignal: controller.signal,
            assertCurrent: () => {},
            resolveAccountEncryption: async () => ({ accountMode: 'plain', encryption: null }),
        });

        const result = await mutate((raw) => ({ ...raw, favoriteMachines: ['machine-1'] }));
        expect(result.status).toBe('applied');
        expect(seenRequests.some((r) => r.method === 'GET' && r.path === '/v2/account/settings')).toBe(false);
        expect(seenRequests.some((r) => r.method === 'POST' && r.path === '/v2/account/settings')).toBe(true);
    });

    it('tracks exact changed keys on consecutive settings versions and keeps Profile/catalogs quiet on favoriteMachines-only writes', () => {
        const scope = createAccountSettingsScope('server-a', 'account-a')!;
        retainAccountSettingsRawSnapshot(scope, 10, { favoriteMachines: [], theme: 'dark' });
        retainAccountSettingsRawSnapshot(scope, 11, { favoriteMachines: ['machine-1'], theme: 'dark' });
        expect(readAccountSettingsChangedKeysForVersion(scope, 11)).toEqual(['favoriteMachines']);
        // Re-retaining the same version (e.g. socket echo after local POST) preserves the exact transition.
        retainAccountSettingsRawSnapshot(scope, 11, { favoriteMachines: ['machine-1'], theme: 'dark' });
        expect(readAccountSettingsChangedKeysForVersion(scope, 11)).toEqual(['favoriteMachines']);
        // A version gap clears changed keys so callers fall back conservatively.
        retainAccountSettingsRawSnapshot(scope, 13, { favoriteMachines: ['machine-2'], theme: 'dark' });
        expect(readAccountSettingsChangedKeysForVersion(scope, 13)).toBeUndefined();

        const uncoalesced = planSyncActionsFromChanges(
            [buildChange({ cursor: 101, kind: 'account', entityId: 'self', hint: { settingsVersion: 11 } })],
            { afterCursor: 100 },
        );
        expect(plannedChangesAffectProfileCatalog(uncoalesced, undefined, ['favoriteMachines'])).toBe(false);
        expect(plannedChangesAffectProfileCatalog(uncoalesced, undefined, ['profiles'])).toBe(true);
        // When exact changed keys are unknown, stay conservative.
        expect(plannedChangesAffectProfileCatalog(uncoalesced)).toBe(true);

        const wake = publishHomeAccountChangeWake(
            'home-a',
            { t: 'account-settings-changed', settingsVersion: 11 },
            'catch-up-pending',
            undefined,
            undefined,
            { changedAccountSettingsKeys: ['favoriteMachines'] },
        );
        expect(isHomeAdministrationAccountChange(wake)).toBe(false);
        // P03 2026-12-06: catalogs route exact row wakes at their owners;
        // this helper identifies settings-source changes without a second key policy.
        expect(accountCatalogSettingsSourceChanged(wake)).toBe(true);
        expect(homeAccountChangeAffectsSavedSecretCatalog(wake)).toBe(false);
        expect(wake.profileCatalogAffects).toBe(false);
    });
});
