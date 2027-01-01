import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { PROMPT_DOC_ARTIFACT_KIND_V2, WORKFLOW_PUBLICATION_INDEXED_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { approvalArtifactSubjectIndexedKindV1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { WIDGET_SURFACE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets';
import { createArtifactReadBatchHttpResponse, createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { POWERPOINT_PRESENTATION_MIME } from '@happier-dev/plugins-document-previews/office-action-contract';
import { buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    confirmResult: true, renderCustomModals: true,
}).module);

const { Modal, ModalProvider } = await import('@/modal');
const { canRemoveArtifact, readArtifactOperationCapabilities, useArtifactOperations } = await import('./useArtifactOperations');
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
    const artifact = {
        id: 'same-artifact', title: 'Source Home document', isDecrypted: true,
        header: { title: 'Source Home document' }, body: 'Source Home body',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        ownerAccountId: 'source-owner', access: 'owner', storageMode: 'plain', publicAudience: 'none',
    } satisfies Extract<DecryptedArtifact, { isDecrypted: true }>;
    const source = createArtifactStoreBoundary({ ownerAccountId: () => 'source-owner', encryptionMode: 'plain' });
    source.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'source-owner'));
    const focused = createArtifactStoreBoundary({ ownerAccountId: () => 'focused-owner', encryptionMode: 'plain' });
    let focusedGrantRead: Promise<void> | undefined;
    let sourceDelete: Promise<void> | undefined;
    focused.replaceStoredRow(createPlainArtifactHttpFixture({ ...artifact, title: 'Focused Home document',
        header: { title: 'Focused Home document' }, ownerAccountId: 'focused-owner' }, 'focused-owner'));
    served = await serveActionHomes({ homes: [
        { key: 'source', serverUrl: 'https://artifact-operation-source.test', serverIdentityId: 'srv_artifact_source', accountId: 'source-owner', currentAccount: true },
        { key: 'focused', serverUrl: 'https://artifact-operation-focused.test', accountId: 'focused-owner', currentAccount: true },
    ], route: async request => {
        if (request.home === 'focused' && request.path.endsWith('/grants')) await focusedGrantRead;
        if (request.home === 'source' && request.method === 'DELETE') await sourceDelete;
        return (request.home === 'source' ? source : focused).handle(request.path, {
            method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        }) ?? undefined;
    } });
    return { home: served, artifact: { ...artifact, sourceServerId: served.homes.source!.id }, source, focused,
        holdFocusedGrants: (pending: Promise<void>) => { focusedGrantRead = pending; },
        holdSourceDelete: (pending: Promise<void>) => { sourceDelete = pending; } };
}

async function renderOperations(artifact: DecryptedArtifact, onDeleted?: (id: string) => void) {
    const hook = await renderHook(() => ({ ...useArtifactOperations(artifact, onDeleted),
        binding: useServerCredentialAccountScopeBinding(artifact.sourceServerId).binding }));
    await vi.waitFor(() => expect(hook.getCurrent().binding?.isCurrent()).toBe(true));
    await flushHookEffects();
    return hook;
}

