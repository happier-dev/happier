import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createDeferred, renderHook } from '@/dev/testkit';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import {
    createArtifactInventoryDemandHarness,
    initializeArtifactInventoryDemandHarness,
} from '@/dev/testkit/harness/artifactInventoryDemandHarness';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { ArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { RETURNED_ITEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';
import type { ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

await initializeArtifactInventoryDemandHarness();
const { storage } = await import('@/sync/domains/state/storage');
const { useReturnedResults } = await import('./useReturnedResults');

const projectKey = 'release-project';
const sessionId = 'lead-session';
const returnedBySession = { v: 1, at: 20, by: { kind: 'session', id: sessionId } } satisfies ArtifactReturnedV1;
const returnedToSession = {
    v: 1, at: 30, by: { kind: 'execution_run', id: 'run-id', sessionId: 'delegating-session' }, forSessionId: sessionId,
} satisfies ArtifactReturnedV1;

function artifactId(index: number) {
    return `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`;
}

describe('Returned results from the Artifact browser inventory', () => {
    let fixture: Awaited<ReturnType<typeof createArtifactInventoryDemandHarness>>;
    beforeEach(async () => { fixture = await createArtifactInventoryDemandHarness(); });
    afterEach(async () => { await fixture?.dispose(); });

    function document(index: number, provenance: ArtifactRevisionProvenanceV1, bodyVersion = 1) {
        return createPlainArtifactHttpFixture({
            id: artifactId(index), rawHeader: { kind: 'markdown', title: `Doc ${index}` }, provenance,
            title: `Doc ${index}`, isDecrypted: true, headerVersion: 1, bodyVersion,
            seq: index, createdAt: index, updatedAt: index,
        }, fixture.accountId);
    }

    it('matches Project and Session independently, ignores unpublished and unreadable returns, and orders by return time', async () => {
        const serverId = storage.getState().settingsScope!.serverId;
        fixture.inventory = [
            document(51, { projectKey, returned: returnedBySession }, 3),
            document(10, { projectKey, returned: returnedToSession }),
            document(52, { projectKey: 'other-project', returned: { ...returnedToSession, at: 45 } }),
            document(53, { projectKey }),
            { ...document(54, { projectKey }), provenance: 'unreadable version details' },
            document(55, { returned: { v: 1, at: 40, by: { kind: 'workflow_run', id: 'workflow-id', sessionId } } }),
            document(56, { projectKey, returned: { ...returnedToSession, at: 25, forSessionId: 'other-session' } }),
            document(57, { projectKey, returned: { ...returnedToSession, at: 50 } }),
        ];
        const unreadable = fixture.inventory.at(-1)!;
        fixture.inventory[fixture.inventory.length - 1] = { ...unreadable, header: 'unreadable header' };
        const hook = await renderHook(({ kind }: { kind: 'project' | 'session' }) => useReturnedResults(
            kind === 'project' ? { kind, projectKey, serverId } : { kind, sessionId, serverId }, { enabled: true },
        ), { initialProps: { kind: 'project' } });
        try {
            await fixture.settleInventory();
            expect(hook.getCurrent().rows.map(row => row.artifact.id)).toEqual([artifactId(10), artifactId(56), artifactId(51)]);
            expect(hook.getCurrent().rows[2]).toMatchObject({ serverId, returned: returnedBySession, returnedVersion: 1, latestVersion: 3 });
            const session = await hook.rerender({ kind: 'session' });
            expect(session.rows.map(row => row.artifact.id)).toEqual([artifactId(52), artifactId(55), artifactId(10), artifactId(51)]);
            expect(fixture.bodyReads).toEqual([]);
            expect(fixture.exactReads).toEqual([]);
        } finally { await hook.unmount(); }
    });

    it('keeps every returned result when the store lets go of contents nobody reads', async () => {
        const serverId = storage.getState().settingsScope!.serverId;
        fixture.inventory = [document(10, { projectKey, returned: returnedToSession }), document(11, { projectKey, returned: returnedBySession })];
        const scope = { kind: 'session', serverId, sessionId } as const;
        const hook = await renderHook(() => useReturnedResults(scope, { enabled: true }));
        try {
            await fixture.settleInventory();
            const before = hook.getCurrent().rows;
            expect(before.map(row => row.key)).toEqual([artifactId(10), artifactId(11)]);
            await act(async () => {
                const opened = storage.getState().artifacts[artifactId(10)];
                if (!opened?.isDecrypted) throw new Error('Expected an opened row');
                storage.getState().updateArtifact({ ...opened, body: 'Opened once' });
            });
            await act(async () => { storage.getState().evictArtifactContent([artifactId(10), artifactId(11)]); });
            expect(storage.getState().artifacts[artifactId(10)]?.body).toBeUndefined();
            expect(storage.getState().artifactRetainedContentIds.size).toBe(0);
            expect(hook.getCurrent().rows.map(row => row.key)).toEqual([artifactId(10), artifactId(11)]);
        } finally { await hook.unmount(); }
    });

    it('gives a Workflow Run only what that Run gave back', async () => {
        const serverId = storage.getState().settingsScope!.serverId;
        fixture.inventory = [
            document(10, { returned: { v: 1, at: 20, by: { kind: 'workflow_run', id: 'run-a', sessionId } } }),
            document(11, { returned: { v: 1, at: 30, by: { kind: 'workflow_run', id: 'run-a', sessionId: 'step-session' }, forSessionId: sessionId } }),
            document(12, { returned: { v: 1, at: 40, by: { kind: 'workflow_run', id: 'run-b', sessionId } } }),
            document(13, { returned: { v: 1, at: 50, by: { kind: 'execution_run', id: 'run-a', sessionId } } }),
        ];
        const hook = await renderHook(({ home }: { home: string }) => useReturnedResults({ kind: 'run', runId: 'run-a', serverId: home }, { enabled: true }),
            { initialProps: { home: serverId } });
        try {
            await fixture.settleInventory();
            expect(hook.getCurrent().rows.map(row => row.key)).toEqual([artifactId(11), artifactId(10)]);
            expect((await hook.rerender({ home: 'another-home' })).rows).toEqual([]);
        } finally { await hook.unmount(); }
    });

    it('opens the version a later report named, and the first one while no report named any', async () => {
        const serverId = storage.getState().settingsScope!.serverId;
        fixture.inventory = [
            document(10, { returned: returnedToSession }, 3),
            document(11, { returned: { ...returnedBySession, bodyVersion: 2 } }, 3),
        ];
        const hook = await renderHook(() => useReturnedResults({ kind: 'session', sessionId, serverId }, { enabled: true }));
        try {
            await fixture.settleInventory();
            expect(hook.getCurrent().rows).toMatchObject([
                { key: artifactId(10), returnedVersion: 1, latestVersion: 3 },
                { key: artifactId(11), returnedVersion: 2, latestVersion: 3 },
            ]);
        } finally { await hook.unmount(); }
    });

    it('shows a project the results its checkout got back before joining it, and nothing of another checkout', async () => {
        const serverId = storage.getState().settingsScope!.serverId;
        const checkout = { serverId, machineId: 'machine', createdAtMs: 1 };
        fixture.inventory = [
            document(10, { projectKey, returned: returnedToSession }),
            document(11, { projectKey: 'joined-checkout', returned: returnedToSession }),
            document(12, { projectKey: 'separate-checkout', returned: returnedToSession }),
        ];
        const hook = await renderHook(() => useReturnedResults({ kind: 'project', projectKey, serverId }, { enabled: true }));
        try {
            await fixture.settleInventory();
            expect(hook.getCurrent().rows.map(row => row.key)).toEqual([artifactId(10)]);
            await act(async () => {
                applyProjectAccountRowsFixture(storage, { workspaceRefs: [
                    { ...checkout, id: 'joined-checkout', rootPath: '/repo/joined', projectKey },
                    { ...checkout, id: 'separate-checkout', rootPath: '/repo/separate' },
                ] });
            });
            expect(hook.getCurrent().rows.map(row => row.key).sort()).toEqual([artifactId(10), artifactId(11)]);
        } finally { await hook.unmount(); }
    });

    it('leaves a snapshot somebody posted out, unless the list asks for snapshots', async () => {
        const serverId = storage.getState().settingsScope!.serverId;
        const posted = { v: 1, at: 40, by: { kind: 'account', id: fixture.accountId, sessionId },
            source: { itemId: 'kept-page', revision: '3' } } satisfies ArtifactReturnedV1;
        fixture.inventory = [document(10, { returned: returnedToSession }), document(11, { returned: posted })];
        const scope = { kind: 'session', serverId, sessionId } as const;
        const hook = await renderHook(({ snapshots }: { snapshots?: true }) => useReturnedResults(scope, { enabled: true, snapshots }),
            { initialProps: {} });
        try {
            await fixture.settleInventory();
            expect(hook.getCurrent().rows.map(row => row.key)).toEqual([artifactId(10)]);
            const all = await hook.rerender({ snapshots: true });
            expect(all.rows.map(row => row.key)).toEqual([artifactId(11), artifactId(10)]);
        } finally { await hook.unmount(); }
    });

    it('leaves an item of another source out, unless the list asks for items, which is one list request more', async () => {
        const serverId = storage.getState().settingsScope!.serverId;
        const item = createPlainArtifactHttpFixture({
            id: artifactId(11), rawHeader: { kind: RETURNED_ITEM_ARTIFACT_KIND_V1, title: 'Plant the cedar', item: {
                kind: 'source_item', title: 'Plant the cedar', address: { kind: 'url', url: 'https://tasks.example.test/42' } } },
            provenance: { returned: { ...returnedToSession, at: 40 } },
            title: 'Plant the cedar', isDecrypted: true, headerVersion: 1, bodyVersion: 1, body: null, seq: 11, createdAt: 11, updatedAt: 11,
        }, fixture.accountId);
        fixture.inventory = [document(10, { returned: returnedToSession }), item];
        const scope = { kind: 'session', serverId, sessionId } as const;
        const hook = await renderHook(({ items }: { items?: true }) => useReturnedResults(scope, { enabled: true, items }),
            { initialProps: {} });
        try {
            await fixture.settleInventory();
            expect(hook.getCurrent().rows.map(row => row.key)).toEqual([artifactId(10)]);
            const before = fixture.pages.length;
            await hook.rerender({ items: true });
            await vi.waitFor(() => expect(hook.getCurrent().rows.map(row => row.key)).toEqual([artifactId(11), artifactId(10)]));
            expect(hook.getCurrent().loaded).toBe(true);
            expect(fixture.pages.length - before).toBe(1);
            // Held now, it still isn't a Document for the lists and pickers that never asked for it.
            expect(Object.keys(storage.getState().artifactBrowserArtifacts)).not.toContain(artifactId(11));
            expect((await hook.rerender({ items: undefined })).rows.map(row => row.key)).toEqual([artifactId(10)]);
        } finally { await hook.unmount(); }
    });

    it('starts no read while disabled, keeps held rows through a failed refresh, and releases inventory demand', async () => {
        const serverId = storage.getState().settingsScope!.serverId;
        fixture.inventory = [document(10, { projectKey, returned: returnedToSession })];
        const started = createDeferred<void>();
        const release = createDeferred<void>();
        const scope = { kind: 'project', serverId, projectKey } as const;
        const hook = await renderHook(({ enabled }: { enabled: boolean }) => useReturnedResults(scope, { enabled }),
            { initialProps: { enabled: false } });
        try {
            await fixture.recoverSnapshot();
            expect(fixture.pages).toEqual([]);
            expect(hook.getCurrent()).toMatchObject({ loaded: false, failed: false, rows: [] });
            fixture.holdList = () => { started.resolve(); return release.promise; };
            await hook.rerender({ enabled: true });
            await started.promise;
            expect(hook.getCurrent()).toMatchObject({ loaded: false, failed: false, rows: [] });
            await act(async () => { release.resolve(); await fixture.settleInventory(); });
            expect(hook.getCurrent()).toMatchObject({ loaded: true, failed: false });
            const rows = hook.getCurrent().rows;
            expect(rows).toHaveLength(1);

            const coldDisabled = await renderHook(() => useReturnedResults(scope, { enabled: false }));
            try {
                expect(coldDisabled.getCurrent().rows[0]).toMatchObject({ artifact: { id: artifactId(10) } });
            } finally { await coldDisabled.unmount(); }

            fixture.listFailure = 403;
            await act(async () => { hook.getCurrent().retry(); });
            await vi.waitFor(() => expect(hook.getCurrent().failed).toBe(true));
            expect(hook.getCurrent().rows).toBe(rows);
            expect(hook.getCurrent().loaded).toBe(true);

            fixture.listFailure = null;
            fixture.holdList = null;
            await hook.rerender({ enabled: false });
            expect(hook.getCurrent().rows).toBe(rows);
            fixture.pages.length = 0;
            await act(async () => { hook.getCurrent().retry(); await fixture.recoverSnapshot(); });
            expect(fixture.pages).toEqual([]);
            expect(hook.getCurrent().rows).toBe(rows);

            const foreign = await renderHook(() => useReturnedResults({ ...scope, serverId: 'another-home' }, { enabled: true }));
            try {
                await act(async () => { foreign.getCurrent().retry(); await fixture.recoverSnapshot(); });
                expect(foreign.getCurrent()).toMatchObject({ loaded: false, failed: false, rows: [] });
                expect(fixture.pages).toEqual([]);
            } finally { await foreign.unmount(); }

            await act(async () => { storage.getState().deleteArtifact(artifactId(10), 'unavailable'); });
            expect(hook.getCurrent().rows).toEqual([]);
            fixture.inventory = [];
            await hook.rerender({ enabled: true });
            await act(async () => { await fixture.recoverSnapshot(); });
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ loaded: true, failed: false, rows: [] }));
            expect(fixture.pages.some(page => page.headers === 0)).toBe(true);
        } finally { release.resolve(); await hook.unmount(); }
    });

    it('resumes an Overview from its current inventory without fetching another page', async () => {
        const serverId = storage.getState().settingsScope!.serverId;
        const scope = { kind: 'session', serverId, sessionId } as const;
        fixture.inventory = [document(10, { returned: returnedToSession })];
        const hook = await renderHook(({ enabled }: { enabled: boolean }) => useReturnedResults(scope, { enabled, reuseCurrent: true }),
            { initialProps: { enabled: true } });
        try {
            await fixture.settleInventory();
            expect(fixture.pages).toHaveLength(1);
            expect(hook.getCurrent().rows[0]?.key).toBe(artifactId(10));
            await hook.rerender({ enabled: false });
            expect(hook.getCurrent().rows[0]?.key).toBe(artifactId(10));
            await hook.rerender({ enabled: true });
            await act(async () => { await fixture.settleInventory(); });
            expect(fixture.pages).toHaveLength(1);
        } finally { await hook.unmount(); }
    });

    it('keeps the rows and their array across unrelated updates while replacing the changed result', async () => {
        const serverId = storage.getState().settingsScope!.serverId;
        fixture.inventory = [document(10, { projectKey, returned: returnedToSession }),
            document(11, { projectKey, returned: returnedBySession }), document(12, { projectKey })];
        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useReturnedResults({ kind: 'project', projectKey, serverId }, { enabled: true });
        });
        try {
            await act(async () => { await fixture.settleInventory(); });
            const initial = hook.getCurrent().rows;
            expect(initial).toHaveLength(2);
            const rendersAfterSettle = renders;
            await act(async () => {
                const owner = storage.getState();
                owner.updateArtifact({ ...owner.artifacts[artifactId(12)]!, bodyVersion: 2 });
            });
            expect(hook.getCurrent().rows).toBe(initial);
            // Unrelated artifact update must not re-render consumers of useReturnedResults.
            expect(renders).toBe(rendersAfterSettle);
            await act(async () => {
                const owner = storage.getState();
                owner.updateArtifact({ ...owner.artifacts[artifactId(10)]!, bodyVersion: 2 });
            });
            const current = hook.getCurrent().rows;
            expect(current).not.toBe(initial);
            expect(renders).toBe(rendersAfterSettle + 1);
            expect(current[0]).toMatchObject({ returnedVersion: 1, latestVersion: 2 });
            expect(current[1]).toBe(initial[1]);
        } finally { await hook.unmount(); }
    });
});
