import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import * as React from 'react';
import * as ReactNative from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, flushHookEffects, invokeTestInstanceHandler, pressTestInstanceAsync, renderHook, renderScreen } from '@/dev/testkit';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactListHttpResponse, createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { stubBrowserHTMLElementForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { ArtifactQuotaExceededError } from '@/sync/api/artifacts/apiArtifacts';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { getStorage } from '@/sync/domains/state/storage';
import { useStorageInventoryRead } from './artifactActionsClient';
import { describeSelectedArtifactRemoval } from './confirmSelectedRemoval';
import { useArtifactOperations } from './useArtifactOperations';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { Modal } from '@/modal';
import { router } from 'expo-router';
import { ActionsSettingsV1Schema} from '@happier-dev/protocol/actions/actionSettings';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import type { ReactTestInstance } from 'react-test-renderer';
import { buildWidgetSurfaceArtifactIdV1, buildWidgetSurfaceArtifactHeaderV1 } from '@happier-dev/protocol/widgets';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { readActionFailureDetails } from '@/dev/testkit/fixtures/actionFailureDetails';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { WIDGET_SURFACE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets';
import { BotTemplateArtifactV1Schema, projectBotTemplateArtifactHeaderV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit');
    return createExpoRouterMock().module;
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit');
    return createModalModuleMock().module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

import { ArtifactsBrowser, ArtifactsBrowserScreen } from './ArtifactsBrowserScreen';
import { sealArtifactPrivateRevisionMetadata } from '@/sync/domains/artifacts/accountArtifactEnvelope';
import { ArtifactView } from './ArtifactView';
import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';
import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { useArtifactCollectionPresentation } from '@/components/ui/lists/collection/useCollectionDisplayOptions';

// Keep the lazy executable graph's first load outside the operation's behavior deadline.
await import('@/sync/ops/actions/defaultActionExecutor');

const initialState = getStorage().getState();
const initialPlatform = ReactNative.Platform.OS;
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
    vi.mocked(Modal.confirm).mockReset();
    vi.unstubAllGlobals();
    Reflect.set(ReactNative.Platform, 'OS', initialPlatform);
});

function MeterBrowser() {
    const { inventory, failure, retry } = useStorageInventoryRead({ kinds: [] });
    const artifacts = getStorage()((state) => state.artifacts);
    return <ArtifactsBrowser artifacts={Object.values(artifacts)} loaded loadFailed={false} onRetry={() => {}}
        usage={inventory} storageFailure={failure} onStorageRetry={retry} />;
}

function RecoveryBrowser({ loadFailed, onRetry, artifacts = [] }: Readonly<{
    loadFailed: boolean; onRetry: () => void; artifacts?: readonly DecryptedArtifact[];
}>) {
    // A phone main screen's head carries the Home line, which reads the signed-in identity as the app always provides it.
    return <InjectedAuthProvider credentials={null}><AppPaneProvider><ArtifactsBrowser artifacts={artifacts} loaded loadFailed={loadFailed} onRetry={onRetry} usage={null} /></AppPaneProvider></InjectedAuthProvider>;
}

function artifactFixture(id: string, extra: Partial<Extract<DecryptedArtifact, { isDecrypted: true }>> = {}): Extract<DecryptedArtifact, { isDecrypted: true }> {
    return { id, title: 'Notes', isDecrypted: true, header: { title: 'Notes' }, headerVersion: 1,
        bodyVersion: 2, seq: 1, body: 'Notes', createdAt: 1, updatedAt: 1,
        access: 'owner', storageMode: 'plain', ...extra };
}

async function renderRows(artifacts: readonly DecryptedArtifact[]) {
    const screen = await renderScreen(<RecoveryBrowser artifacts={artifacts} loadFailed={false} onRetry={() => {}} />);
    await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('artifacts:collection:stage'), 'onLayout', {
        nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 800 } },
    }); });
    return screen;
}

/** Choose through the kind chip's own filter contract (its popover list is the shared SelectionList). */
async function chooseKind(screen: Awaited<ReturnType<typeof renderRows>>, id: string) {
    const chip = kindChip(screen);
    expect(chip.props.filter.options.map((option: { id: string }) => option.id)).toContain(id);
    await act(async () => { chip.props.filter.onChange(id); });
}

function kindChip(screen: Awaited<ReturnType<typeof renderRows>>): ReactTestInstance {
    const chip = screen.findAll(node => node.props.filter?.testID === 'artifacts:kind').at(0);
    expect(chip).toBeDefined();
    return chip!;
}

function rowMenu(screen: Awaited<ReturnType<typeof renderRows>>, id: string): ReactTestInstance {
    // Drive the real Collection row-action contract; its menu presentation is shared across surfaces.
    const row = screen.findAll(node => node.props.testID === `artifacts:row:${id}`
        && Array.isArray(node.props.secondaryActions)).at(-1);
    expect(row).toBeDefined();
    return row!;
}

