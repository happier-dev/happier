import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { McpServerCatalogEntryV1Schema, type McpServersSettingsV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { MCP_SIGN_IN_CONNECTED_SERVICE_REF_V1 } from '@happier-dev/protocol/mcp/oauth/mcpOAuthClientIdentityV1';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { act, createDeferred, renderHook, standardCleanup } from '@/dev/testkit';

const mocks = vi.hoisted(() => {
    const listeners = new Set<(state: Record<string, unknown>, prevState: Record<string, unknown>) => void>();
    let state: Record<string, unknown> = {
        profileScope: { serverId: 'srv-1', accountId: 'acc-1' },
        profile: { connectedAccountsV4: [] as unknown[] },
        settings: { ...machineAdministrationTargetPreferencesFixture({})},
        machines: {},
        machineListByServerId: {},
        machineListStatusByServerId: {},
        unrelatedTick: 0,
    };
    const fakeStore = Object.assign(
        (selector?: (s: Record<string, unknown>) => unknown) => (selector ? selector(state) : state),
        {
            getState: () => state,
            setState: (patch: Record<string, unknown>) => {
                const prev = state;
                state = { ...state, ...patch };
                for (const listener of listeners) listener(state, prev);
            },
            subscribe: (listener: (s: Record<string, unknown>, prev: Record<string, unknown>) => void) => {
                listeners.add(listener);
                return () => { listeners.delete(listener); };
            },
        },
    );
    const execute = vi.fn();
    const resolveMachineId = vi.fn<() => string | null>(() => 'm1');
    let lifetime: ActiveServerAccountScopeLifetime | null = null;
    return {
        listeners,
        fakeStore,
        execute,
        resolveMachineId,
        getLifetime: () => lifetime,
        setLifetime: (next: ActiveServerAccountScopeLifetime | null) => { lifetime = next; },
        resetState: () => {
            state = {
                profileScope: { serverId: 'srv-1', accountId: 'acc-1' },
                profile: { connectedAccountsV4: [] },
                settings: { ...machineAdministrationTargetPreferencesFixture({})},
                machines: {},
                machineListByServerId: {},
                machineListStatusByServerId: {},
                unrelatedTick: 0,
            };
        },
    };
});

vi.mock('@/sync/domains/state/storageStore', () => ({
    getStorage: () => mocks.fakeStore,
    storage: mocks.fakeStore,
    useStorage: mocks.fakeStore,
}));

vi.mock('@/sync/store/hooks', () => ({
    useActiveServerAccountScopeLifetime: () => mocks.getLifetime(),
}));

vi.mock('@/components/approvals/useMountedActionExecution', () => ({
    useMountedActionExecution: () => ({
        execute: mocks.execute,
        ready: true,
        isCurrent: () => mocks.getLifetime()?.isCurrent() ?? true,
    }),
}));

vi.mock('@/sync/ops/actions/mcpServerAdministrationTarget', () => ({
    resolveMcpServerAdministrationMachineId: () => mocks.resolveMachineId(),
}));

vi.mock('@/sync/domains/capabilities/reach/useReachProjection', () => ({
    useReachMachines: () => ({ machines: [{ machineId: 'm1', name: 'M1', online: true }] }),
}));

import { useMcpSignInGrantDiagnostics } from './useMcpSignInGrantDiagnostics';
import { useMcpSignInViewOf } from './useMcpSignInViewOf';
import { machineAdministrationTargetPreferencesFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';

function createTestLifetime(serverId: string, accountId: string) {
    let retired = false;
    const retireCallbacks = new Set<() => void>();
    const lifetime: ActiveServerAccountScopeLifetime = {
        scope: { serverId, accountId },
        isCurrent: () => !retired,
        onRetire: (cb) => {
            if (retired) { cb(); return { dispose() {} }; }
            retireCallbacks.add(cb);
            return { dispose() { retireCallbacks.delete(cb); } };
        },
    };
    return {
        lifetime,
        retire: () => {
            if (retired) return;
            retired = true;
            for (const cb of [...retireCallbacks]) cb();
            retireCallbacks.clear();
        },
    };
}

const makeGrant = (accountId: string, configRev = 'cfg-1', credChar = 'a') =>
    QualifiedConnectedAccountProfileV4Schema.parse({
        ref: { service: MCP_SIGN_IN_CONNECTED_SERVICE_REF_V1, accountId },
        status: 'connected',
        authenticationModeId: 'oauth',
        configurationReady: true,
        configurationRevision: configRev,
        revisionSemantics: 'revisioned',
        credentialRevision: `csr_${credChar.repeat(22)}`,
        scopes: ['read'],
    });

const makeConfigResult = (accountId: string, configRev: string) => ({
    ok: true,
    result: {
        target: { kind: 'account', account: { service: MCP_SIGN_IN_CONNECTED_SERVICE_REF_V1, accountId }, modeId: 'oauth' },
        mode: {
            id: 'oauth',
            kind: 'oauthAuthorizationCode',
            callbackUrl: 'https://cloud.happier.dev/oauth/mcp/callback',
            pkce: 'required',
            outcomeReconciliation: 'none',
        },
        configuration: {
            status: 'ready',
            revision: configRev,
            values: { serverId: accountId, resource: `https://${accountId}.example/mcp` },
            configuredSecretFieldIds: [],
            missingFieldIds: [],
        },
    },
});

describe('CM2-U1: useMcpSignInGrantDiagnostics cache, lifetime retirement & store subscription cost contract', () => {
    const scope = { serverId: 'srv-1', accountId: 'acc-1' };

    beforeEach(() => {
        mocks.resetState();
        mocks.execute.mockReset();
        mocks.resolveMachineId.mockReset();
        mocks.resolveMachineId.mockReturnValue('m1');
        mocks.listeners.clear();
    });

    afterEach(async () => {
        await standardCleanup();
        mocks.setLifetime(null);
    });

    it('shares in-flight reads and caches resolved diagnostics per (machineId, accountId, credentialRevision, configurationRevision) across mounts (remount 1 -> 0 RPCs)', async () => {
        const lt = createTestLifetime('srv-1', 'acc-1');
        mocks.setLifetime(lt.lifetime);
        const grant = makeGrant('linear', 'cfg-1', 'a');
        mocks.fakeStore.setState({ profile: { connectedAccountsV4: [grant] } });

        const deferred = createDeferred<ReturnType<typeof makeConfigResult>>();
        mocks.execute.mockImplementation(() => deferred.promise);

        const first = await renderHook(() => useMcpSignInGrantDiagnostics([grant], scope));
        const second = await renderHook(() => useMcpSignInGrantDiagnostics([grant], scope));

        await vi.waitFor(() => expect(mocks.execute).toHaveBeenCalledTimes(1));
        await act(async () => {
            deferred.resolve(makeConfigResult('linear', 'cfg-1'));
        });

        await vi.waitFor(() => expect(first.getCurrent().linear?.configuration?.configuration.revision).toBe('cfg-1'));
        await vi.waitFor(() => expect(second.getCurrent().linear?.configuration?.configuration.revision).toBe('cfg-1'));
        expect(mocks.execute).toHaveBeenCalledTimes(1);

        // Unmount both and remount: cache hit under same lifetime & revisions -> 0 new RPCs
        await first.unmount();
        await second.unmount();
        const third = await renderHook(() => useMcpSignInGrantDiagnostics([grant], scope));
        expect(third.getCurrent().linear?.configuration?.configuration.revision).toBe('cfg-1');
        expect(mocks.execute).toHaveBeenCalledTimes(1);
    });

    it('invalidates cache on credentialRevision or configurationRevision change and on lifetime.onRetire (account switch)', async () => {
        const lt1 = createTestLifetime('srv-1', 'acc-1');
        mocks.setLifetime(lt1.lifetime);
        const grant1 = makeGrant('linear', 'cfg-1', 'a');
        mocks.fakeStore.setState({ profile: { connectedAccountsV4: [grant1] } });
        mocks.execute.mockImplementation(async (_action: string, input: { target: { account: { accountId: string } } }) =>
            makeConfigResult(input.target.account.accountId, 'cfg-1'),
        );

        const hook1 = await renderHook(() => useMcpSignInGrantDiagnostics([grant1], scope));
        await vi.waitFor(() => expect(hook1.getCurrent().linear?.configuration?.configuration.revision).toBe('cfg-1'));
        expect(mocks.execute).toHaveBeenCalledTimes(1);

        // Configuration revision advance -> fresh read
        const grant2 = makeGrant('linear', 'cfg-2', 'a');
        mocks.fakeStore.setState({ profile: { connectedAccountsV4: [grant2] } });
        mocks.execute.mockImplementation(async () => makeConfigResult('linear', 'cfg-2'));
        const hook2 = await renderHook(() => useMcpSignInGrantDiagnostics([grant2], scope));
        await vi.waitFor(() => expect(hook2.getCurrent().linear?.configuration?.configuration.revision).toBe('cfg-2'));
        expect(mocks.execute).toHaveBeenCalledTimes(2);

        // Credential revision advance -> fresh read
        const grant3 = makeGrant('linear', 'cfg-2', 'b');
        mocks.fakeStore.setState({ profile: { connectedAccountsV4: [grant3] } });
        const hook3 = await renderHook(() => useMcpSignInGrantDiagnostics([grant3], scope));
        await vi.waitFor(() => expect(hook3.getCurrent().linear?.configuration?.configuration.revision).toBe('cfg-2'));
        expect(mocks.execute).toHaveBeenCalledTimes(3);

        // Retire lifetime -> cache cleared, fresh lifetime re-fetches even for same grant revision
        await hook1.unmount();
        await hook2.unmount();
        await hook3.unmount();
        lt1.retire();
        const lt2 = createTestLifetime('srv-1', 'acc-1');
        mocks.setLifetime(lt2.lifetime);
        const hook4 = await renderHook(() => useMcpSignInGrantDiagnostics([grant3], scope));
        await vi.waitFor(() => expect(hook4.getCurrent().linear?.configuration?.configuration.revision).toBe('cfg-2'));
        expect(mocks.execute).toHaveBeenCalledTimes(4);
    });

    it('does not re-evaluate administration machine on unrelated store updates (N -> 0 wasted resolves)', async () => {
        const lt = createTestLifetime('srv-1', 'acc-1');
        mocks.setLifetime(lt.lifetime);
        const grant = makeGrant('linear', 'cfg-1', 'a');
        mocks.fakeStore.setState({ profile: { connectedAccountsV4: [grant] } });
        mocks.execute.mockResolvedValue(makeConfigResult('linear', 'cfg-1'));

        const hook = await renderHook(() => useMcpSignInGrantDiagnostics([grant], scope));
        await vi.waitFor(() => expect(hook.getCurrent().linear?.configuration?.configuration.revision).toBe('cfg-1'));
        const baselineCalls = mocks.resolveMachineId.mock.calls.length;

        // 25 unrelated store updates (e.g. sessions/messages/typing)
        for (let i = 1; i <= 25; i += 1) {
            mocks.fakeStore.setState({ unrelatedTick: i });
        }
        expect(mocks.resolveMachineId.mock.calls.length - baselineCalls).toBe(0);
    });

    it('useMcpSignInViewOf indexes settings.servers into a Map instead of O(N) scanning per lookup', async () => {
        const lt = createTestLifetime('srv-1', 'acc-1');
        mocks.setLifetime(lt.lifetime);
        const servers = Array.from({ length: 100 }, (_, i) =>
            McpServerCatalogEntryV1Schema.parse({
                id: `srv-${i}`,
                name: `srv-${i}`,
                transport: 'http',
                env: {},
                createdAt: 1,
                updatedAt: 1,
                remote: { url: `https://srv-${i}.example/mcp`, headers: {}, auth: { kind: 'oauth' } },
            }),
        );
        const findSpy = vi.spyOn(servers, 'find');
        const settings: McpServersSettingsV1 = { v: 1, servers, bindings: [] };
        const hook = await renderHook(() => useMcpSignInViewOf(settings, scope));
        const signInOf = hook.getCurrent();

        for (const s of servers) {
            expect(signInOf(s.id)).not.toBeNull();
        }
        expect(signInOf('missing')).toBeNull();
        // O(N) Map indexing means zero `.find()` scans per lookup (100 -> 0)
        expect(findSpy).toHaveBeenCalledTimes(0);
    });
});
