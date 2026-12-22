import { act, createElement, type PropsWithChildren } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderHook } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useArtifacts } from '@/sync/store/hooks';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useStorageInventoryRead } from './artifactActionsClient';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

// Settle the lazy executor import before measuring the hook's reads and renders.
await import('@/sync/ops/actions/defaultActionExecutor');

const initialState = getStorage().getState();
let disposeHome: (() => Promise<void>) | undefined;
afterEach(async () => {
    await act(async () => {
        await disposeHome?.();
        disposeHome = undefined;
        retireActiveServerAccountScopeLifetime();
        invalidateAccountEncryptionModeCache();
        getStorage().setState(initialState, true);
    });
    vi.restoreAllMocks();
});

const publishArtifactChange = (serverId: string, artifactId: string) =>
    publishHomeAccountChange(serverId, [artifactId], { feedPageConsumed: true, changeKinds: ['artifact'] });

const inventory = (bytes: number, limit: number | null) => ({ totalBytes: bytes, artifactLimitBytes: limit, unmeasuredKinds: [],
    byKind: { artifacts: bytes, pluginArtifacts: 0, discussionAttachments: 0, accountPets: 0, pluginCollections: 0 } });

describe('Artifacts storage meter', () => {
    it('coalesces revisions while the Storage meter is hidden and avoids a read on an unchanged return', async () => {
        let bytes = 100;
        const served = await serveActionHomes({
            homes: [{ key: 'owner', serverUrl: 'https://artifact-meter-presentation.test', accountId: 'owner' }],
            route: request => request.path === '/v1/artifacts/storage/usage' ? Response.json(inventory(bytes, 1000)) : undefined,
        });
        disposeHome = served.dispose;
        const artifact: DecryptedArtifact = { id: 'hidden-meter-document', title: 'Notes', isDecrypted: true,
            header: { title: 'Notes' }, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            access: 'owner', storageMode: 'plain' };
        getStorage().getState().addArtifact(artifact);
        let presented = true;
        const hook = await renderHook(() => useStorageInventoryRead({ kinds: [] }), {
            wrapper: ({ children }: PropsWithChildren) => createElement(PluginSurfaceFocusEligibilityProvider, {
                active: false, presentationActive: presented, children,
            }),
        });
        const countReads = () => served.requests.filter(request => request.path === '/v1/artifacts/storage/usage').length;
        await vi.waitFor(() => expect(hook.getCurrent().inventory?.totalBytes).toBe(100));
        const countAtOpen = countReads();

        presented = false;
        await hook.rerender();
        bytes = 200;
        await act(async () => { publishArtifactChange(served.homes.owner!.id, artifact.id); });
        await flushHookEffects();
        bytes = 300;
        await act(async () => { publishArtifactChange(served.homes.owner!.id, artifact.id); });
        await flushHookEffects();
        const countWhileHidden = countReads() - countAtOpen;

        presented = true;
        await hook.rerender();
        await vi.waitFor(() => expect(hook.getCurrent().inventory?.totalBytes).toBe(300));
        const countOnReturn = countReads() - countAtOpen - countWhileHidden;

        presented = false;
        await hook.rerender();
        presented = true;
        await hook.rerender();
        const countOnUnchangedReturn = countReads() - countAtOpen - countWhileHidden - countOnReturn;
        await hook.unmount();
        expect({ countAtOpen, countWhileHidden, countOnReturn, countOnUnchangedReturn }).toEqual({
            countAtOpen: 1, countWhileHidden: 0, countOnReturn: 1, countOnUnchangedReturn: 0,
        });
    });

    it('does not re-read usage for hydration, unchanged echoes, or access-only projections', async () => {
        const served = await serveActionHomes({
            homes: [{ key: 'owner', serverUrl: 'https://artifact-meter-projection.test', accountId: 'owner' }],
            route: request => request.path === '/v1/artifacts/storage/usage'
                ? Response.json(inventory(100, null))
                : undefined,
        });
        disposeHome = served.dispose;
        // The authenticated list includes revisions and authority even while the body is cold.
        const header: DecryptedArtifact = { id: 'cold-document', title: 'Notes', isDecrypted: true,
            header: { title: 'Notes' }, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            ownerAccountId: 'owner', access: 'owner', storageMode: 'plain' };
        getStorage().getState().addArtifact(header);
        const hook = await renderHook(() => useStorageInventoryRead({ kinds: [] }));
        const countReads = () => served.requests.filter(request => request.path === '/v1/artifacts/storage/usage').length;
        await vi.waitFor(() => expect(countReads()).toBe(1));
        expect(served.requests.find(request => request.path === '/v1/artifacts/storage/usage')
            ?.url.searchParams.get('kinds')).toBe('');
        const opened = { ...header, body: 'Notes' };
        await act(async () => { getStorage().getState().updateArtifact(opened); });
        await flushHookEffects();
        expect(countReads()).toBe(1);
        await act(async () => { getStorage().getState().applyArtifacts([{ ...header }]); });
        await flushHookEffects();
        expect(countReads()).toBe(1);
        await act(async () => { getStorage().getState().updateArtifact({ ...opened, access: 'admin' }); });
        await flushHookEffects();
        expect(countReads()).toBe(1);
        await act(async () => { getStorage().getState().updateArtifact({ ...opened, headerVersion: 2 }); });
        await act(async () => { getStorage().getState().applyArtifacts([{ ...header, id: 'later-page-header' }]); });
        await flushHookEffects();
        expect(countReads()).toBe(1);
        await hook.unmount();
    });

    it('re-reads authoritative usage after mutations while the meter remains mounted', async () => {
        let usedBytes = 100;
        let usageUnavailable = false;
        const served = await serveActionHomes({
            homes: [{ key: 'owner', serverUrl: 'https://artifact-meter-mutations.test', accountId: 'owner' }],
            route: (request) => request.path === '/v1/artifacts/storage/usage'
                ? usageUnavailable ? Response.json({ error: 'unavailable' }, { status: 503 })
                    : Response.json(inventory(usedBytes, 1000))
                : undefined,
        });
        disposeHome = served.dispose;
        const documentId = 'document';
        const hook = await renderHook(() => useStorageInventoryRead({ kinds: [] }));
        await vi.waitFor(() => expect(hook.getCurrent().inventory?.totalBytes).toBe(100));

        usedBytes = 300;
        await act(async () => { publishArtifactChange(served.homes.owner!.id, documentId); });
        await vi.waitFor(() => expect(hook.getCurrent().inventory?.totalBytes).toBe(300));

        usedBytes = 550;
        await act(async () => { publishArtifactChange(served.homes.owner!.id, documentId); });
        await vi.waitFor(() => expect(hook.getCurrent().inventory?.totalBytes).toBe(550));

        usageUnavailable = true;
        await act(async () => { publishArtifactChange(served.homes.owner!.id, documentId); });
        await flushHookEffects();
        expect(hook.getCurrent().inventory?.totalBytes).toBe(550);

        usedBytes = 800;
        usageUnavailable = false;
        await act(async () => { publishArtifactChange(served.homes.owner!.id, documentId); });
        await vi.waitFor(() => expect(hook.getCurrent().inventory?.totalBytes).toBe(800));

        usedBytes = 0;
        await act(async () => { publishArtifactChange(served.homes.owner!.id, documentId); });
        await vi.waitFor(() => expect(hook.getCurrent().inventory?.totalBytes).toBe(0));
        await hook.unmount();
    });

    it('refreshes Account Storage once for a Home feed page containing two peer deletions', async () => {
        const ids = ['44444444-4444-4444-8444-444444444444', '55555555-5555-4555-8555-555555555555'];
        const items = ids.map((artifactId, index) => ({
            id: artifactId, kind: 'artifacts', storedSizeBytes: 120 - index * 40, createdAt: 1,
            location: { kind: 'artifact', artifactId },
        }));
        let deleted = false;
        const served = await serveActionHomes({
            homes: [{ key: 'owner', serverUrl: 'https://storage-peer-change.test', accountId: 'owner' }],
            route: request => request.path === '/v1/artifacts/storage/usage'
                ? Response.json({ ...inventory(deleted ? 0 : 200, null), page: { items: deleted ? [] : items } })
                : undefined,
        });
        disposeHome = served.dispose;
        const home = served.homes.owner!.id;
        const countReads = () => served.requests.filter(request => request.path === '/v1/artifacts/storage/usage').length;
        const hook = await renderHook(() => useStorageInventoryRead());
        try {
            await vi.waitFor(() => expect(hook.getCurrent().items).toEqual(items));
            expect(countReads()).toBe(1);

            deleted = true;
            for (const id of ids) {
                await act(async () => {
                    publishHomeAccountChange(home, [id], { source: 'socket', changesCatchUp: true, changeKinds: ['artifact'] });
                });
                await flushHookEffects();
                expect(countReads()).toBe(1);
            }

            await act(async () => {
                publishHomeAccountChange(home, ids, { feedPageConsumed: true, changeKinds: ['artifact'] });
            });
            await vi.waitFor(() => expect(hook.getCurrent().items).toEqual([]));
            expect(hook.getCurrent().inventory?.totalBytes).toBe(0);
            expect(countReads()).toBe(2);
        } finally { await hook.unmount(); }
    });

    it('never carries another Home\'s budget into the active Account when its usage read fails', async () => {
        const usage = inventory(321, 1000);
        const served = await serveActionHomes({
            homes: [
                { key: 'first', serverUrl: 'https://artifact-meter-first.test', accountId: 'first-owner' },
                { key: 'second', serverUrl: 'https://artifact-meter-second.test', accountId: 'second-owner' },
            ],
            route: (request) => request.path === '/v1/artifacts/storage/usage'
                ? request.home === 'first' ? Response.json(usage) : Response.json({ error: 'unavailable' }, { status: 503 })
                : undefined,
        });
        disposeHome = served.dispose;
        const firstScope = { serverId: served.homes.first!.id, accountId: 'first-owner' };
        const secondScope = { serverId: served.homes.second!.id, accountId: 'second-owner' };
        getStorage().setState({ profileScope: firstScope, settingsScope: firstScope });
        const hook = await renderHook(() => useStorageInventoryRead({ kinds: [] }));
        await vi.waitFor(() => expect(hook.getCurrent().inventory).toEqual(usage));

        await act(async () => { getStorage().setState({ profileScope: secondScope, settingsScope: secondScope }); });
        await hook.rerender();
        await flushHookEffects();
        expect(hook.getCurrent().inventory).toBeNull();
        await vi.waitFor(() => expect(served.requests.filter((request) => request.path === '/v1/artifacts/storage/usage')
            .map((request) => [request.home, request.accountId])).toEqual([
                ['first', 'first-owner'], ['second', 'second-owner'],
            ]));
        await hook.unmount();
    });

    it('keeps the storage owner\'s typed refusal of a first page, and of a next page while the first stays', async () => {
        let refuseFirst = true;
        const served = await serveActionHomes({
            homes: [{ key: 'owner', serverUrl: 'https://storage-refusals.test', accountId: 'owner' }],
            route: (request) => {
                if (request.path !== '/v1/artifacts/storage/usage') return undefined;
                if (refuseFirst) return Response.json({ error: 'discussion_not_found' }, { status: 404 });
                return request.url.searchParams.get('cursor') === 'page-2'
                    ? Response.json({ error: 'invalid_storage_inventory_cursor' }, { status: 400 })
                    : Response.json({ ...inventory(100, null), page: { items: [], nextCursor: 'page-2' } });
            },
        });
        disposeHome = served.dispose;
        const scope = { serverId: served.homes.owner!.id, accountId: 'owner' };
        const selection = { home: scope, scope: { kind: 'discussion' as const, discussionId: 'gone' } };
        const hook = await renderHook(() => useStorageInventoryRead(selection));
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('failed'));
        expect(hook.getCurrent().failure?.code).toBe('discussion_not_found');

        refuseFirst = false;
        await act(async () => { hook.getCurrent().retry(); });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
        expect(hook.getCurrent().failure).toBeNull();
        await act(async () => { hook.getCurrent().more?.(); });
        await vi.waitFor(() => expect(hook.getCurrent().moreFailure?.code).toBe('invalid_storage_inventory_cursor'));
        // The page already read stays; the next page's refusal carries its own code, and More asks for the same page again.
        expect(hook.getCurrent().inventory?.totalBytes).toBe(100);
        expect(hook.getCurrent().more).not.toBeNull();
        await act(async () => { hook.getCurrent().more?.(); });
        await vi.waitFor(() => expect(served.requests.filter(request => request.path === '/v1/artifacts/storage/usage')
            .map(request => request.url.searchParams.get('cursor'))).toEqual([null, null, 'page-2', 'page-2']));
        await hook.unmount();
    });
});

