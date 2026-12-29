import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { PluginSettingsContributionV2Schema } from '@happier-dev/protocol';
import { projectPluginSettingsContributionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { CLAUDE_AGENT_SETTINGS_CONTRIBUTION } from '../../../../../../../packages/plugins/claude/src/agentSettings/definition';
import { resolveClaudeNativeLaunchSettings } from '../../../../../../../packages/plugins/claude/src/agent/runtime/launchSettings';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { mapV2EditableSettingsGroup, type PluginProjectionEditableSettingField } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';

import type {
    ScopedPluginSettingsAdapter,
    ScopedPluginSettingsField,
    ScopedPluginSettingsReadResult,
    ScopedPluginSettingsWriteResult,
} from './scopedPluginSettingsAdapter';
import { createAccountScopedPluginSettingsTransport, createScopedPluginSettingsAdapter } from './scopedPluginSettingsAdapter';
import {
    commitScopedPluginSettingsField,
    projectScopedPluginSettingsFields,
    type ScopedPluginSettingsProjection,
    type ScopedPluginSettingsProjectionState,
    useScopedPluginSettingsProjection,
} from './scopedPluginSettingsProjection';

const TARGET = Object.freeze({
    kind: 'daemon' as const,
    serverIdentityId: 'srv_settings_test',
    machineId: 'machine-1',
    serverId: 'server-1',
});
const ACCOUNT_TARGET = Object.freeze({
    kind: 'account' as const,
    serverIdentityId: 'server-identity-1',
});
const FIELDS = Object.freeze([
    { key: 'endpoint', redacted: false },
    { key: 'enabled', redacted: false },
]);
const GENERIC_FIELDS = Object.freeze([
    { key: 'endpoint', redacted: false, binding: { kind: 'direct' as const, settingId: 'endpoint' } },
]);
const DECLARATIVE_FIELDS = Object.freeze([
    { key: 'endpoint', redacted: false },
]);
const DECLARED_ENDPOINT_FIELD = Object.freeze({
    key: 'endpoint',
    control: 'text',
    valueType: 'string',
    valueSchema: { type: 'string' },
    title: 'Endpoint',
    secretCustody: null,
    redaction: 'none',
    clearWhenEmpty: 'persist',
    presentation: { control: 'text' },
} satisfies PluginProjectionEditableSettingField);
const DECLARED_GENERIC_ENDPOINT_FIELD = Object.freeze({
    ...DECLARED_ENDPOINT_FIELD,
    presentation: {
        control: 'text',
        binding: { kind: 'direct', settingId: 'endpoint' },
    },
} satisfies PluginProjectionEditableSettingField);
const DECLARED_GENERIC_FIELDS = Object.freeze([DECLARED_GENERIC_ENDPOINT_FIELD]);
const ACCOUNT_FIELDS = Object.freeze([
    { key: 'endpoint', redacted: false },
    { key: 'apiToken', redacted: true },
]);

function ready(
    values: Readonly<Record<string, unknown>>,
    revision: string,
): Extract<ScopedPluginSettingsReadResult, { status: 'ready' }> {
    return {
        status: 'ready',
        snapshot: {
            scope: { kind: 'daemon' },
            target: TARGET,
            revision: { kind: 'daemon', value: revision },
            values,
        },
    };
}

function readyAccount(input: Readonly<{
    endpoint: string;
    revision: number;
    secretState: 'configured' | 'missing';
}>): Extract<ScopedPluginSettingsReadResult, { status: 'ready' }> {
    return {
        status: 'ready',
        snapshot: {
            scope: { kind: 'account' },
            target: ACCOUNT_TARGET,
            revision: { kind: 'account', value: input.revision },
            values: { endpoint: input.endpoint },
            secretStates: { apiToken: input.secretState },
        },
    };
}

function readyAccountSecret(input: Readonly<{
    revision: number;
    secretState: 'configured' | 'missing';
}>): Extract<ScopedPluginSettingsReadResult, { status: 'ready' }> {
    return {
        status: 'ready',
        snapshot: {
            scope: { kind: 'account' },
            target: ACCOUNT_TARGET,
            revision: { kind: 'account-secret', value: input.revision },
            values: {},
            secretStates: { apiToken: input.secretState },
        },
    };
}

type TestAccountLifetime = ActiveServerAccountScopeLifetime & Readonly<{
    retire(): void;
}>;

function createAccountLifetime(accountId: string): TestAccountLifetime {
    let current = true;
    const cancellations = new Set<() => void>();
    const lifetime = {
        scope: Object.freeze({ serverId: 'server-profile-1', accountId }),
        isCurrent: () => current,
        onRetire(cancel: () => void) {
            if (!current) {
                cancel();
                return Object.freeze({ dispose(): void {} });
            }
            let disposed = false;
            cancellations.add(cancel);
            return Object.freeze({
                dispose(): void {
                    if (disposed) return;
                    disposed = true;
                    cancellations.delete(cancel);
                },
            });
        },
        retire(): void {
            if (!current) return;
            current = false;
            const pending = [...cancellations];
            cancellations.clear();
            for (const cancel of pending) cancel();
        },
    } satisfies TestAccountLifetime;
    return Object.freeze(lifetime);
}

const CURRENT_TEST_ACCOUNT_LIFETIME = createAccountLifetime('account-test-current');

function Harness(props: Readonly<{
    fields: readonly ScopedPluginSettingsField[];
    adapter: ScopedPluginSettingsAdapter;
    accountLifetime?: ActiveServerAccountScopeLifetime | null;
    enabled?: boolean;
    declaredFields?: readonly PluginProjectionEditableSettingField[];
    sourceLifetimeIdentity?: string;
    onProjection: (projection: ScopedPluginSettingsProjection) => void;
}>) {
    const projection = useScopedPluginSettingsProjection({
        pluginId: 'acme.settings',
        scope: { kind: 'daemon' },
        target: TARGET,
        accountLifetime: props.accountLifetime ?? CURRENT_TEST_ACCOUNT_LIFETIME,
        fields: props.fields,
        ...(props.declaredFields === undefined ? {} : {
            declaredFields: props.declaredFields,
        }),
        perActiveServerIdentityId: TARGET.serverIdentityId,
        ...(props.sourceLifetimeIdentity === undefined ? {} : {
            sourceLifetimeIdentity: props.sourceLifetimeIdentity,
        }),
        enabled: props.enabled ?? true,
        adapter: props.adapter,
    });
    props.onProjection(projection);
    return null;
}

function GenericSettingsHarness(props: Readonly<{
    adapter: ScopedPluginSettingsAdapter;
    onProjection: (projection: ScopedPluginSettingsProjection) => void;
}>) {
    return (
        <Harness
            adapter={props.adapter}
            fields={GENERIC_FIELDS}
            declaredFields={DECLARED_GENERIC_FIELDS}
            onProjection={props.onProjection}
        />
    );
}

function DeclarativeSettingsHarness(props: Readonly<{
    adapter: ScopedPluginSettingsAdapter;
    onProjection: (projection: ScopedPluginSettingsProjection) => void;
}>) {
    return (
        <Harness
            adapter={props.adapter}
            fields={DECLARATIVE_FIELDS}
            onProjection={props.onProjection}
        />
    );
}

function AccountSettingsHarness(props: Readonly<{
    adapter: ScopedPluginSettingsAdapter;
    lifetime: ActiveServerAccountScopeLifetime;
    onProjection: (projection: ScopedPluginSettingsProjection) => void;
}>) {
    const params = {
        pluginId: 'acme.settings',
        scope: { kind: 'account' as const },
        target: ACCOUNT_TARGET,
        fields: ACCOUNT_FIELDS,
        enabled: true,
        adapter: props.adapter,
        accountLifetime: props.lifetime,
        perActiveServerIdentityId: null,
    };
    const projection = useScopedPluginSettingsProjection(params);
    props.onProjection(projection);
    return null;
}

async function flush(): Promise<void> {
    await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
}

function projectionSlot(): ScopedPluginSettingsProjection | null {
    return null;
}

describe('useScopedPluginSettingsProjection', () => {
    it('wakes an Agent values subscriber only when its requested field changes', async () => {
        let endpoint = 'initial';
        let enabled = false;
        let revision = 1;
        let invalidate: () => void = () => { throw new Error('Daemon watch was not registered'); };
        const rpcAdapter = createScopedPluginSettingsAdapter({
            daemonGet: async () => ({ supported: true, snapshot: { protocolVersion: 1, pluginId: 'acme.settings',
                scope: { kind: 'daemon' }, revision: String(revision), values: { endpoint, enabled }, redactedKeys: [] } }),
            daemonSet: async () => ({ supported: false, reason: 'error' }),
            accountRead: async () => ({ status: 'unavailable', reason: 'transport' }),
            accountWrite: async () => ({ status: 'unavailable', reason: 'transport' }),
        });
        const adapter: ScopedPluginSettingsAdapter = {
            ...rpcAdapter,
            watch(input) {
                invalidate = input.onInvalidated;
                return { dispose() {} };
            },
        };
        const observedEndpoints: unknown[] = [];
        let observedEditor: ScopedPluginSettingsProjectionState | undefined;
        function AgentRuntimePrefs() {
            const subscription = { observe: 'values' as const };
            const { state } = useScopedPluginSettingsProjection({
                ...subscription,
                pluginId: 'acme.settings',
                scope: { kind: 'daemon' },
                target: TARGET,
                accountLifetime: CURRENT_TEST_ACCOUNT_LIFETIME,
                fields: DECLARATIVE_FIELDS,
                perActiveServerIdentityId: TARGET.serverIdentityId,
                enabled: true,
                adapter,
            });
            observedEndpoints.push(state.values.endpoint);
            return null;
        }
        await renderScreen(<>
            <AgentRuntimePrefs />
            <Harness fields={FIELDS} adapter={adapter} onProjection={({ state }) => { observedEditor = state; }} />
        </>);
        await flush();
        expect(observedEndpoints.at(-1)).toBe('initial');
        const baseline = observedEndpoints.length;

        enabled = true;
        revision = 2;
        await act(async () => { invalidate(); });
        expect(observedEditor?.values.enabled).toBe(true);
        expect(observedEditor?.revision).toEqual({ kind: 'daemon', value: '2' });
        expect(observedEndpoints).toHaveLength(baseline);

        endpoint = 'changed';
        revision = 3;
        await act(async () => { invalidate(); });
        expect(observedEndpoints.slice(baseline)).toEqual(['changed']);
    });

    it('keeps an unchanged field inventory quiet across parent commits and reads newly consumed fields', async () => {
        let reads = 0;
        // Mock only the daemon RPC; keep record inventory, adapter and projection real.
        const adapter = createScopedPluginSettingsAdapter({
            daemonGet: async () => {
                reads++;
                return { supported: true, snapshot: { protocolVersion: 1, pluginId: 'acme.settings',
                    scope: { kind: 'daemon' }, revision: String(reads), values: { endpoint: 'current' }, redactedKeys: [] } };
            },
            daemonSet: async () => ({ supported: false, reason: 'error' }),
            accountRead: async () => ({ status: 'unavailable', reason: 'transport' }),
            accountWrite: async () => ({ status: 'unavailable', reason: 'transport' }),
        });
        let projection: ScopedPluginSettingsProjection | null = projectionSlot();
        const observe = (next: ScopedPluginSettingsProjection) => { projection = next; };
        const screen = await renderScreen(<Harness fields={[]} adapter={adapter} onProjection={observe} />);
        const commits = vi.fn();
        const stop = screen.subscribe(commits);
        try {
            for (let publication = 0; publication < 5; publication++) {
                commits.mockClear();
                await screen.update(<Harness fields={[]} adapter={adapter} onProjection={observe} />);
                expect(commits).toHaveBeenCalledTimes(1);
            }
            expect(reads).toBe(0);
            await screen.update(<Harness fields={FIELDS} adapter={adapter} onProjection={observe} />);
            await flush();
            expect(projection?.state.values.endpoint).toBe('current');
            expect(reads).toBe(1);
            commits.mockClear();
            await screen.update(<Harness fields={FIELDS.map(field => ({ ...field })).reverse()} adapter={adapter} onProjection={observe} />);
            expect(commits).toHaveBeenCalledTimes(1);
            expect(reads).toBe(1);
            expect(projection?.state.values.endpoint).toBe('current');
        } finally { stop(); await screen.unmount(); }
    });

    it.each(['pause', 'unmount', 'source replacement'] as const)('cancels a non-replying daemon read on %s and reads afresh on return', async ending => {
        let cancelled = false;
        let calls = 0;
        const adapter = createScopedPluginSettingsAdapter({
            daemonGet: async (_machineId: string, options: Readonly<{ pluginId: string; signal?: AbortSignal }>) => {
                if (++calls === 1) return new Promise<never>((_resolve, reject) => {
                    options.signal?.addEventListener('abort', () => {
                        cancelled = true;
                        reject(new Error('aborted'));
                    }, { once: true });
                });
                return { supported: true, snapshot: { protocolVersion: 1, pluginId: 'acme.settings',
                    scope: { kind: 'daemon' }, revision: '2', values: { endpoint: 'current' }, redactedKeys: [] } };
            },
            daemonSet: async () => ({ supported: false, reason: 'error' }),
            accountRead: async () => ({ status: 'unavailable', reason: 'transport' }),
            accountWrite: async () => ({ status: 'unavailable', reason: 'transport' }),
        });
        let projection: ScopedPluginSettingsProjection | null = projectionSlot();
        const observe = (next: ScopedPluginSettingsProjection) => { projection = next; };
        let screen = await renderScreen(<Harness fields={FIELDS} adapter={adapter} sourceLifetimeIdentity="before" onProjection={observe} />);
        await flush();
        expect(projection?.state.loading).toBe(true);
        if (ending === 'unmount') await screen.unmount();
        else await screen.update(<Harness fields={FIELDS} adapter={adapter} enabled={ending !== 'pause'}
            sourceLifetimeIdentity={ending === 'source replacement' ? 'after' : 'before'} onProjection={observe} />);
        await flush();
        expect(cancelled).toBe(true);
        if (ending !== 'unmount') expect(projection?.state.loading).toBe(false);
        if (ending === 'unmount') screen = await renderScreen(<Harness fields={FIELDS} adapter={adapter} onProjection={observe} />);
        else if (ending === 'pause') await screen.update(<Harness fields={FIELDS} adapter={adapter} sourceLifetimeIdentity="before" onProjection={observe} />);
        await flush();
        expect(projection?.state.values.endpoint).toBe('current');
        expect(projection?.state.loading).toBe(false);
    });

    it('rejects a SavedSecret bind callback retained from a retired Account lifetime', async () => {
        const accountA = createAccountLifetime('account-a');
        const writeMock = vi.fn<ScopedPluginSettingsAdapter['write']>();
        const adapter: ScopedPluginSettingsAdapter = {
            read: vi.fn<ScopedPluginSettingsAdapter['read']>().mockResolvedValue(readyAccountSecret({
                revision: 41,
                secretState: 'missing',
            })),
            write: writeMock,
        };
        let projection: ScopedPluginSettingsProjection | null = projectionSlot();
        await renderScreen(
            <AccountSettingsHarness
                adapter={adapter}
                lifetime={accountA}
                onProjection={(next) => { projection = next; }}
            />,
        );
        await flush();

        expect(projection?.state.revision).toEqual({ kind: 'account-secret', value: 41 });
        const commitFromAccountA = projection!.commit;
        await act(async () => {
            accountA.retire();
        });

        await expect(commitFromAccountA({
            fieldId: 'apiToken',
            mutation: { kind: 'bind', savedSecretId: 'secret-owned-by-account-a' },
        })).resolves.toBeNull();
        expect(writeMock).not.toHaveBeenCalled();
    });

    it('never projects a retired Account snapshot into a same-server Account while its first read is deferred', async () => {
        const accountA = createAccountLifetime('account-a');
        const accountB = createAccountLifetime('account-b');
        const accountBRead = createDeferred<ScopedPluginSettingsReadResult>();
        const readMock = vi.fn<ScopedPluginSettingsAdapter['read']>()
            .mockResolvedValueOnce(readyAccount({
                endpoint: 'https://account-a.example.test',
                revision: 41,
                secretState: 'configured',
            }))
            .mockReturnValueOnce(accountBRead.promise);
        const adapter: ScopedPluginSettingsAdapter = {
            read: readMock,
            write: vi.fn<ScopedPluginSettingsAdapter['write']>(),
        };
        let accountAProjection: ScopedPluginSettingsProjection | null = projectionSlot();
        let accountBProjection: ScopedPluginSettingsProjection | null = projectionSlot();
        const accountBStates: ScopedPluginSettingsProjectionState[] = [];
        const accountAScreen = await renderScreen(
            <AccountSettingsHarness
                adapter={adapter}
                lifetime={accountA}
                onProjection={(projection) => { accountAProjection = projection; }}
            />,
        );
        await flush();

        expect(accountAProjection?.state).toMatchObject({
            values: { endpoint: 'https://account-a.example.test' },
            secretStates: { apiToken: 'configured' },
            revision: { kind: 'account', value: 41 },
            ready: true,
        });

        await act(async () => {
            accountA.retire();
        });
        expect(accountAProjection?.state).toMatchObject({
            values: {},
            secretStates: {},
            revision: null,
            ready: false,
        });
        await act(async () => {
            accountAScreen.tree.unmount();
        });
        await renderScreen(
            <AccountSettingsHarness
                adapter={adapter}
                lifetime={accountB}
                onProjection={(projection) => {
                    accountBProjection = projection;
                    accountBStates.push(projection.state);
                }}
            />,
        );

        expect(readMock).toHaveBeenCalledTimes(2);
        expect(accountBProjection?.state).toMatchObject({
            values: {},
            secretStates: {},
            revision: null,
            ready: false,
        });
        expect(accountBStates).not.toContainEqual(expect.objectContaining({
            values: expect.objectContaining({ endpoint: 'https://account-a.example.test' }),
        }));
        expect(accountBStates).not.toContainEqual(expect.objectContaining({
            secretStates: expect.objectContaining({ apiToken: 'configured' }),
        }));
        expect(accountBStates).not.toContainEqual(expect.objectContaining({
            revision: { kind: 'account', value: 41 },
        }));
        expect(accountBStates).not.toContainEqual(expect.objectContaining({ ready: true }));

        await act(async () => {
            accountBRead.resolve(readyAccount({
                endpoint: 'https://account-b.example.test',
                revision: 7,
                secretState: 'missing',
            }));
            await accountBRead.promise;
        });

        expect(accountBProjection?.state).toMatchObject({
            values: { endpoint: 'https://account-b.example.test' },
            secretStates: { apiToken: 'missing' },
            revision: { kind: 'account', value: 7 },
            ready: true,
        });
    });

    it('synchronously retires a daemon record for Account A before the same target can mount for Account B', async () => {
        const accountA = createAccountLifetime('account-a');
        const accountB = createAccountLifetime('account-b');
        const accountARefresh = createDeferred<ScopedPluginSettingsReadResult>();
        const accountBRead = createDeferred<ScopedPluginSettingsReadResult>();
        let accountAInvalidated: (() => void) | null = null;
        const accountAWatchDispose = vi.fn();
        const readMock = vi.fn<ScopedPluginSettingsAdapter['read']>()
            .mockResolvedValueOnce(ready({ endpoint: 'https://account-a.example.test' }, '1'))
            .mockReturnValueOnce(accountARefresh.promise)
            .mockReturnValueOnce(accountBRead.promise);
        const watchMock = vi.fn((input: Readonly<{ onInvalidated(): void }>) => {
            if (!accountAInvalidated) {
                accountAInvalidated = input.onInvalidated;
                return { dispose: accountAWatchDispose };
            }
            return { dispose: vi.fn() };
        });
        const adapter = {
            read: readMock,
            write: vi.fn<ScopedPluginSettingsAdapter['write']>(),
            watch: watchMock,
        } as ScopedPluginSettingsAdapter;
        let accountAProjection: ScopedPluginSettingsProjection | null = projectionSlot();
        let accountBProjection: ScopedPluginSettingsProjection | null = projectionSlot();
        const accountBStates: ScopedPluginSettingsProjectionState[] = [];
        const screen = await renderScreen(
            <Harness
                fields={GENERIC_FIELDS}
                adapter={adapter}
                accountLifetime={accountA}
                onProjection={(projection) => { accountAProjection = projection; }}
            />,
        );
        await flush();

        expect(accountAProjection?.state).toMatchObject({
            values: { endpoint: 'https://account-a.example.test' },
            revision: { kind: 'daemon', value: '1' },
            ready: true,
        });
        expect(accountAInvalidated).toBeTypeOf('function');
        await act(async () => {
            accountAInvalidated?.();
            await Promise.resolve();
        });
        expect(readMock).toHaveBeenCalledTimes(2);

        await act(async () => {
            accountA.retire();
        });
        expect(accountAWatchDispose).toHaveBeenCalledOnce();
        expect(accountAProjection?.state).toMatchObject({
            values: {},
            secretStates: {},
            revision: null,
            ready: false,
        });

        await act(async () => {
            accountAInvalidated?.();
            await Promise.resolve();
        });
        expect(readMock).toHaveBeenCalledTimes(2);

        await act(async () => {
            await screen.update(
                <Harness
                    fields={GENERIC_FIELDS}
                    adapter={adapter}
                    accountLifetime={accountB}
                    onProjection={(projection) => {
                        accountBProjection = projection;
                        accountBStates.push(projection.state);
                    }}
                />,
            );
        });
        await vi.waitFor(() => expect(readMock).toHaveBeenCalledTimes(3));

        expect(accountBProjection?.state).toMatchObject({
            values: {},
            secretStates: {},
            revision: null,
            ready: false,
        });
        expect(accountBStates).not.toContainEqual(expect.objectContaining({
            values: expect.objectContaining({ endpoint: 'https://account-a.example.test' }),
        }));

        await act(async () => {
            accountARefresh.resolve(ready({ endpoint: 'https://late-account-a.example.test' }, '2'));
            await accountARefresh.promise;
        });
        expect(accountBProjection?.state.values).not.toEqual({ endpoint: 'https://late-account-a.example.test' });

        await act(async () => {
            accountBRead.resolve(ready({ endpoint: 'https://account-b.example.test' }, '7'));
            await accountBRead.promise;
        });
        expect(accountBProjection?.state).toMatchObject({
            values: { endpoint: 'https://account-b.example.test' },
            revision: { kind: 'daemon', value: '7' },
            ready: true,
        });
    });

    it('recovers the mounted daemon Settings watch after a parked RPC is lost', async () => {
        const parked = createDeferred<never>();
        const recoveredPark = createDeferred<never>();
        const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
        const { watchMachinePluginSettingsChanges } = await import('@/sync/ops/machineContributionRegistryProjection');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
        const rpcModule = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
        let registrations = 0;
        let endpoint = 'Before';
        let revision = '0';
        const rpc = vi.spyOn(rpcModule, 'machineRpcWithServerScope').mockImplementation(
            createServerScopedMachineRpcBoundaryMock(async input => {
                if (input.method !== RPC_METHODS.DAEMON_PLUGIN_SETTINGS_WATCH) throw new Error('Unexpected RPC');
                if (!('knownRevision' in (input.payload as Record<string, unknown>))) {
                    registrations += 1;
                    return { status: 'ready', revision };
                }
                return registrations === 1 ? parked.promise : recoveredPark.promise;
            }).machineRpcWithServerScope,
        );
        const read = vi.fn<ScopedPluginSettingsAdapter['read']>(async () => ready({ endpoint }, revision));
        const adapter: ScopedPluginSettingsAdapter = {
            read,
            write: vi.fn<ScopedPluginSettingsAdapter['write']>(),
            watch: (input) => watchMachinePluginSettingsChanges(TARGET.machineId, {
                ...input, serverId: TARGET.serverId, serverIdentityId: TARGET.serverIdentityId,
            }),
        };
        let observed: ScopedPluginSettingsProjection | null = projectionSlot();
        const screen = await renderScreen(<GenericSettingsHarness adapter={adapter} onProjection={next => { observed = next; }} />);
        try {
            await vi.waitFor(() => {
                expect(observed?.state.values.endpoint).toBe('Before');
                expect(rpc).toHaveBeenCalledTimes(2);
            });
            await act(async () => parked.reject(new Error('Daemon transport closed')));
            await flush();
            expect(registrations).toBe(1);

            endpoint = 'Changed during reconnect';
            revision = '1';
            await act(async () => publishHomeAccountChange(TARGET.serverId, undefined, { source: 'connected' }));
            await vi.waitFor(() => expect(observed?.state.values.endpoint).toBe(endpoint));
            expect(registrations).toBe(2);
            expect(read).toHaveBeenCalledTimes(2);
        } finally {
            await screen.unmount();
            recoveredPark.reject(new Error('Test disposed'));
            await recoveredPark.promise.catch(() => {});
            rpc.mockRestore();
        }
    });

    it('shares one record watch and refreshes mounted generic and declarative consumers after an external mutation', async () => {
        let externalValue = 'Before';
        let externalRevision = '0';
        let onInvalidated: (() => void) | null = null;
        const readMock = vi.fn<ScopedPluginSettingsAdapter['read']>(() => Promise.resolve(
            ready({ endpoint: externalValue }, externalRevision),
        ));
        const watchMock = vi.fn((input: Readonly<{ onInvalidated(): void }>) => {
            onInvalidated = input.onInvalidated;
            return { dispose: vi.fn() };
        });
        const adapter = {
            read: readMock,
            write: vi.fn<ScopedPluginSettingsAdapter['write']>(),
            watch: watchMock,
        } as ScopedPluginSettingsAdapter;
        let generic: ScopedPluginSettingsProjection | null = projectionSlot();
        let declarative: ScopedPluginSettingsProjection | null = projectionSlot();

        await renderScreen(
            <>
                <GenericSettingsHarness adapter={adapter} onProjection={(next) => { generic = next; }} />
                <DeclarativeSettingsHarness adapter={adapter} onProjection={(next) => { declarative = next; }} />
            </>,
        );
        await flush();

        const readsBeforeExternalMutation = readMock.mock.calls.length;
        expect(readsBeforeExternalMutation).toBeGreaterThan(0);
        expect(watchMock).toHaveBeenCalledOnce();
        expect(generic?.state.values).toEqual({ endpoint: 'Before' });
        expect(declarative?.state.values).toEqual({ endpoint: 'Before' });

        externalValue = 'Changed elsewhere';
        externalRevision = '1';
        await act(async () => {
            onInvalidated?.();
        });
        await flush();

        expect(readMock).toHaveBeenCalledTimes(readsBeforeExternalMutation + 1);
        expect(generic?.state.values).toEqual({ endpoint: 'Changed elsewhere' });
        expect(declarative?.state.values).toEqual({ endpoint: 'Changed elsewhere' });
    });

    it('keeps generic and declarative ordinary controls on one field pending CAS owner', async () => {
        const pendingWrite = createDeferred<ScopedPluginSettingsWriteResult>();
        const writeMock = vi.fn<ScopedPluginSettingsAdapter['write']>()
            .mockReturnValueOnce(pendingWrite.promise);
        const adapter: ScopedPluginSettingsAdapter = {
            read: vi.fn<ScopedPluginSettingsAdapter['read']>().mockResolvedValue(
                ready({ endpoint: 'https://before.example.test' }, '0'),
            ),
            write: writeMock,
        };
        let generic: ScopedPluginSettingsProjection | null = projectionSlot();
        let declarative: ScopedPluginSettingsProjection | null = projectionSlot();

        await renderScreen(
            <>
                <GenericSettingsHarness adapter={adapter} onProjection={(next) => { generic = next; }} />
                <DeclarativeSettingsHarness adapter={adapter} onProjection={(next) => { declarative = next; }} />
            </>,
        );
        await flush();

        expect(generic?.fieldModels).toHaveLength(1);
        const genericField = generic!.fieldModels[0]!;
        expect(genericField.value).toBe('https://before.example.test');
        expect(declarative?.state.values.endpoint).toBe('https://before.example.test');

        let genericCommit: Promise<ScopedPluginSettingsWriteResult | null>;
        act(() => {
            genericCommit = generic!.fieldModels[0]!.commit({
                draft: 'https://changed.example.test',
            });
        });

        expect(writeMock).toHaveBeenCalledOnce();
        expect(writeMock).toHaveBeenCalledWith(expect.objectContaining({
            fieldId: 'endpoint',
            mutation: { kind: 'set', value: 'https://changed.example.test' },
            expectedRevision: { kind: 'daemon', value: '0' },
        }));
        expect(generic!.fieldModels[0]!.pending).toBe(true);
        expect(declarative!.state.writePending).toBe(true);
        let competingCommit: ScopedPluginSettingsWriteResult | null = null;
        await act(async () => {
            declarative!.setDraft('endpoint', 'https://competing.example.test');
            competingCommit = await declarative!.commit({
                fieldId: 'endpoint',
                mutation: { kind: 'set', value: 'https://competing.example.test' },
            });
        });
        expect(competingCommit).toBeNull();
        expect(writeMock).toHaveBeenCalledOnce();

        await act(async () => {
            pendingWrite.resolve(ready({ endpoint: 'https://changed.example.test' }, '1'));
            await genericCommit!;
        });
        expect(generic!.fieldModels[0]!.pending).toBe(false);
        expect(declarative!.state.writePending).toBe(false);
        expect(generic!.state).toMatchObject({
            values: { endpoint: 'https://changed.example.test' },
            revision: { kind: 'daemon', value: '1' },
        });
        expect(declarative!.state).toMatchObject({
            values: { endpoint: 'https://changed.example.test' },
            revision: { kind: 'daemon', value: '1' },
        });
    });

    it('saves Claude advanced options as JSON text and applies them on the next launch', async () => {
        const key = 'claudeRemoteAdvancedOptionsJson';
        const pluginId = 'happier.agent.claude';
        const definition = PluginSettingsContributionV2Schema.parse(CLAUDE_AGENT_SETTINGS_CONTRIBUTION);
        const group = mapV2EditableSettingsGroup(projectPluginSettingsContributionV2({ pluginId, definition }));
        const declaredFields = group.fields.filter(field => field.key === key);
        const fields = projectScopedPluginSettingsFields(declaredFields);
        let values: Readonly<Record<string, unknown>> = { [key]: '{old draft' };
        let revision = 1;
        const transport = createAccountScopedPluginSettingsTransport({
            async readRecord() { return { status: 'present', revision, values }; },
            async writeRecord(input) {
                values = input.values;
                return { status: 'updated', revision: ++revision };
            },
        });
        const adapter = createScopedPluginSettingsAdapter({
            accountRead: transport.read,
            accountWrite: transport.write,
            daemonGet: async () => { throw new Error('Wrong scope'); },
            daemonSet: async () => { throw new Error('Wrong scope'); },
        });
        const launch = () => resolveClaudeNativeLaunchSettings({
            settings: { snapshot: async () => ({ values }) },
            launchEnv: {},
            includeAdvancedOptions: true,
        });
        let projection: ScopedPluginSettingsProjection | null = projectionSlot();
        function ClaudeSettings() {
            projection = useScopedPluginSettingsProjection({
                pluginId, scope: { kind: 'account' }, target: ACCOUNT_TARGET,
                accountLifetime: CURRENT_TEST_ACCOUNT_LIFETIME, fields, declaredFields,
                perActiveServerIdentityId: null, enabled: true, adapter,
            });
            return null;
        }
        await renderScreen(<ClaudeSettings />);
        await flush();
        const field = () => projection!.fieldModels[0]!;
        const save = async (draft: string) => {
            await act(async () => { await field().commit({ draft }); });
        };

        expect(field().draft).toBe('{old draft');
        await save('{new draft');
        expect(field()).toMatchObject({ draft: '{new draft', error: 'failed' });
        expect(values[key]).toBe('{old draft');

        const valid = '{ "maxBudgetUsd": 4.5 }';
        await save(valid);
        expect(values[key]).toBe(valid);
        await expect(launch()).resolves.toMatchObject({ advancedOptions: { maxBudgetUsd: 4.5 } });

        await save('[]');
        expect(field().error).toBe('failed');
        expect(values[key]).toBe(valid);
        await save('');
        expect(values[key]).toBe('');
        await expect(launch()).resolves.toMatchObject({ advancedOptions: {} });
    });

    it('refuses the captured declaration source before Account CAS when the same record is replaced during its read', async () => {
        const target = { kind: 'account' as const, serverIdentityId: 'srv_projection_source' };
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        let reads = 0;
        let writes = 0;
        let values: Readonly<Record<string, unknown>> = { endpoint: 'https://before.example' };
        const transport = createAccountScopedPluginSettingsTransport({
            async readRecord() {
                reads += 1;
                if (reads === 2) { entered.resolve(); await release.promise; }
                return { status: 'present', revision: 1, values };
            },
            async writeRecord(input) { writes += 1; values = input.values; return { status: 'updated', revision: 2 }; },
        });
        const adapter = createScopedPluginSettingsAdapter({ accountRead: transport.read, accountWrite: transport.write,
            daemonGet: async () => { throw new Error('Wrong scope'); }, daemonSet: async () => { throw new Error('Wrong scope'); } });
        let projection: ScopedPluginSettingsProjection | null = projectionSlot();
        function AccountSource(props: Readonly<{ source: string }>) {
            projection = useScopedPluginSettingsProjection({ pluginId: 'acme.settings', scope: { kind: 'account' }, target,
                accountLifetime: CURRENT_TEST_ACCOUNT_LIFETIME, fields: GENERIC_FIELDS, declaredFields: DECLARED_GENERIC_FIELDS,
                sourceLifetimeIdentity: props.source, perActiveServerIdentityId: null, enabled: true, adapter });
            return null;
        }
        const screen = await renderScreen(<AccountSource source="source-a" />);
        await flush();
        let pending!: Promise<ScopedPluginSettingsWriteResult | null>;
        act(() => { pending = projection!.commit({ fieldId: 'endpoint', mutation: { kind: 'set', value: 'https://old-intent.example' } }); });
        await entered.promise;
        await screen.update(<AccountSource source="source-b" />);
        await flush();
        await act(async () => { release.resolve(); await pending; });
        expect(writes).toBe(0);
        expect(values).toEqual({ endpoint: 'https://before.example' });
        await act(async () => { await projection!.commit({ fieldId: 'endpoint', mutation: { kind: 'set', value: 'https://new-intent.example' } }); });
        expect(writes).toBe(1);
        expect(values).toEqual({ endpoint: 'https://new-intent.example' });
    });

    it('keeps an ordinary draft visible but inert after its declaration source is replaced', async () => {
        const writeMock = vi.fn<ScopedPluginSettingsAdapter['write']>().mockResolvedValue(
            ready({ endpoint: 'https://replacement.example.test' }, '2'),
        );
        const adapter: ScopedPluginSettingsAdapter = {
            read: vi.fn<ScopedPluginSettingsAdapter['read']>()
                .mockResolvedValueOnce(ready({ endpoint: 'https://before.example.test' }, '0'))
                .mockResolvedValueOnce(ready({ endpoint: 'https://replacement.example.test' }, '1')),
            write: writeMock,
        };
        let projection: ScopedPluginSettingsProjection | null = projectionSlot();
        const screen = await renderScreen(
            <Harness
                fields={GENERIC_FIELDS}
                declaredFields={DECLARED_GENERIC_FIELDS}
                sourceLifetimeIdentity="generation-a"
                adapter={adapter}
                onProjection={(next) => { projection = next; }}
            />,
        );
        await flush();

        act(() => {
            projection!.fieldModels[0]!.setDraft('https://generation-a-draft.example.test');
        });
        expect(projection!.fieldModels[0]).toMatchObject({
            draft: 'https://generation-a-draft.example.test',
            dirty: true,
        });

        await act(async () => {
            await screen.update(
                <Harness
                    fields={GENERIC_FIELDS}
                    declaredFields={DECLARED_GENERIC_FIELDS}
                    sourceLifetimeIdentity="generation-b"
                    adapter={adapter}
                    onProjection={(next) => { projection = next; }}
                />,
            );
        });
        await flush();

        expect(projection!.fieldModels[0]).toMatchObject({
            value: 'https://replacement.example.test',
            draft: 'https://generation-a-draft.example.test',
            dirty: false,
        });
        await expect(projection!.fieldModels[0]!.commit()).resolves.toBeNull();
        expect(writeMock).not.toHaveBeenCalled();

        let currentCommit: Promise<ScopedPluginSettingsWriteResult | null>;
        act(() => {
            currentCommit = projection!.fieldModels[0]!.commit({
                draft: 'https://generation-b-draft.example.test',
            });
        });
        await act(async () => {
            await currentCommit!;
        });
        expect(writeMock).toHaveBeenCalledOnce();
        expect(writeMock).toHaveBeenCalledWith(expect.objectContaining({
            mutation: { kind: 'set', value: 'https://generation-b-draft.example.test' },
            expectedRevision: { kind: 'daemon', value: '1' },
        }));
    });

    it('adopts one adapter-owned safe readback while retaining an unknown write outcome', async () => {
        const readMock = vi.fn<ScopedPluginSettingsAdapter['read']>().mockResolvedValue(
            ready({ endpoint: 'https://before.example.test' }, '7'),
        );
        const writeMock = vi.fn<ScopedPluginSettingsAdapter['write']>().mockResolvedValue({
            status: 'outcomeUnknown',
            snapshot: ready({ endpoint: 'https://possibly-applied.example.test' }, '8').snapshot,
        });
        const adapter: ScopedPluginSettingsAdapter = { read: readMock, write: writeMock };
        let generic: ScopedPluginSettingsProjection | null = projectionSlot();

        await renderScreen(
            <GenericSettingsHarness adapter={adapter} onProjection={(next) => { generic = next; }} />,
        );
        await flush();

        let commit: Promise<ScopedPluginSettingsWriteResult | null>;
        act(() => {
            commit = generic!.fieldModels[0]!.commit({
                draft: 'https://possibly-applied.example.test',
            });
        });
        await act(async () => {
            await commit!;
        });

        expect(writeMock).toHaveBeenCalledOnce();
        // The adapter already performed the only safe readback. The shared
        // record adopts that snapshot and must not make a second recovery read.
        expect(readMock).toHaveBeenCalledOnce();
        expect(generic!.state).toMatchObject({
            values: { endpoint: 'https://possibly-applied.example.test' },
            revision: { kind: 'daemon', value: '8' },
            error: 'outcomeUnknown',
        });
        expect(generic!.fieldModels[0]!.error).toBe('outcomeUnknown');
    });

    it('refreshes a same-record declaration projection without letting an older field write overwrite a refreshed sibling', async () => {
        const refresh = createDeferred<ScopedPluginSettingsReadResult>();
        const write = createDeferred<ScopedPluginSettingsWriteResult>();
        const readMock = vi.fn<ScopedPluginSettingsAdapter['read']>()
            .mockResolvedValueOnce(ready({ endpoint: 'https://one.example.test', enabled: true }, '1'))
            .mockReturnValueOnce(refresh.promise);
        const writeMock = vi.fn<ScopedPluginSettingsAdapter['write']>()
            .mockReturnValueOnce(write.promise);
        const adapter: ScopedPluginSettingsAdapter = { read: readMock, write: writeMock };
        let projection: ScopedPluginSettingsProjection | null = projectionSlot();
        await renderScreen(
            <Harness fields={FIELDS} adapter={adapter} onProjection={(next) => { projection = next; }} />,
        );
        await flush();

        if (!projection) throw new Error('Expected scoped projection');
        let commit: Promise<ScopedPluginSettingsWriteResult | null>;
        act(() => {
            projection!.setDraft('endpoint', 'https://next.example.test');
            commit = projection!.commit({
                fieldId: 'endpoint',
                mutation: { kind: 'set', value: 'https://next.example.test' },
            });
        });
        expect(writeMock).toHaveBeenCalledOnce();

        let currentRefresh: Promise<void>;
        act(() => {
            currentRefresh = projection!.refresh();
        });
        expect(readMock).toHaveBeenCalledTimes(2);

        await act(async () => {
            refresh.resolve(ready({ endpoint: 'https://one.example.test', enabled: false }, '2'));
            await currentRefresh!;
        });
        expect(projection!.state.values).toEqual({ endpoint: 'https://one.example.test', enabled: false });
        expect(projection!.state.writePending).toBe(true);

        await act(async () => {
            write.resolve(ready({ endpoint: 'https://next.example.test', enabled: true }, '3'));
            await commit!;
        });
        expect(projection!.state.values).toEqual({ endpoint: 'https://next.example.test', enabled: false });
        expect(projection!.state.writePending).toBe(false);
    });

    it('does not retain a removed field draft or pending write when that declaration is later reintroduced', async () => {
        const removedFieldWrite = createDeferred<ScopedPluginSettingsWriteResult>();
        const reintroducedFieldWrite = createDeferred<ScopedPluginSettingsWriteResult>();
        const readMock = vi.fn<ScopedPluginSettingsAdapter['read']>()
            .mockResolvedValueOnce(ready({ endpoint: 'https://one.example.test', enabled: true }, '1'))
            .mockResolvedValueOnce(ready({ endpoint: 'https://two.example.test' }, '2'))
            .mockResolvedValueOnce(ready({ endpoint: 'https://three.example.test', enabled: true }, '3'));
        const writeMock = vi.fn<ScopedPluginSettingsAdapter['write']>()
            .mockReturnValueOnce(removedFieldWrite.promise)
            .mockReturnValueOnce(reintroducedFieldWrite.promise);
        const adapter: ScopedPluginSettingsAdapter = { read: readMock, write: writeMock };
        let projection: ScopedPluginSettingsProjection | null = projectionSlot();
        const screen = await renderScreen(
            <Harness fields={FIELDS} adapter={adapter} onProjection={(next) => { projection = next; }} />,
        );
        await flush();

        if (!projection) throw new Error('Expected scoped projection');
        let commit: Promise<ScopedPluginSettingsWriteResult | null>;
        act(() => {
            projection!.setDraft('enabled', false);
            commit = projection!.commit({ fieldId: 'enabled', mutation: { kind: 'set', value: false } });
        });

        await act(async () => {
            await screen.update(
                <Harness
                    fields={[FIELDS[0]!].map((field) => ({ ...field }))}
                    adapter={adapter}
                    onProjection={(next) => { projection = next; }}
                />,
            );
        });
        await flush();
        await act(async () => {
            await screen.update(
                <Harness
                    fields={FIELDS.map((field) => ({ ...field }))}
                    adapter={adapter}
                    onProjection={(next) => { projection = next; }}
                />,
            );
        });
        await flush();

        expect(readMock).toHaveBeenCalledTimes(3);
        expect(projection!.state.values).toEqual({ endpoint: 'https://three.example.test', enabled: true });
        expect(projection!.state.drafts).toMatchObject({ enabled: true });
        // The removed declaration retires only its own old write. A later
        // reintroduction is a fresh field lifetime, not a lock held by the
        // obsolete callback.
        expect(projection!.state.writePending).toBe(false);

        let currentCommit: Promise<ScopedPluginSettingsWriteResult | null>;
        act(() => {
            projection!.setDraft('enabled', false);
            currentCommit = projection!.commit({ fieldId: 'enabled', mutation: { kind: 'set', value: false } });
        });
        expect(writeMock).toHaveBeenCalledTimes(2);
        expect(projection!.state.writePending).toBe(true);

        let staleCompletion: ScopedPluginSettingsWriteResult | null = null;
        await act(async () => {
            removedFieldWrite.resolve(ready({ endpoint: 'https://one.example.test', enabled: false }, '4'));
            staleCompletion = await commit!;
        });
        expect(staleCompletion).toEqual({ status: 'applied', revision: { kind: 'daemon', value: '4' } });
        expect(projection!.state.writePending).toBe(true);
        expect(projection!.state.values).toEqual({ endpoint: 'https://three.example.test', enabled: true });

        await act(async () => {
            reintroducedFieldWrite.resolve(ready({ endpoint: 'https://three.example.test', enabled: false }, '4'));
            await currentCommit!;
        });
        expect(projection!.state.writePending).toBe(false);
        expect(projection!.state.values).toEqual({ endpoint: 'https://three.example.test', enabled: false });
    });

    it('rejects an overlapping write from a stale callback on the same record', async () => {
        const firstWrite = createDeferred<ScopedPluginSettingsWriteResult>();
        const readMock = vi.fn<ScopedPluginSettingsAdapter['read']>()
            .mockResolvedValueOnce(ready({ endpoint: 'https://before.example.test', enabled: true }, '0'));
        const writeMock = vi.fn<ScopedPluginSettingsAdapter['write']>()
            .mockReturnValueOnce(firstWrite.promise)
            .mockResolvedValueOnce(ready({ endpoint: 'https://unexpected.example.test', enabled: true }, '1'));
        const adapter: ScopedPluginSettingsAdapter = { read: readMock, write: writeMock };
        let projection: ScopedPluginSettingsProjection | null = projectionSlot();
        await renderScreen(
            <Harness fields={FIELDS} adapter={adapter} onProjection={(next) => { projection = next; }} />,
        );
        await flush();

        if (!projection) throw new Error('Expected scoped projection');
        let firstCommit: Promise<ScopedPluginSettingsWriteResult | null>;
        let staleCommit: Promise<ScopedPluginSettingsWriteResult | null>;
        act(() => {
            firstCommit = projection!.commit({
                fieldId: 'endpoint',
                mutation: { kind: 'set', value: 'https://first.example.test' },
            });
            // A renderer can retain an old callback even after the current
            // control becomes disabled. The shared record remains the one
            // serializing authority for that callback.
            staleCommit = projection!.commit({
                fieldId: 'endpoint',
                mutation: { kind: 'set', value: 'https://unexpected.example.test' },
            });
        });

        expect(writeMock).toHaveBeenCalledOnce();
        await expect(staleCommit!).resolves.toBeNull();

        await act(async () => {
            firstWrite.resolve(ready({ endpoint: 'https://first.example.test', enabled: true }, '1'));
            await firstCommit!;
        });
        expect(projection!.state.values).toEqual({ endpoint: 'https://first.example.test', enabled: true });
    });

    it('serializes an imperative field writer with the mounted scoped record owner', async () => {
        const mountedWrite = createDeferred<ScopedPluginSettingsWriteResult>();
        const readMock = vi.fn<ScopedPluginSettingsAdapter['read']>()
            .mockResolvedValueOnce(ready({ endpoint: 'https://before.example.test' }, '0'));
        const writeMock = vi.fn<ScopedPluginSettingsAdapter['write']>()
            .mockReturnValueOnce(mountedWrite.promise);
        const adapter: ScopedPluginSettingsAdapter = { read: readMock, write: writeMock };
        let projection: ScopedPluginSettingsProjection | null = projectionSlot();
        await renderScreen(
            <Harness fields={GENERIC_FIELDS} adapter={adapter} onProjection={(next) => { projection = next; }} />,
        );
        await flush();

        let mountedCommit: Promise<ScopedPluginSettingsWriteResult | null>;
        act(() => {
            mountedCommit = projection!.commit({
                fieldId: 'endpoint',
                mutation: { kind: 'set', value: 'https://mounted.example.test' },
            });
        });

        let imperativeResult: ScopedPluginSettingsWriteResult | null = null;
        await act(async () => {
            imperativeResult = await commitScopedPluginSettingsField({
                pluginId: 'acme.settings',
                scope: { kind: 'daemon' },
                target: TARGET,
                accountLifetime: CURRENT_TEST_ACCOUNT_LIFETIME,
                fields: GENERIC_FIELDS,
                adapter,
                fieldId: 'endpoint',
                mutation: { kind: 'set', value: 'https://imperative.example.test' },
            });
        });

        expect(imperativeResult).toBeNull();
        expect(writeMock).toHaveBeenCalledOnce();

        await act(async () => {
            mountedWrite.resolve(ready({ endpoint: 'https://mounted.example.test' }, '1'));
            await mountedCommit!;
        });
        expect(projection!.state.values).toEqual({ endpoint: 'https://mounted.example.test' });
    });

    it('carries the owner\'s typed refusal on the failed field model and leaves a transport failure untyped', async () => {
        const readMock = vi.fn<ScopedPluginSettingsAdapter['read']>().mockResolvedValue(
            ready({ endpoint: 'https://before.example.test' }, '7'),
        );
        const writeMock = vi.fn<ScopedPluginSettingsAdapter['write']>()
            .mockResolvedValueOnce({ status: 'refused', errorCode: 'plugin_settings_invalid_value' })
            .mockResolvedValueOnce({ status: 'unavailable', reason: 'transport' });
        const adapter: ScopedPluginSettingsAdapter = { read: readMock, write: writeMock };
        let generic: ScopedPluginSettingsProjection | null = projectionSlot();

        await renderScreen(
            <GenericSettingsHarness adapter={adapter} onProjection={(next) => { generic = next; }} />,
        );
        await flush();

        for (const expectedCode of ['plugin_settings_invalid_value', null]) {
            let commit: Promise<ScopedPluginSettingsWriteResult | null>;
            act(() => { commit = generic!.fieldModels[0]!.commit({ draft: 'https://next.example.test' }); });
            await act(async () => { await commit!; });
            expect(generic!.fieldModels[0]).toMatchObject({ error: 'failed', errorCode: expectedCode });
        }
    });

    it('replaces a failed draft when one recovery read returns a newer authoritative revision', async () => {
        const readMock = vi.fn<ScopedPluginSettingsAdapter['read']>()
            .mockResolvedValueOnce(ready({ endpoint: 'https://before.example.test', enabled: true }, '0'))
            .mockResolvedValueOnce(ready({ endpoint: 'https://external.example.test', enabled: true }, '1'));
        const writeMock = vi.fn<ScopedPluginSettingsAdapter['write']>()
            .mockResolvedValueOnce({ status: 'unavailable', reason: 'transport' });
        const adapter: ScopedPluginSettingsAdapter = { read: readMock, write: writeMock };
        let projection: ScopedPluginSettingsProjection | null = projectionSlot();
        await renderScreen(
            <Harness fields={FIELDS} adapter={adapter} onProjection={(next) => { projection = next; }} />,
        );
        await flush();

        if (!projection) throw new Error('Expected scoped projection');
        let result: ScopedPluginSettingsWriteResult | null = null;
        await act(async () => {
            projection!.setDraft('endpoint', 'https://failed.example.test');
            result = await projection!.commit({
                fieldId: 'endpoint',
                mutation: { kind: 'set', value: 'https://failed.example.test' },
            });
        });

        expect(result).toEqual({ status: 'unavailable', reason: 'transport' });
        expect(readMock).toHaveBeenCalledTimes(2);
        expect(projection!.state.values).toEqual({ endpoint: 'https://external.example.test', enabled: true });
        expect(projection!.state.drafts).toMatchObject({ endpoint: 'https://external.example.test' });
        expect(projection!.state.error).toBe('failed');
    });

    it('retires a pending write when every subscriber loses current admission before reconnect', async () => {
        const staleWrite = createDeferred<ScopedPluginSettingsWriteResult>();
        const currentWrite = createDeferred<ScopedPluginSettingsWriteResult>();
        const readMock = vi.fn<ScopedPluginSettingsAdapter['read']>()
            .mockResolvedValueOnce(ready({ endpoint: 'https://before.example.test', enabled: true }, '0'))
            .mockResolvedValueOnce(ready({ endpoint: 'https://reconnected.example.test', enabled: true }, '1'));
        const writeMock = vi.fn<ScopedPluginSettingsAdapter['write']>()
            .mockReturnValueOnce(staleWrite.promise)
            .mockReturnValueOnce(currentWrite.promise);
        const adapter: ScopedPluginSettingsAdapter = { read: readMock, write: writeMock };
        let projection: ScopedPluginSettingsProjection | null = projectionSlot();
        const screen = await renderScreen(
            <Harness fields={FIELDS} adapter={adapter} enabled onProjection={(next) => { projection = next; }} />,
        );
        await flush();

        if (!projection) throw new Error('Expected scoped projection');
        let commit: Promise<ScopedPluginSettingsWriteResult | null>;
        act(() => {
            commit = projection!.commit({
                fieldId: 'endpoint',
                mutation: { kind: 'set', value: 'https://stale.example.test' },
            });
        });
        expect(writeMock).toHaveBeenCalledOnce();
        expect(projection!.state.writePending).toBe(true);

        await act(async () => {
            await screen.update(
                <Harness fields={FIELDS} adapter={adapter} enabled={false} onProjection={(next) => { projection = next; }} />,
            );
        });
        await flush();

        // Going offline retires the record's current authority. The old write
        // cannot keep a reconnected surface locked while its transport settles.
        expect(projection!.state.writePending).toBe(false);

        await act(async () => {
            await screen.update(
                <Harness fields={FIELDS} adapter={adapter} enabled onProjection={(next) => { projection = next; }} />,
            );
        });
        await flush();

        let currentCommit: Promise<ScopedPluginSettingsWriteResult | null>;
        act(() => {
            currentCommit = projection!.commit({
                fieldId: 'endpoint',
                mutation: { kind: 'set', value: 'https://current.example.test' },
            });
        });
        expect(writeMock).toHaveBeenCalledTimes(2);
        expect(projection!.state.writePending).toBe(true);

        let staleCompletion: ScopedPluginSettingsWriteResult | null = null;
        await act(async () => {
            staleWrite.resolve(ready({ endpoint: 'https://stale.example.test', enabled: true }, '2'));
            staleCompletion = await commit!;
        });

        expect(staleCompletion).toEqual({ status: 'applied', revision: { kind: 'daemon', value: '2' } });
        expect(projection!.state.writePending).toBe(true);
        expect(projection!.state.values).toEqual({ endpoint: 'https://reconnected.example.test', enabled: true });

        await act(async () => {
            currentWrite.resolve(ready({ endpoint: 'https://current.example.test', enabled: true }, '2'));
            await currentCommit!;
        });
        expect(projection!.state.writePending).toBe(false);
        expect(projection!.state.values).toEqual({ endpoint: 'https://current.example.test', enabled: true });
    });
});
