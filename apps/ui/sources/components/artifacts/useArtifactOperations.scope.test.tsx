import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    confirmResult: true, renderCustomModals: true,
}).module);

const { Modal, ModalProvider } = await import('@/modal');
const { useArtifactOperations } = await import('./useArtifactOperations');
const { useArtifactAudience } = await import('./useArtifactAudience');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { getStorage } = await import('@/sync/domains/state/storage');
const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const initialState = getStorage().getState();
await import('@/sync/ops/actions/defaultActionExecutor');
let served: Awaited<ReturnType<typeof serveActionHomes>> | undefined;

afterEach(async () => {
    Modal.hideAll();
    standardCleanup();
    await served?.dispose();
    served = undefined;
    getStorage().setState(initialState, true);
    vi.restoreAllMocks();
});

async function setup() {
    const artifact: Extract<DecryptedArtifact, { isDecrypted: true }> = {
        id: 'same-artifact', title: 'Source Home document', isDecrypted: true,
        header: { title: 'Source Home document' }, body: 'Source Home body',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        ownerAccountId: 'source-owner', access: 'owner', storageMode: 'plain', publicAudience: 'none',
    };
    const source = createArtifactStoreBoundary({ ownerAccountId: () => 'source-owner', encryptionMode: 'plain' });
    source.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'source-owner'));
    const focused = createArtifactStoreBoundary({ ownerAccountId: () => 'focused-owner', encryptionMode: 'plain' });
    let focusedGrantRead: Promise<void> | undefined;
    focused.replaceStoredRow(createPlainArtifactHttpFixture({ ...artifact, title: 'Focused Home document',
        header: { title: 'Focused Home document' }, ownerAccountId: 'focused-owner' }, 'focused-owner'));
    served = await serveActionHomes({ homes: [
        { key: 'source', serverUrl: 'https://artifact-operation-source.test', serverIdentityId: 'srv_artifact_source', accountId: 'source-owner', currentAccount: true },
        { key: 'focused', serverUrl: 'https://artifact-operation-focused.test', accountId: 'focused-owner', currentAccount: true },
    ], route: async request => {
        if (request.home === 'focused' && request.path.endsWith('/grants')) await focusedGrantRead;
        return (request.home === 'source' ? source : focused).handle(request.path, {
            method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        }) ?? undefined;
    } });
    return { home: served, artifact: { ...artifact, sourceServerId: served.homes.source!.id }, source, focused,
        holdFocusedGrants: (pending: Promise<void>) => { focusedGrantRead = pending; } };
}

async function renderOperations(artifact: DecryptedArtifact, onDeleted?: (id: string) => void) {
    const hook = await renderHook(() => ({ ...useArtifactOperations(artifact, onDeleted),
        binding: useServerCredentialAccountScopeBinding(artifact.sourceServerId).binding }));
    await vi.waitFor(() => expect(hook.getCurrent().binding?.isCurrent()).toBe(true));
    await flushHookEffects();
    return hook;
}

