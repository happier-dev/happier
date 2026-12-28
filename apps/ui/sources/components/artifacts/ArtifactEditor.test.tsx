import * as React from 'react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeTextTestInstance, createDeferred, renderScreen } from '@/dev/testkit';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createHomeGovernanceHarness, createAccountTokenForTests, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { Modal, ModalProvider } from '@/modal';
import { runGuardedNavigation, runGuardedTabNavigation } from '@/utils/navigation/runGuardedNavigation';
import type { TextEditorHandle, CodeEditorProps } from '@/components/ui/code/editor/codeEditorTypes';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { getStorage } = await import('@/sync/domains/state/storage');

const navigation = vi.hoisted(() => ({ canGoBack: true, back: vi.fn(), replace: vi.fn(), push: vi.fn(),
    pathname: '/', params: {} as Record<string, string> }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => navigation.pathname, params: () => navigation.params,
        router: { canGoBack: () => navigation.canGoBack,
        back: navigation.back, replace: navigation.replace, push: navigation.push } }).module;
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    // These save intents accept canonical Action confirmation; navigation discard choices below stay explicit.
    return createModalModuleMock({ confirmResult: true, renderCustomModals: true }).module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});
// The platform editor surface (Monaco on web, a CodeMirror WebView on native) is the boundary: a host node
// with the same value/onChange contract, so the editor's own draft, save and refusal logic stays real.
const editorBoundary = vi.hoisted(() => ({ pendingValue: null as string | null, rejectFlush: false, ready: false, focused: false }));
vi.mock('@/components/ui/code/editor/CodeEditor', async () => {
    const React = await import('react');
    return {
        CodeEditor: React.forwardRef<TextEditorHandle, CodeEditorProps>((props, ref) => {
            const value = React.useRef(props.value);
            const seed = React.useRef({ value: props.value, resetKey: props.resetKey });
            if (seed.current.value !== props.value || seed.current.resetKey !== props.resetKey) {
                value.current = props.value;
                seed.current = { value: props.value, resetKey: props.resetKey };
            }
            const latestProps = React.useRef(props);
            latestProps.current = props;
            // Real platform engines retain their handle across ordinary renders.
            React.useImperativeHandle(ref, () => ({
                focus: () => { if (editorBoundary.ready) editorBoundary.focused = true; },
                getValue: () => editorBoundary.pendingValue ?? value.current,
                replaceDocumentIfCurrent: async edit => {
                    if (latestProps.current.readOnly) return { ok: false, code: 'unavailable' };
                    if (editorBoundary.rejectFlush) throw new Error('snapshot_unconfirmed');
                    if (editorBoundary.pendingValue !== null) {
                        value.current = editorBoundary.pendingValue;
                        editorBoundary.pendingValue = null;
                        latestProps.current.onChange(value.current);
                    }
                    const before = value.current;
                    if (before !== edit.expectedText) return { ok: false, code: 'version_mismatch' };
                    if (before !== edit.replacement) {
                        value.current = edit.replacement;
                        latestProps.current.onChange(value.current);
                    }
                    return { ok: true, before, after: value.current };
                },
                runCommand: command => {
                    if (typeof command === 'object' && 'replaceDocument' in command) {
                        value.current = command.replaceDocument;
                        latestProps.current.onChange(value.current);
                    } else if (command === 'undo') {
                        const previous = latestProps.current.history?.undo(value.current);
                        if (previous != null) {
                            value.current = previous;
                            latestProps.current.onChange(previous, { history: 'undo' });
                        }
                    }
                },
                flushPendingChange: async () => {
                    if (editorBoundary.rejectFlush) throw new Error('snapshot_unconfirmed');
                    if (editorBoundary.pendingValue === null) return;
                    value.current = editorBoundary.pendingValue;
                    editorBoundary.pendingValue = null;
                    latestProps.current.onChange(value.current);
                },
            }), []);
            return React.createElement('CodeEditor', { testID: props.testID, value: props.value, language: props.language, onReady: props.onReady, onChangeText: (next: string) => {
                // Every platform engine drops typing while it is read-only.
                if (props.readOnly) return;
                value.current = next;
                props.onChange(next);
            } });
        }),
    };
});

// The Markdown field reaches Sync at import. Load it after installing the transport
// boundaries, before the mounted editor journeys begin.
await loadSyncSingletonForTests();
const { ArtifactEditor } = await import('./ArtifactEditor');

