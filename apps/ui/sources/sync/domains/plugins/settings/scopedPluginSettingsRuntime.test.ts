import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { PluginSettingsContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/settings';
import { applyAccountSettingsSavedSecretMutation } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { settingsParse } from '@/sync/domains/settings/settings';
import { act } from 'react-test-renderer';
import { renderHook, standardCleanup } from '@/dev/testkit';

const runtime = vi.hoisted(() => ({
    token: 'token-a',
    serverFetch: vi.fn(),
    daemonSettingsWatch: vi.fn(),
}));

vi.mock('@/platform/cryptoRandom', () => ({
    getRandomBytes: (length: number) => new Uint8Array(length),
}));

vi.mock('@/platform/randomUUID', () => ({ randomUUID: () => 'test-id' }));

vi.mock('@/sync/http/client', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/http/client')>();
    return {
        ...original,
        serverFetch: (path: string, ...args: Parameters<typeof original.serverFetch> extends [unknown, ...infer Rest] ? Rest : never) => (
            path === '/v1/account/encryption/currentness' || path.startsWith('/v1/account/plugin-settings/')
                ? runtime.serverFetch(path, ...args)
                : original.serverFetch(path, ...args)
        ),
    };
});

vi.mock('@/sync/ops/machineContributionRegistryProjection', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/ops/machineContributionRegistryProjection')>()),
    machinePluginSecretDelete: vi.fn(),
    machinePluginSecretSet: vi.fn(),
    machinePluginSecretStatus: vi.fn(),
    machinePluginSettingsGet: vi.fn(),
    machinePluginSettingsSet: vi.fn(),
    watchMachinePluginSettingsChanges: runtime.daemonSettingsWatch,
}));

installDisconnectedServerSocketBoundary();
const { scopedPluginSettingsStorageAdapterForTests: scopedPluginSettingsAdapter, scopedPluginAccountSecretSettingsAdapter } = await import('./scopedPluginSettingsRuntime');
const { storage } = await import('@/sync/domains/state/storage');
const { useScopedPluginSettingsProjection } = await import('./scopedPluginSettingsProjection');
const { projectAccountDeclaredPluginSettingsGroups } = await import('./accountDeclaredPluginSettings');
const { executeScopedPluginSettingsAdministrationAction } = await import('@/sync/ops/actions/pluginSettingsAdministrationAction');
const { watchActiveScopedPluginSettingsChanges } = await import('./scopedPluginSettingsChangeWatch');
const tokenA = createAccountTokenForTests('account-a');
const tokenB = createAccountTokenForTests('account-b');
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;

const ACCOUNT_TARGET = Object.freeze({
    kind: 'account' as const,
    serverIdentityId: 'srv_plugin_settings_runtime',
});

const DAEMON_TARGET = Object.freeze({
    kind: 'daemon' as const,
    serverIdentityId: 'srv_plugin_settings_runtime',
    machineId: 'machine-a',
    serverId: 'server-a',
});

const ACCOUNT_FIELDS = Object.freeze([{ key: 'endpoint', redacted: false }]);

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((accept) => { resolve = accept; });
    return { promise, resolve };
}

function jsonResponse(body: () => Promise<unknown>, status = 200) {
    return Object.freeze({ ok: status >= 200 && status < 300, status, json: body });
}

beforeEach(async () => {
    runtime.token = tokenA;
    runtime.serverFetch.mockResolvedValue(Response.json(createPlainAccountEncryptionCurrentnessFixture()));
    connection = await restoreServerAccountForTest({
        serverUrl: 'https://server-a.example.test',
        serverIdentityId: ACCOUNT_TARGET.serverIdentityId,
        credentials: { get token() { return runtime.token; } },
        request: async (url) => new URL(String(url)).pathname === '/v1/account/encryption'
            ? Response.json({ mode: 'plain', updatedAt: 1 }) : null,
    });
    runtime.serverFetch.mockReset();
    runtime.daemonSettingsWatch.mockReset();
});

afterEach(async () => {
    await connection?.dispose();
    connection = null;
});

