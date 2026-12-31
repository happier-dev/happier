// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { LayoutChangeEvent } from 'react-native';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, ToolCallMessage } from '@happier-dev/session-core/messages';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installWebLockManagerMock, type WebLockManagerMockHandle } from '@/auth/storage/tokenStorage.web.testHelpers';
import { TRANSCRIPT_WEB_TOOL_CALL_PREPEND_ANCHOR_TEST_ID_PREFIX } from './viewport/prepend/webTranscriptPrependAnchor';

// The DOM integration lane needs the actual web adapter, as the other real-Legend suites do.
vi.mock('react-native', async () => ({
    ...await vi.importActual('react-native-web'),
    unstable_batchedUpdates: (await import('react-dom')).unstable_batchedUpdates,
}));
// Metro's web bundle uses react-native.web.js (IsNewArchitecture=true), including
// synchronous container measurement. Preserve that path under Vite's browser condition.
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const native = await vi.importActual<typeof import('react-native')>('react-native-web');
    const mock = createReanimatedModuleMock();
    // Preserve the canonical animation boundary while rendering its host views through the DOM adapter.
    return { ...mock, View: native.View, Text: native.Text, ScrollView: native.ScrollView,
        default: { ...mock.default, View: native.View, Text: native.Text, ScrollView: native.ScrollView } };
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await installRealActionExecutorModuleLoader();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { createSessionFixture, createSessionMessagesFixture, createPendingMessageFixture, standardCleanup } = await import('@/dev/testkit');
const { ChatList } = await import('./ChatList');
const { buildLatestWorkerUpdates } = await import('@/sync/store/latestWorkerUpdates');
const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit');
const { createSessionAccessFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
const { createPlainAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
const { AppSessionTranscriptSourceProvider } = await import('./source/appSessionTranscriptSource');
const { listTranscriptApprovalArtifactsForSession } = await import('@/sync/domains/artifacts/approvalArtifacts');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { RetainedPanelSurface } = await import('@/components/ui/panels/RetainedPanelSurface');
const { router } = await import('expo-router');
const { useNewSessionPromptAutomationState } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionPromptAutomationState');
const { useNewSessionPromptValue } = await import('@/components/sessions/new/hooks/screenModel/newSessionPromptStore');
const { useNewSessionDraftAutoPersist } = await import('@/components/sessions/new/hooks/useNewSessionDraftAutoPersist');
const { getSessionDraftSnapshot, writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { useNewSessionBackendTargetState } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionBackendTargetState');
const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
const { resolveBackendTargetKeyV2 } = await import('@/agents/backendCatalog/backendTargetKeyV2');
const { resolveAgentExecutionTargetForBackendTarget } = await import('@/agents/backendCatalog/resolveAgentExecutionTargetForBackendTarget');
const { AcpBackendDefinitionV1Schema } = await import('@happier-dev/protocol/acp/catalog/settingsV1');
type Session = ReturnType<typeof createSessionFixture>;

const configuredDefinition = AcpBackendDefinitionV1Schema.parse({
    id: 'fix53b-configured', name: 'fix53b-configured', title: 'Review',
    launch: { kind: 'command', command: 'review', args: [] }, env: {},
    capabilities: { supportsLoadSession: false, supportsModes: 'unknown', supportsModels: 'unknown',
        supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' }, createdAt: 1, updatedAt: 1,
});
const savedConfiguredDefinition = AcpBackendDefinitionV1Schema.parse({
    ...configuredDefinition, id: 'fix53c-ui-saved', name: 'fix53c-ui-saved', title: 'Saved review',
    launch: { kind: 'command', command: 'review', args: ['--saved'] },
});
const backendEntries = getResolvedBackendCatalogEntries({ enabledAgentIds: ['claude'],
    acpCatalogSnapshot: { status: 'ready', revision: 1, record: { v: 1, definitions: [configuredDefinition, savedConfiguredDefinition] } } });
const configuredEntry = backendEntries.find(entry => entry.kind === 'configuredBackend')!;
const savedConfiguredEntry = backendEntries.find(entry => entry.kind === 'configuredBackend'
    && entry.backendTargetKey !== configuredEntry.backendTargetKey)!;

function DraftInput(props: Readonly<{ serverId: string; focused: boolean; draftId: string }>) {
    const { backendTarget, setBackendTarget } = useNewSessionBackendTargetState({
        entries: backendEntries, configuredCatalogReady: true, projectionPhase: 'ready',
    });
    const { promptStore, setSessionPrompt } = useNewSessionPromptAutomationState({
        dataId: undefined, automationParam: undefined,
        persistedDraftEntryIntent: 'session', hydratedTempAuthoringDraft: null,
        hydratedPersistedAuthoringDraft: null,
    });
    const text = useNewSessionPromptValue(promptStore);
    const textSource = React.useMemo(() => ({
        getLength: () => promptStore.getPrompt().length, subscribe: promptStore.subscribe,
    }), [promptStore]);
    useNewSessionDraftAutoPersist({
        focused: props.focused, draftText: textSource,
        draftChangeKey: resolveBackendTargetKeyV2(backendTarget),
        persistDraftNow: () => {
            const agentTarget = resolveAgentExecutionTargetForBackendTarget({ backendTarget });
            if (!agentTarget) throw new Error('The draft fixture requires an executable Agent target');
            writeNewSessionDraft({
                scope: { serverId: props.serverId, accountId: 'df33-account' },
                draftId: props.draftId, patch: { text: promptStore.getPrompt(), authoring: { agentTarget } }, materializationIntent: 'userEdit',
            });
        },
    });
    return <>
        <button data-testid="fix53-configured" onClick={() => setBackendTarget(configuredEntry.backendTarget)}>Review</button>
        <button data-testid="fix53-saved-configured" onClick={() => setBackendTarget(savedConfiguredEntry.backendTarget)}>Saved review</button>
        <output data-testid="fix53-target">{resolveBackendTargetKeyV2(backendTarget)}</output>
        <textarea data-testid="fix53-draft-input" value={text} onInput={event => setSessionPrompt(event.currentTarget.value)} />
    </>;
}

function RetainedDraftTranscript(props: Readonly<{ session: Session; serverId: string; commits: { current: number } }>) {
    const [draftActive, setDraftActive] = React.useState(false);
    const [draftId, setDraftId] = React.useState('fix53-draft');
    const target = React.useMemo(() => ({ kind: 'session' as const,
        params: { id: props.session.id, serverId: props.serverId },
    }), [props.serverId, props.session.id]);
    const draftTarget = React.useMemo(() => ({ kind: 'newSession' as const,
        params: { draftId, draftOrigin: 'ordinary' },
    }), [draftId]);
    return <>
        <button data-testid="fix53-new" onClick={() => setDraftActive(true)}>New</button>
        <button data-testid="fix53-session" onClick={() => setDraftActive(false)}>Session</button>
        <button data-testid="fix53-fresh" onClick={() => setDraftId('fix53-fresh')}>Fresh draft</button>
        <RetainedPanelSurface isActive={draftActive}>
            <DestinationInstanceHost tabId="fix53-new" ref={draftTarget} pathname="/new"
                focused={draftActive} visible={draftActive} navigation={router}>
                <DraftInput key={draftId} draftId={draftId} serverId={props.serverId} focused={draftActive} />
            </DestinationInstanceHost>
        </RetainedPanelSurface>
        <div data-retained-hidden={String(draftActive)} style={{ display: draftActive ? 'none' : 'flex' }}>
            <RetainedPanelSurface isActive={!draftActive}>
                <DestinationInstanceHost tabId="fix53-session" ref={target} pathname={`/session/${props.session.id}`}
                    focused={!draftActive} visible={!draftActive} navigation={router}>
                    <AppSessionTranscriptSourceProvider sessionId={props.session.id} serverId={props.session.serverId}>
                        <React.Profiler id="fix53-transcript" onRender={() => { props.commits.current += 1; }}>
                            <ChatList session={props.session} sessionSurfaceKey="df33-surface"
                                onEditPendingMessage={() => {}} />
                        </React.Profiler>
                    </AppSessionTranscriptSourceProvider>
                </DestinationInstanceHost>
            </RetainedPanelSurface>
        </div>
    </>;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const originalScrollToDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
const originalScrollByDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollBy');
type ResizeObserverRecord = Readonly<{ callback: ResizeObserverCallback; elements: Set<Element> }>;
const resizeObservers = new Set<ResizeObserverRecord>();
let webLocks: WebLockManagerMockHandle | null = null;
beforeEach(() => { webLocks = installWebLockManagerMock(); });

function flushResizeObservers(): void {
    for (const observer of resizeObservers) {
        const entries = [...observer.elements].map(target => ({
            target, contentRect: target.getBoundingClientRect(), borderBoxSize: [],
            contentBoxSize: [], devicePixelContentBoxSize: [],
        })) as ResizeObserverEntry[];
        if (entries.length) observer.callback(entries, {} as ResizeObserver);
    }
}

type TranscriptFiber = Readonly<{
    child?: TranscriptFiber | null;
    sibling?: TranscriptFiber | null;
    return?: TranscriptFiber | null;
    stateNode?: { current?: TranscriptFiber };
    ref?: { current?: {
        getState(): {
            start: number | null; end: number | null; positionAtIndex(index: number): number;
            data: readonly { id: string; kind: string; expanded?: boolean }[];
        };
        getScrollableNode(): HTMLElement;
    } };
    type?: { render?: { name?: string } };
    memoizedProps?: {
        onScroll?: unknown;
        onStartReached?: unknown;
        onEndReached?: unknown;
        onCommitLayoutEffect?: () => void;
        renderItem?: unknown;
        extraData?: unknown;
        catchUpOverlay?: unknown;
        onLayout?: (event: LayoutChangeEvent) => void;
    };
}>;

function readMountedLegend(element: Element) {
    const fiberKey = Object.keys(element).find(key => key.startsWith('__reactFiber$'))!;
    let fiber = (element as unknown as Record<string, TranscriptFiber>)[fiberKey]!;
    while (fiber.return) fiber = fiber.return;
    const pending = [fiber.stateNode!.current!];
    while (pending.length) {
        const node = pending.pop()!;
        const instance = node.ref?.current;
        if (typeof instance?.getState === 'function' && typeof instance.getScrollableNode === 'function') return instance;
        if (node.child) pending.push(node.child);
        if (node.sibling) pending.push(node.sibling);
    }
    throw new Error('The transcript has no mounted LegendList');
}

function readCommittedTranscriptScrollCallbacks(element: Element) {
    const fiberKey = Object.keys(element).find(key => key.startsWith('__reactFiber$'));
    if (!fiberKey) throw new Error('The retained transcript has no React fiber');
    let fiber = (element as unknown as Record<string, TranscriptFiber>)[fiberKey];
    while (fiber.return) fiber = fiber.return;
    const currentRoot = fiber.stateNode?.current;
    if (!currentRoot) throw new Error('The retained transcript has no committed root');
    const pending = [currentRoot];
    while (pending.length) {
        const current = pending.pop()!;
        if (current.type?.render?.name === 'LegendListTranscriptRendererInner') {
            const props = current.memoizedProps;
            if (typeof props?.onScroll !== 'function' || typeof props.onStartReached !== 'function'
                || typeof props.onEndReached !== 'function') {
                throw new Error('The committed transcript has no scroll callbacks');
            }
            return { onScroll: props.onScroll, onStartReached: props.onStartReached, onEndReached: props.onEndReached,
                onLayout: props.onLayout, onCommitLayoutEffect: props.onCommitLayoutEffect,
                renderItem: props.renderItem, extraData: props.extraData, catchUpOverlay: props.catchUpOverlay };
        }
        if (current.sibling) pending.push(current.sibling);
        if (current.child) pending.push(current.child);
    }
    throw new Error('The retained transcript renderer is not mounted');
}

function installTranscriptGeometry(capturedGeometry: boolean, viewportHeight: () => number, scrollable = false): void {
    vi.useFakeTimers();
    resizeObservers.clear();
    vi.stubGlobal('ResizeObserver', class {
        private readonly record: ResizeObserverRecord;
        constructor(callback: ResizeObserverCallback) {
            this.record = { callback, elements: new Set() };
            resizeObservers.add(this.record);
        }
        observe(target: Element) {
            resizeObservers.add(this.record);
            this.record.elements.add(target);
        }
        unobserve(target: Element) { this.record.elements.delete(target); }
        disconnect() { this.record.elements.clear(); resizeObservers.delete(this.record); }
    });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => Number(setTimeout(() => callback(Date.now()), 16)));
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => clearTimeout(handle));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.closest('[data-retained-hidden="true"]')) {
            return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) };
        }
        if (this.matches('[data-testid="plugin-message-actions-overflow-menu"]')) {
            return new DOMRect(48, 100, 28, 28);
        }
        const style = window.getComputedStyle(this);
        const viewport = ['auto', 'scroll'].includes(style.overflowY) || ['auto', 'scroll'].includes(style.overflow);
        const capturedRowHeights = {
            'df33-prompt': 122, 'df33-reply': 62, 'df33-followup': 46, 'df33-empty': 1,
        };
        const message = this.matches('[data-testid^="transcript-message-"]')
            ? this : this.querySelector('[data-testid^="transcript-message-"]');
        const messageId = message?.getAttribute('data-testid')?.replace('transcript-message-', '');
        const rowHeight = capturedGeometry
            ? capturedRowHeights[messageId as keyof typeof capturedRowHeights] ?? 0
            : message || (scrollable && this.querySelector('[data-testid^="transcript-plan-step:"]')) ? 96.375 : 0;
        const height = viewport ? viewportHeight() : rowHeight;
        const width = capturedGeometry ? 1170 : 800;
        return { x: 0, y: 0, width, height, top: 0, left: 0, right: width, bottom: height, toJSON: () => ({}) };
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return this.closest('[data-retained-hidden="true"]') ? 0 : viewportHeight();
    });
    // RN Web's UIManager.measure reads border-box offsets; Legend's DOM
    // artifact instead reads getBoundingClientRect directly.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return this.getBoundingClientRect().height;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.getBoundingClientRect().width;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.closest('[data-retained-hidden="true"]') ? 0 : capturedGeometry ? 1170 : 800;
    });
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return this.closest('[data-retained-hidden="true"]') ? 0 : capturedGeometry ? 280 : scrollable ? 4_000 : 600;
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, writable: true, value(this: HTMLElement, options: ScrollToOptions) {
        if (scrollable && options.top !== undefined) {
            this.scrollTop = options.top;
            this.dispatchEvent(new Event('scroll'));
        }
    } });
    Object.defineProperty(HTMLElement.prototype, 'scrollBy', { configurable: true, writable: true,
        value(this: HTMLElement, options: ScrollToOptions) { this.scrollTop += options.top ?? 0; },
    });
}

afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    container?.remove();
    container = null;
    await standardCleanup();
    const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    await disconnectActiveServerConnection();
    storage.setState(storage.getInitialState(), true);
    await homes.reset();
    webLocks?.restore();
    webLocks = null;
    if (originalScrollToDescriptor) Object.defineProperty(HTMLElement.prototype, 'scrollTo', originalScrollToDescriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
    if (originalScrollByDescriptor) Object.defineProperty(HTMLElement.prototype, 'scrollBy', originalScrollByDescriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollBy');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('a finished Workflow Run in the mounted transcript', () => {
    const runId = '0f2cf13d-4ad7-4f4b-b5e0-cc3b7dce7f11';
    const foldedRunId = '1b1f7f2e-6c55-4a43-9a3e-0b6d5a1f2c22';
    const messageRunId = '2c2f7f2e-6c55-4a43-9a3e-0b6d5a1f2c33';
    const storageRoute = '/v3/automations/runs/workflow-storage';

    function stepMessage(id: string, seq: number, stepRunId: string): Message {
        return { kind: 'user-text', id, seq, localId: null, createdAt: seq, text: `Prompt of ${id}`, meta: { happierProvenanceV1: { v: 2,
            kind: 'workflow_invocation', runId: stepRunId, invocationRecordId: `${id}-record`, stepOrdinal: '1' } } };
    }

    async function openTranscript(reader: 'owner' | 'edit') {
        const serverId = await homes.addHome({ name: 'Shared Session', serverUrl: 'https://shared-run.test', accountId: 'reader' });
        homes.answer(serverId, '/v2/cursor', { body: { cursor: '0' } });
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        homes.answer(serverId, storageRoute, { body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} } });
        const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        await restoreConnectionToActiveServer({ token: homes.findByServerUrl('https://shared-run.test')!.token! });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse() } });
        installTranscriptGeometry(false, () => 1_000);
        const messages: Message[] = [
            { kind: 'user-text', id: 'ask', seq: 1, localId: null, createdAt: 1, text: 'Run the release check.' },
            { kind: 'agent-event', id: 'finished', seq: 2, localId: null, createdAt: 2, event: { type: 'worker-update', update: {
                v: 1, workerKind: 'workflow_run', workerId: runId, ownerState: 'succeeded', wake: 'finished', headline: 'Workflow succeeded',
                result: 'The release is ready.', canInspect: true, transcriptPointer: { kind: 'workflow_run', runId } } } },
            { kind: 'agent-text', id: 'folded-answer', seq: 3, localId: null, createdAt: 3, text: 'Step done.' },
            stepMessage('named-step', 4, messageRunId),
        ];
        const session = createSessionFixture({ id: 'shared-run', serverId, access: createSessionAccessFixture(reader),
            sessionTurns: { v: 1, sessionId: 'shared-run', updatedAt: 3, turns: [{ turnId: 'folded-turn', status: 'completed', startedAt: 3,
                updatedAt: 3, terminalAt: 3, workflowInvocation: { runId: foldedRunId, invocationRecordId: 'folded-record' },
                transcriptAnchors: { userMessageSeqs: [], startSeqInclusive: 3, endSeqInclusive: 3 } }] } });
        storage.setState({
            sessions: { [session.id]: session },
            sessionMessages: { [session.id]: { ...createSessionMessagesFixture({ messageIdsOldestFirst: messages.map(message => message.id),
                messagesById: Object.fromEntries(messages.map(message => [message.id, message])), isLoaded: true }),
                latestWorkerUpdates: buildLatestWorkerUpdates(messages), workflowPromptMessageIds: new Set(['named-step']) } },
            profileScope: { serverId, accountId: 'reader' },
            settings: { ...storage.getState().settings, experiments: true, featureToggles: { automations: true }, transcriptGroupingMode: 'turns' },
        });
        const transcript = document.createElement('div');
        container = transcript;
        document.body.appendChild(transcript);
        root = createRoot(transcript);
        await act(async () => {
            root?.render(<AppSessionTranscriptSourceProvider sessionId={session.id} serverId={serverId}>
                <ChatList session={session} sessionSurfaceKey="shared-run" onEditPendingMessage={() => {}} />
            </AppSessionTranscriptSourceProvider>);
        });
        for (let pass = 0; pass < 8; pass++) {
            await act(async () => { flushResizeObservers(); await vi.runOnlyPendingTimersAsync(); });
        }
        expect(transcript.textContent).toContain('The release is ready.');
        const chip = transcript.querySelector<HTMLElement>('[data-testid="transcript-provenance-attribution:named-step"]');
        return {
            opens: () => transcript.querySelectorAll('[data-testid="worker-update-inspect"]').length,
            foldOpens: () => transcript.querySelectorAll(`[data-testid="workflow-run-fold-open:${foldedRunId}"]`).length,
            folds: () => transcript.querySelectorAll(`[data-testid^="workflow-run-fold:${foldedRunId}"]`).length,
            chip: { text: chip?.textContent, isLink: chip?.getAttribute('role') === 'link' },
        };
    }

    it('shows the result without a way into a Run the Home does not list for this reader', async () => {
        expect((await openTranscript('edit')).opens()).toBe(0);
        resetServerFeaturesClientForTests();
    });

    it('keeps the fold and the chip readable without a way into their Runs', async () => {
        const reader = await openTranscript('edit');
        expect(reader.folds()).toBeGreaterThan(0);
        expect({ foldOpens: reader.foldOpens(), chip: reader.chip })
            .toEqual({ foldOpens: 0, chip: { text: expect.stringMatching(/\S/u), isLink: false } });
        resetServerFeaturesClientForTests();
    });

    it('keeps the fold\'s and the chip\'s way in for the Session\'s owner', async () => {
        const reader = await openTranscript('owner');
        expect(reader.foldOpens()).toBe(1);
        expect(reader.chip.isLink).toBe(true);
        resetServerFeaturesClientForTests();
    });

    it('keeps the way in for the Session\'s owner', async () => {
        expect((await openTranscript('owner')).opens()).toBe(1);
        resetServerFeaturesClientForTests();
    });
});