describe('Artifacts list projection', () => {
    it('does no row projection work or rendering for unrelated store notifications and stays fresh', async () => {
        let projectedRows = 0;
        const artifact: DecryptedArtifact = { id: 'visible', title: 'Notes', isDecrypted: true,
            header: { title: 'Notes' }, headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            get draft() { projectedRows += 1; return false; }, access: 'owner', storageMode: 'plain' };
        getStorage().setState({ isDataReady: true });
        getStorage().getState().addArtifact(artifact);
        projectedRows = 0;
        let renders = 0;
        const hook = await renderHook(() => { renders += 1; return useArtifacts(); });
        expect(hook.getCurrent().map(row => row.id)).toEqual(['visible']);
        expect(projectedRows).toBeGreaterThan(0);
        projectedRows = 0;
        renders = 0;
        await act(async () => { getStorage().setState({ artifactsLoaded: true }); });
        expect(projectedRows).toBe(0);
        expect(renders).toBe(0);
        const before = hook.getCurrent();
        await act(async () => { getStorage().getState().addArtifact({ ...artifact, id: 'newer', updatedAt: 2 }); });
        expect(hook.getCurrent()).not.toBe(before);
        expect(hook.getCurrent().map(row => row.id)).toEqual(['newer', 'visible']);
        const hydratedRows = hook.getCurrent();
        await act(async () => { getStorage().setState({ isDataReady: false }); });
        expect(hook.getCurrent()).toBe(hydratedRows);
        // A completed inventory carries its read basis; a hydration batch is additive.
        const inventoryReadStartedWith = getStorage().getState().artifacts;
        await act(async () => { getStorage().getState().applyArtifacts([], inventoryReadStartedWith); });
        expect(hook.getCurrent()).toEqual([]);
        await hook.unmount();
    });
});
