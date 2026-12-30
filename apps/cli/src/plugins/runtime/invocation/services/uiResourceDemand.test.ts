import { describe, expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { AccountKvTransaction, DaemonDatabaseStorageScope, PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { DATABASE_CAPTURE_WORKTREE_QUERIES_RESOURCE_ID_V1 } from '@happier-dev/plugin-sdk/database';
import {
    DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1,
    DatabaseCaptureResourceSnapshotV1Schema,
    databaseActionLocalIdV1,
} from '@happier-dev/database-protocol';
import { PluginHostAccessRequestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { DATABASE_CAPTURE_PLUGIN, captureMigrations } from '@happier-dev/plugins-telemetry';
import { createPluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';
import type { ResolvedResourceContribution } from '@/plugins/projection/registry/types';
import { createCaptureSqliteFixture } from '../../../../../../../packages/plugins/telemetry/src/testing/sqlite';
import { createStablePluginResourcesOwner } from './resources';
import { createStablePluginUiResourceWatchOwner } from './uiResourceWatch';

describe('authenticated Resource demand', () => {
    it('refreshes an open empty Worktree Queries view after capture is enabled and observes when it is disabled', async () => {
        const fixture = createCaptureSqliteFixture();
        const entries = new Map<string, { value: JsonValue; version: number }>();
        // Account KV and the daemon database are the host persistence boundaries.
        const kv: AccountKvTransaction = {
            async get<TValue extends JsonValue>(key: string) {
                const entry = entries.get(key);
                return entry ? { version: entry.version, value: entry.value as TValue } : null;
            },
            async set(key, value, options) {
                const previous = entries.get(key);
                expect(options.expectedVersion).toBe(previous?.version ?? 'absent');
                const version = (previous?.version ?? 0) + 1;
                entries.set(key, { value, version });
                return { version };
            },
            async delete() { throw new Error('Unexpected Account preference deletion'); },
        };
        const accountStorage: PluginAccountStorageScope = {
            kv: { ...kv, async list() { throw new Error('Unexpected Account preference enumeration'); },
                async transaction(run) { return await run(kv); } },
            collection() { throw new Error('Unexpected Account collection'); },
        };
        const unused = (): never => { throw new Error('Unexpected daemon KV operation'); };
        const daemonStorage: DaemonDatabaseStorageScope = { async database() { return fixture.db; },
            getMany: unused, async get() { return null; }, set: unused, delete: unused, consistency: unused, list: unused, transaction: unused };
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage: { ephemeral: daemonStorage, daemonSession: daemonStorage, daemon: daemonStorage, account: accountStorage } } });
        const lifetime = new AbortController();
        const project = { serverId: 'home', machineId: 'machine', projectId: 'project' };
        const source = { kind: 'worktree', ...project, workspaceId: 'worktree' } as const;
        const requesterAccount = { accountId: 'account' };
        const chosenMachine = { machineId: project.machineId, installationId: 'installation' };
        const resourceId = DATABASE_CAPTURE_WORKTREE_QUERIES_RESOURCE_ID_V1;
        const pluginId = DATABASE_CAPTURE_PLUGIN.manifest.id;
        const occurrenceId = 'capture-occurrence';
        const runtime = host.registration('resources', resourceId);
        if (!runtime) throw new Error('Expected the Worktree Queries resource');
        const resources = await createStablePluginResourcesOwner({
            registry: { resources: (resolveBuiltInContributions({ pluginIds: [pluginId] }).resources ?? [])
                .filter(contribution => contribution.pluginId === pluginId && contribution.definition.id === resourceId) },
            generations: new Map(), dynamicOccurrenceIdsByPluginId: new Map([[pluginId, occurrenceId]]),
            dynamicProducers: [{ pluginId, localId: resourceId, runtime,
                hostAccessRequests: (DATABASE_CAPTURE_PLUGIN.manifest.hostAccess?.required ?? [])
                    .filter(request => request.capability === 'storage.account')
                    .map(request => ({ request: PluginHostAccessRequestV2Schema.parse(request), required: true })) }],
            readDemandAccountId: () => requesterAccount.accountId,
            bindDynamicResourceCustody: () => ({ requesterAccount, chosenMachine, accountStorage, daemonStorage }),
            // Workbench access runs across the Action transport. Capture itself runs below.
            bindDynamicResourceActions: () => ({
                readAction: async () => ({ ok: true, result: { setBy: 'machine', agentAccess: 'read', access: { canRead: true, canWrite: false } } }),
                observeAction: async () => { throw new Error('Unexpected Workbench Action observation'); },
            }),
        });
        const watches = createStablePluginUiResourceWatchOwner({ resources,
            isPluginConsumerCurrent: () => true, readPluginOccurrenceId: () => occurrenceId });
        const context = { kind: 'surface', mountInstanceKey: 'worktree-database', launchInput: {
            view: 'queries', input: { source, page: { limit: 1 }, queryView: { kind: 'groups' },
                databaseTarget: { kind: 'worktree', accountId: requesterAccount.accountId, installationId: chosenMachine.installationId,
                    projectKey: project.projectId, workspace: { serverId: source.serverId, workspaceId: source.workspaceId,
                        machineId: source.machineId, rootPath: '/project' },
                    source: { kind: 'service', serviceId: 'api', variable: 'DATABASE_URL' } } },
        } } as const;
        const watch = { callerPluginId: pluginId, requesterAccountId: requesterAccount.accountId, subscriptionId: 'open-queries' };
        const store = createPluginUiResourceStore({ client: {
            // Replace the daemon transport. The page's refresh still goes through the real retained read below.
            async readResource(_resource, options) {
                const bound = await resources.bindForResource({ pluginId, requesterAccountId: requesterAccount.accountId, resourceId,
                    context, signal: options?.signal ?? lifetime.signal, isOccurrenceCurrent: () => true, preferDemandedSnapshot: true });
                return await bound.read(resourceId);
            },
        } });
        const entry = store.getEntry(resourceId);
        const refresh = async () => {
            const snapshot = await entry.refresh();
            expect(snapshot.freshness).toBe('fresh');
            if (!snapshot.value) throw new Error('Expected the refreshed Queries snapshot');
            return DatabaseCaptureResourceSnapshotV1Schema.parse(JSON.parse(Buffer.from(snapshot.value.bytes).toString()));
        };
        const configure = (enabled: boolean) => host.invokeAction(databaseActionLocalIdV1(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1),
            { project, enabled }, { requesterAccount, chosenMachine });
        try {
            await watches.open({ ...watch, resourceId, context });
            expect(await refresh()).toMatchObject({ worktreeSetup: { enabled: false } });
            await expect(configure(true)).resolves.toMatchObject({ ok: true, enabled: true });
            expect(await refresh()).toMatchObject({ view: 'queries', result: { ok: true, groups: [] }, worktreeSetup: { enabled: true } });
            expect(await watches.next({ ...watch, waitMs: 1 })).toMatchObject({ status: 'event', event: { kind: 'invalidated' } });
            await expect(configure(false)).resolves.toMatchObject({ ok: true, enabled: false });
            expect(await watches.next({ ...watch, waitMs: 1 })).toMatchObject({ status: 'event', event: { kind: 'invalidated' } });
            expect(await refresh()).toMatchObject({ worktreeSetup: { enabled: false } });
        } finally {
            store.dispose(); watches.retire(); lifetime.abort(); await host.dispose(); fixture.close();
        }
    });

    it('publishes one own-write change to every matching open surface without crossing Accounts', async () => {
        const resources = await createStablePluginResourcesOwner({
            registry: { resources: [{ pluginId: 'acme.database', provenance: 'external',
                source: { kind: 'archive' }, pluginRootPath: '/fixture',
                manifestPath: '/fixture/plugin.json', daemonEntryPath: null,
                sourceSpec: { kind: 'archive', locator: 'fixture.tgz', trustPolicy: 'prompt', installPolicy: 'copy' },
                definition: { kindVersion: 1, id: 'connection', type: 'config', source: 'dynamic',
                    scope: 'surface', contentType: 'application/json' },
            } as ResolvedResourceContribution] }, generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.database', 'occurrence']]),
            readDemandAccountId: () => 'alice',
            bindDynamicResourceCustody: () => ({ secrets: { async readSavedSecret() { return 'private'; } } }),
            dynamicProducers: [{ pluginId: 'acme.database', localId: 'connection', runtime: {
                read: () => '{}', observe: () => ({ dispose() {} }),
                createProducer(options) {
                    let version = 0;
                    let invalidate = () => {};
                    return { read: () => JSON.stringify({ version }),
                        observe(callback) { invalidate = callback; return { dispose() {} }; },
                        notify(input: JsonValue) {
                            if (options.context.kind === 'surface' && input === options.context.launchInput) {
                                version++; invalidate();
                            }
                        }, dispose() {} };
                },
            } }],
        });
        const watches = createStablePluginUiResourceWatchOwner({ resources,
            isPluginConsumerCurrent: () => true, readPluginOccurrenceId: () => 'occurrence' });
        const lifetime = new AbortController();
        const service = resources.bind({ pluginId: 'acme.database', signal: lifetime.signal,
            isOccurrenceCurrent: () => true, demandInvocation: { accountId: 'alice', occurrenceId: 'occurrence' } });
        const open = async (subscriptionId: string, target: string, requesterAccountId = 'alice') => {
            await watches.open({ callerPluginId: 'acme.database', requesterAccountId, subscriptionId, resourceId: 'connection',
                context: { kind: 'surface', mountInstanceKey: `${requesterAccountId}/${subscriptionId}`, launchInput: target } });
        };
        const poll = (subscriptionId: string, requesterAccountId = 'alice') => watches.next({
            callerPluginId: 'acme.database', requesterAccountId, subscriptionId, waitMs: 1 });
        try {
            await open('first', 'selected'); await open('second', 'selected');
            await open('unrelated', 'another'); await open('first', 'selected', 'bob');
            await service.notifyDemands({ resourceId: 'connection', input: 'selected' });
            expect(await poll('first')).toMatchObject({ status: 'event', event: { kind: 'invalidated' } });
            expect(await poll('second')).toMatchObject({ status: 'event', event: { kind: 'invalidated' } });
            expect(await poll('unrelated')).toMatchObject({ status: 'idle' });
            expect(await poll('first', 'bob')).toMatchObject({ status: 'idle' });
            for (const subscriptionId of ['first', 'second']) {
                const bound = await resources.bindForResource({ pluginId: 'acme.database', requesterAccountId: 'alice',
                    resourceId: 'connection', signal: lifetime.signal, isOccurrenceCurrent: () => true,
                    context: { kind: 'surface', mountInstanceKey: `alice/${subscriptionId}`, launchInput: 'selected' } });
                expect(JSON.parse(Buffer.from((await bound.read('connection')).bytes).toString())).toEqual({ version: 1 });
            }
        } finally { lifetime.abort(); watches.retire(); }
    });

    it('reuses one admitted producer and refuses another Account, occurrence or resource', async () => {
        let acquisitions = 0;
        let disposals = 0;
        let operationSignal: AbortSignal | undefined;
        let supportsInvoke = true;
        let owner!: ReturnType<typeof createStablePluginUiResourceWatchOwner>;
        const resources = await createStablePluginResourcesOwner({
            registry: { resources: [{ pluginId: 'acme.database', provenance: 'external',
                source: { kind: 'archive' }, pluginRootPath: '/fixture',
                manifestPath: '/fixture/plugin.json', daemonEntryPath: null,
                sourceSpec: { kind: 'archive', locator: 'fixture.tgz', trustPolicy: 'prompt', installPolicy: 'copy' },
                definition: { kindVersion: 1, id: 'connection', type: 'config', source: 'dynamic',
                    scope: 'surface', contentType: 'application/json' },
            } as ResolvedResourceContribution] },
            generations: new Map(), dynamicOccurrenceIdsByPluginId: new Map([['acme.database', 'occurrence']]),
            readDemandAccountId: () => 'alice',
            invokeDemand: input => owner.invokeDemand(input),
            // Account material acquisition is the external boundary; the real Resource and watch owners run below.
            bindDynamicResourceCustody: () => ({
                secrets: { async readSavedSecret() { acquisitions++; return 'private'; } },
                chosenMachine: { machineId: 'chosen-machine', installationId: 'chosen-installation' },
                daemonStorage: { async get() { return null; }, async set() {}, async delete() {}, async list() { return { items: [] }; } },
            }),
            dynamicProducers: [{ pluginId: 'acme.database', localId: 'connection', runtime: {
                read: () => '{}', observe: () => ({ dispose() {} }),
                async createProducer(options) {
                    if (!options.secrets || options.requesterAccount?.accountId !== 'alice') {
                        expect(options.secrets).toBeUndefined();
                        expect(options.requesterAccount).toBeUndefined();
                        expect(options.chosenMachine).toBeUndefined();
                        expect(options.daemonStorage).toBeUndefined();
                        throw new PluginError({ code: 'plugin_resource_demand_unavailable' });
                    }
                    expect(options.chosenMachine).toEqual({ machineId: 'chosen-machine', installationId: 'chosen-installation' });
                    expect(options.agentCaller).toBe(false);
                    expect(options.authority).toBe('account_automation');
                    expect(await options.daemonStorage?.get('association')).toBeNull();
                    await options.secrets.readSavedSecret('saved-secret');
                    return { read: () => '{}', observe: () => ({ dispose() {} }),
                        ...(supportsInvoke ? { async invoke(input: JsonValue, invocation: Readonly<{ signal: AbortSignal }>) {
                            operationSignal = invocation.signal;
                            if (input === 'wait') await new Promise<void>((_resolve, reject) => {
                                invocation.signal.addEventListener('abort', () => reject(invocation.signal.reason), { once: true });
                            });
                            return input;
                        } } : {}),
                        dispose() { disposals++; } };
                },
            } }],
        });
        owner = createStablePluginUiResourceWatchOwner({ resources,
            isPluginConsumerCurrent: () => true, readPluginOccurrenceId: () => 'occurrence' });
        const request = { callerPluginId: 'acme.database', requesterAccountId: 'alice',
            requesterContext: { agentCaller: false, authority: 'account_automation' as const },
            subscriptionId: 'workbench', resourceId: 'connection', occurrenceId: 'occurrence' };
        const controller = new AbortController();
        const service = resources.bind({ pluginId: request.callerPluginId, signal: controller.signal,
            isOccurrenceCurrent: () => true, demandInvocation: { accountId: 'alice', occurrenceId: 'occurrence' } });
        try {
            await owner.open({ ...request, context: { kind: 'surface', mountInstanceKey: 'mount',
                launchInput: { operation: 'describe', target: 'selected' } } });
            expect(await service.invokeDemand({ ...request, input: { page: 1 } })).toEqual({ page: 1 });
            expect(await service.invokeDemand({ ...request, input: { page: 2 } })).toEqual({ page: 2 });
            const forgedAuthority = { ...request, requesterAccountId: 'bob', occurrenceId: 'replacement', input: 'admitted' };
            expect(await service.invokeDemand(forgedAuthority)).toBe('admitted');
            expect(acquisitions).toBe(1);
            const cancellation = new AbortController();
            const pending = owner.invokeDemand({ ...request, input: 'wait', signal: cancellation.signal });
            await Promise.resolve();
            await Promise.resolve();
            cancellation.abort(new Error('cancelled'));
            await expect(pending).rejects.toThrow('cancelled');
            expect(await owner.invokeDemand({ ...request, input: 'still-open' })).toBe('still-open');
            await expect(owner.invokeDemand({ ...request, requesterAccountId: 'bob', input: {} }))
                .rejects.toMatchObject({ code: 'plugin_resource_demand_unavailable' });
            await expect(owner.invokeDemand({ ...request, occurrenceId: 'replacement', input: {} }))
                .rejects.toMatchObject({ code: 'plugin_resource_demand_unavailable' });
            await expect(owner.invokeDemand({ ...request, resourceId: 'other', input: {} }))
                .rejects.toMatchObject({ code: 'plugin_resource_demand_unavailable' });
            expect(await owner.close(request)).toBe(true);
            expect(operationSignal?.aborted).toBe(true);
            await expect(owner.invokeDemand({ ...request, input: {} }))
                .rejects.toMatchObject({ code: 'plugin_resource_demand_unavailable' });
            await Promise.resolve();
            expect(disposals).toBe(1);
            supportsInvoke = false;
            await owner.open({ ...request, context: { kind: 'surface', mountInstanceKey: 'unsupported', launchInput: {} } });
            await expect(owner.invokeDemand({ ...request, input: {} }))
                .rejects.toMatchObject({ code: 'plugin_resource_demand_unsupported' });
            owner.close(request);
            await expect(owner.open({ ...request, requesterAccountId: 'bob',
                context: { kind: 'surface', mountInstanceKey: 'foreign', launchInput: {} } }))
                .rejects.toMatchObject({ code: 'plugin_resource_demand_unavailable' });
            expect(acquisitions).toBe(2);
        } finally { controller.abort(); owner.retire(); }
    });
});
