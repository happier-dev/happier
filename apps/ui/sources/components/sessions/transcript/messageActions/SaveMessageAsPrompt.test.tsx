import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryCatalogKeyV1Schema, PromptLibraryRecordV1Schema,
    PromptLibraryRowMutationV1Schema, openPromptLibraryContentV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { PromptDocArtifactHeaderV1Schema, PromptDocBodyV1Schema } from '@happier-dev/protocol/prompts/library/promptDocV2';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@expo/vector-icons/Ionicons', async () => {
    const { Ionicons } = (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock();
    return { default: Ionicons, Ionicons };
});
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { SaveMessagePromptForm } = await import('./SaveMessageAsPrompt');
const { BottomEdgeFootContext, useBottomFooterExtent } = await import('@/modal/components/card/bottomFooterExtent');

beforeEach(async () => { await harness.reset(); });
afterEach(async () => {
    standardCleanup();
    const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    await disconnectActiveServerConnection();
});

let nextHome = 0;
/** What a notice host reads: the reach of the tallest presented bottom action bar. */
const reportedExtent = { current: 0 };
function ExtentProbe() {
    reportedExtent.current = useBottomFooterExtent();
    return null;
}

async function mount(actionsSettingsV1?: ReturnType<typeof ActionsSettingsV1Schema.parse>, sheetFootPx: number | null = null) {
    // Each synthetic backend starts at revision 4. Give it a fresh Home rather than
    // rolling an already observed Account's catalog back after a previous test saved revision 5.
    const serverId = await harness.addHome({ name: 'Prompt Home', serverUrl: `https://prompt-save-${++nextHome}.test`, accountId: 'prompt-owner' });
    const catalog = createPromptLibraryCatalogBoundary({ revision: 4, settingsVersion: 1 });
    harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    harness.answer(serverId, 'GET /v2/account/settings', { body: {
        content: { t: 'plain', v: actionsSettingsV1 ? { actionsSettingsV1 } : {} }, version: 1,
    } });
    for (const path of [PROMPT_LIBRARY_ROWS_ROUTE_V1, ...PromptLibraryCatalogKeyV1Schema.options.map(key => `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/${key}`)]) {
        harness.answer(serverId, path, { select: async input => {
            const response = await catalog.handle(path, input === null ? undefined
                : { method: 'POST', body: JSON.stringify(input) });
            return response ? { status: response.status, body: await response.json() } : undefined;
        } });
    }
    await harness.selectHomes([serverId]);
    const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await switchConnectionToActiveServer();
    const scope = { serverId, accountId: 'prompt-owner' };
    act(() => storage.setState({ settingsScope: scope, profileScope: scope, settingsVersion: 1 }));
    const saved: string[] = [];
    let closed = false;
    const screen = await renderScreen(<BottomEdgeFootContext.Provider value={sheetFootPx}>
        <ExtentProbe />
        <SaveMessagePromptForm messageId="u1" serverId={serverId}
            text={'  First line  \n\nKeep these spaces.  '}
            onClose={() => { closed = true; }} onSaved={(id) => saved.push(id)} />
    </BottomEdgeFootContext.Provider>);
    const { getPromptLibraryCatalogValue } = await import('@/sync/store/settings/promptLibraryCatalogSnapshot');
    await waitForHomeGovernance(() => expect(getPromptLibraryCatalogValue(scope, 'invocations')).toMatchObject({ status: 'ready', stale: false }));
    return { screen, serverId, saved, catalog, isClosed: () => closed };
}