it('keeps mounted media readiness quiet on an unrelated Settings update and observes key withdrawal', async () => {
    const { KLIPY_PLUGIN_ID } = await import('@/components/plugins/mediaSources/resolvePluginMediaSources');
    const { usePluginMediaSourceReadiness } = await import('@/components/plugins/mediaSources/usePluginMediaSourceReadiness');
    const { deleteServerFeaturesSnapshot, primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
    const { PluginMediaSourceContributionV1Schema, pluginMediaSourcePresentationId } = await import('@happier-dev/protocol/plugins/contributions/media-source');
    const { publishAcknowledgedScopedPluginSettingsChange } = await import('./scopedPluginSettingsChangeWatch');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the restored Account lifetime');
    const { serverId } = lifetime.scope;
    const id = pluginMediaSourcePresentationId(KLIPY_PLUGIN_ID, 'media');
    const sources = { [id]: { id, pluginId: KLIPY_PLUGIN_ID, contributionKind: 'mediaSource',
        mediaSource: PluginMediaSourceContributionV1Schema.parse({ id: 'media', kinds: ['gif'], search: 'search', acquire: 'acquire' }) } } as const;
    const host = { accountLifetime: lifetime, readProjection: () => null };
    let revision = 1;
    let appKey = 'fixture-key';
    let reads = 0;
    runtime.serverFetch.mockImplementation(async (path: string) => {
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path !== `/v1/account/plugin-settings/${KLIPY_PLUGIN_ID}`) throw new Error(`Unexpected request: ${path}`);
        reads++;
        return Response.json({ status: 'present', revision, content: { t: 'plain', v: { v: 1,
            values: { 'app-key': appKey, anotherField: revision } } } });
    });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {
        happierCloud: { builtInContentServices: { enabled: true } },
    } }) } });
    let renders = 0;
    const hook = await renderHook(() => {
        renders++;
        return usePluginMediaSourceReadiness(host, sources);
    });
    const notify = () => publishAcknowledgedScopedPluginSettingsChange({ pluginId: KLIPY_PLUGIN_ID, target: ACCOUNT_TARGET, lifetime });
    try {
        const mounted = hook.getCurrent();
        expect(mounted.readKlipyConfigured?.()).toBe(true);
        const baseline = renders;
        const initialReads = reads;
        revision++;
        await act(async () => { notify(); });
        expect(reads).toBe(initialReads + 1);
        expect.soft(renders).toBe(baseline);
        expect(hook.getCurrent()).toBe(mounted);

        appKey = '';
        revision++;
        await act(async () => { notify(); });
        expect(reads).toBe(initialReads + 2);
        expect(hook.getCurrent()).not.toBe(mounted);
        expect(mounted.readKlipyConfigured?.()).toBe(false);
    } finally {
        await hook.unmount();
        deleteServerFeaturesSnapshot({ serverId });
    }
});

