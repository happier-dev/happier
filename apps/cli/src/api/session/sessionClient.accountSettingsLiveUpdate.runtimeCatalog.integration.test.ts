import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { createTestApiSessionClient } from '@/testkit/backends/createTestApiSessionClient';
import { createAccountSessionClientTransport } from '@/api/client/createAccountSessionClientTransport';
import { createSessionSocketTransport } from '@/api/session/connection/createSessionSocketTransport';
import axios from 'axios';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot, commitActiveAccountSettingsSnapshot,
    clearActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken,
    readAccountRoleOverridesFromSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { prepareActivePromptLibraryRecord } from '@/settings/prompts/hydratePromptLibraryCatalog';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { configuration } from '@/configuration';
import { ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1 } from '@happier-dev/protocol/actions/actionSettings';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { DEFAULT_AUTONOMOUS_EXCHANGE_AFTER_TURNS, readAutonomousExchangeAdmissionV1 } from '@happier-dev/protocol/sessions/messages/autonomousExchangeV1';
import { SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1, SessionFollowObservePendingRequestV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { projectSessionMessageCollectBirthV1, resolveSessionBirthSettingsV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { writeSessionBotSettingsV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { buildCommittedLaunchMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import type { ApiSessionClientOptions } from './sessionClient';
import type { ObserveProtectedSessionLiveSettings } from '@/agent/runtime/lifecycle/sessionHostRequesterSettings';
import { buildPromptLibraryPhysicalKeyV1, PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { createMockSession } from '@/testkit/backends/sessionFixtures';
import { encodeBase64, encrypt } from '../encryption';
import {
    bindApiSessionSocketMock,
    createApiSessionSocketStub,
} from '@/testkit/backends/apiSessionSocketHarness';

const { mockIo, readCredentialsMock, readStoredCredentialsMock } = vi.hoisted(() => ({
    mockIo: vi.fn(),
    readCredentialsMock: vi.fn(),
    readStoredCredentialsMock: vi.fn(),
}));

vi.mock('socket.io-client', () => ({ io: mockIo }));
vi.mock('@/api/connection/createLoopbackReadinessProbe', () => ({
    createLoopbackReadinessProbe: () => async () => ({ status: 'ready' as const }),
}));
vi.mock('@/persistence', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/persistence')>()),
    readCredentials: readCredentialsMock,
    readStoredCredentials: readStoredCredentialsMock,
}));

import { ApiSessionClient } from './sessionClient';

function deferred<T>() {
    let resolve: (value: T) => void = () => {};
    const promise = new Promise<T>((resolvePromise) => {
        resolve = resolvePromise;
    });
    return { promise, resolve };
}

function update(body: Record<string, unknown>, id: string) {
    return { id, seq: 1, createdAt: 1, body } as never;
}

describe('ApiSessionClient live account settings convergence', () => {
    const clients = new Set<ApiSessionClient>();
    let previousEnableV2Changes: string | undefined;

    beforeEach(() => {
        previousEnableV2Changes = process.env.HAPPY_ENABLE_V2_CHANGES;
        process.env.HAPPY_ENABLE_V2_CHANGES = 'false';
        mockIo.mockReset();
        readCredentialsMock.mockReset();
        readStoredCredentialsMock.mockReset();
        // These Home fixtures serve Plain Account Settings. Session metadata
        // still uses the separate Session key from createMockSession.
        readCredentialsMock.mockResolvedValue(null);
        readStoredCredentialsMock.mockResolvedValue({ token: 'fake-token', encryption: null });
        resetActiveAccountSettingsSnapshotForTests();
        // Socket fixtures have an admitted Machine binding. Feature discovery
        // is an HTTP boundary too; don't race online against an absent contract.
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({ features: {},
            capabilities: { session: { pendingInput: { protocolVersion: 1 } } } })));
    });


    it.each(['ordinary', 'protected'] as const)(
        'does no Pending wake or protected Settings RPC for an unrelated save across three %s Sessions',
        async (kind) => {
            const credentials = { token: 'fake-token', encryption: null } as const;
            const before = { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' as const, analyticsOptOut: false };
            const after = { ...before, analyticsOptOut: true };
            const initialProjection = {
                settingsVersion: 4, sessionPendingQueueDeliveryTiming: before.sessionPendingQueueDeliveryTiming,
                readyIncludeMessageText: false,
            };
            const readProtectedSessionSettings = vi.fn(async () => ({ ...initialProjection, settingsVersion: 5 }));
            const observers: Parameters<ObserveProtectedSessionLiveSettings>[0][] = [];
            const sockets: ReturnType<typeof createClient>[] = [];
            for (const id of ['one', 'two', 'three']) {
                const connected = deferred<void>();
                const fixture = createClient({
                    authenticatedAccountId: 'account-1',
                    onSessionFollowInvalidated: () => connected.resolve(),
                    ...(kind === 'protected' ? {
                        initialProtectedSessionSettings: initialProjection, readProtectedSessionSettings,
                        observeProtectedSessionSettings: (listener: Parameters<ObserveProtectedSessionLiveSettings>[0]) => {
                            observers.push(listener);
                            listener(initialProjection);
                            return () => {};
                        },
                    } : {}),
                }, id);
                await connected.promise;
                sockets.push(fixture);
            }
            if (kind === 'ordinary') {
                setActiveAccountSettingsSnapshot({ source: 'network', rawSettings: before, settings: accountSettingsParse(before),
                    settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
            }
            const http = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
                if (new URL(String(url)).pathname === '/v2/account/settings') {
                    return { status: 200, data: { content: { t: 'plain', v: after }, version: 5 } };
                }
                return { status: 404, data: {} };
            });
            const wakes = sockets.map(({ client }) => vi.spyOn(client, 'wakePendingMaterialization'));

            for (const { userSocket } of sockets) {
                userSocket.trigger('update', update({ t: 'account-settings-changed', settingsVersion: 5 }, 'unrelated-save'));
            }

            if (kind === 'ordinary') {
                await vi.waitFor(() => expect(getActiveAccountSettingsSnapshot()).toMatchObject({
                    settingsVersion: 5, settings: { analyticsOptOut: true },
                }));
                expect(http.mock.calls.some(([url]) => new URL(String(url)).pathname === '/v2/account/settings')).toBe(true);
            } else {
                for (const { client } of sockets) expect(client.getProtectedSessionSettings()).toBeNull();
                for (const listener of observers) listener({ ...initialProjection, settingsVersion: 5 });
                for (const { client } of sockets) expect(client.getProtectedSessionSettings()).toMatchObject({ settingsVersion: 5 });
            }
            // The test transports complete immediately. Drain their queued event handlers
            // before counting work started by the save.
            await new Promise<void>(resolve => setImmediate(resolve));
            expect({
                protectedSettingsRpcs: readProtectedSessionSettings.mock.calls.length,
                pendingWakes: wakes.map(wake => wake.mock.calls.length),
            }).toEqual({ protectedSettingsRpcs: 0, pendingWakes: [0, 0, 0] });
            if (kind === 'protected') {
                const relevant = { ...initialProjection, settingsVersion: 6, sessionPendingQueueDeliveryTiming: 'after_foreground_ready' } as const;
                for (const listener of observers) listener(relevant);
                for (const { client } of sockets) expect(client.getProtectedSessionSettings()).toEqual(relevant);
                expect(wakes.map(wake => wake.mock.calls.length)).toEqual([1, 1, 1]);
                for (const listener of observers) listener(null);
                for (const { client } of sockets) expect(client.getProtectedSessionSettings()).toBeNull();
            }
        },
    );
    it('applies a plain settings update with token-only credentials', async () => {
        const { client, userSocket } = createClient();
        await vi.waitFor(() => expect((client as never as { currentConnectionState: { phase: string } }).currentConnectionState.phase).toBe('online'));
        vi.spyOn(axios, 'get').mockResolvedValue({
            status: 200,
            data: { id: 'account-1' },
        } as never);
        const wake = vi.spyOn(client, 'wakePendingMaterialization');

        userSocket.trigger('update', update({
            t: 'update-account',
            id: 'account-1',
            settingsV2: {
                content: { t: 'plain', v: { codexBackendMode: 'appServer' } },
                version: 1,
            },
        }, 'plain-account-settings'));

        await vi.waitFor(() => expect(getActiveAccountSettingsSnapshot()).toMatchObject({
            settingsVersion: 1, settings: { codexBackendMode: 'appServer' },
        }));
        await vi.waitFor(() => expect((client as never as { accountSettingsSyncBarrier: unknown }).accountSettingsSyncBarrier).toBeNull());
        // No message waited for this change.
        expect(wake).not.toHaveBeenCalled();
        expect(readStoredCredentialsMock).toHaveBeenCalled();
        expect(readCredentialsMock).not.toHaveBeenCalled();
    });

    it('converges a protected Session Settings hint through the admitted daemon projection', async () => {
        const credentials = { token: 'fake-token', encryption: {
            type: 'dataKey' as const, publicKey: new Uint8Array(32).fill(1), machineKey: new Uint8Array(32).fill(2),
        } };
        let projection = { settingsVersion: 4,
            sessionPendingQueueDeliveryTiming: 'after_foreground_ready' as 'after_foreground_ready' | 'after_runtime_idle',
            readyIncludeMessageText: false };
        const readProtectedSessionSettings = vi.fn(async () => projection);
        const { client, userSocket } = createClient({ readProtectedSessionSettings, authenticatedAccountId: 'account-1',
            metadataAuthority: { kind: 'owner', credentials, readCurrentCredentials: async () => credentials } });
        await vi.waitFor(() => expect((client as never as { currentConnectionState: { phase: string } }).currentConnectionState.phase).toBe('online'));
        const http = vi.spyOn(axios, 'get').mockRejectedValue(new Error('The protected Session cannot read Account Settings'));
        const wake = vi.spyOn(client, 'wakePendingMaterialization');

        userSocket.trigger('update', update({ t: 'account-settings-changed', settingsVersion: 4 }, 'protected-settings-hint'));

        await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
        expect(readProtectedSessionSettings).toHaveBeenCalledOnce();
        expect(readProtectedSessionSettings).toHaveBeenCalledWith(4, expect.any(AbortSignal));
        expect(client.getProtectedSessionSettings()).toEqual({ settingsVersion: 4,
            sessionPendingQueueDeliveryTiming: 'after_foreground_ready', readyIncludeMessageText: false });
        projection = { settingsVersion: 5, sessionPendingQueueDeliveryTiming: 'after_runtime_idle', readyIncludeMessageText: true };
        userSocket.trigger('reconnect');
        await vi.waitFor(() => expect(client.getProtectedSessionSettings()).toEqual(projection));
        expect(http.mock.calls.filter(([url]) => {
            const path = new URL(String(url)).pathname;
            return path.includes('/account/settings') || path === '/v2/changes';
        })).toEqual([]);
        expect(getActiveAccountSettingsSnapshot()).toBeNull();
    });

    it.each(['rpc', 'observation'] as const)('settles causal input with protected requester Settings from %s and holds on withdrawal', async (transport) => {
        const credentials = { token: 'fake-token', encryption: null } as const;
        let refreshFailure: Error | undefined;
        let projection = {
            settingsVersion: 4, sessionPendingQueueDeliveryTiming: 'after_foreground_ready' as const,
            readyIncludeMessageText: false, coordinationAutonomousCheckIn: { afterTurns: 9 },
        };
        let observeSettings: Parameters<ObserveProtectedSessionLiveSettings>[0] | undefined;
        const readProtectedSessionSettings = vi.fn(async () => {
            if (refreshFailure) throw refreshFailure;
            return projection;
        });
        const { client, userSocket, sessionSocket } = createClient({
            authenticatedAccountId: 'requester',
            metadataAuthority: { kind: 'owner', credentials, readCurrentCredentials: async () => credentials },
            initialProtectedSessionSettings: projection,
            readProtectedSessionSettings,
            ...(transport === 'observation' ? { observeProtectedSessionSettings: (listener: Parameters<ObserveProtectedSessionLiveSettings>[0]) => {
                observeSettings = listener;
                listener(projection);
                return () => {};
            } } : {}),
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                features: { sessions: { enabled: true, autonomousExchange: { enabled: true } } }, capabilities: {},
            }) }),
        });
        await vi.waitFor(() => expect((client as never as { currentConnectionState: { phase: string } }).currentConnectionState.phase).toBe('online'));
        expect(client.getProtectedSessionSettings()).toEqual(projection);
        const localId = 'causal-input';
        const session = createMockSession();
        const seal = (text: string, meta: Record<string, unknown>) => ({ t: 'encrypted', c: encodeBase64(encrypt(
            session.encryptionKey, session.encryptionVariant, { role: 'user', content: { type: 'text', text }, meta })) });
        const causalContent = seal('Reply to the sender', {
            happierProvenanceV1: { v: 1, kind: 'host', producer: 'sessionAction' },
            happierInputRequestV1: { v: 1, producer: 'sessionAction', caller: { kind: 'host' },
                sourceSession: { sourceSessionId: 'sender', sourceTurnId: 'turn', via: 'action' },
                replyIntent: { mode: 'wait' }, permission: {} },
        });
        // What the App sends for a person: no copy of their "Check in after" choice.
        const personAdmission = buildTrustedHostSessionInputAdmissionV1('ui');
        const personContent = seal('Start an exchange', {
            happierProvenanceV1: personAdmission.provenance, happierInputRequestV1: personAdmission.request });
        let storedContent = personContent;
        const reads = vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(String(url)).pathname;
            if (path.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
            if (path.includes('/messages/by-local-id/')) return { status: 200, data: { message: {
                id: 'causal-message', seq: 9, localId, messageRole: 'user', createdAt: 1000, updatedAt: 1000,
                content: storedContent, inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
            } } };
            throw new Error('Unexpected protected runner HTTP read');
        });
        sessionSocket.emitWithAck.mockImplementation(async (event: string) => {
            if (event === 'session-pending-admission-settlement-v1') return { v: 1, result: { status: 'alreadyAccepted', localId } };
            throw new Error('Unexpected protected runner socket event');
        });
        const reconcile = () => client.reconcileSessionInputForProviderDispatch({ localId, signal: new AbortController().signal });
        expect(getActiveAccountSettingsSnapshot()).toBeNull();
        for (const content of [personContent, causalContent]) {
            storedContent = content;
            sessionSocket.emitWithAck.mockClear();
            await expect(reconcile()).resolves.toBe('admitted');
            expect(sessionSocket.emitWithAck).toHaveBeenCalledWith('session-pending-admission-settlement-v1',
                expect.objectContaining({ decision: expect.objectContaining({ kind: 'admit',
                    validation: expect.objectContaining({ autonomousCheckIn: { afterTurns: 9 } }),
                }) }));
        }

        // A refresh refusal retains the barrier. A different installation Account
        // is deliberately present and cannot be used to retry this input.
        const installation = { token: 'installation-token', encryption: null } as const;
        const rawSettings = { coordinationAutonomousCheckIn: { afterTurns: 2 } };
        setActiveAccountSettingsSnapshot({ source: 'network', rawSettings, settings: accountSettingsParse(rawSettings),
            settingsVersion: 5, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(installation) });
        refreshFailure = new PluginError({ code: 'requester_admitted_facts_unavailable', message: 'Requester facts withheld' });
        if (transport === 'observation') observeSettings?.(null);
        else userSocket.trigger('update', update({ t: 'account-settings-changed', settingsVersion: 5 }, 'withheld-refresh'));
        await vi.waitFor(() => expect(client.getProtectedSessionSettings()).toBeNull());
        sessionSocket.emitWithAck.mockClear();
        await vi.waitFor(async () => await expect(reconcile()).rejects.toMatchObject({
            code: 'requester_admitted_facts_unavailable', retryable: true,
        }));
        refreshFailure = new Error('Requester facts transport disconnected');
        if (transport === 'observation') observeSettings?.(undefined);
        userSocket.trigger('update', update({ t: 'account-settings-changed', settingsVersion: 6 }, 'unreachable-refresh'));
        if (transport === 'observation') {
            // Let the unavailable daemon RPC settle after the carrier is gone.
            // The typed withdrawal survives this distinct, later Account event.
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(readProtectedSessionSettings).toHaveBeenCalledWith(6, expect.any(AbortSignal));
            await expect(reconcile()).rejects.toMatchObject({ code: 'requester_admitted_facts_unavailable', retryable: true });
            expect(sessionSocket.emitWithAck).not.toHaveBeenCalledWith('session-pending-admission-settlement-v1', expect.anything());
        } else {
            // A choice that can't be reached holds no message: it goes out without one, never with the installation's.
            await vi.waitFor(async () => await expect(reconcile()).resolves.toBe('admitted'));
            const settlements = sessionSocket.emitWithAck.mock.calls.filter(([event]) => event === 'session-pending-admission-settlement-v1');
            expect(settlements).toEqual([[expect.anything(), expect.objectContaining({ decision: expect.objectContaining({ kind: 'admit' }) })]]);
            expect(JSON.stringify(settlements)).not.toContain('autonomousCheckIn');
        }
        expect(reads.mock.calls.some(([url]) => String(url).includes('/account/settings'))).toBe(false);
        if (transport === 'observation') {
            refreshFailure = undefined;
            projection = { ...projection, settingsVersion: 7, coordinationAutonomousCheckIn: { afterTurns: 11 } };
            userSocket.trigger('update', update({ t: 'account-settings-changed', settingsVersion: 7 }, 'requester-settings-recovered'));
            await vi.waitFor(() => expect(client.getProtectedSessionSettings()).toEqual(projection));
            await expect(reconcile()).resolves.toBe('admitted');
            expect(sessionSocket.emitWithAck).toHaveBeenCalledWith('session-pending-admission-settlement-v1',
                expect.objectContaining({ decision: expect.objectContaining({ kind: 'admit',
                    validation: expect.objectContaining({ autonomousCheckIn: { afterTurns: 11 } }),
                }) }));
        }
    });

    it('classifies a live Account hint through the changes owner before demanding unrelated catalogs', async () => {
        const credentials = { token: 'fake-token', encryption: null } as const;
        readStoredCredentialsMock.mockResolvedValue(credentials);
        setActiveAccountSettingsSnapshot({ source: 'network', rawSettings: {}, settings: accountSettingsParse({}),
            settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
            promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] } });
        const firstChangeRead = deferred<void>();
        let changeReads = 0;
        let catalogChanged = false;
        const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/profile') return { status: 200, data: { id: 'account-1' } };
            if (path === '/v2/changes') {
                changeReads++;
                if (changeReads === 1) await firstChangeRead.promise;
                return { status: 200, data: { nextCursor: catalogChanged ? 5 : 4, changes: [
                    catalogChanged
                        ? { cursor: 5, kind: 'account', entityId: buildPromptLibraryPhysicalKeyV1('role-overrides'), changedAt: 2 }
                        : { cursor: 4, kind: 'session', entityId: 'another-session', changedAt: 1 },
                ] } };
            }
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
                mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
            if (path === '/v1/account/entity-rows/prompt-library') return { status: 200, data: {
                status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 2, content: { t: 'plain',
                    v: key === 'role-overrides' ? { key, value: { v: 1, overrides: { builder: { roleId: 'builder', workspaceWrites: 'deny' } } } }
                        : emptyPromptLibraryRecordV1(key) } })),
            } };
            if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
            if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
            if (path === '/v1/account/entity-rows/profiles/transfer') return { status: 200, data: { status: 'absent' } };
            return { status: 404, data: {} };
        });
        // Online precedes the initial connection's recovery work. Start this
        // live-hint cost measurement after that independently owned read ends.
        const connected = deferred<void>();
        const { client, userSocket } = createClient({ onSessionFollowInvalidated: () => connected.resolve() });
        await vi.waitFor(() => expect((client as never as { currentConnectionState: { phase: string } }).currentConnectionState.phase).toBe('online'));
        await connected.promise;
        process.env.HAPPY_ENABLE_V2_CHANGES = 'true';
        userSocket.trigger('update', update({ t: 'account-change' }, 'unrelated-account-hint'));
        await vi.waitFor(() => expect(get.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v2/changes')).toHaveLength(1));
        userSocket.trigger('update', update({ t: 'account-change' }, 'overlapping-hint-1'));
        userSocket.trigger('update', update({ t: 'account-change' }, 'overlapping-hint-2'));
        firstChangeRead.resolve();
        await vi.waitFor(() => expect(changeReads).toBe(2));
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(changeReads).toBe(2);
        expect(get.mock.calls.map(([url]) => new URL(String(url)).pathname)
            .filter(path => path.includes('/entity-rows/') || path.includes('/settings/history') || path.includes('/encryption/currentness'))).toEqual([]);
        catalogChanged = true;
        userSocket.trigger('update', update({ t: 'account-change' }, 'role-catalog-hint'));
        await vi.waitFor(() => {
            const snapshot = getActiveAccountSettingsSnapshot();
            expect(snapshot && readAccountRoleOverridesFromSnapshot(snapshot))
                .toMatchObject({ status: 'ready', overrides: { builder: { workspaceWrites: 'deny' } } });
        });
    });

    it('does not hydrate cold MCP or Prompt Library from a recovery wake alone', async () => {
        const credentials = { token: 'fake-token', encryption: null } as const;
        readStoredCredentialsMock.mockResolvedValue(credentials);
        setActiveAccountSettingsSnapshot({ source: 'network', rawSettings: {}, settings: accountSettingsParse({}),
            settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
        const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
                mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
            if (path === '/v1/account/entity-rows/prompt-library') return { status: 200, data: {
                status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
                    content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })),
            } };
            return { status: 404, data: {} };
        });
        const { client } = createClient();
        const recovery = client as unknown as {
            refreshDemandedAccountCatalogs(catalogs: readonly ('mcpServers' | 'promptLibrary')[]): Promise<void>;
        };
        const snapshot = getActiveAccountSettingsSnapshot()!;
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
            serverHttpBaseUrl: client.getServerBinding().serverUrl, readSourceSnapshot: getActiveAccountSettingsSnapshot,
            isCurrent: async () => true });
        const unbind = client.bindPromptLibraryAccountOperation(() => operationContext);
        const catalogReads = () => get.mock.calls.map(([url]) => new URL(String(url)).pathname)
            .filter(path => path.includes('/entity-rows/'));

        await recovery.refreshDemandedAccountCatalogs(['mcpServers', 'promptLibrary']);
        expect(catalogReads()).toEqual([]);
        expect(getActiveAccountSettingsSnapshot()?.promptLibraryCatalog).toBeUndefined();

        await expect(prepareActivePromptLibraryRecord({ credentials, scopeKey: resolveAccountSettingsScopeKey(credentials),
            lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(), operationContext, key: 'skill-rules' }))
            .resolves.toMatchObject({ status: 'ready' });
        expect(catalogReads()).toEqual(['/v1/account/entity-rows/prompt-library']);
        expect(getActiveAccountSettingsSnapshot()?.promptLibraryCatalog).toBeUndefined();

        get.mockClear();
        await recovery.refreshDemandedAccountCatalogs(['mcpServers', 'promptLibrary']);
        expect(catalogReads()).toEqual(['/v1/account/entity-rows/prompt-library']);
        unbind();
    });

    afterEach(async () => {
        await Promise.allSettled([...clients].map((client) => client.close()));
        clients.clear();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        if (previousEnableV2Changes === undefined) delete process.env.HAPPY_ENABLE_V2_CHANGES;
        else process.env.HAPPY_ENABLE_V2_CHANGES = previousEnableV2Changes;
    });

    function createClient(options: Partial<ApiSessionClientOptions> = {}, sessionId?: string, token = 'fake-token',
        metadata?: ReturnType<typeof buildCommittedLaunchMetadata>) {
        const sessionSocket = createApiSessionSocketStub({ connected: true });
        const userSocket = createApiSessionSocketStub({ connected: true });
        // The managed Account stream opens its underlying socket on demand.
        // Bind the two transport fixtures by role, independent of connection order.
        bindApiSessionSocketMock(mockIo, sessionSocket);
        const accountTransport = createAccountSessionClientTransport(token);
        const client = createTestApiSessionClient(ApiSessionClient, token, createMockSession({
            ...(sessionId ? { id: sessionId } : {}),
            ...(metadata ? { metadata } : {}),
            pendingCount: 1,
            pendingVersion: 3,
            latestTurnStatus: 'in_progress',
        }), { localMachineId: 'machine', transport: { ...accountTransport,
            createAccountUpdatesSocket: () => userSocket,
            createSessionSocketTransport: binding => createSessionSocketTransport({ ...binding,
                token, serverUrl: accountTransport.serverUrl, accessKeyBinding: 'preestablished' }),
        }, ...options });
        clients.add(client);
        return { client, sessionSocket, userSocket };
    }

    it('retains the admitted quota choice for a retried input and reads a new choice on the next Send', async () => {
        const credentials = { token: 'fake-token', encryption: null } as const;
        const { client } = createClient();
        const publish = (mode: 'ask' | 'auto_wait', version: number) => {
            const rawSettings = { usageLimitRecoverySettingsV1: { v: 1, mode } };
            setActiveAccountSettingsSnapshot({
                source: 'network', rawSettings, settings: accountSettingsParse(rawSettings), settingsVersion: version,
                loadedAtMs: version, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
            });
        };
        const input = { localId: 'original', text: 'Work' };
        const http = vi.spyOn(axios, 'get').mockResolvedValue({ status: 404, data: {} });
        publish('auto_wait', 1);
        await client.captureUsageLimitRecoveryPreference?.(input);
        expect(client.readAdmittedUsageLimitRecoveryPreference?.()).toBe('legacy_auto_wait');

        publish('ask', 2);
        await client.captureUsageLimitRecoveryPreference?.(input);
        expect(client.readAdmittedUsageLimitRecoveryPreference?.()).toBe('legacy_auto_wait');
        await client.captureUsageLimitRecoveryPreference?.({ ...input, localId: 'new-send' });
        expect(client.readAdmittedUsageLimitRecoveryPreference?.()).toBe('legacy_ask');

        const rawSettings = { usageLimitRecoveryPreference: 'unreadable', usageLimitRecoverySettingsV1: { mode: 'auto_wait' } };
        setActiveAccountSettingsSnapshot({
            source: 'network', rawSettings, settings: accountSettingsParse(rawSettings), settingsVersion: 3,
            loadedAtMs: 3, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
        });
        await client.captureUsageLimitRecoveryPreference?.({ ...input, localId: 'unreadable-send' });
        expect(client.readAdmittedUsageLimitRecoveryPreference?.()).toEqual({ status: 'repair_required', source: 'member' });
        expect(http.mock.calls.some(([url]) => new URL(String(url)).pathname === '/v2/account/settings')).toBe(false);
    });

    it.each([
        { choice: undefined, expected: 'inherit' },
        { choice: 'wait', expected: 'wait' },
    ])('admits $expected from the warm Session Account settings without refreshing them', async ({ choice, expected }) => {
        const credentials = { token: 'fake-token', encryption: null } as const;
        const rawSettings = choice === undefined ? {} : { usageLimitRecoveryPreference: choice };
        setActiveAccountSettingsSnapshot({
            source: 'cache', rawSettings, settings: accountSettingsParse(rawSettings), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
        });
        const http = vi.spyOn(axios, 'get').mockResolvedValue({ status: 404, data: {} });
        const { client } = createClient();
        await client.captureUsageLimitRecoveryPreference({ localId: 'warm-send', text: 'Work' });
        expect(client.readAdmittedUsageLimitRecoveryPreference()).toBe(expected);
        expect(http.mock.calls.some(([url]) => new URL(String(url)).pathname === '/v2/account/settings')).toBe(false);
    });

    it('uses the owner’s Account choice for a message from a shared editor', async () => {
        const credentials = { token: 'fake-token', encryption: null } as const;
        const rawSettings = { usageLimitRecoveryPreference: 'ask' };
        setActiveAccountSettingsSnapshot({
            source: 'cache', rawSettings, settings: accountSettingsParse(rawSettings), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
        });
        const { client } = createClient();
        const { ActionRequestAttributionV1Schema } = await import('@happier-dev/protocol/actions/actionRequestAttributionV1');
        await client.captureUsageLimitRecoveryPreference({
            localId: 'shared-send', text: 'Work',
            actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({
                requestRef: 'shared-send', requester: null, fromAnotherPerson: true,
                persona: { serverId: 'home', sessionId: client.sessionId }, origin: null,
            }),
        });
        expect(client.readAdmittedUsageLimitRecoveryPreference()).toBe('ask');
    });

    it('admits the automatic move when the warm Session has no Account settings or managed defaults to read', async () => {
        const { client } = createClient({ readManagedDefaults: async () => { throw new Error('Home unreachable'); } });
        await client.captureUsageLimitRecoveryPreference({ localId: 'warm-send', text: 'Work' });
        expect(client.readAdmittedUsageLimitRecoveryPreference()).toBe('inherit');
    });

    it('retains the refusal of an unreadable fixed Team quota choice over a cached Wait choice', async () => {
        const credentials = { token: 'fake-token', encryption: null } as const;
        const rawSettings = { usageLimitRecoveryPreference: 'wait' };
        setActiveAccountSettingsSnapshot({
            source: 'cache', rawSettings, settings: accountSettingsParse(rawSettings), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
        });
        const { client } = createClient({ readManagedDefaults: async () => ({ teamName: 'Engineering',
            teamDefaults: { team: { fixedSettings: { usageLimitRecoveryPreference: 'unreadable' } }, groups: {} },
        }) });
        await client.captureUsageLimitRecoveryPreference({ localId: 'warm-send', text: 'Work' });
        expect(client.readAdmittedUsageLimitRecoveryPreference()).toEqual({ status: 'repair_required', source: 'team' });
    });

    it('applies Bot quota changes on the next Send and honors a fixed Team choice', async () => {
        const credentials = { token: 'fake-token', encryption: null } as const;
        const rawSettings = { usageLimitRecoveryPreference: 'ask' };
        setActiveAccountSettingsSnapshot({
            source: 'network', rawSettings, settings: accountSettingsParse(rawSettings), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
        });
        const session = createMockSession();
        const bot = { ...session.metadata, work: { ...session.metadata.work, bot: { kind: 'bot' as const } } };
        const { client, userSocket } = createClient({ readManagedDefaults: async () => ({}) }, session.id, credentials.token, bot);
        const first = { localId: 'original', text: 'Work' };
        await client.captureUsageLimitRecoveryPreference(first);
        expect(client.readAdmittedUsageLimitRecoveryPreference()).toBe('ask');

        const edited = writeSessionBotSettingsV1(bot, { settings: { usageLimitRecoveryPreference: 'wait' } });
        userSocket.trigger('update', update({ t: 'update-session', id: session.id, metadata: {
            version: 1, value: encodeBase64(encrypt(session.encryptionKey, session.encryptionVariant, edited)),
        } }, 'bot-setting'));
        await client.captureUsageLimitRecoveryPreference(first);
        expect(client.readAdmittedUsageLimitRecoveryPreference()).toBe('ask');
        await client.captureUsageLimitRecoveryPreference({ ...first, localId: 'next-send' });
        expect(client.readAdmittedUsageLimitRecoveryPreference()).toBe('wait');

        const { client: teamBot } = createClient({
            readManagedDefaults: async () => ({ teamName: 'Engineering',
                teamDefaults: { team: { fixedSettings: { usageLimitRecoveryPreference: 'switch_then_wait' } }, groups: {} },
            }),
        }, 'team-bot', credentials.token, edited);
        await teamBot.captureUsageLimitRecoveryPreference({ localId: 'team-send', text: 'Work' });
        expect(teamBot.readAdmittedUsageLimitRecoveryPreference()).toBe('switch_then_wait');
    });

    it("uses the Project quota choice ahead of the member choice on the next Send", async () => {
        const credentials = { token: "fake-token", encryption: null } as const;
        const rawSettings = { usageLimitRecoveryPreference: "ask" };
        setActiveAccountSettingsSnapshot({
            source: "network", rawSettings, settings: accountSettingsParse(rawSettings), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
        });
        const { client } = createClient({
            readManagedDefaults: async () => ({ projectDefaults: { settings: { usageLimitRecoveryPreference: "wait" } } }),
        });
        await client.captureUsageLimitRecoveryPreference({ localId: "project-send", text: "Work" });
        expect(client.readAdmittedUsageLimitRecoveryPreference()).toBe("wait");
    });

    it('honors the installed company quota lock when the Session settings read fails', async () => {
        const previousPolicy = configuration.organizationPolicy;
        Object.defineProperty(configuration, 'organizationPolicy', { configurable: true, value: {
            status: 'loaded', policy: { schemaVersion: 2, organization: 'Example',
                sessionDefaults: { locked: true, values: { settings: { usageLimitRecoveryPreference: 'wait' } } } },
        } });
        try {
            const { client } = createClient({ readManagedDefaults: async () => { throw new Error('Home unreachable'); } });
            await client.captureUsageLimitRecoveryPreference?.({ localId: 'company-send', text: 'Work' });
            expect(client.readAdmittedUsageLimitRecoveryPreference?.()).toBe('wait');
        } finally {
            Object.defineProperty(configuration, 'organizationPolicy', { configurable: true, value: previousPolicy });
        }
    });

    it('reads the originating Discussion check-in choice under current Account authority', async () => {
        const credentials = { token: 'fake-token', encryption: null } as const;
        readStoredCredentialsMock.mockResolvedValue(credentials);
        let override: Readonly<{ afterTurns: number | null }> | undefined | null;
        const readDiscussionAutonomousCheckIn = vi.fn(async () => override);
        const { client } = createClient({ readDiscussionAutonomousCheckIn,
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                features: { sessions: { enabled: true, autonomousExchange: { enabled: true } } }, capabilities: {},
            }) }) });
        setActiveAccountSettingsSnapshot({ source: 'network', rawSettings: {}, settings: accountSettingsParse({}),
            settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
        const reader = client as unknown as { readCurrentAutonomousCheckIn(origin?: { serverId: string; discussionId: string }): Promise<unknown> };
        const origin = { serverId: client.getServerBinding().serverId, discussionId: 'discussion' };
        for (const afterTurns of [null, 12, undefined]) {
            override = afterTurns === undefined ? undefined : { afterTurns };
            expect(await reader.readCurrentAutonomousCheckIn(origin)).toEqual({ afterTurns: afterTurns === undefined ? 5 : afterTurns });
            expect(readDiscussionAutonomousCheckIn).toHaveBeenCalledWith(origin);
            readDiscussionAutonomousCheckIn.mockClear();
        }
        expect(await reader.readCurrentAutonomousCheckIn()).toEqual({ afterTurns: 5 });
        expect(readDiscussionAutonomousCheckIn).not.toHaveBeenCalled();
        override = null;
        expect(await reader.readCurrentAutonomousCheckIn(origin)).toBeNull();
    });

    it('reads the receiving Session’s next repair limit from its Project and current raw Me', async () => {
        const credentials = { token: 'fake-token', encryption: null } as const;
        readStoredCredentialsMock.mockResolvedValue(credentials);
        const accountScope = resolveAccountSettingsScopeKey(credentials);
        const installedScope = resolveAccountSettingsScopeKey({ token: 'installed-token' });
        let version = 0;
        function publish(rawSettings: Record<string, unknown>, scopeKey = accountScope) {
            setActiveAccountSettingsSnapshot({ source: 'network', rawSettings, settings: accountSettingsParse(rawSettings),
                settingsVersion: ++version, loadedAtMs: version, settingsSecretsReadKeys: [], scopeKey });
        }

        const { client: receiving } = createClient({
            readManagedDefaults: async () => ({ teamDefaults: {
                team: { settings: { automaticFixRounds: { maxRounds: 6 } } }, groups: {},
            } }),
        }, 'repair-receiver');
        let projectMaxRounds = 2;
        const { client: otherProject } = createClient({
            readManagedDefaults: async () => ({ projectDefaults: { settings: { automaticFixRounds: { maxRounds: projectMaxRounds } } } }),
        }, 'repair-project');
        const { client: noChoices } = createClient({}, 'repair-default');

        publish({});
        expect(await noChoices.readCurrentAutomaticFixRounds()).toMatchObject({ status: 'available', source: 'default', value: { maxRounds: 3 } });
        expect(await receiving.readCurrentAutomaticFixRounds()).toMatchObject({ status: 'available', source: 'team', value: { maxRounds: 6 } });
        publish({ automaticFixRounds: { maxRounds: null } });
        expect(await receiving.readCurrentAutomaticFixRounds()).toMatchObject({ status: 'available', source: 'member', value: { maxRounds: null } });
        expect(await otherProject.readCurrentAutomaticFixRounds()).toMatchObject({ status: 'available', source: 'project', value: { maxRounds: 2 } });
        projectMaxRounds = 4;
        expect(await otherProject.readCurrentAutomaticFixRounds()).toMatchObject({ status: 'available', source: 'project', value: { maxRounds: 4 } });
        publish({ automaticFixRounds: { maxRounds: 0 } });
        expect(await receiving.readCurrentAutomaticFixRounds()).toMatchObject({ status: 'available', source: 'member', value: { maxRounds: 0 } });
        publish({ automaticFixRounds: { maxRounds: -1 } });
        expect(await receiving.readCurrentAutomaticFixRounds()).toMatchObject({ status: 'repair_required', source: 'member' });

        publish({ automaticFixRounds: { maxRounds: 42 } }, installedScope);
        expect(await receiving.readCurrentAutomaticFixRounds()).toMatchObject({ status: 'unavailable' });
    });

    it('uses the Project check-in, read once at the first Follow wake, then the Member and Team as nearer choices are cleared', async () => {
        const credentials = { token: 'fake-token', encryption: null } as const;
        readStoredCredentialsMock.mockResolvedValue(credentials);
        for (const [index, [defaults, memberChoice, expected]] of ([
            [{ personalProjectDefaults: { settings: { coordinationAutonomousCheckIn: { afterTurns: null } } } }, true, { afterTurns: null }],
            [{ projectDefaults: { settings: { coordinationAutonomousCheckIn: { afterTurns: 4 } } } }, true, { afterTurns: 4 }],
            [{ projectDefaults: { settings: { coordinationAutonomousCheckIn: { afterTurns: null } } },
                teamDefaults: { team: { fixedSettings: { coordinationAutonomousCheckIn: { afterTurns: 1 } } }, groups: {} } }, true, { afterTurns: 1 }],
            [{ projectDefaults: { settings: { coordinationAutonomousCheckIn: { afterTurns: 0 } } } }, true, { afterTurns: DEFAULT_AUTONOMOUS_EXCHANGE_AFTER_TURNS }],
            [{}, true, { afterTurns: 2 }],
            [{}, false, { afterTurns: 7 }],
        ] as const).entries()) {
            const rawSettings = memberChoice ? { coordinationAutonomousCheckIn: { afterTurns: 2 } } : {};
            setActiveAccountSettingsSnapshot({ source: 'network', rawSettings, settings: accountSettingsParse(rawSettings),
                settingsVersion: index + 1, loadedAtMs: index + 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
            const readManagedDefaults = vi.fn(async () => ({
                teamDefaults: { team: { settings: { coordinationAutonomousCheckIn: { afterTurns: 7 } } }, groups: {} },
                ...defaults,
            })).mockRejectedValueOnce(new Error('Home unreachable'));
            const { client, sessionSocket } = createClient({
                readManagedDefaults,
                getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                    features: { sessions: { enabled: true, autonomousExchange: { enabled: true } } }, capabilities: {},
                }) }),
            });
            let wakes = 0;
            sessionSocket.emitWithAck.mockImplementation(async (event: string, payload: unknown) => {
                if (event !== SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1) throw new Error(`Unexpected event ${event}`);
                const request = SessionFollowObservePendingRequestV1Schema.parse(payload);
                expect(request.wakeAdmission?.autonomousCheckIn).toEqual(wakes === 0 ? undefined : expected);
                return { ok: true, v: 1, sessionId: request.sessionId, publisherGeneration: '1',
                    currentSourceSessionIds: ['source'], observations: [],
                    wakeAdmission: { status: 'allowed', originatingDiscussion: null } };
            });
            const frontier = { transcriptSeq: 0, readyEventSeq: 0, agentStateVersion: 0, turn: null };
            expect(readManagedDefaults).not.toHaveBeenCalled();
            // A failed read holds only its own wake; a successful one serves every later wake.
            for (; wakes < 3; wakes++) {
                expect(await client.observePendingSessionFollow({ wakeAdmission: {
                    eventLocalId: `session-follow-wake:project-${wakes}`,
                    observations: [{ sourceSessionId: 'source', relation: 'follower', policy: { preset: 'everything' },
                        expected: frontier, consumed: { ...frontier, transcriptSeq: 1 } }],
                } })).toMatchObject({ wakeAdmission: { status: 'allowed' } });
            }
            expect(readManagedDefaults).toHaveBeenCalledTimes(2);
        }
    });

    it.each([
        { source: undefined, expected: [null, null, 4] },
        { source: 'preset', expected: [10, 10, 10] },
        { source: 'bot', expected: [10, 10, 10] },
        { source: 'request', expected: [10, 10, 10] },
        { source: 'bot settings', expected: [6, 6, 6] },
    ] as const)('uses the admitted $source choice or the next Project check-in after a settings push', async ({ source, expected }) => {
        const token = ['e30', Buffer.from(JSON.stringify({ sub: 'check-in-owner' })).toString('base64url'), 'fixture'].join('.');
        const credentials = { token, encryption: null } as const;
        readStoredCredentialsMock.mockResolvedValue(credentials);
        const rawSettings = { coordinationAutonomousCheckIn: { afterTurns: 2 } };
        setActiveAccountSettingsSnapshot({ source: 'network', rawSettings, settings: accountSettingsParse(rawSettings),
            settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
        let afterTurns: number | null = null;
        const readManagedDefaults = vi.fn(async () => ({
            projectDefaults: { settings: { coordinationAutonomousCheckIn: { afterTurns } } },
            teamDefaults: { team: { settings: { coordinationAutonomousCheckIn: { afterTurns: 7 } } }, groups: {} },
        }));
        const birth = source && resolveSessionBirthSettingsV1({
            nearer: [{ source: source === 'bot settings' ? 'preset' : source, settings: { coordinationAutonomousCheckIn: { afterTurns: 10 } } }],
            projectDefaults: { settings: { coordinationAutonomousCheckIn: { afterTurns: 4 } } },
            memberDefaults: { settings: rawSettings },
        }, {}, { record: {} });
        const launched = birth && JSON.parse(JSON.stringify(buildCommittedLaunchMetadata({
            options: { ...birth, sessionMessageCollect: projectSessionMessageCollectBirthV1(birth.sessionMessageCollect) },
        })));
        // What the person set on this Bot after it started.
        const metadata = source !== 'bot settings' ? launched
            : writeSessionBotSettingsV1({ ...launched, work: { ...launched.work, bot: { kind: 'bot' } } }, { settings: { coordinationAutonomousCheckIn: { afterTurns: 6 } } });
        const { client, userSocket, sessionSocket } = createClient({
            readManagedDefaults,
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                features: { sessions: { enabled: true, autonomousExchange: { enabled: true } } }, capabilities: {},
            }) }),
        }, 'managed-check-in', token, metadata);
        const admitted: Array<number | null | undefined> = [];
        sessionSocket.emitWithAck.mockImplementation(async (event: string, payload: unknown) => {
            if (event !== SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1) throw new Error(`Unexpected event ${event}`);
            const request = SessionFollowObservePendingRequestV1Schema.parse(payload);
            if (request.wakeAdmission) admitted.push(request.wakeAdmission.autonomousCheckIn?.afterTurns);
            return { ok: true, v: 1, sessionId: request.sessionId, publisherGeneration: '1',
                currentSourceSessionIds: ['source'], observations: [],
                wakeAdmission: { status: 'allowed', originatingDiscussion: null } };
        });
        const frontier = { transcriptSeq: 0, readyEventSeq: 0, agentStateVersion: 0, turn: null };
        const observe = (id: string) => client.observePendingSessionFollow({ wakeAdmission: {
            eventLocalId: `session-follow-wake:${id}`,
            observations: [{ sourceSessionId: 'source', relation: 'follower', policy: { preset: 'everything' },
                expected: frontier, consumed: { ...frontier, transcriptSeq: 1 } }],
        } });
        await client.observePendingSessionFollow({ inputLocalIds: ['ordinary-message'] });
        expect(readManagedDefaults).toHaveBeenCalledTimes(0);
        await observe('first');
        afterTurns = 4;
        userSocket.trigger('update', update({ t: 'account-change', entityIds: ['unrelated'] }, 'unrelated'));
        await observe('unrelated');
        userSocket.trigger('update', update({ t: 'account-change', entityIds: [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1] }, 'managed-settings'));
        await observe('next');
        expect(admitted).toEqual(expected);
        expect(readManagedDefaults).toHaveBeenCalledTimes(2);
    });

    // The live #1060 runner read a disk cache its daemon had just written, so Home
    // still served that same revision: a same-revision read must confirm it.
    it.each([
        { home: 'at the cached revision', version: 1, afterTurns: 3 },
        { home: 'ahead of the cache', version: 2, afterTurns: 9 },
    ])('confirms a disk-started receiver\'s check-in choice through Home once ($home) instead of waiting for a Settings write', async ({ version, afterTurns }) => {
        // A runner started within the cache TTL publishes disk Settings and never
        // reads Home on its own; Agent-sourced input then looped retryable until an
        // unrelated Account Settings write arrived (#1060 replay, 7 min).
        const credentials = { token: 'fake-token', encryption: null } as const;
        readStoredCredentialsMock.mockResolvedValue(credentials);
        const { client } = createClient({
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                features: { sessions: { enabled: true, autonomousExchange: { enabled: true } } }, capabilities: {},
            }) }) });
        const cached = { coordinationAutonomousCheckIn: { afterTurns: 3 } };
        setActiveAccountSettingsSnapshot({ source: 'cache', rawSettings: cached, settings: accountSettingsParse(cached),
            settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
        let homeAvailable = false;
        const settingsGet = vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (new URL(String(url)).pathname !== '/v2/account/settings') return { status: 404, data: {} };
            return homeAvailable
                ? { status: 200, data: { content: { t: 'plain', v: { coordinationAutonomousCheckIn: { afterTurns } } }, version } }
                : { status: 503, data: {} };
        });
        const settingsReads = () => settingsGet.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v2/account/settings').length;
        const reader = client as unknown as { readCurrentAutonomousCheckIn(): Promise<unknown> };

        // Home unreachable: still not current, so the caller keeps its retry.
        expect(await reader.readCurrentAutonomousCheckIn()).toBeNull();
        expect(getActiveAccountSettingsSnapshot()?.source).toBe('cache');

        homeAvailable = true;
        expect(await reader.readCurrentAutonomousCheckIn()).toEqual({ afterTurns });
        expect(getActiveAccountSettingsSnapshot()).toMatchObject({ source: 'network', settingsVersion: version });
        const readsAfterConfirmation = settingsReads();
        // Confirmed once: later inputs read the published snapshot, not Home.
        expect(await reader.readCurrentAutonomousCheckIn()).toEqual({ afterTurns });
        expect(settingsReads()).toBe(readsAfterConfirmation);
    });

    it.each(['network', 'cache'] as const)('admits a Discussion-origin Follow wake from %s settings despite an unrelated publication and holds unreadable origin policy', async source => {
        const credentials = { token: 'fake-token', encryption: null } as const;
        readStoredCredentialsMock.mockResolvedValue(credentials);
        let override: { afterTurns: number | null } | null | undefined = { afterTurns: null };
        const features = () => ({ status: 'ready' as const, features: FeaturesResponseSchema.parse({
            features: { sessions: { enabled: true, autonomousExchange: { enabled: true }, conversations: { enabled: true } },
                sharing: { enabled: true, session: { enabled: true } } }, capabilities: {},
        }) });
        let publishedUnrelatedPreference = false;
        let retireAccountDuringRead = false;
        let changeCheckInDuringRead = false;
        const requestDiscussion = vi.spyOn(axios, 'request').mockImplementation(async () => {
            if (retireAccountDuringRead) {
                const snapshot = getActiveAccountSettingsSnapshot()!;
                clearActiveAccountSettingsSnapshot();
                commitActiveAccountSettingsSnapshot({ ...snapshot, settingsVersion: snapshot.settingsVersion + 1 });
            }
            if (!publishedUnrelatedPreference) {
                publishedUnrelatedPreference = true;
                const snapshot = getActiveAccountSettingsSnapshot()!;
                const rawSettings = { ...snapshot.rawSettings, codexBackendMode: 'appServer' };
                commitActiveAccountSettingsSnapshot({ ...snapshot, rawSettings,
                    settings: accountSettingsParse(rawSettings), settingsVersion: snapshot.settingsVersion + 1 });
            }
            if (changeCheckInDuringRead) {
                changeCheckInDuringRead = false;
                const snapshot = getActiveAccountSettingsSnapshot()!;
                const rawSettings = { ...snapshot.rawSettings, coordinationAutonomousCheckIn: { afterTurns: null } };
                commitActiveAccountSettingsSnapshot({ ...snapshot, rawSettings,
                    settings: accountSettingsParse(rawSettings), settingsVersion: snapshot.settingsVersion + 1 });
            }
            return override === null
                ? { status: 503, data: {} }
                : { status: 200, data: { discussionId: 'originating-discussion',
                    settings: override === undefined ? {} : { coordination: { autonomousCheckIn: override } } } };
        });
        const { createDiscussionAutonomousCheckInReader } = await import('@/discussions/discussionActionDeps');
        const { configuration } = await import('@/configuration');
        const readDiscussionAutonomousCheckIn = createDiscussionAutonomousCheckInReader({ credentials,
            serverId: configuration.activeServerId, serverHttpBaseUrl: 'http://discussion-wake.test',
            resolveServerFeaturesSnapshot: features });
        const birth = resolveSessionBirthSettingsV1({
            nearer: [{ source: 'preset', settings: { coordinationAutonomousCheckIn: { afterTurns: 10 } } }],
        }, {}, { record: {} });
        const metadata = JSON.parse(JSON.stringify(buildCommittedLaunchMetadata({
            options: { startSettingsApplied: birth.startSettingsApplied },
        })));
        const { client, sessionSocket } = createClient({
            readDiscussionAutonomousCheckIn, getServerFeaturesSnapshot: features,
        }, 'discussion-check-in', credentials.token, metadata);
        setActiveAccountSettingsSnapshot({ source, rawSettings: {}, settings: accountSettingsParse({}),
            settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
        // The receiver may start from disk before its first network read. The
        // real publication owner must admit confirmation of that same revision.
        commitActiveAccountSettingsSnapshot({ ...getActiveAccountSettingsSnapshot()!, source: 'network', loadedAtMs: 2 });
        const settingsReads = vi.spyOn(axios, 'get');
        const origin = { serverId: client.getServerBinding().serverId, discussionId: 'originating-discussion' };
        let reportedOrigin: typeof origin | undefined = origin;
        // Home is the network boundary; keep the actual check-in reducer and
        // strict request parser under the real Session client's wake entry point.
        sessionSocket.emitWithAck.mockImplementation(async (event: string, payload: unknown) => {
            if (event !== SESSION_FOLLOW_OBSERVE_PENDING_EVENT_V1) throw new Error(`Unexpected event ${event}`);
            const request = SessionFollowObservePendingRequestV1Schema.parse(payload);
            const decision = request.wakeAdmission?.autonomousCheckIn
                ? readAutonomousExchangeAdmissionV1({ v: 1, observedStarts: 5, pauseAtStarts: null,
                    stopped: false, afterTurns: request.wakeAdmission.autonomousCheckIn.afterTurns }) : 'check_in';
            return { ok: true, v: 1, sessionId: request.sessionId, publisherGeneration: '1',
                currentSourceSessionIds: ['source'], observations: [], wakeAdmission: {
                    status: decision === 'allow' ? 'allowed' : 'held',
                    ...(decision === 'allow' ? {} : { code: 'autonomous_check_in' }),
                    ...(reportedOrigin ? { originatingDiscussion: reportedOrigin } : {}),
                } };
        });
        const frontier = { transcriptSeq: 0, readyEventSeq: 0, agentStateVersion: 0, turn: null };
        const options = { wakeAdmission: { eventLocalId: 'session-follow-wake:origin', observations: [{
            sourceSessionId: 'source', relation: 'follower' as const, policy: { preset: 'everything' as const },
            expected: frontier, consumed: { ...frontier, transcriptSeq: 1 },
        }] } };
        expect(await client.observePendingSessionFollow(options)).toMatchObject({ wakeAdmission: { status: 'allowed' } });
        expect(requestDiscussion).toHaveBeenCalledWith(expect.objectContaining({
            url: 'http://discussion-wake.test/v1/discussions/originating-discussion/settings?responderSlots=1',
        }));
        override = { afterTurns: 5 };
        expect(await client.observePendingSessionFollow(options)).toMatchObject({
            wakeAdmission: { status: 'held', code: 'autonomous_check_in' },
        });
        override = null;
        expect(await client.observePendingSessionFollow(options)).toMatchObject({
            wakeAdmission: { status: 'held', code: 'session_input_target_unavailable' },
        });
        // One canonical admitted snapshot supplies every wake. Reading check-in
        // must not reopen Account preferences per delivery or inventory its Sessions.
        expect(settingsReads.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v2/account/settings')).toHaveLength(0);
        reportedOrigin = undefined;
        override = { afterTurns: null };
        expect(await client.observePendingSessionFollow(options)).toMatchObject({
            wakeAdmission: { status: 'held', code: 'session_input_target_unavailable' },
        });
        reportedOrigin = origin;
        override = undefined;
        changeCheckInDuringRead = true;
        expect(await client.observePendingSessionFollow(options)).toMatchObject({
            wakeAdmission: { status: 'held', code: 'session_input_target_unavailable' },
        });
        override = { afterTurns: null };
        retireAccountDuringRead = true;
        expect(await client.observePendingSessionFollow(options)).toMatchObject({
            wakeAdmission: { status: 'held', code: 'session_input_target_unavailable' },
        });
    });

    it('fails malformed direct settings hints closed while unrelated runtime updates still apply', async () => {
        const { client, userSocket } = createClient();
        await vi.waitFor(() => expect((client as never as { currentConnectionState: { phase: string } }).currentConnectionState.phase).toBe('online'));
        await vi.waitFor(() => expect((client as never as { sessionSyncPendingInputServerContractResult: unknown }).sessionSyncPendingInputServerContractResult).not.toBeNull());
        const getSpy = vi.spyOn(axios, 'get');

        userSocket.trigger('update', update({
            t: 'account-settings-changed',
            settingsVersion: -1,
        }, 'malformed-settings'));
        const session = createMockSession();
        userSocket.trigger('update', update({
            t: 'update-session',
            id: session.id,
            metadata: {
                version: 1,
                value: encodeBase64(encrypt(session.encryptionKey, session.encryptionVariant, {
                    ...session.metadata,
                    path: '/tmp/fresh-after-failed-settings',
                })),
            },
        }, 'unrelated-session'));

        expect(getSpy).not.toHaveBeenCalled();
        expect(client.getMetadataSnapshot()?.path).toBe('/tmp/fresh-after-failed-settings');

        expect((client as never as { accountSettingsSyncBarrier: unknown }).accountSettingsSyncBarrier).not.toBeNull();

        getSpy.mockResolvedValue({ status: 200, data: { id: 'account-1' } } as never);
        const wake = vi.spyOn(client, 'wakePendingMaterialization');
        userSocket.trigger('update', update({
            t: 'update-account',
            id: 'wrong-account',
            settingsV2: { content: { t: 'plain', v: {} }, version: 1 },
        }, 'wrong-account-settings'));
        await (client as never as { accountSettingsSyncBarrier: Promise<boolean> }).accountSettingsSyncBarrier;
        expect(wake).not.toHaveBeenCalled();

        userSocket.trigger('update', update({
            t: 'update-account',
            id: 'account-1',
            settingsV2: {
                content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_foreground_ready' } },
                version: 2,
            },
        }, 'valid-account-settings'));
        await vi.waitFor(() => expect((client as never as { accountSettingsSyncBarrier: unknown }).accountSettingsSyncBarrier).toBeNull());
        expect(getActiveAccountSettingsSnapshot()).toMatchObject({ settingsVersion: 2 });
        // No message waited for this change.
        expect(wake).not.toHaveBeenCalled();
    });

    it('reads the settings again for the next message when they could not be read while the computer restarted', async () => {
        const projection = { settingsVersion: 4, sessionPendingQueueDeliveryTiming: 'after_foreground_ready' as const,
            readyIncludeMessageText: false };
        let computerIsBack = false;
        const readProtectedSessionSettings = vi.fn(async () => {
            if (!computerIsBack) throw new Error('The computer is restarting');
            return projection;
        });
        const connected = deferred<void>();
        const { client, userSocket, sessionSocket } = createClient({
            initialProtectedSessionSettings: projection, readProtectedSessionSettings,
            onSessionFollowInvalidated: () => connected.resolve(),
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                features: { sharing: { pendingQueueV2: { enabled: true } } },
                capabilities: { session: { pendingInput: { protocolVersion: 1 } } },
            }) }),
        });
        await connected.promise;
        sessionSocket.emitWithAck.mockImplementation(async (event: string) => {
            if (event === 'pending-materialize-next') return { ok: true, didMaterialize: false, pendingCount: 1,
                pendingBlockedCount: 0, pendingVersion: 3, localId: 'held-input', deferredReason: 'runtime_activity_unknown' };
            throw new Error('Unexpected socket event');
        });
        const wake = vi.spyOn(client, 'wakePendingMaterialization');
        const claim = () => client.materializeNextPendingMessageSafely({
            deliveryTiming: 'after_foreground_ready', reconcileWhenEmpty: 'force' });

        userSocket.trigger('reconnect');
        await vi.waitFor(() => expect(readProtectedSessionSettings).toHaveBeenCalledOnce());
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(client.getProtectedSessionSettings()).toBeNull();

        // Still away: the message waits, and the failed read does not repeat by itself.
        await claim();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(readProtectedSessionSettings).toHaveBeenCalledTimes(2);
        expect(wake).not.toHaveBeenCalled();

        computerIsBack = true;
        await claim();
        await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
        expect(client.getProtectedSessionSettings()).toEqual(projection);
        sessionSocket.emitWithAck.mockClear();
        await claim();
        expect(sessionSocket.emitWithAck).toHaveBeenCalledWith('pending-materialize-next',
            expect.not.objectContaining({ deliveryTiming: 'after_runtime_idle' }));
    });

    it('delivers the first message of an owner Session whose settings could not be read while the Home was away', async () => {
        let homeIsBack = false;
        const connected = deferred<void>();
        const { client, userSocket, sessionSocket } = createClient({
            onSessionFollowInvalidated: () => connected.resolve(),
            getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                features: { sharing: { pendingQueueV2: { enabled: true } } },
                capabilities: { session: { pendingInput: { protocolVersion: 1 } } },
            }) }),
        });
        await connected.promise;
        const settingsReads = () => http.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v2/account/settings').length;
        const http = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
            const { pathname } = new URL(String(url));
            if (pathname === '/v1/account/profile') return { status: 200, data: { id: 'account-1' } };
            if (pathname !== '/v2/account/settings') return { status: 404, data: {} };
            if (!homeIsBack) throw new Error('The Home is away');
            return { status: 200, data: { content: { t: 'plain', v: {
                sessionPendingQueueDeliveryTiming: 'after_foreground_ready' } }, version: 5 } };
        });
        sessionSocket.emitWithAck.mockImplementation(async (event: string) => {
            if (event === 'pending-materialize-next') return { ok: true, didMaterialize: false, pendingCount: 1,
                pendingBlockedCount: 0, pendingVersion: 1, localId: 'first-input', deferredReason: 'runtime_activity_unknown' };
            throw new Error('Unexpected socket event');
        });
        const wake = vi.spyOn(client, 'wakePendingMaterialization');
        const claim = () => client.materializeNextPendingMessageSafely({
            deliveryTiming: 'after_foreground_ready', reconcileWhenEmpty: 'force' });

        userSocket.trigger('update', update({ t: 'account-settings-changed', settingsVersion: 5 }, 'while-away'));
        await vi.waitFor(() => expect(settingsReads()).toBe(1));
        await new Promise<void>(resolve => setImmediate(resolve));

        // Still away: the message waits, and the failed read does not repeat by itself.
        await claim();
        await vi.waitFor(() => expect(settingsReads()).toBe(2));
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(settingsReads()).toBe(2);
        expect(wake).not.toHaveBeenCalled();

        homeIsBack = true;
        await Promise.all([claim(), claim()]);
        await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
        expect(settingsReads()).toBe(3);
        sessionSocket.emitWithAck.mockClear();
        await claim();
        expect(sessionSocket.emitWithAck).toHaveBeenCalledWith('pending-materialize-next',
            expect.not.objectContaining({ deliveryTiming: 'after_runtime_idle' }));
    });

    it.each(['ordinary', 'protected'] as const)('wakes Pending once when Settings convergence releases a blocked claim for %s Sessions', async (kind) => {
        const response = deferred<{ status: number; data: unknown }>();
        const connected = deferred<void>();
        const before = { sessionPendingQueueDeliveryTiming: 'after_foreground_ready' as const, analyticsOptOut: false };
        const projection = { settingsVersion: 4, sessionPendingQueueDeliveryTiming: before.sessionPendingQueueDeliveryTiming,
            readyIncludeMessageText: false };
        let observeSettings: Parameters<ObserveProtectedSessionLiveSettings>[0] | undefined;
        const protectedRpc = vi.fn(async () => { await response.promise; return { ...projection, settingsVersion: 5 }; });
        const features = FeaturesResponseSchema.parse({
            features: { sharing: { pendingQueueV2: { enabled: true } } },
            capabilities: { session: { pendingInput: { protocolVersion: 1 } } },
        });
        const { client, userSocket, sessionSocket } = createClient({
            getServerFeaturesSnapshot: () => ({ status: 'ready', features }),
            onSessionFollowInvalidated: () => connected.resolve(),
            ...(kind === 'protected' ? {
                initialProtectedSessionSettings: projection, readProtectedSessionSettings: protectedRpc,
                observeProtectedSessionSettings: (listener: Parameters<ObserveProtectedSessionLiveSettings>[0]) => {
                    observeSettings = listener;
                    listener(projection);
                    return () => {};
                },
            } : {}),
        });
        await connected.promise;
        const credentials = { token: 'fake-token', encryption: null } as const;
        if (kind === 'ordinary') setActiveAccountSettingsSnapshot({ source: 'network', rawSettings: before, settings: accountSettingsParse(before),
            settingsVersion: 4, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
        const http = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
            if (new URL(String(url)).pathname === '/v2/account/settings') return await response.promise;
            return { status: 404, data: {} };
        });
        const emitWithAck = sessionSocket.emitWithAck.getMockImplementation();
        sessionSocket.emitWithAck.mockImplementation(async (event: string, input: unknown) => {
            if (event !== 'pending-materialize-next') return await emitWithAck?.(event, input);
            return {
                ok: true, didMaterialize: false, pendingCount: 1, pendingBlockedCount: 0,
                pendingVersion: 3, localId: 'held-input', deferredReason: 'waiting_for_runtime_activity',
            };
        });
        const wake = vi.spyOn(client, 'wakePendingMaterialization');

        userSocket.trigger('update', update({ t: 'account-settings-changed', settingsVersion: 5 }, 'save-while-claiming'));
        if (kind === 'ordinary') await vi.waitFor(() => expect(http).toHaveBeenCalledWith(
            expect.stringContaining('/v2/account/settings'), expect.anything(),
        ));
        else await vi.waitFor(() => expect(client.getProtectedSessionSettings()).toBeNull());
        try {
            await expect(client.materializeNextPendingMessageSafely({
                deliveryTiming: 'after_foreground_ready', reconcileWhenEmpty: 'force',
            })).resolves.toEqual({ type: 'deferred', reason: 'runtime_activity_active' });
            expect(sessionSocket.emitWithAck).toHaveBeenCalledWith('pending-materialize-next', expect.objectContaining({
                deliveryTiming: 'after_runtime_idle',
            }));
            expect(wake).not.toHaveBeenCalled();
        } finally {
            response.resolve({
                status: 200, data: { content: { t: 'plain', v: { ...before, analyticsOptOut: true } },
                    version: 5 },
            });
            observeSettings?.({ ...projection, settingsVersion: 5 });
        }
        await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
        if (kind === 'protected') expect(protectedRpc).not.toHaveBeenCalled();
    });

    it("follows an encrypted guest's newer choices, and keeps the ones it has when their Account changes otherwise", async () => {
        const row = 'session.message.send' as const;
        const frame = (settingsVersion: number, choice: object) => ({ settingsVersion, readyIncludeMessageText: false, settingsWithheld: true as const,
            sessionPendingQueueDeliveryTiming: 'after_foreground_ready' as const,
            actionsSettingsV1: accountSettingsParse({ actionsSettingsV1: { v: 1, defaultsMigration: ACTIONS_SETTINGS_DEFAULTS_MIGRATION_V1, actions: { [row]: choice } } }).actionsSettingsV1 });
        const ask = { approvalRequiredSurfaces: ['agent'] };
        const off = { disabledSurfaces: ['agent'] };
        const connected = deferred<void>();
        let tell: Parameters<ObserveProtectedSessionLiveSettings>[0] = () => {};
        const { client, userSocket } = createClient({ authenticatedAccountId: 'account-1', onSessionFollowInvalidated: () => connected.resolve(),
            initialProtectedSessionSettings: frame(4, ask), readProtectedSessionSettings: async () => null,
            observeProtectedSessionSettings: (listener: typeof tell) => { tell = listener; listener(frame(4, ask)); return () => {}; } });
        await connected.promise;
        const chosen = () => client.getProtectedSessionSettings()?.actionsSettingsV1?.actions[row];
        expect(chosen()).toMatchObject(ask);
        // The Home announces a newer version that this computer can't read. The Agent keeps the choices it has.
        userSocket.trigger('update', update({ t: 'account-settings-changed', settingsVersion: 9 }, 'other-setting'));
        expect(chosen()).toMatchObject(ask);
        tell(frame(6, {}));
        expect(chosen()?.approvalRequiredSurfaces ?? []).toEqual([]);
        tell(frame(7, off));
        expect(chosen()).toMatchObject(off);
    });

    it('only clears the Settings barrier for the latest successful live settings event', async () => {
        const older = deferred<{ status: number; data: unknown }>();
        const newer = deferred<{ status: number; data: unknown }>();
        const responses = [older, newer];
        vi.spyOn(axios, 'get').mockImplementation(async (url) => {
            if (!String(url).endsWith('/v2/account/settings')) throw new Error(`Unexpected URL: ${String(url)}`);
            const response = responses.shift();
            if (!response) throw new Error('Unexpected settings request');
            return await response.promise as never;
        });
        const { client, userSocket } = createClient();
        await vi.waitFor(() => expect((client as never as { currentConnectionState: { phase: string } }).currentConnectionState.phase).toBe('online'));
        const wake = vi.spyOn(client, 'wakePendingMaterialization');

        userSocket.trigger('update', update({ t: 'account-settings-changed', settingsVersion: 3 }, 'older'));
        userSocket.trigger('update', update({ t: 'account-settings-changed', settingsVersion: 4 }, 'newer'));
        await vi.waitFor(() => expect(vi.mocked(axios.get).mock.calls
            .filter(([url]) => String(url).endsWith('/v2/account/settings'))).toHaveLength(2));

        newer.resolve({
            status: 200,
            data: {
                content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_foreground_ready' } },
                version: 4,
            },
        });
        await vi.waitFor(() => expect((client as never as { accountSettingsSyncBarrier: unknown }).accountSettingsSyncBarrier).toBeNull());

        older.resolve({
            status: 200,
            data: {
                content: { t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' } },
                version: 3,
            },
        });
        await Promise.resolve();
        await Promise.resolve();
        expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(4);
        expect(wake).not.toHaveBeenCalled();
    });

    it('does not let an older malformed event invalidate a newer observed settings refresh', async () => {
        const response = deferred<{ status: number; data: unknown }>();
        vi.spyOn(axios, 'get').mockImplementation(async (url) => {
            if (String(url).endsWith('/v2/account/settings')) return await response.promise as never;
            throw new Error(`Unexpected URL: ${String(url)}`);
        });
        const { client, userSocket } = createClient();
        await vi.waitFor(() => expect((client as never as { currentConnectionState: { phase: string } }).currentConnectionState.phase).toBe('online'));
        const wake = vi.spyOn(client, 'wakePendingMaterialization');

        userSocket.trigger('update', update({ t: 'account-settings-changed', settingsVersion: 5 }, 'newer-v5'));
        await vi.waitFor(() => expect(axios.get).toHaveBeenCalledTimes(1));
        userSocket.trigger('update', update({
            t: 'update-account',
            id: 'account-1',
            settingsV2: { content: { t: 'invalid-envelope' }, version: 4 },
        }, 'older-malformed-v4'));
        response.resolve({
            status: 200,
            data: { content: { t: 'plain', v: {} }, version: 5 },
        });

        await vi.waitFor(() => expect((client as never as { accountSettingsSyncBarrier: unknown }).accountSettingsSyncBarrier).toBeNull());
        expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(5);
        expect(wake).not.toHaveBeenCalled();
    });

    it('rejects reconnect convergence from a disconnected originating session socket', async () => {
        const settingsResponse = deferred<{ status: number; data: unknown }>();
        vi.spyOn(axios, 'get').mockImplementation(async (url) => {
            if (String(url).endsWith('/v1/account/profile')) {
                return { status: 200, data: { id: 'account-1' } } as never;
            }
            if (String(url).endsWith('/v2/account/settings')) return await settingsResponse.promise as never;
            throw new Error(`Unexpected URL: ${String(url)}`);
        });
        const { client, sessionSocket } = createClient();
        await vi.waitFor(() => expect((client as never as { currentConnectionState: { phase: string } }).currentConnectionState.phase).toBe('online'));
        const wake = vi.spyOn(client, 'wakePendingMaterialization');
        const refresh = (client as never as {
            refreshAccountSettingsForMinimumVersion: (version: number | null) => Promise<void>;
        }).refreshAccountSettingsForMinimumVersion(5);
        await vi.waitFor(() => expect(axios.get).toHaveBeenCalledWith(expect.stringContaining('/v2/account/settings'), expect.anything()));

        sessionSocket.connected = false;
        settingsResponse.resolve({
            status: 200,
            data: { content: { t: 'plain', v: {} }, version: 5 },
        });

        await expect(refresh).rejects.toThrow(/stale|source/i);
        expect(wake).not.toHaveBeenCalled();
        expect((client as never as { accountSettingsSyncBarrier: unknown }).accountSettingsSyncBarrier).not.toBeNull();
    });
});