describe('Work tool visibility in the mounted Session transcript', () => {
    async function openTranscript(toolCalls: 'shown' | 'hidden', withCredentialAsk = false) {
        const serverId = await homes.addHome({
            name: 'Work preference', serverUrl: 'https://work-visibility.test', accountId: 'work-account',
        });
        homes.answer(serverId, '/v2/cursor', { body: { cursor: '0' } });
        const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        const transcriptSettings = {
            transcriptGroupingMode: 'turns',
            transcriptGroupToolCalls: false,
            toolViewTimelineChromeMode: 'activity_feed',
            ...(withCredentialAsk ? { permissionPromptSurface: 'composer' as const } : {}),
        } as const;
        homes.answer(serverId, '/v2/account/settings', {
            body: { version: 1, content: { t: 'plain', v: transcriptSettings } },
        });
        const credentials = { token: homes.findByServerUrl('https://work-visibility.test')!.token! };
        await restoreConnectionToActiveServer(credentials);
        installTranscriptGeometry(false, () => 1_000);

        const createTool = (id: string, createdAt: number, tool: Partial<ToolCallMessage['tool']>): ToolCallMessage => ({
            kind: 'tool-call', id, seq: createdAt, localId: null, createdAt, children: [],
            tool: {
                id, name: 'Read', state: 'completed', input: { file_path: '/repo/ordinary.ts' },
                createdAt, startedAt: createdAt, completedAt: createdAt + 1, description: null, ...tool,
            },
        });
        const messages: Message[] = [
            { kind: 'user-text', id: 'work-start', seq: 1, localId: null, createdAt: 1, text: 'Prepare the release.' },
            createTool('ordinary-read', 2, {}),
            createTool('needs-approval', 3, {
                name: 'Write', state: 'running', input: { file_path: '/repo/release.md', content: 'ready' },
                permission: { id: 'write-approval', status: 'pending' }, completedAt: null,
            }),
            createTool('needs-answer', 4, {
                name: 'AskUserQuestion', state: 'running', completedAt: null,
                input: { questions: [{ question: 'Where should this ship?', header: 'Destination', multiSelect: false,
                    options: [{ label: 'Preview', description: 'Use Preview' }, { label: 'Stable', description: 'Use Stable' }] }] },
                permission: { id: 'destination-question', kind: 'user_action', status: 'pending' },
            }),
            { kind: 'agent-text', id: 'work-answer', seq: 5, localId: null, createdAt: 5, text: 'The release draft is ready.' },
            { kind: 'user-text', id: 'next-turn', seq: 6, localId: null, createdAt: 6, text: 'Check the release date.' },
            createTool('next-read', 7, {}),
        ];
        const base = createSessionFixture({ id: 'work-visibility', serverId, active: true });
        const credentialMessage = 'work-credential-tool';
        const credentialArgs = { purpose: 'Read the release log', delivery: { kind: 'session_commands', variable: 'RELEASE_TOKEN' } };
        const credentialToolName = 'mcp__happier__action_execute';
        const credentialToolInput = { actionId: SECRET_REQUEST_ACTION_ID_V1, input: credentialArgs };
        const approvalRequests = withCredentialAsk ? (() => {
            messages.push(createTool(credentialMessage, 8, {
                name: credentialToolName, input: credentialToolInput, state: 'running', completedAt: null,
            }));
            const approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 8, updatedAtMs: 8,
                createdBy: { surface: 'agent', sessionId: base.id }, requestedSurface: 'agent',
                actionId: SECRET_REQUEST_ACTION_ID_V1, actionArgs: credentialArgs, summary: 'Provide the release token',
                preview: { actionId: SECRET_REQUEST_ACTION_ID_V1, actionArgs: credentialArgs,
                    confidentialInputs: { kind: 'action_inputs', paths: ['value'] } },
                origin: { kind: 'transcript_tool_call', sessionId: base.id, messageId: credentialMessage,
                    toolCallId: credentialMessage, toolName: credentialToolName, toolInput: credentialToolInput },
                executionOriginV1: { v: 1, authority: 'present_user', surface: 'agent', caller: { kind: 'host' },
                    serverId, serverIdentityId: serverId, sessionId: base.id, machineId: 'work-machine',
                    target: { kind: 'session', sessionId: base.id }, actionId: SECRET_REQUEST_ACTION_ID_V1,
                    requestId: 'work-credential-request' } });
            return listTranscriptApprovalArtifactsForSession([{
                id: 'work-credential-approval', title: approval.summary, isDecrypted: true,
                header: buildApprovalRequestArtifactHeaderV1(approval), body: JSON.stringify(approval),
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 8, updatedAt: 8,
            }], { serverId, sessionId: base.id });
        })() : [];
        if (withCredentialAsk) expect(approvalRequests).toHaveLength(1);
        const session = createSessionFixture({ ...base,
            metadata: { ...base.metadata!, work: { viewPreferences: { toolCalls } } },
        });
        storage.setState({
            sessions: { [session.id]: session },
            sessionMessages: { [session.id]: createSessionMessagesFixture({
                messageIdsOldestFirst: messages.map(message => message.id),
                messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
                isLoaded: true,
            }) },
            profileScope: { serverId, accountId: 'work-account' },
            settings: { ...storage.getState().settings, ...transcriptSettings },
        });
        const transcript = document.createElement('div');
        container = transcript;
        document.body.appendChild(transcript);
        root = createRoot(transcript);
        await act(async () => {
            root?.render(<InjectedAuthProvider credentials={credentials}>
                <AppPaneProvider>
                    <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={serverId}>
                        <ChatList session={session} sessionSurfaceKey="work-visibility" approvalRequests={approvalRequests}
                            onEditPendingMessage={() => {}} />
                    </AppSessionTranscriptSourceProvider>
                </AppPaneProvider>
            </InjectedAuthProvider>);
        });
        for (let pass = 0; pass < 8; pass++) {
            await act(async () => { flushResizeObservers(); await vi.runOnlyPendingTimersAsync(); });
        }
        const findRow = (id: string) => transcript.querySelector(
            `[data-testid="transcript-message-${id}"],[data-testid="${TRANSCRIPT_WEB_TOOL_CALL_PREPEND_ANCHOR_TEST_ID_PREFIX}${id}"]`,
        );
        const hasRow = (id: string) => findRow(id) !== null;
        expect(hasRow('work-start')).toBe(true);
        expect(hasRow('work-answer')).toBe(true);
        return { findRow, hasRow, transcript };
    }

    it('renders the ordinary step and actionable rows in a Shown transcript', async () => {
        const { hasRow } = await openTranscript('shown');
        expect(hasRow('ordinary-read')).toBe(true);
        expect(hasRow('next-read')).toBe(true);
        expect(hasRow('needs-approval')).toBe(true);
        expect(hasRow('needs-answer')).toBe(true);
    });

    it('keeps actionable rows visible when Work hides ordinary tool steps (Presets and Crews U10, F2)', async () => {
        const { hasRow } = await openTranscript('hidden');
        expect(hasRow('needs-approval')).toBe(true);
        expect(hasRow('needs-answer')).toBe(true);
        expect(hasRow('ordinary-read')).toBe(false);
    });

    it('keeps the confidential approval pointer attached to its tool in Shown', async () => {
        const { findRow } = await openTranscript('shown', true);
        expect(findRow('work-credential-tool')?.querySelector('[data-testid="approval-pending-pointer"]')).toBeTruthy();
    });

    it('keeps the confidential approval pointer visible in Hidden (Presets and Crews U10, F2)', async () => {
        const { findRow, hasRow } = await openTranscript('hidden', true);
        expect(hasRow('ordinary-read')).toBe(false);
        expect(findRow('work-credential-tool')?.querySelector('[data-testid="approval-pending-pointer"]')).toBeTruthy();
    });

    it('reveals only the selected turn through its menu without persisting the disclosure (Presets and Crews U10, F2)', async () => {
        const { hasRow, transcript } = await openTranscript('hidden', true);
        expect(hasRow('ordinary-read')).toBe(false);
        const find = (testId: string) => {
            const element = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
            if (!element) throw new Error(`The transcript did not render ${testId}`);
            return element;
        };
        const getMutations = () => homes.requests.filter(({ method, path }) =>
            method !== 'GET' && /\/sessions?\//.test(path));
        const existingMutations = getMutations();
        await act(async () => find('transcript-message-actions-opener:work-answer').focus());
        const row = find('transcript-message-actions:work-answer');
        const overflow = row.querySelector<HTMLElement>('[data-testid="plugin-message-actions-overflow"]');
        if (!overflow) throw new Error('The transcript did not render the message overflow menu');
        await act(async () => overflow.click());
        await act(async () => { flushResizeObservers(); await vi.runOnlyPendingTimersAsync(); });
        await act(async () => find('transcript-message-showSteps:work-answer').click());
        await act(async () => { flushResizeObservers(); await vi.runOnlyPendingTimersAsync(); });
        expect(transcript.textContent).toContain('The release draft is ready.');
        const group = transcript.querySelector<HTMLElement>('[data-testid="transcript-item-toolCalls:turn:work-start:ordinary-read#header"]');
        expect(group).not.toBeNull();
        expect(hasRow('next-read')).toBe(false);
        expect(transcript.querySelectorAll('[data-testid="approval-pending-pointer"]')).toHaveLength(1);
        expect(getMutations()).toEqual(existingMutations);
    });
});