describe('Artifacts browser folders view', () => {
    it('deletes selected targets through the document owner, retaining cancellation and typed refusal', async () => {
        const documents = [artifactFixture('accepted'), artifactFixture('refused'), artifactFixture('cancelled')];
        const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://artifact-selected-delete.test', accountId: 'owner' }],
            route: request => {
                const artifact = documents.find(row => request.path === `/v1/artifacts/${row.id}`);
                if (artifact && request.method === 'GET') return Response.json(createPlainArtifactHttpFixture(artifact, 'owner'));
                if (request.method === 'DELETE' && request.path.includes('/accepted/')) return Response.json({ success: true });
                if (request.method === 'DELETE' && request.path.includes('/refused/'))
                    return Response.json({ error: 'revision_conflict', requestId: 'delete-refusal' }, { status: 409 });
                return undefined;
            } });
        disposeHome = served.dispose;
        for (const document of documents) getStorage().getState().addArtifact(document);
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        const hook = await renderHook(() => useArtifactOperations(null));
        let accepted: unknown; let refused: unknown; let cancelled: unknown;
        await act(async () => {
            accepted = await hook.getCurrent().removeArtifact(documents[0]!, false);
            refused = await hook.getCurrent().removeArtifact(documents[1]!, false);
            cancelled = await hook.getCurrent().removeArtifact(documents[2]!, false);
        });
        expect(accepted).toMatchObject({ ok: true });
        expect(refused).toMatchObject({ ok: false, errorCode: 'version_mismatch' });
        expect(cancelled).toBeNull();
        expect(getStorage().getState().artifacts.accepted).toBeUndefined();
        expect(getStorage().getState().artifacts.refused).toBeDefined();
        expect(getStorage().getState().artifacts.cancelled).toBeDefined();
        expect(served.requests.filter(request => request.method === 'DELETE')).toHaveLength(2);
        await hook.unmount();
    });
    it('asks once for a whole selection and deletes nothing when it is refused', async () => {
        stubBrowserHTMLElementForTests();
        Reflect.set(ReactNative.Platform, 'OS', 'web');
        const documents: DecryptedArtifact[] = [];
        const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://artifact-selection-once.test', accountId: 'owner' }],
            route: request => {
                const artifact = documents.find(row => request.path === `/v1/artifacts/${row.id}`);
                if (artifact?.isDecrypted === true && request.method === 'GET') return Response.json(createPlainArtifactHttpFixture(artifact, 'owner'));
                if (request.method === 'DELETE') return Response.json({ success: true });
                return undefined;
            } });
        disposeHome = served.dispose;
        documents.push(artifactFixture('one', { title: 'One' }), artifactFixture('two', { title: 'Two' }));
        for (const document of documents) getStorage().getState().addArtifact(document);
        const screen = await renderRows(documents);
        for (const { id } of documents) await act(async () => {
            invokeTestInstanceHandler(screen.findHostByTestId(`artifacts:row:${id}`), 'onKeyDown', { key: 'x', preventDefault() {} });
        });
        const deletes = () => served.requests.filter(request => request.method === 'DELETE').length;
        vi.mocked(Modal.confirm).mockClear().mockResolvedValueOnce(false);
        await screen.pressByTestIdAsync('artifacts:selection:delete');
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
        expect(deletes()).toBe(0);
        const [title, , options] = vi.mocked(Modal.confirm).mock.calls[0]!;
        expect(title).toBe('sessionsList.selectionSelectedCount(count=2)');
        expect(options?.messageParagraphs?.[0]?.text.split('\n').sort()).toEqual(['One', 'Two']);
        vi.mocked(Modal.confirm).mockClear().mockResolvedValue(true);
        await screen.pressByTestIdAsync('artifacts:selection:delete');
        await vi.waitFor(() => expect(deletes()).toBe(2));
        expect(Modal.confirm).toHaveBeenCalledTimes(1);
    });
    it('retains one selection across grid, table and folder presentations and narrowed results', async () => {
        stubBrowserHTMLElementForTests();
        Reflect.set(ReactNative.Platform, 'OS', 'web');
        const screen = await renderRows([artifactFixture('one'), artifactFixture('two', { title: 'Other' })]);
        await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('artifacts:row:one'), 'onKeyDown', { key: 'x', preventDefault() {} }); });
        expect(screen.findHostByTestId('artifacts:selection'), 'selected in grid').not.toBeNull();
        // Account preferences can arrive while the page is open; the Collection keeps its selection across them.
        const present = async (presentation: 'list' | 'folders') => act(async () => {
            const state = getStorage().getState();
            state.applySettings({ ...state.settings, collectionDisplayPreferencesV1: {
                ...state.settings.collectionDisplayPreferencesV1, artifact: { presentation },
            } }, 1);
        });
        await present('list');
        expect(screen.findHostByTestId('artifacts:selection'), 'selected in table').not.toBeNull();
        await screen.pressByTestIdAsync('artifacts:search:toggle');
        await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('artifacts:search'), 'onChangeText', 'Other'); });
        expect(screen.findHostByTestId('artifacts:row:one')).toBeNull();
        expect(screen.findHostByTestId('artifacts:selection'), 'retained while narrowed').not.toBeNull();
        await present('folders');
        expect(screen.findHostByTestId('artifacts:selection'), 'retained in folders').not.toBeNull();
        await screen.pressByTestIdAsync('artifacts:selection:dismiss');
        expect(screen.findHostByTestId('artifacts:selection')).toBeNull();
    });
    it('clears selected identities when the same Home changes Account', async () => {
        Reflect.set(ReactNative.Platform, 'OS', 'web');
        const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://artifact-selection-scope.test', accountId: 'owner' }],
            route: () => undefined });
        disposeHome = served.dispose;
        const screen = await renderRows([artifactFixture('document')]);
        await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('artifacts:row:document'), 'onKeyDown', { key: 'x', preventDefault() {} }); });
        expect(screen.findHostByTestId('artifacts:selection')).not.toBeNull();
        await act(async () => { await served.switchAccount('owner', 'replacement'); });
        await vi.waitFor(() => expect(screen.findHostByTestId('artifacts:selection')).toBeNull());
    });
    it.each([{ referenced: true, headerOnly: false }, { referenced: false, headerOnly: false }, { referenced: false, headerOnly: true },
        { referenced: true, headerOnly: false, selected: true }, { referenced: false, headerOnly: false, selected: true }])
        ('routes Overview deletion through its owner with the existing acknowledgement (%j)', async ({ referenced, headerOnly, selected = false }) => {
        let artifact: DecryptedArtifact | undefined;
        let surface = { serverId: 'home', accountId: 'owner', owner: { kind: 'project' as const, projectId: 'project' } };
        const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://artifact-overview-delete.test', accountId: 'owner' }],
            route: request => {
                if (request.path === '/v1/public-shares') return Response.json({ publicShares: [] });
                if (request.path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture({
                    workspaceRefs: referenced ? [{ id: 'checkout', projectKey: 'project', serverId: surface.serverId,
                        machineId: 'machine', rootPath: '/repo', createdAtMs: 1 }] : [],
                }));
                if (artifact && request.path === `/v1/artifacts/${artifact.id}/access/grants`)
                    return Response.json({ artifactId: artifact.id, ownerAccountId: 'owner', access: 'owner', grants: [] });
                if (artifact?.isDecrypted === true && request.path === `/v1/artifacts/${artifact.id}` && request.method === 'GET')
                    return Response.json(createPlainArtifactHttpFixture(artifact, 'owner'));
                if (artifact && request.path === `/v1/artifacts/${artifact.id}/revision/1/2` && request.method === 'DELETE')
                    return Response.json({ success: true });
                return undefined;
            } });
        disposeHome = served.dispose;
        surface = { ...surface, serverId: served.homes.owner!.id };
        const layout = { v: 1 as const, surface, items: [] };
        artifact = artifactFixture(buildWidgetSurfaceArtifactIdV1(surface), {
            header: buildWidgetSurfaceArtifactHeaderV1(layout), body: JSON.stringify(layout),
        });
        getStorage().getState().addArtifact(artifact);
        let deleted = false;
        const opened = artifact;
        const hook = await renderHook(() => useArtifactOperations(headerOnly ? { ...opened, body: undefined } : opened, () => { deleted = true; }));
        await act(async () => { await hook.getCurrent().remove(); });
        expect(served.requests.filter(request => request.method === 'DELETE')).toEqual([]);
        vi.mocked(Modal.confirm).mockClear().mockResolvedValue(true);
        vi.mocked(Modal.alert).mockClear();
        await act(async () => { await (selected ? hook.getCurrent().removeArtifact(opened, false, true, 'bulk') : hook.getCurrent().remove()); });
        expect(deleted, JSON.stringify({ alerts: vi.mocked(Modal.alert).mock.calls,
            paths: served.requests.map(request => `${request.method} ${request.path}`) })).toBe(!referenced);
        expect(served.requests.filter(request => request.method === 'DELETE')).toHaveLength(referenced ? 0 : 1);
        if (referenced) {
            // A protected default is never offered a confirmation it would refuse: its reason, under its name.
            expect(Modal.confirm).not.toHaveBeenCalled();
            // A selection reports its refusals together, at the end.
            expect(Modal.alert).toHaveBeenCalledTimes(selected ? 0 : 1);
            if (selected) { await hook.unmount(); return; }
            expect(Modal.alert).toHaveBeenLastCalledWith('Notes', 'projects.dashboard.defaultProtected');
        } else if (selected) {
            // The selection's one question named it already.
            expect(Modal.confirm).not.toHaveBeenCalled();
            expect(await describeSelectedArtifactRemoval('Notes', opened)).toBe('Notes: projects.dashboard.deleteConfirmBody');
        } else {
            expect(Modal.confirm).toHaveBeenCalledTimes(1);
            // A dashboard is confirmed as a dashboard, by name, not as an "artifact".
            expect(vi.mocked(Modal.confirm).mock.calls[0]?.slice(0, 2)).toEqual(['projects.dashboard.deleteConfirmTitle(name=Notes)', 'projects.dashboard.deleteConfirmBody']);
            expect(Modal.alert).not.toHaveBeenCalled();
        }
        await hook.unmount();
    });

    it('uses the current Artifact presentation owner and ignores an intermediate local choice', async () => {
        const obsoleteLocalChoice = { artifactsBrowserViewV1: { presentation: 'folders' as const } };
        getStorage().setState(state => ({ localSettings: { ...state.localSettings, ...obsoleteLocalChoice } }));
        const hook = await renderHook(() => useArtifactCollectionPresentation('grid'));
        expect(hook.getCurrent()[0]).toBe('grid');
        await hook.unmount();
    });

    it('shares the Account collection presentation across the Artifacts switch and both Action anchors', async () => {
        const served = await serveActionHomes({
            homes: [{ key: 'owner', serverUrl: 'https://artifact-view-preference.test', accountId: 'owner' }],
            route: () => undefined,
        });
        disposeHome = served.dispose;
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const action = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, serverId: served.homes.owner!.id };
        const anchor = 'appearance.artifactsView';
        await act(async () => {
            const result = await action.execute('settings.set', { anchor, value: { presentation: 'folders' } }, context);
            expect(result.ok ? 'ok' : result.errorCode).toBe('ok');
        });
        expect(await action.execute('settings.get', { anchor: 'appearance.collectionDisplay' }, context))
            .toMatchObject({ ok: true, result: { value: { artifact: { presentation: 'folders' } } } });
        const screen = await renderScreen(<RecoveryBrowser artifacts={[artifactFixture('document')]} loadFailed={false} onRetry={() => {}} />);
        expect(screen.findByTestId('artifacts:folders:row:artifact:document')).not.toBeNull();
        await screen.pressByTestIdAsync('artifacts:view:list');
        await vi.waitFor(async () => {
            expect(await action.execute('settings.get', { anchor }, context))
                .toMatchObject({ ok: true, result: { value: { presentation: 'list' } } });
            expect(await action.execute('settings.get', { anchor: 'appearance.collectionDisplay' }, context))
                .toMatchObject({ ok: true, result: { value: { artifact: { presentation: 'list' } } } });
        });
        await screen.unmount();
        const reopened = await renderRows([artifactFixture('document')]);
        expect(reopened.findByTestId('artifacts:folders:row:artifact:document')).toBeNull();
        expect(rowMenu(reopened, 'document').props.secondaryActions).toBeDefined();
        await reopened.unmount();
    });

    it('shows the same library as one tree and keeps the row operations of the list', async () => {
        const served = await serveActionHomes({
            homes: [{ key: 'owner', serverUrl: 'https://artifact-folder-view.test', accountId: 'owner' }],
            route: () => undefined,
        });
        disposeHome = served.dispose;
        const document = artifactFixture('document');
        const board = artifactFixture('board', { title: 'Launch', header: { v: 1, kind: 'work-board.v1', title: 'Launch',
            pinnedInSessions: false, readsNeedsYou: false }, body: undefined, bodyVersion: undefined });
        const screen = await renderRows([document, board]);
        expect(screen.findByTestId('artifacts:folders:row:artifact:document')).toBeNull();
        await chooseKind(screen, 'all');
        await screen.pressByTestIdAsync('artifacts:view:folders');
        await vi.waitFor(() => expect(screen.findByTestId('artifacts:folders:row:artifact:document')).not.toBeNull());
        expect(screen.findByTestId('artifacts:folders:row:artifact:board')).not.toBeNull();
        // The Collection's cards and rows are replaced, never drawn beside the tree.
        expect(screen.findAll(node => node.props.testID === 'artifacts:row:document' && Array.isArray(node.props.secondaryActions))).toHaveLength(0);
        const menu = screen.findAll(node => node.props.testID === 'artifacts:folders:menu:artifact:board' && typeof node.props.onSelect === 'function').at(0);
        expect(menu?.props.items.map((item: { id: string }) => item.id)).toEqual(expect.arrayContaining(['open', 'history']));
        // Opening a kind with its own destination leaves the browser for it.
        vi.mocked(router.push).mockClear();
        await act(async () => { menu?.props.onSelect('open'); });
        expect(router.push).toHaveBeenCalledTimes(1);
        // Without an admitted folder catalog nothing can be filed: no New folder, no Move.
        expect(screen.findByTestId('artifacts:folders:new')?.props.disabled).toBe(true);
        expect(menu?.props.items.some((item: { id: string }) => item.id === 'move')).toBe(false);
    });
});