describe('scopedPluginSettingsAdapter Account currentness', () => {
    it('reads an Account plugin binding without visiting unrelated preferences', async () => {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the mounted Account');
        const { settings, settingsScope, settingsVersion } = storage.getState();
        const target = { pluginId: 'acme.settings', localId: 'token' };
        const boundSettings = settingsParse(applyAccountSettingsSavedSecretMutation(settings, {
            kind: 'bindPluginSecret', target, secretId: formatSharedSavedSecretRefV1('plugin-token-resource'),
            expectedSecretId: null, expectedSecretUpdatedAt: null,
        }).settings);
        let unrelatedReads = 0;
        storage.setState({
            settings: {
                ...boundSettings,
                get showLineNumbers() {
                    unrelatedReads++;
                    return settings.showLineNumbers;
                },
            },
            settingsScope: lifetime.scope,
            settingsVersion: 6,
        });
        unrelatedReads = 0;
        try {
            await expect(scopedPluginAccountSecretSettingsAdapter.read({
                pluginId: target.pluginId, scope: { kind: 'account' }, target: ACCOUNT_TARGET,
                fields: [{ key: target.localId, redacted: true }],
            })).resolves.toMatchObject({
                status: 'ready',
                snapshot: { revision: { kind: 'account-secret', value: 6 }, secretStates: { token: 'configured' } },
            });
            expect(unrelatedReads).toBe(0);
        } finally {
            storage.setState({ settings, settingsScope, settingsVersion });
        }
    });

    it('only invalidates the mounted Account secret reader for Saved Secret or binding changes', () => {
        const scope = { kind: 'account' as const };
        const onInvalidated = vi.fn();
        const watch = scopedPluginAccountSecretSettingsAdapter.watch?.({
            pluginId: 'acme.settings', scope, target: ACCOUNT_TARGET, onInvalidated,
        });
        try {
            const state = storage.getState();
            const { settings } = state;
            const settingsVersion = state.settingsVersion ?? 0;
            state.applySettings({ ...settings, showLineNumbers: !settings.showLineNumbers }, settingsVersion + 1);
            expect(onInvalidated).not.toHaveBeenCalled();
            expect(runtime.serverFetch).not.toHaveBeenCalled();

            const target = { pluginId: 'acme.settings', localId: 'token' };
            const current = storage.getState();
            const boundSettings = settingsParse(applyAccountSettingsSavedSecretMutation(current.settings, {
                kind: 'bindPluginSecret', target, secretId: formatSharedSavedSecretRefV1('saved-secret'),
                expectedSecretId: null, expectedSecretUpdatedAt: null,
            }).settings);
            current.applySettings(boundSettings, settingsVersion + 2);
            expect(onInvalidated).toHaveBeenCalledTimes(1);

            const bound = storage.getState();
            bound.applySettings({ ...bound.settings, secrets: [{
                id: 'saved-secret', name: 'Plugin token', kind: 'other',
                encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'enc-v1', c: 'YQ' } }, createdAt: 1, updatedAt: 1,
            }] }, settingsVersion + 3);
            expect(onInvalidated).toHaveBeenCalledTimes(2);
            expect(runtime.serverFetch).not.toHaveBeenCalled();
        } finally {
            watch?.dispose();
        }
    });

    it('refreshes a mounted Account secret on a remote unlink while ignoring unrelated Settings', async () => {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the mounted Account');
        const target = { pluginId: 'acme.settings', localId: 'token' };
        const reference = formatSharedSavedSecretRefV1('bound-resource');
        const before = storage.getState();
        const version = before.settingsVersion ?? 0;
        const boundSettings = settingsParse(applyAccountSettingsSavedSecretMutation(before.settings, {
            kind: 'bindPluginSecret', target, secretId: reference, expectedSecretId: null, expectedSecretUpdatedAt: null,
        }).settings);
        before.applySettings(boundSettings, version + 1);
        const fields = [{ key: target.localId, redacted: true }];
        const hook = await renderHook(() => useScopedPluginSettingsProjection({
            adapter: scopedPluginAccountSecretSettingsAdapter,
            pluginId: target.pluginId, scope: { kind: 'account' }, target: ACCOUNT_TARGET,
            perActiveServerIdentityId: null, fields, enabled: true, accountLifetime,
        }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().state.secretStates.token).toBe('configured'));
            const initial = hook.getCurrent().state;
            await act(async () => {
                const state = storage.getState();
                state.applySettings({ ...state.settings, showLineNumbers: !state.settings.showLineNumbers }, version + 2);
            });
            expect(hook.getCurrent().state).toBe(initial);

            await act(async () => {
                const state = storage.getState();
                state.applySettings(settingsParse(applyAccountSettingsSavedSecretMutation(state.settings, {
                    kind: 'unbindPluginSecret', target, expectedSecretId: reference, expectedSecretUpdatedAt: null,
                }).settings), version + 3);
            });
            await vi.waitFor(() => expect(hook.getCurrent().state.secretStates.token).toBe('missing'));
        } finally {
            await hook.unmount();
        }
    });

    it.each(['updated', 'conflict'] as const)('refreshes only the mounted plugin projection after a public Action receives %s', async status => {
        let revision = 4;
        let values: Readonly<Record<string, unknown>> = { endpoint: 'before' };
        const reads: string[] = [];
        runtime.serverFetch.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path === '/v1/account/encryption/currentness') return jsonResponse(async () => createPlainAccountEncryptionCurrentnessFixture());
            if (init?.method === 'GET') {
                reads.push(path);
                return jsonResponse(async () => ({ status: 'present', revision,
                    content: { t: 'plain', v: { v: 1, values: path.endsWith('/acme.settings') ? values : { endpoint: 'unrelated' } } } }));
            }
            if (path === '/v1/account/plugin-settings/acme.settings' && init?.method === 'POST') {
                revision += 1;
                values = { endpoint: status === 'updated' ? 'after' : 'concurrent-winner' };
                return jsonResponse(async () => ({ status, revision }));
            }
            throw new Error(`Unexpected Account Settings request: ${path}`);
        });
        const scope = { kind: 'account' as const };
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        const groups = projectAccountDeclaredPluginSettingsGroups({ pluginId: 'acme.settings', declaration: { id: 'acme.settings',
            contributes: { settings: [PluginSettingsContributionV2Schema.parse({ id: 'preferences', title: 'Preferences', scope: 'account',
                target: { kind: 'plugin' }, fields: [{ id: 'endpoint', title: 'Endpoint', schema: { type: 'string' } }] })] } } });
        const hook = await renderHook(() => ({
            selected: useScopedPluginSettingsProjection({ pluginId: 'acme.settings', scope, target: ACCOUNT_TARGET,
                perActiveServerIdentityId: null, accountLifetime, fields: ACCOUNT_FIELDS, enabled: true, adapter: scopedPluginSettingsAdapter }),
            unrelated: useScopedPluginSettingsProjection({ pluginId: 'acme.other', scope, target: ACCOUNT_TARGET,
                perActiveServerIdentityId: null, accountLifetime, fields: ACCOUNT_FIELDS, enabled: true, adapter: scopedPluginSettingsAdapter }),
        }));
        try {
            expect(hook.getCurrent().selected.state.values).toEqual({ endpoint: 'before' });
            const unrelated = hook.getCurrent().unrelated.state;
            const unrelatedReads = reads.filter(path => path.endsWith('/acme.other')).length;
            await act(async () => {
                const result = await executeScopedPluginSettingsAdministrationAction({ actionId: 'plugins.settings.set',
                    input: { pluginId: 'acme.settings', scope, target: { kind: 'account' }, localId: 'endpoint', value: 'after' }, context: { surface: 'ui' },
                    target: ACCOUNT_TARGET, groups, adapter: scopedPluginSettingsAdapter, secretAdapter: scopedPluginSettingsAdapter,
                    assertCurrent() {} });
                expect(result, JSON.stringify(result)).toMatchObject(status === 'updated' ? { ok: true }
                    : { ok: false, errorCode: 'plugin_settings_revision_conflict' });
            });
            expect(values).toEqual({ endpoint: status === 'updated' ? 'after' : 'concurrent-winner' });
            expect(hook.getCurrent().selected.state.values).toEqual({ endpoint: status === 'updated' ? 'after' : 'concurrent-winner' });
            expect(hook.getCurrent().unrelated.state).toBe(unrelated);
            expect(reads.filter(path => path.endsWith('/acme.other'))).toHaveLength(unrelatedReads);
        } finally { standardCleanup(); }
    });

    it('rechecks the captured Settings intent after the final encryption-mode read before issuing a write', async () => {
        let intentCurrent = true;
        let recordRead = false;
        const entered = deferred<void>();
        const released = deferred<void>();
        const writes: unknown[] = [];
        runtime.serverFetch.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path === '/v1/account/encryption/currentness') {
                if (recordRead) { entered.resolve(); await released.promise; }
                return jsonResponse(async () => createPlainAccountEncryptionCurrentnessFixture());
            }
            if (init?.method === 'POST') {
                writes.push(init.body);
                return jsonResponse(async () => ({ status: 'updated', revision: 5 }));
            }
            recordRead = true;
            return jsonResponse(async () => ({ status: 'present', revision: 4,
                content: { t: 'plain', v: { v: 1, values: { endpoint: 'old' } } } }));
        });
        const pending = scopedPluginSettingsAdapter.write({ pluginId: 'acme.settings', scope: { kind: 'account' }, target: ACCOUNT_TARGET,
            fields: ACCOUNT_FIELDS, fieldId: 'endpoint', mutation: { kind: 'set', value: 'new' },
            expectedRevision: { kind: 'account', value: 4 }, isCurrent: () => intentCurrent });
        await entered.promise;
        intentCurrent = false;
        released.resolve();
        expect(await pending).toEqual({ status: 'unavailable', reason: 'transport' });
        expect(writes).toEqual([]);
    });
    it('never retargets an Account A read-modify-write to Account B', async () => {
        const writes: string[] = [];
        runtime.serverFetch.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path === '/v1/account/encryption/currentness') return jsonResponse(async () => createPlainAccountEncryptionCurrentnessFixture());
            if (init?.method === 'POST') {
                writes.push(String((init.headers as Record<string, string>).Authorization));
                return jsonResponse(async () => ({ status: 'updated', revision: 5 }));
            }
            return jsonResponse(async () => ({
                status: 'present', revision: 4,
                content: { t: 'plain', v: { v: 1, values: { retained: 'Account A private value' } } },
            }));
        });
        const mutation = {
            kind: 'set' as const,
            get value() {
                runtime.token = tokenB;
                return 'new endpoint';
            },
        };
        await expect(scopedPluginSettingsAdapter.write({
            pluginId: 'acme.settings', scope: { kind: 'account' }, target: ACCOUNT_TARGET,
            fields: ACCOUNT_FIELDS, fieldId: 'endpoint', mutation,
            expectedRevision: { kind: 'account', value: 4 },
        })).resolves.toEqual({ status: 'unavailable', reason: 'transport' });
        expect(writes).toEqual([]);
    });

    it.each(['conflict', 'lost'] as const)('preserves %s settlement after Account retirement without another Account readback', async (settlement) => {
        const readTokens: string[] = [];
        runtime.serverFetch.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path === '/v1/account/encryption/currentness') return jsonResponse(async () => createPlainAccountEncryptionCurrentnessFixture());
            if (init?.method === 'POST') {
                runtime.token = tokenB;
                if (settlement === 'lost') throw new Error('Response lost after dispatch');
                return jsonResponse(async () => ({ status: 'conflict', revision: 5 }));
            }
            readTokens.push(String((init?.headers as Record<string, string>).Authorization));
            return jsonResponse(async () => ({ status: 'absent' }));
        });
        await expect(scopedPluginSettingsAdapter.write({
            pluginId: 'acme.settings', scope: { kind: 'account' }, target: ACCOUNT_TARGET,
            fields: ACCOUNT_FIELDS, fieldId: 'endpoint', mutation: { kind: 'set', value: 'new endpoint' },
            expectedRevision: { kind: 'account', value: 'absent' },
        })).resolves.toEqual({ status: settlement === 'lost' ? 'outcomeUnknown' : 'conflict' });
        expect(readTokens).toEqual([`Bearer ${tokenA}`]);
    });

    it('binds an exact daemon Settings record to the machine invalidation transport', () => {
        const onInvalidated = vi.fn();
        const dispose = vi.fn();
        runtime.daemonSettingsWatch.mockImplementation((machineId: string, input: { onInvalidated(): void }) => {
            input.onInvalidated();
            return { dispose };
        });

        const watch = scopedPluginSettingsAdapter.watch?.({
            pluginId: 'acme.settings',
            scope: { kind: 'daemon' },
            target: DAEMON_TARGET,
            onInvalidated,
        });

        expect(runtime.daemonSettingsWatch).toHaveBeenCalledWith('machine-a', {
            serverId: 'server-a',
            serverIdentityId: 'srv_plugin_settings_runtime',
            pluginId: 'acme.settings',
            onInvalidated,
        });
        expect(onInvalidated).toHaveBeenCalledTimes(1);
        watch?.dispose();
        expect(dispose).toHaveBeenCalledTimes(1);
    });

    it('classifies a lost Account record acknowledgement at the transport owner and returns one safe readback without replay', async () => {
        let record: unknown = {
            status: 'present',
            revision: 4,
            content: { t: 'plain', v: { v: 1, values: { endpoint: 'https://before.example.test' } } },
        };
        runtime.serverFetch.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path === '/v1/account/encryption/currentness') {
                return jsonResponse(async () => createPlainAccountEncryptionCurrentnessFixture());
            }
            if (path === '/v1/account/plugin-settings/acme.settings' && init?.method === 'GET') {
                return jsonResponse(async () => record);
            }
            if (path === '/v1/account/plugin-settings/acme.settings' && init?.method === 'POST') {
                record = {
                    status: 'present',
                    revision: 5,
                    content: {
                        t: 'plain',
                        v: { v: 1, values: { endpoint: 'https://possibly-applied.example.test' } },
                    },
                };
                throw new Error('response lost after Account record commit');
            }
            throw new Error(`Unexpected Account Settings request: ${path}`);
        });

        await expect(scopedPluginSettingsAdapter.write({
            pluginId: 'acme.settings',
            scope: { kind: 'account' },
            target: ACCOUNT_TARGET,
            fields: ACCOUNT_FIELDS,
            fieldId: 'endpoint',
            mutation: { kind: 'set', value: 'https://possibly-applied.example.test' },
            expectedRevision: { kind: 'account', value: 4 },
        })).resolves.toEqual({
            status: 'outcomeUnknown',
            snapshot: {
                scope: { kind: 'account' },
                target: ACCOUNT_TARGET,
                revision: { kind: 'account', value: 5 },
                values: { endpoint: 'https://possibly-applied.example.test' },
            },
        });
        expect(runtime.serverFetch.mock.calls.filter(([path, init]) => (
            path === '/v1/account/plugin-settings/acme.settings' && init?.method === 'POST'
        ))).toHaveLength(1);
        expect(runtime.serverFetch.mock.calls.filter(([path, init]) => (
            path === '/v1/account/plugin-settings/acme.settings' && init?.method === 'GET'
        ))).toHaveLength(2);
    });

    it('fails closed when an Account record becomes stale while its JSON body is decoding', async () => {
        const delayedRecord = deferred<unknown>();
        runtime.serverFetch.mockImplementation(async (path: string) => path === '/v1/account/encryption/currentness'
            ? jsonResponse(async () => createPlainAccountEncryptionCurrentnessFixture())
            : jsonResponse(() => delayedRecord.promise));

        const read = scopedPluginSettingsAdapter.read({
            pluginId: 'acme.settings',
            scope: { kind: 'account' },
            target: ACCOUNT_TARGET,
            fields: ACCOUNT_FIELDS,
        });
        await vi.waitFor(() => expect(runtime.serverFetch).toHaveBeenCalledWith(
            '/v1/account/plugin-settings/acme.settings', expect.objectContaining({ method: 'GET' }), expect.anything(),
        ));

        retireActiveServerAccountScopeLifetime();
        delayedRecord.resolve({
            status: 'present',
            revision: 4,
            content: { t: 'plain', v: { v: 1, values: { endpoint: 'account-a-value' } } },
        });

        await expect(read).resolves.toEqual({ status: 'unavailable', reason: 'transport' });
    });

    it('preserves content-free settlement after the Account lifetime becomes stale during mutation JSON decoding', async () => {
        const delayedMutation = deferred<unknown>();
        runtime.serverFetch.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path === '/v1/account/encryption/currentness') {
                return jsonResponse(async () => createPlainAccountEncryptionCurrentnessFixture());
            }
            return init?.method === 'POST'
                ? jsonResponse(() => delayedMutation.promise)
                : jsonResponse(async () => ({ status: 'absent' }));
        });

        const write = scopedPluginSettingsAdapter.write({
            pluginId: 'acme.settings',
            scope: { kind: 'account' },
            target: ACCOUNT_TARGET,
            fields: ACCOUNT_FIELDS,
            fieldId: 'endpoint',
            mutation: { kind: 'set', value: 'account-a-value' },
            expectedRevision: { kind: 'account', value: 'absent' },
        });
        await vi.waitFor(() => expect(runtime.serverFetch).toHaveBeenCalledWith(
            '/v1/account/plugin-settings/acme.settings', expect.objectContaining({ method: 'POST' }), expect.anything(),
        ));

        retireActiveServerAccountScopeLifetime();
        const replacementLifetime = captureActiveServerAccountScopeLifetime();
        if (!replacementLifetime) throw new Error('Expected replacement Account lifetime');
        let invalidations = 0;
        const watch = watchActiveScopedPluginSettingsChanges({ pluginId: 'acme.settings', target: ACCOUNT_TARGET,
            lifetime: replacementLifetime, onInvalidated() { invalidations += 1; } });
        delayedMutation.resolve({ status: 'updated', revision: 1 });

        await expect(write).resolves.toEqual({ status: 'applied', revision: { kind: 'account', value: 1 } });
        expect(invalidations).toBe(0);
        watch.dispose();
    });

    it('does not accept a success-shaped mutation body from a non-success HTTP response', async () => {
        runtime.serverFetch.mockImplementation(async (path: string, init?: RequestInit) => {
            if (path === '/v1/account/encryption/currentness') {
                return jsonResponse(async () => createPlainAccountEncryptionCurrentnessFixture());
            }
            if (path === '/v1/account/plugin-settings/acme.settings' && init?.method === 'GET') {
                return jsonResponse(async () => ({ status: 'absent' }));
            }
            if (path === '/v1/account/plugin-settings/acme.settings' && init?.method === 'POST') {
                return jsonResponse(async () => ({ status: 'updated', revision: 1 }), 409);
            }
            throw new Error(`Unexpected Account Settings request: ${path}`);
        });

        await expect(scopedPluginSettingsAdapter.write({
            pluginId: 'acme.settings',
            scope: { kind: 'account' },
            target: ACCOUNT_TARGET,
            fields: ACCOUNT_FIELDS,
            fieldId: 'endpoint',
            mutation: { kind: 'set', value: 'account-a-value' },
            expectedRevision: { kind: 'account', value: 'absent' },
        })).resolves.toEqual({
            status: 'outcomeUnknown',
            snapshot: {
                scope: { kind: 'account' },
                target: ACCOUNT_TARGET,
                revision: { kind: 'account', value: 'absent' },
                values: {},
            },
        });
    });
});
