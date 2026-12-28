import {
    applyAccountSettingsSavedSecretMutation,
    resolveAccountSettingsPluginSecretBinding,
    resolveAccountSettingsPluginSecret,
} from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import {
    formatSharedSavedSecretRefV1} from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

import {
    createAccountPluginSecretSettingsAdapter as createAdapter,
    eraseAccountPluginSecretSettingsBindings,
    type AccountPluginSecretSettingsBoundary,
    type AccountPluginSecretSettingsSnapshot,
} from './scopedPluginAccountSecretSettingsAdapter';

const PLUGIN_ID = 'acme.settings';
const FIELD_ID = 'apiToken';
const TARGET = Object.freeze({ kind: 'account' as const, serverIdentityId: 'server-identity-a' });
const FIELDS = Object.freeze([{ key: FIELD_ID, redacted: true }]);

function initialSettings(): Record<string, unknown> {
    // Retained Settings source fixture, not a new-write path.
    return {
        secrets: [{
            id: 'existing-secret',
            name: 'Existing plugin token',
            kind: 'other',
            encryptedValue: { _isSecretValue: true, value: 'old-token-must-not-reach-renderer' },
            createdAt: 1,
            updatedAt: 1,
        }],
        pluginSecretBindingsV1: { [JSON.stringify([PLUGIN_ID, 'account', FIELD_ID])]: {
            pluginId: PLUGIN_ID, custody: 'account', localId: FIELD_ID, savedSecretId: 'existing-secret', createdForBinding: true,
        } },
    };
}

// Resource persistence is outside the adapter's deterministic Settings logic.
// Composed coverage in savedSecretResourceOperations.test.ts uses real resource owners.
function createAccountPluginSecretSettingsAdapter(boundary: AccountPluginSecretSettingsBoundary,
    options: Readonly<{ createId(): string; now(): number }>) {
    return createAdapter({
        async createResource() { return formatSharedSavedSecretRefV1(options.createId()); },
        async deleteResource() {},
        ...boundary,
    });
}

function existingSavedSecretSettings(): Record<string, unknown> {
    return applyAccountSettingsSavedSecretMutation({}, {
        kind: 'add',
        secret: {
            id: 'saved-secret-owned-by-user',
            name: 'Existing account token',
            kind: 'other',
            encryptedValue: { _isSecretValue: true, value: 'existing-token-must-not-reach-renderer' },
            createdAt: 1,
            updatedAt: 1,
        },
    }).settings as Record<string, unknown>;
}

