import { settleLazyImports } from '@/testkit/async/settleLazyImports';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';

import {
    openAccountScopedBlobCiphertext,
    accountSettingsParse,
    PLUGIN_ACCOUNT_SETTINGS_ACCOUNT_SCOPED_BLOB_KIND_V1,
    sealAccountScopedBlobCiphertext,
    type AccountScopedCryptoMaterial,
} from '@happier-dev/protocol';

import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import axios from '@/api/client/credentialAxios';
import { resolveActiveHomeHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createRequesterPluginSettingsSource } from '@/daemon/sessionEncryption/requesterPluginSettings';
import {
    notePluginAccountSettingsChangeFeedRunning,
    publishPluginAccountSettingsWatchInvalidation,
} from './pluginAccountSettingsChangeBroker';
import { projectRunnerDaemonPluginServiceOperationFailure } from '@/daemon/agentRuntime/runnerDaemonPluginServicesHost';
import { projectExecutionRunError, sanitizeExecutionRunError } from '@/agent/runtime/bridges/executionRun/errors';
import {
    clearActiveAccountSettingsSnapshot,
    setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import {
    createAccountSettingsBackedSettingsRecordStore,
    createPluginStorageBackedSettingsRecordStore,
    createStablePluginSettingsModel,
    parseCanonicalPluginSettingsRecord,
    type StablePluginSettingsModel,
} from '../invocation/services/settings';
import {
    createAccountPluginSettingsRecordStorage,
} from './accountPluginSettingsRecordStorage';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { deriveAccountXWingSeedV1, deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

vi.mock('@/persistence', async original => ({
    ...await original<typeof import('@/persistence')>(),
    readStoredCredentials: vi.fn(),
}));

const model = {
    identity: { pluginId: 'example.tasks', qualifiedId: 'example.tasks/settings/account' },
    scope: 'account',
    descriptors: [],
    fields: [],
} as unknown as StablePluginSettingsModel;

const plainCredentials: StoredCredentials = {
    token: 'plain-token',
    encryption: null,
};

const e2eeMaterial: AccountScopedCryptoMaterial = {
    type: 'dataKey',
    machineKey: new Uint8Array(32).fill(7),
};

const e2eePublicKey = tweetnacl.box.keyPair.fromSecretKey(e2eeMaterial.machineKey).publicKey;
const e2eeCredentials: StoredCredentials = {
    token: 'e2ee-token',
    encryption: {
        type: 'dataKey',
        publicKey: e2eePublicKey,
        machineKey: e2eeMaterial.machineKey,
    },
};

const settingsModel = createStablePluginSettingsModel({ pluginId: 'example.tasks', contribution: {
    id: 'preferences', version: 1, title: 'Preferences', target: { kind: 'plugin' }, scope: 'account',
    fields: [{ id: 'theme', title: 'Theme', schema: { type: 'string' } }],
    presentation: { sections: [], subagentSections: [] },
} });

describe('Account plugin Settings record storage', () => {
    afterEach(() => clearActiveAccountSettingsSnapshot());

    it('names the unread Account settings when the Session process cannot connect to its Home', async () => {
        const store = createAccountSettingsBackedSettingsRecordStore(createAccountPluginSettingsRecordStorage({
            readCredentials: async () => plainCredentials,
            isCurrentAccount: () => true,
            resolveBaseUrl: () => 'https://server.example',
            http: {
                get: async () => {
                    throw Object.assign(new Error('PRIVATE_REQUEST_CONTENT'), { code: 'ECONNREFUSED' });
                },
                post: vi.fn(),
            },
        }));
        const error: unknown = await store.read(settingsModel).catch((failure: unknown) => failure);
        const failure = projectRunnerDaemonPluginServiceOperationFailure(error, {
            requestId: 'snapshot-request', invocationId: 'session-invocation',
            kind: 'plugin_settings.snapshot_v1', scope: 'account',
        }, settingsModel.identity.pluginId);
        expect(failure.cause).toMatchObject({ stage: 'dispatch', code: 'ECONNREFUSED' });
        expect(failure.message).toMatch(/Account settings.*example\.tasks.*Home/i);
        expect(JSON.stringify(failure)).not.toContain('PRIVATE_REQUEST_CONTENT');
    });

    it('uses the installed Account record observed before the daemon change feed starts', async () => {
        vi.mocked(readStoredCredentials).mockResolvedValue(plainCredentials);
        setActiveAccountSettingsSnapshot({
            source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1,
            settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(plainCredentials),
        });
        let online = true;
        const get = vi.fn(async (url: string) => {
            if (!online) throw Object.assign(new Error('Home unreachable'), { code: 'ECONNREFUSED' });
            return url.endsWith('/encryption')
                ? { status: 200, data: { mode: 'plain', updatedAt: 1 } }
                : { status: 200, data: { status: 'present', revision: 4,
                    content: { t: 'plain', v: { v: 1, values: { theme: 'dark' } } } } };
        });
        const store = createAccountSettingsBackedSettingsRecordStore(createAccountPluginSettingsRecordStorage({
            resolveBaseUrl: () => 'https://server.example', http: { get, post: vi.fn() },
        }));
        try {
            await expect(store.read(settingsModel)).resolves.toMatchObject({ values: { theme: 'dark' } });
            notePluginAccountSettingsChangeFeedRunning();
            online = false;
            await expect(store.read(settingsModel)).resolves.toMatchObject({ values: { theme: 'dark' } });
            publishPluginAccountSettingsWatchInvalidation({ kind: 'record', pluginId: settingsModel.identity.pluginId, revision: 5 });
            await expect(store.read(settingsModel)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
        } finally {
            publishPluginAccountSettingsWatchInvalidation({ kind: 'full' });
            vi.mocked(readStoredCredentials).mockReset();
        }
    });

    it('updates and reads back the reserved record after rotating a recovery key', async () => {
        const secret = new Uint8Array(32).fill(28);
        const recoveryLocator = new Uint8Array(32).fill(29);
        const contentRoot = deriveAccountContentRootV2(secret);
        const { publicKey, secretKey } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
        secretKey.fill(0);
        const currentness = createAccountEncryptionCurrentnessFixture({
            mode: 'e2ee', accountScopedWriteV2At: 8,
            rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey),
        });
        const original = { v: 1, values: { theme: 'dark' } };
        let revision = 1;
        let content: unknown = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: PLUGIN_ACCOUNT_SETTINGS_ACCOUNT_SCOPED_BLOB_KIND_V1, material: e2eeMaterial,
            payload: original, randomBytes: length => new Uint8Array(length).fill(3),
        }) };
        const adapter = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => ({ token: 'rotated-settings-token', encryption: {
                type: 'legacy', secret, recoveryLocator, legacyContentKey: e2eeMaterial.machineKey,
            } }),
            isCurrentAccount: () => true,
            resolveBaseUrl: () => 'https://plugin-settings.example',
            http: {
                get: async url => ({ status: 200, data: url.endsWith('/currentness') ? currentness
                    : url.endsWith('/encryption') ? { mode: 'e2ee', updatedAt: 8 }
                        : { status: 'present', revision, content } }),
                post: async (_url, request) => {
                    if (typeof request !== 'object' || request === null
                        || !('content' in request) || !('expectedRevision' in request)
                        || request.expectedRevision !== revision) return { status: 400, data: null };
                    content = request.content;
                    return { status: 200, data: { status: 'updated', revision: ++revision } };
                },
            },
        });
        const access = await adapter.bindOperation();
        await expect(access.readRecord(model)).resolves.toEqual({ status: 'present', revision: 1, values: original.values });
        const values = { theme: 'light' };
        await expect(access.writeRecord(model, { expectedRevision: 1, values })).resolves.toEqual({ status: 'updated', revision: 2 });
        expect(content).toMatchObject({ t: 'encrypted', c: expect.stringMatching(/^pqc2:/) });
        await expect(access.readRecord(model)).resolves.toEqual({ status: 'present', revision: 2, values });
    });

    it.each([
        ['record-http', 'plugin_settings_record_http_error', 503],
        ['mode-http', 'plugin_settings_mode_http_error', 401],
        ['mode-invalid', 'plugin_settings_mode_invalid_response', 200],
        ['record-invalid', 'plugin_settings_record_invalid', 200],
        ['envelope', 'plugin_settings_mode_envelope_mismatch', 200],
        ['transport', 'plugin_settings_transport_error', undefined],
    ] as const)('retains %s failure through detached Run error projection without response content', async (scenario, code, status) => {
        // Detached Runs borrow the daemon's Settings host. Keep its record
        // adapter/store real and replace only credential and HTTP boundaries.
        const get = vi.fn(async (url: string) => {
            if (scenario === 'transport') throw new Error('PRIVATE_RESPONSE_CONTENT');
            if (url.endsWith('/encryption')) return {
                status: scenario === 'mode-http' ? 401 : 200,
                data: scenario === 'mode-invalid' ? { private: 'PRIVATE_RESPONSE_CONTENT' }
                    : { mode: scenario === 'envelope' ? 'e2ee' : 'plain', updatedAt: 1 },
            };
            return { status: scenario === 'record-http' ? 503 : 200,
                data: scenario === 'record-invalid' ? { private: 'PRIVATE_RESPONSE_CONTENT' }
                    : { status: 'present', revision: 4,
                        content: { t: 'plain', v: { v: 1, values: { theme: 'PRIVATE_RESPONSE_CONTENT' } } } } };
        });
        const store = createAccountSettingsBackedSettingsRecordStore(createAccountPluginSettingsRecordStorage({
            readCredentials: async () => plainCredentials, isCurrentAccount: () => true,
            resolveBaseUrl: () => 'https://server.example', http: { get, post: vi.fn() },
        }));
        const error = await store.read(settingsModel).catch((error: unknown) => error);
        const projected = projectExecutionRunError(sanitizeExecutionRunError(error, value => value));
        expect(projected).toMatchObject({ code });
        if (status !== undefined) expect(projected.message).toContain(`HTTP ${status}`);
        expect(JSON.stringify(projected)).not.toContain('PRIVATE_RESPONSE_CONTENT');
        expect(get).toHaveBeenCalledTimes(scenario === 'record-http' || scenario === 'transport' ? 1 : 2);
    });

    it.each(['beforeRead', 'duringRecord', 'duringMode'] as const)(
        'fails closed when asynchronous captured authority retires %s', async phase => {
            let current = true;
            const get = vi.fn(async (url: string) => {
                const mode = url.endsWith('/encryption');
                if ((phase === 'duringRecord' && !mode) || (phase === 'duringMode' && mode)) current = false;
                return { status: 200, data: mode ? { mode: 'plain', updatedAt: 1 }
                    : { status: 'present', revision: 4,
                        content: { t: 'plain', v: { v: 1, values: { theme: 'private' } } } } };
            });
            const adapter = createAccountPluginSettingsRecordStorage({
                readCredentials: async () => plainCredentials,
                isCurrentAccount: async () => current,
                resolveBaseUrl: () => 'https://captured.example',
                http: { get, post: vi.fn() },
            });
            const access = await adapter.bindOperation();
            if (phase === 'beforeRead') current = false;
            await expect(access.readRecord(settingsModel)).resolves.toMatchObject({ status: 'unavailable', error: expect.objectContaining({ code: expect.any(String) }) });
            expect(get).toHaveBeenCalledTimes(phase === 'beforeRead' ? 0 : phase === 'duringRecord' ? 1 : 2);
        },
    );

    it.each(['plain', 'e2ee', 'rotated'] as const)('drops retired Settings carrier fields on %s stored reads', async storage => {
        const mode = storage === 'plain' ? 'plain' : 'e2ee';
        const credentials: StoredCredentials = storage === 'plain' ? plainCredentials : storage === 'e2ee' ? e2eeCredentials : {
            token: 'rotated-token',
            encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9), recoveryLocator: new Uint8Array(32).fill(10),
                legacyContentKey: e2eeMaterial.machineKey },
        };
        const payload = { v: 1, values: { theme: 'dark', authorData: { retained: true } }, retired: true };
        const content = mode === 'plain' ? { t: 'plain', v: payload } : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: PLUGIN_ACCOUNT_SETTINGS_ACCOUNT_SCOPED_BLOB_KIND_V1, material: e2eeMaterial, payload,
            randomBytes: length => new Uint8Array(length).fill(3),
        }) };
        const adapter = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => credentials, isCurrentAccount: () => true,
            resolveBaseUrl: () => 'https://server.example',
            http: {
                get: async url => ({ status: 200, data: url.endsWith('/encryption')
                    ? { mode, updatedAt: 1 } : { status: 'present', revision: 4, content } }),
                post: async () => ({ status: 200, data: { status: 'updated', revision: 5 } }),
            },
        });
        const access = await adapter.bindOperation();
        expect(await access.readRecord(model)).toEqual({ status: 'present', revision: 4, values: payload.values });
    });

    it('accepts successful record reads and writes after fifteen seconds', async () => {
        vi.useFakeTimers();
        try {
            const delayed = (data: unknown, config: Readonly<Record<string, unknown>>) => new Promise<{ status: number; data: unknown }>((resolve, reject) => {
                // HTTP is the genuine external boundary; emulate its configured deadline.
                const timeout = typeof config.timeout === 'number' && config.timeout > 0
                    ? setTimeout(() => reject(new Error('HTTP deadline elapsed')), config.timeout) : undefined;
                setTimeout(() => { clearTimeout(timeout); resolve({ status: 200, data }); }, 16_000);
            });
            const adapter = createAccountPluginSettingsRecordStorage({
                readCredentials: async () => plainCredentials, isCurrentAccount: () => true,
                resolveBaseUrl: () => 'https://server.example',
                http: {
                    get: async (url, config) => url.endsWith('/encryption')
                        ? { status: 200, data: { mode: 'plain', updatedAt: 1 } }
                        : delayed({ status: 'present', revision: 4, content: { t: 'plain', v: { v: 1, values: { theme: 'dark' } } } }, config),
                    post: async (_url, _body, config) => delayed({ status: 'updated', revision: 5 }, config),
                },
            });
            const access = await adapter.bindOperation();
            const read = access.readRecord(model);
            await settleLazyImports();
            await vi.advanceTimersByTimeAsync(16_000);
            expect(await read).toMatchObject({ status: 'present', revision: 4 });
            const write = access.writeRecord(model, { expectedRevision: 4, values: { theme: 'light' } });
            await settleLazyImports();
            await vi.advanceTimersByTimeAsync(16_000);
            expect(await write).toEqual({ status: 'updated', revision: 5 });
        } finally { vi.useRealTimers(); }
    });

    it.each(['plain', 'e2ee'] as const)('never retargets a %s logical update after its initial Account read', async (mode) => {
        const accountA = mode === 'plain' ? plainCredentials : e2eeCredentials;
        const accountB: StoredCredentials = mode === 'plain'
            ? { token: 'account-b', encryption: null }
            : { ...e2eeCredentials, token: 'account-b', encryption: {
                type: 'dataKey', publicKey: new Uint8Array(32).fill(4), machineKey: new Uint8Array(32).fill(8),
            } };
        let current = accountA;
        const values = { v: 1, values: { theme: 'dark', opaque: 'Account A private value' } };
        const post = vi.fn(async () => ({ status: 200, data: { status: 'updated', revision: 5 } }));
        const adapter = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => current,
            isCurrentAccount: (credentials) => credentials === current,
            resolveBaseUrl: () => 'https://server.example',
            http: {
                get: async (url) => url.endsWith('/encryption')
                    ? { status: 200, data: { mode, updatedAt: 1 } }
                    : { status: 200, data: { status: 'present', revision: 4, content: mode === 'plain'
                        ? { t: 'plain', v: values }
                        : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                            kind: PLUGIN_ACCOUNT_SETTINGS_ACCOUNT_SCOPED_BLOB_KIND_V1,
                            material: e2eeMaterial, payload: values, randomBytes: (size) => new Uint8Array(size).fill(9),
                        }) } } },
                post,
            },
        });
        const store = createAccountSettingsBackedSettingsRecordStore(adapter);
        let calls = 0;
        await expect(store.update(settingsModel, (raw) => {
            const record = parseCanonicalPluginSettingsRecord(raw);
            calls += 1;
            expect(record.values.opaque).toBe('Account A private value');
            current = accountB;
            return { record: { ...record, revision: 5, values: { ...record.values, theme: 'light' } }, result: 'updated' };
        })).rejects.toMatchObject({ code: 'plugin_settings_account_context_changed' });
        expect(calls).toBe(1);
        expect(post).not.toHaveBeenCalled();
    });

    it.each(['outcomeUnknown', 'conflict', 'cancelledSameAccount'] as const)(
        'reconciles %s only inside the submitting Account', async (outcome) => {
            const controller = new AbortController();
            let current = plainCredentials;
            let posted = false;
            const get = vi.fn(async (url: string, config: Readonly<Record<string, unknown>>) => {
                expect(config.headers).toMatchObject({ Authorization: 'Bearer plain-token' });
                if (posted) expect(config.signal).toBeUndefined();
                return url.endsWith('/encryption')
                    ? { status: 200, data: { mode: 'plain', updatedAt: 1 } }
                    : { status: 200, data: { status: 'present', revision: posted ? 5 : 4,
                        content: { t: 'plain', v: { v: 1, values: { theme: posted ? 'light' : 'dark' } } } } };
            });
            const adapter = createAccountPluginSettingsRecordStorage({
                readCredentials: async () => current,
                isCurrentAccount: (credentials) => credentials === current,
                resolveBaseUrl: () => 'https://server.example',
                http: { get, post: async () => {
                    posted = true;
                    if (outcome === 'cancelledSameAccount') controller.abort();
                    else current = { token: 'account-b', encryption: null };
                    if (outcome === 'conflict') return { status: 200, data: { status: 'conflict', revision: 5 } };
                    throw new Error('response_lost');
                } },
            });
            const settle = vi.fn((record: { values: Readonly<Record<string, unknown>> }) => (
                record.values.theme === 'light' ? 'satisfied' : undefined
            ));
            const result = createAccountSettingsBackedSettingsRecordStore(adapter).update(settingsModel, (raw) => ({
                record: { ...parseCanonicalPluginSettingsRecord(raw), revision: 5, values: { theme: 'light' } },
                result: 'updated',
            }), { signal: controller.signal, settleConflict: settle, settleOutcomeUnknown: settle });
            if (outcome === 'cancelledSameAccount') {
                await expect(result).resolves.toBe('satisfied');
                expect(settle).toHaveBeenCalledOnce();
            } else {
                await expect(result).rejects.toMatchObject({ code: outcome === 'conflict'
                    ? 'plugin_settings_revision_conflict' : 'plugin_settings_outcome_unknown' });
                expect(settle).not.toHaveBeenCalled();
                // Initial record, read-mode, and write-mode requests only. No
                // replacement Account read can falsely satisfy A's mutation.
                expect(get).toHaveBeenCalledTimes(3);
            }
        },
    );

    it.each(['beforeRead', 'duringRead'] as const)('rejects a retired A→B→A lifetime %s', async (phase) => {
        const select = (scopeKey: string) => setActiveAccountSettingsSnapshot({
            source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey,
        });
        const reselect = () => { select('account-b'); select('account-a'); };
        select('account-a');
        const get = vi.fn(async () => {
            if (phase === 'duringRead') reselect();
            return { status: 200, data: { status: 'present', revision: 4,
                content: { t: 'plain', v: { v: 1, values: { theme: 'private' } } } } };
        });
        const post = vi.fn();
        const adapter = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => plainCredentials, isCurrentAccount: () => true,
            resolveBaseUrl: () => 'https://server.example', http: { get, post },
        });
        const access = await adapter.bindOperation();
        if (phase === 'beforeRead') reselect();
        await expect(access.readRecord(settingsModel)).resolves.toMatchObject({ status: 'unavailable', error: expect.objectContaining({ code: expect.any(String) }) });
        await expect(access.writeRecord(settingsModel, { expectedRevision: 4, values: { theme: 'light' } }))
            .resolves.toMatchObject({ status: 'unavailable', error: expect.objectContaining({ code: expect.any(String) }) });
        expect(get).toHaveBeenCalledTimes(phase === 'beforeRead' ? 0 : 1);
        expect(post).not.toHaveBeenCalled();
    });

    it('answers a value kept from before plugin records only from the settings of its own Account', async () => {
        setActiveAccountSettingsSnapshot({
            source: 'network', settings: accountSettingsParse({}), rawSettings: { theme: 'dark', analyticsOptOut: true },
            settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: 'account-a',
        });
        const own = createAccountPluginSettingsRecordStorage();
        await expect(own.readReleasedValue?.('theme')).resolves.toBe('dark');
        // The host still owns this key; a plugin field of the same name must not borrow it.
        await expect(own.readReleasedValue?.('analyticsOptOut')).resolves.toBeUndefined();
        const injected = { readCredentials: async () => plainCredentials, isCurrentAccount: () => true };
        await expect(createAccountPluginSettingsRecordStorage(injected).readReleasedValue?.('theme')).resolves.toBeUndefined();
        await expect(createAccountPluginSettingsRecordStorage({ ...injected, readReleasedAccountSettings: () => ({ theme: 'light' }) })
            .readReleasedValue?.('theme')).resolves.toBe('light');
    });

    it('does not send captured credentials to a newly selected server', async () => {
        let baseUrl = 'https://server-a.example';
        const get = vi.fn();
        const post = vi.fn();
        const adapter = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => plainCredentials, isCurrentAccount: () => true,
            resolveBaseUrl: () => baseUrl, http: { get, post },
        });
        const access = await adapter.bindOperation();
        baseUrl = 'https://server-b.example';
        await expect(access.readRecord(settingsModel)).resolves.toMatchObject({ status: 'unavailable', error: expect.objectContaining({ code: expect.any(String) }) });
        await expect(access.writeRecord(settingsModel, { expectedRevision: 4, values: { theme: 'light' } }))
            .resolves.toMatchObject({ status: 'unavailable', error: expect.objectContaining({ code: expect.any(String) }) });
        expect(get).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
    });

    it('keeps a watch baseline and later refreshes inside their original Account', async () => {
        let current = plainCredentials;
        let hint: (() => void) | undefined;
        const get = vi.fn(async (url: string) => url.endsWith('/encryption')
            ? { status: 200, data: { mode: 'plain', updatedAt: 1 } }
            : { status: 200, data: { status: 'present', revision: 4,
                content: { t: 'plain', v: { v: 1, values: { theme: current.token } } } } });
        const adapter = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => current,
            isCurrentAccount: (credentials) => credentials === current,
            resolveBaseUrl: () => 'https://server.example',
            http: { get, post: vi.fn() },
            subscribeChanges: (listener) => {
                hint = () => listener({ kind: 'full' });
                return () => { hint = undefined; };
            },
        });
        const changes: unknown[] = [];
        const watch = createAccountSettingsBackedSettingsRecordStore(adapter).watch?.(
            settingsModel, (change) => changes.push(change),
        );
        try {
            await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2));
            current = { token: 'account-b', encryption: null };
            hint?.();
            // The refresh uses only fulfilled in-process promises when retired.
            await new Promise<void>((resolve) => setImmediate(resolve));
            expect(get).toHaveBeenCalledTimes(2);
            expect(changes).toEqual([]);
        } finally {
            await watch?.dispose();
        }
    });

    it('serves repeated reads (one per model probe) from the held record until its change notice', async () => {
        let notify: ((hint: { kind: 'record'; pluginId: string; revision: number } | { kind: 'full' }) => void) | undefined;
        let theme = 'dark';
        const get = vi.fn(async (url: string) => url.endsWith('/encryption')
            ? { status: 200, data: { mode: 'plain', updatedAt: 1 } }
            : { status: 200, data: { status: 'present', revision: theme === 'dark' ? 4 : 5,
                content: { t: 'plain', v: { v: 1, values: { theme } } } } });
        const store = createAccountSettingsBackedSettingsRecordStore(createAccountPluginSettingsRecordStorage({
            readCredentials: async () => plainCredentials, isCurrentAccount: () => true,
            resolveBaseUrl: () => 'https://server.example', http: { get, post: vi.fn() },
            subscribeChanges: (listener) => { notify = listener; return () => { notify = undefined; }; },
            holdReads: true,
        }));
        for (let probe = 0; probe < 3; probe++) {
            expect(await store.read(settingsModel)).toMatchObject({ values: { theme: 'dark' } });
        }
        // One record read and one encryption-mode read, for the first probe only.
        expect(get).toHaveBeenCalledTimes(2);
        theme = 'light';
        notify?.({ kind: 'record', pluginId: 'example.tasks', revision: 5 });
        expect(await store.read(settingsModel)).toMatchObject({ values: { theme: 'light' } });
        expect(get).toHaveBeenCalledTimes(4);
    });

    it('reads requester-custody records from the server every time', async () => {
        const get = vi.fn(async (url: string) => url.endsWith('/encryption')
            ? { status: 200, data: { mode: 'plain', updatedAt: 1 } }
            : { status: 200, data: { status: 'present', revision: 4, content: { t: 'plain', v: { v: 1, values: { theme: 'dark' } } } } });
        const store = createAccountSettingsBackedSettingsRecordStore(createAccountPluginSettingsRecordStorage({
            readCredentials: async () => plainCredentials, isCurrentAccount: () => true,
            resolveBaseUrl: () => 'https://server.example', http: { get, post: vi.fn() },
        }));
        await store.read(settingsModel);
        await store.read(settingsModel);
        expect(get).toHaveBeenCalledTimes(4);
    });

    it('fails closed when the Account encryption mode and returned record envelope disagree', async () => {
        const get = vi.fn(async (url: string) => {
            if (url.endsWith('/v1/account/encryption')) {
                return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
            }
            if (url.includes('/v1/account/plugin-settings/')) {
                return {
                    status: 200,
                    data: {
                        status: 'present',
                        revision: 4,
                        content: { t: 'plain', v: { v: 1, values: { theme: 'must-not-disclose' } } },
                    },
                };
            }
            throw new Error(`Unexpected URL ${url}`);
        });
        const adapter = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => e2eeCredentials,
            isCurrentAccount: () => true,
            http: { get, post: vi.fn() },
            resolveBaseUrl: () => 'https://server.example',
        });

        await expect((await adapter.bindOperation()).readRecord(model)).resolves.toMatchObject({ status: 'unavailable', error: expect.objectContaining({ code: expect.any(String) }) });
        expect(get).toHaveBeenCalledWith(
            'https://server.example/v1/account/encryption',
            expect.any(Object),
        );
    });

    it('reads and writes the dedicated plaintext record route without consulting host preference roots', async () => {
        const get = vi.fn()
            .mockResolvedValueOnce({
                status: 200,
                data: {
                    status: 'present',
                    revision: 4,
                    content: { t: 'plain', v: { v: 1, values: { theme: 'dark' } } },
                },
            })
            .mockResolvedValueOnce({ status: 200, data: { mode: 'plain', updatedAt: 1 } })
            .mockResolvedValueOnce({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
        const post = vi.fn().mockResolvedValue({
            status: 200,
            data: { status: 'updated', revision: 5 },
        });
        const adapter = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => plainCredentials,
            isCurrentAccount: () => true,
            http: { get, post },
            resolveBaseUrl: () => 'https://server.example',
        });

        await expect((await adapter.bindOperation()).readRecord(model)).resolves.toEqual({
            status: 'present',
            revision: 4,
            values: { theme: 'dark' },
        });
        await expect((await adapter.bindOperation()).writeRecord(model, {
            expectedRevision: 4,
            values: { theme: 'light' },
        })).resolves.toEqual({ status: 'updated', revision: 5 });

        expect(get).toHaveBeenNthCalledWith(1,
            'https://server.example/v1/account/plugin-settings/example.tasks',
            expect.objectContaining({
                headers: expect.objectContaining({ Authorization: 'Bearer plain-token' }),
            }),
        );
        expect(get).toHaveBeenNthCalledWith(2,
            'https://server.example/v1/account/encryption',
            expect.objectContaining({
                headers: expect.objectContaining({ Authorization: 'Bearer plain-token' }),
            }),
        );
        expect(get).toHaveBeenNthCalledWith(3,
            'https://server.example/v1/account/encryption',
            expect.objectContaining({
                headers: expect.objectContaining({ Authorization: 'Bearer plain-token' }),
            }),
        );
        expect(post).toHaveBeenCalledWith(
            'https://server.example/v1/account/plugin-settings/example.tasks',
            {
                expectedRevision: 4,
                content: { t: 'plain', v: { v: 1, values: { theme: 'light' } } },
            },
            expect.objectContaining({
                headers: expect.objectContaining({ Authorization: 'Bearer plain-token' }),
            }),
        );
    });

    it('distinguishes a proved no-effect response from an ambiguous post-submission outcome', async () => {
        const get = vi.fn().mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
        const post = vi.fn()
            .mockResolvedValueOnce({ status: 200, data: { unexpected: true } })
            .mockResolvedValueOnce({
                status: 503,
                data: { error: 'plugin_account_settings_storage_unavailable' },
            })
            .mockRejectedValueOnce(new Error('response_lost'));
        const adapter = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => plainCredentials,
            isCurrentAccount: () => true,
            http: { get, post },
            resolveBaseUrl: () => 'https://server.example',
        });
        const request = {
            expectedRevision: 4 as const,
            values: { theme: 'light' },
        };

        await expect((await adapter.bindOperation()).writeRecord(model, request)).resolves.toEqual({ status: 'outcomeUnknown' });
        await expect((await adapter.bindOperation()).writeRecord(model, request)).resolves.toMatchObject({ status: 'unavailable', error: expect.objectContaining({ code: expect.any(String) }) });
        await expect((await adapter.bindOperation()).writeRecord(model, request)).resolves.toEqual({ status: 'outcomeUnknown' });
    });

    it('does not accept a success-shaped mutation body from a non-success HTTP status', async () => {
        const get = vi.fn().mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
        const post = vi.fn().mockResolvedValue({
            status: 409,
            data: { status: 'updated', revision: 5 },
        });
        const adapter = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => plainCredentials,
            isCurrentAccount: () => true,
            http: { get, post },
            resolveBaseUrl: () => 'https://server.example',
        });

        await expect((await adapter.bindOperation()).writeRecord(model, {
            expectedRevision: 4,
            values: { theme: 'light' },
        })).resolves.toEqual({ status: 'outcomeUnknown' });
    });

    it('accepts an exact applied response after caller cancellation begins post-submit', async () => {
        const controller = new AbortController();
        const get = vi.fn().mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
        const post = vi.fn(async () => {
            controller.abort(new Error('caller retired after issue'));
            return { status: 200, data: { status: 'updated', revision: 5 } };
        });
        const adapter = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => plainCredentials,
            isCurrentAccount: () => true,
            http: { get, post },
            resolveBaseUrl: () => 'https://server.example',
        });

        await expect((await adapter.bindOperation()).writeRecord(model, {
            expectedRevision: 4,
            values: { theme: 'light' },
        }, { signal: controller.signal })).resolves.toEqual({ status: 'updated', revision: 5 });
    });

    it('accepts an exact applied response after the active Account changes post-submit', async () => {
        let current = true;
        const get = vi.fn().mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 1 } });
        const post = vi.fn(async () => {
            current = false;
            return { status: 200, data: { status: 'updated', revision: 5 } };
        });
        const adapter = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => plainCredentials,
            isCurrentAccount: () => current,
            http: { get, post },
            resolveBaseUrl: () => 'https://server.example',
        });

        await expect((await adapter.bindOperation()).writeRecord(model, {
            expectedRevision: 4,
            values: { theme: 'light' },
        })).resolves.toEqual({ status: 'updated', revision: 5 });
    });

    it('seals Account E2EE values with the dedicated settings domain and fails closed without material', async () => {
        const get = vi.fn(async (url: string) => ({
            status: 200,
            data: url.endsWith('/currentness') ? createAccountEncryptionCurrentnessFixture({
                mode: 'e2ee',
                contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(e2eePublicKey),
            }) : { mode: 'e2ee', updatedAt: 1 },
        }));
        const post = vi.fn().mockResolvedValue({
            status: 200,
            data: { status: 'updated', revision: 1 },
        });
        const adapter = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => e2eeCredentials,
            isCurrentAccount: () => true,
            http: { get, post },
            resolveBaseUrl: () => 'https://server.example',
            randomBytes: (length) => new Uint8Array(length).fill(9),
        });

        await expect((await adapter.bindOperation()).writeRecord(model, {
            expectedRevision: 'absent',
            values: { theme: 'dark' },
        })).resolves.toEqual({ status: 'updated', revision: 1 });

        const request = post.mock.calls[0]?.[1] as {
            content: { t: 'encrypted'; c: string };
        };
        expect(request.content.t).toBe('encrypted');
        expect(openAccountScopedBlobCiphertext({
            kind: PLUGIN_ACCOUNT_SETTINGS_ACCOUNT_SCOPED_BLOB_KIND_V1,
            material: e2eeMaterial,
            ciphertext: request.content.c,
        })?.value).toEqual({ v: 1, values: { theme: 'dark' } });

        const locked = createAccountPluginSettingsRecordStorage({
            readCredentials: async () => plainCredentials,
            isCurrentAccount: () => true,
            http: {
                get: vi.fn().mockResolvedValue({
                    status: 200,
                    data: {
                        status: 'present',
                        revision: 1,
                        content: { t: 'encrypted', c: request.content.c },
                    },
                }),
                post: vi.fn(),
            },
            resolveBaseUrl: () => 'https://server.example',
        });
        await expect((await locked.bindOperation()).readRecord(model)).resolves.toMatchObject({ status: 'unavailable', error: expect.objectContaining({ code: expect.any(String) }) });
    });
});

describe('daemon plugin Settings storage failures', () => {
    it.each(['read', 'write'] as const)('preserves a typed %s failure with a content-free diagnostic', async (operation) => {
        const cause = Object.assign(new Error('PRIVATE_STORAGE_PATH'), { code: 'EIO' });
        const store = createPluginStorageBackedSettingsRecordStore({
            storageForPlugin: () => { throw cause; },
        });
        const model = { ...settingsModel, scope: 'daemon' } as const;
        const result = operation === 'read' ? store.read(model) : store.update(model, () => {
            throw new Error('The mutation must not run when storage acquisition fails');
        });
        const error = await result.catch((caught: unknown) => caught);
        expect(error).toMatchObject({
            code: 'plugin_settings_persistence_unavailable',
            cause,
            diagnostics: [{ code: 'EIO', severity: 'error' }],
        });
        expect(error).toHaveProperty('message', expect.stringContaining(operation));
        expect(JSON.stringify(error)).not.toContain('PRIVATE_STORAGE_PATH');
    });
});
