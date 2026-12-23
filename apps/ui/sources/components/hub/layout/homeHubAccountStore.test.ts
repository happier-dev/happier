import { describe, expect, it, vi } from 'vitest';
import { createHomeHubAccountStore } from './homeHubAccountStore';
import { projectHomeHubDefaultUsageBasisV1, getHomeHubDefaultLayoutV1, createHomeHubArtifactPortV1, type HomeHubArtifactTransportV1 } from '@happier-dev/protocol/home';
import { projectActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createWorkBoardArtifactBoundary } from '@/dev/testkit/harness/workBoardArtifactBoundary';
import { storage } from '@/sync/domains/state/storage';
import { readConfirmedUsagePlanCount, subscribeUsagePlanCount } from '@/sync/api/account/usageQueryInvalidation';

function fixture() {
    // The persisted Artifact transport is the system boundary; real semantic admission runs below it.
    const boundary = createWorkBoardArtifactBoundary({ v: 1, boards: [] });
    const transport: HomeHubArtifactTransportV1 = boundary.forAccount('one');
    return { boundary, transport, owner: createHomeHubArtifactPortV1(transport, { accountId: 'one' }) };
}

describe('mounted Home Account Artifact projection', () => {
    it('publishes live layout changes without serializing the mounted projection', async () => {
        const { transport, owner } = fixture();
        const addPhone = { kind: 'setup_visibility', stepId: 'addPhone', hidden: true } as const;
        const first = await owner.apply(addPhone);
        // An independent writer toggled the same step twice while this subscriber was away.
        await owner.apply({ ...addPhone, hidden: false });
        const repeat = await owner.apply(addPhone);
        const second = await owner.apply({ kind: 'setup_visibility', stepId: 'askHappier', hidden: true });
        if (!first.artifactRevision || !repeat.artifactRevision || !second.artifactRevision) {
            throw new Error('Expected saved layout revisions');
        }
        const store = createHomeHubAccountStore({
            accountId: 'one', transport, isCurrent: () => true,
            execute: async intent => (await owner.apply(intent)).layout,
        });
        let publications = 0;
        const detach = store.subscribe(() => { publications++; });
        const stringify = vi.spyOn(JSON, 'stringify');
        let serializations: number[];
        try {
            store.acceptArtifactLayout(first.layout, first.artifactRevision);
            const firstSnapshot = store.getSnapshot();
            const firstCount = stringify.mock.calls.length;
            store.acceptArtifactLayout(repeat.layout, repeat.artifactRevision);
            const equalCount = stringify.mock.calls.length - firstCount;
            const equalSnapshot = store.getSnapshot();
            store.acceptArtifactLayout(second.layout, second.artifactRevision);
            serializations = [firstCount, equalCount, stringify.mock.calls.length - firstCount - equalCount];
            expect(equalSnapshot).toBe(firstSnapshot);
            expect(store.getSnapshot().layout.hidden).toEqual(['setup:addPhone', 'setup:askHappier']);
            expect(publications).toBe(2);
        } finally {
            stringify.mockRestore();
            detach();
        }
        expect(serializations).toEqual([0, 0, 0]);
    });

    it('keeps the read owner’s typed refusal for the initial Home alert', async () => {
        const { transport, owner } = fixture();
        const refusal = projectActionExecuteFailure({ ok: false, error: 'Access refused', errorCode: 'artifact_access_forbidden' });
        const store = createHomeHubAccountStore({
            accountId: 'one', isCurrent: () => true,
            transport: { ...transport, read: async () => { throw refusal; } },
            execute: async intent => (await owner.apply(intent)).layout,
        });

        await store.refresh();

        expect(store.getSnapshot()).toMatchObject({ status: 'error', hasSnapshot: false,
            errorCode: 'artifact_access_forbidden' });
    });

    it('reprojects held absence from distinct configured Usage plans and releases demand on first edit', async () => {
        const { transport: boundary } = fixture();
        const previous = storage.getState();
        const scope = { serverId: 'home', accountId: 'one' };
        const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
        const first: typeof previous.profile.connectedAccountsV4[number] = {
            ref: { service, accountId: 'first' }, status: 'connected', authenticationModeId: 'manual',
            revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
            configurationReady: false, configurationRevision: null, scopes: [],
        };
        const second = { ...first, ref: { service, accountId: 'second' }, status: 'needs_reauth' } as const;
        const publishAccounts = (...connectedAccountsV4: typeof previous.profile.connectedAccountsV4) =>
            storage.setState({ profileScope: scope, profile: { ...previous.profile, connectedAccountsV4 } });
        let reads = 0;
        let writes = 0;
        const transport: HomeHubArtifactTransportV1 = {
            read: (...args) => { reads++; return boundary.read(...args); },
            create: (...args) => { writes++; return boundary.create(...args); },
            update: (...args) => { writes++; return boundary.update(...args); },
        };
        const read = () => projectHomeHubDefaultUsageBasisV1(readConfirmedUsagePlanCount(scope));
        const owner = createHomeHubArtifactPortV1(transport, { accountId: scope.accountId, readDefaultUsageBasis: read });
        const store = createHomeHubAccountStore({
            accountId: scope.accountId, transport, isCurrent: () => true,
            defaultUsage: { read, subscribe: subscribeUsagePlanCount },
            execute: async (intent, onRevision) => {
                const result = await owner.apply(intent);
                if (result.artifactRevision) onRevision(result.artifactRevision);
                return result.layout;
            },
        });
        publishAccounts(first, first, { ...second, ref: { ...second.ref, service: { pluginId: 'unknown.plan', localId: 'plan' } } });
        const detach = store.subscribe(() => {});
        try {
            await store.refresh();
            expect(store.getSnapshot().layout).toBe(getHomeHubDefaultLayoutV1());
            publishAccounts(first, second);
            expect(store.getSnapshot().layout).toBe(getHomeHubDefaultLayoutV1({ showResets: true }));
            expect({ reads, writes }).toEqual({ reads: 1, writes: 0 });

            await store.dispatch({ kind: 'setup_visibility', stepId: 'addPhone', hidden: true }, { rethrow: true });
            const saved = store.getSnapshot().layout;
            expect({ reads, writes }).toEqual({ reads: 2, writes: 1 });
            publishAccounts(first);
            expect(store.getSnapshot().layout).toBe(saved);
            expect(await owner.read()).toEqual(saved);
            expect({ reads, writes }).toEqual({ reads: 3, writes: 1 });

            await store.dispatch({ kind: 'reset' }, { rethrow: true });
            expect(store.getSnapshot().layout).toEqual(getHomeHubDefaultLayoutV1());
            expect({ reads, writes }).toEqual({ reads: 4, writes: 2 });
        } finally {
            detach();
            storage.setState({ profileScope: previous.profileScope, profile: previous.profile });
        }
    });

    it('shows the last verified layout before a held Artifact read and retains its identity when confirmed', async () => {
        const { transport, owner } = fixture();
        await owner.apply({ kind: 'setup_visibility', stepId: 'addPhone', hidden: true });
        const layout = await owner.read();
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const store = createHomeHubAccountStore({
            accountId: 'one',
            transport: { ...transport, read: async (...args) => { await held; return transport.read(...args); } },
            isCurrent: () => true,
            execute: async intent => (await owner.apply(intent)).layout,
            readWarmProjection: async () => ({ headerVersion: 1, bodyVersion: 1, layout }),
        });
        const refresh = store.refresh();
        try {
            await Promise.resolve();
            expect(store.getSnapshot()).toMatchObject({ status: 'ready', hasSnapshot: true, layout, preview: true });
            await expect(store.dispatch({ kind: 'reset' }, { rethrow: true })).rejects.toMatchObject({ code: 'home_hub_unavailable' });
            expect(await owner.read()).toEqual(layout);
        } finally {
            release();
            await refresh;
        }
        expect(store.getSnapshot().layout).toBe(layout);
        expect(store.getSnapshot().preview).toBeUndefined();
    });

    it('keeps Retry available when IndexedDB returns the last layout after the live read fails', async () => {
        const { boundary, transport, owner } = fixture();
        await owner.apply({ kind: 'setup_visibility', stepId: 'addPhone', hidden: true });
        const layout = await owner.read();
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const store = createHomeHubAccountStore({
            accountId: 'one', transport, isCurrent: () => true,
            execute: async intent => (await owner.apply(intent)).layout,
            async readWarmProjection() {
                await held;
                return { headerVersion: 1, bodyVersion: 1, layout };
            },
        });
        boundary.offline(true);
        await store.refresh();
        expect(store.getSnapshot().status).toBe('error');
        release();
        await held;
        await Promise.resolve();
        expect(store.getSnapshot()).toMatchObject({ status: 'error', preview: true, layout });
        boundary.offline(false);
        await store.retry();
        expect(store.getSnapshot()).toMatchObject({ status: 'ready', layout });
        expect(store.getSnapshot().preview).toBeUndefined();
    });

    it('publishes a group title to a newly loaded client only after its Artifact acknowledgement', async () => {
        const { transport, owner } = fixture();
        await owner.apply({ kind: 'widget_add', instance: { v: 1, id: 'checks',
            definition: { kind: 'builtin', id: 'session_summary' }, bindings: {} } });
        await owner.apply({ kind: 'group_create', groupId: 'group', instanceIds: ['checks'] });
        let release!: () => void;
        let started!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const issued = new Promise<void>(resolve => { started = resolve; });
        const writer = createHomeHubArtifactPortV1({ ...transport, update: async update => {
            started(); await held; return transport.update(update);
        } }, { accountId: 'one' });
        const first = createHomeHubAccountStore({ accountId: 'one', transport, isCurrent: () => true,
            execute: async intent => (await writer.apply(intent)).layout });
        await first.refresh();
        const write = first.dispatch({ kind: 'rename', instanceId: 'group', displayName: 'Release room' }, { rethrow: true });
        try {
            await issued;
            expect(first.getSnapshot().isWriting).toBe(true);
            const before = (await owner.read()).items.find(item => item.kind === 'group' && item.id === 'group');
            expect(before).toMatchObject({ kind: 'group', id: 'group' });
            expect(before).not.toHaveProperty('title', 'Release room');
            release(); await write;
            const reloaded = createHomeHubAccountStore({ accountId: 'one', transport, isCurrent: () => true,
                execute: async intent => (await owner.apply(intent)).layout });
            await reloaded.refresh();
            expect(reloaded.getSnapshot().status).toBe('ready');
            expect(reloaded.getSnapshot().layout.items.find(item => item.kind === 'group' && item.id === 'group'))
                .toMatchObject({ kind: 'group', id: 'group', title: 'Release room' });
            expect(first.getSnapshot().layout).toEqual(reloaded.getSnapshot().layout);
        } finally { release(); await write; }
    });
    it('keeps write presentation pending across reads and neighboring queued writes until both database acknowledgements arrive', async () => {
        const { transport, owner } = fixture();
        await owner.apply({ kind: 'visibility', sectionId: 'setup', hidden: true });
        let releaseFirst!: () => void;
        let releaseSecond!: () => void;
        let startedFirst!: () => void;
        let startedSecond!: () => void;
        const firstStarted = new Promise<void>(resolve => { startedFirst = resolve; });
        const secondStarted = new Promise<void>(resolve => { startedSecond = resolve; });
        const firstHeld = new Promise<void>(resolve => { releaseFirst = resolve; });
        const secondHeld = new Promise<void>(resolve => { releaseSecond = resolve; });
        let writes = 0;
        const heldTransport = { ...transport, update: async (input: Parameters<typeof transport.update>[0]) => {
            if (++writes === 1) { startedFirst(); await firstHeld; }
            else { startedSecond(); await secondHeld; }
            return transport.update(input);
        } };
        const writer = createHomeHubArtifactPortV1(heldTransport, { accountId: 'one' });
        const store = createHomeHubAccountStore({ accountId: 'one', transport: heldTransport, isCurrent: () => true,
            execute: async intent => (await writer.apply(intent)).layout });
        await store.refresh();
        const first = store.dispatch({ kind: 'setup_visibility', stepId: 'askHappier', hidden: true });
        const second = store.dispatch({ kind: 'setup_visibility', stepId: 'addPhone', hidden: true });
        try {
            await firstStarted;
            expect(store.getSnapshot().isWriting).toBe(true);
            await store.refresh();
            expect(store.getSnapshot().isWriting).toBe(true);
            releaseFirst(); await first; await secondStarted;
            expect(store.getSnapshot().isWriting).toBe(true);
            releaseSecond(); await second;
            expect(store.getSnapshot().isWriting).toBe(false);
            expect(store.getSnapshot()).toMatchObject({ status: 'ready', layout: { hidden: expect.arrayContaining(['setup:askHappier', 'setup:addPhone']) } });
            expect(store.getSnapshot().layout).toEqual(await owner.read());
        } finally { releaseFirst(); releaseSecond(); await Promise.all([first, second]); }
    });
    it('persists Ask Happier offer dismissal and restoration across clients', async () => {
        const { transport, owner } = fixture();
        const first = createHomeHubAccountStore({ accountId: 'one', transport, isCurrent: () => true, execute: async intent => (await owner.apply(intent)).layout });
        const second = createHomeHubAccountStore({ accountId: 'one', transport, isCurrent: () => true, execute: async intent => (await owner.apply(intent)).layout });
        await Promise.all([first.refresh(), second.refresh()]);
        await first.dispatch({ kind: 'setup_visibility', stepId: 'askHappier', hidden: true }, { rethrow: true });
        await second.refresh();
        expect(second.getSnapshot().layout.hidden).toContain('setup:askHappier');
        expect(await owner.read()).toEqual(second.getSnapshot().layout);
        // Dismissal is only the existing offer visibility intent, not a Bot/session deletion.
        await second.dispatch({ kind: 'setup_visibility', stepId: 'askHappier', hidden: false }, { rethrow: true });
        await first.refresh();
        expect(first.getSnapshot().layout.hidden).not.toContain('setup:askHappier');
    });
    it('rejects a failed semantic move while preserving its retry, then acknowledges the current Artifact order', async () => {
        const { boundary, transport, owner } = fixture();
        await owner.apply({ kind: 'visibility', sectionId: 'setup', hidden: true });
        const initial = await owner.read();
        let insertAtCommit = false;
        const moving = createHomeHubArtifactPortV1({ ...transport, update: async update => {
            if (insertAtCommit) {
                insertAtCommit = false;
                // A second client's commit makes this move's first CAS stale.
                await owner.apply({ kind: 'widget_add', instance: { v: 1, id: 'inserted', definition: { kind: 'installed', surface: { pluginId: 'acme.checks', localId: 'summary' } }, bindings: {} } });
            }
            return transport.update(update);
        } }, { accountId: 'one' });
        const store = createHomeHubAccountStore({ accountId: 'one', transport, isCurrent: () => true, execute: async intent => (await moving.apply(intent)).layout });
        await store.refresh();
        const intent = { kind: 'move_to' as const, sectionId: 'setup', position: { anchorId: 'start', placement: 'before' as const } };
        boundary.offline(true);
        // Both ordinary callbacks and checked drag moves use the same admission/save queue.
        await expect(store.dispatch(intent, { rethrow: true })).rejects.toThrow('offline');
        expect(store.getSnapshot()).toMatchObject({ layout: initial, status: 'error', failedIntent: intent });
        boundary.offline(false);
        await store.refresh();
        expect(store.getSnapshot()).toMatchObject({ layout: initial, status: 'error', failedIntent: intent });
        insertAtCommit = true;
        await store.retry();
        const acknowledged = store.getSnapshot();
        expect(acknowledged.status).toBe('ready');
        expect(acknowledged.failedIntent).toBeUndefined();
        expect(acknowledged.layout.order).toContain('inserted');
        expect(acknowledged.layout.order.indexOf('setup')).toBeLessThan(acknowledged.layout.order.indexOf('start'));
        expect(await owner.read()).toEqual(acknowledged.layout);
    });
    it('keeps a failed edit visible across invalidation and retries the same semantic intent', async () => {
        const { transport, owner } = fixture();
        let fail = true;
        const store = createHomeHubAccountStore({ accountId: 'one', transport, isCurrent: () => true, execute: async intent => {
            if (fail) throw Object.assign(new Error('server unavailable'), { code: 'server_unreachable' });
            return (await owner.apply(intent)).layout;
        } });
        await store.refresh();
        const intent = { kind: 'setup_visibility' as const, stepId: 'addPhone', hidden: true };
        await store.dispatch(intent);
        expect(store.getSnapshot()).toMatchObject({ status: 'error', errorCode: 'server_unreachable', failedIntent: intent, layout: getHomeHubDefaultLayoutV1() });
        await store.refresh();
        expect(store.getSnapshot()).toMatchObject({ status: 'error', errorCode: 'server_unreachable', failedIntent: intent });
        fail = false;
        await store.retry();
        expect(store.getSnapshot()).toMatchObject({ status: 'ready', layout: { hidden: expect.arrayContaining(['setup:addPhone']) } });
        expect(store.getSnapshot().failedIntent).toBeUndefined();
        expect(await owner.read()).toEqual(store.getSnapshot().layout);
    });

    it('does not let an older read overwrite an acknowledged edit or retain another Account projection', async () => {
        const { transport, owner } = fixture();
        let finish: (() => void) | undefined;
        const pending = new Promise<void>(resolve => { finish = resolve; });
        let current = true;
        const store = createHomeHubAccountStore({ accountId: 'one', transport: { ...transport, read: async () => { await pending; return null; } }, isCurrent: () => current, execute: async intent => (await owner.apply(intent)).layout });
        const refresh = store.refresh();
        await store.dispatch({ kind: 'setup_visibility', stepId: 'addMachine', hidden: true });
        const acknowledged = store.getSnapshot();
        finish!(); await refresh;
        expect(store.getSnapshot()).toBe(acknowledged);
        current = false;
        await expect(store.dispatch({ kind: 'reset' }, { rethrow: true })).rejects.toMatchObject({ code: 'home_hub_scope_retired' });
        await store.dispatch({ kind: 'reset' });
        expect(await owner.read()).toEqual(acknowledged.layout);
        expect(store.getSnapshot()).toBe(acknowledged);
    });

    it('does not advance the held Artifact revision when a read races a local write and is discarded (SECURITY-51 L2)', async () => {
        const { transport, owner } = fixture();
        await owner.apply({ kind: 'visibility', sectionId: 'setup', hidden: true });
        let finishRead!: () => void;
        let readStarted!: () => void;
        const readGate = new Promise<void>(resolve => { finishRead = resolve; });
        const readEntered = new Promise<void>(resolve => { readStarted = resolve; });
        let intercept = false;
        const racingTransport: HomeHubArtifactTransportV1 = {
            ...transport,
            read: async (id, options) => {
                if (intercept) {
                    intercept = false;
                    readStarted();
                    await readGate;
                }
                return transport.read(id, options);
            },
        };
        const store = createHomeHubAccountStore({
            accountId: 'one',
            transport: racingTransport,
            isCurrent: () => true,
            execute: async intent => (await owner.apply(intent)).layout,
        });
        await store.refresh();
        expect(store.holdsArtifact({ headerVersion: 1, bodyVersion: 1 })).toBe(true);

        // Start a refresh that will see R2 (headerVersion: 2, bodyVersion: 2), then race it with a local write.
        intercept = true;
        const racingRefresh = store.refresh();
        await readEntered;
        await store.dispatch({ kind: 'setup_visibility', stepId: 'addMachine', hidden: true });
        finishRead();
        await racingRefresh;

        // Because the read was discarded (before !== writes), the held Artifact revision must not have advanced to R2.
        expect(store.holdsArtifact({ headerVersion: 2, bodyVersion: 2 })).toBe(false);
        expect(store.holdsArtifact({ headerVersion: 2 })).toBe(false);
    });
});