describe('completed connected-Agent transcript', () => {
    it.each([
        { active: true, hasReply: true, capturedGeometry: false },
        { active: false, hasReply: true, capturedGeometry: false },
        // R47's Claude Start created a Session but failed before the first native reply.
        { active: true, hasReply: false, capturedGeometry: false },
        { active: true, hasReply: true, capturedGeometry: true },
    ])('retains the transcript across configured ACP selection, a fresh draft and refocus (active=$active, reply=$hasReply, capturedGeometry=$capturedGeometry)', async ({ active, hasReply, capturedGeometry }) => {
        await homes.reset();
        const serverId = await homes.addHome({ name: 'DF33', serverUrl: 'https://df33.test', accountId: 'df33-account' });
        homes.answer(serverId, '/v2/cursor', { body: { cursor: '0' } });
        const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        const credentials = { token: homes.findByServerUrl('https://df33.test')!.token! };
        await restoreConnectionToActiveServer(credentials);
        await prepareSessionDraftPersistenceStorage();
        let viewportHeight = capturedGeometry ? 280 : 600;
        installTranscriptGeometry(capturedGeometry, () => viewportHeight);
        const messages: readonly Message[] = [
            { kind: 'user-text', id: 'df33-prompt', seq: 1, localId: null, createdAt: 1,
                text: 'Please reply with exactly: Ready to talk. Do not use tools or change any files.' },
            ...(hasReply ? [{ kind: 'agent-text' as const, id: 'df33-reply', seq: 2, localId: null, createdAt: 2,
                text: 'Ready to talk. Do not use tools or change any files.' }] : []),
            ...(capturedGeometry ? [
                { kind: 'user-text' as const, id: 'df33-followup', seq: 3, localId: null, createdAt: 3, text: 'Thank you.' },
                { kind: 'agent-text' as const, id: 'df33-empty', seq: 4, localId: null, createdAt: 4, text: '' },
            ] : []),
        ];
        const session = createSessionFixture({ id: 'df33-session', serverId, active, activeAt: Date.now(), thinking: false });
        storage.setState({ sessions: { [session.id]: session }, sessionMessages: { [session.id]: createSessionMessagesFixture({
            messageIdsOldestFirst: messages.map(message => message.id),
            messagesById: Object.fromEntries(messages.map(message => [message.id, message])), isLoaded: true,
        }) }, profileScope: { serverId, accountId: 'df33-account' },
            ...(capturedGeometry ? { settings: { ...storage.getState().settings, transcriptGroupingMode: 'linear' as const } } : {}),
        });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        const commits = { current: 0 };
        const renderRetainedTranscript = () => root?.render(<InjectedAuthProvider credentials={credentials}>
            <RetainedDraftTranscript session={session} serverId={serverId} commits={commits} />
        </InjectedAuthProvider>);
        await act(async () => { renderRetainedTranscript(); });
        for (let pass = 0; pass < 8; pass++) {
            await act(async () => { flushResizeObservers(); await vi.runOnlyPendingTimersAsync(); });
        }
        expect(container.querySelector('[data-testid="transcript-message-df33-prompt"]')).not.toBeNull();
        const retainedMessageSelector = `[data-testid="transcript-message-${hasReply ? 'df33-reply' : 'df33-prompt'}"]`;
        const retainedMessage = container.querySelector(retainedMessageSelector);
        expect(retainedMessage).not.toBeNull();
        if (capturedGeometry) {
            // R52's 1px container is not evidence of a height flip. Preserve the
            // actual fourth mounted row while exercising the real web measurement path.
            for (const id of ['df33-prompt', 'df33-reply', 'df33-followup', 'df33-empty']) {
                expect(container.querySelector(`[data-testid="transcript-message-${id}"]`)).not.toBeNull();
            }
        }
        const beforeTyping = commits.current;
        await act(async () => container?.querySelector<HTMLButtonElement>('[data-testid="fix53-new"]')?.click());
        await act(async () => container?.querySelector<HTMLButtonElement>('[data-testid="fix53-configured"]')?.click());
        expect(container.querySelector('[data-testid="fix53-target"]')?.textContent).toBe(configuredEntry.backendTargetKey);
        await act(async () => container?.querySelector<HTMLButtonElement>('[data-testid="fix53-fresh"]')?.click());
        expect(container.querySelector('[data-testid="fix53-target"]')?.textContent).toBe(configuredEntry.backendTargetKey);
        const input = container.querySelector<HTMLTextAreaElement>('[data-testid="fix53-draft-input"]')!;
        for (const text of ['Please', 'Please reply', 'Please reply READY']) {
            await act(async () => {
                input.value = text;
                input.dispatchEvent(new Event('input', { bubbles: true }));
                await vi.advanceTimersByTimeAsync(250);
                flushResizeObservers();
            });
        }
        expect(input.value).toBe('Please reply READY');
        expect(getSessionDraftSnapshot({ serverId, accountId: 'df33-account' }, { kind: 'newSession', draftId: 'fix53-fresh' }))
            .toMatchObject({ document: { composer: { text: { value: 'Please reply READY' } } } });
        // A retained live Session can receive queue updates while New Session owns
        // the visible pane. Mount and retire that row under zero hidden geometry.
        await act(async () => {
            storage.getState().applyPendingSnapshot(session.id, {
                messages: [createPendingMessageFixture({ text: 'Follow up when ready.' })], discarded: [],
            });
            flushResizeObservers();
            await vi.runOnlyPendingTimersAsync();
        });
        await act(async () => {
            container?.querySelector<HTMLButtonElement>('[data-testid="fix53-saved-configured"]')?.click();
            flushResizeObservers();
            await vi.runOnlyPendingTimersAsync();
        });
        expect(container.querySelector('[data-testid="fix53-target"]')?.textContent).toBe(savedConfiguredEntry.backendTargetKey);
        expect(input.value).toBe('Please reply READY');
        await act(async () => {
            storage.getState().applyPendingSnapshot(session.id, { messages: [], discarded: [] });
            flushResizeObservers();
            await vi.runOnlyPendingTimersAsync();
        });
        await act(async () => container?.querySelector<HTMLButtonElement>('[data-testid="fix53-session"]')?.click());
        for (let pass = 0; pass < 8; pass++) {
            await act(async () => { flushResizeObservers(); await vi.runOnlyPendingTimersAsync(); });
        }
        expect(container.querySelector(retainedMessageSelector)).toBe(retainedMessage);
        if (capturedGeometry) {
            // R54 identifies these producer inputs changing in the repeated Legend
            // layout window. Drive real web measurement commits, rather than
            // replacing Legend or the observation host with a callback mock.
            const callbacks = [readCommittedTranscriptScrollCallbacks(retainedMessage!)];
            const commitsBeforeLayout = commits.current;
            for (const height of [281, 282, 280]) {
                viewportHeight = height;
                // RN Web captures its layout observer at module load, before
                // this suite installs browser geometry. Deliver that native
                // boundary event to the real host as well as Legend's observer.
                await act(async () => {
                    callbacks[0].onLayout?.({
                        nativeEvent: { layout: { x: 0, y: 0, width: 1170, height } },
                    } as LayoutChangeEvent);
                    // R56's SessionView also publishes a fresh edit closure as
                    // its composer state changes. Keep that real parent→row-host
                    // path alongside the child measurement-driven renders.
                    renderRetainedTranscript();
                });
                for (let pass = 0; pass < 8; pass++) {
                    await act(async () => { flushResizeObservers(); await vi.runOnlyPendingTimersAsync(); });
                }
                callbacks.push(readCommittedTranscriptScrollCallbacks(retainedMessage!));
            }
            expect(commits.current).toBeGreaterThan(commitsBeforeLayout);
            expect({
                onScroll: new Set(callbacks.map(value => value.onScroll)).size,
                onStartReached: new Set(callbacks.map(value => value.onStartReached)).size,
                onEndReached: new Set(callbacks.map(value => value.onEndReached)).size,
                onCommitLayoutEffect: new Set(callbacks.map(value => value.onCommitLayoutEffect)).size,
                renderItem: new Set(callbacks.map(value => value.renderItem)).size,
                extraData: new Set(callbacks.map(value => value.extraData)).size,
                catchUpOverlay: new Set(callbacks.map(value => value.catchUpOverlay)).size,
            }).toEqual({ onScroll: 1, onStartReached: 1, onEndReached: 1,
                onCommitLayoutEffect: 1, renderItem: 1, extraData: 1, catchUpOverlay: 1 });
        }
        // React rejects a nested update chain at 50. This also catches churn that settles just before it.
        expect(commits.current - beforeTyping).toBeLessThan(50);
    });
});

