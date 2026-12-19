import { describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createUsageSourceActionPort } from '@happier-dev/protocol/actions/executor/usageSourceActions';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { ActionsSettingsV1Schema, isActionEnabledByActionsSettings } from '@happier-dev/protocol/actions/actionSettings';
import { USAGE_SOURCE_ACTION_IDS } from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';

import type { UsageSourceV1 } from '@happier-dev/protocol/usage/usageSources';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createDeferred, renderHook } from '@/dev/testkit';
import { act } from 'react-test-renderer';
import { acquireUsageSourcesPlacement, type UsageSourcesControllerOptions } from './usageSourcesController';
import { useUsageSourcesController, type UsageSourcesHookOptions } from './useUsageSources';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { applyUsageSocketUpdate } from '@/sync/engine/socket/usageUpdates';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';

function createUsageSourcesController(options: UsageSourcesControllerOptions & Required<Pick<UsageSourcesControllerOptions, 'executor'>>) {
    return acquireUsageSourcesPlacement(options, options.executor.execute).controller;
}

const source: UsageSourceV1 = {
    serverId: 'home', machineId: 'machine', sourceId: 'source',
    agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
    root: { kind: 'default', path: '/private/root' }, consent: 'disabled', status: 'found',
    coverage: 'unknown', pendingCount: 0, asOfMs: null,
};

function lifetimeHarness() {
    let current = true;
    const listeners = new Set<() => void>();
    const lifetime: ServerAccountScopeLifetime = {
        scope: { serverId: 'home', accountId: 'account' }, isCurrent: () => current,
        onRetire: listener => { listeners.add(listener); return { dispose: () => { listeners.delete(listener); } }; },
    };
    return { lifetime, retire: () => { current = false; for (const listener of listeners) listener(); } };
}

function harness(rpc: Parameters<typeof createUsageSourceActionPort>[0]['rpc'], options: Readonly<{
    approve?: boolean;
    agentDisabled?: boolean;
}> = {}) {
    const scope = lifetimeHarness();
    const settings = ActionsSettingsV1Schema.parse({ v: 1,
        ...(options.agentDisabled ? { actions: Object.fromEntries(USAGE_SOURCE_ACTION_IDS.map(id => [id, { disabledSurfaces: ['agent'] }])) } : {}),
        ...(options.approve === false ? {} : {
        approvalWaivedSurfaces: {
            'usage.sources.consent.set': ['ui'], 'usage.sources.stop': ['ui'],
            'usage.sources.root.set': ['ui'], 'usage.sources.history.delete': ['ui'],
        },
    }) });
    // Only Machine/approval boundary ports are needed by this Action slice; the
    // executor's unrelated required legacy ports are deliberately unconfigured.
    const deps = {
        usageSourceAction: createUsageSourceActionPort({
            serverId: 'home',
            assertCurrent: context => {
                context.signal?.throwIfAborted();
                if (!scope.lifetime.isCurrent()) throw new Error('retired');
            }, rpc,
        }),
        isActionEnabled: (id, context) => isActionEnabledByActionsSettings(id, settings, context),
        readActionsSettings: () => settings,
    } satisfies Partial<ActionExecutorDeps>;
    const executor = createActionExecutor(deps as ActionExecutorDeps);
    const controller = createUsageSourcesController({ machineId: 'machine', lifetime: scope.lifetime, executor });
    return { ...scope, controller, executor };
}