describe('Account plugin SavedSecret Settings adapter', () => {
    it('refuses a retired field intent inside the existing Account mutation callback before binding effects', async () => {
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        let current = true;
        let snapshot: AccountPluginSecretSettingsSnapshot = { revision: 5, settings: initialSettings() };
        const adapter = createAccountPluginSecretSettingsAdapter({ readSnapshot: () => snapshot, async writeOnce(input) {
            entered.resolve();
            await release.promise;
            snapshot = { revision: 6, settings: input.mutate(snapshot.settings) };
            return { status: 'applied', revision: snapshot.revision, snapshot };
        } }, { createId: () => 'unused-id', now: () => 1 });
        const input = { pluginId: PLUGIN_ID, scope: { kind: 'account' as const }, target: TARGET, fields: FIELDS, fieldId: FIELD_ID,
            mutation: { kind: 'unbind' as const }, expectedRevision: { kind: 'account-secret' as const, value: 5 }, isCurrent: () => current };
        const pending = adapter.write(input);
        await entered.promise;
        current = false;
        release.resolve();
        expect(await pending).toMatchObject({ status: 'unavailable' });
        expect(snapshot.revision).toBe(5);
        expect(resolveAccountSettingsPluginSecretBinding(snapshot.settings, { pluginId: PLUGIN_ID, localId: FIELD_ID }))
            .toMatchObject({ savedSecretId: 'existing-secret' });
        current = true;
        expect(await adapter.write(input)).toMatchObject({ status: 'ready', snapshot: { revision: { value: 6 } } });
        expect(resolveAccountSettingsPluginSecretBinding(snapshot.settings, { pluginId: PLUGIN_ID, localId: FIELD_ID })).toBeNull();
    });
    it('binds, reports, and unbinds a shared ref without requiring a personal row', async () => {
        const sharedRef = formatSharedSavedSecretRefV1('resource-plugin');
        let snapshot: AccountPluginSecretSettingsSnapshot = {
            revision: 5,
            settings: {},
        };
        const adapter = createAccountPluginSecretSettingsAdapter({
            readSnapshot: () => snapshot,
            async writeOnce(input) {
                snapshot = {
                    revision: snapshot.revision + 1,
                    settings: input.mutate(snapshot.settings),
                };
                return { status: 'applied', revision: snapshot.revision, snapshot };
            },
        }, {
            createId: () => 'personal-created-by-plugin',
            now: () => 10,
        });

        await expect(adapter.write({
            pluginId: PLUGIN_ID,
            scope: { kind: 'account' },
            target: TARGET,
            fields: FIELDS,
            fieldId: FIELD_ID,
            mutation: { kind: 'bind', savedSecretId: sharedRef },
            expectedRevision: { kind: 'account-secret', value: 5 },
        })).resolves.toMatchObject({
            status: 'ready',
            snapshot: { secretStates: { [FIELD_ID]: 'configured' } },
        });
        expect(resolveAccountSettingsPluginSecretBinding(snapshot.settings, {
            pluginId: PLUGIN_ID,
            localId: FIELD_ID,
        })?.savedSecretId).toBe(sharedRef);
        expect(snapshot.settings.secrets ?? []).toEqual([]);

        await expect(adapter.write({
            pluginId: PLUGIN_ID,
            scope: { kind: 'account' },
            target: TARGET,
            fields: FIELDS,
            fieldId: FIELD_ID,
            mutation: { kind: 'unbind' },
            expectedRevision: { kind: 'account-secret', value: 6 },
        })).resolves.toMatchObject({
            status: 'ready',
            snapshot: { secretStates: { [FIELD_ID]: 'missing' } },
        });
        expect(snapshot.settings.secrets ?? []).toEqual([]);
    });

    it.each([
        ['unbind', 0],
        ['delete', 1],
    ] as const)('on %s of a value entered for the plugin deletes %i Saved Secrets', async (kind, deletions) => {
        const ref = formatSharedSavedSecretRefV1('entered-for-plugin');
        let snapshot: AccountPluginSecretSettingsSnapshot = { revision: 5,
            settings: applyAccountSettingsSavedSecretMutation({}, { kind: 'replacePluginSecret',
                target: { pluginId: PLUGIN_ID, localId: FIELD_ID }, expectedSecretId: null, expectedSecretUpdatedAt: null,
                secretId: ref }).settings };
        const deleted: string[] = [];
        const adapter = createAccountPluginSecretSettingsAdapter({ readSnapshot: () => snapshot, async writeOnce(input) {
            snapshot = { revision: snapshot.revision + 1, settings: input.mutate(snapshot.settings) };
            return { status: 'applied', revision: snapshot.revision, snapshot };
        }, async deleteResource(deletedRef) { deleted.push(deletedRef); } }, { createId: () => 'unused-id', now: () => 1 });
        await expect(adapter.write({ pluginId: PLUGIN_ID, scope: { kind: 'account' }, target: TARGET, fields: FIELDS, fieldId: FIELD_ID,
            mutation: { kind }, expectedRevision: { kind: 'account-secret', value: 5 } }))
            .resolves.toMatchObject({ status: 'ready', snapshot: { secretStates: { [FIELD_ID]: 'missing' } } });
        expect(deleted).toEqual(Array.from({ length: deletions }, () => ref));
    });

    it('binds and explicitly unbinds an existing SavedSecret without projecting its value or identity', async () => {
        let snapshot: AccountPluginSecretSettingsSnapshot = {
            revision: 5,
            settings: existingSavedSecretSettings(),
        };
        const writeOnce = vi.fn<AccountPluginSecretSettingsBoundary['writeOnce']>(async (input) => {
            expect(input.target).toEqual(TARGET);
            expect(input.expectedRevision).toBe(snapshot.revision);
            snapshot = {
                revision: snapshot.revision + 1,
                settings: input.mutate(snapshot.settings),
            };
            return { status: 'applied', revision: snapshot.revision, snapshot };
        });
        const adapter = createAccountPluginSecretSettingsAdapter({
            readSnapshot: () => snapshot,
            writeOnce,
        }, {
            createId: () => 'unused-replacement-secret',
            now: () => 10,
        });

        const bound = await adapter.write({
            pluginId: PLUGIN_ID,
            scope: { kind: 'account' },
            target: TARGET,
            fields: FIELDS,
            fieldId: FIELD_ID,
            // The host picker supplies this opaque one-shot intent; the
            // adapter must never add the selected identity to its snapshot.
            mutation: { kind: 'bind', savedSecretId: 'saved-secret-owned-by-user' },
            expectedRevision: { kind: 'account-secret', value: 5 },
        });

        expect(bound).toEqual({
            status: 'ready',
            snapshot: {
                scope: { kind: 'account' },
                target: TARGET,
                revision: { kind: 'account-secret', value: 6 },
                values: {},
                secretStates: { [FIELD_ID]: 'configured' },
            },
        });
        expect(JSON.stringify(bound)).not.toContain('saved-secret-owned-by-user');
        expect(JSON.stringify(bound)).not.toContain('existing-token-must-not-reach-renderer');
        expect(resolveAccountSettingsPluginSecret(snapshot.settings, {
            pluginId: PLUGIN_ID,
            localId: FIELD_ID,
        })).toMatchObject({
            binding: {
                savedSecretId: 'saved-secret-owned-by-user',
                createdForBinding: false,
            },
        });

        const unbound = await adapter.write({
            pluginId: PLUGIN_ID,
            scope: { kind: 'account' },
            target: TARGET,
            fields: FIELDS,
            fieldId: FIELD_ID,
            mutation: { kind: 'unbind' },
            expectedRevision: { kind: 'account-secret', value: 6 },
        });

        expect(unbound).toEqual({
            status: 'ready',
            snapshot: {
                scope: { kind: 'account' },
                target: TARGET,
                revision: { kind: 'account-secret', value: 7 },
                values: {},
                secretStates: { [FIELD_ID]: 'missing' },
            },
        });
        expect(JSON.stringify(unbound)).not.toContain('saved-secret-owned-by-user');
        expect(JSON.stringify(unbound)).not.toContain('existing-token-must-not-reach-renderer');
        expect(resolveAccountSettingsPluginSecret(snapshot.settings, {
            pluginId: PLUGIN_ID,
            localId: FIELD_ID,
        })).toBeNull();
        expect((snapshot.settings.secrets as readonly { id: string }[]).map(({ id }) => id))
            .toEqual(['saved-secret-owned-by-user']);
        expect(writeOnce).toHaveBeenCalledTimes(2);
    });

    it('replaces a declared Account secret after an unrelated Settings advance and clears it without projecting its value', async () => {
        let snapshot: AccountPluginSecretSettingsSnapshot = {
            revision: 5,
            settings: initialSettings(),
        };
        const writeOnce = vi.fn<AccountPluginSecretSettingsBoundary['writeOnce']>(async (input) => {
            expect(input.target).toEqual(TARGET);
            expect(input.expectedRevision).toBe(snapshot.revision);
            snapshot = {
                revision: snapshot.revision + 1,
                settings: input.mutate(snapshot.settings),
            };
            return { status: 'applied', revision: snapshot.revision, snapshot };
        });
        const boundary: AccountPluginSecretSettingsBoundary = {
            readSnapshot: ({ target }) => target.serverIdentityId === TARGET.serverIdentityId ? snapshot : null,
            writeOnce,
        };
        const adapter = createAccountPluginSecretSettingsAdapter(boundary, {
            createId: () => 'replacement-secret',
            now: () => 10,
        });

        const read = await adapter.read({
            pluginId: PLUGIN_ID,
            scope: { kind: 'account' },
            target: TARGET,
            fields: FIELDS,
        });
        expect(read).toEqual({
            status: 'ready',
            snapshot: {
                scope: { kind: 'account' },
                target: TARGET,
                revision: { kind: 'account-secret', value: 5 },
                values: {},
                secretStates: { [FIELD_ID]: 'configured' },
            },
        });
        expect(JSON.stringify(read)).not.toContain('old-token-must-not-reach-renderer');
        snapshot = { revision: 6, settings: { ...snapshot.settings, showLineNumbers: true } };

        const replaced = await adapter.write({
            pluginId: PLUGIN_ID,
            scope: { kind: 'account' },
            target: TARGET,
            fields: FIELDS,
            fieldId: FIELD_ID,
            mutation: { kind: 'set', value: 'new-token-must-not-reach-renderer' },
            expectedRevision: { kind: 'account-secret', value: 5 },
        });
        expect(replaced).toEqual({
            status: 'ready',
            snapshot: {
                scope: { kind: 'account' },
                target: TARGET,
                revision: { kind: 'account-secret', value: 7 },
                values: {},
                secretStates: { [FIELD_ID]: 'configured' },
            },
        });
        expect(JSON.stringify(replaced)).not.toContain('new-token-must-not-reach-renderer');
        expect(resolveAccountSettingsPluginSecretBinding(snapshot.settings, {
            pluginId: PLUGIN_ID,
            localId: FIELD_ID,
        })).toMatchObject({
            savedSecretId: formatSharedSavedSecretRefV1('replacement-secret'), createdForBinding: true,
        });
        expect(snapshot.settings.secrets).toEqual([]);

        const cleared = await adapter.write({
            pluginId: PLUGIN_ID,
            scope: { kind: 'account' },
            target: TARGET,
            fields: FIELDS,
            fieldId: FIELD_ID,
            mutation: { kind: 'delete' },
            expectedRevision: { kind: 'account-secret', value: 7 },
        });
        expect(cleared).toEqual({
            status: 'ready',
            snapshot: {
                scope: { kind: 'account' },
                target: TARGET,
                revision: { kind: 'account-secret', value: 8 },
                values: {},
                secretStates: { [FIELD_ID]: 'missing' },
            },
        });
        expect(resolveAccountSettingsPluginSecret(snapshot.settings, {
            pluginId: PLUGIN_ID,
            localId: FIELD_ID,
        })).toBeNull();
        expect(writeOnce).toHaveBeenCalledTimes(2);
    });

    it.each(['replace', 'delete', 'conflict'] as const)('reports the %s settlement and incomplete resource cleanup separately', async kind => {
        const originalRef = formatSharedSavedSecretRefV1('original-resource');
        const replacementRef = formatSharedSavedSecretRefV1('replacement-resource');
        const target = { pluginId: PLUGIN_ID, localId: FIELD_ID };
        const before = applyAccountSettingsSavedSecretMutation({}, {
            kind: 'replacePluginSecret', target, secretId: originalRef, expectedSecretId: null, expectedSecretUpdatedAt: null,
        }).settings;
        let snapshot: AccountPluginSecretSettingsSnapshot = { revision: 5, settings: before };
        const deleteResource = vi.fn(async (_reference: string) => { throw new Error('resource deletion failed'); });
        const adapter = createAdapter({
            readSnapshot: () => snapshot,
            createResource: async () => replacementRef,
            deleteResource,
            async writeOnce(input) {
                if (kind === 'conflict') return { status: 'conflict', snapshot };
                snapshot = { revision: 6, settings: input.mutate(snapshot.settings) };
                return { status: 'applied', revision: snapshot.revision, snapshot };
            },
        });

        const result = await adapter.write({
            pluginId: PLUGIN_ID, scope: { kind: 'account' }, target: TARGET, fields: FIELDS, fieldId: FIELD_ID,
            mutation: kind === 'delete' ? { kind: 'delete' } : { kind: 'set', value: '' },
            expectedRevision: { kind: 'account-secret', value: 5 },
        });
        expect(result).toMatchObject({
            status: kind === 'conflict' ? 'conflict' : 'ready',
            cleanup: 'incomplete',
            snapshot: {
                revision: { value: kind === 'conflict' ? 5 : 6 },
                values: {},
                secretStates: { [FIELD_ID]: kind === 'delete' ? 'missing' : 'configured' },
            },
        });
        expect(resolveAccountSettingsPluginSecretBinding(snapshot.settings, target)?.savedSecretId)
            .toBe(kind === 'conflict' ? originalRef : kind === 'delete' ? undefined : replacementRef);
        expect(deleteResource).toHaveBeenCalledExactlyOnceWith(kind === 'conflict' ? replacementRef : originalRef);
    });

    it('surfaces a rejected Account Settings CAS as conflict without replaying the secret mutation', async () => {
        const snapshot: AccountPluginSecretSettingsSnapshot = {
            revision: 6,
            settings: initialSettings(),
        };
        const writeOnce = vi.fn<AccountPluginSecretSettingsBoundary['writeOnce']>(async () => ({
            status: 'conflict',
            snapshot,
        }));
        const adapter = createAccountPluginSecretSettingsAdapter({
            readSnapshot: () => ({ revision: 5, settings: initialSettings() }),
            writeOnce,
        }, {
            createId: () => 'replacement-secret',
            now: () => 10,
        });

        await expect(adapter.write({
            pluginId: PLUGIN_ID,
            scope: { kind: 'account' },
            target: TARGET,
            fields: FIELDS,
            fieldId: FIELD_ID,
            mutation: { kind: 'set', value: 'new-token-must-not-reach-renderer' },
            expectedRevision: { kind: 'account-secret', value: 5 },
        })).resolves.toEqual({
            status: 'conflict',
            snapshot: {
                scope: { kind: 'account' },
                target: TARGET,
                revision: { kind: 'account-secret', value: 6 },
                values: {},
                secretStates: { [FIELD_ID]: 'configured' },
            },
        });
        expect(writeOnce).toHaveBeenCalledTimes(1);
    });

    it('keeps explicit Account secret delete and unbind outcomes unknown after the owner-safe readback', async () => {
        const boundExistingSavedSecretSettings = applyAccountSettingsSavedSecretMutation(
            existingSavedSecretSettings(),
            {
                kind: 'bindPluginSecret',
                target: { pluginId: PLUGIN_ID, localId: FIELD_ID },
                expectedSecretId: null,
                expectedSecretUpdatedAt: null,
                secretId: 'saved-secret-owned-by-user',
            },
        ).settings as Record<string, unknown>;

        for (const input of [
            { mutation: { kind: 'delete' as const }, settings: initialSettings() },
            { mutation: { kind: 'unbind' as const }, settings: boundExistingSavedSecretSettings },
        ]) {
            let snapshot: AccountPluginSecretSettingsSnapshot = {
                revision: 5,
                settings: input.settings,
            };
            const writeOnce = vi.fn<AccountPluginSecretSettingsBoundary['writeOnce']>(async (write) => {
                snapshot = {
                    revision: snapshot.revision + 1,
                    settings: write.mutate(snapshot.settings),
                };
                // The Account Settings owner performed its one safe readback,
                // but cannot attribute this current state to the request.
                return { status: 'outcomeUnknown', snapshot };
            });
            const adapter = createAccountPluginSecretSettingsAdapter({
                readSnapshot: () => snapshot,
                writeOnce,
            }, {
                createId: () => 'replacement-secret',
                now: () => 10,
            });

            await expect(adapter.write({
                pluginId: PLUGIN_ID,
                scope: { kind: 'account' },
                target: TARGET,
                fields: FIELDS,
                fieldId: FIELD_ID,
                mutation: input.mutation,
                expectedRevision: { kind: 'account-secret', value: 5 },
            })).resolves.toEqual({
                status: 'outcomeUnknown',
                snapshot: {
                    scope: { kind: 'account' },
                    target: TARGET,
                    revision: { kind: 'account-secret', value: 6 },
                    values: {},
                    secretStates: { [FIELD_ID]: 'missing' },
                },
            });
            expect(writeOnce).toHaveBeenCalledOnce();
        }
    });

    it('erases one plugin through the captured whole-Settings CAS and treats a retry as a completed no-op', async () => {
        let snapshot: AccountPluginSecretSettingsSnapshot = {
            revision: 5,
            settings: initialSettings(),
        };
        const writeOnce = vi.fn<AccountPluginSecretSettingsBoundary['writeOnce']>(async (input) => {
            expect(input.target).toEqual(TARGET);
            expect(input.expectedRevision).toBe(5);
            snapshot = {
                revision: snapshot.revision + 1,
                settings: input.mutate(snapshot.settings),
            };
            return { status: 'applied', revision: snapshot.revision, snapshot };
        });
        const boundary: AccountPluginSecretSettingsBoundary = {
            readSnapshot: () => snapshot,
            writeOnce,
        };

        const erased = await eraseAccountPluginSecretSettingsBindings({
            boundary,
            target: TARGET,
            pluginId: PLUGIN_ID,
        });

        expect(erased).toEqual({ status: 'completed', changed: true });
        expect(JSON.stringify(erased)).not.toContain('old-token-must-not-reach-renderer');
        expect(resolveAccountSettingsPluginSecret(snapshot.settings, {
            pluginId: PLUGIN_ID,
            localId: FIELD_ID,
        })).toBeNull();
        expect(writeOnce).toHaveBeenCalledTimes(1);

        await expect(eraseAccountPluginSecretSettingsBindings({
            boundary,
            target: TARGET,
            pluginId: PLUGIN_ID,
        })).resolves.toEqual({ status: 'completed', changed: false });
        expect(writeOnce).toHaveBeenCalledTimes(1);
    });

    it('returns the one-shot CAS outcome without retrying conflicts or unavailable writes', async () => {
        const snapshot: AccountPluginSecretSettingsSnapshot = {
            revision: 5,
            settings: initialSettings(),
        };
        const conflict = vi.fn<AccountPluginSecretSettingsBoundary['writeOnce']>(async () => ({
            status: 'conflict',
            snapshot,
        }));

        await expect(eraseAccountPluginSecretSettingsBindings({
            boundary: { readSnapshot: () => snapshot, writeOnce: conflict },
            target: TARGET,
            pluginId: PLUGIN_ID,
        })).resolves.toEqual({ status: 'conflict' });
        expect(conflict).toHaveBeenCalledTimes(1);

        const unavailable = vi.fn<AccountPluginSecretSettingsBoundary['writeOnce']>(async () => ({
            status: 'unavailable',
        }));
        await expect(eraseAccountPluginSecretSettingsBindings({
            boundary: { readSnapshot: () => snapshot, writeOnce: unavailable },
            target: TARGET,
            pluginId: PLUGIN_ID,
        })).resolves.toEqual({ status: 'unavailable' });
        expect(unavailable).toHaveBeenCalledTimes(1);
    });
});