describe('Plan step disclosure in the mounted Session transcript', () => {
    it.each(['reading', 'following', 'folding'] as const)('settles plan step disclosure while %s', async (mode) => {
        const serverUrl = 'https://plan-step-disclosure.test';
        const serverId = await homes.addHome({ name: 'Plan step', serverUrl, accountId: 'plan-account' });
        homes.answer(serverId, '/v2/cursor', { body: { cursor: '0' } });
        const transcriptSettings = {
            transcriptGroupingMode: 'turns', transcriptGroupToolCalls: true, transcriptTurnToolCallsGroupStrategy: 'by_plan_step',
            toolViewTimelineChromeMode: 'activity_feed', transcriptToolCalls: 'shown',
        } as const;
        homes.answer(serverId, '/v2/account/settings', {
            body: { version: 1, content: { t: 'plain', v: transcriptSettings } },
        });
        const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        const credentials = { token: homes.findByServerUrl(serverUrl)!.token! };
        await restoreConnectionToActiveServer(credentials);
        installTranscriptGeometry(false, () => 260, true);

        const messages: Message[] = [
            { kind: 'user-text', id: 'plan-start', seq: 1, localId: null, createdAt: 1, text: 'Start the plan.' },
            ...Array.from({ length: 32 }, (_, index): Message => ({
                kind: 'agent-text', id: `plan-body-${index}`, seq: index + 2, localId: null,
                createdAt: index + 2, text: `Plan output ${index}`,
            })),
            { kind: 'agent-text', id: 'plan-tail', seq: 34, localId: null, createdAt: 34, text: 'Tail outside the step.' },
        ];
        const base = createSessionFixture({ id: 'plan-session', serverId, seq: 34, active: true, thinking: true });
        function sessionWithStatus(status: 'active' | 'complete') {
            return createSessionFixture({ ...base, metadata: { ...base.metadata!, sessionWorkStateV1: {
                v: 1, backendId: 'claude', updatedAt: 1,
                items: [{ id: 'work', kind: 'todo', origin: 'vendor', status, title: 'Review changes',
                    updatedAt: 1, startedSeq: 1, ...(status === 'complete' ? { completedSeq: 33 } : {}) }],
            } } });
        }
        const active = sessionWithStatus('active');
        storage.setState({
            sessions: { [active.id]: active },
            sessionMessages: { [active.id]: createSessionMessagesFixture({
                messageIdsOldestFirst: messages.map(message => message.id),
                messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
                isLoaded: true,
            }) },
            profileScope: { serverId, accountId: 'plan-account' },
            settings: { ...storage.getState().settings, ...transcriptSettings },
        });
        const transcript = document.createElement('div');
        container = transcript;
        document.body.appendChild(transcript);
        root = createRoot(transcript);
        async function render(session: Session) {
            await act(async () => root?.render(<InjectedAuthProvider credentials={credentials}>
                <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={serverId}>
                    <ChatList session={session} sessionSurfaceKey="plan-disclosure" onEditPendingMessage={() => {}} />
                </AppSessionTranscriptSourceProvider>
            </InjectedAuthProvider>));
            await settle();
        }
        async function settle() {
            for (let pass = 0; pass < 8; pass++) {
                await act(async () => { flushResizeObservers(); await vi.runOnlyPendingTimersAsync(); });
            }
        }
        const row = (id: string) => transcript.querySelector(`[data-testid="transcript-message-${id}"]`);
        await render(active);
        const list = transcript.querySelector('[data-testid="transcript-chat-list"]')!;
        const renderer = readMountedLegend(list);
        const scroller = renderer.getScrollableNode();
        expect(scroller).toBeInstanceOf(HTMLElement);
        const step = () => renderer.getState().data.find(item => item.kind === 'transcript-plan-step');
        expect(step()?.expanded).toBe(true);
        async function scrollToRow(index: number) {
            await act(async () => {
                scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -1200 }));
                scroller.scrollTop = renderer.getState().positionAtIndex(index);
                scroller.dispatchEvent(new Event('scroll'));
            });
            await settle();
        }
        if (mode === 'folding') {
            const headerIndex = renderer.getState().data.findIndex(item => item.kind === 'transcript-plan-step');
            // Let the virtualizer measure the leading rows before moving the reading anchor into the step.
            await scrollToRow(headerIndex + 3);
            await scrollToRow(headerIndex + 4);
            expect(renderer.getState().start).toBeGreaterThan(headerIndex);
            const header = transcript.querySelector<HTMLElement>('[data-testid="transcript-plan-step:work"]');
            expect(header).not.toBeNull();
            await act(async () => header?.click());
            await settle();
            expect(step()?.expanded).toBe(false);
            expect(renderer.getState().start).not.toBeNull();
            expect(renderer.getState().start).toBeLessThanOrEqual(headerIndex);
            expect(renderer.getState().end).toBeGreaterThanOrEqual(headerIndex);
            return;
        }
        if (mode === 'reading') {
            await scrollToRow(17);
            expect(renderer.getState().start).toBeGreaterThan(1);
            expect(row('plan-body-15'), JSON.stringify({
                range: [renderer.getState().start, renderer.getState().end], offset: scroller.scrollTop,
                mounted: [...transcript.querySelectorAll('[data-testid^="transcript-message-"]')].map(node => node.getAttribute('data-testid')).slice(0, 20),
            })).not.toBeNull();
        }
        await render(sessionWithStatus('complete'));
        if (mode === 'reading') {
            expect(row('plan-body-15'), JSON.stringify({
                offset: scroller.scrollTop,
                range: [renderer.getState().start, renderer.getState().end],
                remainingRows: renderer.getState().data.length,
            })).not.toBeNull();
            expect(step()?.expanded).toBe(true);
        } else {
            expect(step()?.expanded).toBe(false);
            expect(row('plan-body-15')).toBeNull();
            expect(row('plan-tail')).not.toBeNull();
        }
    });
});