describe('Artifacts browser row operations', () => {
    it('retains the refused delete code in deliberate technical details and keeps the artifact', async () => {
        const artifact = artifactFixture('document');
        const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://artifact-delete-refusal.test', accountId: 'owner' }],
            route: request => {
                if (request.path === '/v1/artifacts/document' && request.method === 'GET')
                    return Response.json(createPlainArtifactHttpFixture(artifact, 'owner'));
                if (request.path === '/v1/artifacts/document/revision/1/2' && request.method === 'DELETE')
                    return Response.json({ error: 'artifact_revision_conflict' }, { status: 409 });
                return undefined;
            } });
        disposeHome = served.dispose;
        getStorage().getState().addArtifact(artifact);
        const onDeleted = vi.fn();
        const hook = await renderHook(() => useArtifactOperations(artifact, onDeleted));
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        vi.mocked(Modal.alert).mockClear();
        await act(async () => { await hook.getCurrent().remove(); });
        expect(served.requests.some(request => request.method === 'DELETE')).toBe(true);
        expect(onDeleted).not.toHaveBeenCalled();
        const buttons = vi.mocked(Modal.alert).mock.calls.at(-1)?.[2];
        const details = buttons?.find(button => button.text === 'approvals.technicalDetails');
        expect(details).toBeDefined();
        await act(async () => { details?.onPress?.(); });
        expect(Modal.alert).toHaveBeenLastCalledWith('approvals.technicalDetails', expect.any(String));
        expect(readActionFailureDetails(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1])).toMatchObject({ code: 'version_mismatch' });
        expect(getStorage().getState().artifacts.document).toBeDefined();
        await hook.unmount();
    });

    it.each([
        { mime: 'application/pdf', label: 'files.kind.pdf' },
        { mime: 'image/png', label: 'files.kind.image' },
    ])('shares the presented binary kind for $mime without loading its body', async ({ mime, label }) => {
        const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://artifact-binary-share.test', accountId: 'owner' }],
            route: () => undefined });
        disposeHome = served.dispose;
        const artifact = artifactFixture('binary-share', { header: { title: 'Published file', mime }, body: undefined });
        const hook = await renderHook(() => useArtifactOperations(artifact, () => {}));
        try {
            await act(async () => { hook.getCurrent().share(); });
            expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({
                chrome: expect.objectContaining({ subtitle: `${label} · artifacts.browser.facts.version(n=2)` }),
            }));
        } finally { await hook.unmount(); }
    });
    it.each(['work-board.v1', 'prompt_doc.v2'])('opens Share from a cold owner %s row without opening its body', async kind => {
        const served = await serveActionHomes({
            homes: [{ key: 'owner', serverUrl: 'https://artifact-cold-share.test', accountId: 'owner' }],
            route: () => undefined,
        });
        disposeHome = served.dispose;
        const artifact = artifactFixture('cold-document', { header: { v: 1, kind, title: 'Cold document',
            ...(kind === 'work-board.v1' ? { pinnedInSessions: false, readsNeedsYou: false } : {}) },
            body: undefined, bodyVersion: undefined });
        const screen = await renderRows([artifact]);
        // Boards and Prompts live in their own places: reach them through the kind filter.
        await chooseKind(screen, 'all');
        const menu = rowMenu(screen, artifact.id);
        expect(menu.props.secondaryActions.map((item: { id: string }) => item.id)).toContain('share');
        expect(screen.findHostByTestId(`artifacts:row:${artifact.id}:previewBody`)).not.toBeNull();
        const target = { measureInWindow: () => {} };
        await act(async () => { menu.props.onSecondaryAction('share', { anchorRef: { current: target } }); });
        expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({
            props: expect.objectContaining({ artifactId: artifact.id, kind }),
            chrome: expect.objectContaining({ testID: 'document-share-modal', anchor: { kind: 'view', ref: { current: target } } }),
        }));
        expect(served.requests.filter(request => request.path.startsWith('/v1/artifacts/'))).toEqual([]);
        expect(screen.root.findAllByType(ArtifactView)).toHaveLength(0);
    });

    it.each([
        { access: undefined, kind: 'markdown' },
        { access: 'view' as const, kind: 'prompt_doc.v2' },
        { access: 'edit' as const, kind: 'work-board.v1' },
        { access: 'owner' as const, kind: 'home-hub-layout.v1' },
        { access: 'owner' as const, kind: 'approval_request.v1' },
        { access: 'owner' as const, kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 },
        { access: 'owner' as const, kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 },
        { access: 'owner' as const, kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 },
        { access: 'owner' as const, kind: DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1 },
        { access: 'owner' as const, kind: 'bot_template.v1' },
    ])('does not offer Share without positive managing access or when the kind denies it (%j)', async ({ access, kind }) => {
        const artifact = artifactFixture('denied', { access, header: { kind, title: 'Denied' }, body: undefined });
        const hook = await renderHook(() => useArtifactOperations(artifact, () => {}));
        expect(hook.getCurrent().canShare).toBe(false);
        vi.mocked(Modal.show).mockClear();
        await act(async () => { hook.getCurrent().share(); });
        expect(Modal.show).not.toHaveBeenCalled();
        await hook.unmount();
    });

    it('keeps Share available to the owner of a valid released template', async () => {
        const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://artifact-template-share.test', accountId: 'owner' }],
            route: () => undefined });
        disposeHome = served.dispose;
        const released = BotTemplateArtifactV1Schema.parse({ v: 1, state: 'released', release: {
            v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '', content: { v: 1,
                identity: { name: 'Garden', description: '', madeFromName: 'Garden Bot' },
                startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Explain the tradeoffs.'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] }, memoryRules: [],
                needs: { software: [], connectedAccounts: [], mcpServers: [] } },
        } });
        const artifact = artifactFixture('template', { access: 'owner',
            header: projectBotTemplateArtifactHeaderV1(released), body: JSON.stringify(released) });
        const hook = await renderHook(() => useArtifactOperations(artifact, () => {}));
        expect(hook.getCurrent().canShare).toBe(true);
        vi.mocked(Modal.show).mockClear();
        await act(async () => { hook.getCurrent().share(); });
        expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({
            props: expect.objectContaining({ artifactId: artifact.id, kind: artifact.header?.kind }),
        }));
        await hook.unmount();
    });

    it.each([
        { access: 'owner' as const, projectKey: 'project-checkout' },
        // A Project belongs to its owner's Account: somebody else's grant on the document doesn't name one of theirs.
        { access: 'admin' as const, projectKey: undefined },
    ])('shares a Project document from its own Project for $access', async ({ access, projectKey }) => {
        const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://artifact-project-share.test', accountId: 'owner' }],
            route: () => undefined });
        disposeHome = served.dispose;
        const artifact = artifactFixture('project-work', { access,
            header: { v: 1, kind: 'prompt_doc.v2', title: 'Launch notes' }, provenance: { projectKey: 'project-checkout' }, body: undefined });
        const hook = await renderHook(() => useArtifactOperations(artifact, () => {}));
        vi.mocked(Modal.show).mockClear();
        await act(async () => { hook.getCurrent().share(); });
        const opened = vi.mocked(Modal.show).mock.calls[0]?.[0] as { props?: { projectKey?: string } } | undefined;
        expect(opened?.props).toMatchObject({ artifactId: artifact.id });
        expect(opened?.props?.projectKey).toBe(projectKey);
        await hook.unmount();
    });

    it('keeps Share available to an owner of an unlisted dashboard', async () => {
        const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://artifact-dashboard-share.test', accountId: 'owner' }],
            route: () => undefined });
        disposeHome = served.dispose;
        const artifact = artifactFixture('dashboard', { access: 'owner',
            header: { kind: WIDGET_SURFACE_ARTIFACT_KIND_V1, title: 'Release' }, body: undefined });
        const hook = await renderHook(() => useArtifactOperations(artifact, () => {}));
        expect(hook.getCurrent().canShare).toBe(true);
        vi.mocked(Modal.show).mockClear();
        await act(async () => { hook.getCurrent().share(); });
        expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({
            props: expect.objectContaining({ artifactId: artifact.id, kind: WIDGET_SURFACE_ARTIFACT_KIND_V1 }),
        }));
        await hook.unmount();
    });

    it('opens the shared Share and History owners and confirms revision-qualified deletion', async () => {
        const artifact = artifactFixture('document');
        const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://artifact-row.test', accountId: 'owner' }],
            route: request => {
                // Generic mutations admit the actual current document through artifact.get first.
                if (request.path === '/v1/artifacts/document' && request.method === 'GET')
                    return Response.json({ ...artifact, ownerAccountId: 'owner', encryptionMode: 'plain',
                        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                        header: encodePlainArtifactStoredContent(artifact.header),
                        body: encodePlainArtifactStoredContent({ body: artifact.body }) });
                if (request.path === '/v1/artifacts/document/revision/1/2' && request.method === 'DELETE')
                    return Response.json({ success: true });
                return undefined;
            } });
        disposeHome = served.dispose;
        getStorage().getState().addArtifact(artifact);
        getStorage().setState(state => ({ localSettings: { ...state.localSettings, uiMultiPanePanelsEnabled: false } }));
        const screen = await renderRows([artifact]);
        const menu = rowMenu(screen, artifact.id);
        expect(menu.props.secondaryActions.map((item: { id: string }) => item.id)).toEqual(['open', 'share', 'history', 'delete']);
        await act(async () => { invokeTestInstanceHandler(menu, 'onSecondaryAction', 'open'); });
        expect(router.push).toHaveBeenLastCalledWith('/artifacts/document');
        await act(async () => { invokeTestInstanceHandler(menu, 'onSecondaryAction', 'share'); });
        expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({ props: expect.objectContaining({ artifactId: artifact.id }),
            chrome: expect.objectContaining({ testID: 'document-share-modal' }) }));
        await act(async () => { invokeTestInstanceHandler(menu, 'onSecondaryAction', 'history'); });
        expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({ props: {
            artifactId: artifact.id, canRestore: true, currentArtifact: artifact,
            client: expect.objectContaining({ scope: { serverId: served.homes.owner!.id, accountId: 'owner' } }),
        },
            chrome: expect.objectContaining({ testID: 'artifact-history-modal' }) }));
        await act(async () => { await menu.props.onSecondaryAction('delete'); });
        expect(served.requests.filter(request => request.method === 'DELETE')).toEqual([]);
        expect(getStorage().getState().artifacts[artifact.id]).toBeDefined();
        vi.mocked(Modal.confirm).mockClear().mockResolvedValue(true);
        await act(async () => { await menu.props.onSecondaryAction('delete'); });
        await flushHookEffects();
        expect(Modal.confirm).toHaveBeenCalledTimes(1);
        expect(served.requests.find(request => request.method === 'DELETE')?.path)
            .toBe('/v1/artifacts/document/revision/1/2');
        expect(getStorage().getState().artifacts[artifact.id]).toBeUndefined();
    });

    it('opens a shared Workflow in its destination and keeps mutation operations unavailable', async () => {
        const artifact = artifactFixture('workflow-1', { access: 'view', header: { kind: 'workflow-definition.v1', title: 'Review' } });
        const served = await serveActionHomes({ homes: [{ key: 'viewer', serverUrl: 'https://artifact-history-viewer.test', accountId: 'viewer' }],
            route: () => undefined });
        disposeHome = served.dispose;
        getStorage().getState().addArtifact(artifact);
        const screen = await renderRows([artifact]);
        await chooseKind(screen, 'workflow');
        const menu = rowMenu(screen, artifact.id);
        expect(menu.props.secondaryActions.map((item: { id: string }) => item.id)).toEqual(['open', 'history']);
        await act(async () => { invokeTestInstanceHandler(menu, 'onSecondaryAction', 'open'); });
        expect(router.push).toHaveBeenLastCalledWith('/workflows/workflow-1');
        await act(async () => { invokeTestInstanceHandler(menu, 'onSecondaryAction', 'history'); });
        expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({ props: {
            artifactId: artifact.id, canRestore: false, currentArtifact: artifact,
            client: expect.objectContaining({ scope: { serverId: served.homes.viewer!.id, accountId: 'viewer' } }),
        } }));
    });

    it('allows a shared editor to restore history without managing shares or deleting', async () => {
        const artifact = artifactFixture('editable', { access: 'edit' });
        const served = await serveActionHomes({ homes: [{ key: 'editor', serverUrl: 'https://artifact-history-editor.test', accountId: 'editor' }],
            route: () => undefined });
        disposeHome = served.dispose;
        getStorage().getState().addArtifact(artifact);
        const screen = await renderRows([artifact]);
        const menu = rowMenu(screen, artifact.id);
        expect(menu.props.secondaryActions.map((item: { id: string }) => item.id)).toEqual(['open', 'history']);
        await act(async () => { invokeTestInstanceHandler(menu, 'onSecondaryAction', 'history'); });
        expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({ props: {
            artifactId: artifact.id, canRestore: true, currentArtifact: artifact,
            client: expect.objectContaining({ scope: { serverId: served.homes.editor!.id, accountId: 'editor' } }),
        } }));
    });

    it('keeps explicit-Ask UI deletion behind native confirmation without creating an approval Artifact', async () => {
        const artifact = artifactFixture('approval-document');
        const persisted = createArtifactStoreBoundary({ ownerAccountId: () => 'owner', encryptionMode: 'plain' });
        // The full inventory and exact read must describe the same persisted document.
        persisted.replaceStoredRow({ id: artifact.id, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent(artifact.header),
            body: encodePlainArtifactStoredContent({ body: artifact.body }), headerVersion: artifact.headerVersion,
            bodyVersion: artifact.bodyVersion, seq: artifact.seq, createdAt: artifact.createdAt, updatedAt: artifact.updatedAt });
        const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1, actions: {
            'artifact.delete': { approvalRequiredSurfaces: ['ui'] },
        } });
        const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://artifact-row-approval.test',
            accountId: 'owner', currentAccount: true, settings: { actionsSettingsV1 } }],
            route: request => persisted.handle(request.path, { method: request.method, body: JSON.stringify(request.body) }) ?? undefined });
        disposeHome = served.dispose;
        getStorage().getState().addArtifact(artifact);
        // The mounted Account Settings record, not its eventual background HTTP read, owns this preference.
        served.replaceAccountSettings('owner', { settings: { actionsSettingsV1 }, version: 1 });
        getStorage().getState().applySettings({ ...getStorage().getState().settings, actionsSettingsV1 }, 1);
        const onDeleted = vi.fn();
        const hook = await renderHook(() => useArtifactOperations(artifact, onDeleted));
        const confirmation = createDeferred<boolean>();
        vi.mocked(Modal.confirm).mockClear().mockResolvedValueOnce(false).mockReturnValueOnce(confirmation.promise);
        vi.mocked(router.push).mockClear();
        let removal: ReturnType<ReturnType<typeof hook.getCurrent>['remove']> | undefined;
        try {
            // docs/actions.md: the person's own UI press answers Ask; the native destructive review remains.
            // Contract introduced by 02102e614e1, not a durable approval Artifact for the same person.
            await act(async () => { await hook.getCurrent().remove(); });
            expect(served.requests.filter(request => request.method === 'DELETE')).toEqual([]);
            expect(persisted.list().map(row => row.id)).toEqual([artifact.id]);
            expect(getStorage().getState().artifacts[artifact.id]).toBeDefined();
            expect(onDeleted).not.toHaveBeenCalled();

            await act(async () => { removal = hook.getCurrent().remove(); });
            expect(Modal.confirm).toHaveBeenCalledTimes(2);
            expect(served.requests.filter(request => request.method === 'DELETE')).toEqual([]);
            expect(persisted.list().map(row => row.id)).toEqual([artifact.id]);
            expect(getStorage().getState().artifacts[artifact.id]).toBeDefined();
            expect(hook.getCurrent().approval.approvalPending).toBe(false);
            expect(onDeleted).not.toHaveBeenCalled();
            expect(router.push).not.toHaveBeenCalled();

            await act(async () => { confirmation.resolve(true); await removal; });
            expect(served.requests.filter(request => request.method === 'DELETE').map(request => request.path))
                .toEqual([`/v1/artifacts/${artifact.id}/revision/1/2`]);
            expect(persisted.list()).toEqual([]);
            expect(getStorage().getState().artifacts[artifact.id]).toBeUndefined();
            expect(hook.getCurrent().approval.approvalPending).toBe(false);
            expect(onDeleted).toHaveBeenCalledOnce();
            expect(router.push).not.toHaveBeenCalled();
            expect(Modal.alert).not.toHaveBeenCalled();
        } finally {
            confirmation.resolve(false);
            await removal;
            await hook.unmount();
        }
    });

});