describe('Artifact operations on a Home other than the focused Home', () => {
    it('opens Share against the Artifact Home and its Account', async () => {
        const { home, artifact } = await setup();
        const screen = await renderScreen(<ModalProvider />);
        const hook = await renderOperations(artifact);
        await act(async () => { hook.getCurrent().share(); });
        await vi.waitFor(() => expect(home.requests.some(request => request.path.endsWith('/grants'))).toBe(true));
        expect(home.requests.filter(request => request.path.endsWith('/grants')).map(request => [request.home, request.accountId]))
            .toEqual([['source', 'source-owner']]);
        // The link opens this document for a recipient who is on another Home.
        expect(vi.mocked(Modal.show).mock.calls.at(-1)?.[0].props)
            .toMatchObject({ linkPath: `/artifacts/${artifact.id}?serverId=srv_artifact_source` });
        await screen.unmount();
    });

    it('opens History against the Artifact Home', async () => {
        const { home, artifact } = await setup();
        const screen = await renderScreen(<ModalProvider />);
        const hook = await renderOperations(artifact);
        await act(async () => { hook.getCurrent().history(); });
        await vi.waitFor(() => expect(home.requests.some(request => request.path.endsWith('/revisions'))).toBe(true));
        expect(home.requests.filter(request => request.path.endsWith('/revisions')).map(request => [request.home, request.accountId]))
            .toEqual([['source', 'source-owner']]);
        expect(vi.mocked(Modal.show).mock.calls.at(-1)?.[0].props).toMatchObject({
            currentArtifact: { id: artifact.id, bodyVersion: 1, title: 'Source Home document' },
        });
        await screen.unmount();
    });

    it('resolves a header-only delete and removes only the Artifact on its Home', async () => {
        const { home, artifact, source, focused } = await setup();
        const onDeleted = vi.fn();
        const hook = await renderOperations({ ...artifact, bodyVersion: undefined, body: undefined }, onDeleted);
        await act(async () => { await hook.getCurrent().remove(); });
        expect(onDeleted).toHaveBeenCalledWith(artifact.id);
        expect(source.read(artifact.id)).toBeNull();
        expect(focused.read(artifact.id)).not.toBeNull();
        expect(home.requests.filter(request => request.method === 'DELETE').map(request => [request.home, request.accountId]))
            .toEqual([['source', 'source-owner']]);
    });

    it('cancels a delayed header-only removal after the mounted Artifact scope retires', async () => {
        const { home, artifact, source } = await setup();
        const hook = await renderOperations(artifact);
        const { prepareRemoval } = hook.getCurrent();
        await hook.unmount();
        const nativeStatic = Object.getOwnPropertyDescriptor(AbortSignal, 'abort');
        Reflect.deleteProperty(AbortSignal, 'abort');
        onTestFinished(() => { if (nativeStatic) Object.defineProperty(AbortSignal, 'abort', nativeStatic); });
        const requests = home.requests.length;
        await expect(prepareRemoval({ ...artifact, bodyVersion: undefined, body: undefined }))
            .rejects.toMatchObject({ name: 'AbortError' });
        expect(home.requests.slice(requests).filter(request => request.path.includes(artifact.id))).toHaveLength(0);
        expect(source.read(artifact.id)).not.toBeNull();
    });

    it('reads the source audience and refreshes only for that Home and Artifact', async () => {
        const { home, artifact, holdFocusedGrants } = await setup();
        const hook = await renderHook((serverId: string) => useArtifactAudience({ artifactId: artifact.id,
            header: artifact.header, body: artifact.body, access: artifact.access, publicAudience: artifact.publicAudience,
            ownerAccountId: serverId === artifact.sourceServerId ? 'source-owner' : 'focused-owner' }, serverId),
        { initialProps: artifact.sourceServerId });
        const grants = () => home.requests.filter(request => request.path.endsWith('/grants'));
        await vi.waitFor(() => expect(grants().length).toBeGreaterThan(0));
        expect(grants().map(request => [request.home, request.accountId])).toEqual([['source', 'source-owner']]);
        await vi.waitFor(() => expect(hook.getCurrent()).not.toBeNull());
        await act(async () => {
            publishHomeAccountChange(home.homes.focused!.id, [artifact.id], { changeKinds: ['artifact'] });
            publishHomeAccountChange(home.homes.source!.id, ['another-artifact'], { changeKinds: ['artifact'] });
        });
        await flushHookEffects();
        expect(grants()).toHaveLength(1);
        await act(async () => { publishHomeAccountChange(home.homes.source!.id, [artifact.id], { changeKinds: ['artifact'] }); });
        await vi.waitFor(() => expect(grants()).toHaveLength(2));
        expect(grants().every(request => request.home === 'source')).toBe(true);
        const nextAudience = createDeferred<void>();
        holdFocusedGrants(nextAudience.promise);
        try {
            await hook.rerender(home.homes.focused!.id);
            expect(hook.getCurrent()).toBeNull();
        } finally {
            await act(async () => { nextAudience.resolve(); });
        }
        await vi.waitFor(() => expect(hook.getCurrent()).not.toBeNull());
        expect(grants().at(-1)?.home).toBe('focused');
        const readsBeforeUnknownHome = grants().length;
        await hook.rerender('unknown-home');
        expect(hook.getCurrent()).toBeNull();
        expect(grants()).toHaveLength(readsBeforeUnknownHome);
    });
});