describe('ArtifactEditor', () => {
    const initialState = getStorage().getState();
    let disposeHome: Awaited<ReturnType<typeof installRealActionExecutorModuleLoader>> | undefined;
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    afterEach(async () => {
        Modal.hideAll();
        await connection?.dispose();
        connection = undefined;
        await disposeHome?.();
        disposeHome = undefined;
        await act(async () => { getStorage().setState(initialState, true); });
        vi.restoreAllMocks();
    });
    async function restoreEditorHome(serverUrl: string,
        configureSocket?: Parameters<typeof restoreServerAccountForTest>[0]['configureSocket']) {
        installHomeGovernanceBoundaries(homes);
        await homes.reset();
        const serverId = await homes.addHome({ name: 'Editor', serverUrl, accountId: 'owner', currentAccount: true });
        homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: { markdownDefaultEditMode: 'raw' } }, version: 1 } });
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        await loadSyncSingletonForTests();
        disposeHome = await installRealActionExecutorModuleLoader();
        connection = await restoreServerAccountForTest({ serverUrl, accountId: 'owner', request: homes.request, configureSocket,
            credentials: { token: createAccountTokenForTests('owner', { currentAccount: true }) } });
        installHomeGovernanceBoundaries(homes);
        // This suite substitutes the raw platform editor boundary below.
        getStorage().setState({ settings: { ...getStorage().getState().settings, markdownDefaultEditMode: 'raw' } });
        return serverId;
    }
    beforeEach(() => {
        navigation.pathname = '/';
        navigation.params = {};
        navigation.canGoBack = true;
        navigation.back.mockClear();
        navigation.replace.mockClear();
        navigation.push.mockClear();
        vi.mocked(Modal.alert).mockClear();
        editorBoundary.pendingValue = null;
        editorBoundary.rejectFlush = false;
        editorBoundary.ready = false;
        editorBoundary.focused = false;
    });

    it('edits the exact unsaved document and uses the Markdown editor history for Undo', async () => {
        await restoreEditorHome('https://artifact-editor-side-chat.test');
        navigation.pathname = '/artifacts/new';
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { createCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        function ReadContext() { reader = useOptionalCurrentUiContextReader(); return null; }
        const screen = await renderMountedCurrentUiContext(<><ReadContext /><ArtifactEditor artifact={null} mode="new" /></>);
        const current = reader as ReturnType<typeof useOptionalCurrentUiContextReader>;
        if (!current) throw new Error('Expected the mounted context reader');
        const record = current.readCurrentRecordRef?.();
        expect(record).toMatchObject({ kind: 'artifact', id: expect.any(String) });
        // What a Side Chat says it sees is the document, not the name of its text field.
        // The reference lets a transcript tell a rename from a move to another document.
        expect(current.readCurrentUiContext(record ?? undefined)?.entity).toMatchObject({ label: 'artifacts.untitled', reference: { draftId: record!.id } });
        const port = createCurrentUiContextVoiceToolPort({ reader: current, invocationSurface: 'agent', readProjection: () => null, readNavigationBinding: () => null });
        const command = (title: string) => {
            const result = current.readCurrentUiContext(record ?? undefined)?.commands.find(item => item.title === title);
            if (!result) throw new Error(`Missing editor command ${title}`);
            return result.id;
        };
        const edit = (expectedText: string, replacement: string) => port.invokeCurrentUiCommand!({
            commandId: command('common.edit'), recordPin: record ?? undefined,
            input: { expectedText, replacement },
        });
        editorBoundary.pendingValue = 'My unsaved draft';
        await act(async () => expect(await edit('', 'Agent text')).toMatchObject({ ok: false, errorCode: 'version_mismatch' }));
        await act(async () => expect(await edit('My unsaved draft', 'My unsaved draft plus a sentence')).toMatchObject({ ok: true }));
        expect(screen.findHostByTestId('artifact-editor:body:source')?.props.value).toBe('My unsaved draft plus a sentence');
        await act(async () => expect(await port.invokeCurrentUiCommand!({
            commandId: command('common.undo'), recordPin: record ?? undefined,
        })).toMatchObject({ ok: true }));
        expect(screen.findHostByTestId('artifact-editor:body:source')?.props.value).toBe('My unsaved draft');
        await act(async () => expect(await edit('My unsaved draft', 'Agent revision')).toMatchObject({ ok: true }));
        editorBoundary.pendingValue = 'My newer draft';
        await act(async () => expect(await port.invokeCurrentUiCommand!({
            commandId: command('common.undo'), recordPin: record ?? undefined,
        })).toMatchObject({ ok: false, errorCode: 'version_mismatch' }));
        expect(screen.findHostByTestId('artifact-editor:body:source')?.props.value).toBe('My newer draft');
        await screen.unmount();
    });

    it('lets the agent read the unsaved text it was never given, change it, and keeps what the person types next', async () => {
        await restoreEditorHome('https://artifact-editor-agent-reads.test');
        navigation.pathname = '/artifacts/new';
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { createCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        function ReadContext() { reader = useOptionalCurrentUiContextReader(); return null; }
        const screen = await renderMountedCurrentUiContext(<><ReadContext /><ArtifactEditor artifact={null} mode="new" /></>);
        const current = reader as ReturnType<typeof useOptionalCurrentUiContextReader>;
        if (!current) throw new Error('Expected the mounted context reader');
        const port = createCurrentUiContextVoiceToolPort({ reader: current, invocationSurface: 'agent', readProjection: () => null, readNavigationBinding: () => null });
        const typed = `Private note ${crypto.randomUUID()}`;
        await act(async () => { changeTextTestInstance(screen.findHostByTestId('artifact-editor:title'), 'Trip plan'); });
        // The last keystrokes are still on their way out of the editor.
        editorBoundary.pendingValue = typed;
        // From here on the agent works only from what the App tells it.
        const recordPin = current.readCurrentRecordRef?.() ?? undefined;
        const snapshot = current.readCurrentUiContext(recordPin);
        expect(JSON.stringify(snapshot)).not.toContain(typed);
        const invoke = async (title: string, input?: Parameters<NonNullable<typeof port.invokeCurrentUiCommand>>[0]['input']) => {
            const commandId = snapshot?.commands.find(item => item.title === title)?.id;
            if (!commandId) throw new Error(`The page offers no ${title}`);
            let outcome: Awaited<ReturnType<NonNullable<typeof port.invokeCurrentUiCommand>>> | undefined;
            await act(async () => { outcome = await port.invokeCurrentUiCommand!({ commandId, recordPin, ...(input === undefined ? {} : { input }) }); });
            return outcome;
        };
        const read = await invoke('sideChat.agentEdit.readDraft');
        expect(read).toMatchObject({ ok: true, result: { title: 'Trip plan', text: typed } });
        const draft = read?.ok ? read.result : null;
        if (typeof draft !== 'object' || draft === null || !('text' in draft)) throw new Error('Expected the draft text');
        const { text } = draft;
        if (typeof text !== 'string') throw new Error('Expected the draft text');
        expect(await invoke('common.edit', { expectedText: text, replacement: `${text}\nAgent line` })).toMatchObject({ ok: true });
        expect(screen.findHostByTestId('artifact-editor:body:source')?.props.value).toBe(`${typed}\nAgent line`);
        editorBoundary.pendingValue = `${typed}\nAgent line\nMine`;
        expect(await invoke('common.undo')).toMatchObject({ ok: false, errorCode: 'version_mismatch' });
        expect(screen.findHostByTestId('artifact-editor:body:source')?.props.value).toBe(`${typed}\nAgent line\nMine`);
        await screen.unmount();
    });

    it('lists the Side Chat in the saved document’s record history after reopening', async () => {
        const serverId = await restoreEditorHome('https://artifact-editor-side-chat-save.test');
        const persisted = homes.artifacts(serverId);
        const scope = { serverId, accountId: 'owner' };
        const { SESSION_RECORD_HISTORY_PATH_V1, SessionRecordHistoryRequestV1Schema } =
            await import('@happier-dev/protocol/sessions/listing/recordHistory');
        const { loadRecordSessionHistory } = await import('@/sync/domains/session/listing/recordHistory');
        const { SideChatDraft } = await import('@/components/sessions/sideChat/SideChatDraft');
        const { NewSessionEmbeddedHostProvider } = await import('@/components/sessions/new/navigation/newSessionHost');
        navigation.pathname = '/artifacts/new';
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { createSideChatPresentation } = await import('@/components/sessions/sideChat/sideChatPresentation');
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        function ReadContext() { reader = useOptionalCurrentUiContextReader(); return null; }
        const presentation = createSideChatPresentation(serverId, true);
        const chat = { serverId, sessionId: 'side-chat-a' };
        const screen = await renderMountedCurrentUiContext(<>
            <ReadContext /><ArtifactEditor artifact={null} mode="new" />
        </>);
        const draft = (reader as ReturnType<typeof useOptionalCurrentUiContextReader>)?.readCurrentRecordRef?.() ?? undefined;
        expect(draft).toMatchObject({ kind: 'artifact' });
        const composer = await renderMountedCurrentUiContext(<SideChatDraft scope={scope}
            recordPin={draft} onCreated={address => { presentation.open(address, draft); }}
            onComposerAgentChange={() => {}} withdrawn={false} />);
        const host = composer.findByType(NewSessionEmbeddedHostProvider).props.host;
        // The Home indexes the association sent at Session birth, independently of later routing metadata.
        const associationKey = await host.resolveRecordAssociationKey?.(scope, new AbortController().signal);
        const sessionRow = { sessionId: chat.sessionId, createdAt: 123 };
        homes.answer(serverId, `POST ${SESSION_RECORD_HISTORY_PATH_V1}`, { select: input => ({
            body: {
                sessions: SessionRecordHistoryRequestV1Schema.parse(input).associationKey === associationKey ? [sessionRow] : [],
                nextCursor: null,
            },
        }) });
        await act(async () => host.onHandedOff({ pathname: '/session/[id]', params: { id: chat.sessionId, serverId } }));
        await composer.unmount();
        await act(async () => { changeTextTestInstance(screen.findHostByTestId('artifact-editor:body:source'), 'Talked about'); });
        await screen.pressByTestIdAsync('artifact-editor:save');
        const stored = persisted.list()[0];
        expect(stored).toBeDefined();
        expect(presentation.read()).toEqual([expect.objectContaining({ address: chat, recordRef: { kind: 'artifact', id: stored!.id } })]);
        await screen.unmount();
        const savedRecord = { kind: 'artifact', id: stored!.id };
        await expect(loadRecordSessionHistory({ scope, record: savedRecord })).resolves.toEqual({
            sessions: [{ ...sessionRow, serverId }], nextCursor: null,
        });
    });

    it.each(['while the Machine starts', 'before Send'])('reads the saved document when first Save happens %s', async timing => {
        const serverUrl = 'https://artifact-editor-side-chat-start.test';
        const { configureConnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const serverId = await restoreEditorHome(serverUrl, socket => {
            configureConnectedServerSocketBoundary(socket);
            socket.id = 'artifact-side-chat-window';
        });
        const scope = { serverId, accountId: 'owner' };
        const target = { serverId, sessionId: 'artifact-side-chat-start' };
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { createSessionMetadataHttpBoundary } = await import('@/dev/testkit/harness/sessionMetadataHttpBoundary');
        const { CURRENT_UI_CONTEXT_READ_ACTION_ID, CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID } =
            await import('@happier-dev/protocol/actions/actionIds');
        const { executeCurrentUiContextAction } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { SideChatHost } = await import('@/components/sessions/sideChat/SideChatHost');
        const { useSideChat } = await import('@/components/sessions/sideChat/SideChatProvider');
        const { NewSessionEmbeddedHostProvider } = await import('@/components/sessions/new/navigation/newSessionHost');
        const { readSessionOwnerMetadataView } = await import('@/sync/domains/session/readSessionOwnerMetadataView');
        const { sync } = await import('@/sync/sync');
        const { t } = await import('@/text');
        const current = { reader: null as ReturnType<typeof useOptionalCurrentUiContextReader>,
            sideChat: null as ReturnType<typeof useSideChat> };
        function ReadContext() {
            current.reader = useOptionalCurrentUiContextReader();
            current.sideChat = useSideChat();
            return null;
        }
        const tree = (artifact?: DecryptedArtifact) => <SideChatHost enabled>
            <ReadContext />
            <ArtifactEditor key={artifact?.id ?? 'new'} artifact={artifact ?? null} mode={artifact ? 'edit' : 'new'} />
        </SideChatHost>;
        navigation.pathname = '/artifacts/new';
        const screen = await renderMountedCurrentUiContext(tree());
        try {
            const draft = current.reader?.readCurrentRecordRef?.();
            if (!draft || !current.sideChat) throw new Error('Missing document or Side Chat');
            await act(async () => { expect(current.sideChat?.openDraft(scope, { params: {}, recordRef: draft })).toBe(true); });
            const readComposerHost = () => screen.findByType(NewSessionEmbeddedHostProvider).props.host as
                React.ComponentProps<typeof NewSessionEmbeddedHostProvider>['host'];

            // The Machine receives an immutable New Session request at Send.
            const machine = createDeferred<void>();
            const start = () => {
                const host = readComposerHost();
                const sentRoute = host.sideChatUiRouteV1;
                return machine.promise.then(async () => {
                    const base = createSessionFixture({ id: target.sessionId, serverId });
                    const born = { ...base, metadata: { ...base.metadata!, sideChatUiRouteV1: sentRoute } };
                    const sessionHttp = createSessionMetadataHttpBoundary(() => ({ [born.id]: born }));
                    const endpoint = `/v2/sessions/${target.sessionId}`;
                    for (const method of ['GET', 'PATCH'] as const) {
                        homes.answer(serverId, `${method} ${endpoint}`, { select: async input => {
                            const response = sessionHttp.handle(new URL(endpoint, serverUrl), {
                                method, ...(method === 'PATCH' ? { body: JSON.stringify(input) } : {}),
                            });
                            if (!response) throw new Error('Missing Session metadata fixture');
                            return { status: response.status, body: await response.json() };
                        } });
                    }
                    homes.answer(serverId, `GET /v1/sessions/${target.sessionId}/messages`, { body: { messages: [], hasMore: false } });
                    expect((await sync.ensureSessionVisibleForMessageRoute(target.sessionId, { serverId })).kind).toBe('available');
                    await host.onHandedOff({ pathname: '/session/[id]', params: { id: target.sessionId, serverId } });
                });
            };
            const delayedStart = timing === 'while the Machine starts' ? start() : null;
            await act(async () => {
                changeTextTestInstance(screen.findHostByTestId('artifact-editor:title'), 'Saved trip plan');
                changeTextTestInstance(screen.findHostByTestId('artifact-editor:body:source'), 'Text saved while the computer starts.');
            });
            await screen.pressByTestIdAsync('artifact-editor:save');
            const saved = await sync.fetchArtifactWithBody(draft.id, { fresh: true });
            if (!saved) throw new Error('Expected the saved document');
            navigation.pathname = `/artifacts/edit/${saved.id}`;
            await screen.update(tree(saved));
            const launch = delayedStart ?? start();
            await act(async () => { machine.resolve(); await launch; });

            const refreshed = await sync.ensureSessionVisibleForMessageRoute(target.sessionId, { serverId, forceRefresh: true });
            expect(refreshed.kind).toBe('available');
            const session = getStorage().getState().sessions[target.sessionId];
            if (!session) throw new Error('Missing created Session');
            const sideChatUiRouteV1 = readSessionOwnerMetadataView(session)?.sideChatUiRouteV1;
            expect(sideChatUiRouteV1).toEqual({ rendererId: 'artifact-side-chat-window', recordPin: { kind: 'artifact', id: saved.id } });
            const context = { surface: 'agent', authority: 'account_automation', serverId, runtimeAccountId: scope.accountId,
                sideChatUiRouteV1 } as const;
            const read = await executeCurrentUiContextAction({ actionId: CURRENT_UI_CONTEXT_READ_ACTION_ID, input: {}, context });
            expect(read).toMatchObject({ ok: true, result: { entity: { reference: { artifactId: saved.id } } } });
            const result = read.ok ? read.result as { commands: readonly { title: string; id: string }[] } : null;
            const commandId = result?.commands.find(command => command.title === t('sideChat.agentEdit.readDraft'))?.id;
            if (!commandId) throw new Error('Missing the saved document read command');
            await expect(executeCurrentUiContextAction({ actionId: CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID,
                input: { commandId }, context })).resolves.toMatchObject({ ok: true,
                result: { value: { title: 'Saved trip plan', text: 'Text saved while the computer starts.' } } });
            const other = { ...saved, id: 'unrelated-artifact' };
            navigation.pathname = `/artifacts/edit/${other.id}`;
            await screen.update(tree(other));
            await expect(executeCurrentUiContextAction({ actionId: CURRENT_UI_CONTEXT_READ_ACTION_ID, input: {}, context }))
                .resolves.toMatchObject({ ok: false, errorCode: 'client_not_available' });
        } finally {
            await screen.unmount();
        }
    });

    it('keeps an agent edit\'s Redo after a refusal and takes Undo away while it waits for approval', async () => {
        await restoreEditorHome('https://artifact-editor-agent-edit-outcomes.test');
        navigation.pathname = '/artifacts/new';
        const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { SideChatAgentEditStrip } = await import('@/components/sessions/sideChat/SideChatAgentEditStrip');
        const notices = await import('@/components/sessions/presentation/presentationNotices');
        const { t } = await import('@/text');
        const undo = vi.fn(async (): Promise<'done' | 'approvalRequested'> => 'done');
        const redo = vi.fn(async (): Promise<'done' | 'unavailable'> => 'unavailable');
        const enrichment = { recordRef: { kind: 'artifact', id: 'mounted-draft' }, agentEdit: {
            sessionId: 'side-chat-a', state: 'applied' as const, title: '3 layers changed', undo, redo } };
        function Publisher() { usePublishCurrentUiContext(enrichment); return null; }
        const screen = await renderMountedCurrentUiContext(<><Publisher /><SideChatAgentEditStrip sessionId="side-chat-a" /></>);
        await screen.pressByTestIdAsync('side-chat-agent-edit-undo');
        // The editor has not adopted the Undo yet: Redo says nothing happened and can be pressed again.
        await act(async () => { notices.readPresentationNotice()?.action?.run(); await Promise.resolve(); });
        expect(notices.readPresentationNotice()).toMatchObject({ severity: 'warning',
            message: t('artifacts.browser.proposal.actionFailed'), action: { label: t('sideChat.agentEdit.redo') } });
        redo.mockResolvedValue('done');
        await act(async () => { notices.readPresentationNotice()?.action?.run(); await Promise.resolve(); });
        expect(redo).toHaveBeenCalledTimes(2);

        undo.mockResolvedValue('approvalRequested');
        await screen.pressByTestIdAsync('side-chat-agent-edit-undo');
        expect(screen.getTextContent()).toContain(t('artifacts.browser.proposal.approvalPending'));
        expect(screen.findHostByTestId('side-chat-agent-edit-undo')).toBeNull();
        await screen.unmount();
    });

    it('offers one-click Undo only in the Side Chat whose turn edited the draft, with Redo and a stale refusal', async () => {
        await restoreEditorHome('https://artifact-editor-agent-edit.test');
        navigation.pathname = '/artifacts/new';
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { createCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
        const { SideChatAgentEditStrip } = await import('@/components/sessions/sideChat/SideChatAgentEditStrip');
        const notices = await import('@/components/sessions/presentation/presentationNotices');
        const { t } = await import('@/text');
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        function ReadContext() { reader = useOptionalCurrentUiContextReader(); return null; }
        const screen = await renderMountedCurrentUiContext(<><ReadContext /><ArtifactEditor artifact={null} mode="new" />
            <SideChatAgentEditStrip sessionId="side-chat-a" /></>);
        const current = reader as ReturnType<typeof useOptionalCurrentUiContextReader>;
        if (!current) throw new Error('Expected the mounted context reader');
        const record = current.readCurrentRecordRef?.() ?? undefined;
        const port = createCurrentUiContextVoiceToolPort({ reader: current, invocationSurface: 'agent', readProjection: () => null, readNavigationBinding: () => null });
        const editId = current.readCurrentUiContext(record)?.commands.find(item => item.title === 'common.edit')?.id;
        if (!editId) throw new Error('Missing editor Edit command');
        const edit = (sessionId: string, expectedText: string, replacement: string) => port.invokeCurrentUiCommand!({
            commandId: editId, recordPin: record, input: { expectedText, replacement },
            context: { surface: 'agent', actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } },
        });
        const body = () => screen.findHostByTestId('artifact-editor:body:source')?.props.value;
        editorBoundary.pendingValue = 'Intro\nOld line';
        // Another Session's turn edits the same draft: this Side Chat offers nothing for it.
        await act(async () => expect(await edit('side-chat-b', 'Intro\nOld line', 'Intro\nOther line')).toMatchObject({ ok: true }));
        expect(screen.findHostByTestId('side-chat-agent-edit')).toBeNull();
        await act(async () => expect(await edit('side-chat-a', 'Intro\nOther line', 'Intro\nNew line\nAnd more')).toMatchObject({ ok: true }));
        expect(screen.getTextContent()).toContain(t('sideChat.agentEdit.linesChanged', { count: 2 }));
        // The edit id the agent holds survives its own receipt: the next edit is still accepted.
        expect(current.readCurrentUiContext(record)?.commands.find(item => item.title === 'common.edit')?.id).toBe(editId);

        await screen.pressByTestIdAsync('side-chat-agent-edit-undo');
        expect(body()).toBe('Intro\nOther line');
        expect(screen.findHostByTestId('side-chat-agent-edit-undo')).toBeNull();
        expect(screen.getTextContent()).toContain(t('sideChat.agentEdit.undone'));
        const redo = notices.readPresentationNotice()?.action;
        expect(redo?.label).toBe(t('sideChat.agentEdit.redo'));
        // Typing after Undo makes Redo unsafe: it keeps the person's text and says why.
        editorBoundary.pendingValue = 'Intro\nOther line\nMine';
        await act(async () => { redo?.run(); await Promise.resolve(); });
        expect(body()).toBe('Intro\nOther line\nMine');
        expect(notices.readPresentationNotice()).toMatchObject({ severity: 'warning', message: t('sideChat.agentEdit.changedSince') });
        editorBoundary.pendingValue = 'Intro\nOther line';
        await act(async () => { redo?.run(); await Promise.resolve(); });
        expect(body()).toBe('Intro\nNew line\nAnd more');
        expect(screen.findHostByTestId('side-chat-agent-edit-undo')).not.toBeNull();

        // A later edit from the same Session is undone by the mounted command, leaving the same text.
        // The Redo notice from the first edit must still refuse that different edit.
        await screen.pressByTestIdAsync('side-chat-agent-edit-undo');
        const earlierRedo = notices.readPresentationNotice()?.action;
        expect(earlierRedo?.label).toBe(t('sideChat.agentEdit.redo'));
        await act(async () => expect(await edit('side-chat-a', 'Intro\nOther line', 'Intro\nDifferent edit')).toMatchObject({ ok: true }));
        const undoId = current.readCurrentUiContext(record)?.commands.find(item => item.title === 'common.undo')?.id;
        if (!undoId) throw new Error('Missing editor Undo command');
        await act(async () => {
            await expect(port.invokeCurrentUiCommand!({ commandId: undoId, recordPin: record, input: {},
                context: { surface: 'agent', actionCaller: { kind: 'session', sessionId: 'side-chat-a', starterDepth: 0, turnDepth: 0 } },
            })).resolves.toMatchObject({ ok: true });
        });
        expect(body()).toBe('Intro\nOther line');
        await act(async () => { earlierRedo?.run(); });
        expect(body()).toBe('Intro\nOther line');

        // Undo must also preserve typing since the latest applied edit.
        await act(async () => expect(await edit('side-chat-a', 'Intro\nOther line', 'Intro\nNew line\nAnd more')).toMatchObject({ ok: true }));
        editorBoundary.pendingValue = 'Intro\nNew line\nAnd more\nMy own line';
        await screen.pressByTestIdAsync('side-chat-agent-edit-undo');
        expect(body()).toBe('Intro\nNew line\nAnd more\nMy own line');
        expect(screen.getTextContent()).toContain(t('sideChat.agentEdit.changedSince'));
        notices.retirePresentationNotice();
        await screen.unmount();
    });

    it.each(['new', 'edit'] as const)('takes no typing or agent edit while a save runs, and gives the text back after a refusal (%s)', async mode => {
        const serverId = await restoreEditorHome('https://artifact-editor-held-save.test');
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { createCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
        const header = { kind: 'artifact.legacy' as const, title: 'Opening' };
        const { sync } = await import('@/sync/sync');
        const id = mode === 'edit' ? await sync.createArtifactWithHeader(header, 'Opening body') : null;
        const opening: DecryptedArtifact | null = id === null ? null : { id, title: 'Opening', isDecrypted: true, header, rawHeader: header,
            body: 'Opening body', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            ownerAccountId: 'owner', access: 'owner', storageMode: 'plain' };
        navigation.pathname = id === null ? '/artifacts/new' : `/artifacts/edit/${id}`;
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        function ReadContext() { reader = useOptionalCurrentUiContextReader(); return null; }
        const screen = await renderMountedCurrentUiContext(<><ReadContext /><ArtifactEditor artifact={opening} mode={mode} /></>);
        const current = reader as ReturnType<typeof useOptionalCurrentUiContextReader>;
        if (!current) throw new Error('Expected the mounted context reader');
        const port = createCurrentUiContextVoiceToolPort({ reader: current, invocationSurface: 'agent', readProjection: () => null, readNavigationBinding: () => null });
        const body = () => screen.findHostByTestId('artifact-editor:body:source');
        const title = () => screen.findHostByTestId('artifact-editor:title');
        await act(async () => { changeTextTestInstance(title(), 'Title A'); changeTextTestInstance(body(), 'Text A'); });
        const recordPin = current.readCurrentRecordRef?.() ?? undefined;
        const editId = current.readCurrentUiContext(recordPin)?.commands.find(item => item.title === 'common.edit')?.id;
        if (!editId) throw new Error('Missing editor Edit command');

        const answer = createDeferred<void>();
        const path = id === null ? '/v1/artifacts' : `/v1/artifacts/${id}`;
        homes.answer(serverId, `POST ${path}`, { status: 413, respondAfter: answer.promise,
            body: { error: 'quota_exceeded', budget: 'document', limitBytes: 1, usedBytes: 10 } });
        await act(async () => { screen.pressByTestId('artifact-editor:save'); });
        await vi.waitFor(() => expect(homes.requestsFor(path).some(request => request.method === 'POST')).toBe(true));
        // Anything taken now would be missing from the document that is being saved.
        expect(title()?.props.editable).toBe(false);
        await act(async () => { changeTextTestInstance(body(), 'Text A and B'); });
        expect(body()?.props.value).toBe('Text A');
        await act(async () => expect(await port.invokeCurrentUiCommand!({ commandId: editId, recordPin,
            input: { expectedText: 'Text A', replacement: 'Agent text' } })).toMatchObject({ ok: false, errorCode: 'document_saving' }));
        expect(body()?.props.value).toBe('Text A');

        await act(async () => { answer.resolve(); });
        await vi.waitFor(() => expect(screen.findByTestId('artifact-editor:quota')).not.toBeNull());
        expect(title()?.props).toMatchObject({ value: 'Title A', editable: true });
        await act(async () => { changeTextTestInstance(body(), 'Text A and B'); });
        expect(body()?.props.value).toBe('Text A and B');
        await screen.unmount();
    });

    it('focuses a new document when its engine becomes ready without taking focus back on a later ready event', async () => {
        await restoreEditorHome('https://artifact-editor-focus.test');
        getStorage().setState({ settings: { ...getStorage().getState().settings, markdownDefaultEditMode: 'raw' } });
        const screen = await renderScreen(<ArtifactEditor artifact={null} mode="new" />);
        expect(editorBoundary.focused).toBe(false);
        editorBoundary.ready = true;
        await act(async () => { screen.findHostByTestId('artifact-editor:body:source')!.props.onReady(); });
        expect(editorBoundary.focused).toBe(true);
        editorBoundary.focused = false;
        await act(async () => { screen.findHostByTestId('artifact-editor:body:source')!.props.onReady(); });
        expect(editorBoundary.focused).toBe(false);
        await screen.unmount();
    });

    it('invites writing in an empty Doc and removes the hint as the real body changes', async () => {
        await restoreEditorHome('https://artifact-editor-placeholder.test');
        const screen = await renderScreen(<ArtifactEditor artifact={null} mode="new" />);
        const placeholderId = 'artifact-editor:body:placeholder';
        expect(screen.findByTestId(placeholderId)?.props.accessibilityLabel).toBe('artifacts.untitled');
        expect(screen.getTextContent()).toContain('artifacts.bodyPlaceholder');
        expect(screen.findByTestId('artifact-editor:body:source')?.props.value).toBe('');
        await act(async () => { changeTextTestInstance(screen.findHostByTestId('artifact-editor:body:source'), 'My document'); });
        expect(screen.getTextContent()).not.toContain('artifacts.bodyPlaceholder');
        expect(screen.findByTestId('artifact-editor:body:source')?.props.value).toBe('My document');
        await act(async () => { changeTextTestInstance(screen.findHostByTestId('artifact-editor:body:source'), ''); });
        expect(screen.getTextContent()).toContain('artifacts.bodyPlaceholder');
        await screen.unmount();
    });

    it('publishes a settled unavailable Session title through real route hydration and workspace wiring', async () => {
        const serverId = await restoreEditorHome('https://missing-destination-title.test');
        // A signed-in Home can mount the route and answer its Session read with authoritative absence.
        homes.answer(serverId, 'GET /v2/sessions/missing', { status: 404, body: { error: 'Session not found' } });
        const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(homes.request);
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { WorkspaceProvider } = await import('@/components/appShell/workspace/WorkspaceProvider');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { useDestinationInstanceTitles, resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const { useHydrateSessionForRoute } = await import('@/hooks/session/useHydrateSessionForRoute');
        getStorage().setState({ isDataReady: true,
            settings: { ...getStorage().getState().settings, mobileWorkspaceExperienceV1: 'classic' } });
        navigation.pathname = '/session/missing';
        navigation.params = { id: 'missing', serverId };
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        function Titles(props: Readonly<{ tabId: string; ref: import('@/components/appShell/destinations/compactAppDestinationCatalog').DestinationRef }>) {
            const entries = React.useMemo(() => [{ key: props.tabId, ref: props.ref }], [props.tabId, props.ref]);
            return React.createElement('MissingSessionTitle', { title: useDestinationInstanceTitles(catalog, entries).get(props.tabId) });
        }
        function HydratedRoute() {
            const state = useHydrateSessionForRoute('missing', 'MissingSessionTitle.test', { serverId, hydrateMessages: false });
            return React.createElement('MissingSessionRoute', { state });
        }
        const screen = await renderScreen(
            <InjectedAuthProvider credentials={connection?.credentials ?? null}><WorkspaceProvider enabled catalog={catalog}>{workspace => {
                const tab = workspace.state.tabs[workspace.state.groups[workspace.state.focusedGroupId].activeTabId];
                return <>
                    <Titles tabId={tab.id} ref={tab.target} />
                    <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname="/session/missing" focused visible
                        navigation={workspace.navigationForTab(tab.id)}><HydratedRoute /></DestinationInstanceHost>
                </>;
            }}</WorkspaceProvider></InjectedAuthProvider>
        );
        await vi.waitFor(() => expect(screen.root.findByType('MissingSessionRoute').props.state).toMatchObject({ kind: 'missing', sessionId: 'missing' }));
        expect(screen.root.findByType('MissingSessionTitle').props.title).toBe('errors.sessionDeleted');
        await screen.unmount();
        fetch.mockRestore();
    });

    it('guards the mounted artifact tab and navigation, preserving a cancelled or refused draft and saving before departure', async () => {
        const serverId = await restoreEditorHome('https://artifact-editor-guard.test');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const tabId = 'unsaved-artifact-tab';
        const screen = await renderScreen(<DestinationInstanceHost tabId={tabId}
            ref={{ kind: 'artifacts', params: { workspacePathname: '/artifacts/new' } }} pathname="/artifacts/new" focused visible
            navigation={{ back: navigation.back, replace: navigation.replace, push: navigation.push,
                canGoBack: () => navigation.canGoBack, pushRetainingCurrent: navigation.push }}>
            <ArtifactEditor artifact={null} mode="new" />
        </DestinationInstanceHost>);
        const departed = vi.fn();
        const leave = vi.fn(() => { runGuardedNavigation(departed); });
        // A debounced platform keystroke has not reached the React draft yet.
        editorBoundary.pendingValue = 'Unsaved document';
        const choose = async (choice: 'common.keepEditing' | 'common.save' | 'common.discard') => {
            await vi.waitFor(() => expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[2]).toBeDefined());
            const buttons = vi.mocked(Modal.alert).mock.calls.at(-1)?.[2];
            expect(buttons?.map(button => button.text)).toEqual(['common.discard', 'common.save', 'common.keepEditing']);
            await act(async () => { await buttons?.find(button => button.text === choice)?.onPress?.(); });
        };
        let pending = runGuardedTabNavigation([tabId], leave);
        await choose('common.keepEditing');
        expect(await pending).toBe(false);
        expect(leave).not.toHaveBeenCalled();
        expect(screen.findByTestId('artifact-editor:body:source')?.props.value).toBe('Unsaved document');
        vi.mocked(Modal.alert).mockClear();
        homes.answer(serverId, 'POST /v1/artifacts', { status: 413,
            body: { error: 'quota_exceeded', budget: 'document', limitBytes: 1, usedBytes: 10 } });
        pending = runGuardedTabNavigation([tabId], leave);
        await choose('common.save');
        await act(async () => { expect(await pending).toBe(false); });
        expect(leave).not.toHaveBeenCalled();
        expect(screen.findByTestId('artifact-editor:quota')).not.toBeNull();
        vi.mocked(Modal.alert).mockClear();
        pending = runGuardedNavigation(leave);
        await choose('common.discard');
        await act(async () => { expect(await pending).toBe(true); });
        expect(leave).toHaveBeenCalledOnce();
        expect(departed).toHaveBeenCalledOnce();
        await screen.unmount();
    });

    it('saves a guarded new artifact once and lets the save owner replace its destination', async () => {
        const serverId = await restoreEditorHome('https://artifact-editor-guard-save.test');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const screen = await renderScreen(<DestinationInstanceHost tabId="unsaved-artifact-tab"
            ref={{ kind: 'artifacts', params: { workspacePathname: '/artifacts/new' } }} pathname="/artifacts/new" focused visible
            navigation={{ back: navigation.back, replace: navigation.replace, push: navigation.push,
                canGoBack: () => navigation.canGoBack, pushRetainingCurrent: navigation.push }}>
            <ArtifactEditor artifact={null} mode="new" />
        </DestinationInstanceHost>);
        await act(async () => { changeTextTestInstance(screen.findHostByTestId('artifact-editor:body:source'), 'Saved document'); });
        const close = vi.fn();
        const pending = runGuardedTabNavigation(['unsaved-artifact-tab'], close);
        await vi.waitFor(() => expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[2]).toBeDefined());
        await act(async () => {
            await vi.mocked(Modal.alert).mock.calls.at(-1)?.[2]?.find(button => button.text === 'common.save')?.onPress?.();
            expect(await pending).toBe(true);
        });
        const stored = homes.artifacts(serverId).list();
        expect(stored).toHaveLength(1);
        expect(homes.artifacts(serverId).readPlainBody(stored[0]!.id)).toBe('Saved document');
        expect(navigation.replace).toHaveBeenCalledWith(`/artifacts/${stored[0]!.id}`);
        expect(close).not.toHaveBeenCalled();
        // The page is on its way out: a late key has no document to go to.
        expect(screen.findHostByTestId('artifact-editor:title')?.props.editable).toBe(false);
        await screen.unmount();
    });

    it('protects both retained hosted editors after a cancelled bulk discard, including subsequent edits and unload', async () => {
        await restoreEditorHome('https://artifact-editor-cancelled-batch.test');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        type UnloadEvent = { preventDefault: () => void; returnValue?: string };
        type UnloadHandler = (event: UnloadEvent) => void;
        const unloadHandlers = new Set<UnloadHandler>();
        const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
        Object.defineProperty(globalThis, 'window', { configurable: true, value: {
            addEventListener: (type: string, handler: UnloadHandler) => { if (type === 'beforeunload') unloadHandlers.add(handler); },
            removeEventListener: (type: string, handler: UnloadHandler) => { if (type === 'beforeunload') unloadHandlers.delete(handler); },
        } });
        const host = (tabId: string, focused: boolean) => <DestinationInstanceHost tabId={tabId}
            ref={{ kind: 'artifacts', params: { workspacePathname: '/artifacts/new' } }} pathname="/artifacts/new" focused={focused} visible
            navigation={{ back: navigation.back, replace: navigation.replace, push: navigation.push,
                canGoBack: () => navigation.canGoBack, pushRetainingCurrent: navigation.push }}>
            <ArtifactEditor artifact={null} mode="new" />
        </DestinationInstanceHost>;
        const screens: Awaited<ReturnType<typeof renderScreen>>[] = [];
        try {
            const first = await renderScreen(host('first-artifact', true));
            screens.push(first);
            const unloadWasPrevented = () => {
                const event: UnloadEvent = { preventDefault: vi.fn() };
                for (const handler of unloadHandlers) handler(event);
                return event.returnValue === '';
            };
            expect(unloadWasPrevented()).toBe(false);
            editorBoundary.pendingValue = 'Pasted rich text';
            expect(unloadWasPrevented()).toBe(true);
            editorBoundary.pendingValue = '';
            expect(unloadWasPrevented()).toBe(false);
            editorBoundary.pendingValue = null;
            const second = await renderScreen(host('second-artifact', false));
            screens.push(second);
            await act(async () => {
                changeTextTestInstance(first.findHostByTestId('artifact-editor:body:source'), 'First draft');
                changeTextTestInstance(second.findHostByTestId('artifact-editor:body:source'), 'Second draft');
            });
            const choose = async (choice: 'common.keepEditing' | 'common.discard') => {
                await vi.waitFor(() => expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[2]).toBeDefined());
                const buttons = vi.mocked(Modal.alert).mock.calls.at(-1)?.[2];
                vi.mocked(Modal.alert).mockClear();
                await act(async () => { await buttons?.find(button => button.text === choice)?.onPress?.(); });
            };
            const closeAll = vi.fn();
            const batch = runGuardedTabNavigation(['first-artifact', 'second-artifact'], closeAll);
            await choose('common.discard');
            await choose('common.keepEditing');
            expect(await batch).toBe(false);
            expect(closeAll).not.toHaveBeenCalled();
            expect(first.findByTestId('artifact-editor:body:source')?.props.value).toBe('First draft');
            expect(second.findByTestId('artifact-editor:body:source')?.props.value).toBe('Second draft');
            await act(async () => { changeTextTestInstance(first.findHostByTestId('artifact-editor:body:source'), 'First draft continued'); });
            const closeFirst = vi.fn();
            const nextClose = runGuardedTabNavigation(['first-artifact'], closeFirst);
            await choose('common.keepEditing');
            expect(await nextClose).toBe(false);
            expect(closeFirst).not.toHaveBeenCalled();
            expect(first.findByTestId('artifact-editor:body:source')?.props.value).toBe('First draft continued');
            const unloads = [...unloadHandlers].map(handler => {
                const event: UnloadEvent = { preventDefault: vi.fn() };
                handler(event);
                return event;
            });
            expect(unloads).toHaveLength(2);
            for (const event of unloads) {
                expect(event.preventDefault).toHaveBeenCalledOnce();
                expect(event.returnValue).toBe('');
            }
        } finally {
            for (const screen of screens) await screen.unmount();
            if (originalWindowDescriptor) Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
            else Reflect.deleteProperty(globalThis, 'window');
        }
    });

    it('saves against the opening full revision after another writer advances the head, retaining the refused draft', async () => {
        const opening: DecryptedArtifact = { id: 'document', title: 'Opening', isDecrypted: true,
            header: { kind: 'artifact.legacy', title: 'Opening' }, rawHeader: { kind: 'artifact.legacy', title: 'Opening' },
            body: 'Opening body', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            ownerAccountId: 'owner', access: 'owner', storageMode: 'plain' };
        const current = { ...opening, title: 'Concurrent', body: 'Concurrent body', headerVersion: 2, bodyVersion: 2,
            header: { kind: 'artifact.legacy', title: 'Concurrent' }, rawHeader: { kind: 'artifact.legacy', title: 'Concurrent' } };
        const serverId = await restoreEditorHome('https://artifact-editor-cas.test');
        const { sync } = await import('@/sync/sync');
        const id = await sync.createArtifactWithHeader(opening.rawHeader!, opening.body ?? '');
        opening.id = id;
        current.id = id;
        const screen = await renderScreen(<ArtifactEditor artifact={opening} mode="edit" />);
        await act(async () => { changeTextTestInstance(screen.findHostByTestId('artifact-editor:body:source'), 'My draft'); });
        await act(async () => { await sync.updateArtifactWithHeader(id, current.rawHeader, current.body,
            { expectedRevision: { headerVersion: 1, bodyVersion: 1 } }); });
        await screen.update(<ArtifactEditor artifact={current} mode="edit" />);
        const { MarkdownCodeEditorField } = await import('@/components/ui/markdown/editor/MarkdownCodeEditorField');
        expect(screen.findByType(MarkdownCodeEditorField).props.editorRef.current.getValue()).toBe('My draft');
        await screen.pressByTestIdAsync('artifact-editor:save');
        // The host press starts the shared asynchronous action lifecycle; wait
        // for its refusal before inspecting the retained draft and CAS request.
        await vi.waitFor(() => expect(screen.findByTestId('artifact-editor:conflict')).not.toBeNull());
        const writes = homes.requestsFor(`/v1/artifacts/${id}`).filter(request => request.input !== null);
        expect(writes.at(-1)?.input).toMatchObject({ expectedHeaderVersion: 1, expectedBodyVersion: 1 });
        expect(homes.artifacts(serverId).readPlainBody(id)).toBe('Concurrent body');
        expect(screen.findByTestId('artifact-editor:body:source')?.props.value).toBe('My draft');
        expect(screen.findByTestId('artifact-editor:title')?.props.value).toBe('Opening');
        expect(navigation.back).not.toHaveBeenCalled();
        expect(navigation.replace).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it.each(['updated', 'read failed', 'Team sign-in required', 'deleted'] as const)('keeps the edit page draft when the Home document is %s', async outcome => {
        const serverUrl = 'https://artifact-editor-reread.test';
        const serverId = await restoreEditorHome(serverUrl);
        const { sync } = await import('@/sync/sync');
        const { EditArtifactScreen } = await import('@/app/(app)/artifacts/edit/[id]');
        const { decryptArtifactListItems } = await import('@/sync/engine/artifacts/syncArtifacts');
        const header = { kind: 'artifact.legacy' as const, title: 'Opening' };
        const id = await sync.createArtifactWithHeader(header, 'Opening body');
        const path = `/v1/artifacts/${id}`;
        const persisted = homes.artifacts(serverId);
        navigation.params = { id };
        const screen = await renderScreen(<EditArtifactScreen />);
        const releaseRead = createDeferred<void>();
        let rereadStarted = false;
        try {
            const draft = () => screen.findByTestId('artifact-editor:body:source')?.props.value;
            await vi.waitFor(() => expect(draft()).toBe('Opening body'));
            await act(async () => { changeTextTestInstance(screen.findHostByTestId('artifact-editor:body:source'), 'My unsaved draft'); });
            const opening = persisted.read(id)!;
            const updated = { ...opening, headerVersion: 2, bodyVersion: 2,
                header: encodePlainArtifactStoredContent({ ...header, title: 'Concurrent' }),
                body: encodePlainArtifactStoredContent({ body: 'Concurrent body' }),
                provenance: null, provenanceDataEncryptionKey: null };
            const { body: _body, ...head } = updated;
            const [incoming] = await decryptArtifactListItems({ artifacts: [head], encryption: null, artifactDataKeys: new Map() });
            if (outcome === 'deleted') {
                const deletion = await homes.request(new URL(path, serverUrl).href, { method: 'DELETE', headers: {
                    Authorization: `Bearer ${createAccountTokenForTests('owner', { currentAccount: true })}`,
                } });
                expect(deletion.ok).toBe(true);
            } else {
                persisted.replaceStoredRow(updated);
            }
            let fail = outcome === 'read failed';
            homes.answer(serverId, `GET ${path}`, { select: async (_input, request) => {
                rereadStarted = true;
                if (fail) return { status: 503, body: { error: 'temporarily_unavailable' }, respondAfter: releaseRead.promise };
                if (outcome === 'Team sign-in required') return {
                    status: 404, body: { error: 'Artifact not found', signInTeamId: 'team-acme' }, respondAfter: releaseRead.promise,
                };
                const reply = await persisted.handle(path, request.init);
                if (!reply) throw new Error('Expected the Home Document read');
                return { status: reply.status, body: await reply.json(), respondAfter: releaseRead.promise };
            } });
            await act(async () => {
                if (outcome === 'deleted') getStorage().getState().deleteArtifact(id);
                else getStorage().getState().updateArtifact(incoming!);
            });
            if (outcome !== 'deleted') expect(getStorage().getState().artifacts[id]).toMatchObject({
                headerVersion: 2, bodyVersion: 2, isDecrypted: true, body: undefined,
            });
            await vi.waitFor(() => expect(rereadStarted).toBe(true));
            expect(draft()).toBe('My unsaved draft');

            await act(async () => { releaseRead.resolve(); });
            await vi.waitFor(() => {
                if (outcome === 'deleted') expect(screen.findByTestId('artifact-editor:unavailable')).not.toBeNull();
                else if (outcome === 'read failed') expect(screen.findByTestId('artifact-editor:failed')).not.toBeNull();
                else if (outcome === 'Team sign-in required') expect(screen.getTextContent()).toContain('teams.entry.ssoRequiredTitle');
                else expect(getStorage().getState().artifacts[id]?.body).toBe('Concurrent body');
                expect(draft()).toBe('My unsaved draft');
            });
            if (outcome === 'Team sign-in required') return;
            fail = false;
            await screen.pressByTestIdAsync('artifact-editor:save');
            if (outcome === 'deleted') {
                const details = await vi.waitFor(() => {
                    const button = vi.mocked(Modal.alert).mock.calls.at(-1)?.[2]
                        ?.find(action => action.text === 'approvals.technicalDetails');
                    expect(button).toBeDefined();
                    return button!;
                });
                await act(async () => { details.onPress?.(); });
                expect(Modal.alert).toHaveBeenLastCalledWith('approvals.technicalDetails', expect.stringContaining('not_found'));
            } else {
                await vi.waitFor(() => expect(screen.findByTestId('artifact-editor:conflict')).not.toBeNull());
                const writes = homes.requestsFor(path).filter(request => request.method === 'POST');
                expect(writes.at(-1)?.input).toMatchObject({ expectedHeaderVersion: 1, expectedBodyVersion: 1 });
            }
            expect(draft()).toBe('My unsaved draft');
            expect(persisted.readPlainBody(id)).toBe(outcome === 'deleted' ? null : 'Concurrent body');
            expect(navigation.back).not.toHaveBeenCalled();
            expect(navigation.replace).not.toHaveBeenCalled();
        } finally {
            releaseRead.resolve();
            await screen.unmount();
        }
    });

    it.each(['new', 'edit'] as const)('saves a person’s %s draft under Ask without creating an agent approval', async mode => {
        const serverId = await restoreEditorHome('https://artifact-editor-approval.test');
        const persisted = homes.artifacts(serverId);
        const { sync } = await import('@/sync/sync');
        let artifact: DecryptedArtifact | null = null;
        if (mode === 'edit') {
            const artifactId = await sync.createArtifactWithHeader({ kind: 'artifact.legacy', title: 'Opening' }, 'Opening body');
            await sync.fetchArtifactWithBody(artifactId);
            artifact = getStorage().getState().artifacts[artifactId]!;
        }
        await homes.requireUiApproval(serverId, mode === 'new' ? 'artifact.create' : 'artifact.update');
        navigation.pathname = mode === 'new' ? '/artifacts/new' : `/artifacts/edit/${artifact!.id}`;
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const current = { reader: null as ReturnType<typeof useOptionalCurrentUiContextReader> };
        function ReadContext() {
            current.reader = useOptionalCurrentUiContextReader();
            return null;
        }
        const screen = await renderMountedCurrentUiContext(<ModalProvider><ReadContext />
            <ArtifactEditor artifact={artifact} mode={mode} /></ModalProvider>);
        const record = current.reader?.readCurrentRecordRef?.();
        expect(record).toMatchObject({ kind: 'artifact', id: expect.any(String) });
        await act(async () => { changeTextTestInstance(screen.findHostByTestId('artifact-editor:body:source'), 'Approval draft'); });
        await screen.pressByTestIdAsync('artifact-editor:save');
        await vi.waitFor(() => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
        expect(persisted.list()).toHaveLength(mode === 'new' ? 0 : 1);
        expect(current.reader?.readCurrentRecordRef?.()).toEqual(record);
        if (artifact) expect(persisted.readPlainBody(artifact.id)).toBe('Opening body');
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-approve');
        await vi.waitFor(() => expect(persisted.list().some(row => persisted.readPlainBody(row.id) === 'Approval draft')).toBe(true));
        expect(persisted.list()).toHaveLength(1);
        const saved = persisted.list()[0]!;
        expect(persisted.readPlainBody(saved.id)).toBe('Approval draft');
        expect(record).toEqual({ kind: 'artifact', id: saved.id });
        expect(navigation.push).not.toHaveBeenCalled();
        if (mode === 'new') expect(navigation.replace).toHaveBeenCalledWith(`/artifacts/${saved.id}`);
        else {
            expect(saved.id).toBe(artifact!.id);
            expect(navigation.back).toHaveBeenCalledOnce();
        }
        await screen.unmount();
    });

    it('edits an existing HTML Artifact as HTML source and preserves its tags on save', async () => {
        const serverId = await restoreEditorHome('https://artifact-editor-html.test');
        const persisted = homes.artifacts(serverId);
        const { sync } = await import('@/sync/sync');
        const original = '<h2>Original</h2>';
        const edited = '<main><h2>Updated</h2></main>';
        const artifactId = await sync.createArtifactWithHeader({ kind: 'html', title: 'HTML preview' }, original);
        await sync.fetchArtifactWithBody(artifactId);
        const artifact = getStorage().getState().artifacts[artifactId]!;
        const screen = await renderScreen(<ArtifactEditor artifact={artifact} mode="edit" />);
        const source = screen.findHostByTestId('artifact-editor:body:source');
        expect(source?.props).toMatchObject({ language: 'html', value: original });
        await act(async () => { changeTextTestInstance(source, edited); });
        await screen.pressByTestIdAsync('artifact-editor:save');
        await vi.waitFor(() => expect(persisted.readPlainBody(artifactId)).toBe(edited));
        await screen.unmount();
    });

    it('returns to the collection when responsive navigation loses its back stack', async () => {
        await restoreEditorHome('https://artifact-editor-back-stack.test');
        const screen = await renderScreen(<ArtifactEditor artifact={null} mode="new" />);
        navigation.canGoBack = false;
        await screen.pressByTestIdAsync('artifact-editor:cancel');
        expect(navigation.replace).toHaveBeenCalledWith('/artifacts');
        expect(navigation.back).not.toHaveBeenCalled();
    });

    it('preserves Markdown whitespace when creating and updating a Document', async () => {
        const serverId = await restoreEditorHome('https://artifact-editor-success.test');
        const createdBody = '    const value = 1;\n\n';
        const editedBody = ' \n ';
        const persisted = homes.artifacts(serverId);
        const screen = await renderScreen(<ArtifactEditor artifact={null} mode="new" />);
        await act(async () => { changeTextTestInstance(screen.findHostByTestId('artifact-editor:body:source'), createdBody); });
        await screen.pressByTestIdAsync('artifact-editor:save');
        const stored = persisted.list()[0];
        expect(stored).toBeDefined();
        expect(navigation.replace).toHaveBeenCalledWith(`/artifacts/${stored!.id}`);
        expect(persisted.readPlainBody(stored!.id)).toBe(createdBody);
        await screen.unmount();
        // The edit route opens the full HTTP body/authority tuple, not its create-list header.
        const { sync } = await import('@/sync/sync');
        await sync.fetchArtifactWithBody(stored!.id);
        const artifact = getStorage().getState().artifacts[stored!.id]!;
        const editor = await renderScreen(<ArtifactEditor artifact={artifact} mode="edit" />);
        await act(async () => { changeTextTestInstance(editor.findHostByTestId('artifact-editor:body:source'), editedBody); });
        const { MarkdownCodeEditorField } = await import('@/components/ui/markdown/editor/MarkdownCodeEditorField');
        expect(editor.findByType(MarkdownCodeEditorField).props.editorRef.current.getValue()).toBe(editedBody);
        await editor.pressByTestIdAsync('artifact-editor:save');
        await vi.waitFor(() => {
            expect(persisted.readPlainBody(stored!.id)).toBe(editedBody);
            expect(getStorage().getState().artifacts[stored!.id]).toMatchObject({ body: editedBody, headerVersion: 2, bodyVersion: 2 });
            expect(navigation.back).toHaveBeenCalledOnce();
        });
        await editor.unmount();
    });

    it('refuses an unconfirmed editor flush without writing or navigating and lets the retained draft retry', async () => {
        const serverId = await restoreEditorHome('https://artifact-editor-unconfirmed.test');
        const persisted = homes.artifacts(serverId);
        const screen = await renderScreen(<ArtifactEditor artifact={null} mode="new" />);
        await act(async () => { changeTextTestInstance(screen.findHostByTestId('artifact-editor:body:source'), 'Draft'); });
        editorBoundary.pendingValue = 'Draft with final native keystroke';
        editorBoundary.rejectFlush = true;
        await expect(screen.pressByTestIdAsync('artifact-editor:save')).resolves.toBeUndefined();
        expect(persisted.list()).toHaveLength(0);
        expect(navigation.replace).not.toHaveBeenCalled();
        expect(navigation.back).not.toHaveBeenCalled();
        expect(Modal.alert).toHaveBeenCalledWith('common.error', 'artifacts.createError');
        expect(editorBoundary.pendingValue).toBe('Draft with final native keystroke');
        editorBoundary.rejectFlush = false;
        await screen.pressByTestIdAsync('artifact-editor:save');
        expect(persisted.readPlainBody(persisted.list()[0]!.id)).toBe('Draft with final native keystroke');
        await screen.unmount();
    });

    it('retains the busy cause through the Doc save client and canonical presenter', async () => {
        const serverId = await restoreEditorHome('https://artifact-editor-busy.test');
        homes.answer(serverId, 'POST /v1/artifacts', { status: 503, body: { error: 'database_transaction_timeout' } });
        const { createArtifactActionsClient } = await import('./artifactActionsClient');
        const { resolveActionExecutionErrorMessage, resolveActionExecutionFailureTitle } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
        const client = createArtifactActionsClient({ serverId, accountId: 'owner' });
        const outcome = await client.createArtifact({ header: { title: 'Kept draft' }, body: 'Kept draft' });
        expect(homes.requestsFor('/v1/artifacts').some(request => request.method === 'POST')).toBe(true);
        if (!('ok' in outcome) || outcome.ok) throw new Error('Expected the Doc save refusal');
        expect(outcome.failure.code).toBe('database_transaction_timeout');
        expect(resolveActionExecutionFailureTitle(outcome.failure, 'common.error')).toBe('approvals.transientFailureTitle');
        expect(resolveActionExecutionErrorMessage(outcome.failure, 'artifacts.createError')).toBe('toolView.pending.unknownDescription');
    });
    it('retains a typed create refusal in technical details while keeping the draft', async () => {
        const serverId = await restoreEditorHome('https://artifact-editor-refusal.test');
        homes.answer(serverId, 'POST /v1/artifacts', { status: 503, body: { error: 'database_transaction_timeout' } });
        const screen = await renderScreen(<ArtifactEditor artifact={null} mode="new" />);
        await act(async () => { changeTextTestInstance(screen.findHostByTestId('artifact-editor:body:source'), 'Kept draft'); });
        await screen.pressByTestIdAsync('artifact-editor:save');
        await waitForHomeGovernance(() => expect(vi.mocked(Modal.alert).mock.calls.at(-1)).toEqual([
            expect.any(String), expect.any(String), expect.arrayContaining([expect.objectContaining({ text: 'approvals.technicalDetails' })]),
        ]));
        expect(homes.requestsFor('/v1/artifacts').some(request => request.method === 'POST')).toBe(true);
        const details = vi.mocked(Modal.alert).mock.calls.at(-1)?.[2]?.find(button => button.text === 'approvals.technicalDetails');
        await act(async () => { details?.onPress?.(); });
        expect(Modal.alert).toHaveBeenLastCalledWith('approvals.technicalDetails', expect.stringContaining('database_transaction_timeout'));
        const disclosed = vi.mocked(Modal.alert).mock.calls.at(-1)?.[1];
        expect(disclosed).toContain('home.database.transaction');
        expect(disclosed).toMatch(/[0-9a-f]{8}-[0-9a-f-]{27}/);
        expect(screen.findByTestId('artifact-editor:body:source')?.props.value).toBe('Kept draft');
        expect(navigation.replace).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('keeps the draft and reports the named budget when the create Action refuses quota', async () => {
        const serverId = await restoreEditorHome('https://artifact-editor-quota.test');
        homes.answer(serverId, 'POST /v1/artifacts', { status: 413,
            body: { error: 'quota_exceeded', budget: 'document', limitBytes: 1, usedBytes: 10 } });
        const screen = await renderScreen(<ArtifactEditor artifact={null} mode="new" />);
        await act(async () => { changeTextTestInstance(screen.findHostByTestId('artifact-editor:body:source'), 'My document'); });
        await screen.pressByTestIdAsync('artifact-editor:save');
        expect(screen.findByTestId('artifact-editor:quota')).not.toBeNull();
        expect(screen.getTextContent()).toContain('artifacts.browser.quota.documentTitle');
        expect(screen.findByTestId('artifact-editor:body:source')?.props.value).toBe('My document');
        expect(navigation.replace).not.toHaveBeenCalled();
        expect(navigation.back).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('opens a distinct draft when a hydrated document route changes identity', async () => {
        await restoreEditorHome('https://artifact-editor-route-reset.test');
        const { EditArtifactContent } = await import('@/app/(app)/artifacts/edit/[id]');
        const first: DecryptedArtifact = { id: 'first', title: 'First', body: 'First body',
            header: { title: 'First' }, rawHeader: { title: 'First' }, headerVersion: 1, bodyVersion: 1,
            isDecrypted: true, seq: 1, createdAt: 1, updatedAt: 1, ownerAccountId: 'owner', access: 'owner', storageMode: 'plain' };
        const second = { ...first, id: 'second', title: 'Second', body: 'Second body',
            header: { title: 'Second' }, rawHeader: { title: 'Second' }, headerVersion: 4, bodyVersion: 6 };
        const screen = await renderScreen(<EditArtifactContent id={first.id} artifact={first} />);
        await act(async () => { changeTextTestInstance(screen.findHostByTestId('artifact-editor:body:source'), 'First draft'); });
        await screen.update(<EditArtifactContent id={second.id} artifact={second} />);
        expect(screen.findByTestId('artifact-editor:body:source')?.props.value).toBe('Second body');
        expect(screen.findByTestId('artifact-editor:title')?.props.value).toBe('Second');
        await screen.unmount();
    });

    it('does not expose a text Save that can erase a binary file opened through a direct edit route', async () => {
        await restoreEditorHome('https://artifact-editor-binary.test');
        const artifact: DecryptedArtifact = { id: 'binary', title: 'archive.zip', isDecrypted: true,
            header: { kind: 'artifact.legacy', title: 'archive.zip' }, rawHeader: { kind: 'artifact.legacy', title: 'archive.zip' },
            body: { blobId: 'a668646c-dc5f-464d-9e49-285c03698cc9', mime: 'application/zip', sizeBytes: 0, sha256: '0'.repeat(64) },
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, ownerAccountId: 'owner', access: 'owner', storageMode: 'plain' };
        const screen = await renderScreen(<ArtifactEditor artifact={artifact} mode="edit" />);
        expect(screen.findByTestId('artifact-editor:save')).toBeNull();
        expect(screen.findByTestId('artifact:download')).not.toBeNull();
        const leave = vi.fn();
        expect(runGuardedNavigation(leave)).toBe(true);
        expect(leave).toHaveBeenCalledOnce();
    });
});