describe('Artifacts browser recovery', () => {
    it('replaces a refused first Storage read with header recovery and reads the meter on Retry', async () => {
        const firstRead = createDeferred<Response>();
        const document = createPlainArtifactHttpFixture(artifactFixture('11111111-1111-4111-8111-111111111111'), 'owner');
        let inventoryReads = 0;
        const served = await serveActionHomes({
            homes: [{ key: 'owner', serverUrl: 'https://artifact-storage-first-read.test', accountId: 'owner' }],
            route: request => {
                if (request.path === '/v1/artifacts' && request.method === 'GET') {
                    return createArtifactListHttpResponse(request.url, [document]);
                }
                if (request.path !== '/v1/artifacts/storage/usage' || request.method !== 'GET') return undefined;
                inventoryReads += 1;
                if (inventoryReads === 1) return firstRead.promise;
                if (inventoryReads === 3) return Response.json({ error: 'database_connection_unavailable' }, { status: 503 });
                return Response.json({
                    totalBytes: 120, artifactLimitBytes: null, unmeasuredKinds: [],
                    byKind: { artifacts: 120, pluginArtifacts: 0, discussionAttachments: 0, accountPets: 0, pluginCollections: 0 },
                });
            },
        });
        disposeHome = served.dispose;
        const disconnect = await served.restoreActiveConnection();
        try {
            const { sync } = await import('@/sync/sync');
            await sync.fetchArtifactsList();
            const screen = await renderScreen(<AppPaneProvider><ArtifactsBrowserScreen /></AppPaneProvider>);
            try {
                await vi.waitFor(() => expect(inventoryReads).toBe(1));
                expect(screen.findHostByTestId('artifacts:storagePending')).not.toBeNull();
                await act(async () => {
                    firstRead.resolve(Response.json({ error: 'database_connection_unavailable' }, { status: 503 }));
                });
                await flushHookEffects();
                expect(screen.findHostByTestId('artifacts:storagePending'), 'a settled Storage refusal is no longer pending').toBeNull();
                expect(screen.findHostByTestId('artifacts:storageTotal')).toBeNull();
                const failureSummary = screen.findHostByTestId('artifacts:storageRead-text');
                // The meter's single-line header slot must not turn into a stacked warning
                // when a read is refused. The complete reason stays available to assistive technology.
                expect(failureSummary?.props.numberOfLines).toBe(1);
                expect(failureSummary?.props.accessibilityLabel).toBe('artifacts.browser.storageView.say.failed');
                expect(screen.findByTestId('artifacts:storageRead:retry')).not.toBeNull();
                expect(screen.findHostByTestId('artifacts:storageRead:details')).not.toBeNull();
                await screen.pressByTestIdAsync('artifacts:storageRead:details');
                expect(readActionFailureDetails(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1])).toMatchObject({
                    code: 'database_connection_unavailable', httpStatus: '503',
                });
                expect(inventoryReads).toBe(1);
                await screen.pressByTestIdAsync('artifacts:storageRead:retry');
                await vi.waitFor(() => expect(screen.findHostByTestId('artifacts:storageTotal')).not.toBeNull());
                expect(screen.findByTestId('artifacts:storageRead:retry')).toBeNull();
                expect(inventoryReads).toBe(2);
                await act(async () => {
                    publishHomeAccountChange(served.homes.owner!.id, [document.id], { feedPageConsumed: true, changeKinds: ['artifact'] });
                });
                await vi.waitFor(() => expect(inventoryReads).toBe(3));
                await flushHookEffects();
                expect(screen.findHostByTestId('artifacts:storageTotal')).not.toBeNull();
                expect(screen.findHostByTestId('artifacts:storageOpen')).not.toBeNull();
                expect(screen.findByTestId('artifacts:storageRead:retry')).not.toBeNull();
                expect(screen.findHostByTestId('artifacts:storageRead-text')?.props.accessibilityLabel).toBe('surfaceState.couldNotUpdate');
                expect(inventoryReads).toBe(3);
            } finally { await screen.unmount(); }
        } finally { await disconnect(); }
    });

    it.each([
        { collection: 'empty', collectionTestId: 'artifacts:empty' },
        { collection: 'failed', collectionTestId: 'artifacts:failed' },
    ])('omits cold Storage recovery when the collection is $collection', async ({ collection, collectionTestId }) => {
        const storageRead = createDeferred<Response>();
        let inventoryReads = 0;
        const served = await serveActionHomes({
            homes: [{ key: 'owner', serverUrl: 'https://artifact-storage-no-slot.test', accountId: 'owner' }],
            route: request => {
                if (request.path === '/v1/artifacts' && request.method === 'GET') {
                    return collection === 'empty'
                        ? createArtifactListHttpResponse(request.url, [])
                        : Response.json({ error: 'database_connection_unavailable' }, { status: 503 });
                }
                if (request.path !== '/v1/artifacts/storage/usage' || request.method !== 'GET') return undefined;
                inventoryReads += 1;
                return storageRead.promise;
            },
        });
        disposeHome = served.dispose;
        const disconnect = await served.restoreActiveConnection();
        try {
            const screen = await renderScreen(<AppPaneProvider><ArtifactsBrowserScreen /></AppPaneProvider>);
            try {
                await vi.waitFor(() => {
                    expect(screen.findHostByTestId(collectionTestId)).not.toBeNull();
                    expect(inventoryReads).toBe(1);
                });
                expect(screen.findHostByTestId('artifacts:storagePending')).toBeNull();
                await act(async () => {
                    storageRead.resolve(Response.json({ error: 'database_connection_unavailable' }, { status: 503 }));
                });
                await flushHookEffects();
                expect(screen.findByTestId('artifacts:storageRead:retry')).toBeNull();
                expect(screen.findHostByTestId(collectionTestId)).not.toBeNull();
                expect(inventoryReads).toBe(1);
            } finally { await screen.unmount(); }
        } finally { await disconnect(); }
    });

    it('demands attribution while mounted, refreshes newer background revisions and releases the read on unmount', async () => {
        const id = '11111111-1111-4111-8111-111111111111';
        const persisted = createArtifactStoreBoundary({ ownerAccountId: () => 'owner', encryptionMode: 'plain' });
        const version = async (revision: number) => ({ id, ownerAccountId: 'owner', access: 'owner' as const,
            encryptionMode: 'plain' as const, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ title: 'Attributed document', kind: 'markdown' }),
            body: encodePlainArtifactStoredContent({ body: 'Unopened content' }), headerVersion: revision, bodyVersion: revision,
            provenance: await sealArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId: id, bodyVersion: revision,
                provenance: { savedBy: { kind: 'agent', accountId: 'owner', sessionId: `author-${revision}` } } }),
            seq: revision, createdAt: 1, updatedAt: revision });
        persisted.replaceStoredRow(await version(1));
        const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://artifact-demand.test', accountId: 'owner' }],
            route: request => persisted.handle(request.path + request.url.search, { method: request.method,
                headers: request.headers, body: request.method === 'GET' ? undefined : JSON.stringify(request.body) }) ?? undefined });
        disposeHome = served.dispose;
        const disconnect = await served.restoreActiveConnection();
        const { sync } = await import('@/sync/sync');
        try {
            await sync.fetchArtifactsList();
            expect(getStorage().getState().artifactBrowserLoaded).toBe(true);
            expect(getStorage().getState().artifacts[id]).toMatchObject({ bodyVersion: 1 });
            expect(getStorage().getState().artifacts[id]?.provenance).toBeUndefined();
            const screen = await renderScreen(<AppPaneProvider><ArtifactsBrowserScreen /></AppPaneProvider>);
            try {
                await vi.waitFor(() => expect(getStorage().getState().artifacts[id]?.provenance?.savedBy)
                    .toMatchObject({ sessionId: 'author-1' }));
                persisted.replaceStoredRow(await version(2));
                await act(async () => { await sync.fetchArtifactsList(); });
                expect(getStorage().getState().artifacts[id]?.provenance?.savedBy).toMatchObject({ sessionId: 'author-2' });
            } finally { await screen.unmount(); }
            persisted.replaceStoredRow(await version(3));
            await sync.fetchArtifactsList();
            expect(getStorage().getState().artifacts[id]).toMatchObject({ bodyVersion: 3 });
            expect(getStorage().getState().artifacts[id]?.provenance).toBeUndefined();
            expect(served.requests.some(request => request.path === '/v1/artifacts/read')).toBe(false);
        } finally { await disconnect(); }
    });
    it('keeps browser totals unknown until its listed inventory arrives without claiming a full census', async () => {
        const accountId = 'owner';
        const plain = (id: string, kind: string, title: string, at: number) => ({ id, ownerAccountId: accountId, access: 'owner' as const,
            kind: 'other' as const, kindHint: kind, encryptionMode: 'plain' as const, publicAudience: 'none' as const,
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent({ kind, title }),
            headerVersion: 1, bodyVersion: 1, seq: at, createdAt: at, updatedAt: at });
        const rows = [
            plain('11111111-1111-4111-8111-000000000001', 'prompt_doc.v2', 'Review checklist', 1),
            plain('11111111-1111-4111-8111-000000000002', 'prompt_doc.v2', 'Release notes voice', 2),
            plain('11111111-1111-4111-8111-000000000003', 'markdown', 'Quarterly plan', 3),
        ];
        const browserInventory = createDeferred<Response>();
        const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://artifact-browser-pending.test', accountId }],
            route: request => {
                if (request.path !== '/v1/artifacts' || request.method !== 'GET') return undefined;
                if (request.url.searchParams.has('kinds')) return createArtifactListHttpResponse(request.url, rows);
                return browserInventory.promise;
            } });
        disposeHome = served.dispose;
        const disconnect = await served.restoreActiveConnection();
        const { sync } = await import('@/sync/sync');
        try {
            // Context's exact-kind read admitted only the Prompt headers; the Account's full inventory is still unread.
            await sync.fetchArtifactsList({ kinds: ['prompt_doc.v2'] });
            expect(Object.keys(getStorage().getState().artifacts)).toHaveLength(2);
            expect(getStorage().getState().artifactsLoaded).toBe(false);
            const screen = await renderScreen(<AppPaneProvider><ArtifactsBrowserScreen /></AppPaneProvider>);
            try {
                await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('artifacts:collection:stage'), 'onLayout', {
                    nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 800 } } }); });
                // The rows stay usable under one plain "still loading" line; the count is not a final total.
                // Prompts live in Prompts, so the default list waits for the rest rather than claiming it is empty.
                expect(screen.findHostByTestId('artifacts:row:11111111-1111-4111-8111-000000000001')).toBeNull();
                expect(screen.findByTestId('artifacts:homeEmpty')).toBeNull();
                await chooseKind(screen, 'all');
                expect(screen.findHostByTestId('artifacts:row:11111111-1111-4111-8111-000000000001')).not.toBeNull();
                expect(screen.findByTestId('artifacts:pending')).not.toBeNull();
                expect(screen.getTextContent()).not.toContain('artifacts.countPlural');
                // A search the unread remainder could still answer is not a definitive "no match".
                await screen.pressByTestIdAsync('artifacts:search:toggle');
                await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('artifacts:search'), 'onChangeText', 'Quarterly'); });
                expect(screen.findByTestId('artifacts:noMatch')).toBeNull();
                expect(screen.findByTestId('artifacts:noMatchSoFar')).not.toBeNull();
                expect(screen.findByTestId('artifacts:pending')).not.toBeNull();

                await act(async () => { browserInventory.resolve(createArtifactListHttpResponse(
                    new URL('https://artifact-browser-pending.test/v1/artifacts?browserListed=true'), rows)); });
                await vi.waitFor(() => expect(screen.findByTestId('artifacts:pending')).toBeNull());
                expect(screen.findByTestId('artifacts:noMatchSoFar')).toBeNull();
                expect(screen.findHostByTestId('artifacts:row:11111111-1111-4111-8111-000000000003')).not.toBeNull();
                await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('artifacts:search'), 'onChangeText', 'zzz'); });
                expect(screen.findByTestId('artifacts:noMatch')).not.toBeNull();
                await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('artifacts:search'), 'onChangeText', ''); });
                expect(screen.getTextContent()).toContain('artifacts.countPlural(count=3)');
                expect(getStorage().getState().artifactsLoaded).toBe(false);
                expect(getStorage().getState().artifactBrowserLoaded).toBe(true);
                const browserReads = served.requests.filter(request => request.path === '/v1/artifacts'
                    && !request.url.searchParams.has('kinds'));
                expect(browserReads.length).toBeGreaterThan(0);
                expect(browserReads.every(request => request.url.searchParams.get('browserListed') === 'true')).toBe(true);
            } finally { await screen.unmount(); }
        } finally { await disconnect(); }
    });

    it.each(['phone', 'panes-disabled'] as const)('retains selected details on %s and routes fresh opens', async transition => {
        let viewport = { width: 1440, height: 1000, scale: 1, fontScale: 1 };
        vi.spyOn(ReactNative, 'useWindowDimensions').mockImplementation(() => viewport);
        vi.spyOn(ReactNative.Dimensions, 'get').mockImplementation(() => viewport);
        getStorage().setState(state => ({ localSettings: { ...state.localSettings, uiMultiPanePanelsEnabled: true } }));
        const artifacts = [artifactFixture('retained-view'), artifactFixture('fresh-view')];
        const element = () => <InjectedAuthProvider credentials={null}><AppPaneProvider><ArtifactsBrowser artifacts={artifacts} initialOpenId="retained-view"
            loaded loadFailed={false} onRetry={() => {}} usage={null} /></AppPaneProvider></InjectedAuthProvider>;
        const screen = await renderScreen(element());
        const viewer = screen.root.findByType(ArtifactView);
        if (transition === 'phone') viewport = { width: 390, height: 844, scale: 1, fontScale: 1 };
        else await act(async () => getStorage().setState(state => ({ localSettings: { ...state.localSettings, uiMultiPanePanelsEnabled: false } })));
        await screen.update(element());
        expect(screen.root.findAllByType(ArtifactView)).toEqual([viewer]);
        expect(viewer.props.artifactId).toBe('retained-view');
        await screen.pressByTestIdAsync('artifacts:detailPane:openAsPage');
        expect(router.push).toHaveBeenLastCalledWith('/artifacts/retained-view');
        // A new selection still follows the phone/disabled-pane route contract.
        await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('artifacts:collection:stage'), 'onLayout', {
            nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 800 } },
        }); });
        // A phone's row carries no overflow, so opening is the row's own press.
        await screen.pressByTestIdAsync('artifacts:row:fresh-view');
        expect(router.push).toHaveBeenLastCalledWith('/artifacts/fresh-view');
        expect(screen.root.findAllByType(ArtifactView)).toEqual([viewer]);
        viewport = { width: 1440, height: 1000, scale: 1, fontScale: 1 };
        await act(async () => getStorage().setState(state => ({ localSettings: { ...state.localSettings, uiMultiPanePanelsEnabled: true } })));
        await screen.update(element());
        expect(screen.root.findAllByType(ArtifactView)).toEqual([viewer]);
    });

    it('lists what lives in Artifacts by default; other kinds stay a kind choice away, remembered on this device, and search spans them all (owner 11-16)', async () => {
        const document = artifactFixture('doc', { title: 'Plan', header: { title: 'Plan' } });
        const workflow = artifactFixture('workflow', { access: 'view', title: 'Review flow', header: { kind: 'workflow-definition.v1', title: 'Review flow' } });
        const prompt = artifactFixture('prompt', { title: 'Code review', header: { kind: 'prompt_doc.v2', title: 'Code review' } });
        const screen = await renderRows([document, workflow, prompt]);
        expect(screen.findHostByTestId('artifacts:row:doc')).not.toBeNull();
        expect(screen.findHostByTestId('artifacts:row:workflow')).toBeNull();
        expect(screen.findHostByTestId('artifacts:row:prompt')).toBeNull();
        expect(kindChip(screen).props.filter.selectedId).toBe('home');
        expect(kindChip(screen).props.filter.options.map((option: { id: string }) => option.id)).toEqual(['home', 'all', 'document', 'prompt', 'workflow']);
        // The count line counts what the chosen kinds list, never rows hidden from it.
        expect(screen.getTextContent()).toContain('artifacts.countSingular');
        expect(screen.getTextContent()).not.toContain('artifacts.countPlural(count=3)');
        await chooseKind(screen, 'workflow');
        expect(screen.findHostByTestId('artifacts:row:workflow')).not.toBeNull();
        expect(screen.findHostByTestId('artifacts:row:doc')).toBeNull();
        await screen.unmount();

        // The choice is this device's: reopening keeps it.
        const reopened = await renderRows([document, workflow, prompt]);
        expect(kindChip(reopened).props.filter.selectedId).toBe('workflow');
        expect(reopened.findHostByTestId('artifacts:row:workflow')).not.toBeNull();
        await chooseKind(reopened, 'home');
        // A search finds what lives elsewhere too.
        await reopened.pressByTestIdAsync('artifacts:search:toggle');
        await act(async () => { invokeTestInstanceHandler(reopened.findHostByTestId('artifacts:search'), 'onChangeText', 'review'); });
        expect(reopened.findHostByTestId('artifacts:row:workflow')).not.toBeNull();
        expect(reopened.findHostByTestId('artifacts:row:prompt')).not.toBeNull();
        expect(reopened.findHostByTestId('artifacts:row:doc')).toBeNull();
        // The count follows the query: it counts the two matches, and says nothing above a line that finds none.
        expect(reopened.getTextContent()).toContain('artifacts.countPlural(count=2)');
        await act(async () => { invokeTestInstanceHandler(reopened.findHostByTestId('artifacts:search'), 'onChangeText', 'zzz'); });
        expect(reopened.findByTestId('artifacts:noMatch')).not.toBeNull();
        expect(reopened.getTextContent()).not.toMatch(/artifacts\.count(Singular|Plural)/);
    });

    it('says what the page keeps when everything lives elsewhere and shows every kind on request', async () => {
        const workflow = artifactFixture('workflow', { title: 'Review flow', header: { kind: 'workflow-definition.v1', title: 'Review flow' } });
        const screen = await renderRows([workflow]);
        expect(screen.findByTestId('artifacts:empty')).toBeNull();
        expect(screen.findByTestId('artifacts:homeEmpty')).not.toBeNull();
        expect(screen.getTextContent()).toContain('artifacts.browser.homeEmpty');
        // Nothing listed here: no count line claiming one artifact above the line saying none are here.
        expect(screen.getTextContent()).not.toContain('artifacts.countSingular');
        await screen.pressByTestIdAsync('artifacts:homeEmpty:showAll');
        expect(screen.findHostByTestId('artifacts:row:workflow')).not.toBeNull();
        expect(kindChip(screen).props.filter.selectedId).toBe('all');
        expect(screen.getTextContent()).toContain('artifacts.countSingular');
    });

    it('names a code document by its language, as its own page does, rather than as a plain document', async () => {
        const screen = await renderRows([artifactFixture('code-1', { title: 'relayHandshake.ts', header: { title: 'relayHandshake.ts' }, body: 'export const retries = 5;' })]);
        expect(screen.findAll(node => node.props.accessibilityLabel === 'relayHandshake.ts, TypeScript').length).toBeGreaterThan(0);
    });

    it('names a Design Work as its Share sheet and its own page do, rather than as a document', async () => {
        const screen = await renderRows([artifactFixture('work-1', { title: 'Pricing page', header: { kind: 'design_work.v1', title: 'Pricing page' } })]);
        expect(screen.findAll(node => node.props.accessibilityLabel === 'Pricing page, artifacts.browser.kindOne.design').length).toBeGreaterThan(0);
        expect(screen.getTextContent()).not.toContain('artifacts.browser.kindOne.document');
    });

    it('says where a row came from only when it was not simply written by the viewer', async () => {
        const screen = await renderRows([
            artifactFixture('own'),
            artifactFixture('received', { access: 'view' }),
            artifactFixture('from-session', { provenance: { savedBy: { kind: 'person', accountId: 'owner' }, source: {
                machineId: 'machine', rootPath: '/repo', path: 'docs/note.txt', sha: 'a'.repeat(64) } } }),
        ]);
        expect(screen.findByTestId('artifacts:row:own:provenance')).toBeNull();
        expect(screen.getTextContent()).not.toContain('artifacts.browser.provenance.savedByYou');
        expect(screen.getTextContent()).toContain('artifacts.browser.provenance.sharedWithYou');
        expect(screen.findByTestId('artifacts:row:from-session:provenance')).not.toBeNull();
    });

    it.each([390, 1200])('keeps row provenance on the Artifact Home at width %s', async width => {
        const viewport = { width, height: 844, scale: 1, fontScale: 1 };
        vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue(viewport);
        vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue(viewport);
        const served = await serveActionHomes({
            homes: [{ key: 'active', serverUrl: 'https://artifact-provenance.test', accountId: 'account-b' }],
            route: () => undefined,
        });
        disposeHome = served.dispose;
        const scope = { serverId: served.homes.active!.id, accountId: 'account-b' };
        getStorage().getState().applySessions([createSessionFixture({ id: 'maker', serverId: scope.serverId,
            metadata: { name: 'Other Home Session', path: '/repo', host: 'host' } })]);
        getStorage().getState().applyMachines([createMachineFixture({ id: 'computer',
            metadata: createMachineMetadataFixture({ displayName: 'Own computer' }) })], true,
        { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
        const file = { machineId: 'computer', rootPath: '/repo', path: 'report.md', sha: 'a'.repeat(64) };
        const savedBy = { kind: 'person' as const, accountId: 'owner' };
        const screen = await renderRows([
            artifactFixture('foreign', { sourceServerId: 'home-a', provenance: { savedBy, source: { ...file, sessionId: 'maker' } } }),
            artifactFixture('own-file', { sourceServerId: scope.serverId, provenance: { savedBy, source: file } }),
        ]);
        const read = (node: ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(read).join('');
        const foreign = screen.findHostByTestId('artifacts:row:foreign:provenance');
        const own = screen.findHostByTestId('artifacts:row:own-file:provenance');
        expect(foreign).not.toBeNull();
        expect(own).not.toBeNull();
        expect(read(foreign!)).not.toContain('Other Home Session');
        expect(read(foreign!)).not.toContain('Own computer');
        expect(read(own!)).toContain('Own computer');
        await screen.unmount();
    });

    it('shows an encrypted item without a key as waiting, offers only Open and never guesses its kind', async () => {
        const screen = await renderRows([{ id: 'keyless', title: null, header: null, isDecrypted: false, storageMode: 'e2ee', access: 'edit',
            owner: { kind: 'team', teamId: 'team' }, kind: 'prompt', kindHint: 'prompt_doc.v2', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            availability: { kind: 'locked', reason: 'key_not_held' } }]);
        expect(screen.getTextContent()).toContain('artifacts.browser.locked.title');
        expect(screen.getTextContent()).not.toContain('artifacts.browser.kindOne.document');
        expect(rowMenu(screen, 'keyless').props.secondaryActions.map((item: { id: string }) => item.id)).toEqual(['open']);
    });

    it('omits an empty Source column and retains row operations when narrowed', async () => {
        const served = await serveActionHomes({
            homes: [{ key: 'owner', serverUrl: 'https://artifact-list-view.test', accountId: 'owner' }],
            route: () => undefined,
        });
        disposeHome = served.dispose;
        const screen = await renderRows([artifactFixture('document')]);
        await screen.pressByTestIdAsync('artifacts:view:list');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('artifacts.browser.kindLabel'));
        expect(screen.getTextContent()).not.toContain('artifacts.browser.sourceLabel');
        await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('artifacts:collection:stage'), 'onLayout', {
            nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 800 } },
        }); });
        expect(rowMenu(screen, 'document').props.secondaryActions.map((item: { id: string }) => item.id))
            .toEqual(['open', 'share', 'history', 'delete']);
    });

    it('says what each phone row is on its second line: kind, then where it came from (owner 11-11 Artifacts 01)', async () => {
        const viewport = { width: 390, height: 844, scale: 1, fontScale: 1 };
        vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue(viewport);
        vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue(viewport);
        const screen = await renderRows([artifactFixture('own'), artifactFixture('received', { access: 'view' })]);
        const textOf = (node: ReactTestInstance | string): string => typeof node === 'string' ? node
            : node.children.map(child => textOf(child as ReactTestInstance | string)).join('');
        const rowText = (id: string) => {
            const facts = screen.findAll(node => node.props.testID === `artifacts:row:${id}:facts` && typeof node.type === 'string');
            return facts.length > 0 ? textOf(facts[0]!) : '';
        };
        // The viewer's own document: its kind alone, no invented source.
        expect(rowText('own')).toBe('artifacts.browser.kindOne.document');
        // A received one: its kind, then who shared it, on the same quiet line.
        expect(rowText('received')).toContain('artifacts.browser.kindOne.document');
        expect(rowText('received')).toContain('artifacts.browser.provenance.sharedWithYou');
    });

    it('opens on the list where a phone is too narrow for two cards, and on cards where they fit side by side', async () => {
        for (const [width, presentation] of [[390, 'list'], [1200, 'grid']] as const) {
            const viewport = { width, height: 844, scale: 1, fontScale: 1 };
            vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue(viewport);
            vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue(viewport);
            const screen = await renderRows([artifactFixture('document')]);
            expect(screen.findHostByTestId(`artifacts:view:${presentation}`)?.props.accessibilityState?.selected).toBe(true);
            await screen.unmount();
            vi.restoreAllMocks();
        }
    });

    it('keeps phone search behind its magnifier, the choices and the count while omitting the redundant introduction', async () => {
        const viewport = { width: 390, height: 844, scale: 1, fontScale: 1 };
        vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue(viewport);
        vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue(viewport);
        const screen = await renderRows([artifactFixture('document')]);
        expect(screen.getTextContent()).not.toContain('artifacts.browser.description');
        expect(screen.findByTestId('artifacts:search')).toBeNull();
        await screen.pressByTestIdAsync('artifacts:search:toggle');
        expect(screen.findByTestId('artifacts:search')).not.toBeNull();
        expect(screen.findByTestId('artifacts:kind')).not.toBeNull();
        expect(screen.findByTestId('artifacts:header:count')).not.toBeNull();
    });

    it('puts the phone view switch on the count line, and draws none while nothing is listed (LABPARITY-ACCEPT-F fix 6)', async () => {
        const viewport = { width: 390, height: 844, scale: 1, fontScale: 1 };
        vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue(viewport);
        vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue(viewport);
        const screen = await renderRows([artifactFixture('document')]);
        const countLine = screen.findByTestId('artifacts:header:countLine');
        expect(countLine).not.toBeNull();
        expect(countLine?.findAll(node => typeof node.type === 'string' && node.props.testID === 'artifacts:view:list')).toHaveLength(1);
        await screen.pressByTestIdAsync('artifacts:search:toggle');
        await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('artifacts:search'), 'onChangeText', 'zzz'); });
        expect(screen.findByTestId('artifacts:noMatch')).not.toBeNull();
        // Nothing to switch between: no switch, so no row of its own above the empty line.
        expect(screen.findHostByTestId('artifacts:view:list')).toBeNull();
    });

    it('keeps the kind and order chips on a phone, as on a desktop, and no second copy of them in the title (owner O5)', async () => {
        const viewport = { width: 390, height: 844, scale: 1, fontScale: 1 };
        vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue(viewport);
        vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue(viewport);
        const board = artifactFixture('board', { title: 'Launch', header: { v: 1, kind: 'work-board.v1', title: 'Launch',
            pinnedInSessions: false, readsNeedsYou: false }, body: undefined, bodyVersion: undefined });
        const screen = await renderRows([artifactFixture('document'), board]);
        expect(screen.findHostByTestId('artifacts:row:document')).not.toBeNull();
        expect(screen.findByTestId('artifacts:title')).toBeNull();
        expect(screen.findByTestId('artifacts:sort')).not.toBeNull();
        await chooseKind(screen, 'board');
        expect(screen.findHostByTestId('artifacts:row:document')).toBeNull();
        expect(screen.findHostByTestId('artifacts:row:board')).not.toBeNull();
    });

    it('starts a phone document from the title row\'s "+" and lends it to the bar\'s "+", and keeps rows free of a permanent overflow', async () => {
        const viewport = { width: 390, height: 844, scale: 1, fontScale: 1 };
        vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue(viewport);
        vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue(viewport);
        const { usePageCreateAction } = await import('@/components/navigation/mobile/chrome/pageCreateAction');
        function BarCreateProbe() {
            const action = usePageCreateAction();
            return action ? <ReactNative.View testID={`bar:${action.testID}`} /> : null;
        }
        const screen = await renderScreen(<ReactNative.View><RecoveryBrowser artifacts={[artifactFixture('document')]} loadFailed={false} onRetry={() => {}} /><BarCreateProbe /></ReactNative.View>);
        await act(async () => { invokeTestInstanceHandler(screen.findHostByTestId('artifacts:collection:stage'), 'onLayout', {
            nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 800 } },
        }); });
        // One "+" in the title row; the bar's "+" runs the same action. No labelled button besides.
        expect(screen.findByTestId('artifacts:new:header')).not.toBeNull();
        expect(screen.findByTestId('bar:artifacts:new')).not.toBeNull();
        expect(screen.findAll(node => typeof node.type === 'string' && node.props.accessibilityLabel === 'artifacts.browser.newDocument')).toHaveLength(1);
        await screen.pressByTestIdAsync('artifacts:new:header');
        expect(router.push).toHaveBeenLastCalledWith('/artifacts/new');
        expect(screen.findAll(node => node.props.testID === 'artifacts:row:document' && Array.isArray(node.props.secondaryActions))).toHaveLength(0);
        // The view switch sits with the choices, so the search keeps the whole row above them.
        expect(screen.findByTestId('artifacts:view:list')).not.toBeNull();
    });

    it('draws the phone Folders toolbar as one compact row: kind · icon-only New folder · view (lab c-art Tp)', async () => {
        const served = await serveActionHomes({
            homes: [{ key: 'owner', serverUrl: 'https://artifact-folders-view.test', accountId: 'owner' }],
            route: () => undefined,
        });
        disposeHome = served.dispose;
        const viewport = { width: 390, height: 844, scale: 1, fontScale: 1 };
        vi.spyOn(ReactNative, 'useWindowDimensions').mockReturnValue(viewport);
        vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue(viewport);
        const screen = await renderRows([artifactFixture('document')]);
        await screen.pressByTestIdAsync('artifacts:view:folders');
        expect(screen.findByTestId('artifacts:kind')).not.toBeNull();
        await vi.waitFor(() => expect(screen.findByTestId('artifacts:sort')).toBeNull());
        const newFolder = screen.findByTestId('artifacts:folders:new');
        expect(newFolder).not.toBeNull();
        // The glyph alone, named for assistive technology; no visible label beside it.
        expect(newFolder?.props.accessibilityLabel).toBe('artifacts.browser.folders.newFolder');
        expect(newFolder?.props.title).toBeUndefined();
    });

    it('keeps the page identity visible beneath phone navigation chrome', async () => {
        const screen = await renderScreen(<NavigationTitleChromeProvider showsTitle>
            <RecoveryBrowser loadFailed={false} onRetry={() => {}} />
        </NavigationTitleChromeProvider>);
        const heading = screen.findAll(node => typeof node.type === 'string'
            && node.props.accessibilityRole === 'header'
            && node.children.includes('artifacts.title'));
        expect(heading).toHaveLength(1);
    });
    it('replaces an already-loaded empty welcome with failure and a working Retry', async () => {
        const retry = vi.fn();
        const screen = await renderScreen(<RecoveryBrowser loadFailed={false} onRetry={retry} />);
        expect(screen.findHostByTestId('artifacts:empty')).not.toBeNull();
        expect(screen.findByTestId('artifacts:empty-scene')).not.toBeNull();

        await screen.update(<RecoveryBrowser loadFailed onRetry={retry} />);
        expect(screen.findHostByTestId('artifacts:empty')).toBeNull();
        expect(screen.findByTestId('artifacts:empty-scene')).toBeNull();
        expect(screen.findHostByTestId('artifacts:failed')).not.toBeNull();
        const retryButton = screen.findAll((node) => typeof node.type === 'string'
            && node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === 'common.retry').at(-1);
        expect(retryButton).toBeDefined();
        await pressTestInstanceAsync(retryButton, 'Retry');
        expect(retry).toHaveBeenCalledOnce();

        await screen.update(<RecoveryBrowser loadFailed={false} onRetry={retry} />);
        expect(screen.findHostByTestId('artifacts:failed')).toBeNull();
        expect(screen.findHostByTestId('artifacts:empty')).not.toBeNull();
    });

    it('keeps hydrated documents visible when a later refresh fails', async () => {
        const artifact: DecryptedArtifact = { id: 'retained', title: 'Notes', isDecrypted: true,
            header: { title: 'Notes' }, headerVersion: 1, bodyVersion: 1, seq: 1,
            body: 'Notes', createdAt: 1, updatedAt: 1, access: 'owner', storageMode: 'plain' };
        const retry = vi.fn();
        const screen = await renderScreen(<RecoveryBrowser artifacts={[artifact]} loadFailed={false} onRetry={retry} />);
        await act(async () => {
            invokeTestInstanceHandler(screen.findHostByTestId('artifacts:collection:stage'), 'onLayout', {
                nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 800 } },
            });
        });
        expect(screen.findHostByTestId('artifacts:row:retained')).not.toBeNull();
        await screen.update(<RecoveryBrowser artifacts={[artifact]} loadFailed onRetry={retry} />);
        expect(screen.findHostByTestId('artifacts:row:retained')).not.toBeNull();
        expect(screen.findHostByTestId('artifacts:empty')).toBeNull();
        expect(screen.findHostByTestId('artifacts:failed')).toBeNull();
        expect(screen.findHostByTestId('artifacts:stale')).not.toBeNull();
        await screen.pressByTestIdAsync('artifacts:stale-action');
        expect(retry).toHaveBeenCalledOnce();
        await screen.update(<RecoveryBrowser artifacts={[artifact]} loadFailed={false} onRetry={retry} />);
        expect(screen.findHostByTestId('artifacts:stale')).toBeNull();
        expect(screen.findHostByTestId('artifacts:row:retained')).not.toBeNull();
    });

    it('keeps the full meter after a failed refresh and recovers it on Retry after deletion', async () => {
        let usedBytes = 1000;
        let failUsage = false;
        const served = await serveActionHomes({
            homes: [{ key: 'owner', serverUrl: 'https://artifact-browser-quota.test', accountId: 'owner' }],
            route: (request) => {
                if (request.path === '/v1/artifacts/storage/usage' && failUsage)
                    return Response.json({ error: 'unavailable' }, { status: 503 });
                if (request.path === '/v1/artifacts/storage/usage')
                    return Response.json({ totalBytes: usedBytes + 2000, artifactLimitBytes: 1000, artifactBilledBytes: usedBytes, unmeasuredKinds: [],
                        byKind: { artifacts: usedBytes + 2000, pluginArtifacts: 0, discussionAttachments: 0, accountPets: 0, pluginCollections: 0 } });
                if (request.path === '/v1/artifacts' && request.method === 'POST')
                    return Response.json({ error: 'quota_exceeded', budget: 'account', limitBytes: 1000, usedBytes }, { status: 413 });
                if (request.path === '/v1/artifacts/document' && request.method === 'DELETE') {
                    usedBytes = 100;
                    failUsage = true;
                    publishHomeAccountChange(served.homes.owner!.id, ['document'], { feedPageConsumed: true, changeKinds: ['artifact'] });
                    return Response.json({ success: true });
                }
                return undefined;
            },
        });
        disposeHome = served.dispose;
        const artifact: DecryptedArtifact = { id: 'document', title: 'Notes', isDecrypted: true,
            header: { title: 'Notes' }, headerVersion: 1, bodyVersion: 1, seq: 1,
            body: 'Notes', createdAt: 1, updatedAt: 1, access: 'owner', storageMode: 'plain' };
        getStorage().getState().addArtifact(artifact);
        getStorage().getState().addArtifact({ ...artifact, id: 'retained' });
        const screen = await renderScreen(<AppPaneProvider><MeterBrowser /></AppPaneProvider>);
        await flushHookEffects();
        expect(screen.findHostByTestId('artifacts:quota')).not.toBeNull();
        expect(screen.findHostByTestId('artifacts:storageMeter')?.props.accessibilityValue.now).toBe(100);

        const account = await captureLazyActionAccountContext(served.homes.owner!.id);
        try {
            await expect(account.workflowArtifacts.create({ artifactId: 'another', header: { title: 'Another document' }, body: 'Content' }))
                .rejects.toBeInstanceOf(ArtifactQuotaExceededError);
            await act(async () => { expect(await account.workflowArtifacts.delete(artifact.id, undefined)).toEqual({ ok: true }); });
            await flushHookEffects();
            expect(getStorage().getState().artifacts[artifact.id]).toBeUndefined();
            expect(screen.findHostByTestId('artifacts:quota')).not.toBeNull();
            expect(screen.findHostByTestId('artifacts:storageMeter')?.props.accessibilityValue.now).toBe(100);
            await vi.waitFor(() => expect(screen.findByTestId('artifacts:storageRead:retry')).not.toBeNull());
            failUsage = false;
            await screen.pressByTestIdAsync('artifacts:storageRead:retry');
            await vi.waitFor(() => {
                expect(screen.findHostByTestId('artifacts:quota')).toBeNull();
                expect(screen.findHostByTestId('artifacts:storageMeter')?.props.accessibilityValue.now).toBe(10);
                expect(screen.findByTestId('artifacts:storageRead:retry')).toBeNull();
            });
        } finally { account.dispose(); }
    });
});

describe('Artifacts browser phone Back', () => {
    it.each([
        { pathname: '/artifacts', focused: true, drawn: ['main-screen:back'] },
        { pathname: '/artifacts/new', focused: true, drawn: ['artifacts:back'] },
        { pathname: '/artifacts/new', focused: false, drawn: [] },
    ])('draws the phone Back for the temporary destination and its pages only while in front ($pathname, focused: $focused)', async ({ pathname, focused, drawn }) => {
        vi.spyOn(ReactNative.Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        await import('@/components/navigation/shell/PhoneMainTabLine');
        const screen = await renderScreen(
            <DestinationInstanceContext.Provider value={{ tabId: 'artifacts', ref: { kind: 'home', params: {} }, pathname, visible: true, focused, isFocused: () => focused,
                navigation: { push: vi.fn(), replace: vi.fn(), back: vi.fn() } }}>
                <RecoveryBrowser loadFailed={false} onRetry={() => {}} />
            </DestinationInstanceContext.Provider>,
        );
        await flushHookEffects();
        expect(screen.root.findAll(node => typeof node.type === 'string' && ['artifacts:back', 'main-screen:back'].includes(node.props.testID))
            .map(node => node.props.testID)).toEqual(drawn);
        await screen.unmount();
    });
});