describe('Usage Sources consent controller', () => {
    it.each(['stopWatching', 'dispose'] as const)('shares Sources reads after a placement calls %s', async release => {
        const rpcReads: string[] = [];
        const { controller: unused, executor, lifetime } = harness(async request => {
            rpcReads.push(request.actionId);
            return { sources: [source] };
        });
        unused.dispose();
        const placementReads: string[] = [];
        const mount = (label: string) => {
            const invoke: typeof executor.execute = (actionId, input, context) => {
                placementReads.push(label + ':' + actionId);
                return executor.execute(actionId, input, context);
            };
            const placement = acquireUsageSourcesPlacement({ machineId: 'machine', lifetime, executor }, invoke);
            const unwatch = placement.watch();
            return { ...placement, unmount: () => { unwatch(); placement.dispose(); } };
        };
        const first = mount('first');
        const second = mount('second');
        const wake = () => applyUsageSocketUpdate({ type: 'usage-sources-invalidated', machineId: 'machine',
            installationId: 'installation' }, 'home', 'account');
        const settle = async () => {
            await vi.waitFor(() => expect(second.controller.getSnapshot().pending).toEqual([]));
        };
        try {
            await settle();
            expect(first.controller.getSnapshot().sources).toEqual([source]);
            await act(async () => { wake(); });
            first.controller[release]();
            await act(async () => { wake(); });
            expect.soft(second.controller.getSnapshot()).toMatchObject({ retired: false, sources: [source] });
            expect.soft(rpcReads).toEqual(['usage.sources.discover', 'usage.sources.get', 'usage.sources.get']);
            expect(placementReads).toEqual(['first:usage.sources.discover', 'first:usage.sources.get', 'second:usage.sources.get']);
        } finally { first.unmount(); second.unmount(); }
        wake();
        expect(rpcReads).toHaveLength(3);
        const reopened = mount('reopened');
        try {
            expect(reopened.controller.getSnapshot().sources).toEqual([source]);
            await vi.waitFor(() => expect(reopened.controller.getSnapshot().pending).toEqual([]));
            expect(rpcReads).toHaveLength(4);
            expect(placementReads.at(-1)).toBe('reopened:usage.sources.discover');
        } finally { reopened.unmount(); }
    });

    it('opens a revisit on the machine\'s last-known sources while it re-reads them, within the same Account scope (R139)', async () => {
        const first = harness(async () => ({ sources: [source] }));
        await first.controller.discover();
        expect(first.controller.getSnapshot()).toMatchObject({ loaded: true, sources: [source] });
        first.controller.dispose();
        const revisit = createUsageSourcesController({ machineId: 'machine', lifetime: first.lifetime, executor: first.executor });
        // Shown at once, before any read: the list it read seconds earlier, never loading rows over it.
        expect(revisit.getSnapshot()).toMatchObject({ loaded: true, sources: [source] });
        // Its re-read in progress is not a failure, and a failed re-read keeps every row's own status (R140).
        let fail = true;
        const held = harness(async () => { if (fail) throw new Error('machine busy'); return { sources: [source] }; });
        fail = false;
        await held.controller.discover();
        held.controller.dispose();
        fail = true;
        const reread = createUsageSourcesController({ machineId: 'machine', lifetime: held.lifetime, executor: held.executor });
        const pending = reread.discover();
        expect(reread.getSnapshot()).toMatchObject({ loaded: true, sources: [source], error: null });
        await pending;
        expect(reread.getSnapshot().sources).toEqual([source]);
        expect(reread.getSnapshot().machineReadError).toMatchObject({ errorCode: 'usage_source_unavailable' });
        reread.dispose();
        // A source last known failed keeps that status while a machine read reports it only as re-checking ('reading'),
        // until its own answer arrives (R141: the Machine clears the error on rediscovery, then fails it again).
        const failed: UsageSourceV1 = { ...source, consent: 'enabled', status: 'unavailable', errorCode: 'source_unavailable' };
        let answer: UsageSourceV1 = failed;
        const flaky = harness(async () => ({ sources: [answer] }));
        await flaky.controller.discover();
        answer = { ...failed, status: 'reading' };
        delete (answer as { errorCode?: string }).errorCode;
        await flaky.controller.discover();
        expect(flaky.controller.getSnapshot().sources).toEqual([failed]);
        answer = { ...failed, status: 'ready' };
        delete (answer as { errorCode?: string }).errorCode;
        await flaky.controller.discover();
        expect(flaky.controller.getSnapshot().sources[0]).toMatchObject({ status: 'ready' });
        flaky.controller.dispose();
        // Another Account scope never sees it.
        const other = lifetimeHarness();
        expect(createUsageSourcesController({ machineId: 'machine', lifetime: other.lifetime, executor: first.executor })
            .getSnapshot()).toMatchObject({ loaded: false, sources: [] });
    });
    it('retains agent restrictions for mounted metadata retry and folder changes', async () => {
        const requests: string[] = [];
        const { controller } = harness(async request => {
            requests.push(request.actionId);
            return request.actionId === 'usage.sources.root.set' ? { source } : { sources: [source] };
        }, { agentDisabled: true });
        try {
            expect(await controller.discover({ surface: 'agent' })).toMatchObject({ ok: false, errorCode: 'action_disabled' });
            expect(await controller.setRoot(source.sourceId, '/new/root', { surface: 'agent' }))
                .toMatchObject({ ok: false, errorCode: 'action_disabled' });
            expect(requests).toEqual([]);
        } finally { controller.dispose(); }
    });
    it.each(['enabled', 'disabled'] as const)('retries failed capture only with existing %s consent and keeps push reads passive', async consent => {
        let currentSource: UsageSourceV1 = { ...source, consent, status: 'unavailable', errorCode: 'source_unavailable' };
        let captures = 0;
        let reads = 0;
        const { controller } = harness(async request => {
            if (request.actionId === 'usage.sources.consent.set') {
                expect(request.input).toMatchObject({ sourceId: source.sourceId, enabled: true });
                captures += 1;
                currentSource = { ...source, consent: 'enabled', status: 'ready', coverage: 'complete', asOfMs: 100 };
                return { source: currentSource };
            }
            reads += 1;
            return { sources: [currentSource] };
        });
        try {
            await controller.discover();
            await controller.refresh();
            await act(async () => {
                for (let index = 0; index < 25; index++) {
                    publishHomeAccountChange('home', [], { usageSourcesMachineIds: ['machine'] });
                }
            });
            expect(captures).toBe(0);
            const before = reads;
            await controller.refresh(source.sourceId);
            expect(captures).toBe(consent === 'enabled' ? 1 : 0);
            expect(controller.getSnapshot().sources[0]).toMatchObject(consent === 'enabled'
                ? { status: 'ready', consent: 'enabled', asOfMs: 100 } : { status: 'unavailable', consent: 'disabled' });
            expect(reads - before).toBe(consent === 'enabled' ? 0 : 1);
            expect(controller.getSnapshot().pending).toEqual([]);
        } finally { controller.dispose(); }
    });
    it('retires admitted private roots after an actual RPC refusal and never revives them on a later outage', async () => {
        let error: Error | undefined;
        let reads = 0;
        const { controller } = harness(async () => {
            reads++;
            if (error) throw error;
            return { sources: [source] };
        });
        try {
            await controller.discover();
            expect(controller.getSnapshot().sources).toEqual([source]);
            error = new RpcError('Transport unavailable', RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE);
            await controller.refresh();
            expect(controller.getSnapshot().sources).toHaveLength(1);
            error = new RpcError('Forbidden', RPC_ERROR_CODES.FORBIDDEN);
            await controller.refresh();
            expect(controller.getSnapshot()).toMatchObject({ sources: [], loaded: false, pending: [],
                machineReadError: { errorCode: RPC_ERROR_CODES.FORBIDDEN } });
            expect(reads).toBe(3);
            await Promise.resolve();
            expect(reads).toBe(3);
            error = new RpcError('Transport unavailable', RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE);
            await controller.refresh();
            expect(controller.getSnapshot().sources).toEqual([]);
            error = undefined;
            await controller.refresh();
            expect(controller.getSnapshot()).toMatchObject({ sources: [source], error: null });
        } finally { controller.dispose(); }
    });
    it('settles a machine warning and an exact refusal independently', async () => {
        let machineOffline = false;
        let exactForbidden = false;
        const neighbor = { ...source, sourceId: 'neighbor' };
        const { controller } = harness(async request => {
            if ('sourceId' in request.input && request.input.sourceId !== undefined) {
                if (exactForbidden) throw new RpcError('Forbidden', RPC_ERROR_CODES.FORBIDDEN);
                return { sources: [source] };
            }
            if (machineOffline) throw new RpcError('Transport unavailable', RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE);
            return { sources: [source, neighbor] };
        });
        try {
            await controller.discover();
            expect(controller.getSnapshot().sources).toEqual([source, neighbor]);
            machineOffline = true;
            await controller.refresh();
            expect(controller.getSnapshot()).toMatchObject({ machineReadError: { errorCode: 'usage_source_unavailable' } });
            exactForbidden = true;
            await controller.refresh(source.sourceId);
            expect.soft(controller.getSnapshot()).toMatchObject({ machineReadError: { errorCode: 'usage_source_unavailable' },
                error: { errorCode: RPC_ERROR_CODES.FORBIDDEN }, sources: [neighbor] });

            exactForbidden = false;
            await controller.refresh(source.sourceId);
            expect.soft(controller.getSnapshot()).toMatchObject({ machineReadError: { errorCode: 'usage_source_unavailable' }, error: null });

            exactForbidden = true;
            await controller.refresh(source.sourceId);
            machineOffline = false;
            await controller.refresh();
            expect.soft(controller.getSnapshot()).toMatchObject({ machineReadError: null,
                error: { errorCode: RPC_ERROR_CODES.FORBIDDEN } });
        } finally { controller.dispose(); }
    });
    it('marks retained metadata unreadable after terminal HTTP failure and clears it on denial', async () => {
        let status = 200;
        const reading: UsageSourceV1 = { ...source, consent: 'enabled', status: 'reading', pendingCount: 7, asOfMs: 500 };
        const boundary = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://source-retention.test', accountId: 'account' }],
            route: request => request.path === '/test/sources' ? Response.json(status === 200 ? { sources: [reading] }
                : { ok: false, errorCode: status === 403 ? 'forbidden' : 'usage_source_unavailable', error: 'read failed' }, { status }) : undefined });
        const { controller } = harness(async () => {
            const response = await boundary.fetch('https://source-retention.test/test/sources');
            if (!response.ok) throw Object.assign(new Error('read failed'), { code: response.status === 403 ? 'forbidden' : 'unreachable' });
            return response.json();
        });
        try {
            await controller.discover();
            const admitted = controller.getSnapshot().sources[0]!;
            status = 503;
            for (let attempt = 0; attempt < 2; attempt++) {
                await controller.refresh();
                // A failed whole-machine read keeps each source's last-known status; the machine carries the one error (R140).
                expect.soft(controller.getSnapshot()).toMatchObject({ sources: [reading],
                    pending: [], machineReadError: { errorCode: 'usage_source_unavailable' } });
                expect(controller.getSnapshot().sources[0]?.root).toBe(admitted.root);
            }
            status = 200;
            await controller.refresh();
            expect(controller.getSnapshot()).toMatchObject({ sources: [reading], pending: [], machineReadError: null });
            status = 403;
            await controller.refresh();
            expect.soft(controller.getSnapshot()).toMatchObject({ sources: [], loaded: false, pending: [], machineReadError: { errorCode: 'forbidden' } });
            status = 503;
            await controller.refresh();
            expect.soft(controller.getSnapshot().sources).toEqual([]);
        } finally { controller.dispose(); await boundary.dispose(); }
    });
    it('keeps unchanged browse and root identities stable when only capture progress changes', async () => {
        let currentSource: UsageSourceV1 = { ...source, externalSessionSource: { kind: 'codexHome', home: 'user' } };
        const { controller } = harness(async () => ({ sources: [currentSource] }));
        await controller.discover();
        const before = controller.getSnapshot().sources[0];
        currentSource = { ...currentSource, pendingCount: 4, consent: 'enabled', status: 'reading' };
        await controller.refresh();
        const after = controller.getSnapshot().sources[0];
        expect(after.pendingCount).toBe(4);
        expect(after.agent).toBe(before.agent);
        expect(after.externalSessionSource).toBe(before.externalSessionSource);
        expect(after.root).toBe(before.root);
        controller.dispose();
    });
    it('reads only matching source facts and recovery, delivering progress to its subscriber until Account retirement', async () => {
        let currentSource: UsageSourceV1 = { ...source, consent: 'enabled', status: 'reading', pendingCount: 7 };
        let reads = 0;
        const { controller, retire } = harness(async request => {
            if (request.actionId === 'usage.sources.get') reads++;
            return { sources: [currentSource] };
        });
        let consumed = controller.getSnapshot();
        let publications = 0;
        const detach = controller.subscribe(() => {
            publications++;
            consumed = controller.getSnapshot();
        });
        const wake = () => applyUsageSocketUpdate({ type: 'usage-sources-invalidated', machineId: 'machine',
            installationId: 'installation' }, 'home', 'account');
        try {
            await controller.discover();
            const before = consumed.sources;
            await act(async () => {
                for (let index = 0; index < 20; index++) {
                    publishHomeAccountChange('home', [`session-${index}`], { changeKinds: ['session'] });
                }
                applyUsageSocketUpdate({ type: 'usage', id: null, key: 'codex:model', tokens: { total: 1 },
                    cost: { total: 0 }, timestamp: 1000 }, 'home', 'account');
                applyUsageSocketUpdate({ type: 'usage-sources-invalidated', machineId: 'other-machine',
                    installationId: 'other-installation' }, 'home', 'account');
                applyUsageSocketUpdate({ type: 'usage-sources-invalidated', machineId: 'machine',
                    installationId: 'installation' }, 'other-home', 'account');
            });
            expect.soft(reads, 'Unrelated Home and Machine facts perform no Source RPC reads').toBe(0);
            expect(consumed.sources).toBe(before);
            publications = 0;
            await act(async () => { wake(); });
            expect(reads).toBe(1);
            expect.soft(publications, 'equal wake publications').toBe(0);
            expect(consumed.sources).toBe(before);
            currentSource = { ...currentSource, status: 'ready', pendingCount: 0, asOfMs: 500 };
            publications = 0;
            await act(async () => { wake(); });
            expect(reads).toBe(2);
            expect.soft(publications, 'changed wake publications').toBe(1);
            expect(consumed.sources).toEqual([currentSource]);
            for (const recovery of ['connected', 'snapshot'] as const) {
                currentSource = { ...currentSource, asOfMs: currentSource.asOfMs! + 1 };
                await act(async () => { publishHomeAccountChange('home', undefined, { source: recovery }); });
                expect(consumed.sources).toEqual([currentSource]);
            }
            expect(reads).toBe(4);
            retire();
            await act(async () => {
                applyUsageSocketUpdate({ type: 'usage-sources-invalidated', machineId: 'machine',
                    installationId: 'installation' }, 'home', 'account');
                publishHomeAccountChange('home', undefined, { source: 'connected' });
            });
            expect(reads).toBe(4);
            expect(consumed).toMatchObject({ sources: [], retired: true, pending: [] });
        } finally { detach(); controller.dispose(); }
    });
    it('discovers metadata lazily through the admitted Action without granting consent', async () => {
        const { lifetime } = lifetimeHarness();
        const discovered = { ...source, discoveredFileCount: 2 };
        // The Machine RPC is the boundary; Action admission and Source validation remain real.
        const executor = createActionExecutor({ usageSourceAction: createUsageSourceActionPort({
            serverId: 'home',
            assertCurrent: () => { if (!lifetime.isCurrent()) throw new Error('retired'); },
            rpc: async () => ({ sources: [discovered] }),
        }) } as ActionExecutorDeps);
        const controller = createUsageSourcesController({ machineId: 'machine', lifetime, executor });
        expect(controller.getSnapshot()).toMatchObject({ sources: [], loaded: false });
        await controller.discover();
        expect(controller.getSnapshot()).toMatchObject({ loaded: true, sources: [discovered] });
        controller.dispose();
    });

    it('retains the current source while pending, then reports real reading, stop and separate deletion outcomes', async () => {
        const consent = createDeferred<unknown>();
        const entered = createDeferred<void>();
        const reading: UsageSourceV1 = { ...source, consent: 'enabled', status: 'reading', coverage: 'partial', pendingCount: 7 };
        const stopped: UsageSourceV1 = { ...reading, consent: 'disabled', status: 'stopped' };
        const history: string[] = ['retained'];
        let refuseDelete = true;
        const { controller } = harness(async request => {
            if (request.actionId === 'usage.sources.consent.set') { entered.resolve(); return consent.promise; }
            if (request.actionId === 'usage.sources.stop') return { source: stopped };
            if (request.actionId === 'usage.sources.history.delete') {
                if (refuseDelete) return { ok: false, errorCode: 'machine-not-found', error: 'machine-not-found',
                    details: { consent: 'disabled', discardedPendingCount: 4 } };
                history.splice(0);
                return { success: true, deletedEventCount: 4 };
            }
            return { sources: [source] };
        });
        await controller.discover();
        const enable = controller.setConsent('source', true);
        await entered.promise;
        expect(controller.getSnapshot()).toMatchObject({ sources: [source], pending: [{ actionId: 'usage.sources.consent.set', sourceId: 'source' }] });
        consent.resolve({ source: reading });
        await enable;
        expect(controller.getSnapshot()).toMatchObject({ sources: [reading], pending: [], error: null });
        await controller.stop('source');
        expect(controller.getSnapshot()).toMatchObject({ sources: [stopped], historyDeletion: null });
        expect(history).toEqual(['retained']);
        await expect(controller.deleteHistory('source', { startMs: 10, endMs: 20 }))
            .resolves.toMatchObject({ ok: false, errorCode: 'machine-not-found' });
        expect(history).toEqual(['retained']);
        expect(controller.getSnapshot().historyDeletion).toMatchObject({
            sourceId: 'source', dateRange: { startMs: 10, endMs: 20 },
            local: { consent: 'disabled', discardedPendingCount: 4 }, error: { errorCode: 'machine-not-found' },
        });
        refuseDelete = false;
        await controller.deleteHistory('source', { startMs: 10, endMs: 20 });
        expect(history).toEqual([]);
        expect(controller.getSnapshot()).toMatchObject({ sources: [stopped], historyDeletion: {
            sourceId: 'source', deletedEventCount: 4, dateRange: { startMs: 10, endMs: 20 },
        } });
        controller.dispose();
    });

    it('honors ordinary dangerous Action approval rather than optimistically granting consent', async () => {
        let applied = false;
        const { controller } = harness(async request => {
            if (request.actionId === 'usage.sources.consent.set') { applied = true; return { source: { ...source, consent: 'enabled' } }; }
            return { sources: [source] };
        }, { approve: false });
        await controller.discover();
        expect(await controller.setConsent('source', true)).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
        expect(applied).toBe(false);
        expect(controller.getSnapshot()).toMatchObject({ sources: [source], error: { errorCode: 'approvals_not_supported' }, pending: [] });
        controller.dispose();
    });

    it('keeps authorized metadata and stable row identities on failed or unchanged refreshes', async () => {
        let offline = false;
        const { controller } = harness(async () => {
            if (offline) throw new Error('offline');
            return { sources: [{ ...source }] };
        });
        await controller.discover();
        const rows = controller.getSnapshot().sources;
        await controller.refresh();
        expect(controller.getSnapshot().sources).toBe(rows);
        offline = true;
        await controller.refresh();
        expect(controller.getSnapshot()).toMatchObject({ loaded: true, machineReadError: { errorCode: 'usage_source_unavailable' }, pending: [] });
        // The rows keep their own statuses (and identities); the failure is the machine's, said once (R140).
        expect(controller.getSnapshot().sources).toBe(rows);
        expect(controller.getSnapshot().sources[0]?.root).toBe(rows[0]?.root);
        offline = false;
        await controller.refresh();
        expect(controller.getSnapshot()).toMatchObject({ machineReadError: null, sources: [source] });
        controller.dispose();
    });

    it('refuses malformed Machine data before updating mounted Sources', async () => {
        const { controller } = harness(async () => ({ sources: [{ ...source, pendingCount: 'not a count' }] }));
        try {
            expect(await controller.discover()).toMatchObject({ ok: false, errorCode: 'usage_source_response_invalid' });
            expect(controller.getSnapshot()).toMatchObject({ loaded: false, sources: [] });
        } finally { controller.dispose(); }
    });

    it.each(['serverId', 'machineId', 'sourceId'] as const)('rejects a foreign %s source response', async field => {
        let foreign = false;
        const { controller } = harness(async () => ({ sources: [foreign ? { ...source, [field]: 'other' } : source] }));
        await controller.discover();
        foreign = true;
        await controller.refresh('source');
        expect(controller.getSnapshot()).toMatchObject({ sources: [{ ...source, status: 'unavailable' }], error: { errorCode: 'usage_source_response_invalid' } });
        controller.dispose();
    });

    it('refreshes one source without reordering or replacing unchanged neighboring rows', async () => {
        const other: UsageSourceV1 = { ...source, sourceId: 'other-source' };
        const { controller } = harness(async request => ({ sources: request.actionId === 'usage.sources.get' ? [source] : [source, other] }));
        expect(await controller.discover()).toMatchObject({ ok: true });
        expect(controller.getSnapshot().sources).toEqual([source, other]);
        const rows = controller.getSnapshot().sources;
        await controller.refresh('source');
        expect(controller.getSnapshot().sources).toBe(rows);
        controller.dispose();
    });

    it('replaces a root identity and refuses late old-root metadata without introducing a second source', async () => {
        const held = createDeferred<unknown>();
        const entered = createDeferred<void>();
        const replacement: UsageSourceV1 = { ...source, sourceId: 'replacement', root: { kind: 'override', path: '/new/root' } };
        const { controller: unused, executor, lifetime } = harness(async request => {
            if (request.actionId === 'usage.sources.get') { entered.resolve(); return held.promise; }
            if (request.actionId === 'usage.sources.root.set') return { source: replacement };
            return { sources: [source] };
        });
        unused.dispose();
        let admittedRootChange: unknown;
        const controller = createUsageSourcesController({
            machineId: 'machine', lifetime,
            executor: { execute: async (id, input, context) => {
                const result = await executor.execute(id, input, context);
                if (id === 'usage.sources.root.set' && result.ok) admittedRootChange = result.result;
                return result;
            } },
        });
        await controller.discover();
        expect(controller.getSnapshot().sources).toEqual([source]);
        const oldRead = controller.refresh('source');
        await entered.promise;
        const changed = await controller.setRoot('source', '/new/root');
        expect(changed).toMatchObject({ ok: true, result: { source: replacement } });
        if (changed.ok) expect.soft(changed.result).toBe(admittedRootChange);
        expect(controller.getSnapshot()).toMatchObject({ sources: [replacement], pending: [] });
        held.resolve({ sources: [source] });
        await oldRead;
        expect(controller.getSnapshot()).toMatchObject({ sources: [replacement], error: null });
        controller.dispose();
    });

    it('retires private root metadata and pending reads synchronously, and rejects their late completion', async () => {
        const held = createDeferred<unknown>();
        const entered = createDeferred<void>();
        const { controller, retire } = harness(async request => {
            if (request.actionId === 'usage.sources.get') { entered.resolve(); return held.promise; }
            return { sources: [source] };
        });
        await controller.discover();
        expect(controller.getSnapshot().sources).toEqual([source]);
        const read = controller.refresh();
        await entered.promise;
        retire();
        expect(controller.getSnapshot()).toMatchObject({ sources: [], loaded: false, retired: true, pending: [], error: null });
        held.resolve({ sources: [source] });
        expect(await read).toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
        expect(await controller.discover()).toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
        expect(controller.getSnapshot().sources).toEqual([]);
    });

    it('keeps a source visible when the Action reports dismissal unavailable', async () => {
        const { controller } = harness(async () => ({ sources: [source] }));
        await controller.discover();
        expect(await controller.notNow('source')).toMatchObject({ ok: true, result: { status: 'unavailable' } });
        expect(controller.getSnapshot()).toMatchObject({ sources: [source], error: { errorCode: 'usage_source_dismiss_unavailable' } });
        controller.dispose();
    });

    it('mounts a lazy controller and retires the previous machine and Account presentation in the React consumer', async () => {
        const { controller: unused, executor, lifetime, retire } = harness(async request => ({ sources: [{
            ...source, machineId: request.input.machineId,
        }] }));
        unused.dispose();
        const hook = await renderHook((props: UsageSourcesHookOptions) => useUsageSourcesController(props), {
            initialProps: { machineId: 'machine', lifetime, executor },
        });
        expect(hook.getCurrent().controller).not.toBeNull();
        expect(hook.getCurrent().snapshot).toMatchObject({ sources: [], loaded: false, retired: false });
        const first = hook.getCurrent().controller!;
        await act(async () => { await first.discover(); });
        expect(hook.getCurrent().snapshot.sources).toEqual([source]);
        await hook.rerender({ machineId: 'other-machine', lifetime, executor });
        expect(first.getSnapshot()).toMatchObject({ sources: [], retired: true });
        expect(hook.getCurrent().snapshot).toMatchObject({ sources: [], loaded: false });
        const second = hook.getCurrent().controller!;
        await act(async () => { await second.discover(); });
        expect(hook.getCurrent().snapshot.sources[0]?.machineId).toBe('other-machine');
        await act(async () => { retire(); });
        expect(hook.getCurrent().snapshot).toMatchObject({ sources: [], retired: true });
        await hook.unmount();
    });
});
