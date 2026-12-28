import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { storage } from '@/sync/domains/state/storage';
import { resetPromptLibraryCatalogSnapshotsForTests } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { resetPromptLibraryCatalogEngineForTests } from '@/sync/engine/settings/promptLibraryCatalogEngine';
import { Item } from '@/components/ui/lists/Item';
import type { ActionInputForm } from '@/components/plugins/actions/actionInputForm';
import { promptCollectionItemHref } from '../collection/promptCollectionRoutes';
import { PromptEditorHeader } from '../collection/PromptEditorHeader';

const { promptLibrarySettingsRouterPushSpy, promptLibrarySettingsRouterReplaceSpy } = vi.hoisted(() => ({
    promptLibrarySettingsRouterPushSpy: vi.fn(),
    promptLibrarySettingsRouterReplaceSpy: vi.fn(),
}));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    router: { replace: promptLibrarySettingsRouterReplaceSpy, push: promptLibrarySettingsRouterPushSpy },
}).module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-router/build/react-navigation/native/index', async importOriginal => ({
    ...await importOriginal<typeof import('expo-router/build/react-navigation/native/index')>(),
    ...(await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock(),
}));
const { PromptDocEditorScreen } = await import('./PromptDocEditorScreen');
const { Modal } = await import('@/modal');

// The real web editor falls back to its native TextInput without a Monaco API.
// Draft and save logic is driven through the raw source boundary: the person's "Markdown opens as: Raw" preference.
beforeEach(() => { storage.setState((state) => ({ settings: { ...state.settings, markdownDefaultEditMode: 'raw' } })); vi.stubGlobal('window', {}); promptLibrarySettingsRouterReplaceSpy.mockClear(); promptLibrarySettingsRouterPushSpy.mockClear();
    vi.spyOn(Modal, 'confirm').mockResolvedValue(true); });