describe('Save a committed message through the prompt library and Account writer', () => {
    it('keeps Save behind prompt_doc.create admission rather than bypassing the Action with a direct Artifact write', async () => {
        const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1,
            actions: { 'prompt_doc.create': { disabledSurfaces: ['ui'] } } });
        const { screen, serverId, saved, catalog } = await mount(actionsSettingsV1);
        await screen.pressByTestIdAsync('save-message-prompt-save');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('actionConfirmations.turnedOffUnnamedMessage'));
        expect(saved).toEqual([]);
        expect(harness.artifacts(serverId).list()).toEqual([]);
        expect(catalog.read('invocations').value).toMatchObject({ entries: [] });
    });

    it('keeps the saved document and presents the shortcut Action refusal', async () => {
        const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1,
            actions: { 'prompts.invocation.create': { disabledSurfaces: ['ui'] } } });
        const { screen, serverId, saved } = await mount(actionsSettingsV1);
        await screen.pressByTestIdAsync('save-message-prompt-shortcut-toggle');
        await act(async () => screen.changeTextByTestId('save-message-prompt-shortcut', 'release-notes'));
        await screen.pressByTestIdAsync('save-message-prompt-save');
        await waitForHomeGovernance(() => expect(saved).toHaveLength(1));
        expect(harness.artifacts(serverId).list()).toHaveLength(1);
        const { Modal } = await import('@/modal');
        expect(Modal.alert).toHaveBeenCalledWith('committedMessageActions.savedOpen',
            'actionConfirmations.turnedOffUnnamedMessage');
    });

    it('admits one Save across the name, shortcut and button while the Account boundary is pending', async () => {
        const { screen, serverId, saved, catalog } = await mount();
        await screen.pressByTestIdAsync('save-message-prompt-shortcut-toggle');
        await act(async () => screen.changeTextByTestId('save-message-prompt-shortcut', 'release-notes'));
        const writeStarted = createDeferred<void>();
        const releaseWrite = createDeferred<void>();
        harness.answer(serverId, 'POST /v1/artifacts', { select: async (_input, { init }) => {
            writeStarted.resolve();
            await releaseWrite.promise;
            const response = await harness.artifacts(serverId).handle('/v1/artifacts', init);
            if (!response) throw new Error('Expected the Artifact create boundary');
            return { status: response.status, body: await response.json() };
        } });
        const submitName = screen.findByTestId('save-message-prompt-name')!.props.onSubmitEditing;
        const submitShortcut = screen.findByTestId('save-message-prompt-shortcut')!.props.onSubmitEditing;
        const button = screen.findByTestId('save-message-prompt-save')!;
        const pressSave = button.props.action ?? button.props.onPress;
        const saves: Promise<void>[] = [];
        try {
            await act(async () => {
                saves.push(submitName());
                await Promise.race([writeStarted.promise, saves[0]!.then(() => { throw new Error('Save settled before the Artifact write'); })]);
            });
            expect(screen.findHostByTestId('save-message-prompt-save')?.props.accessibilityState)
                .toMatchObject({ busy: true, disabled: true });
            await act(async () => { saves.push(submitShortcut(), pressSave()); });
            expect(harness.requestsFor('/v1/artifacts').filter(request => request.method === 'POST')).toHaveLength(1);
            expect(harness.artifacts(serverId).list()).toHaveLength(0);
        } finally {
            await act(async () => { releaseWrite.resolve(); await Promise.all(saves); });
        }
        expect(saved).toHaveLength(1);
        expect(harness.artifacts(serverId).list()).toHaveLength(1);
        expect(catalog.read('invocations').value).toMatchObject({ entries: [expect.objectContaining({ token: '/release-notes' })] });
        expect(catalog.requests.filter(request => request.key === 'invocations')).toEqual([{ key: 'invocations', expectedRevision: 4 }]);
        expect(harness.requestsFor('/v2/account/settings').filter(request => request.input !== null)).toEqual([]);
        expect(storage.getState().settingsVersion).toBe(1);
    });

    it('reports its Cancel and Save row to a notice on a phone sheet, and nothing on a popover', async () => {
        const popover = await mount();
        await act(async () => popover.screen.findHostByTestId('save-message-prompt-actions')!.props.onLayout({ nativeEvent: { layout: { height: 36 } } }));
        expect(reportedExtent.current).toBe(0);
        const sheet = await mount(undefined, 46);
        await act(async () => sheet.screen.findHostByTestId('save-message-prompt-actions')!.props.onLayout({ nativeEvent: { layout: { height: 36 } } }));
        // The row, the form's own 16 under it and the sheet's 46 under that.
        expect(reportedExtent.current).toBe(36 + 16 + 46);
    });

    it('does not write on open or Cancel', async () => {
        const { screen, serverId, isClosed, saved, catalog } = await mount();
        expect(screen.findByTestId('save-message-prompt-name')?.props.value).toBe('First line');
        expect(screen.findByTestId('save-message-prompt-shortcut')).toBeNull();
        await screen.pressByTestIdAsync('save-message-prompt-cancel');
        expect(isClosed()).toBe(true);
        expect(saved).toEqual([]);
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
        expect(catalog.read('invocations').value).toMatchObject({ entries: [] });
        expect(catalog.requests).toEqual([]);
    });

    it('creates one favourite with verbatim text and an optional validated shortcut', async () => {
        const { screen, serverId, saved, catalog } = await mount();
        await screen.pressByTestIdAsync('save-message-prompt-shortcut-toggle');
        await act(async () => screen.changeTextByTestId('save-message-prompt-shortcut', 'release-notes'));
        await screen.pressByTestIdAsync('save-message-prompt-save');
        expect(saved).toHaveLength(1);
        const artifact = storage.getState().artifacts[saved[0]];
        expect(artifact.header).toMatchObject({ kind: 'prompt_doc.v2', title: 'First line', favorite: true });
        if (typeof artifact.body !== 'string') throw new Error('Expected the saved prompt body to be text');
        expect(PromptDocArtifactHeaderV1Schema.parse(artifact.header)).toMatchObject({ favorite: true });
        expect(PromptDocBodyV1Schema.parse(JSON.parse(artifact.body)).markdown).toBe('  First line  \n\nKeep these spaces.  ');
        // Use the actual Action producer's HTTP bytes, then the strict catalog and stored reader.
        const write = harness.requestsFor(`${PROMPT_LIBRARY_ROWS_ROUTE_V1}/invocations`).find(request => request.input !== null);
        expect(write).toBeDefined();
        const mutation = PromptLibraryRowMutationV1Schema.parse(write!.input);
        if (mutation.content?.t !== 'plain') throw new Error('Expected a plain prompt catalog write');
        expect(PromptLibraryRecordV1Schema.parse(mutation.content.v)).toEqual(catalog.read('invocations'));
        expect(openPromptLibraryContentV1({ key: 'invocations', mode: 'plain', material: null, content: mutation.content }))
            .toEqual({ status: 'opened', record: catalog.read('invocations') });
        expect(PromptLibraryRowMutationV1Schema.safeParse({ ...mutation, artifactId: saved[0] }).success).toBe(false);
        expect(PromptLibraryRecordV1Schema.safeParse({ ...mutation.content.v, artifactId: saved[0] }).success).toBe(false);
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
        const listed = await createDefaultActionExecutor().execute('prompts.library.list', { query: 'First line' },
            { surface: 'ui', serverId, expectedAccountId: 'prompt-owner' });
        expect(listed).toMatchObject({ ok: true, result: { coverage: 'complete', items: [
            { artifactId: saved[0], title: 'First line', favorite: true },
        ] } });
        if (!listed.ok) throw new Error('Saved prompt was not admitted to the Library');
        expect(getActionSpec('prompts.library.list').outputSchema!.parse(listed.result)).toEqual(listed.result);
        expect(catalog.read('invocations').value).toMatchObject({ entries: [
            expect.objectContaining({ token: '/release-notes', target: { kind: 'doc', artifactId: saved[0], serverId }, availableIn: 'global' }),
        ] });
        expect(catalog.requests.filter(request => request.key === 'invocations')).toEqual([{ key: 'invocations', expectedRevision: 4 }]);
        expect(harness.requestsFor('/v2/account/settings').filter(request => request.input !== null)).toEqual([]);
        expect(storage.getState().settingsVersion).toBe(1);
        expect(harness.artifacts(serverId).list()).toHaveLength(1);
    });

    it('refuses a reserved shortcut before creating an artifact', async () => {
        const { screen, serverId, saved, catalog } = await mount();
        await screen.pressByTestIdAsync('save-message-prompt-shortcut-toggle');
        await act(async () => screen.changeTextByTestId('save-message-prompt-shortcut', '/clear'));
        // The field's leading adornment owns the slash, so a typed one is not doubled ("//clear").
        expect(screen.findByTestId('save-message-prompt-shortcut')!.props.value).toBe('clear');
        await screen.pressByTestIdAsync('save-message-prompt-save');
        expect(saved).toEqual([]);
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
        expect(catalog.requests).toEqual([]);
        expect(screen.getTextContent()).toContain('promptLibrary.templateTokenReserved');
    });

    it('saves with favourite off and no shortcut without writing invocations', async () => {
        const { screen, serverId, saved, catalog } = await mount();
        await screen.pressByTestIdAsync('save-message-prompt-favorite');
        await screen.pressByTestIdAsync('save-message-prompt-save');
        expect(saved).toHaveLength(1);
        expect(storage.getState().artifacts[saved[0]].header).toMatchObject({ favorite: false });
        expect(catalog.read('invocations').value).toMatchObject({ entries: [] });
        expect(catalog.requests.filter(request => request.key === 'invocations')).toEqual([]);
    });

    it('does not write into a newly selected Account from an old form', async () => {
        const { screen, serverId, saved } = await mount();
        const other = await harness.addHome({ name: 'Other Home', serverUrl: 'https://prompt-other.test', accountId: 'other-owner' });
        await harness.selectHomes([other]);
        const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        await act(async () => { await switchConnectionToActiveServer(); });
        await screen.pressByTestIdAsync('save-message-prompt-save');
        expect(saved).toEqual([]);
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
        expect(harness.artifacts(other).list()).toHaveLength(0);
        expect(screen.getTextContent()).toContain('committedMessageActions.wrongAccount');
    });
});