describe('Artifact operations on a Home other than the focused Home', () => {
    it('leaves sharing available to Account Doc admins and only offers deletion to admitted owners', async () => {
        const { artifact } = await setup();
        const admin = { ...artifact, access: 'admin' as const };
        expect(readArtifactOperationCapabilities(admin)).toMatchObject({ canManage: false, canShare: true });
        expect(canRemoveArtifact(admin)).toBe(false);
        expect(canRemoveArtifact(artifact)).toBe(true);

        const teamDoc = { ...admin, owner: { kind: 'team' as const, teamId: 'team-a' }, canManageGrants: true };
        expect(readArtifactOperationCapabilities({ ...teamDoc, canDelete: false })).toMatchObject({
            canManage: false, canShare: true,
        });
        expect(canRemoveArtifact({ ...teamDoc, canDelete: true })).toBe(true);
    });

    it('opens Share against the Artifact Home and shows the warning on a cold PowerPoint row', async () => {
        const { home, artifact, source } = await setup();
        const row = { ...artifact, header: { ...artifact.header, mime: POWERPOINT_PRESENTATION_MIME }, body: undefined };
        const stored = createPlainArtifactHttpFixture(row, 'source-owner');
        source.replaceStoredRow({ ...stored, body: encodePlainArtifactStoredContent({
            body: { blobId: '11111111-1111-4111-8111-111111111111', mime: POWERPOINT_PRESENTATION_MIME,
                sizeBytes: 4, sha256: '0'.repeat(64) },
        }), provenance: encodeArtifactRevisionDetailsFrameV1('plain', buildPlainArtifactRevisionFrameV1({
            artifactId: stored.id, bodyVersion: stored.bodyVersion!, provenance: { previousPictureMayRemain: true },
        })) });
        const screen = await renderScreen(<ModalProvider />);
        const hook = await renderOperations(row);
        await act(async () => { hook.getCurrent().share(); });
        await vi.waitFor(() => expect(home.requests.some(request => request.path.endsWith('/grants'))).toBe(true));
        expect(home.requests.filter(request => request.path.endsWith('/grants')).map(request => [request.home, request.accountId]))
            .toEqual([['source', 'source-owner']]);
        expect(vi.mocked(Modal.show).mock.calls.at(-1)?.[0].props)
            .toMatchObject({ linkPath: `/artifacts/${artifact.id}`, scope: { accountId: 'source-owner' } });
        await vi.waitFor(() => expect(screen.tree.root.findAllByProps({
            children: 'files.pane.page.previousPictureMayRemain',
        }).length).toBeGreaterThan(0));
        expect(home.requests.some(request => request.path.includes('/blobs/'))).toBe(false);
        await screen.unmount();
    });

    it('tells Share that a reader can comment on a prose document, not on a code file or a page', async () => {
        const { artifact } = await setup();
        const shared = async (target: DecryptedArtifact) => {
            const hook = await renderOperations(target);
            await act(async () => { hook.getCurrent().share(); });
            const props = vi.mocked(Modal.show).mock.calls.at(-1)?.[0].props as Readonly<{ readersComment?: boolean }>;
            Modal.hideAll();
            return props.readersComment === true;
        };
        expect(await shared(artifact)).toBe(true);
        expect(await shared({ ...artifact, title: 'invoice.ts', header: { title: 'invoice.ts' } })).toBe(false);
        expect(await shared({ ...artifact, header: { ...artifact.header, kind: 'html' } })).toBe(false);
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

    it.each([
        { name: 'direct link', publicAudience: 'retained' as const, warns: true },
        { name: 'stored Design preview link', publicAudience: 'none' as const, warns: true, hasOpenDesignPreviewLink: true as const },
        { name: 'no known link', publicAudience: 'none' as const, warns: false },
    ])('uses the existing $name fact in the delete question', async ({ publicAudience, warns, ...facts }) => {
        const { home, artifact, source } = await setup();
        const hook = await renderOperations({ ...artifact, publicAudience, ...facts });
        const before = home.requests.length;
        vi.mocked(Modal.confirm).mockClear();
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);
        await act(async () => { await hook.getCurrent().remove(); });
        expect(vi.mocked(Modal.confirm).mock.calls.map(call => call[1])).toEqual([warns
            ? 'approvals.irreversibleNote\n\napprovals.deletePublicLinkConsequence' : 'approvals.irreversibleNote']);
        expect(home.requests.slice(before)).toEqual([]);
        expect(source.read(artifact.id)).not.toBeNull();
    });

    it('says that what was built of a repository Design goes with its copy', async () => {
        const { artifact } = await setup();
        const ref = { kind: 'repo', workspaceId: 'ws', machineId: 'desktop', path: '.happier/designs/pricing/work.json' };
        const hook = await renderOperations({ ...artifact, rawHeader: { kind: 'design_work.v1', title: 'Pricing', repoBuildSource: { ref, snapshotHash: 'a'.repeat(64) } } });
        vi.mocked(Modal.confirm).mockClear();
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);
        await act(async () => { await hook.getCurrent().remove(); });
        expect(vi.mocked(Modal.confirm).mock.calls[0]?.[1]).toContain('artifacts.browser.designBuild.historyGoesToo');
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

    it('leaves the page of a deleted Artifact when its row goes before the Home answers', async () => {
        const { home, artifact, holdSourceDelete } = await setup();
        const answer = createDeferred<void>();
        holdSourceDelete(answer.promise);
        const onDeleted = vi.fn();
        const hook = await renderHook<ReturnType<typeof useArtifactOperations>, DecryptedArtifact | null>(
            row => useArtifactOperations(row, onDeleted), { initialProps: artifact });
        await flushHookEffects();
        let removal: Promise<unknown> | undefined;
        await act(async () => { removal = hook.getCurrent().remove(); });
        await vi.waitFor(() => expect(home.requests.some(request => request.method === 'DELETE')).toBe(true));
        await hook.rerender(null);
        await act(async () => { answer.resolve(); await removal; });
        expect(onDeleted).toHaveBeenCalledWith(artifact.id);
    });

    it.each([
        ['a Document for someone who may delete it', PROMPT_DOC_ARTIFACT_KIND_V2, true, true],
        ['a Document for someone who may not', PROMPT_DOC_ARTIFACT_KIND_V2, false, false],
        ['a domain', DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, true, false],
        ['a dashboard', WIDGET_SURFACE_ARTIFACT_KIND_V1, true, false],
        ['an approval request', approvalArtifactSubjectIndexedKindV1('subject'), true, false],
        ['the public copy of a Workflow', WORKFLOW_PUBLICATION_INDEXED_KIND_V1, true, false],
        ['an item without a stored kind', null, true, false],
    ])('offers and runs Delete on a locked Team item: %s', async (_name, kindHint, canDelete, offered) => {
        const row = { id: 'locked-item', kind: 'other' as const, kindHint, access: 'admin' as const, owner: { kind: 'team' as const, teamId: 'team' },
            canManageGrants: canDelete, canDelete, publicAudience: 'none' as const, encryptionMode: 'e2ee' as const,
            headerVersion: 2, bodyVersion: 3, seq: 1, createdAt: 1, updatedAt: 1 };
        served = await serveActionHomes({ homes: [
            { key: 'source', serverUrl: 'https://locked-artifact.test', accountId: 'manager', currentAccount: true },
        ], route: request => {
            if (request.method === 'DELETE') return Response.json({ success: true });
            if (request.path === '/v1/artifacts/locked-item') return Response.json({ error: 'artifact_content_unavailable' }, { status: 409 });
            if (request.path !== '/v1/artifacts/read') return undefined;
            // As on the Home: the content is refused, the header row says it is locked and what kind it is.
            return createArtifactReadBatchHttpResponse(request.body, artifactId => (request.body as { projection?: string }).projection === 'headers'
                ? { artifactId, ok: true, artifact: { ...row, availability: { kind: 'locked', reason: 'encryption_material_unavailable' } } }
                : { artifactId, ok: false, error: 'artifact_content_unavailable', status: 409, retryable: false });
        } });
        const { encryptionMode: _mode, ...facts } = row;
        const artifact: DecryptedArtifact = { ...facts, title: null, header: null, body: undefined, isDecrypted: false, storageMode: 'e2ee',
            availability: { kind: 'locked', reason: 'key_not_held' }, sourceServerId: served.homes.source!.id };
        const onDeleted = vi.fn();
        vi.mocked(Modal.confirm).mockClear();
        const hook = await renderOperations(artifact, onDeleted);
        expect(hook.getCurrent()).toMatchObject({ canRead: false, canEdit: false, canShare: false, canManage: offered });
        let outcome: Awaited<ReturnType<ReturnType<typeof useArtifactOperations>['remove']>> = null;
        await act(async () => { outcome = await hook.getCurrent().remove(); });
        expect(outcome).toEqual(offered ? { ok: true, result: { artifactId: 'locked-item', deleted: true } } : null);
        expect(vi.mocked(Modal.confirm).mock.calls.map(call => call.slice(0, 2)))
            .toEqual(offered ? [['artifacts.browser.locked.deleteTitle', 'artifacts.browser.locked.deleteBody']] : []);
        expect(served.requests.filter(request => request.method === 'DELETE').map(request => request.path))
            .toEqual(offered ? ['/v1/artifacts/locked-item/revision/2/3'] : []);
        expect(onDeleted.mock.calls).toEqual(offered ? [['locked-item']] : []);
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
            header: artifact.header ?? {}, body: artifact.body, access: artifact.access, publicAudience: artifact.publicAudience,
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