let fixture: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
function storedKind(header: unknown) {
    const value = typeof header === 'string' ? decodePlainArtifactStoredContent(header) : null;
    return value && typeof value === 'object' && 'kind' in value ? value.kind : null;
}
// Hold only the real native presentation boundary; Action admission, reviewed input and writes remain real.
function holdNativeConfirmation() {
    let answer: ((confirmed: boolean) => void) | undefined;
    const show = vi.mocked(Modal.show).getMockImplementation();
    if (!show) throw new Error('The canonical modal boundary must have its presentation implementation');
    vi.mocked(Modal.show).mockImplementation(config => {
        if (config.chrome?.testID !== 'actions.confirmation-review.modal') return show(config);
        // The native review publishes this person-choice callback through IModal.show's props boundary.
        const props = config.props as Readonly<{ onAnswer?: (confirmed: boolean) => void }>;
        expect(props.onAnswer).toBeTypeOf('function');
        answer = props.onAnswer;
        return 'held-native-confirmation';
    });
    // Actions without a carried preview use the same owner's plain native confirmation instead.
    vi.mocked(Modal.confirm).mockImplementationOnce(() => new Promise<boolean>(resolve => { answer = resolve; }));
    return {
        async waitUntilPresented() {
            await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
        },
        async answer(confirmed: boolean) {
            expect(answer).toBeTypeOf('function');
            await act(async () => { answer!(confirmed); });
        },
    };
}
async function seedDocument(id: string, title: string, folderId: string | null, tags: string[]) {
    await fixture!.boundary.handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({ id,
        header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title, folderId, tags }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, markdown: 'Visible content', createdAtMs: 1, updatedAtMs: 1 }) }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    }) });
}
afterEach(async () => {
    resetPromptLibraryCatalogEngineForTests();
    resetPromptLibraryCatalogSnapshotsForTests();
    await fixture?.dispose(); fixture = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('Prompt document editor personal organization', () => {
    it('opens the document while its personal folders catalog is still loading', async () => {
        let finishCatalog!: () => void;
        const held = new Promise<void>(resolve => { finishCatalog = resolve; });
        const catalog = createPromptLibraryCatalogBoundary();
        fixture = await createPlainArtifactHomeFixture('https://prompt-doc-held-catalog.test', {
            handleRequest: async (path, init) => {
                if (path.startsWith('/v1/account/entity-rows/prompt-library')) await held;
                return catalog.handle(path, init);
            },
        });
        await seedDocument('owned', 'Owned', null, []);
        const screen = await renderScreen(<PromptDocEditorScreen artifactId="owned" />);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('promptDoc.title')?.props.value).toBe('Owned'));
            expect(screen.findAllByType('TextInput').find(node => node.props.multiline === true)?.props.value).toBe('Visible content');
            expect(fixture.requests.filter(request => request.path.startsWith('/v1/account/entity-rows/prompt-library'))).toHaveLength(1);
        } finally {
            await act(async () => { finishCatalog(); });
            await screen.unmount();
        }
    });

    it('retains and reopens the chosen folder when native document confirmation is canceled', async () => {
        const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'folders', value: { v: 1,
            folders: [{ id: 'ops', name: 'Ops' }],
        } }] });
        fixture = await createPlainArtifactHomeFixture('https://prompt-doc-folder-save-canceled.test', { handleRequest: async (path, init) => {
            if (path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: {
                markdownDefaultEditMode: 'raw',
                actionsSettingsV1: { v: 1, actions: { 'prompt_doc.create': { approvalRequiredSurfaces: ['ui'] } } },
            } } });
            return catalog.handle(path, init);
        } });
        await fixture.hydrateAccountSettings();
        const screen = await renderScreen(<PromptDocEditorScreen artifactId={null} />);
        await vi.waitFor(() => expect(screen.findByTestId('promptDoc.tags')?.props.editable).toBe(true));
        const picker = vi.mocked(Modal.show).mockClear();
        await screen.pressByTestIdAsync('promptDoc.folderName');
        const form = (picker.mock.calls.at(-1)?.[0].props as { form: ActionInputForm }).form;
        await act(async () => {
            form.replaceInput({ ...form.getInput(), folderId: 'ops' });
            await form.submit();
            screen.changeTextByTestId('promptDoc.title', 'Uncommitted document');
        });
        const confirmation = holdNativeConfirmation();
        let saving: Promise<unknown> | undefined;
        act(() => {
            const header = screen.findByType(PromptEditorHeader);
            expect(header.props.saveDisabled).toBe(false);
            saving = header.props.onSave();
        });
        await confirmation.waitUntilPresented();
        expect(fixture.boundary.list().filter(row => storedKind(row.header) === 'approval_request.v1')).toHaveLength(0);
        await confirmation.answer(false);
        await act(async () => { await saving; });
        expect(catalog.requests).toHaveLength(0);
        expect(fixture.boundary.list().filter(row => storedKind(row.header) === 'prompt_doc.v2')).toHaveLength(0);
        expect(screen.findAllByType(Item).find(item => item.props.testID === 'promptDoc.folderName')?.props.detail).toBe('Ops');
        expect(promptLibrarySettingsRouterReplaceSpy).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('promptDoc.folderName');
        const reopened = (picker.mock.calls.at(-1)?.[0].props as { form: ActionInputForm }).form;
        expect(reopened.getInput()).toMatchObject({ folderId: 'ops' });
    });

    it('does not attach a retired native confirmation conflict to the replacement editor', async () => {
        const catalog = createPromptLibraryCatalogBoundary();
        fixture = await createPlainArtifactHomeFixture('https://prompt-doc-retarget-confirmation.test', { handleRequest: async (path, init) => {
            if (path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: {
                markdownDefaultEditMode: 'raw',
                actionsSettingsV1: { v: 1, actions: { 'prompt_doc.update': { approvalRequiredSurfaces: ['ui'] } } },
            } } });
            return catalog.handle(path, init);
        } });
        await fixture.hydrateAccountSettings();
        await seedDocument('owned', 'Owned', null, []);
        await seedDocument('next', 'Next document', null, []);
        let showDocument: ((artifactId: string) => void) | undefined;
        function RetargetableEditor() {
            const [artifactId, setArtifactId] = React.useState('owned');
            showDocument = setArtifactId;
            return <PromptDocEditorScreen artifactId={artifactId} />;
        }
        const screen = await renderScreen(<RetargetableEditor />);
        await vi.waitFor(() => expect(screen.findByTestId('promptDoc.tags')?.props.editable).toBe(true));
        await act(async () => { screen.changeTextByTestId('promptDoc.title', 'Original reviewed draft'); });
        const confirmation = holdNativeConfirmation();
        let saving: Promise<unknown> | undefined;
        act(() => {
            const header = screen.findByType(PromptEditorHeader);
            expect(header.props.saveDisabled).toBe(false);
            saving = header.props.onSave();
        });
        await confirmation.waitUntilPresented();
        expect(fixture.boundary.list().filter(row => storedKind(row.header) === 'approval_request.v1')).toHaveLength(0);
        await act(async () => { showDocument!('next'); });
        await vi.waitFor(() => expect(screen.findByTestId('promptDoc.title')?.props.value).toBe('Next document'));
        await act(async () => { screen.changeTextByTestId('promptDoc.title', 'Next local draft'); });
        const current = fixture.boundary.read('owned')!;
        await fixture.boundary.handle('/v1/artifacts/owned', { method: 'POST', body: JSON.stringify({
            header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: 'Concurrent' }),
            expectedHeaderVersion: current.headerVersion,
        }) });
        await confirmation.answer(true);
        await act(async () => { await saving; });
        expect(screen.findByTestId('promptDoc.title')?.props.value).toBe('Next local draft');
        expect(screen.findByTestId('promptDoc.conflict')).toBeNull();
        expect(decodePlainArtifactStoredContent(fixture.boundary.read('next')!.header)).toMatchObject({ title: 'Next document' });
        expect(promptLibrarySettingsRouterReplaceSpy).not.toHaveBeenCalled();
    });

    it.each(['cancel', 'conflict'] as const)('retains the captured update draft after native confirmation %s', async outcome => {
        const catalog = createPromptLibraryCatalogBoundary();
        fixture = await createPlainArtifactHomeFixture(`https://prompt-doc-editor-${outcome}-confirmation.test`, { handleRequest: async (path, init) => {
            if (path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: {
                markdownDefaultEditMode: 'raw',
                actionsSettingsV1: { v: 1, actions: { 'prompt_doc.update': { approvalRequiredSurfaces: ['ui'] } } },
            } } });
            return catalog.handle(path, init);
        } });
        await fixture.hydrateAccountSettings();
        await seedDocument('owned', 'Owned', null, []);
        const screen = await renderScreen(<PromptDocEditorScreen artifactId="owned" />);
        await vi.waitFor(() => expect(screen.findByTestId('promptDoc.tags')?.props.editable).toBe(true));
        await act(async () => { screen.changeTextByTestId('promptDoc.title', 'Retained reviewed draft'); });
        const confirmation = holdNativeConfirmation();
        let saving: Promise<unknown> | undefined;
        act(() => {
            const header = screen.findByType(PromptEditorHeader);
            expect(header.props.saveDisabled).toBe(false);
            saving = header.props.onSave();
        });
        await confirmation.waitUntilPresented();
        expect(fixture.boundary.list().filter(row => storedKind(row.header) === 'approval_request.v1')).toHaveLength(0);
        if (outcome === 'conflict') {
            const current = fixture.boundary.read('owned')!;
            await fixture.boundary.handle('/v1/artifacts/owned', { method: 'POST', body: JSON.stringify({
                header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: 'Concurrent' }),
                expectedHeaderVersion: current.headerVersion,
            }) });
        }
        await confirmation.answer(outcome !== 'cancel');
        await act(async () => { await saving; });
        expect(decodePlainArtifactStoredContent(fixture.boundary.read('owned')!.header)).toMatchObject({ title: outcome === 'conflict' ? 'Concurrent' : 'Owned' });
        expect(screen.findByTestId('promptDoc.title')?.props.value).toBe('Retained reviewed draft');
        expect(screen.findByTestId('promptDoc.save')?.props.disabled).toBe(false);
        expect(Boolean(screen.findByTestId('promptDoc.conflict'))).toBe(outcome === 'conflict');
        expect(promptLibrarySettingsRouterReplaceSpy).not.toHaveBeenCalled();
    });

    it.each(['create', 'update', 'duplicate', 'delete'] as const)('confirms the mounted %s Action before adopting the document receipt', async operation => {
        const action = operation === 'delete' ? 'artifact.delete' : operation === 'update' ? 'prompt_doc.update' : 'prompt_doc.create';
        const catalog = createPromptLibraryCatalogBoundary();
        fixture = await createPlainArtifactHomeFixture(`https://prompt-doc-editor-${operation}-confirmation.test`, { handleRequest: async (path, init) => {
            if (path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: {
                markdownDefaultEditMode: 'raw',
                actionsSettingsV1: { v: 1, actions: { [action]: { approvalRequiredSurfaces: ['ui'] } } },
            } } });
            return catalog.handle(path, init);
        } });
        await fixture.hydrateAccountSettings();
        if (operation !== 'create') await seedDocument('owned', 'Owned', null, []);
        const screen = await renderScreen(<PromptDocEditorScreen artifactId={operation === 'create' ? null : 'owned'} />);
        await vi.waitFor(() => expect(screen.findByTestId('promptDoc.tags')?.props.editable).toBe(true));
        const confirmation = holdNativeConfirmation();
        let saving: Promise<unknown> | undefined;
        if (operation === 'duplicate') {
            // A copy first asks where it goes; choosing your own library runs the same create Action.
            await act(async () => {
                screen.findByType(PromptEditorHeader).props.menuActions.find((item: { id: string }) => item.id === 'copyTo').onSelect();
            });
            const shown = vi.mocked(Modal.show).mock.calls.map(([config]) => config)
                .find(config => config.chrome?.testID === 'artifact-copy-destination')!;
            const destination = await renderScreen(React.createElement(shown.component as React.ComponentType<Record<string, unknown>>,
                { ...shown.props, onClose: () => undefined }));
            await act(async () => { destination.pressByTestId('artifact-copy-destination:yours'); });
            await act(async () => { destination.pressByTestId('artifact-copy-destination.copy'); });
        } else await act(async () => {
            if (operation === 'delete') {
                saving = screen.findByType(PromptEditorHeader).props.menuActions.find((item: { id: string }) => item.id === operation).onSelect();
            } else {
                screen.changeTextByTestId('promptDoc.title', 'Reviewed draft');
            }
        });
        if (operation === 'create' || operation === 'update') act(() => {
            const header = screen.findByType(PromptEditorHeader);
            expect(header.props.saveDisabled).toBe(false);
            saving = header.props.onSave();
        });
        await confirmation.waitUntilPresented();
        expect(fixture.boundary.list().filter(row => storedKind(row.header) === 'approval_request.v1')).toHaveLength(0);
        expect(fixture.boundary.list().filter(row => storedKind(row.header) === 'prompt_doc.v2'))
            .toHaveLength(operation === 'create' ? 0 : 1);
        if (operation !== 'create') expect(decodePlainArtifactStoredContent(fixture.boundary.read('owned')!.header)).toMatchObject({ title: 'Owned' });
        expect(catalog.requests).toHaveLength(0);
        expect(promptLibrarySettingsRouterReplaceSpy).not.toHaveBeenCalled();
        expect(promptLibrarySettingsRouterPushSpy).not.toHaveBeenCalled();
        if (operation === 'create') expect(screen.findByTestId('promptDoc.title')?.props.editable).toBe(false);
        if (operation === 'update') await act(async () => { screen.changeTextByTestId('promptDoc.title', 'Later local draft'); });
        await confirmation.answer(true);
        await act(async () => { await saving; });
        await vi.waitFor(() => {
            const documents = fixture!.boundary.list().filter(row => storedKind(row.header) === 'prompt_doc.v2');
            expect(documents).toHaveLength(operation === 'delete' ? 0 : operation === 'duplicate' ? 2 : 1);
            if (operation === 'update') expect(decodePlainArtifactStoredContent(fixture!.boundary.read('owned')!.header)).toMatchObject({ title: 'Reviewed draft' });
            else expect(operation === 'duplicate' ? promptLibrarySettingsRouterPushSpy : promptLibrarySettingsRouterReplaceSpy).toHaveBeenCalled();
        });
        expect(screen.findByTestId('promptDoc.title')?.props.value).toBe(operation === 'update' ? 'Later local draft'
            : operation === 'duplicate' || operation === 'delete' ? 'Owned' : 'Reviewed draft');
    });

    it.each(['create', 'update'] as const)('keeps the %s draft when its UI Action is disabled', async operation => {
        const catalog = createPromptLibraryCatalogBoundary();
        fixture = await createPlainArtifactHomeFixture('https://prompt-doc-editor-admission.test', { handleRequest: async (path, init) => {
            if (path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: {
                markdownDefaultEditMode: 'raw',
                actionsSettingsV1: { v: 1, actions: { [`prompt_doc.${operation}`]: { disabledSurfaces: ['ui'] } } },
            } } });
            return catalog.handle(path, init);
        } });
        await fixture.hydrateAccountSettings();
        if (operation === 'update') await seedDocument('owned', 'Owned', null, []);
        const screen = await renderScreen(<PromptDocEditorScreen artifactId={operation === 'update' ? 'owned' : null} />);
        await vi.waitFor(() => expect(screen.findByTestId('promptDoc.tags')?.props.editable).toBe(true));
        await act(async () => { screen.changeTextByTestId('promptDoc.title', 'Kept draft'); });
        await screen.pressByTestIdAsync('promptDoc.save');
        expect(screen.findByTestId('promptDoc.title')?.props.value).toBe('Kept draft');
        expect(fixture.boundary.list()).toHaveLength(operation === 'update' ? 1 : 0);
        if (operation === 'update') expect(decodePlainArtifactStoredContent(fixture.boundary.read('owned')!.header)).toMatchObject({ title: 'Owned' });
        expect(promptLibrarySettingsRouterReplaceSpy).not.toHaveBeenCalled();
    });

    it('opens an acknowledged new document when its personal placement loses CAS', async () => {
        const catalog = createPromptLibraryCatalogBoundary({ mutationOutcome: 'conflict', revision: 4 });
        fixture = await createPlainArtifactHomeFixture('https://prompt-doc-editor-create-receipt.test', { handleRequest: catalog.handle });
        const screen = await renderScreen(<PromptDocEditorScreen artifactId={null} />);
        await vi.waitFor(() => expect(screen.findByTestId('promptDoc.tags')?.props.editable).toBe(true));
        await act(async () => {
            screen.changeTextByTestId('promptDoc.title', 'Acknowledged prompt');
            screen.changeTextByTestId('promptDoc.tags', 'personal');
            screen.findAllByType('TextInput').find(node => node.props.multiline === true)?.props.onChangeText('Created content');
        });
        await vi.waitFor(() => expect(screen.findByTestId('promptDoc.save')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('promptDoc.save');
        await vi.waitFor(() => expect(catalog.requests).toHaveLength(1));
        const committed = fixture.boundary.list()[0];
        expect(committed).toBeDefined();
        expect(JSON.parse(fixture.boundary.readPlainBody(committed!.id)!)).toMatchObject({ markdown: 'Created content' });
        const folders = catalog.read('folders');
        if (folders.key !== 'folders') throw new Error('Wrong catalog');
        expect(folders.value.artifactHeadersById?.[committed!.id]).toBeUndefined();
        await vi.waitFor(() => expect(promptLibrarySettingsRouterReplaceSpy).toHaveBeenCalledWith(
            promptCollectionItemHref('doc', committed!.id, { serverId: fixture!.home.id }),
        ));
        expect(fixture.boundary.list()).toHaveLength(1);
    });

    it('retains the acknowledged content revision when personal placement fails before a later deliberate edit', async () => {
        const catalog = createPromptLibraryCatalogBoundary({ mutationOutcome: 'conflict', revision: 4,
            records: [{ key: 'folders', value: { v: 1, folders: [{ id: 'legacy', name: 'Legacy' }] } }],
        });
        fixture = await createPlainArtifactHomeFixture('https://prompt-doc-editor-update-receipt.test', { handleRequest: catalog.handle });
        await seedDocument('owned', 'Owned', 'legacy', ['private']);
        const screen = await renderScreen(<PromptDocEditorScreen artifactId="owned" />);
        await vi.waitFor(() => expect(screen.findByTestId('promptDoc.title')?.props.value).toBe('Owned'));
        await vi.waitFor(() => expect(screen.findByTestId('promptDoc.tags')?.props.editable).toBe(true));
        await act(async () => {
            screen.changeTextByTestId('promptDoc.title', 'First content ACK');
            screen.changeTextByTestId('promptDoc.tags', 'Uncommitted personal tags');
        });
        await screen.pressByTestIdAsync('promptDoc.save');
        await vi.waitFor(() => expect(catalog.requests).toHaveLength(1));
        expect(fixture.boundary.read('owned')).toMatchObject({ headerVersion: 2, bodyVersion: 2 });
        await flushHookEffects();
        expect(screen.findByTestId('promptDoc.tags')?.props.value).toBe('Uncommitted personal tags');
        expect(screen.findByTestId('promptDoc.save')?.props.disabled).toBe(false);
        await act(async () => { screen.changeTextByTestId('promptDoc.title', 'Second deliberate edit'); });
        await vi.waitFor(() => expect(screen.findByTestId('promptDoc.save')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('promptDoc.save');
        await vi.waitFor(() => expect(decodePlainArtifactStoredContent(fixture!.boundary.read('owned')!.header)).toMatchObject({
            title: 'Second deliberate edit', folderId: 'legacy', tags: ['private'],
        }));
        expect(fixture.boundary.read('owned')).toMatchObject({ headerVersion: 3, bodyVersion: 3 });
        const folders = catalog.read('folders');
        if (folders.key !== 'folders') throw new Error('Wrong catalog');
        expect(folders.value.artifactHeadersById?.owned).toBeUndefined();
    });

    it('keeps content but does not admit legacy organization while its catalog is unavailable', async () => {
        const catalog = createPromptLibraryCatalogBoundary();
        fixture = await createPlainArtifactHomeFixture('https://prompt-doc-editor-unavailable.test', {
            handleRequest: async (path, init) => path.startsWith('/v1/account/entity-rows/prompt-library')
                ? Response.json({ error: 'forbidden' }, { status: 403 }) : catalog.handle(path, init),
        });
        await seedDocument('owned', 'Owned', 'legacy', ['private']);
        storage.setState({ isDataReady: true, artifacts: { owned: { id: 'owned', title: 'Owned',
            header: { title: 'Owned', kind: 'prompt_doc.v2', folderId: 'legacy', tags: ['private'] }, access: 'owner',
            body: JSON.stringify({ v: 1, markdown: 'Visible content', createdAtMs: 1, updatedAtMs: 1 }),
            isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } } });
        const screen = await renderScreen(<PromptDocEditorScreen artifactId="owned" />);
        await vi.waitFor(() => expect(screen.findByTestId('promptDoc.title')?.props.value).toBe('Owned'));
        expect(screen.findByTestId('promptDoc.tags')?.props.value).toBe('');
        expect(screen.findAllByType('TextInput').find(node => node.props.multiline === true)?.props.value).toBe('Visible content');
        await act(async () => { screen.changeTextByTestId('promptDoc.title', 'Edited'); });
        await screen.pressByTestIdAsync('promptDoc.save');
        await vi.waitFor(() => expect(decodePlainArtifactStoredContent(fixture!.boundary.read('owned')!.header)).toMatchObject({
            title: 'Edited', folderId: 'legacy', tags: ['private'],
        }));
        expect(fixture.requests.some(request => request.path.startsWith('/v1/account/entity-rows/prompt-library') && request.method !== 'GET')).toBe(false);
    });
    it.each([true, false])('shows personal fields, never the received owner placement (override=%s)', async override => {
        const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'folders', value: { v: 1,
            folders: [{ id: 'mine', name: 'Personal' }, { id: 'owner', name: 'Owner' }],
            ...(override ? { artifactHeadersById: { received: { folderId: 'mine', tags: ['personal'] } } } : {}),
        } }] });
        fixture = await createPlainArtifactHomeFixture('https://prompt-doc-editor-organization.test', { handleRequest: async (path, init) => {
            const response = await catalog.handle(path, init);
            if (response) return response;
            if (path === '/v1/artifacts/received' && (init?.method ?? 'GET') === 'GET') {
                const row = fixture?.boundary.read('received');
                if (row) return Response.json({ ...row, access: 'view', ownerAccountId: 'foreign-account' });
            }
            if (new URL(path, 'https://prompt-doc-editor-organization.test').pathname === '/v1/artifacts' && (init?.method ?? 'GET') === 'GET') {
                const inventory = await fixture?.boundary.handle(path, init);
                if (inventory) {
                    const rows = await inventory.json();
                    return Response.json(rows.map((row: { id: string }) => row.id === 'received'
                        ? { ...row, access: 'view', ownerAccountId: 'foreign-account' } : row));
                }
            }
            return null;
        } });
        await seedDocument('received', 'Received', 'owner', ['foreign']);
        storage.setState({ isDataReady: true, artifacts: { received: { id: 'received', title: 'Received',
            header: { title: 'Received', kind: 'prompt_doc.v2', folderId: 'owner', tags: ['foreign'] }, access: 'view',
            body: JSON.stringify({ v: 1, markdown: 'Visible content', createdAtMs: 1, updatedAtMs: 1 }),
            isDecrypted: true, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } } });
        const screen = await renderScreen(<PromptDocEditorScreen artifactId="received" />);
        await vi.waitFor(() => expect(screen.findAllByType(Item).find(item => item.props.testID === 'promptDoc.folderName')?.props.detail)
            .toBe(override ? 'Personal' : 'promptLibrary.surface.noFolder'));
        expect(screen.findByTestId('promptDoc.tags')?.props.value).toBe(override ? 'personal' : '');
        await vi.waitFor(() => expect(screen.findAllByType('TextInput').find(node => node.props.multiline === true)?.props.value).toBe('Visible content'));
    });
});
