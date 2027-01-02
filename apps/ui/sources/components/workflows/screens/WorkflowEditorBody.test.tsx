import { paneUiState } from '@/sync/domains/state/filePaneUiState';
import * as React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import {
    applyComposerPresentationTransaction,
    createComposerPresentationHostHandlers,
    readComposerPresentationSnapshot,
    readMountedComposerPresentationSnapshot,
} from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { ScopedAuthoringComposer } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import type { PluginUiHostApiRequestEnvelopeV1 } from '@happier-dev/protocol/plugins/ui';
import { renderScreen as renderTestScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { serveAccountHomes, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { ModalProvider, useModal } from '@/modal/ModalProvider';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowInputDefinition, WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import { useWorkflowEditorHistory } from '../editor/useWorkflowEditorHistory';
import { DEFINITION as RECORDING_DEFINITION } from '../editor/recordFromHere/recordFromHere.testHelpers';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { AppPaneProvider, useAppPaneContext } from '@/components/appShell/panes/AppPaneProvider';
import { AppPaneScopeHost } from '@/components/appShell/panes/AppPaneScopeHost';
import { PresentedDetailNavigationProvider } from '@/components/appShell/rightSidebar/usePresentedDetailNavigation';
import { getStorage } from '@/sync/domains/state/storageStore';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { AgentInput } from '@/components/sessions/agentInput';
import { createDeferred, invokeTestInstanceHandler, withPopoverWebGlobals } from '@/dev/testkit';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { flattenTestStyle, reportPopoverContentLayout } from '@/dev/testkit/harness/popoverHarness';
import { KeyboardShortcutProvider, useKeyboardCommand, type KeyboardCommandId } from '@/keyboard';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { getVitestNodeBuiltin } from '@/dev/vitestNodeBuiltins';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { NativeComposerInputHandle } from '@/components/ui/forms/nativeComposerInput';
import { createRenderCommitCounter } from '@/dev/testkit/performance/counts';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';

const editorCosts = vi.hoisted(() => ({
    views: new Map<string, ReturnType<typeof createRenderCommitCounter>>(),
    composers: new Set<ReturnType<typeof createRenderCommitCounter>>(),
}));

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

type BrowserDocumentBoundary = Readonly<{ window: Readonly<{ document: Document; HTMLElement: typeof HTMLElement; Image: typeof Image; close(): void }> }>;
const { createRequire } = getVitestNodeBuiltin<typeof import('node:module')>('node:module');
const jsdomModule: unknown = createRequire(import.meta.url)('jsdom');
if (typeof jsdomModule !== 'object' || jsdomModule === null || !('JSDOM' in jsdomModule)
    || typeof jsdomModule.JSDOM !== 'function') throw new Error('Browser document SDK unavailable');
// jsdom has no package-owned TS declarations here; narrow its external constructor only.
const BrowserDocument = jsdomModule.JSDOM as new (html: string) => BrowserDocumentBoundary;
let announcementDocument: BrowserDocumentBoundary | undefined;
let announcementWrites: MockInstance<(value: string | null) => void>;
function readAnnouncements() {
    return announcementWrites.mock.calls.map(([value]) => value)
        .filter((value): value is string => typeof value === 'string' && value.length > 0);
}
const promptFocus = vi.fn();
/** Selections the real composer applies to its native input (an OS boundary). */
const promptSelection = vi.fn();
const bindingBoundaries: Array<() => Promise<void>> = [];
const retireEditorContents: Array<() => Promise<void>> = [];
let executeWorkflowCommand: (commandId: KeyboardCommandId) => boolean = () => false;
let restoreKeyboardWindow: (() => void) | undefined;
// The react-native mock is evaluated during the hoisted imports, so the window it reads is hoisted with it.
const viewport = vi.hoisted(() => ({ window: { width: 1200, height: 800 }, statusBar: 0 }));
// These are fixture inputs to the real storage/pane owners, not pane decisions.
const paneState = {
    detailsAvailable: true,
    rightOpen: false,
};

function InitialPaneState({ children }: React.PropsWithChildren) {
    const { dispatch } = useAppPaneContext();
    const initiallyOpen = React.useRef(paneState.rightOpen).current;
    React.useLayoutEffect(() => {
        if (initiallyOpen) dispatch({ type: 'openRight', scopeId: 'workflow-editor', tabId: 'workflow-flow' });
    }, [dispatch, initiallyOpen]);
    return <>{children}</>;
}

function ObserveKeyboardCommands() {
    executeWorkflowCommand = useKeyboardCommand();
    return null;
}

type ModalEntries = ReturnType<typeof useModal>['state']['modals'];
function ObserveModalEntries({ observe }: Readonly<{ observe: (entries: ModalEntries) => void }>) {
    observe(useModal().state.modals);
    return null;
}

async function renderScreen(element: React.ReactElement, options?: Parameters<typeof renderTestScreen>[1]) {
    getStorage().setState({ localSettings: { ...getStorage().getState().localSettings,
        uiMultiPanePanelsEnabled: paneState.detailsAvailable } });
    const SuppliedWrapper = options?.wrapper;
    let modalEntries: ModalEntries = [];
    const observeModals = (entries: ModalEntries) => { modalEntries = entries; };
    const wrapper = ({ children }: React.PropsWithChildren) => <InjectedAuthProvider credentials={null}><ModalProvider>
        <ObserveModalEntries observe={observeModals} /><KeyboardShortcutProvider handlers={{}}>
        <ObserveKeyboardCommands /><AppPaneProvider><PresentedDetailNavigationProvider><InitialPaneState>
        {SuppliedWrapper ? <SuppliedWrapper>{children}</SuppliedWrapper> : children}
    </InitialPaneState></PresentedDetailNavigationProvider></AppPaneProvider></KeyboardShortcutProvider></ModalProvider></InjectedAuthProvider>;
    const screen = await renderTestScreen(element, { ...options, wrapper, createNodeMock: nativeElement => {
        const supplied = options?.createNodeMock?.(nativeElement);
        if (supplied !== null && supplied !== undefined) return supplied;
        // Test Renderer supplies no host geometry. Real Popovers need the same
        // anchor measurements the browser supplies before their controls are usable.
        if (nativeElement.type === 'View' || nativeElement.type === 'Pressable') return {
            addEventListener() {},
            removeEventListener() {},
            getBoundingClientRect: () => ({ left: 100, top: 100, width: Math.min(600, viewport.window.width), height: 40 }),
            measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) =>
                callback(100, 100, Math.min(600, viewport.window.width), 40),
        };
        // Native text refs are an OS boundary. The real AgentInput and
        // MultiTextInput own focus requests, restored selection and edits.
        if (nativeElement.type !== 'TextInput' && nativeElement.type !== 'HappierComposerInput') return null;
        const input = { focus: promptFocus, blur: () => {}, setSelection: promptSelection, setTextAndSelection: () => {},
            offsetAtPoint: async () => null, setDropCaret: () => {} } satisfies NativeComposerInputHandle;
        return {
            ...input,
            setNativeProps: () => {},
            measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) =>
                callback(0, 0, viewport.window.width, 0),
        };
    } });
    let retired = false;
    const retireContent = async () => {
        if (retired) return;
        retired = true;
        // The app's global providers outlive route contents. Retire the editor
        // while the real Modal manager still holds its presentation custody.
        await screen.update(<></>);
    };
    retireEditorContents.push(retireContent);
    const settlePopoverLayout = async () => {
        await act(async () => { reportPopoverContentLayout(screen, { width: Math.min(360, viewport.window.width), height: 320 }); });
        await flushHookEffects({ cycles: 2, frames: 1 });
    };
    return { ...screen, visibleModals: () => modalEntries.filter(entry => 'visible' in entry && entry.visible === true), retireContent,
        pressByTestIdAsync: async (testID: string) => {
            await settlePopoverLayout();
            await screen.pressByTestIdAsync(testID);
            await settlePopoverLayout();
        },
        unmount: async () => { await retireContent(); await screen.unmount(); } };
}

function stepComposer(screen: Awaited<ReturnType<typeof renderScreen>>, blockId: string) {
    const composer = screen.findAllByType(AgentInput).find(node => node.props.composerRef?.blockId === blockId);
    if (composer === undefined) throw new Error(`No mounted step composer ${blockId}`);
    return composer;
}

function composerProps(screen: Awaited<ReturnType<typeof renderScreen>>, blockId: string): React.ComponentProps<typeof AgentInput> {
    // The renderer erases props types; selecting the actual component establishes this boundary.
    return stepComposer(screen, blockId).props as React.ComponentProps<typeof AgentInput>;
}

function stepComposerRef(screen: Awaited<ReturnType<typeof renderScreen>>, blockId: string) {
    const ref = composerProps(screen, blockId).composerRef;
    if (ref?.kind !== 'workflowAuthoring') throw new Error(`Wrong composer address for ${blockId}`);
    return ref;
}

function stepDocumentRef(screen: Awaited<ReturnType<typeof renderScreen>>, blockId: string) {
    const composer = screen.findAllByType(ScopedAuthoringComposer).find(node => node.props.custody.ref.blockId === blockId);
    if (!composer) throw new Error(`No addressed step document ${blockId}`);
    return (composer.props as React.ComponentProps<typeof ScopedAuthoringComposer>).custody.ref;
}

const MACHINE_COMPOSER_SCOPE = {
    kind: 'machine' as const,
    machineId: 'machine-1',
    serverId: 'server-a',
    directory: '/Users/me/project',
    machineHomeDir: '/Users/me',
};

vi.mock('react-native', async () => {
    const React = await import('react');
    const { createRenderCommitCounter, useRenderCommitCounter } = await import('@/dev/testkit/performance/counts');
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const native = await createReactNativeWebMock({
        useWindowDimensions: () => viewport.window,
    });
    // Observe executions and layout commits at the native boundary. The real
    // editor, menus, composers, inspector and store subscriptions run beneath it.
    const View = React.forwardRef<React.ComponentRef<typeof native.View>, React.ComponentProps<typeof native.View>>((props, ref) => {
        const counter = React.useMemo(() => {
            const value = createRenderCommitCounter();
            if (props.testID) editorCosts.views.set(props.testID, value);
            if (props.testID === 'agent-input-composer') editorCosts.composers.add(value);
            return value;
        }, [props.testID]);
        useRenderCommitCounter(counter);
        return React.createElement(native.View, { ...props, ref });
    });
    return { ...native, View };
});
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key) });
});
// Native recycling is the boundary; the real SelectionList owns its rows and selection.
vi.mock('@legendapp/list/react-native', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/legendList')).createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(), renderItems: true,
    }).module);
// Native navigation/focus is a system boundary.
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});
// Native DOM presentation is external; the Modal registry, custody and components stay real.
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
// The renderer has no DOM roots. Keep the actual modal body below the portal SDK boundary.
vi.mock('@/utils/web/reactDomCjs', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/web/reactDomCjs')>()),
    requireReactDOM: () => ({ createPortal: (children: React.ReactNode) => children }),
}));

beforeEach(() => {
    // A fresh page starts closed; earlier Flow cases persist their real pane intents.
    paneUiState.remove('workflow-editor');
    // Observe browser DOM writes below the real live-region/announcement owner.
    announcementDocument = new BrowserDocument('<!doctype html><html><body></body></html>');
    const document = announcementDocument.window.document;
    const region = document.createElement('div');
    region.setAttribute('data-happier-live-region', 'true');
    document.body.appendChild(region);
    announcementWrites = vi.spyOn(region, 'textContent', 'set');
    vi.stubGlobal('document', document);
    vi.stubGlobal('HTMLElement', announcementDocument.window.HTMLElement);
    promptFocus.mockClear();
    executeWorkflowCommand = () => false;
    restoreKeyboardWindow = withPopoverWebGlobals();
    viewport.window = { width: 1200, height: 800 };
    viewport.statusBar = 0;
    paneState.detailsAvailable = true;
    paneState.rightOpen = false;
    getStorage().setState({ settings: settingsDefaults, localSettings: localSettingsDefaults });
});

// Module transform is paid once, outside any single case's time budget.
beforeAll(async () => {
    await loadSyncSingletonForTests();
    await loadHarness();
}, 300_000);

afterEach(async () => {
    for (const retire of retireEditorContents.splice(0)) await retire();
    await standardCleanup();
    paneUiState.remove('workflow-editor');
    for (const dispose of bindingBoundaries.splice(0)) await dispose();
    restoreKeyboardWindow?.();
    announcementDocument?.window.close();
    announcementDocument = undefined;
    vi.unstubAllGlobals();
});

async function bindingHome() {
    const boundary = await serveActionHomes({ homes: [{ key: 'workflow', serverUrl: 'https://workflow-binding.test', accountId: 'account-a' }], route: () => undefined });
    bindingBoundaries.push(() => boundary.dispose());
    return { serverId: boundary.homes.workflow!.id, accountId: 'account-a' };
}

const AGENT_TARGET = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };

async function loadHarness() {
    const body = await import('./WorkflowEditorBody');
    const draftModule = await import('@/sync/domains/workflows/workflowEditorDraft');
    const edits = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
    const authoring = await import('@/sync/domains/workflows/workflowAuthoring');
    const store = await import('../editor/workflowEditorDraftStore');
    /** A host that keeps its draft in React state, as these tests do, hands the body its store. */
    function ControlledWorkflowEditorBody(props: Omit<React.ComponentProps<typeof body.WorkflowEditorBody>, 'draftStore'> & Readonly<{ draft: WorkflowEditorDraft }>) {
        const { draft, ...rest } = props;
        return React.createElement(body.WorkflowEditorBody, { ...rest, draftStore: store.useControlledWorkflowEditorDraftStore(draft) });
    }
    return { ...body, ...draftModule, ...edits, ...authoring, ...store, WorkflowEditorBody: ControlledWorkflowEditorBody, StoreWorkflowEditorBody: body.WorkflowEditorBody };
}

type Harness = Awaited<ReturnType<typeof loadHarness>>;

function buildDraft(harness: Harness, overrides: Partial<{ name: string; text: string }> = {}) {
    const base = harness.setWorkflowDefaultField(
        harness.createWorkflowEditorDraft({
            draftId: 'draft-1',
            name: overrides.name ?? 'Review',
            blocks: [{
                kind: 'step',
                id: 'analyze',
                document: { text: overrides.text ?? 'Analyze the repository', references: [], attachments: [] },
                input: [],
                result: { kind: 'text' },
            }],
        }),
        'agentTarget',
        AGENT_TARGET,
    );
    return base;
}

/** The SegmentedChoiceItem element behind a Conversation or Workspace segmented choice's test id prefix. */
function segmentedField(screen: Awaited<ReturnType<typeof renderScreen>>, testIDPrefix: string) {
    const match = screen.findAll((node) => node.props?.testIDPrefix === testIDPrefix && Array.isArray(node.props?.options)
        && typeof node.props?.onChange === 'function')[0];
    // On a card's label track the same choice is the segmented bar beside its label.
    const bar = match === undefined ? screen.findAll((node) => node.props?.testIDPrefix === testIDPrefix && Array.isArray(node.props?.tabs)
        && typeof node.props?.onSelectTab === 'function')[0] : undefined;
    if (bar !== undefined) return { props: { options: bar.props.tabs, value: bar.props.activeTabId, onChange: bar.props.onSelectTab } } as never;
    if (match === undefined) throw new Error(`No segmented choice ${testIDPrefix}`);
    return match as unknown as { props: {
        options: ReadonlyArray<Readonly<{ id: string; label: string; unavailableReason?: string }>>;
        value: string; subtitle?: unknown; onChange: (id: string) => void;
    } };
}

/** The DropdownMenu element (not its host View) behind a field-select test id. */
function dropdownField(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) {
    const match = screen.findAll((node) => node.props?.testID === testID && typeof node.props?.onSelect === 'function')[0];
    if (match === undefined) throw new Error(`No field select ${testID}`);
    return match as unknown as { props: { items: ReadonlyArray<Readonly<Record<string, unknown>>>; selectedId: string; onSelect: (id: string) => void } };
}

const OPEN_SETTINGS_GROUPS: ReadonlyMap<string, boolean> = new Map([
    ['agent', true], ['conversation', true], ['result', true], ['where', true],
    // A step's own "Where it runs" group is recorded per step.
    ['block:analyze:where', true],
]);

it.each(['session', 'detached_run'] as const)('shows the read-only execution target %s as a value and keeps the writable chooser (M7)', async executionTarget => {
    const harness = await loadHarness();
    const { resolveWorkflowRunAsTargets } = await import('../run/workflowRunAsTargets');
    const onChangeExecutionTarget = vi.fn();
    // "Each step runs in" is How and where it runs' row (owner 2026-11-15).
    const props = { executionTarget, runAsTargets: resolveWorkflowRunAsTargets({ detachedExecutionRun: 'supported' }), onChangeExecutionTarget };
    const screen = await renderBody(harness, { ...props, documentPresentation: { editable: false } });
    // A new workflow opens the card.
    expect(screen.findByTestId('workflow-editor-run-as-readonly')).not.toBeNull();
    expect(screen.getTextContent()).toContain('workflows.page.sections.runsInRow');
    expect(screen.getTextContent()).toContain(executionTarget === 'session'
        ? 'workflows.page.sections.aSession' : 'workflows.page.sections.aBackgroundRun');
    expect(screen.findByTestId('workflow-editor-run-as:session')).toBeNull();
    expect(screen.findByTestId('workflow-editor-run-as:detached_run')).toBeNull();
    expect(onChangeExecutionTarget).not.toHaveBeenCalled();
    await screen.unmount();

    const editable = await renderBody(harness, props);
    expect(editable.findByTestId('workflow-editor-run-as-readonly')).toBeNull();
    expect(editable.findByTestId('workflow-editor-run-as:session')).not.toBeNull();
    expect(editable.findByTestId('workflow-editor-run-as:detached_run')).not.toBeNull();
    const nextTarget = executionTarget === 'session' ? 'detached_run' : 'session';
    await editable.pressByTestIdAsync(`workflow-editor-run-as:${nextTarget}`);
    expect(onChangeExecutionTarget).toHaveBeenCalledWith(nextTarget);
});

it('keeps closed workflow and step summaries on the exact admitted Home name without chooser options', async () => {
    const harness = await loadHarness();
    const { WorkflowInspector } = await import('../editor/WorkflowInspector');
    const { WorkflowContinuityControls } = await import('../editor/WorkflowContinuityControls');
    const { WorkflowAccountLifetimeProvider } = await import('../workflowAccountScope');
    const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const { createSessionFixture } = await import('@/dev/testkit');
    const homes = await serveAccountHomes({ homes: [
        { key: 'addressed', serverUrl: 'https://workflow-summary-addressed.test', accountId: 'summary-addressed' },
        { key: 'focused', serverUrl: 'https://workflow-summary-focused.test', accountId: 'summary-focused' },
    ], route: request => ['/v2/sessions', '/v2/sessions/active', '/v2/sessions/archived'].includes(request.path)
        ? Response.json({ sessions: [], nextCursor: null, hasNext: false }) : undefined });
    bindingBoundaries.push(() => homes.dispose());
    const serverId = homes.homes.addressed!.id;
    const sessionId = 'selected-summary';
    const addressed = createSessionFixture({ id: sessionId, serverId, metadata: {
        ...createSessionFixture().metadata!, name: 'Addressed name', machineId: 'machine-1',
    } });
    const focused = { ...addressed, serverId: homes.homes.focused!.id, metadata: { ...addressed.metadata!, name: 'Wrong Home name' } };
    getStorage().setState({ isDataReady: true, sessions: { [sessionId]: focused },
        sessionListRowsByServerId: { [serverId]: { [sessionId]: addressed }, [focused.serverId!]: { [sessionId]: focused } } });
    const draft = harness.setWorkflowDefaultField(buildDraft(harness), 'conversation', { kind: 'existing_session', sessionId, machineId: 'machine-1' });
    let bound = false;
    let firstBinding: ReturnType<typeof useServerCredentialAccountScopeBinding>['binding'] = null;
    function Summary({ admitted, retained = false }: { admitted: boolean; retained?: boolean }) {
        const { binding } = useServerCredentialAccountScopeBinding(serverId);
        bound = Boolean(binding);
        if (binding && !firstBinding) firstBinding = binding;
        const props = { draft, onChange: () => {}, existingSessions: [{ sessionId, machineId: 'machine-1', label: 'Stale option name' }],
            machineName: 'Studio', documentEditable: false };
        return <WorkflowAccountLifetimeProvider value={admitted ? (retained ? firstBinding : binding) ?? null : null}>
            <WorkflowInspector {...props} subject={{ kind: 'block', blockId: 'analyze' }} presentation="popover" testIDPrefix="closed-step" />
            <WorkflowContinuityControls draft={draft} conversation={undefined} workspace={undefined}
                inherited={{ conversation: draft.defaults.conversation, workspace: draft.defaults.workspace }}
                existingSessions={props.existingSessions} onChangeConversation={() => {}}
                testIDPrefix="closed-inherited" />
        </WorkflowAccountLifetimeProvider>;
    }
    const screen = await renderScreen(<Summary admitted />);
    await waitForHomeGovernance(() => expect(bound).toBe(true));
    expect(screen.getTextContent()).toContain('Addressed name');
    expect(screen.getTextContent()).not.toContain('Wrong Home name');
    expect(screen.getTextContent()).not.toContain('Stale option name');
    await act(async () => { getStorage().setState(state => ({ sessionListRowsByServerId: {
        ...state.sessionListRowsByServerId, [serverId]: { [sessionId]: { ...addressed, metadata: { ...addressed.metadata!, name: 'Current addressed name' } } },
    } })); });
    expect(screen.getTextContent()).toContain('Current addressed name');
    expect(screen.getTextContent()).not.toContain('Wrong Home name');
    expect(screen.getTextContent()).not.toContain('Stale option name');
    const locked = { ...addressed, metadata: null, ownerMetadataView: null, encryptionMode: 'e2ee' as const,
        encryptedContentAvailability: 'encrypted_content_unavailable' as const };
    await act(async () => { getStorage().setState(state => ({ sessionListRowsByServerId: {
        ...state.sessionListRowsByServerId, [serverId]: { [sessionId]: locked },
    } })); });
    expect(screen.getTextContent()).not.toContain('Current addressed name');
    expect(screen.getTextContent()).not.toContain('Stale option name');
    expect(screen.getTextContent()).not.toContain('Wrong Home name');
    await act(async () => { getStorage().setState(state => ({ sessionListRowsByServerId: {
        ...state.sessionListRowsByServerId, [serverId]: {},
    } })); });
    expect(screen.getTextContent()).not.toContain('Stale option name');
    expect(screen.getTextContent()).not.toContain('Wrong Home name');
    await act(async () => { getStorage().setState(state => ({ sessionListRowsByServerId: {
        ...state.sessionListRowsByServerId, [serverId]: { [sessionId]: addressed },
    } })); });
    await screen.update(<Summary admitted retained />);
    await act(async () => { await homes.switchAccount('addressed', 'summary-replacement'); });
    await waitForHomeGovernance(() => expect(firstBinding?.isCurrent()).toBe(false));
    expect(screen.getTextContent()).not.toContain('Addressed name');
    expect(screen.getTextContent()).not.toContain('Stale option name');
    expect(screen.getTextContent()).not.toContain('Wrong Home name');
    await screen.update(<Summary admitted={false} />);
    expect(screen.getTextContent()).not.toContain('Current addressed name');
    expect(screen.getTextContent()).not.toContain('Wrong Home name');
    expect(screen.getTextContent()).not.toContain('Stale option name');
    await screen.unmount();
});

async function renderBody(
    harness: Harness,
    overrides: Record<string, unknown> = {},
    renderOptions?: Parameters<typeof renderScreen>[1],
) {
    const draft = (overrides.draft as ReturnType<typeof buildDraft>) ?? buildDraft(harness);
    function Body() {
        const [selected, select] = React.useState<string | null>(null);
        const [view, changeView] = React.useState<React.ComponentProps<typeof harness.WorkflowEditorBody>['view']>('steps');
        return React.createElement(harness.WorkflowEditorBody, {
            draft,
            onChange: () => {},
            machineName: 'Mac Studio',
            composerScope: MACHINE_COMPOSER_SCOPE,
            onCustomizeBlock: () => {},
            // Content cases read settings rows; the quiet-by-default rule has its own case.
            inspectorGroupDisclosure: OPEN_SETTINGS_GROUPS,
            ...overrides,
            view: overrides.view ?? view,
            onChangeView: (next: 'steps' | 'flow') => {
                changeView(next);
                (overrides.onChangeView as ((view: 'steps' | 'flow') => void) | undefined)?.(next);
            },
            selectedBlockId: overrides.selectedBlockId ?? selected,
            onSelectBlock: (blockId: string | null) => {
                select(blockId);
                (overrides.onSelectBlock as ((id: string | null) => void) | undefined)?.(blockId);
            },
        } as never);
    }
    return renderScreen(
        <SafeAreaInsetsContext.Provider value={{ top: viewport.statusBar, right: 0, bottom: 0, left: 0 }}><Body /></SafeAreaInsetsContext.Provider>,
        renderOptions,
    );
}

it('keeps Stop and the path to Answer on the active Test while inspecting an older Output', async () => {
    viewport.window = { width: 1440, height: 900 };
    const harness = await loadHarness();
    const { chooseDropdownMenuItem } = await import('@/dev/testkit/harness/dropdownMenuHarness');
    const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const {
        createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunRecentSummaryFixture, createWorkflowRunSummaryFixture,
    } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { WORKFLOW_RUN_STORAGE_HTTP_PATH } = await import('@happier-dev/protocol/workflows/workflowRunStorageV1');
    const { WorkflowRunSourceSummariesResultV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
    const sourceArtifactId = 'cbbcb168-dc5e-49fe-8d89-aa7be8e19a63';
    const ownerAccountId = 'test-output-account';
    const current = createWorkflowRunSummaryFixture({ id: 'active-test', sourceArtifactId, ownerAccountId,
        state: 'waiting_for_review', attentionRequired: true, invocationAttentionRequired: true, origin: { kind: 'direct' } });
    const earlier = createWorkflowRunSummaryFixture({ id: 'older-output', sourceArtifactId, ownerAccountId,
        state: 'succeeded', origin: { kind: 'direct' } });
    const definition = createWorkflowDefinitionFixture({ defaults: { agentTarget: AGENT_TARGET } });
    const snapshot = await createWorkflowRunListStorageFixture({ runs: [current, earlier], definition });
    const lastRun = createWorkflowRunRecentSummaryFixture({ runId: earlier.id, state: earlier.state });
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const features = createRootLayoutFeaturesResponse();
    const home = await serveActionHomes({
        homes: [{ key: 'output', serverUrl: 'https://workflow-test-output.test', accountId: ownerAccountId, currentAccount: true }],
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json({ ...features, features: { ...features.features, workflows: { enabled: true },
                    automations: { ...features.features.automations, enabled: true } } });
            }
            if (request.path !== WORKFLOW_RUN_STORAGE_HTTP_PATH) {
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            }
            const input = request.body as { operation?: string; runId?: string };
            if (input.operation === 'summaries') return Response.json(WorkflowRunSourceSummariesResultV1Schema.parse({ summaries: [{
                sourceArtifactId, lastRun: { ...lastRun, createdAt: earlier.createdAt, startedAt: earlier.createdAt,
                    finishedAt: earlier.updatedAt, canEdit: true }, recent: [lastRun], needsYouCount: 0, needsYouRunId: null,
            }], remainingSourceArtifactIds: [] }));
            const run = snapshot.runs.find(candidate => candidate.id === input.runId);
            if (run === undefined) return undefined;
            const keyCensus = snapshot.keyCensusByRunId[run.id];
            if (input.operation === 'run-key.census') return Response.json(keyCensus);
            if (input.operation === 'get') return Response.json({ run, keyCensus,
                displayEnvelope: snapshot.displayEnvelopesByRunId[run.id],
                acceptedEnvelope: snapshot.acceptedEnvelopesByRunId[run.id], checkpointEnvelope: null, resultEnvelope: null });
            if (input.operation === 'invocations.list') return Response.json({ invocations: [], parentRevision: run.revision, keyCensus,
                progressEnvelopesByInvocationId: {} });
            return undefined;
        },
    });
    bindingBoundaries.push(() => home.dispose());
    const draft = buildDraft(harness);
    function Editor() {
        const { binding } = useServerCredentialAccountScopeBinding(home.homes.output!.id);
        return <harness.WorkflowEditorBody draft={draft} onChange={() => {}} machineName="Mac Studio"
            composerScope={MACHINE_COMPOSER_SCOPE} view="steps" onChangeView={() => {}} onSave={() => {}}
            selectedBlockId="analyze" onSelectBlock={() => {}} onCustomizeBlock={() => {}}
            currentWorkflowRef={sourceArtifactId} accountLifetime={binding} testRunId={current.id} testRunDefinition={definition} />;
    }
    const browser = announcementDocument!.window.document.defaultView!;
    vi.stubGlobal('Image', browser.Image);
    vi.stubGlobal('MutationObserver', browser.MutationObserver);
    const screen = await renderScreen(<Editor />, {
        createNodeMock: node => {
            if (node.type !== 'View' && node.type !== 'Pressable') return null;
            const host = browser.document.createElement('div');
            host.getBoundingClientRect = () => new browser.DOMRect(100, 100, 600, 40);
            return host;
        },
    });
    try {
        const bar = 'workflow-editor-test-run-bar';
        const picker = 'workflow-editor-step-io-select-run';
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId(`${bar}-stop`)).not.toBeNull();
            expect(screen.findByTestId(`${bar}-needs-you`)).not.toBeNull();
        });
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        await waitForHomeGovernance(() => expect(screen.findByTestId(picker)).not.toBeNull());
        await chooseDropdownMenuItem(screen, picker, earlier.id);
        expect(screen.findByTestId('workflow-editor-step-io-output-pane')).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.run.stepIo.lastRun');
        expect(screen.findByTestId(`${bar}-stop`)).not.toBeNull();
        expect(screen.findByTestId(`${bar}-needs-you`)).not.toBeNull();
    } finally { await screen.unmount(); }
});

it('names a saved cloud computer and the code it brings in the header, never the person\'s own computer', async () => {
    const harness = await loadHarness();
    const preset = { kind: 'preset' as const, homeId: 'home-cloud', presetId: 'cloud' };
    const render = (projectTarget: Record<string, unknown>) => renderBody(harness, { onRunNow: () => {}, projectTarget });
    const own = await render({ machineId: 'machine-1', directory: '/Users/me/shop' });
    expect(own.getTextContent()).toContain('shop · Mac Studio');
    await own.unmount();
    const cloud = await render({ machineId: 'machine-1', directory: '/Users/me/shop', sessionPlacement: preset });
    expect(cloud.getTextContent()).toContain('managedMachines.picker.newMachine');
    expect(cloud.getTextContent()).not.toContain('Mac Studio');
    expect(cloud.getTextContent()).not.toContain('shop');
    await cloud.unmount();
});

it('detail-navigation.T1/T2/T6 keeps the editor draft and undo across page and companion selection without Save or Start', async () => {
    const home = await serveActionHomes({ homes: [{ key: 'navigation', serverUrl: 'https://workflow-navigation.test', accountId: 'navigation-account' }],
        route: request => createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined });
    bindingBoundaries.push(() => home.dispose());
    const harness = await loadHarness();
    const catalog = await import('@/components/appShell/rightSidebar/detailNavigationItems');
    const resolve = vi.spyOn(catalog, 'resolveDetailNavigationItems');
    const { readShellColumnActionOwner } = await import('@/sync/ops/actions/scopeActionFamily');
    const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const save = vi.fn();
    const start = vi.fn();
    let edit: () => void = () => {};
    let undo: () => void = () => {};
    const current: { draft: WorkflowEditorDraft | null } = { draft: null };
    let bound = false;
    function Editor() {
        const { binding } = useServerCredentialAccountScopeBinding(home.homes.navigation!.id);
        bound = Boolean(binding);
        const [draft, setDraft] = React.useState(() => buildDraft(harness));
        const history = useWorkflowEditorHistory<WorkflowEditorDraft>('navigation', setDraft);
        current.draft = draft;
        edit = () => {
            const next = { ...draft, name: 'Edited without saving' };
            history.record(draft, next, 'Rename');
            setDraft(next);
        };
        undo = history.controls.undo;
        const [view, setView] = React.useState<React.ComponentProps<typeof harness.WorkflowEditorBody>['view']>('steps');
        return <harness.WorkflowEditorBody accountLifetime={binding} draft={draft} onChange={setDraft}
            history={history.controls} machineName="Mac Studio" composerScope={MACHINE_COMPOSER_SCOPE}
            selectedBlockId={null} onSelectBlock={() => {}} onCustomizeBlock={() => {}}
            view={view} onChangeView={setView} onSave={save} onRunNow={start} />;
    }
    const screen = await renderScreen(<Editor />);
    await vi.waitFor(() => expect(bound).toBe(true));
    await act(async () => edit());
    // Canvas | List | Sentence (lab wcv2 FD1).
    expect(readShellColumnActionOwner('main')?.tabs).toEqual(['flow', 'steps', 'sentence']);
    await screen.pressByTestIdAsync('workflow-editor-view:flow');
    expect(readShellColumnActionOwner('main')?.activeTab).toBe('flow');
    expect(screen.findAllByTestId('workflow-editor-flow-node-analyze').length).toBeGreaterThan(0);
    // Workflow settings is no companion (owner 2026-11-15): the side column offers Flow only.
    expect(readShellColumnActionOwner('side')?.tabs ?? []).not.toContain('settings');
    // Workflow settings live in How and where it runs (round 1116b): no settings control or popover.
    expect(screen.findByTestId('workflow-editor-how-where-settings')).toBeNull();
    expect(readShellColumnActionOwner('main')?.activeTab).toBe('flow');
    expect(current.draft?.name).toBe('Edited without saving');
    await act(async () => undo());
    expect(current.draft?.name).toBe('Review');
    expect(save).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(resolve).toHaveBeenCalledTimes(1);
    await screen.unmount();
});

async function selectColumnTab(column: 'main' | 'side', tab: string) {
    const { invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
    await act(async () => {
        expect(await invokeScopeAction('shell.column.set', { column, visible: true, tab })).toEqual({ ok: true });
    });
}

/** Use the shared page Action; selecting a picture is still the real document control. */
async function selectPromptRow(screen: Awaited<ReturnType<typeof renderScreen>>, blockId: string) {
    const nodeID = `workflow-editor-flow-node-${blockId}`;
    const openedFlow = screen.findHostByTestId(nodeID) === null;
    if (openedFlow) await selectColumnTab(paneState.detailsAvailable ? 'side' : 'main', 'flow');
    await screen.pressByTestIdAsync(nodeID);
    // A pressed Canvas step opens in its Step I/O overlay; closing it leaves the row selected, as a picture.
    if (screen.findHostByTestId('workflow-editor-step-io-close') !== null) await screen.pressByTestIdAsync('workflow-editor-step-io-close');
    if (openedFlow) await selectColumnTab(paneState.detailsAvailable ? 'side' : 'main', paneState.detailsAvailable ? 'flow' : 'steps');
    await flushHookEffects();
}

it.each([1440, 390])('opens the debugged step automatically at %s px and lets the author close it', async width => {
    viewport.window = { width, height: 900 };
    paneState.detailsAvailable = width > 390;
    const harness = await loadHarness();
    const screen = await renderBody(harness, { debugRun: {
        runId: 'failed-run', fromOccurrencePath: { blockId: 'analyze', scope: [] }, sourceAttemptId: 'failed-attempt',
    } });
    expect(screen.findHostByTestId('workflow-editor-step-io-close')).not.toBeNull();
    // Beside its output, the failed step is read where it is written.
    if (width === 1440) expect(screen.findHostByTestId('workflow-editor-step-io-centre-tabs:step')?.props.accessibilityState?.selected
        ?? screen.findHostByTestId('workflow-editor-step-io-centre-tabs:step')?.props['aria-selected']).toBe(true);
    // A phone opens the step as a page pushed over the workflow (I08): its way out is Back, named for the workflow.
    const backText = screen.findHostByTestId('workflow-editor-step-io-close')
        ?.findAll((node) => typeof node.props?.children === 'string').map((node) => node.props.children as string) ?? [];
    expect(backText.includes('Review')).toBe(width === 390);
    await screen.pressByTestIdAsync('workflow-editor-step-io-close');
    expect(screen.findHostByTestId('workflow-editor-step-io-close')).toBeNull();
    await screen.unmount();
});

it.each([1440, 390])('records from an open step of a test at %s px, and Cancel leads back to that step with the draft unchanged', async width => {
    viewport.window = { width, height: 900 };
    paneState.detailsAvailable = width > 390;
    const harness = await loadHarness();
    const onChange = vi.fn();
    const draft = { ...buildDraft(harness), ...RECORDING_DEFINITION, name: 'Renaming' };
    const accountLifetime = { scope: { serverId: 'home', accountId: 'alice' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
    const screen = await renderBody(harness, { draft, onChange, accountLifetime, projectTarget: { machineId: 'machine-1', directory: '/work/ledger' },
        debugRun: { runId: 'failed-run', fromOccurrencePath: { blockId: 'second', scope: [] }, sourceAttemptId: 'failed-attempt' } });
    await screen.pressByTestIdAsync('workflow-editor-step-io-record');
    expect(screen.findHostByTestId('workflow-editor-recording')).not.toBeNull();
    expect(screen.findHostByTestId('workflow-editor-step-io-close')).toBeNull();
    // The first press stops the steps before it; a computer that doesn't answer holds nobody here.
    await screen.pressByTestIdAsync('workflow-editor-recording-cancel');
    if (screen.findHostByTestId('workflow-editor-recording') !== null) await screen.pressByTestIdAsync('workflow-editor-recording-cancel');
    await vi.waitFor(() => expect(screen.findHostByTestId('workflow-editor-step-io-close')).not.toBeNull());
    expect(screen.findHostByTestId('workflow-editor-recording')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    await screen.unmount();
});

it('keeps a failed child Workflow occurrence distinct from a same-id step in the editor', async () => {
    const harness = await loadHarness();
    const screen = await renderBody(harness, { debugRun: {
        runId: 'failed-child-run', sourceAttemptId: 'failed-child-attempt',
        fromOccurrencePath: { blockId: 'analyze', scope: [{ kind: 'workflow', blockId: 'child-call' }] },
    } });
    expect(screen.findHostByTestId('workflow-editor-step-io-close')).toBeNull();
    await screen.unmount();
});

// Owner 12-14: a step without its own approval profile says the one it really gets, never a guess.
it('says on a step that its approval profile depends on how the Workflow starts, and claims nothing it has not read', async () => {
    const harness = await loadHarness();
    const COPY = 'workflows.triggers.guided.profile';
    const known = { profiles: [], machineDefaultName: null };
    const textWith = async (approvals: object) => {
        const screen = await renderBody(harness, { approvals });
        const text = screen.getTextContent();
        await screen.unmount();
        return text;
    };
    expect(await textWith({ ...known, starts: [{}, { trigger: 'builtin:external_restricted' }] })).toContain(`${COPY}.applies.dependsOnStart`);
    const unread = await textWith({ ...known, starts: null });
    expect(unread).toContain(`${COPY}.title`);
    expect(unread).not.toContain(`${COPY}.machineDefault`);
    expect(unread).not.toContain(`${COPY}.applies.`);
});

it.each(['existing_session', 'fresh'] as const)('shows which approval settings an end-handler continuation uses after a %s producer', async (kind) => {
    const harness = await loadHarness();
    const draft = buildDraft(harness);
    const step = draft.blocks[0]!;
    if (step.kind !== 'step') throw new Error('Expected an Agent step');
    const screen = await renderBody(harness, {
        approvals: { profiles: [], machineDefaultName: null, starts: [{}] },
        selectedBlockId: 'finish',
        draft: { ...draft, alwaysAtEnd: [
            { ...step, id: 'prepare', execution: { conversation: kind === 'existing_session'
                ? { kind, sessionId: 'existing', machineId: 'machine-1' } : { kind } } },
            { ...step, id: 'finish', execution: { conversation: {
                kind: 'from_step', producer: { blockId: 'prepare', scope: { kind: 'current' } },
            } } },
        ] },
    });
    const text = screen.findByTestId('workflow-editor-step-finish')?.findAll(node =>
        typeof node.props.children === 'string').map(node => node.props.children) ?? [];
    const key = 'workflows.triggers.guided.profile.applies';
    expect(text).toContain(kind === 'existing_session' ? `${key}.followsSession` : `${key}.yourSettings`);
    await screen.unmount();
});

/** A phone's step card: its press target, with the words a reader hears and sees. */
function phoneStepCard(screen: Awaited<ReturnType<typeof renderScreen>>, rowId: string) {
    const card = screen.findByTestId(`workflow-editor-${rowId}-open`);
    if (card === null) throw new Error(`No step card ${rowId}`);
    return card;
}

it('opens an Action on the Canvas where its fields are written', async () => {
    const harness = await loadHarness();
    const screen = await renderBody(harness, { view: 'flow', onRunNow: () => {}, draft: { ...buildDraft(harness), blocks: [
        { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Done' } } },
    ] } });
    await screen.pressByTestIdAsync('workflow-editor-flow-node-notify');
    expect(screen.findByTestId('workflow-editor-step-io-action-notify-field-message')).not.toBeNull();
    await screen.unmount();
});

describe('the phone List (lab canvas-authoring-390)', () => {
    beforeEach(() => {
        viewport.window = { width: 390, height: 844 };
        paneState.detailsAvailable = false;
    });

    it('draws each step as one compact card, with no prompt editor in the List', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness);
        const screen = await renderBody(harness, { draft: { ...draft, blocks: [
            { ...draft.blocks[0]!, name: 'Extract cards', retry: { maxAttempts: 3 } },
            { kind: 'code', id: 'read-board', name: 'Read the release board', code: 'return 1;', input: [] },
        ] } });
        const words = (rowId: string) => JSON.stringify(screen.findByTestId(`workflow-editor-${rowId}-card`)
            ?.findAll(node => node.props.children !== undefined)
            .flatMap(node => [node.props.children].flat().filter(child => typeof child === 'string')));
        expect(words('step-analyze')).toContain('Extract cards');
        expect(screen.findByTestId('workflow-editor-step-analyze-engine')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-step-analyze-retry')).not.toBeNull();
        expect(words('code-read-board')).toContain('Read the release board');
        expect(screen.findHostByTestId('workflow-editor-code-read-board-retry')).toBeNull();
        // The prompt and the code are written on the Step page, never twice.
        expect(liveComposerCount(screen)).toBe(0);
        expect(screen.findByTestId('workflow-editor-code-read-board-source')).toBeNull();
        await screen.unmount();
    });

    it('tells unnamed steps apart by what they ask for', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness);
        expect(phoneStepCard(screen, 'step-analyze').props.accessibilityLabel).toBeTruthy();
        expect(screen.getTextContent()).toContain('Analyze the repository');
        await screen.unmount();
    });

    it('opens a card on its Step page, where its prompt is written, and comes back to the List', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness);
        expect(screen.findHostByTestId('workflow-editor-step-io-close')).toBeNull();
        await act(async () => { phoneStepCard(screen, 'step-analyze').props.onPress(); });
        await flushHookEffects();
        expect(screen.findByTestId('workflow-editor-step-io-close')).not.toBeNull();
        expect(liveComposerCount(screen)).toBe(1);
        await screen.pressByTestIdAsync('workflow-editor-step-io-close');
        expect(screen.findHostByTestId('workflow-editor-step-io-close')).toBeNull();
        await screen.unmount();
    });

    it('opens a step inside a Group the same way', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness);
        const screen = await renderBody(harness, { draft: { ...draft, blocks: [{
            kind: 'group', id: 'release-group', body: [...draft.blocks,
                { kind: 'wait', id: 'approve', document: { text: 'Ship it?', references: [], attachments: [] } }],
        }] } });
        // Nothing but its card holds a Wait on a phone, so its prompt is written on the page it opens.
        await act(async () => { phoneStepCard(screen, 'wait-approve').props.onPress(); });
        await flushHookEffects();
        expect(screen.root.findAllByType(AgentInput).map(input => input.props.value)).toEqual(['Ship it?']);
        await screen.pressByTestIdAsync('workflow-editor-step-io-close');
        await act(async () => { phoneStepCard(screen, 'step-analyze').props.onPress(); });
        await flushHookEffects();
        expect(liveComposerCount(screen)).toBe(1);
        await screen.unmount();
    });

    it('writes an Action and a Run a workflow step on the page their cards open', async () => {
        const harness = await loadHarness();
        const onChange = vi.fn();
        const screen = await renderBody(harness, { onChange, draft: { ...buildDraft(harness), blocks: [
            { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Done' } } },
            { kind: 'workflow', id: 'child', workflowRef: 'builtin:review-and-converge', input: { goal: { kind: 'literal', value: 'Ship' } } },
        ] } });
        await act(async () => { phoneStepCard(screen, 'action-notify').props.onPress(); });
        const message = screen.findAllByTestId('workflow-editor-step-io-action-notify-field-message-text')
            .find(node => typeof node.props.onChangeText === 'function');
        await act(async () => { message!.props.onChangeText('Done: shipped'); });
        expect(onChange.mock.lastCall?.[0].blocks[0]).toMatchObject({ id: 'notify', input: { message: { value: 'Done: shipped' } } });
        // The page's head names the block once: its row's heading and number stay in the List.
        expect(screen.findByTestId('workflow-editor-step-io-action-notify-label')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-io-close');
        await act(async () => { phoneStepCard(screen, 'workflow-child').props.onPress(); });
        expect(screen.findByTestId('workflow-editor-step-io-workflow-child-input-goal')).not.toBeNull();
        await screen.unmount();
    });

    it('opens the Step page of a step just added, and none after one is removed', async () => {
        const harness = await loadHarness();
        const body = (draft: WorkflowEditorDraft, onChange: (next: WorkflowEditorDraft) => void, selected: string | null) => (
            <harness.WorkflowEditorBody draft={draft} onChange={onChange} machineName="Mac Studio" composerScope={MACHINE_COMPOSER_SCOPE}
                selectedBlockId={selected} onSelectBlock={() => {}} onCustomizeBlock={() => {}} view="steps" onChangeView={() => {}} onRunNow={() => {}} />);
        let draft: WorkflowEditorDraft = { ...buildDraft(harness), blocks: [...buildDraft(harness).blocks,
            { ...buildDraft(harness).blocks[0]!, id: 'report' } as never] };
        const onChange = (next: WorkflowEditorDraft) => { draft = next; };
        const screen = await renderScreen(body(draft, onChange, null));
        await screen.pressByTestIdAsync('workflow-editor-step-report-actions');
        await screen.pressByTestIdAsync('workflow-editor-step-report-actions-remove');
        await screen.update(body(draft, onChange, 'analyze'));
        expect(draft.blocks.map(block => block.id)).toEqual(['analyze']);
        expect(screen.findHostByTestId('workflow-editor-step-io-close')).toBeNull();

        await screen.pressByTestIdAsync('workflow-editor-add-root');
        await screen.pressByTestIdAsync('selection-list:add-root:option:workflow-editor-add-root-step');
        await screen.update(body(draft, onChange, draft.blocks[1]!.id));
        await flushHookEffects();
        expect(screen.findByTestId('workflow-editor-step-io-close')).not.toBeNull();
        await screen.unmount();
    });
});

it('shows a Group body and its first Always insertion point in the phone List', async () => {
    viewport.window = { width: 390, height: 900 };
    paneState.detailsAvailable = false;
    const harness = await loadHarness();
    const draft = buildDraft(harness);
    const change = vi.fn();
    const screen = await renderBody(harness, { view: 'steps', onChange: change, draft: { ...draft, blocks: [{
        kind: 'group', id: 'release-group', body: [...draft.blocks],
    }] } });
    const group = screen.findByTestId('workflow-editor-group-release-group');
    expect(group?.findAll(node => node.props.testID === 'workflow-editor-analyze-block').length).toBeGreaterThan(0);
    await screen.pressByTestIdAsync('workflow-editor-add-groupAlways');
    await screen.pressByTestIdAsync('selection-list:add-root:option:workflow-editor-add-groupAlways-wait');
    expect(change.mock.lastCall?.[0].blocks[0]).toMatchObject({
        id: 'release-group', body: [{ id: 'analyze' }], always: [{ kind: 'wait' }],
    });
    await screen.unmount();
});

it('shows Code and Finish steps in the List and opens each from its own control', async () => {
    const harness = await loadHarness();
    const draft = buildDraft(harness);
    const screen = await renderBody(harness, { view: 'steps', draft: { ...draft, blocks: [
        { kind: 'code', id: 'read-board', name: 'Read the release board', code: 'const cards = [];\nreturn cards.length;', input: [] },
        ...draft.blocks,
        { kind: 'finish', id: 'nothing-new', outcome: 'no_work' },
    ] } });
    for (const label of ['workflow-editor-code-read-board-label', 'workflow-editor-finish-nothing-new-label'])
        expect(screen.findHostByTestId(label), label).not.toBeNull();
    expect(JSON.stringify(screen.findByTestId('workflow-editor-code-read-board-source')?.props.children ?? null)).toContain('cards.length');
    // The List has no other code editor, so a Code step opens where its code is.
    await screen.pressByTestIdAsync('workflow-editor-code-read-board-open');
    expect(screen.findByTestId('workflow-editor-step-io-code-tab')).not.toBeNull();
    await screen.pressByTestIdAsync('workflow-editor-step-io-close');
    await screen.pressByTestIdAsync('workflow-editor-finish-nothing-new-options');
    expect(screen.findHostByTestId('workflow-editor-inspector-options')).not.toBeNull();
    await screen.unmount();
});

it.each([
    { name: 'controller', projectTarget: { machineId: 'machine-1', directory: '/repo' }, label: 'Mac Studio' },
    { name: 'cloud-only preset', projectTarget: { directory: '/repo',
        sessionPlacement: { kind: 'preset', homeId: 'home-cloud', presetId: 'cloud' } },
      label: 'workflows.run.stepIo.codeSandbox' },
    { name: 'configured Sandbox', projectTarget: { machineId: 'machine-1', directory: '/repo',
        sessionPlacement: { kind: 'machine', target: { machineId: 'machine-1', serverId: 'home-cloud' },
            configuredSandbox: { kind: 'sandbox', configuredSandboxId: 'development', lifecycle: 'shared-kept',
                provisioner: { pluginId: 'happier.machine.test', localId: 'sandbox' }, presetId: 'development' } } },
      label: 'workflows.run.stepIo.codeSandbox' },
    { name: 'accepted managed workspace', projectTarget: { machineId: 'machine-1', directory: '/repo',
        sessionPlacement: { kind: 'in_place', workspace: { v: 2, kind: 'managed', serverId: 'home-cloud',
            workspaceId: 'ws', managedId: 'sandbox', rootPath: '/repo',
            controller: { machineId: 'machine-1', installationId: 'installation' } } } },
      label: 'workflows.run.stepIo.codeSandbox' },
] as const)('shows Code compute placement for $name', async ({ projectTarget, label }) => {
    const harness = await loadHarness();
    const draft = buildDraft(harness);
    const screen = await renderBody(harness, { projectTarget, view: 'steps', draft: { ...draft, blocks: [
        { kind: 'code', id: 'check-place', code: 'return 1;', input: [] },
    ] } });
    try {
        await screen.pressByTestIdAsync('workflow-editor-code-check-place-open');
        expect(screen.findByTestId('workflow-editor-step-io-code-placement')?.props.children).toBe(label);
    } finally {
        await screen.unmount();
    }
});

it.each([
    ['flow', 'workflow-editor-flow-node-analyze-actions'],
    ['steps', 'workflow-editor-step-analyze-actions'],
] as const)('copies only the authored block as YAML from %s without changing the draft', async (view, menuId) => {
    const harness = await loadHarness();
    const { WorkflowBlockActionsMenu } = await import('@/components/workflows/editor/WorkflowBlockActionsMenu');
    const initial = buildDraft(harness, { text: 'Notes: candidate A\nDo not change the heading.' });
    const draft: WorkflowEditorDraft = { ...initial, blocks: [...initial.blocks, {
        kind: 'wait', id: 'later', document: { text: 'Review the result', references: [], attachments: [] },
    }] };
    const onChange = vi.fn();
    const screen = await renderBody(harness, { draft, view, onChange, onRunNow: () => {} });
    const menu = screen.root.findAllByType(WorkflowBlockActionsMenu).find(node => node.props.testID === menuId);
    expect(menu).toBeDefined();
    const action = menu?.props.actions.find(item => item.id === 'copyYaml');
    if (!action) throw new Error('The rendered block menu is missing Copy as YAML');
    const { installBrowserClipboardBoundary } = await import('@/dev/testkit/harness/browserClipboardBoundary');
    const { parseWorkflowDocumentYamlIngressV1 } = await import('@happier-dev/protocol/workflows/workflowDocumentV1');
    const write = vi.fn(async (_text: string) => {});
    installBrowserClipboardBoundary(write);
    await act(async () => { action.onSelect(); });
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const fragment = write.mock.calls[0]![0];
    const indented = fragment.trimEnd().split('\n').map(line => `    ${line}`).join('\n');
    const decoded = await parseWorkflowDocumentYamlIngressV1(
        `kind: happier.workflow\nversion: 1\ndefinition:\n  version: 1\n  defaults: ${JSON.stringify(draft.defaults)}\n  blocks:\n${indented}\n`,
    );
    expect(decoded).toMatchObject({ ok: true, document: { definition: { blocks: [draft.blocks[0]] } } });
    expect(onChange).not.toHaveBeenCalled();
});

it('shows a read-only workflow on the Canvas, with its Starts card and zoom but nothing that edits (LAB-PARITY D1)', async () => {
    const harness = await loadHarness();
    const change = vi.fn();
    const screen = await renderBody(harness, { view: 'flow', documentPresentation: { editable: false }, onRunNow: () => {}, onChange: change });
    expect(screen.findHostByTestId('workflow-editor-flow-starts-when')).not.toBeNull();
    expect(screen.findHostByTestId('workflow-editor-flow-zoom')).not.toBeNull();
    const card = screen.findHostByTestId('workflow-editor-flow-node-analyze');
    expect(card).not.toBeNull();
    // Nothing on it writes the draft: no slots between steps, no card menu, no F2 rename.
    expect(screen.root.findAll((node) => typeof node.props.testID === 'string' && node.props.testID.startsWith('workflow-editor-flow-slot-'))).toHaveLength(0);
    expect(screen.findHostByTestId('workflow-editor-flow-node-analyze-actions')).toBeNull();
    await act(async () => card?.props.onKeyDown?.({ nativeEvent: { key: 'F2' }, preventDefault() {}, stopPropagation() {} }));
    expect(screen.findHostByTestId('workflow-editor-flow-rename-analyze')).toBeNull();
    expect(change).not.toHaveBeenCalled();
    await screen.unmount();
});

it('renames the focused canvas step inline with F2 without opening Step I/O', async () => {
    const harness = await loadHarness();
    const change = vi.fn();
    const screen = await renderBody(harness, { view: 'flow', onRunNow: () => {}, onChange: change });
    const card = screen.findHostByTestId('workflow-editor-flow-node-analyze');
    expect(card).not.toBeNull();
    await act(async () => card?.props.onKeyDown?.({ nativeEvent: { key: 'F2' }, preventDefault() {}, stopPropagation() {} }));
    const field = 'workflow-editor-flow-rename-analyze';
    expect(screen.findHostByTestId(field)).not.toBeNull();
    expect(screen.findHostByTestId('workflow-editor-step-io-close')).toBeNull();
    await act(async () => screen.changeTextByTestId(field, 'Inspect the repository'));
    expect(change.mock.lastCall?.[0].blocks[0]).toMatchObject({ id: 'analyze', name: 'Inspect the repository' });
    await screen.unmount();
});

it.each(['root', 'nested'] as const)('opens and closes Step options through every real %s block control', async location => {
    const harness = await loadHarness();
    const { WorkflowInspector } = await import('../editor/WorkflowInspector');
    const assigned = new Set<string>();
    const retain = (block: ReturnType<Harness['createWorkflowBlock']>) => {
        for (const id of harness.collectWorkflowBlockIds({ ...buildDraft(harness), blocks: [block] })) assigned.add(id);
        return block;
    };
    const blocks = [
        retain(harness.createWorkflowLeafBlock({ kind: 'wait' }, assigned)),
        retain(harness.createWorkflowBlock('step', assigned)),
        retain(harness.createWorkflowLeafBlock({ kind: 'action', actionId: 'notifications.notify_me' }, assigned)),
        retain(harness.createWorkflowLeafBlock({ kind: 'workflow', workflowRef: 'builtin:review-and-converge' }, assigned)),
        ...(['parallel', 'loop', 'if'] as const).map(kind => retain(harness.createWorkflowBlock(kind, assigned))),
    ];
    for (const evaluatorKind of ['step', 'action'] as const) {
        const loop = retain(harness.createWorkflowBlock('loop', assigned));
        const evaluator = retain(evaluatorKind === 'step' ? harness.createWorkflowBlock('step', assigned)
            : harness.createWorkflowLeafBlock({ kind: 'action', actionId: 'notifications.notify_me' }, assigned));
        if (loop.kind !== 'loop' || (evaluator.kind !== 'step' && evaluator.kind !== 'action')) throw new Error('Wrong evaluator factory kind');
        blocks.push({ ...loop, repetition: { kind: 'evaluate', maxIterations: 2, history: 'latest', evaluator } });
    }
    let draft = { ...buildDraft(harness), blocks };
    if (location === 'nested') {
        const conditional = retain(harness.createWorkflowBlock('if', assigned));
        const loop = retain(harness.createWorkflowBlock('loop', assigned));
        const parallel = retain(harness.createWorkflowBlock('parallel', assigned));
        if (conditional.kind !== 'if' || loop.kind !== 'loop' || parallel.kind !== 'parallel') throw new Error('Wrong block factory kind');
        draft = { ...draft, blocks: [{ ...parallel, branches: [{ ...parallel.branches[0]!, blocks: [
            { ...loop, body: [{ ...conditional, then: blocks,
                otherwise: [retain(harness.createWorkflowLeafBlock({ kind: 'wait' }, assigned))] }] },
        ] }] }] };
    }
    const screen = await renderBody(harness, { draft });
    for (const block of harness.walkWorkflowBlocks(draft.blocks)) {
        const suffix = block.kind === 'step' ? 'customize'
            : block.kind === 'parallel' || block.kind === 'loop' || block.kind === 'if' ? 'summary' : 'options';
        const control = `workflow-editor-${block.kind}-${block.id}-${suffix}`;
        expect(screen.findHostByTestId(control), `visible Step options for ${location} ${block.kind} ${block.id}`).not.toBeNull();
        await screen.pressByTestIdAsync(control);
        expect(screen.findHostByTestId('workflow-editor-inspector-options')).not.toBeNull();
        expect(screen.findAllByType(WorkflowInspector).some(node => node.props.subject?.kind === 'block'
            && node.props.subject.blockId === block.id)).toBe(true);
        await screen.pressByTestIdAsync('workflow-editor-step-io-close');
        expect(screen.findHostByTestId('workflow-editor-inspector-options')).toBeNull();
        expect(screen.findHostByTestId(control)).not.toBeNull();
    }
    await screen.unmount();
});

/** Unrelated-publication selector evaluations by root count, so the larger cases can compare slopes. */
const unrelatedSelectorWorkByRoots = new Map<number, number>();

/** Presses the summary's prompt line or the selected row's picture, as an author does. */
async function activatePromptPreview(screen: Awaited<ReturnType<typeof renderScreen>>, promptTestID: string) {
    const summaryID = promptTestID.replace(/-prompt$/, '-summary-prompt');
    if (screen.findHostByTestId(summaryID) !== null) {
        await screen.pressByTestIdAsync(summaryID);
        await flushHookEffects();
        return;
    }
    const field = screen.findHostByTestId(promptTestID)!.findAll(node =>
        node.props.testID === 'agent-input-document-preview-field' && typeof node.props.onPress === 'function').at(0);
    if (field === undefined) throw new Error(`No prompt picture in ${promptTestID}`);
    await act(async () => field.props.onPress());
    await flushHookEffects();
}

function liveComposerCount(screen: Awaited<ReturnType<typeof renderScreen>>) {
    return screen.findAll(node => typeof node.type === 'string' && node.props.testID === 'agent-input-composer').length;
}

it('measures typing in an authored Agent, Wait and Action workflow while retaining Wait-row locality', async () => {
    const harness = await loadHarness();
    const initial: WorkflowEditorDraft = { ...buildDraft(harness), blocks: [...buildDraft(harness).blocks,
        { kind: 'wait' as const, id: 'review', document: { text: 'Review the analysis before publishing.', references: [], attachments: [] } },
        { kind: 'action' as const, id: 'notify', actionId: 'notifications.notify_me',
            input: { message: { kind: 'literal' as const, value: 'The reviewed analysis is ready.' } } }] };
    let current = initial;
    let commits = 0;
    function Controlled() {
        // As the editor screen owns it: the draft lives in a store, so a keystroke never re-renders this host.
        const [store] = React.useState(() => harness.createWorkflowEditorReadable(initial));
        const change = React.useCallback((next: WorkflowEditorDraft) => { current = next; store.set(next); }, [store]);
        const [selected, select] = React.useState<string | null>(null);
        return <React.Profiler id="authored-typing" onRender={() => { commits += 1; }}>
            <harness.StoreWorkflowEditorBody draftStore={store} onChange={change} machineName="Mac Studio"
                composerScope={MACHINE_COMPOSER_SCOPE} selectedBlockId={selected} onSelectBlock={select}
                onCustomizeBlock={select} view="steps" onChangeView={() => {}} onSave={() => {}} />
        </React.Profiler>;
    }
    editorCosts.views.clear(); editorCosts.composers.clear();
    const screen = await renderScreen(<Controlled />);
    await flushHookEffects();
    await activatePromptPreview(screen, 'workflow-editor-step-analyze-prompt');
    const input = screen.findHostByTestId('workflow-editor-step-analyze-prompt')!.findAll(node =>
        node.props.testID === 'new-session-composer-input' && typeof node.props.onComposerChange === 'function').at(-1)!;
    for (const counter of editorCosts.views.values()) counter.reset();
    for (const counter of editorCosts.composers) counter.reset();
    commits = 0;
    await act(async () => input.props.onComposerChange({ nativeEvent: {
        text: 'Analyze the repositoryx', selection: { start: 23, end: 23 }, eventCount: 1, references: [],
    } }));
    await flushHookEffects();
    const unrelated = [...editorCosts.views].filter(([id]) => /^workflow-editor-(wait-review|action-notify)(-|$)/.test(id));
    expect(unrelated.length).toBeGreaterThan(0);
    const measurement = { commits, viewRenders: [...editorCosts.views.values()].reduce((sum, c) => sum + c.read().renders, 0),
        unrelatedRowRenders: unrelated.reduce((sum, [, c]) => sum + c.read().renders, 0),
        unrelatedWaitRenders: unrelated.filter(([id]) => id.startsWith('workflow-editor-wait-review'))
            .reduce((sum, [, c]) => sum + c.read().renders, 0),
        unrelatedActionRows: editorCosts.views.get('workflow-editor-action-notify')?.read().renders ?? 0 };
    console.info('FIN-FLOWBUDGET authored typing', measurement);
    expect(measurement.commits).toBe(1);
    expect(measurement.unrelatedWaitRenders).toBe(0);
    expect(measurement.unrelatedRowRenders).toBe(0);
    expect(current.blocks[0]?.kind === 'step' && current.blocks[0].document.text).toBe('Analyze the repositoryx');
});

it('renames the workflow without re-rendering its steps, add rows or unrelated chrome', async () => {
    const harness = await loadHarness();
    const initial = harness.createWorkflowEditorDraft({ draftId: 'rename', name: 'Review', blocks: Array.from({ length: 8 }, (_, index) => ({
        kind: 'wait', id: `rename-${index}`, document: { text: 'Review', references: [], attachments: [] },
    })) });
    let current = initial;
    function Controlled() {
        const [draft, setDraft] = React.useState(initial);
        const [selected, select] = React.useState<string | null>(null);
        current = draft;
        // As the host composes it: every render hands the body fresh callbacks.
        return <harness.WorkflowEditorBody draft={draft} onChange={next => setDraft(next)} machineName="Mac Studio"
            composerScope={MACHINE_COMPOSER_SCOPE} selectedBlockId={selected} onSelectBlock={id => select(id)}
            onCustomizeBlock={id => select(id)} view="steps" onChangeView={() => {}} onSave={() => {}} onRunNow={() => {}} />;
    }
    editorCosts.views.clear();
    const screen = await renderScreen(<Controlled />);
    await flushHookEffects();
    for (const counter of editorCosts.views.values()) counter.reset();
    const name = screen.findHostByTestId('workflow-editor-name')!;
    await act(async () => invokeTestInstanceHandler(name, 'onChangeText', 'Reviewx'));
    await flushHookEffects();
    expect(current.name).toBe('Reviewx');
    const rendered = [...editorCosts.views].filter(([, counter]) => counter.read().renders > 0).map(([id]) => id);
    expect(rendered.filter(id => /rename-\d/.test(id))).toEqual([]);
});

it('types in a Command step without re-rendering the page chrome', async () => {
    const harness = await loadHarness();
    const action = (value: string) => ({ kind: 'action' as const, id: 'notify', actionId: 'notifications.notify_me',
        input: { message: { kind: 'literal' as const, value } } });
    const initial: WorkflowEditorDraft = { ...buildDraft(harness), blocks: [...buildDraft(harness).blocks, action('Ready')] };
    let type = (_value: string) => {};
    // The history owner's undo/redo keep their identity (useWorkflowEditorHistory); its controls object does not.
    const undo = () => {};
    const redo = () => {};
    function Controlled() {
        // As the editor screen owns it: the draft lives in a store, so a keystroke never re-renders this host.
        const [store] = React.useState(() => harness.createWorkflowEditorReadable(initial));
        const [selected, select] = React.useState<string | null>('notify');
        type = value => store.set({ ...store.get(), blocks: store.get().blocks.map(block => block.id === 'notify' ? action(value) : block) });
        return <harness.StoreWorkflowEditorBody draftStore={store} onChange={next => store.set(next)} machineName="Mac Studio"
            composerScope={MACHINE_COMPOSER_SCOPE} selectedBlockId={selected} onSelectBlock={id => select(id)}
            onCustomizeBlock={id => select(id)} view="steps" onChangeView={() => {}} onSave={() => {}} onRunNow={() => {}}
            history={{ undoLabel: 'Edit', redoLabel: null, undo, redo }} />;
    }
    editorCosts.views.clear();
    const screen = await renderScreen(<Controlled />);
    await flushHookEffects();
    await act(async () => type('Readyx'));
    await flushHookEffects();
    for (const counter of editorCosts.views.values()) counter.reset();
    for (const value of ['Readyxy', 'Readyxyz', 'Readyxyzw']) {
        await act(async () => type(value));
        await flushHookEffects();
    }
    const chrome = [...editorCosts.views].filter(([id]) => /^workflow-editor-(chips|undo|redo|header-engine|triggers-chip|asks-chip)/.test(id));
    expect(chrome.length).toBeGreaterThan(0);
    // Three keystrokes: the chips line (Where, Agent and model) and Undo/Redo keep still.
    expect(chrome.reduce((sum, [, counter]) => sum + counter.read().renders, 0)).toBe(0);
    await screen.unmount();
});

it.each([8, 100, 500])('measures the real %s-root editor: one live composer for the prompt being edited', async count => {
    const harness = await loadHarness();
    const { syncPerformanceTelemetry } = await import('@/sync/runtime/syncPerformanceTelemetry');
    const telemetryEnabled = syncPerformanceTelemetry.isEnabled();
    syncPerformanceTelemetry.configure({ enabled: true });
    const { useWorkflowAuthoringHost } = await import('./useWorkflowAuthoringHost');
    const serverId = 'fix210-editor-home';
    let machineComparisons = 0;
    const machines = Array.from({ length: 100 }, (_, index) => createMachineFixture({ id: `diag185-machine-${index}` }));
    for (const machine of machines) {
        const id = machine.id;
        Object.defineProperty(machine, 'id', { get: () => { machineComparisons += 1; return id; } });
    }
    getStorage().setState({ machines: {}, machineListByServerId: { [serverId]: machines },
        machineListStatusByServerId: { [serverId]: 'idle' } });
    const initial = harness.createWorkflowEditorDraft({ draftId: 'diag185', name: 'Review', blocks: Array.from({ length: count }, (_, index) => ({
        kind: 'wait', id: `diag185-${index}`, document: { text: 'Review', references: [], attachments: [] },
    })) });
    let current = initial;
    let commits = 0;
    const stringifies = vi.spyOn(JSON, 'stringify');
    function Controlled() {
        // As the editor screen owns it: the draft lives in a store, so a keystroke never re-renders this host.
        const [store] = React.useState(() => harness.createWorkflowEditorReadable(initial));
        const setDraft = React.useCallback((next: WorkflowEditorDraft) => { current = next; store.set(next); }, [store]);
        const [selected, select] = React.useState<string | null>(null);
        const host = useWorkflowAuthoringHost({ serverId, projectTarget: { machineId: 'diag185-machine-0', directory: '/repo' } });
        expect(host.composerScope).toMatchObject({ kind: 'machine', machineId: 'diag185-machine-0',
            serverId, machineHomeDir: '/Users/tester' });
        return <React.Profiler id="DIAG185" onRender={() => { commits += 1; }}>
            <harness.StoreWorkflowEditorBody draftStore={store} onChange={setDraft} machineName="Mac Studio"
                {...host} selectedBlockId={selected} onSelectBlock={select}
                onCustomizeBlock={select} view="steps" onChangeView={() => {}} onSave={() => {}} />
        </React.Profiler>;
    }
    editorCosts.views.clear();
    editorCosts.composers.clear();
    const screen = await renderScreen(<Controlled />);
    await flushHookEffects();
    const measure = (phase: string) => {
        const rows = [...editorCosts.views].filter(([id]) => /^workflow-editor-wait-diag185-\d+(-summary)?$/.test(id));
        const result = { phase, roots: count, commits, machineComparisons,
            mountedComposers: editorCosts.composers.size,
            unaffectedComposerExecutions: [...editorCosts.composers].slice(1)
                .reduce((sum, counter) => sum + counter.read().renders, 0),
            viewFibers: [...editorCosts.views.values()].reduce((sum, counter) => sum + counter.read().renders, 0),
            rowFibers: rows.reduce((sum, [, counter]) => sum + counter.read().renders, 0),
            unaffectedRowFibers: rows.filter(([id]) => !/^workflow-editor-wait-diag185-0(-summary)?$/.test(id))
                .reduce((sum, [, counter]) => sum + counter.read().renders, 0),
            unrelatedGapFibers: [...editorCosts.views].filter(([id]) => /^workflow-editor-gap-diag185-\d+$/.test(id))
                .reduce((sum, [, counter]) => sum + counter.read().renders, 0),
            menuSerializations: stringifies.mock.calls.filter(([value]) => Array.isArray(value)
                && value.some(item => item?.id === 'duplicate' && typeof item?.label === 'string')).length };
        console.info('DIAG185 real editor cost', result);
        commits = 0;
        machineComparisons = 0;
        for (const counter of editorCosts.views.values()) counter.reset();
        for (const counter of editorCosts.composers) counter.reset();
        stringifies.mockClear();
        return result;
    };
    const mount = measure('mount');
    expect(mount.rowFibers).toBeGreaterThanOrEqual(count);
    // PERF-WF3: nobody is editing yet; every prompt is its one-line summary.
    expect(mount.mountedComposers).toBe(0);
    expect(screen.findAll(node => typeof node.type === 'string'
        && /^workflow-editor-wait-diag185-\d+-summary$/.test(node.props.testID ?? ''))).toHaveLength(count);
    expect(screen.findAll(node => typeof node.type === 'string' && node.props.testID === 'agent-input-document-preview')).toHaveLength(0);
    await activatePromptPreview(screen, 'workflow-editor-wait-diag185-0-prompt');
    const activation = measure('activation');
    expect(activation.mountedComposers).toBe(1);
    expect(liveComposerCount(screen)).toBe(1);
    expect(promptFocus).toHaveBeenCalled();
    const input = screen.findHostByTestId('workflow-editor-wait-diag185-0-prompt')!.findAll(node =>
        node.props.testID === 'new-session-composer-input' && typeof node.props.onComposerChange === 'function').at(-1)!;
    await act(async () => input.props.onComposerChange({ nativeEvent: {
        text: 'Reviewx', selection: { start: 7, end: 7 }, eventCount: 1, references: [],
    } }));
    await flushHookEffects();
    expect(current.blocks[0]?.kind === 'wait' && current.blocks[0].document.text).toBe('Reviewx');
    const key = measure('keystroke');
    expect(key.unaffectedComposerExecutions).toBe(0);
    await screen.pressByTestIdAsync('workflow-editor-wait-diag185-0-options');
    await flushHookEffects();
    const inspector = measure('selection-and-inspector');
    expect(inspector.unaffectedRowFibers).toBe(0);
    expect(inspector.unrelatedGapFibers).toBe(0);
    expect(inspector.menuSerializations).toBeLessThanOrEqual(1);
    expect(inspector.unaffectedComposerExecutions).toBe(0);
    // Settings are a real authoring-facts input, but Wait cards and their gaps
    // do not display the composer's Enter-to-send preference.
    await act(async () => getStorage().setState(state => ({ settings: {
        ...state.settings, agentInputEnterToSend: !state.settings.agentInputEnterToSend,
    } })));
    await flushHookEffects();
    const settings = measure('unrelated-settings-change');
    expect(settings.unaffectedRowFibers).toBe(0);
    expect(settings.unrelatedGapFibers).toBe(0);
    // An unrelated root publication leaves every exact-Machine input unchanged.
    syncPerformanceTelemetry.reset();
    await act(async () => getStorage().setState(state => ({ isDataReady: !state.isDataReady })));
    await flushHookEffects();
    const selectorWork = syncPerformanceTelemetry.snapshot().events
        .filter(event => event.name.startsWith('sync.store.storage.selector.'))
        .reduce((sum, event) => sum + event.count, 0);
    const publication = measure('unrelated-store-publication');
    console.info('UI-EDITORROWS unrelated publication selector work', { roots: count, selectorWork,
        byName: Object.fromEntries(syncPerformanceTelemetry.snapshot().events
            .filter(event => event.name.startsWith('sync.store.storage.selector.') && event.count >= count)
            .map(event => [event.name.slice('sync.store.storage.selector.'.length), event.count])) });
    unrelatedSelectorWorkByRoots.set(count, selectorWork);
    syncPerformanceTelemetry.configure({ enabled: telemetryEnabled });
    syncPerformanceTelemetry.reset();
    // The eager editor cost 46 selector evaluations per root + 43 (DIAG188). A picture row keeps the
    // row chrome's own (heading text, menus) plus its material and placement reads: about 15.
    expect(selectorWork).toBeLessThan(46 * count + 43);
    const fewer = [...unrelatedSelectorWorkByRoots].filter(([roots]) => roots < count);
    for (const [roots, work] of fewer) expect((selectorWork - work) / (count - roots)).toBeLessThan(20);
    stringifies.mockRestore();
    expect(key.commits).toBe(1);
    expect(key.unaffectedRowFibers).toBe(0);
    expect(key.unrelatedGapFibers).toBe(0);
    expect(key.menuSerializations).toBe(0);
    expect(publication.commits).toBe(0);
    expect(publication.machineComparisons).toBe(0);
    // The options left the first step open in the pane: pressing the next prompt shows that step there, with the
    // one live composer; the first keeps its text as a summary.
    await activatePromptPreview(screen, 'workflow-editor-wait-diag185-1-prompt');
    expect(liveComposerCount(screen)).toBe(1);
    const firstSummary = screen.findHostByTestId('workflow-editor-wait-diag185-0-summary-text');
    expect(firstSummary?.props.children).toContain('Reviewx');
    const sibling = screen.findHostByTestId('workflow-editor-step-io-step')!.findAll(node =>
        node.props.testID === 'new-session-composer-input' && typeof node.props.onComposerChange === 'function').at(-1)!;
    await act(async () => sibling.props.onComposerChange({ nativeEvent: {
        text: 'Reviewy', selection: { start: 7, end: 7 }, eventCount: 1, references: [],
    } }));
    await flushHookEffects();
    expect(current.blocks[0]?.kind === 'wait' && current.blocks[0].document.text).toBe('Reviewx');
    expect(current.blocks[1]?.kind === 'wait' && current.blocks[1].document.text).toBe('Reviewy');
    await screen.unmount();
});

it.each(['chooser', 'drag'] as const)('acquires unopened Session options only on this editor\'s %s intent', async (intent) => {
    const harness = await loadHarness();
    const { useWorkflowAuthoringHost } = await import('./useWorkflowAuthoringHost');
    const { WorkflowAccountLifetimeProvider } = await import('../workflowAccountScope');
    const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const { useEntityDragDropRuntime } = await import('@/components/ui/treeDragDrop');
    const metadata = { flavor: 'claude', claudeSessionId: 'resume', claudeTranscriptPath: '/tmp/session.jsonl',
        machineId: 'machine-1', path: '/Users/me/project', host: 'host', name: 'Unopened continuation' };
    const session = createPlainSessionCurrentProjectionRecordFixture({ id: 'unopened', active: true, metadata });
    const elsewhere = createPlainSessionCurrentProjectionRecordFixture({ id: 'elsewhere', active: true,
        metadata: { ...metadata, machineId: 'machine-2', name: 'Other machine' } });
    const batch = createSessionReadBatchHttpBoundary(request => {
        const record = [session, elsewhere].find(row => request.path === `/v2/sessions/${row.id}`);
        return record ? Response.json({ session: record }) : undefined;
    });
    const homes = await serveAccountHomes({ homes: [
        { key: 'editor', serverUrl: 'https://workflow-intent.test', accountId: 'intent-account' },
        { key: 'other', serverUrl: 'https://workflow-other-intent.test', accountId: 'other-account' },
        { key: 'focused', serverUrl: 'https://workflow-focused-intent.test', accountId: 'focused-account' },
    ], route: request => {
        if (request.path === '/v2/sessions') return Response.json({ sessions: request.home === 'focused' ? [] : [session, elsewhere], nextCursor: null, hasNext: false });
        if (request.path === '/v2/sessions/active' || request.path === '/v2/sessions/archived') {
            return Response.json({ sessions: [], nextCursor: null, hasNext: false });
        }
        return batch.handle(request);
    } });
    bindingBoundaries.push(() => homes.dispose());
    getStorage().setState({ isDataReady: true, sessions: {}, sessionListRowsByServerId: {} });
    // Account restore legitimately bootstraps the focused Home before an editor mounts.
    const beforeMount = homes.requests.length;
    const editorRequests = () => homes.requests.slice(beforeMount);
    const hosts = new Map<string, ReturnType<typeof useWorkflowAuthoringHost>>();
    let runtime: ReturnType<typeof useEntityDragDropRuntime>;
    function Editor({ serverId, prefix }: { serverId: string; prefix: string }) {
        const host = useWorkflowAuthoringHost({ serverId, projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' } });
        hosts.set(prefix, host);
        runtime = useEntityDragDropRuntime();
        return <harness.WorkflowEditorBody {...host} draft={{ ...buildDraft(harness), draftId: prefix }} onChange={() => {}}
            machineName="Mac Studio" projectTarget={{ machineId: 'machine-1', directory: '/Users/me/project' }}
            selectedBlockId={null} onSelectBlock={() => {}} onCustomizeBlock={() => {}}
            view="steps" onChangeView={() => {}} testIDPrefix={prefix} inspectorGroupDisclosure={OPEN_SETTINGS_GROUPS} />;
    }
    function AddressedEditor(props: { serverId: string; prefix: string }) {
        const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
        return <WorkflowAccountLifetimeProvider value={binding ?? null}><Editor {...props} /></WorkflowAccountLifetimeProvider>;
    }
    const serverId = homes.homes.editor!.id;
    const screen = await renderScreen(<><AddressedEditor serverId={serverId} prefix="demanded" />
        <AddressedEditor serverId={homes.homes.other!.id} prefix="closed" /></>);
    await waitForHomeGovernance(() => expect(hosts.get('demanded')?.sessionBindingScope?.serverId).toBe(serverId));
    expect(editorRequests().filter(request => request.home !== 'focused' && request.path === '/v2/sessions')).toHaveLength(0);
    expect(batch.componentRequests).toHaveLength(0);
    const scope = hosts.get('demanded')!.sessionBindingScope!;
    let retireSource: (() => void) | undefined;
    try {
        if (intent === 'chooser') {
            const choice = segmentedField(screen, 'demanded-defaults-continuity-conversation');
            await act(async () => { choice.props.onChange('continue'); });
        } else {
            retireSource = runtime!.registerSource({ id: 'intent-source', scope, isCurrent: () => true,
                getItem: () => ({ kind: 'session', scope, address: { serverId, sessionId: session.id } }) });
            await act(async () => {
                const target = runtime!.getDestinations('intent-source').find(destination => destination.label === 'workflows.editor.addStep')!;
                runtime!.begin('intent-source', 'keyboard')!.choose(target.targetId);
            });
        }
        await waitForHomeGovernance(() => expect(hosts.get('demanded')?.existingSessions.map(option => option.sessionId)).toEqual([session.id]));
        expect(hosts.get('demanded')?.sessionDropCandidates.map(option => option.sessionId).sort()).toEqual([elsewhere.id, session.id]);
        expect(editorRequests().some(request => request.home === 'other' && request.path === '/v2/sessions')).toBe(false);
        expect(getStorage().getState().sessions[session.id]).toBeUndefined();
        if (intent === 'chooser') {
            expect(screen.findHostByTestId('demanded-defaults-continuity-conversation-session-unopened')).not.toBeNull();
        } else {
            await flushHookEffects();
            expect(runtime!.getSnapshot().admission?.status, JSON.stringify(runtime!.getSnapshot().admission)).toBe('allowed');
        }
    } finally {
        await act(async () => { runtime!.cancel(); retireSource?.(); });
        await screen.unmount();
    }
});

/** Keep credential authority, inventory, snapshot acquisition and rendered inspectors real. */
async function renderChooserLifetimeEditor() {
    const harness = await loadHarness();
    const { useWorkflowAuthoringHost } = await import('./useWorkflowAuthoringHost');
    const { WorkflowAccountLifetimeProvider } = await import('../workflowAccountScope');
    const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
    const { useEntityDragDropRuntime } = await import('@/components/ui/treeDragDrop');
    const { SelectionList } = await import('@/components/ui/selectionList/SelectionList');
    const session = createPlainSessionCurrentProjectionRecordFixture({ id: 'continuation-c', active: true,
        metadata: { flavor: 'claude', claudeSessionId: 'resume-c', claudeTranscriptPath: '/tmp/c.jsonl',
            machineId: 'machine-1', path: '/Users/me/project', host: 'host', name: 'Continuation C' } });
    let failSnapshot = false;
    let snapshotGate: ReturnType<typeof createDeferred<void>> | undefined;
    const batch = createSessionReadBatchHttpBoundary(async request => {
        if (request.path !== `/v2/sessions/${session.id}`) return undefined;
        await snapshotGate?.promise;
        return failSnapshot ? Response.json({ error: 'unavailable' }, { status: 503 }) : Response.json({ session });
    });
    const homes = await serveAccountHomes({ homes: [
        { key: 'editor', serverUrl: 'https://chooser-lifetime.test', accountId: 'chooser-account' },
        { key: 'other', serverUrl: 'https://chooser-other.test', accountId: 'other-account' },
        { key: 'focused', serverUrl: 'https://chooser-focused.test', accountId: 'focused-account' },
    ], route: request => {
        if (request.path === '/v2/sessions') return Response.json({ sessions: request.home === 'focused' ? [] : [session], nextCursor: null, hasNext: false });
        if (request.path === '/v2/sessions/active' || request.path === '/v2/sessions/archived') {
            return Response.json({ sessions: [], nextCursor: null, hasNext: false });
        }
        return batch.handle(request);
    } });
    bindingBoundaries.push(() => homes.dispose());
    getStorage().setState({ isDataReady: true, sessions: {}, sessionListRowsByServerId: {} });
    let host!: ReturnType<typeof useWorkflowAuthoringHost>;
    let runtime!: ReturnType<typeof useEntityDragDropRuntime>;
    let changeMachine!: (machineId: string) => void;
    function Editor({ serverId }: { serverId: string }) {
        const [machineId, setMachineId] = React.useState('machine-1');
        changeMachine = setMachineId;
        const projectTarget = { machineId, directory: '/Users/me/project' };
        host = useWorkflowAuthoringHost({ serverId, projectTarget });
        runtime = useEntityDragDropRuntime();
        const [draft, setDraft] = React.useState(() => buildDraft(harness));
        return <harness.WorkflowEditorBody {...host} draft={draft} onChange={setDraft}
            machineName="Mac Studio" projectTarget={projectTarget}
            selectedBlockId="analyze" onSelectBlock={() => {}} onCustomizeBlock={() => {}}
            view="steps" onChangeView={() => {}} inspectorGroupDisclosure={OPEN_SETTINGS_GROUPS} />;
    }
    function AddressedEditor({ serverId }: { serverId: string }) {
        const { binding } = useServerCredentialAccountScopeBinding(serverId);
        return <WorkflowAccountLifetimeProvider value={binding ?? null}><Editor serverId={serverId} /></WorkflowAccountLifetimeProvider>;
    }
    const serverId = homes.homes.editor!.id;
    const screen = await renderScreen(<AddressedEditor serverId={serverId} />);
    await waitForHomeGovernance(() => expect(host.sessionBindingScope?.serverId).toBe(serverId));
    const defaults = 'workflow-editor-defaults-continuity';
    const step = 'workflow-editor-inspector-continuity';
    const menu = (prefix: string) => segmentedField(screen, `${prefix}-conversation`);
    const picker = (prefix: string) => screen.findAllByType(SelectionList).find(node => node.props.testID === `${prefix}-conversation-session-picker`);
    const reads = () => batch.componentRequests.filter(request => request.path === `/v2/sessions/${session.id}`).length;
    let version = 1;
    const refresh = async (patch: Readonly<Record<string, unknown>> = {}) => {
        await act(async () => { getStorage().getState().applyServerScopedSessionListRowPatches(serverId,
            [{ sessionId: session.id, patch: { metadataVersion: ++version, ...patch } }]); });
        await flushHookEffects();
    };
    const open = async (prefix = defaults) => {
        await act(async () => { menu(prefix).props.onChange('continue'); });
        await waitForHomeGovernance(() => expect(host.existingSessions.map(option => option.sessionId)).toEqual([session.id]));
        expect(picker(prefix)).toBeDefined();
    };
    return { screen, homes, serverId, defaults, step, open, menu, picker, reads, refresh,
        host: () => host, runtime: () => runtime,
        fail: () => { failSnapshot = true; },
        block: () => { snapshotGate = createDeferred<void>(); return snapshotGate; },
        changeMachine: (machineId: string) => act(async () => { changeMachine(machineId); }),
        switchHome: () => screen.update(<AddressedEditor serverId={homes.homes.other!.id} />),
    };
}

it.each(['archive', 'remove', 'failure', 'kind switch', 'dismiss', 'bind'] as const)(
    'retires this chooser demand after %s without restarting detailed reads', async transition => {
        const editor = await renderChooserLifetimeEditor();
        await editor.open();
        const originalRows = Object.values(getStorage().getState().sessionListRowsByServerId[editor.serverId] ?? {});
        if (transition === 'archive') await editor.refresh({ archivedAt: 42 });
        else if (transition === 'remove') await act(async () => { getStorage().getState().clearSessionListRowsForServerScope(editor.serverId); });
        else if (transition === 'failure') {
            editor.fail();
            await editor.refresh();
        } else if (transition === 'kind switch') {
            await act(async () => { editor.menu(editor.defaults).props.onChange('fresh'); });
        } else if (transition === 'dismiss') {
            await act(async () => { editor.picker(editor.defaults)!.props.onRequestClose(); });
        } else {
            await act(async () => { await editor.picker(editor.defaults)!.props.onSelect('continuation-c'); });
        }
        await waitForHomeGovernance(() => expect(editor.picker(editor.defaults)).toBeUndefined());
        await flushHookEffects();
        const settledReads = editor.reads();
        // Reappearance/version updates cannot reopen a vanished chooser or acquire new details.
        if (transition === 'remove') {
            await act(async () => { getStorage().getState().applyServerScopedSessionListRows(editor.serverId,
                originalRows, { source: 'ordinary', mode: 'replace' }); });
        }
        await editor.refresh({ archivedAt: null });
        expect(editor.reads()).toBe(settledReads);
        expect(editor.picker(editor.defaults)).toBeUndefined();
        await editor.screen.unmount();
    },
);

it('retains the second inspector demand until its chooser also closes', async () => {
    const editor = await renderChooserLifetimeEditor();
    await editor.open();
    await editor.screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
    await editor.open(editor.step);
    await act(async () => { editor.picker(editor.defaults)!.props.onRequestClose(); });
    const before = editor.reads();
    await editor.refresh();
    await waitForHomeGovernance(() => expect(editor.reads()).toBeGreaterThan(before));
    expect(editor.picker(editor.step)).toBeDefined();
    await act(async () => { editor.picker(editor.step)!.props.onRequestClose(); });
    await flushHookEffects();
    const after = editor.reads();
    await editor.refresh();
    expect(editor.reads()).toBe(after);
    await editor.screen.unmount();
});

it.each(['defaults', 'step'] as const)('keeps the %s chooser intent when real acquisition is loading with no current options', async inspector => {
    const editor = await renderChooserLifetimeEditor();
    const prefix = editor[inspector];
    if (inspector === 'step') await editor.screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
    await editor.open(prefix);
    const gate = editor.block();
    const before = editor.reads();
    try {
        await editor.refresh();
        await waitForHomeGovernance(() => expect(editor.reads()).toBeGreaterThan(before));
        expect(editor.host().sessionOptionsStatus).toBe('loading');
        await editor.changeMachine('machine-elsewhere');
        expect(editor.host().existingSessions).toEqual([]);
        expect(editor.picker(prefix)).toBeUndefined();
        await editor.changeMachine('machine-1');
        expect(editor.picker(prefix)).toBeDefined();
    } finally { await act(async () => { gate.resolve(); }); }
    await waitForHomeGovernance(() => expect(editor.host().sessionOptionsStatus).toBe('ready'));
    await act(async () => { editor.picker(prefix)!.props.onRequestClose(); });
    await flushHookEffects();
    const after = editor.reads();
    await editor.refresh();
    expect(editor.reads()).toBe(after);
    await editor.screen.unmount();
});

it.each(['Home', 'Account'] as const)('retires chooser intent during %s acquisition', async retirement => {
    const editor = await renderChooserLifetimeEditor();
    await editor.open();
    const gate = editor.block();
    const before = editor.reads();
    await editor.refresh();
    await waitForHomeGovernance(() => expect(editor.reads()).toBeGreaterThan(before));
    try {
        if (retirement === 'Home') await editor.switchHome();
        else await act(async () => { await editor.homes.switchAccount('editor', 'replacement-account'); });
    } finally { await act(async () => { gate.resolve(); }); }
    await waitForHomeGovernance(() => expect(editor.picker(editor.defaults)).toBeUndefined());
    await flushHookEffects();
    if (retirement === 'Home') {
        expect(editor.homes.requests.filter(request => request.home === 'other' && request.path === '/v2/sessions')).toHaveLength(0);
    }
    const after = editor.reads();
    await editor.refresh();
    expect(editor.reads()).toBe(after);
    await editor.screen.unmount();
});

it('does not acquire this Home for another Home Session drag', async () => {
    const editor = await renderChooserLifetimeEditor();
    const scope = { serverId: editor.homes.homes.other!.id, accountId: 'other-account' };
    const runtime = editor.runtime();
    const unregister = runtime.registerSource({ id: 'wrong-home', scope, isCurrent: () => true,
        getItem: () => ({ kind: 'session', scope, address: { serverId: scope.serverId, sessionId: 'continuation-c' } }) });
    try {
        await act(async () => { runtime.begin('wrong-home', 'keyboard'); });
        await flushHookEffects();
        expect(editor.reads()).toBe(0);
        expect(editor.homes.requests.filter(request => request.home === 'editor' && request.path === '/v2/sessions')).toHaveLength(0);
        expect(editor.host().existingSessions).toEqual([]);
    } finally {
        await act(async () => { runtime.cancel(); unregister(); });
        await editor.screen.unmount();
    }
});

it('draws a called workflow as one card in editor Flow, without its own steps', async () => {
    const harness = await loadHarness();
    const { getBuiltinWorkflowCatalogV1 } = await import('@happier-dev/protocol/workflows');
    const child = getBuiltinWorkflowCatalogV1().find((entry) => entry.id === 'builtin:plan-with-a-panel')!;
    const childNodeId = JSON.stringify(['call', child.definition.blocks[0]!.id]);
    const onSelectBlock = vi.fn();
    const draft = harness.createWorkflowEditorDraft({ draftId: 'nested-flow', name: 'Nested', defaults: { agentTarget: AGENT_TARGET },
        blocks: [{ kind: 'workflow', id: 'call', workflowRef: child.id,
            input: { request: { kind: 'literal', value: 'Review the plan' } } }],
    });
    paneState.rightOpen = true;
    const screen = await renderBody(harness, { draft, view: 'flow', onSelectBlock, onRunNow: () => {} });
    expect(screen.findByTestId('workflow-editor-flow-node-call'), screen.getTextContent()).not.toBeNull();
    await flushHookEffects({ cycles: 3 });
    expect(screen.findByTestId(`workflow-editor-flow-node-${childNodeId}`)).toBeNull();
    await screen.pressByTestIdAsync('workflow-editor-flow-node-call');
    expect(onSelectBlock).toHaveBeenCalledWith('call');
});

it('keeps description metadata editable outside the portable draft and offers a return to its reviewed run', async () => {
    const harness = await loadHarness();
    const onChangeDescription = vi.fn();
    const onBackToRun = vi.fn();
    const screen = await renderBody(harness, {
        description: 'Accepted description', onChangeDescription,
        onBackToRun,
    });
    await screen.pressByTestIdAsync('workflow-editor-more-settings-toggle');
    const description = screen.findByTestId('workflow-editor-more-settings-description');
    expect(description?.props.value).toBe('Accepted description');
    await act(async () => description?.props.onChangeText('Edited description'));
    expect(onChangeDescription).toHaveBeenCalledWith('Edited description');
    await act(async () => screen.findByTestId('workflow-editor-back-to-run')?.props.onPress());
    expect(onBackToRun).toHaveBeenCalledOnce();
});

/**
 * The rendered document order of the named surfaces.
 *
 * Reading order is the contract these cases are about — a pinned command bar
 * before the document, and the first prompt before optional configuration — so
 * it is asserted from the painted tree rather than from props.
 */
function renderedOrder(
    screen: Awaited<ReturnType<typeof renderScreen>>,
    testIDs: readonly string[],
): string[] {
    const seen: string[] = [];
    for (const node of screen.findAll((candidate) => (
        typeof candidate.type === 'string'
        && typeof candidate.props?.testID === 'string'
        && testIDs.includes(candidate.props.testID)
    ))) {
        const testID = node.props.testID as string;
        if (!seen.includes(testID)) seen.push(testID);
    }
    return seen;
}

async function openWorkflowSettings(screen: Awaited<ReturnType<typeof renderBody>>): Promise<void> {
    const menu = screen.findAll((node) => node.props?.testID === 'workflow-editor-menu' && Array.isArray(node.props?.actions))[0]!;
    const action = (menu.props.actions as ReadonlyArray<{ id: string; onSelect: () => void }>).find((entry) => entry.id === 'workflow-settings')!;
    await act(async () => { action.onSelect(); });
}

describe('workflow editor body', () => {
    it('keeps an unsubmitted trigger or input edit in its card across a viewport breakpoint (E09; owner 2026-11-15 first cards)', async () => {
        const harness = await loadHarness();
        const { TextInput } = await import('react-native');
        function PendingSourceInput() {
            const [value, setValue] = React.useState('');
            return <TextInput testID="e09-unsubmitted-source" value={value} onChangeText={setValue} />;
        }
        const screen = await renderBody(harness, { onSave: () => {}, triggersSummary: 'Manual',
            triggersSection: <PendingSourceInput />,
            draft: { ...buildDraft(harness), inputs: [{ name: 'retries', valueType: 'number', required: false }] } });
        const source = () => screen.findByTestId('e09-unsubmitted-source')?.props.value;
        // A real descendant's unsubmitted text: an input default that does not parse yet stays the field's own.
        const pendingDefault = () => screen.findByTestId('workflow-editor-input-0-default')?.props.value
            ?? screen.findByTestId('workflow-editor-input-0-default-sheet')?.props.value;
        const resize = async (wide: boolean) => {
            paneState.detailsAvailable = wide;
            viewport.window = wide ? { width: 1440, height: 1000 } : { width: 390, height: 844 };
            await act(async () => { getStorage().setState({ localSettings: { ...getStorage().getState().localSettings, uiMultiPanePanelsEnabled: wide } }); });
        };
        // A new workflow opens both cards: the trigger section and the inputs are in the page itself.
        await act(async () => {
            screen.findByTestId('e09-unsubmitted-source')!.props.onChangeText('unsubmitted-environment');
            screen.findByTestId('workflow-editor-input-0-default')!.props.onChangeText('three');
        });
        expect(source()).toBe('unsubmitted-environment');
        expect(pendingDefault()).toBe('three');

        // One page tree serves both widths: nothing moves into a dialog, nothing is lost.
        await resize(false);
        expect(screen.visibleModals()).toEqual([]);
        // The compact table keeps defaults in its row's explicitly opened sheet.
        await screen.pressByTestIdAsync('workflow-editor-input-0-more');
        expect(source()).toBe('unsubmitted-environment');
        expect(pendingDefault()).toBe('three');
        await resize(true);
        expect(screen.findByType(AppPaneScopeHost).props.destinationDetails).toBeNull();
        expect(source()).toBe('unsubmitted-environment');
        expect(pendingDefault()).toBe('three');

        // Closing When it runs retires what its section held.
        await screen.pressByTestIdAsync('workflow-editor-when-caret');
        expect(screen.findByTestId('e09-unsubmitted-source')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-when-caret');
        expect(source()).toBe('');
        await screen.unmount();
    });
    it('hands Edit with an agent from the header to its supplied action', async () => {
        const harness = await loadHarness();
        const onEditWithAgent = vi.fn();
        const header = await renderBody(harness, { onEditWithAgent, onSave: () => {}, triggersSummary: 'Manual' });
        // No agent conversation yet: no agent companion and nothing opens as a modal.
        expect(header.findByType(AppPaneScopeHost).props.destinationDetails).toBeNull();
        expect(header.findByType(AppPaneScopeHost).props.destinationDetails).toBeNull();
        const editAction = header.findByTestId('workflow-editor-edit-with-agent');
        expect(editAction?.findAll((node) => typeof node.type === 'string' && node.props.children === 'workflows.authoring.edit').length)
            .toBeGreaterThan(0);
        await header.pressByTestIdAsync('workflow-editor-edit-with-agent');
        expect(onEditWithAgent).toHaveBeenCalledTimes(1);
        expect(header.visibleModals()).toEqual([]);
        // While that chat stands open its button reads as on.
        const pressed = (screen: typeof header) => screen.findAll((node) => node.props.testID === 'workflow-editor-edit-with-agent'
            && node.props.selected === true).length > 0;
        expect(pressed(header)).toBe(false);
        const open = await renderBody(harness, { onEditWithAgent, agentChatOpen: true, onSave: () => {}, triggersSummary: 'Manual' });
        expect(pressed(open)).toBe(true);
    });
    it('can suppress only its title field when a wrapper owns the visible name', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, {
            showNameField: false,
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            projectMachines: [{ id: 'machine-1', metadata: { displayName: 'Mac Studio', homeDir: '/Users/me' } }],
        });

        expect(screen.findByTestId('workflow-editor-name')).toBeNull();
        expect(screen.findByTestId('workflow-editor-where-chips')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-header-engine')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-project-directory-readonly')).not.toBeNull();
        expect(screen.getTextContent()).toContain('~/project');
    });

    it('offers Start from an example only while the document is untouched (owner 09.16.21)', async () => {
        const harness = await loadHarness();
        const pristine = await renderBody(harness, { draft: buildDraft(harness, { text: '' }) });
        expect(pristine.findByTestId('workflow-editor-add-root-examples')).not.toBeNull();
        const authored = await renderBody(harness, { draft: buildDraft(harness, { text: 'Check the build' }) });
        expect(authored.findByTestId('workflow-editor-add-root-examples')).toBeNull();
    });

    it('leads with identity and one primary; rare operations are in ⋯', async () => {
        const harness = await loadHarness();
        const exported = vi.fn();
        const screen = await renderBody(harness, {
            onRunNow: () => {},
            onSave: () => {},
            onSchedule: () => {},
            onExportJson: () => {},
            saveStatus: { kind: 'unsaved' },
            menuActions: [{ id: 'export', title: 'workflows.exportJson', onSelect: exported }],
        });

        // The editable name is the page's identity, in the page.
        expect(screen.findByTestId('workflow-editor-name')?.props.value).toBe('Review');
        // One primary, Run now; Schedule is not a page action (triggers are the Triggers section).
        expect(screen.findByTestId('workflow-editor-run-now')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-schedule')).toBeNull();
        expect(screen.findByTestId('workflow-editor-export-json')).toBeNull();
        // The status still says it, without a second Save.
        expect(screen.findByTestId('workflow-editor-save-status')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-menu')).not.toBeNull();
    });

    it('workflow-canvas-v2 wc-eh: a wide editor is one tool band with its facts, the view switch and Test run beside Run now', async () => {
        const harness = await loadHarness();
        const testRun = vi.fn();
        const screen = await renderBody(harness, {
            onRunNow: () => {}, onSave: () => {}, onTestRun: testRun, view: 'flow',
            saveStatus: { kind: 'unsaved' },
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/happier-web' },
        });
        const header = screen.findByTestId('workflow-editor-header')!;
        const within = (id: string) => header.findAll((node) => node.props?.testID === id)[0] ?? null;
        // The name is edited in the band, over its facts: project · Machine · the save line.
        expect(within('workflow-editor-name')?.props.value).toBe('Review');
        const facts = within('workflow-editor-header.subtitle')!;
        expect(facts.props.accessibilityLabel).toContain('happier-web');
        expect(facts.props.accessibilityLabel).toContain('Mac Studio');
        expect(within('workflow-editor-save-status')).not.toBeNull();
        // The views are a switch among the band's actions; no row of page tabs pushes the canvas down.
        expect(within('workflow-editor-view:flow')).not.toBeNull();
        expect(within('workflow-editor-view:more')).toBeNull();
        expect(screen.findHostByTestId('workflow-editor-page-tabs')).toBeNull();
        // Test run is the bordered secondary beside the one primary, not a `⋯` entry.
        expect(within('workflow-editor-run-now')).not.toBeNull();
        expect(within('workflow-editor-test-run')).not.toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-test-run');
        expect(testRun).toHaveBeenCalledTimes(1);
        const menu = screen.findAll((node) => node.props?.testID === 'workflow-editor-menu' && Array.isArray(node.props?.actions))[0]!;
        const actions = (menu.props.actions as ReadonlyArray<{ id: string }>).map((action) => action.id);
        expect(actions).not.toContain('test-run');
        expect(actions).toContain('customize-views');
    });

    it.each([
        { off: false, label: 'workflows.page.pause', line: 'workflows.page.onWhen' },
        { off: true, label: 'workflows.page.goOn', line: 'workflows.page.paused' },
    ])('has the switch of a Workflow that issues start beside Run now, and on a phone in its place (off: $off)', async ({ off, label, line }) => {
        const harness = await loadHarness();
        const change = vi.fn();
        const run = vi.fn();
        const shown = { onRunNow: run, onSave: () => {}, view: 'work' as const, saveStatus: { kind: 'saved' as const },
            triggersSection: <></>, triggersSummary: 'For every new issue', assignmentWork: <></>,
            ownSwitch: { off, pending: false, change } };
        const wide = await renderBody(harness, shown);
        expect(wide.findAll(node => node.props?.testID === 'workflow-editor-switch')[0]?.props.title).toBe(label);
        expect(wide.findByTestId('workflow-editor-run-now')).not.toBeNull();
        expect(wide.findByTestId('workflow-editor-header.subtitle')?.props.accessibilityLabel).toContain(line);
        await wide.pressByTestIdAsync('workflow-editor-switch');
        expect(change).toHaveBeenCalledTimes(1);
        await wide.unmount();

        viewport.window = { width: 390, height: 844 };
        const phone = await renderBody(harness, shown);
        const header = phone.findAll(node => node.props?.testID === 'workflow-editor-header' && node.props.primaryAction !== undefined)[0]!;
        expect(header.props.primaryAction).toMatchObject({ title: label, presentation: 'secondary' });
        await act(async () => header.props.primaryAction.onPress());
        expect(change).toHaveBeenCalledTimes(2);
        expect(phone.getTextContent()).toContain(line);
        // Saved and at rest, that line is the only one under the name.
        expect(phone.findByTestId('workflow-editor-save-status')).toBeNull();
        // Every view is a word in one bar; none waits behind an icon or a scroll.
        const views = phone.findAll(node => node.props?.testIDPrefix === 'workflow-editor-view' && Array.isArray(node.props?.tabs))[0]!;
        expect(views.props.presentation).toBeUndefined();
        expect((views.props.tabs as readonly { id: string; icon?: unknown }[]).map(({ id, icon }) => [id, icon])).toContainEqual(['sentence', undefined]);
        const menu = phone.findAll(node => node.props?.testID === 'workflow-editor-menu' && Array.isArray(node.props?.actions))[0]!;
        const runNow = (menu.props.actions as ReadonlyArray<{ id: string; onSelect: () => void }>).find(action => action.id === 'run-now');
        await act(async () => runNow!.onSelect());
        expect(run).toHaveBeenCalledTimes(1);
        await phone.unmount();

        const failed = await renderBody(harness, { ...shown, saveStatus: { kind: 'failed', reason: 'The Home was away.' } });
        expect(failed.getTextContent()).toContain('The Home was away.');
    });

    it('folds the band where its own controls need more than they get, and opens it at the width they needed', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, { onRunNow: () => {}, onSave: () => {}, onTestRun: () => {}, onEditWithAgent: () => {}, view: 'work',
            saveStatus: { kind: 'saved' }, triggersSection: <></>, triggersSummary: 'For every new issue', assignmentWork: <></>,
            ownSwitch: { off: false, pending: false, change: () => {} } });
        // As a browser reports one resize: the parts first, the pane last.
        const layouts = (...widths: readonly (readonly [id: string, width: number])[]) => act(async () => {
            for (const [id, width] of widths) screen.findHostByTestId(`workflow-editor-${id}`)?.props.onLayout?.({
                nativeEvent: { layout: { x: 0, y: 0, width, height: 40 } } });
        });
        const layout = (id: string, width: number) => layouts([id, width]);
        const words = () => screen.findAll((node) => node.props?.testID === 'workflow-editor-edit-with-agent')[0]!.props.title;
        const viewsInBand = () => screen.findHostByTestId('workflow-editor-band-room') !== null;
        // Where Pause stands: as a button in the band, or in `⋯`.
        const pause = () => [
            ...(screen.findAll((node) => node.props?.testID === 'workflow-editor-switch' && node.props?.title === 'workflows.page.pause').length > 0 ? ['band'] : []),
            ...((screen.findAll((node) => node.props?.testID === 'workflow-editor-menu' && Array.isArray(node.props?.actions))[0]!
                .props.actions as ReadonlyArray<{ id: string }>).some((action) => action.id === 'switch') ? ['menu'] : []),
        ];
        // Five views, Pause and Run now in a 952 px pane: the views are 90 px wider than their room.
        await layout('band-shell', 952);
        await layout('band-views', 420);
        await layout('band-room', 330);
        expect(words()).toBeUndefined();
        expect(viewsInBand()).toBe(true);
        // As icons the commands still leave too little: the views take their own row.
        await layout('band-room', 400);
        expect(viewsInBand()).toBe(false);
        // That leaves room for Pause beside Run now, also in the 712 px beside an open card.
        expect(pause()).toEqual(['band']);
        await layouts(['header.line', 340], ['band-shell', 712]);
        expect(viewsInBand()).toBe(false);
        expect(pause()).toEqual(['band']);
        // Where the title would get less than its least width, Pause goes into `⋯`, until both fit again.
        await layouts(['header.line', 188], ['band-shell', 560]);
        expect(pause()).toEqual(['menu']);
        await layouts(['header.line', 270], ['band-shell', 571]);
        expect(pause()).toEqual(['menu']);
        await layouts(['header.line', 271], ['band-shell', 572]);
        expect(pause()).toEqual(['band']);
        await layout('band-shell', 980);
        expect(viewsInBand()).toBe(true);
        expect(words()).toBeUndefined();
        await layout('band-shell', 1100);
        expect(words()).toBe('workflows.authoring.edit');
        // A pane opens beside it at once, and closes again.
        await layouts(['band-room', 300], ['band-shell', 952]);
        expect(words()).toBeUndefined();
        await layouts(['band-room', 500], ['band-shell', 1100]);
        expect(words()).toBe('workflows.authoring.edit');
    });

    it('wc-eh: in a pane narrower than a page toolbar row the band keeps Edit with an agent as its icon and Test run in ⋯', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, {
            onRunNow: () => {}, onSave: () => {}, onTestRun: () => {}, onEditWithAgent: () => {}, view: 'flow',
            saveStatus: { kind: 'saved' },
        });
        const editWithAgent = () => screen.findAll((node) => node.props?.testID === 'workflow-editor-edit-with-agent')[0]!;
        const layout = (width: number) => act(async () => screen.findHostByTestId('workflow-editor-band-shell')?.props.onLayout?.({
            nativeEvent: { layout: { x: 0, y: 0, width, height: 800 } } }));
        expect(editWithAgent().props.title).toBe('workflows.authoring.edit');
        // The Workflows column open at 1024 leaves the editor a 608 px pane: the labelled button would push the
        // view switch over the name.
        await layout(608);
        expect(editWithAgent().props.title).toBeUndefined();
        expect(editWithAgent().props.accessibilityLabel).toBe('workflows.authoring.edit');
        const menuIds = () => (screen.findAll((node) => node.props?.testID === 'workflow-editor-menu' && Array.isArray(node.props?.actions))[0]!
            .props.actions as ReadonlyArray<{ id: string }>).map((action) => action.id);
        expect(screen.findHostByTestId('workflow-editor-test-run')).toBeNull();
        expect(menuIds()).toContain('test-run');
        // The band folds into two rows: the views take their own under it, so no language's names squeeze or spill.
        const viewInBand = () => screen.findByTestId('workflow-editor-header')!
            .findAll((node) => node.props?.testID === 'workflow-editor-view:flow').length > 0;
        expect(viewInBand()).toBe(false);
        expect(screen.findHostByTestId('workflow-editor-page-tabs')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-view:flow')).not.toBeNull();
        await layout(1024);
        expect(viewInBand()).toBe(true);
        expect(screen.findHostByTestId('workflow-editor-page-tabs')).toBeNull();
        expect(editWithAgent().props.title).toBe('workflows.authoring.edit');
        expect(screen.findHostByTestId('workflow-editor-test-run')).not.toBeNull();
        expect(menuIds()).not.toContain('test-run');
    });

    it('authors loop count and item sources as canonical value references', async () => {
        const harness = await loadHarness();
        const changed = vi.fn();
        const draft = harness.createWorkflowEditorDraft({
            draftId: 'loop-draft', name: 'Loop', defaults: { agentTarget: AGENT_TARGET },
            blocks: [{
                kind: 'loop', id: 'repeat', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
                body: [{ kind: 'step', id: 'inside', document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
            }],
        });
        const screen = await renderBody(harness, { draft: { ...draft, inputs: [{ name: 'rounds', valueType: 'number', required: true }] }, onChange: changed });

        // The document reads the loop as a sentence; its options open beside it.
        expect(screen.getTextContent()).toContain('workflows.page.inspector.repeatTimes');
        await screen.pressByTestIdAsync('workflow-editor-loop-repeat-summary');
        const source = dropdownField(screen, 'workflow-editor-inspector-loop-repeat-count-input-0-value');
        const input = source.props.items.find((item) => item.category === 'workflows.inputs.title')!;
        await act(async () => { source.props.onSelect(input.id as string); });
        expect(changed.mock.calls[0]?.[0].blocks[0].repetition.count.kind).toBe('input');
    });

    it('authors named inputs in declaration order and keeps them separate from step prompts', async () => {
        const harness = await loadHarness();
        const changed = vi.fn();
        const screen = await renderBody(harness, { onChange: changed });

        await screen.pressByTestIdAsync('workflow-editor-inputs-add');
        const next = changed.mock.calls[0]?.[0];
        expect(next.inputs).toEqual([{
            name: 'input',
            valueType: 'string',
            required: false,
        }]);
        expect(next.blocks[0].document.text).toBe('Analyze the repository');
    });

    it('authors a canonical participant input or ordered list through the existing type field', async () => {
        const { WorkflowInputsEditor } = await import('@/components/workflows/editor/WorkflowInputsEditor');
        const onChange = vi.fn();
        const inputs: WorkflowEditorDraft['inputs'] = [{ name: 'reviewer', valueType: 'json', required: true,
            inputType: { hostType: 'session' }, defaultFrom: 'origin_session' }];
        const screen = await renderScreen(<WorkflowInputsEditor inputs={inputs} onChange={onChange} testIDPrefix="workflow-editor" />);
        const type = dropdownField(screen, 'workflow-editor-input-0-type');
        await act(async () => { type.props.onSelect('agentParticipant'); });
        expect(onChange).toHaveBeenLastCalledWith([{
            name: 'reviewer', valueType: 'json', required: true, inputType: { hostType: 'agentParticipant' },
        }]);
        await act(async () => { type.props.onSelect('agentParticipantList'); });
        expect(onChange).toHaveBeenLastCalledWith([{
            name: 'reviewer', valueType: 'json', required: true, inputType: { hostType: 'agentParticipant' }, multiple: true,
        }]);
        await act(async () => { type.props.onSelect('string'); });
        expect(onChange).toHaveBeenLastCalledWith([{ name: 'reviewer', valueType: 'string', required: true }]);
    });

    it('saves a choice input converted to Number and preserves other String choices', async () => {
        const harness = await loadHarness();
        const { resolveBuiltinWorkflowDefinitionV1 } = await import('@happier-dev/protocol/workflows/builtins/catalog');
        const choices = resolveBuiltinWorkflowDefinitionV1('review-and-converge')!.definition.inputs.find((input) => input.name === 'then')!;
        const unchanged = { ...choices, name: 'other' };
        const saved = vi.fn();
        function Editor() {
            const [draft, setDraft] = React.useState<WorkflowEditorDraft>(() => ({
                ...buildDraft(harness), inputs: [choices, unchanged],
            }));
            return <harness.WorkflowEditorBody draft={draft} onChange={setDraft}
                machineName="Mac Studio" composerScope={MACHINE_COMPOSER_SCOPE} selectedBlockId={null}
                onSelectBlock={() => {}} onCustomizeBlock={() => {}} view="steps" onChangeView={() => {}}
                onSave={() => saved(harness.validateWorkflowEditorDraft(draft).normalizedDefinition?.inputs)} />;
        }
        const screen = await renderScreen(<Editor />);
        const type = dropdownField(screen, 'workflow-editor-input-0-type');
        await act(async () => { type.props.onSelect('number'); });
        await act(async () => screen.changeTextByTestId('workflow-editor-input-0-default', '4'));
        await act(async () => { executeWorkflowCommand('workflow.save'); });
        await act(async () => screen.changeTextByTestId('workflow-editor-input-0-default', ''));
        await act(async () => { executeWorkflowCommand('workflow.save'); });
        expect(saved.mock.calls).toEqual([
            [[{ name: 'then', presentation: choices.presentation, valueType: 'number', required: false, default: 4 }, unchanged]],
            [[{ name: 'then', presentation: choices.presentation, valueType: 'number', required: false }, unchanged]],
        ]);
    });

    it('authors an Agent choice using the existing Run input inventory', async () => {
        const { WorkflowInputsEditor } = await import('@/components/workflows/editor/WorkflowInputsEditor');
        const onChange = vi.fn();
        const screen = await renderScreen(<WorkflowInputsEditor
            inputs={[{ name: 'runner', valueType: 'string', required: true }]}
            onChange={onChange} testIDPrefix="workflow-editor" />);
        const type = dropdownField(screen, 'workflow-editor-input-0-type');
        expect(type.props.items.some((item) => item.id === 'agent')).toBe(true);
        await act(async () => { type.props.onSelect('agent'); });
        expect(onChange).toHaveBeenLastCalledWith([{
            name: 'runner', valueType: 'string', required: true, optionsSourceId: 'execution.backends.enabled',
        }]);
    });

    it.each(['agent', 'agentParticipant', 'string'] as const)('converts a constrained participant roster into a valid %s input', async (kind) => {
        const { WorkflowInputsEditor } = await import('@/components/workflows/editor/WorkflowInputsEditor');
        const { WorkflowInputDefinitionSchema } = await import('@happier-dev/protocol/workflows/workflowV1');
        const onChange = vi.fn<(inputs: readonly WorkflowInputDefinition[]) => void>();
        const screen = await renderScreen(<WorkflowInputsEditor inputs={[{
            name: 'reviewer', valueType: 'json', required: true, inputType: { hostType: 'agentParticipant' },
            multiple: true, minItems: 2, uniqueItems: true,
        }]} onChange={onChange} testIDPrefix="workflow-editor" />);
        const type = dropdownField(screen, 'workflow-editor-input-0-type');
        await act(async () => { type.props.onSelect(kind); });
        const input = WorkflowInputDefinitionSchema.parse(onChange.mock.lastCall?.[0][0]);
        expect(input).toMatchObject({ name: 'reviewer', required: true });
        expect(input).not.toHaveProperty('minItems');
        expect(input).not.toHaveProperty('uniqueItems');
    });

    it('switches the shared Step Agent picker between a named input, a participant, and Workflow inheritance', async () => {
        const harness = await loadHarness();
        const { AgentInputChipPickerPopover } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPopover');
        const initial = { ...buildDraft(harness), inputs: [
            { name: 'runner', valueType: 'string', required: true, optionsSourceId: 'execution.backends.enabled' },
            { name: 'reviewer', valueType: 'json', required: true, inputType: { hostType: 'agentParticipant' } },
            { name: 'reviewers', valueType: 'json', required: false, inputType: { hostType: 'agentParticipant' }, multiple: true },
            { name: 'topic', valueType: 'string', required: true },
        ] } satisfies WorkflowEditorDraft;
        let latest: WorkflowEditorDraft = initial;
        function Host() {
            const [draft, setDraft] = React.useState<WorkflowEditorDraft>(initial);
            return React.createElement(harness.WorkflowEditorBody, { draft, onChange: (next: WorkflowEditorDraft) => { latest = next; setDraft(next); },
                machineName: 'Mac Studio', composerScope: MACHINE_COMPOSER_SCOPE, selectedBlockId: 'analyze', onSelectBlock: () => {},
                onCustomizeBlock: () => {}, view: 'steps', onChangeView: () => {}, inspectorGroupDisclosure: OPEN_SETTINGS_GROUPS } as never);
        }
        const screen = await renderScreen(<Host />);
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        await screen.pressByTestIdAsync('workflow-editor-step-io-centre-tabs:step');

        const picker = () => screen.root.findAllByType(AgentInputChipPickerPopover).find(node => node.props.open);
        const open = async () => {
            await screen.pressByTestIdAsync('workflow-editor-step-io-step-engine-agentTarget');
            const openPicker = picker();
            if (!openPicker) throw new Error('Expected the Agent picker');
            return openPicker;
        };
        const selection = () => {
            const step = harness.findWorkflowBlock(latest, 'analyze');
            if (step?.kind !== 'step') throw new Error('Expected the Agent step');
            return step.execution ?? {};
        };
        const engine = await open();
        expect(engine.props.options.map(option => option.id)).toEqual(expect.arrayContaining([
            'workflow-engine-input:runner', 'workflow-participant-input:reviewer',
        ]));
        expect(engine.props.options.map(option => option.id)).not.toContain('workflow-participant-input:reviewers');
        expect(engine.props.options.map(option => option.id)).not.toContain('workflow-engine-input:topic');
        await act(async () => { engine.props.onSelect('workflow-engine-input:runner'); });
        expect(selection().engine).toEqual({ kind: 'input', name: 'runner' });
        await act(async () => { picker()?.props.onRequestClose(); });

        const participant = await open();
        expect(participant.props.selectedOptionId).toBe('workflow-engine-input:runner');
        await act(async () => { participant.props.onSelect('workflow-participant-input:reviewer'); });
        expect(selection().participant).toEqual({ kind: 'input', name: 'reviewer' });
        expect(selection().engine).toBeUndefined();
        await act(async () => { picker()?.props.onRequestClose(); });

        const inherited = await open();
        expect(inherited.props.selectedOptionId).toBe('workflow-participant-input:reviewer');
        const inherit = inherited.props.options.find(option => option.label === 'workflows.page.useWorkflowsValue');
        expect(inherit).toBeDefined();
        await act(async () => { inherited.props.onSelect(inherit!.id); });
        expect(selection().participant).toBeUndefined();
        expect(selection().engine).toBeUndefined();
    });

    it('labels parallel branches by localized position without authoring a schema field', async () => {
        const harness = await loadHarness();
        const changed = vi.fn();
        const draft = harness.createWorkflowEditorDraft({
            draftId: 'parallel-draft', name: 'Review', defaults: { agentTarget: AGENT_TARGET },
            blocks: [{
                kind: 'parallel', id: 'parallel', failurePolicy: 'fail_stop',
                branches: [{
                    id: 'branch-a',
                    blocks: [{
                        kind: 'step', id: 'step-a',
                        document: { text: 'Review', references: [], attachments: [] },
                        input: [], result: { kind: 'text' },
                    }],
                }],
            }],
        });
        const screen = await renderBody(harness, { draft, onChange: changed });
        expect(screen.findByTestId('workflow-editor-parallel-parallel-branch-branch-a-label')).not.toBeNull();
        // An unnamed lane reads "Lane 1" (its placeholder) until the author names it (07).
        expect(screen.findHostByTestId('workflow-editor-parallel-parallel-branch-branch-a-label')?.props.placeholder)
            .toContain('workflows.page.inspector.lane');
        expect(changed).not.toHaveBeenCalled();
    });

    it('uses the shared Session authoring controls for workflow defaults and the step options', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, { selectedBlockId: 'analyze',
            inspectorGroupDisclosure: new Map<string, boolean>([...OPEN_SETTINGS_GROUPS, ['block:analyze:where', true], ['block:analyze:more', true]]) });

        expect(screen.findByTestId('workflow-editor-header-engine')).not.toBeNull();
        // Step options never render as a document column beside the steps.
        expect(screen.findByTestId('workflow-editor-inspector')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        // Wide: the step opens as the Step I/O overlay over the editor (Plan D UD4), not a modal; its Settings tab
        // is where it runs and works, its Step tab who runs it.
        expect(screen.visibleModals()).toEqual([]);
        expect(screen.findByTestId('workflow-editor-step-io')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-inspector-options')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-inspector-workspace-row')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-inspector-session-chips')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-io-centre-tabs:step');
        // Lab round 7b (I19, I23): a step that changes none of its Session settings shows them as two quiet
        // disclosures closing the tab, "Inherited from workflow" (its policy) and "More options" (the rest, Connected
        // services among them), each summarised while closed; no chip set stands under the Agent row.
        expect(screen.findByTestId('workflow-editor-step-io-step-session-chips')).toBeNull();
        expect(screen.findByTestId('workflow-editor-step-io-step-inherited')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-step-io-step-more')).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.run.stepIo.inheritedFromWorkflow');
        expect(screen.getTextContent()).toContain('workflows.run.stepIo.moreOptions');
        const { SessionAuthoringControls } = await import('@/components/sessions/authoring/controls/SessionAuthoringControls');
        const sessionFields = (prefix: string) => screen.root.findAllByType(SessionAuthoringControls)
            .filter((node) => node.props.testIDPrefix === prefix).map((node) => node.props.fields);
        expect(sessionFields('workflow-editor-step-io-step-control')).toEqual([]);
        expect(sessionFields('workflow-editor-step-io-step-more-control')[0]).toContain('connectedServices');
        expect(sessionFields('workflow-editor-step-io-step-more-control')[0]).not.toContain('permissionMode');
        await screen.pressByTestIdAsync('workflow-editor-step-io-close');
        expect(screen.findByTestId('workflow-editor-inspector-options')).toBeNull();
    });

    it('puts the quiet helper with what the step inherits, up beside its own chips once it chose, and on the workflow’s own line', async () => {
        const harness = await loadHarness();
        const quiet = (afterMinutes: number) => ({ coordinationHelperQuietReport: { afterMinutes } });
        const workflow = harness.setWorkflowDefaultField(buildDraft(harness), 'settings', quiet(30));
        const open = async (draft: typeof workflow, inheritedOpen: boolean) => {
            const screen = await renderBody(harness, { draft, selectedBlockId: 'analyze', inspectorGroupDisclosure: new Map<string, boolean>([
                ...OPEN_SETTINGS_GROUPS, ['block:analyze:more', true], ['block:analyze:inherited', inheritedOpen]]) });
            // Its line stands with what each step does, not in More settings.
            if (screen.findByTestId('workflow-editor-how-where-each-step') === null) await screen.pressByTestIdAsync('workflow-editor-how-where-toggle');
            expect(screen.findByTestId('workflow-editor-how-where-each-step')?.findAll((node) =>
                node.props?.testID === 'workflow-editor-how-where-quiet-helper').length).toBeGreaterThan(0);
            expect(screen.findByTestId('workflow-editor-how-where-collect-messages')).not.toBeNull();
            await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
            await screen.pressByTestIdAsync('workflow-editor-step-io-centre-tabs:step');
            return screen;
        };
        // Closed, the group names it; open, its chip stands there and nowhere else.
        const closed = await open(workflow, false);
        expect(closed.findByTestId('workflow-editor-step-io-step-inherited-summary')?.props.children).toContain('leveledSettings.work.tellLead:{"count":30}');
        await closed.unmount();
        const inherits = await open(workflow, true);
        expect(inherits.findByTestId('workflow-editor-step-io-step-inherited-control-quiet-helper')).not.toBeNull();
        expect(inherits.findByTestId('workflow-editor-step-io-step-more-control-quiet-helper')).toBeNull();
        expect(inherits.findByTestId('workflow-editor-step-io-step-control-quiet-helper')).toBeNull();
        await inherits.unmount();

        const own = await open({ ...workflow, blocks: workflow.blocks.map((block) => block.kind === 'step' ? { ...block, execution: { settings: quiet(15) } } : block) }, true);
        expect(own.findByTestId('workflow-editor-step-io-step-control-quiet-helper')).not.toBeNull();
        expect(own.findByTestId('workflow-editor-step-io-step-inherited-control-quiet-helper')).toBeNull();
        // Each setting stands where its own choice puts it: this step chose nothing about messages.
        expect(own.findByTestId('workflow-editor-step-io-step-control-collect-messages')).toBeNull();
        expect(own.findByTestId('workflow-editor-step-io-step-inherited-control-collect-messages')).not.toBeNull();
        await own.unmount();
    });

    it.each([['session', true], ['detached_run', false]] as const)('names “Collect messages” on a step only where it has a Session: %s', async (executionTarget, offered) => {
        const harness = await loadHarness();
        const draft = harness.setWorkflowDefaultField(buildDraft(harness), 'settings',
            { coordinationHelperQuietReport: { afterMinutes: 30 }, sessionMessageCollect: { afterMinutes: 5 } });
        const screen = await renderBody(harness, { draft, selectedBlockId: 'analyze', executionTarget, inspectorGroupDisclosure: new Map<string, boolean>([
            ...OPEN_SETTINGS_GROUPS, ['block:analyze:inherited', false]]) });
        const shows = (testID: string) => screen.findByTestId(testID) !== null;
        // The card of the step.
        expect(shows('workflow-editor-step-analyze-session-quiet-helper')).toBe(true);
        expect(shows('workflow-editor-step-analyze-session-collect-messages')).toBe(offered);
        // The workflow's line is for all its steps, so it stays.
        if (!shows('workflow-editor-how-where-each-step')) await screen.pressByTestIdAsync('workflow-editor-how-where-toggle');
        expect(shows('workflow-editor-how-where-collect-messages')).toBe(true);
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        await screen.pressByTestIdAsync('workflow-editor-step-io-centre-tabs:step');
        const summary = String(screen.findByTestId('workflow-editor-step-io-step-inherited-summary')?.props.children);
        expect(summary).toContain('leveledSettings.work.tellLead:{"count":30}');
        expect(summary.includes('leveledSettings.collect.')).toBe(offered);
        await screen.unmount();
    });

    it('opens Step options as the Step I/O overlay, focus returning to the control that opened it', async () => {
        const harness = await loadHarness();
        const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
        const screen = await renderBody(harness, { selectedBlockId: 'analyze' });
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        const overlay = screen.root.findAllByType(WorkflowStepIoOverlay)[0];
        expect(overlay?.props.blockId).toBe('analyze');
        // The Step options control opens Settings; the "…" is where focus returns when it closes.
        expect(overlay?.props.initialTab).toBe('settings');
        expect(overlay?.props.anchorRef.current).not.toBeNull();
        // Input | Step | Settings | Output side by side at a wide window.
        expect(screen.findByTestId('workflow-editor-step-io-input-pane')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-step-io-output-pane')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-step-io-tabs:settings')).toBeNull();
    });

    it('keeps one page tree across the phone breakpoint: the same scroll, list rows and open Step options', async () => {
        const harness = await loadHarness();
        const { KeyboardAwareScrollView } = await import('@/components/ui/keyboardAvoidance/KeyboardAwareScrollView');
        const cardNodes: object[] = [];
        const element = <harness.WorkflowEditorBody draft={buildDraft(harness)} onChange={() => {}}
            machineName="Mac Studio" composerScope={MACHINE_COMPOSER_SCOPE} selectedBlockId="analyze" onSelectBlock={() => {}}
            onCustomizeBlock={() => {}} view="steps" onChangeView={() => {}} onRunNow={() => {}} />;
        const screen = await renderScreen(element, { createNodeMock: node => {
            // The step's list item and the "…" anchor (a non-collapsable view) get platform nodes; a remount
            // would receive a new one, losing focus, selection and scroll.
            const isCard = node.props.role === 'listitem';
            if (!isCard && node.props.collapsable !== false) return undefined;
            const platformNode = { measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(100, 100, 600, 160) };
            if (isCard) cardNodes.push(platformNode);
            return platformNode;
        } });
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        const firstScroll = screen.findAllByType(KeyboardAwareScrollView as never)[0];
        const cardCount = cardNodes.length;

        paneState.detailsAvailable = false;
        viewport.window = { width: 390, height: 844 };
        getStorage().setState({ localSettings: { ...getStorage().getState().localSettings, uiMultiPanePanelsEnabled: false } });
        await screen.update(React.cloneElement(element));
        // Recomposed as the phone page (the same first cards, a compact grid) without remounting the document.
        const howWhereCard = screen.findHostByTestId('workflow-editor-how-where');
        expect(howWhereCard).not.toBeNull();
        expect(screen.findAllByType(KeyboardAwareScrollView as never)).toHaveLength(1);
        expect(screen.findAllByType(KeyboardAwareScrollView as never)[0] === firstScroll).toBe(true);
        expect(cardNodes.length).toBe(cardCount);

        paneState.detailsAvailable = true;
        viewport.window = { width: 1440, height: 1000 };
        getStorage().setState({ localSettings: { ...getStorage().getState().localSettings, uiMultiPanePanelsEnabled: true } });
        await screen.update(React.cloneElement(element));
        expect(screen.findHostByTestId('workflow-editor-how-where') === howWhereCard).toBe(true);
        expect(screen.findAllByType(KeyboardAwareScrollView as never)[0] === firstScroll).toBe(true);
        expect(cardNodes.length).toBe(cardCount);
        expect(screen.findHostByTestId('workflow-editor-step-io-close')).not.toBeNull();
    });

    it('keeps the Step options header outside the page that scrolls', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, { selectedBlockId: 'analyze' });
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        const page = screen.findByTestId('workflow-editor-inspector-options-page');
        expect(page).not.toBeNull();
        const idsIn = (root: NonNullable<typeof page>) => root.findAll((node) => typeof node.props.testID === 'string').map((node) => node.props.testID as string);
        expect(idsIn(page!)).not.toContain('workflow-editor-step-io-close');
        expect(idsIn(page!)).toContain('workflow-editor-inspector-review');
        expect(screen.findByTestId('workflow-editor-step-io-close')).not.toBeNull();
    });

    it('shows that Step options continue below the panel edge, and stops once the end is in view', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, { selectedBlockId: 'analyze' });
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        const page = () => screen.findByTestId('workflow-editor-inspector-options-page')!;
        const masked = () => Boolean(flattenTestStyle(page().props.style).maskImage);
        // FIN-DESIGN-ACCEPT-3 F3: the panel ended at the window edge with nothing saying more lies below.
        await act(async () => { page().props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 420, height: 400 } } }); });
        await act(async () => { page().props.onContentSizeChange(420, 1200); });
        expect(masked()).toBe(true);
        await act(async () => { page().props.onScroll({ nativeEvent: {
            contentOffset: { x: 0, y: 800 }, contentSize: { width: 420, height: 1200 }, layoutMeasurement: { width: 420, height: 400 } } }); });
        expect(masked()).toBe(false);
    });

    it('opens the sessions\' checkout picker at step scope from the card\'s Workspace chip, not Step options', async () => {
        const harness = await loadHarness();
        const { WorkflowStepWorkspacePicker } = await import('@/components/workflows/editor/WorkflowProjectTargetControl');
        const changed = vi.fn();
        const screen = await renderBody(harness, {
            selectedBlockId: 'analyze',
            onChange: changed,
            projectTarget: { machineId: 'machine-1', directory: '/repo/payments' },
        });
        expect(screen.root.findAllByType(WorkflowStepWorkspacePicker)).toHaveLength(0);
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-workspace');
        // WF-ACCEPT-1118 item 2 (round 1116b change a): the chip opens the picker with the step's own rows.
        expect(screen.findByTestId('workflow-editor-step-io')).toBeNull();
        const picker = screen.root.findAllByType(WorkflowStepWorkspacePicker);
        expect(picker).toHaveLength(1);
        expect(picker[0]!.props.place.target).toEqual({ machineId: 'machine-1', directory: '/repo/payments' });
        // A choice writes the step's own Workspace through the draft owner.
        const change = picker[0]!.props.workspace.onChange;
        if (!change) throw new Error('Expected the Workspace picker to accept changes');
        change({ kind: 'new_worktree', source: { kind: 'original' } });
        expect(changed.mock.calls.at(-1)?.[0].blocks.find((block: { id: string }) => block.id === 'analyze').execution.workspace)
            .toEqual({ kind: 'new_worktree', source: { kind: 'original' } });
        expect(picker[0]!.props.workspace.step.sameAsWorkflow).toBeDefined();
    });

    it('puts each Step options label above its value in the phone sheet, beside it in the panel', async () => {
        const harness = await loadHarness();
        const { WorkflowFieldPair } = await import('@/components/workflows/editor/WorkflowStepDataEditor');
        const labelBasis = (screen: Awaited<ReturnType<typeof renderBody>>) => {
            const row = screen.findByTestId('workflow-editor-inspector-workspace-row');
            const pair = row?.findAllByType(WorkflowFieldPair)[0];
            const column = pair?.findAll((node) => typeof node.type === 'string' && Array.isArray(node.props.style))[0];
            return (column?.props.style as unknown[]).reduce<unknown>((basis, part) =>
                (part !== null && typeof part === 'object' && 'flexBasis' in part ? (part as { flexBasis: unknown }).flexBasis : basis), undefined);
        };
        const wide = await renderBody(harness, { selectedBlockId: 'analyze' });
        await wide.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        expect(labelBasis(wide)).not.toBe('100%');
        await wide.unmount();

        // WF-ACCEPT-1118 item 4 (lab phone frames): at 390 the sheet's rows read label, then value.
        paneState.detailsAvailable = false;
        viewport.window = { width: 390, height: 844 };
        getStorage().setState({ localSettings: { ...getStorage().getState().localSettings, uiMultiPanePanelsEnabled: false } });
        const phone = await renderBody(harness, { selectedBlockId: 'analyze' });
        await phone.pressByTestIdAsync('workflow-editor-step-analyze-open');
        await phone.pressByTestIdAsync('workflow-editor-step-io-tabs:settings');
        expect(labelBasis(phone)).toBe('100%');
    });

    it('keeps the menus opened inside Step options within its frame', async () => {
        const harness = await loadHarness();
        const { PopoverBoundaryProvider } = await import('@/components/ui/popover/PopoverBoundary');
        const frameNode = { measureInWindow: () => {} };
        const screen = await renderBody(harness, { selectedBlockId: 'analyze' }, {
            createNodeMock: (node) => (node.props.testID === 'workflow-editor-inspector-options' ? frameNode : null),
        });
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        // WF-ACCEPT-1118 item 1: a select's menu (Other tools, Workspace) is bounded by the panel, not the window.
        const boundary = screen.root.findAllByType(PopoverBoundaryProvider)
            .find((provider) => provider.findAll((node) => node.props.testID === 'workflow-editor-inspector-options-page').length > 0);
        expect(boundary?.props.boundaryRef?.current).toBe(frameNode);
    });

    it('offers every Session field a step can set in workflow Agent and model settings, through the same controls (owner parity 2026-11-15)', async () => {
        const harness = await loadHarness();
        const changed = vi.fn();
        const screen = await renderBody(harness, {
            onChange: changed,
            authoringFacts: {
                agentTargets: [{ id: 'agent:happier.agent.claude/claude', label: 'Claude Code', target: AGENT_TARGET, agentId: 'claude' }],
            },
        });

        // Who runs it: the composer's own chips as field selects (round 1116b change b); the long tail is in More settings.
        expect(screen.findHostByTestId('workflow-editor-header-engine-agentTarget')).not.toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-more-settings-toggle');
        expect(screen.findByTestId('workflow-editor-more-settings-session')).not.toBeNull();

        await screen.pressByTestIdAsync('workflow-editor-header-engine-permissionMode');
        const { AgentInputChipPickerPopover } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPopover');
        const picker = screen.root.findAllByType(AgentInputChipPickerPopover).find(node => node.props.open);
        if (picker === undefined) throw new Error('Expected the Permissions picker');
        await act(async () => { picker.props.onSelect('yolo'); });
        expect(changed.mock.lastCall?.[0].defaults.permissionMode).toBe('yolo');
    });

    /**
     * The strict Workflow schema requires an effective Agent, so a host that
     * contributes its Agent catalog must produce a real picker here. Without
     * those facts the field stays explicitly unavailable rather than pretending
     * to offer a choice — both directions are the contract.
     */
    it('offers the host-contributed Agent targets and states unavailability without them', async () => {
        const harness = await loadHarness();
        const changed = vi.fn();
        const withoutFacts = await renderBody(harness);
        expect(withoutFacts.findByTestId('workflow-editor-header-engine-agentTarget')?.props.accessibilityLabel).toContain('workflows.input.unavailable');
        await withoutFacts.unmount();

        const screen = await renderBody(harness, {
            onChange: changed,
            authoringFacts: {
                agentTargets: [
                    { id: 'agent:happier.agent.claude/claude', label: 'Claude Code', target: AGENT_TARGET, agentId: 'claude' },
                    {
                        id: 'agent:happier.agent.codex/codex',
                        label: 'Codex',
                        agentId: 'codex',
                        target: {
                            kind: 'agent' as const,
                            identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
                        },
                    },
                ],
            },
        });

        const chip = screen.findByTestId('workflow-editor-header-engine-agentTarget');
        expect(chip).not.toBeNull();
        expect(chip?.props.accessibilityLabel).toContain('Claude Code');
    });

    it('opens the same controlled step options as the canonical phone sheet', async () => {
        viewport.window = { width: 390, height: 844 };
        paneState.detailsAvailable = false;
        const harness = await loadHarness();
        const changed = vi.fn();
        const screen = await renderBody(harness, { onChange: changed });

        expect(screen.findByTestId('workflow-editor-inspector')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-open');
        await screen.pressByTestIdAsync('workflow-editor-step-io-tabs:settings');

        // One presentation owner: the Step I/O overlay, which a phone shows as one page with one level of tabs
        // (no centred card modal beside it); its Settings hold the Step options.
        expect(screen.visibleModals()).toEqual([]);
        expect(screen.findByTestId('workflow-editor-step-io-tabs:settings')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-step-io-input-pane')).toBeNull();
        expect(screen.findByTestId('workflow-editor-inspector-options')).not.toBeNull();
        expect(changed).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('workflow-editor-step-io-close');
        expect(screen.findByTestId('workflow-editor-inspector-options')).toBeNull();
    });

    /**
     * Flow's Edit action must land on an editor that exists. A branch frame is
     * not a block, so selecting it and pressing Edit used to select an id no
     * editor owns and request focus on a prompt that was never registered — an
     * inert action. The owning group is the real editor for a branch.
     */
    it('opens the owning group editor directly when a Flow branch frame is pressed', async () => {
        const harness = await loadHarness();
        const changeView = vi.fn();
        const draft = harness.setWorkflowDefaultField(harness.createWorkflowEditorDraft({
            draftId: 'parallel-draft', name: 'Review',
            blocks: [{
                kind: 'parallel', id: 'parallel', failurePolicy: 'fail_stop',
                branches: [{
                    id: 'branch-a',
                    blocks: [{
                        kind: 'step', id: 'step-a',
                        document: { text: 'Review', references: [], attachments: [] },
                        input: [], result: { kind: 'text' },
                    }],
                }],
            }],
        }), 'agentTarget', AGENT_TARGET);
        const selections: Array<string | null> = [];
        // Flow is the editor scope's right pane on a wide layout.
        paneState.rightOpen = true;
        function Host(): React.ReactElement {
            const [selectedBlockId, setSelectedBlockId] = React.useState<string | null>(null);
            return React.createElement(harness.WorkflowEditorBody, {
                draft,
                onChange: () => {},
                machineName: 'Mac Studio',
                composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId,
                onSelectBlock: (blockId: string | null) => { selections.push(blockId); setSelectedBlockId(blockId); },
                onCustomizeBlock: () => {},
                view: 'flow',
                onChangeView: changeView,
                onRunNow: () => {},
            } as never);
        }
        const screen = await renderScreen(React.createElement(Host));

        await screen.pressByTestIdAsync('workflow-editor-flow-node-parallel#branch-a');
        // The selection is the real block the editor can show, never the frame id.
        expect(selections.at(-1)).toBe('parallel');
        expect(harness.findWorkflowBlock(draft, selections.at(-1) ?? '')?.kind).toBe('parallel');

        // Pressing it opens the group in place, with no Edit action to press first.
        expect(screen.findByTestId('workflow-editor-flow-edit-step')).toBeNull();
        // The Canvas opens the same Step I/O overlay as List (Plan D UD4, audit D4): it stays on the Canvas.
        expect(screen.findByTestId('workflow-editor-step-io')).not.toBeNull();
        expect(changeView).not.toHaveBeenCalledWith('steps');
        expect(selections.at(-1)).toBe('parallel');
        // A group has no prompt; nothing is asked to focus that cannot.
        expect(promptFocus).not.toHaveBeenCalled();
    });

    it('keeps the Canvas map while a draft is mid-edit and says on the card what it needs', async () => {
        const harness = await loadHarness();
        const step = (id: string, text: string): WorkflowStep => ({
            kind: 'step', id, document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' },
        });
        const valid = harness.setWorkflowDefaultField(harness.createWorkflowEditorDraft({
            draftId: 'canvas-draft', name: 'Triage', blocks: [step('fetch', 'Fetch the board')],
        }), 'agentTarget', AGENT_TARGET);
        // A step just added from a connection has no prompt yet.
        const midEdit = { ...valid, blocks: [...valid.blocks, step('draft', '')] } as typeof valid;
        let setDraft: (next: typeof valid) => void = () => {};
        function Host(): React.ReactElement {
            const [draft, set] = React.useState(valid);
            setDraft = set;
            return React.createElement(harness.WorkflowEditorBody, {
                draft, onChange: () => {}, machineName: 'Mac Studio', composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId: null, onSelectBlock: () => {}, onCustomizeBlock: () => {},
                view: 'flow', onChangeView: () => {}, onRunNow: () => {},
            } as never);
        }
        const screen = await renderScreen(React.createElement(Host));
        expect(screen.findByTestId('workflow-editor-flow-slot-root-1')).not.toBeNull();

        await act(async () => setDraft(midEdit));
        // What the draft needs waits for a Run now press; then its card says it, and the map keeps its connections.
        expect(screen.findByTestId('workflow-editor-flow-node-draft-issue')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        expect(screen.findByTestId('workflow-editor-flow-node-fetch')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-flow-slot-root-1')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-flow-node-draft-issue')?.props.accessibilityRole).toBe('alert');
        expect(screen.findByTestId('workflow-editor-flow-node-fetch-issue')).toBeNull();
    });

    it('names a removed Workflow input on the If that still reads it, on the Canvas and in the import review', async () => {
        const harness = await loadHarness();
        const valid = buildDraft(harness);
        const draft = { ...valid, inputs: [], blocks: [...valid.blocks, {
            kind: 'if' as const, id: 'check-child', name: 'Check the child value',
            when: { kind: 'compare' as const, operator: 'eq' as const,
                left: { kind: 'input' as const, name: 'childText' }, right: { kind: 'literal' as const, value: 'blue' } },
            then: [{ kind: 'finish' as const, id: 'done' }], otherwise: [],
        }] } as unknown as typeof valid;
        const inputGone = 'workflows.issue.inputGone:{"input":"Child Text"}';
        const screen = await renderBody(harness, { view: 'flow', draft, onRunNow: vi.fn() });
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        expect(screen.findByTestId('workflow-editor-flow-node-check-child-issue')).not.toBeNull();
        expect(screen.getTextContent()).toContain(inputGone);
        expect(screen.getTextContent()).not.toContain('workflows.issue.missing_reference');

        const { WorkflowImportReview } = await import('../editor/WorkflowImportReview');
        const { validateWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowAuthoring');
        const review = await renderScreen(<WorkflowImportReview issues={validateWorkflowEditorDraft(draft).issues} repairDraft={draft}
            onOpenRepair={() => {}} onClose={() => {}} />);
        expect(review.getTextContent()).toContain(inputGone);
    });

    it('R67B1 locates an unavailable failure-handler target when starting from the Canvas', async () => {
        const harness = await loadHarness();
        const valid = buildDraft(harness);
        const draft = { ...valid, onRunFailure: [{
            kind: 'step' as const, id: 'handler', document: { text: 'Write the incident note.', references: [], attachments: [] },
            input: [], result: { kind: 'text' as const },
            execution: { runtimeDescriptorV1: { v: 1 as const, agentId: 'claude', agent: { backendMode: 'acp' } } },
        }] };
        const onRunNow = vi.fn();
        const screen = await renderBody(harness, {
            view: 'flow', draft, onRunNow, projectTarget: { machineId: 'machine-1', directory: '/Users/me/shop' },
            authoringFacts: {
                agentTargets: [{ id: 'agent:happier.agent.claude/claude', label: 'Claude Code', target: AGENT_TARGET, agentId: 'claude' }],
            },
        });
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        expect(screen.findByTestId('workflow-editor-flow-node-handler-issue')?.props.accessibilityRole).toBe('alert');
        expect(onRunNow).not.toHaveBeenCalled();
    });

    it.each(['directly in Repeat', 'in a Group inside Repeat'] as const)('names the producer %s when a moved step is blocked and opens its repair', async (producerPlacement) => {
        const harness = await loadHarness();
        // The Canvas's own insert gives the second step the first one's result; moving it out of the Repeat breaks that input.
        const root = { kind: 'root' } as const;
        const start = harness.setWorkflowDefaultField(harness.createWorkflowEditorDraft({ draftId: 'moved', name: 'Triage', blocks: [] }), 'agentTarget', AGENT_TARGET);
        const repeat = harness.insertWorkflowEditorBlock(start, { request: { kind: 'loop' }, list: root, index: 0 });
        const body = { kind: 'loopBody', loopId: repeat.block.id } as const;
        const [first] = repeat.block.kind === 'loop' ? repeat.block.body : [];
        const added = harness.insertWorkflowEditorBlock(repeat.draft, { request: { kind: 'step' }, list: body, index: 1 });
        const write = (draft: WorkflowEditorDraft, id: string, text: string) => harness.updateWorkflowBlock(draft, id, (block) =>
            block.kind === 'step' ? { ...block, document: { ...block.document, text } } : block);
        const written = write(write(added.draft, first!.id, 'Check one issue'), added.block.id, 'Sort by owner');
        const movedOut = harness.moveWorkflowBlockToSlot(written, added.block.id, { list: root, index: 1 });
        const moved = producerPlacement === 'directly in Repeat' ? movedOut :
            harness.updateWorkflowBlock(movedOut, repeat.block.id, (block) => block.kind === 'loop' ? {
                ...block,
                body: [{ kind: 'group', id: 'check-group', name: 'Check group', body: block.body }],
            } : block);
        const ran = vi.fn();
        let latest = moved;
        function Host(): React.ReactElement {
            const [draft, set] = React.useState(moved);
            const [selected, select] = React.useState<string | null>(null);
            latest = draft;
            return React.createElement(harness.WorkflowEditorBody, {
                draft, onChange: set, machineName: 'Mac Studio', composerScope: MACHINE_COMPOSER_SCOPE,
                projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
                selectedBlockId: selected, onSelectBlock: select, onCustomizeBlock: () => {},
                view: 'flow', onChangeView: () => {}, onRunNow: ran, onSave: () => {},
            } as never);
        }
        const screen = await renderScreen(React.createElement(Host));
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        expect(ran).not.toHaveBeenCalled();
        const onCard = `workflow-editor-flow-node-${added.block.id}-issue`;
        const reason = screen.findByTestId(onCard);
        expect(reason).not.toBeNull();
        expect(reason?.props.children).toContain('Check one issue');
        // The card says it once; the page adds no second copy.
        expect(screen.findByTestId('workflow-editor-flow-unavailable')).toBeNull();
        expect(screen.findByTestId('workflow-editor-step-io')).toBeNull();

        await screen.pressByTestIdAsync('workflow-editor-validity');
        const stepIo = `workflow-editor-step-io-step-${added.block.id}`;
        expect(screen.findByTestId('workflow-editor-step-io')).not.toBeNull();
        expect(screen.findByTestId(`${stepIo}-issue`)?.props.children).toBe(reason?.props.children);
        const { chooseDropdownMenuItem } = await import('@/dev/testkit/harness/dropdownMenuHarness');
        await chooseDropdownMenuItem(screen, `${stepIo}-input-0-actions`, 'remove');
        expect(harness.findWorkflowBlock(latest, added.block.id)).toMatchObject({ input: [] });
        expect(screen.findByTestId(`${stepIo}-issue`)).toBeNull();
        expect(screen.findByTestId(onCard)).toBeNull();
    });

    it('sends two steps missing the workflow Agent to one Defaults repair on the Canvas', async () => {
        const harness = await loadHarness();
        const draft = harness.createWorkflowEditorDraft({ draftId: 'missing-default', name: 'Triage', blocks: [
            { kind: 'step', id: 'check', document: { text: 'Check the issue', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            { kind: 'step', id: 'sort', document: { text: 'Sort by owner', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ] });
        const screen = await renderBody(harness, {
            draft, view: 'flow', onRunNow: vi.fn(), onSave: vi.fn(),
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
        });
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        expect(screen.findHostByTestId('workflow-editor-flow-node-check')).not.toBeNull();
        const reason = 'workflow-editor-flow-defaults-repair';
        expect(screen.findHostByTestId(reason)?.props.accessibilityLabel).toBe('workflows.issue.chooseWorkflowAgent');
        expect(screen.findByTestId('workflow-editor-flow-node-check-issue')).toBeNull();
        expect(screen.findByTestId('workflow-editor-flow-node-sort-issue')).toBeNull();
        expect(screen.findByTestId('workflow-editor-flow-node-check-engine')).toBeNull();
        expect(screen.findByTestId('workflow-editor-flow-node-sort-engine')).toBeNull();
        expect(screen.findByTestId('workflow-editor-validity')).toBeNull();

        await screen.pressByTestIdAsync(reason);
        expect(screen.findByTestId('workflow-editor-settings-drawer-how-where-where')).not.toBeNull();
    });

    it('opens the evaluator step on its Step tab when its Flow node is pressed', async () => {
        const harness = await loadHarness();
        const changeView = vi.fn();
        const draft = harness.setWorkflowDefaultField(harness.createWorkflowEditorDraft({
            draftId: 'loop-draft', name: 'Judge',
            blocks: [{
                kind: 'loop', id: 'judge',
                repetition: {
                    kind: 'evaluate', maxIterations: 3, history: 'latest',
                    evaluator: {
                        kind: 'step', id: 'judge-step',
                        document: { text: 'Decide', references: [], attachments: [] },
                        input: [], result: { kind: 'decision', decisions: ['continue', 'stop'] },
                    },
                },
                body: [{
                    kind: 'step', id: 'summarize',
                    document: { text: 'Summarize', references: [], attachments: [] },
                    input: [], result: { kind: 'text' },
                }],
            }],
        }), 'agentTarget', AGENT_TARGET);
        paneState.rightOpen = true;
        const screen = await renderBody(harness, {
            draft, view: 'flow', selectedBlockId: null, onChangeView: changeView, onRunNow: () => {},
        });

        await screen.pressByTestIdAsync('workflow-editor-flow-node-judge-step');
        // Editing a step on the Canvas opens its Step I/O overlay on the Step tab, not the List.
        expect(screen.findByTestId('workflow-editor-step-io')).not.toBeNull();
        expect(screen.findAll(node => node.props?.testIDPrefix === 'workflow-editor-step-io-centre-tabs')[0]?.props.activeTabId).toBe('step');
        expect(changeView).not.toHaveBeenCalledWith('steps');
    });

    it('shows Machine and project as one row holding New Session\'s Machine and folder chips', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, {
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            projectMachines: [{ id: 'machine-1', metadata: { displayName: 'Mac Studio', homeDir: '/Users/me' } }],
            onChangeProjectTarget: vi.fn(),
        });

        // One row with the two chips (owner 2026-11-12), never a combined Where popover or a raw absolute path.
        const row = screen.findByTestId('workflow-editor-where-chips');
        const inRow = (testID: string) => row?.findAll((node) => node.props?.testID === testID) ?? [];
        expect(inRow('agent-input-machine-chip').length).toBeGreaterThan(0);
        expect(inRow('agent-input-path-chip').length).toBeGreaterThan(0);
        expect(screen.findByTestId('workflow-editor-where-popover')).toBeNull();
        expect(screen.getTextContent()).toContain('Mac Studio');
        expect(screen.getTextContent()).not.toContain('/Users/me/project');
    });

    it('authors a typed step input reference without interpolating it into prompt text', async () => {
        const harness = await loadHarness();
        const changed = vi.fn();
        // Adding an input is Step options' (DESIGN-7 N27), opened from the step's own chip.
        const screen = await renderBody(harness, { onChange: changed, selectedBlockId: 'analyze' });

        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        expect(screen.findHostByTestId('workflow-editor-inspector-add-input')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-io-centre-tabs:step');
        await screen.pressByTestIdAsync('workflow-editor-step-io-step-add-input');
        const next = changed.mock.calls[0]?.[0];
        expect(next.blocks[0].input).toEqual([{ kind: 'literal', value: '' }]);
        expect(next.blocks[0].document.text).toBe('Analyze the repository');
    });

    it('authors a scoped producer workspace path for a downstream step', async () => {
        const harness = await loadHarness();
        const changed = vi.fn();
        const base = buildDraft(harness);
        const draft = {
            ...base,
            blocks: [...base.blocks, {
                kind: 'step' as const,
                id: 'implement',
                document: { text: 'Implement the analysis', references: [], attachments: [] },
                input: [{ kind: 'literal' as const, value: '' }],
                result: { kind: 'text' as const },
            }],
        };
        // The binding editors show on the selected step (DESIGN-13).
        const screen = await renderBody(harness, { draft, onChange: changed, selectedBlockId: 'implement' });

        const source = dropdownField(screen, 'workflow-editor-step-implement-input-0-value');
        const reference = { kind: 'workspace', producer: { blockId: 'analyze', scope: { kind: 'current' } }, field: 'directory' };
        const folder = source.props.items.find((item) => item.id === JSON.stringify(reference))!;
        await act(async () => { source.props.onSelect(folder.id as string); });
        expect(changed.mock.calls[0]?.[0].blocks[1].input).toEqual([reference]);
    });

    it('offers Run now and Save as separate commands; Run now never saves', async () => {
        const harness = await loadHarness();
        const ran = vi.fn();
        const saved = vi.fn();
        const scheduled = vi.fn();
        const screen = await renderBody(harness, {
            onRunNow: ran,
            onSave: saved,
            onSchedule: scheduled,
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            saveStatus: { kind: 'unsaved' },
        });

        await screen.pressByTestIdAsync('workflow-editor-run-now');
        expect(ran).toHaveBeenCalledTimes(1);
        expect(saved).not.toHaveBeenCalled();
        expect(scheduled).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync('workflow-editor-save');
        expect(saved).toHaveBeenCalledTimes(1);
        expect(ran).toHaveBeenCalledTimes(1);
    });

    it('composes one page scroll: identity, the first cards, then the steps (owner 2026-11-15)', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, {
            onRunNow: () => {},
            onSave: () => {},
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            projectMachines: [{ id: 'machine-1', metadata: { displayName: 'Mac Studio', homeDir: '/Users/me' } }],
            onChangeProjectTarget: () => {},
        });

        const { KeyboardAwareScrollView } = await import('@/components/ui/keyboardAvoidance/KeyboardAwareScrollView');
        expect(screen.findAllByType(KeyboardAwareScrollView as never)).toHaveLength(1);
        expect(screen.findHostByTestId('workflow-editor-scroll')?.props.keyboardShouldPersistTaps).toBe('handled');
        const order = ['workflow-editor-header', 'workflow-editor-how-where', 'workflow-editor-list-root'];
        expect(renderedOrder(screen, order)).toEqual(order);
        // Where it runs is New Session's Machine and folder chips in How and where it runs, bordered (owner 2026-11-13).
        const placement = (testID: string) => screen.root.findAll((node) => node.props?.testID === testID && typeof node.props?.accessibilityLabel === 'string')[0]?.props;
        expect(placement('agent-input-machine-chip')?.accessibilityLabel).toBe('newSession.wizardSection.machine: Mac Studio');
        expect(placement('agent-input-path-chip')?.accessibilityLabel).toBe('newSession.wizardSection.folder: ~/project');
        expect(screen.findByTestId('workflow-editor-header-engine')).not.toBeNull();
        // The long tail waits behind More settings, closed; the document carries no settings wall.
        expect(screen.findByTestId('workflow-editor-more-settings-toggle')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-more-settings-session')).toBeNull();
        // No chip line and no settings sidebar.
        expect(screen.findByTestId('workflow-editor-chips')).toBeNull();
        expect(screen.findByType(AppPaneScopeHost).props.destinationDetails).toBeNull();
    });

    it('opens and closes Flow in the real right pane while Workflow settings is a popover, never a sidebar (owner 2026-11-15)', async () => {
        const harness = await loadHarness();
        // This case exercises three columns together. At narrower widths F3
        // deliberately folds Flow when the Settings companion opens.
        viewport.window = { width: 1920, height: 1080 };
        // Compact reading width gives spare canvas to Flow; full width permits all three columns.
        getStorage().setState({ localSettings: { ...getStorage().getState().localSettings, uiContentWidthMode: 'full' } });
        const screen = await renderBody(harness, {
            onRunNow: () => {},
            onSave: () => {},
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            projectMachines: [{ id: 'machine-1', metadata: { displayName: 'Mac Studio', homeDir: '/Users/me' } }],
            onChangeProjectTarget: () => {},
        }, { createNodeMock: element => {
            // The pane host browser measurement matches this wide viewport.
            if (element.type !== 'View' || typeof element.props.onLayout !== 'function' || element.props.testID !== undefined) return null;
            return {
                addEventListener() {}, removeEventListener() {},
                getBoundingClientRect: () => ({ left: 0, top: 0, width: 1920, height: 1080 }),
                measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(0, 0, 1920, 1080),
            };
        } });
        const host = screen.findByType(AppPaneScopeHost);
        expect(host.props.scopeId).toBe('workflow-editor');
        expect(host.props.mainMinWidthPx).toBe(420);
        expect(host.props.rightPaneBuiltinAdapter.destinationIds).toEqual(['workflow-flow']);
        expect(host.props.rightSidebarAdapter?.available).toBe(true);
        expect(host.props.detailsPaneBuiltinAdapter).toBeUndefined();
        expect(host.props.destinationDetails).toBeNull();
        expect(screen.findHostByTestId('workflow-editor-flow-node-analyze')).toBeNull();
        expect(screen.findHostByTestId('workflow-editor-settings-pane')).toBeNull();
        expect(screen.findHostByTestId('pane-main-hide')).toBeNull();
        await selectColumnTab('side', 'flow');
        expect(screen.findHostByTestId('workflow-editor-flow-node-analyze')).not.toBeNull();
        // Something stands beside the editor now: its one band offers to hide the workflow.
        expect(screen.findAllHostsByTestId('pane-main-hide')).toHaveLength(1);
        await screen.pressByTestIdAsync('workflow-editor-flow-node-analyze');
        expect(screen.findHostByTestId('workflow-editor-step-analyze-prompt')).not.toBeNull();
        expect(paneUiState.readAll()?.['workflow-editor']?.right.isOpen).toBe(true);

        // Workflow settings live in How and where it runs: Flow stays where it is.
        expect(screen.findByTestId('workflow-editor-how-where-settings')).toBeNull();
        expect(host.props.destinationDetails).toBeNull();
        expect(screen.findHostByTestId('workflow-editor-flow-node-analyze')).not.toBeNull();
        const { invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
        await act(async () => {
            expect(await invokeScopeAction('shell.column.set', { column: 'side', visible: true, tab: 'settings' })).not.toEqual({ ok: true });
        });
        await selectColumnTab('side', 'flow');
        expect(screen.findHostByTestId('workflow-editor-flow-node-analyze')).toBeNull();
        expect(paneUiState.readAll()?.['workflow-editor']?.right.isOpen).toBe(false);
    });

    it('keeps an untouched draft silent and reveals one validity readout after a refused Run', async () => {
        const harness = await loadHarness();
        viewport.window = { width: 390, height: 844 };
        paneState.detailsAvailable = false;
        const ran = vi.fn();
        const draft = harness.updateWorkflowBlock(buildDraft(harness, { text: '' }), 'analyze', (block) => ({
            ...block, name: 'Review changes',
        }));
        const screen = await renderBody(harness, {
            draft,
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            onRunNow: ran,
            onSave: () => {},
        });
        expect(screen.findByTestId('workflow-editor-validity')).toBeNull();

        await screen.pressByTestIdAsync('workflow-editor-run-now');
        expect(ran).not.toHaveBeenCalled();
        const label = screen.findHostByTestId('workflow-editor-validity')?.props.accessibilityLabel;
        expect(label).toContain('Review changes');
        expect(label).toContain('workflows.issue.emptyPrompt');
        const status = screen.findByTestId('workflow-editor-save-status');
        expect(status?.findAll((node) => node.props?.testID === 'workflow-editor-validity').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('workflow-editor-validity').filter((node) => typeof node.type === 'string').length).toBe(1);

        await screen.pressByTestIdAsync('workflow-editor-validity');
        expect(screen.findByTestId('workflow-editor-step-io-step-analyze-issue')).not.toBeNull();
    });

    it.each([
        ['with a save line', { onSave: () => {} }],
        ['after a save that failed', { onSave: () => {}, saveStatus: { kind: 'failed', reason: 'The Home was away.' } }],
        ['on a page without a save line', { onDuplicate: () => {} }],
    ] as const)('names the one thing to fix under the band, where it has room, %s', async (_page, page) => {
        const harness = await loadHarness();
        viewport.window = { width: 1440, height: 900 };
        const screen = await renderBody(harness, {
            draft: harness.updateWorkflowBlock(buildDraft(harness, { text: '' }), 'analyze', (block) => ({ ...block, name: 'Review changes' })),
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            onRunNow: () => {},
            ...page,
        });
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        const reason = [screen.findHostByTestId('workflow-editor-save-reason')?.props.children].flat().join('');
        expect(reason).toContain('Review changes');
        expect(reason).toContain('workflows.issue.emptyPrompt');
        expect(screen.findHostByTestId('workflow-editor-validity')?.props.accessibilityLabel).not.toContain('Review changes');
        // An editable page says it on that line too, so nothing in the band can cut it.
        if (!('onDuplicate' in page)) expect(screen.findByTestId('workflow-editor-header')!
            .findAll((node) => node.props?.testID === 'workflow-editor-validity')).toHaveLength(0);
    });

    it.each([390, 1440])('says once that the Workflow was saved and its trigger was not, at %s px', async (width) => {
        const harness = await loadHarness();
        viewport.window = { width, height: 900 };
        const reason = 'Workflow saved · The trigger now runs something else';
        const keep = vi.fn();
        const screen = await renderBody(harness, { onSave: () => {}, onRunNow: () => {}, saveStatus: { kind: 'failed', workflowSaved: true, reason,
            choices: [{ id: 'trigger-keep', label: 'Keep as is', onPress: keep }] } });
        const text = screen.getTextContent();
        expect(text).not.toContain('workflows.page.saveStatus.failed');
        expect(text.split(reason)).toHaveLength(2);
        expect(text.indexOf('Keep as is')).toBeGreaterThan(text.indexOf(reason));
        await screen.pressByTestIdAsync('workflow-editor-trigger-keep');
        expect(keep).toHaveBeenCalledTimes(1);
    });

    it('gives a Workflow that changed elsewhere its own row under the band, with its answers', async () => {
        const harness = await loadHarness();
        viewport.window = { width: 1440, height: 900 };
        const screen = await renderBody(harness, { onSave: () => {}, onRunNow: () => {}, onSaveAsCopy: () => {},
            saveConflict: { currentDraft: null, currentRevision: null } });
        const copies = screen.findAllByTestId('workflow-editor-save-as-copy').filter(node => typeof node.type === 'string');
        expect(copies).toHaveLength(1);
        const row = screen.findByTestId('workflow-editor-save-outcome');
        expect(row?.findAll(node => node.props.testID === 'workflow-editor-save-as-copy').length).toBeGreaterThan(0);
    });

    it('says a missing prompt under the prompt and a missing Agent under the Agent picker', async () => {
        const harness = await loadHarness();
        viewport.window = { width: 390, height: 844 };
        paneState.detailsAvailable = false;
        const screen = await renderBody(harness, {
            draft: { ...buildDraft(harness, { text: '' }), defaults: {} },
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            onRunNow: () => {},
            onSave: () => {},
        });
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        await screen.pressByTestIdAsync('workflow-editor-validity');

        const issues = (testID: string) => screen.findAllByTestId(testID)
            .filter((node) => typeof node.type === 'string').map((node) => [node.props.children].flat().join(''));
        expect(issues('workflow-editor-step-io-step-analyze-issue')).toEqual(['workflows.issue.emptyPrompt']);
        expect(issues('workflow-editor-step-io-step-analyze-agent-issue')).toEqual(['workflows.issue.target_unavailable']);
    });

    it('counts every issue at once: an unwritten prompt and a blank required Action field (DESIGN-7 P3)', async () => {
        const harness = await loadHarness();
        const base = buildDraft(harness, { text: '' });
        const draft = { ...base, blocks: [...base.blocks,
            { kind: 'action' as const, id: 'notify', actionId: 'notifications.notify_me', input: { message: { kind: 'literal' as const, value: '' } } }] };
        const onChangeView = vi.fn();
        const screen = await renderBody(harness, {
            draft,
            view: 'flow',
            onChangeView,
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            onRunNow: () => {},
            onSave: () => {},
        });
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        // The canonical validator's one pass: the prompt and the Message, not "1" then "1 more".
        const readout = 'workflow-editor-validity';
        const control = screen.findHostByTestId(readout);
        expect(control?.props.role ?? control?.props.accessibilityRole).toBe('link');
        expect(screen.getTextContent()).toContain('workflows.page.issuesToFix:{"count":2,"saveBlocked":true}');
        await screen.pressByTestIdAsync(readout);
        expect(onChangeView).toHaveBeenCalledWith('steps');
        expect(screen.findByTestId('workflow-editor-step-io')).toBeNull();
    });

    it('says nothing about readiness on a valid draft: the line names only what is not ready (07 §2.3 item 11)', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, {
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            onRunNow: () => {},
            onSave: () => {},
        });
        expect(screen.findByTestId('workflow-editor-save-status')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-ready')).toBeNull();
        expect(screen.getTextContent()).not.toContain('workflows.page.readyToRun');
    });

    it('does not claim Ready while the canonical Run command still needs a target', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, {
            projectTarget: null,
            onRunNow: () => {},
            onSave: () => {},
            saveStatus: { kind: 'saved', savedAtMs: null },
        });
        expect(screen.findByTestId('workflow-editor-ready')).toBeNull();
        expect(screen.findByTestId('workflow-editor-save-status')).not.toBeNull();
    });

    it('opens the Where picker instead of refusing when Run now has no machine', async () => {
        const harness = await loadHarness();
        const ran = vi.fn();
        const screen = await renderBody(harness, {
            projectTarget: null,
            machineName: null,
            projectMachines: [{ id: 'machine-1', metadata: { displayName: 'Mac Studio', homeDir: '/Users/me' } }],
            onChangeProjectTarget: () => {},
            onRunNow: ran,
        });
        const placement = (testID: string) => screen.root.findAll((node) => node.props?.testID === testID && typeof node.props?.accessibilityLabel === 'string')[0]?.props;
        // Missing is stated once, by the Machine chip; the folder chip waits in place, disabled.
        expect(placement('agent-input-machine-chip')?.accessibilityLabel).toBe('newSession.wizardSection.machine: agentInput.runOn');
        expect(placement('agent-input-machine-chip')?.expanded).toBe(false);
        expect(placement('agent-input-path-chip')?.disabled).toBe(true);
        expect(placement('agent-input-path-chip')?.accessibilityLabel).toBe('newSession.wizardSection.folder: newSession.folder.chooseMachineFirst');

        await screen.pressByTestIdAsync('workflow-editor-run-now');
        expect(ran).not.toHaveBeenCalled();
        expect(placement('agent-input-machine-chip')?.expanded).toBe(true);
        expect(announcementWrites).not.toHaveBeenCalled();
    });

    /**
     * UX §1/§4.2: the first prompt is the visual center, not something reached
     * after a schema wall. Inputs and shared defaults are optional refinements
     * and follow the authored steps.
     */
    it('composes the first cards, More settings within them, then the blocks, for a host without page commands', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, {
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            projectMachines: [{ id: 'machine-1', metadata: { displayName: 'Mac Studio', homeDir: '/Users/me' } }],
            onChangeProjectTarget: () => {},
        });

        const order = [
            'workflow-editor-how-where',
            'workflow-editor-where-chips',
            'workflow-editor-inputs',
            'workflow-editor-more-settings',
            'workflow-editor-list-root',
        ];
        expect(renderedOrder(screen, order)).toEqual(order);
    });

    /**
     * Round 1116b (change e): every workflow setting is in How and where it runs. Where, Who, Each step and the
     * inputs are rows of the card; the long tail waits behind More settings, closed until the person opens it.
     */
    it('keeps the long tail behind More settings until the person opens it', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, { draft: harness.createWorkflowEditorDraft({ draftId: 'draft-quiet', name: 'Quiet' }) });
        expect(screen.findByTestId('workflow-editor-where-chips')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-inputs')).not.toBeNull();
        expect(segmentedField(screen, 'workflow-editor-defaults-continuity-conversation').props.value).toBe('shared_run');
        expect(screen.findByTestId('workflow-editor-more-settings-session')).toBeNull();
        // The workflow's Result sits at the page foot on the spine, never behind More settings (round 1116).
        expect(screen.findByTestId('workflow-editor-result-final-output-editor')).not.toBeNull();

        await screen.pressByTestIdAsync('workflow-editor-more-settings-toggle');
        expect(screen.findByTestId('workflow-editor-more-settings-session')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-more-settings-final-output-editor')).toBeNull();
        await screen.unmount();
    });

    /**
     * Continuing a workspace reuses its exact dirty state, and parallel branches
     * that resolve to one directory write to it together. Both are allowed and
     * both are stated where the choice is made — only when they apply.
     */
    it('discloses workspace reuse and shared parallel writes only where they apply', async () => {
        const harness = await loadHarness();
        const linear = await renderBody(harness);
        expect(linear.findByTestId('workflow-editor-defaults-continuity-workspace-shared-parallel-note')).toBeNull();
        await linear.unmount();

        const withParallel = harness.insertWorkflowBlock(buildDraft(harness), {
            list: { kind: 'root' },
            block: harness.createWorkflowBlock('parallel', new Set(['analyze'])),
        });
        const parallel = await renderBody(harness, { draft: withParallel });
        expect(parallel.findByTestId('workflow-editor-defaults-continuity-workspace-shared-parallel-note')).not.toBeNull();
        await parallel.unmount();

        const isolated = await renderBody(harness, {
            draft: harness.setWorkflowDefaultField(withParallel, 'workspace', {
                kind: 'new_worktree',
                source: { kind: 'original' },
            }),
        });
        expect(isolated.findByTestId('workflow-editor-defaults-continuity-workspace-shared-parallel-note')).toBeNull();
    });

    /**
     * The runtime continues an earlier conversation only with that
     * conversation's Agent and folder; a mismatch is refused, never silently
     * forked. That consequence is stated on the continuation choices, and
     * nowhere a new conversation is already what runs.
     */
    it('states that a continued conversation keeps its Agent and folder only on continuation choices', async () => {
        const harness = await loadHarness();
        const noteId = 'workflow-editor-defaults-continuity-conversation-continuation-note';
        const shared = await renderBody(harness);
        expect(shared.findByTestId(noteId)).toBeNull();
        await shared.unmount();

        const fresh = await renderBody(harness, {
            draft: harness.setWorkflowDefaultField(buildDraft(harness), 'conversation', { kind: 'fresh' }),
        });
        expect(fresh.findByTestId(noteId)).toBeNull();
        await fresh.unmount();

        const continued = await renderBody(harness, {
            draft: harness.setWorkflowDefaultField(
                buildDraft(harness),
                'conversation',
                { kind: 'existing_session', sessionId: 'session-9', machineId: 'machine-1' },
            ),
            existingSessions: [{ sessionId: 'session-9', machineId: 'machine-1', label: 'Ship release' }],
        });
        expect(continued.findByTestId(noteId)?.props.children).toBe('workflows.conversation.continuingKeepsAgentAndFolder');
        await continued.unmount();
    });

    it('says parallel branches use separate conversations for inherited and fresh Agents', async () => {
        const harness = await loadHarness();
        const noteId = 'workflow-editor-inspector-parallel-parallel-1-separate-conversations';
        const withParallel = harness.insertWorkflowBlock(buildDraft(harness), {
            list: { kind: 'root' },
            block: harness.createWorkflowBlock('parallel', new Set(['analyze'])),
        });
        const shared = await renderBody(harness, { draft: withParallel });
        expect(shared.findByTestId('workflow-editor-parallel-parallel-1')).not.toBeNull();
        await shared.pressByTestIdAsync('workflow-editor-parallel-parallel-1-summary');
        expect(shared.findByTestId(noteId)?.props.children).toBe('workflows.conversation.branchesUseSeparate');
        await shared.unmount();

        const freshDraft = harness.setWorkflowDefaultField(withParallel, 'conversation', { kind: 'fresh' });
        const fresh = await renderBody(harness, { draft: freshDraft });
        await fresh.pressByTestIdAsync('workflow-editor-parallel-parallel-1-summary');
        expect(fresh.findByTestId(noteId)?.props.children).toBe('workflows.conversation.branchesUseSeparate');
        await fresh.unmount();

        const oneShared = await renderBody(harness, {
            draft: harness.setWorkflowStepExecutionField(freshDraft, 'step-1', 'conversation', { kind: 'shared_run' }),
        });
        await oneShared.pressByTestIdAsync('workflow-editor-parallel-parallel-1-summary');
        expect(oneShared.findByTestId(noteId)).toBeNull();
        await oneShared.unmount();
    });

    it('keeps Undo and Redo in the phone\'s "…" menu, so an edit never moves Run now out of the navigation bar', async () => {
        viewport.window = { width: 390, height: 700 };
        paneState.detailsAvailable = false;
        const harness = await loadHarness();
        const undo = vi.fn();
        const listeners = new Set<() => void>();
        const history = { undoLabel: null as string | null, redoLabel: null, undo, redo: () => {},
            subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
        const screen = await renderBody(harness, { onRunNow: () => {}, onSave: () => {}, history });
        const { NavigationHeaderActions } = await import('@/components/ui/layout/NavigationHeaderActions');
        const bar = () => screen.findAllByType(NavigationHeaderActions).map((node) => node.props).find((props) => props.primary != null);
        const row = (id: string) => (screen.findAll((node) => node.props?.testID === 'workflow-editor-menu' && Array.isArray(node.props?.actions))[0]!
            .props.actions as ReadonlyArray<{ id: string; category?: string; disabled?: boolean; onSelect: () => void }>).find((action) => action.id === id);
        expect(bar()?.primary.testID).toBe('workflow-editor-run-now');
        expect(row('undo')?.disabled).toBe(true);
        // The pair is a group of its own, parted from the page's commands.
        expect(row('redo')?.category).toBe(row('undo')?.category);
        expect(row('workflow-settings')?.category).not.toBe(row('undo')?.category);

        history.undoLabel = 'Rename step';
        await act(async () => { for (const listener of listeners) listener(); });
        // Nothing joins the bar beside Run now, so it keeps its place.
        expect(bar()?.primary.testID).toBe('workflow-editor-run-now');
        expect(bar()?.trailing ?? null).toBeNull();
        expect(screen.findHostByTestId('workflow-editor-page-tabs')).not.toBeNull();
        expect(row('undo')?.disabled).toBe(false);
        expect(row('redo')?.disabled).toBe(true);
        await act(async () => row('undo')!.onSelect());
        expect(undo).toHaveBeenCalledTimes(1);
    });

    it('keeps the phone Canvas in the editor shell and returns from the Step page to Canvas', async () => {
        viewport.window = { width: 390, height: 844 };
        paneState.detailsAvailable = false;
        const harness = await loadHarness();
        const home = await serveActionHomes({ homes: [{ key: 'canvas', serverUrl: 'https://workflow-phone-canvas.test', accountId: 'canvas-account' }],
            route: request => createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined });
        bindingBoundaries.push(() => home.dispose());
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const initial = buildDraft(harness);
        const change = vi.fn();
        let bound = false;
        function Editor() {
            const { binding } = useServerCredentialAccountScopeBinding(home.homes.canvas!.id);
            const [draft, setDraft] = React.useState(initial);
            bound = Boolean(binding);
            const [view, setView] = React.useState<React.ComponentProps<typeof harness.WorkflowEditorBody>['view']>('steps');
            const [selectedBlockId, selectBlock] = React.useState<string | null>(null);
            return <harness.WorkflowEditorBody accountLifetime={binding} draft={draft} view={view} onChangeView={setView}
                selectedBlockId={selectedBlockId} onSelectBlock={selectBlock} onChange={(next) => {
                    change(next);
                    setDraft(next);
                }} onCustomizeBlock={() => {}}
                machineName="Mac Studio" composerScope={MACHINE_COMPOSER_SCOPE} onSave={() => {}} saveStatus={{ kind: 'unsaved' }} />;
        }
        const screen = await renderScreen(<Editor />);
        await vi.waitFor(() => expect(bound).toBe(true));
        const card = 'workflow-editor-flow-node-analyze';
        expect(screen.findByTestId(card)).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-view:flow');
        expect(screen.findByTestId('workflow-editor-header')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-save')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-menu')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-view:steps')).not.toBeNull();
        await screen.pressByTestIdAsync(card);
        expect(screen.findByTestId('workflow-editor-step-io-back-line')).not.toBeNull();
        expect(screen.findByTestId(card)).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-io-close');
        expect(screen.findByTestId(card)).not.toBeNull();
        const connection = 'workflow-editor-flow-slot-root-1';
        await screen.pressByTestIdAsync(connection);
        await screen.pressByTestIdAsync(`selection-list:add-root:option:${connection}-wait`);
        expect(change).toHaveBeenCalledTimes(1);
        const inserted = (change.mock.lastCall?.[0] as WorkflowEditorDraft).blocks[1]!;
        expect(inserted.kind).toBe('wait');
        expect((change.mock.lastCall?.[0] as WorkflowEditorDraft).blocks[0]).toEqual(initial.blocks[0]);
        await screen.pressByTestIdAsync('workflow-editor-view:sentence');
        expect(screen.findByTestId(card)).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-view:flow');
        expect(screen.findByTestId(card)).not.toBeNull();
        expect(screen.findByTestId(`workflow-editor-flow-node-${inserted.id}`)).not.toBeNull();
    });

    it('gives a phone held sideways its height for the Canvas and keeps Save beside the views', async () => {
        viewport.window = { width: 560, height: 402 };
        paneState.detailsAvailable = false;
        const harness = await loadHarness();
        const { StyleSheet } = await import('react-native');
        const drawn = (screen: Awaited<ReturnType<typeof renderBody>>, testID: string) => {
            let node = screen.findByTestId(testID);
            expect(node).not.toBeNull();
            for (; node; node = node.parent) {
                if ((StyleSheet.flatten(node.props.style) as { display?: string } | undefined)?.display === 'none') return false;
            }
            return true;
        };
        const props = { onSave: () => {}, saveStatus: { kind: 'unsaved' }, createOwnerField: React.createElement('View', { testID: 'owner-field' }) } as const;
        const sideways = await renderBody(harness, { ...props, view: 'flow' });
        expect(sideways.findByTestId('workflow-editor-flow-node-analyze')).not.toBeNull();
        // Out of sight, it still hands the navigation bar its menu and Run now.
        expect(drawn(sideways, 'workflow-editor-header')).toBe(false);
        expect(sideways.findByTestId('owner-field')).toBeNull();
        expect(drawn(sideways, 'workflow-editor-save')).toBe(true);
        expect(sideways.findByTestId('workflow-editor-view:steps')).not.toBeNull();
        await sideways.unmount();
        // The List scrolls, so it keeps the whole page.
        const list = await renderBody(harness, { ...props, view: 'steps' });
        expect(drawn(list, 'workflow-editor-header')).toBe(true);
        expect(list.findByTestId('owner-field')).not.toBeNull();
    });

    it('closes an open phone step page with the browser or device Back before the Workflow is left', async () => {
        viewport.window = { width: 390, height: 844 };
        paneState.detailsAvailable = false;
        const harness = await loadHarness();
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
        const { createWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
        const steps = new Map<string, Readonly<{ consume: () => boolean; keepsPage?: boolean }>>();
        const ref = { kind: 'workflow', params: { id: 'saved' } } as const;
        const wrapper = ({ children }: React.PropsWithChildren) => <WorkspaceNavigationProvider value={{
            active: true, state: createWorkspaceState({ id: 'workflow-tab', target: ref, pinned: false, preview: false }),
            canGoBack: true, canGoForward: false, openHref: () => true,
            activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {}, back: () => {}, forward: () => {},
            navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
            registerBackStep: (tabId, consume, keepsPage) => {
                steps.set(tabId, { consume, keepsPage });
                return () => { steps.delete(tabId); };
            },
        }}><DestinationInstanceHost phone tabId="workflow-tab" ref={ref} pathname="/workflows/saved" focused visible
            navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>{children}</DestinationInstanceHost></WorkspaceNavigationProvider>;
        const screen = await renderBody(harness, { view: 'flow', onSave: () => {}, saveStatus: { kind: 'unsaved' } }, { wrapper });
        const card = 'workflow-editor-flow-node-analyze';
        expect(steps.size).toBe(0);
        await screen.pressByTestIdAsync(card);
        expect(screen.findByTestId('workflow-editor-step-io-back-line')).not.toBeNull();
        expect(steps.get('workflow-tab')?.keepsPage).toBe(true);
        await act(async () => { expect(steps.get('workflow-tab')!.consume()).toBe(true); });
        expect(screen.findByTestId('workflow-editor-step-io-back-line')).toBeNull();
        expect(screen.findByTestId(card)).not.toBeNull();
        expect(steps.size).toBe(0);
    });

    it.each([2, 20])('keeps phone camera movement out of the %i-step draft and skips the hidden Canvas', async count => {
        viewport.window = { width: 390, height: 844 };
        paneState.detailsAvailable = false;
        const harness = await loadHarness();
        const flow = await import('../flow/workflowFlowProjection');
        const { GestureDetector } = await import('react-native-gesture-handler');
        const { WORKFLOW_RUN_STORAGE_HTTP_PATH } = await import('@happier-dev/protocol/workflows/workflowRunStorageV1');
        const { WorkflowRunSourceSummariesResultV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const workflowId = `10000000-0000-4000-8000-${String(count).padStart(12, '0')}`;
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const features = createRootLayoutFeaturesResponse();
        const home = await serveActionHomes({
            homes: [{ key: 'camera', serverUrl: 'https://workflow-phone-camera.test', accountId: 'camera-account', currentAccount: true }],
            route: request => {
                if (request.path === '/v1/features') {
                    return Response.json({ ...features, features: { ...features.features, workflows: { enabled: true },
                        automations: { ...features.features.automations, enabled: true } } });
                }
                if (request.path === WORKFLOW_RUN_STORAGE_HTTP_PATH) {
                    return Response.json(WorkflowRunSourceSummariesResultV1Schema.parse({ summaries: [], remainingSourceArtifactIds: [] }));
                }
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            },
        });
        bindingBoundaries.push(() => home.dispose());
        const runRequests = () => home.httpRequests.filter(request => request.path === WORKFLOW_RUN_STORAGE_HTTP_PATH);
        const draft = buildDraft(harness);
        const store = harness.createWorkflowEditorReadable<WorkflowEditorDraft>({
            ...draft,
            blocks: Array.from({ length: count }, (_, index) => ({
                ...draft.blocks[0]!, id: `step-${index}`,
            })),
        });
        const onChange = vi.fn(store.set);
        const onSelect = vi.fn();
        const publication = vi.fn();
        const stop = store.subscribe(publication);
        const project = vi.spyOn(flow, 'projectWorkflowFlow');
        let bound = false;
        function Editor({ view }: { view: 'steps' | 'flow' }) {
            const { binding } = useServerCredentialAccountScopeBinding(home.homes.camera!.id);
            bound = Boolean(binding);
            return <harness.StoreWorkflowEditorBody draftStore={store} onChange={onChange} selectedBlockId={null} onSelectBlock={onSelect}
                onCustomizeBlock={onSelect} view={view} onChangeView={() => {}} onSave={() => {}}
                accountLifetime={binding} currentWorkflowRef={workflowId}
                machineName="Mac Studio" composerScope={MACHINE_COMPOSER_SCOPE} />;
        }
        try {
            const browser = announcementDocument!.window;
            vi.stubGlobal('Image', browser.Image);
            const screen = await renderScreen(<Editor view="steps" />, {
                // A saved Workflow's linked row mounts a real browser drag binding.
                createNodeMock: node => node.type === 'View' || node.type === 'Pressable' ? browser.document.createElement('div') : null,
            });
            await vi.waitFor(() => expect(bound).toBe(true));
            expect(runRequests()).toHaveLength(0);
            await screen.update(<Editor view="flow" />);
            await vi.waitFor(() => expect(runRequests()).toHaveLength(1));
            expect(runRequests()[0]?.body).toMatchObject({ operation: 'summaries', request: { sourceArtifactIds: [workflowId] } });
            await flushHookEffects();
            const settledRequests = home.httpRequests.length;
            const layout = (name: string, width: number, height: number) => {
                const view = screen.findHostByTestId(`workflow-editor-flow-${name}`);
                expect(view).not.toBeNull();
                view!.props.onLayout({ nativeEvent: { layout: { width, height } } });
            };
            await act(async () => {
                layout('viewport', 390, 600);
                layout('drawing', 600, 800);
            });
            expect(project.mock.calls.length).toBeGreaterThan(0);
            type Gesture = { __config: { testId: string }; __handlers: Record<string, (event: Record<string, number>, success?: boolean) => void> };
            const gestures = screen.findAllByType(GestureDetector).flatMap(node => (node.props.gesture.gestures ?? []) as Gesture[]);
            const handlers = (name: string) => gestures.find(gesture => gesture.__config.testId === `media-${name}`)!.__handlers;
            project.mockClear();
            const pinch = handlers('pinch');
            const pan = handlers('pan');
            const focal = { focalX: 180, focalY: 250, numberOfPointers: 2 };
            const motion = { translationX: 40, translationY: 20, velocityX: 0, velocityY: 0, numberOfPointers: 1 };
            await act(async () => {
                pinch.onStart(focal);
                pinch.onUpdate({ ...focal, scale: 1.5 });
                pinch.onEnd({});
                pinch.onFinalize({}, true);
                pan.onStart(motion);
                pan.onUpdate(motion);
                pan.onEnd(motion);
                pan.onFinalize({}, true);
            });
            await act(async () => layout('viewport', 600, 390));
            await flushHookEffects();
            expect(home.httpRequests).toHaveLength(settledRequests);
            expect(project).not.toHaveBeenCalled();
            expect(publication).not.toHaveBeenCalled();
            expect(onChange).not.toHaveBeenCalled();
            expect(onSelect).not.toHaveBeenCalled();

            await screen.update(<Editor view="steps" />);
            project.mockClear();
            await act(async () => store.set({
                ...store.get(), blocks: store.get().blocks.map(block => ({ ...block, name: 'Updated step' })),
            }));
            await flushHookEffects();
            expect(screen.findByTestId('workflow-editor-flow-canvas-surface')).toBeNull();
            expect(project).not.toHaveBeenCalled();
            expect(home.httpRequests).toHaveLength(settledRequests);
        } finally {
            project.mockRestore();
            stop();
        }
    });

    it('ends the phone page above the floating tab bar instead of under it', async () => {
        viewport.window = { width: 390, height: 700 };
        paneState.detailsAvailable = false;
        const harness = await loadHarness();
        const { StyleSheet } = await import('react-native');
        const { SessionCockpitBottomChromeHeightContext } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
        const floatingNavigation = ({ children }: React.PropsWithChildren) =>
            <SessionCockpitBottomChromeHeightContext.Provider value={84}>{children}</SessionCockpitBottomChromeHeightContext.Provider>;
        const screen = await renderBody(harness, { onRunNow: () => {}, onSave: () => {}, saveStatus: { kind: 'unsaved' } },
            { wrapper: floatingNavigation });
        const { KeyboardAwareScrollView } = await import('@/components/ui/keyboardAvoidance/KeyboardAwareScrollView');
        const scroll = screen.findAllByType(KeyboardAwareScrollView as never)[0];
        expect(Number(StyleSheet.flatten(scroll?.props.contentContainerStyle)?.paddingBottom)).toBeGreaterThanOrEqual(84);
    });

    it('recomposes on a phone: the name stays in the page, value rows, Steps | Flow, and the tab bar keeps the bottom', async () => {
        viewport.window = { width: 390, height: 700 };
        paneState.detailsAvailable = false;
        const harness = await loadHarness();
        const { KeyboardAwareScrollView } = await import('@/components/ui/keyboardAvoidance/KeyboardAwareScrollView');
        const screen = await renderBody(harness, { onRunNow: () => {}, onSave: () => {}, saveStatus: { kind: 'unsaved' },
            projectMachines: [{ id: 'machine-1', metadata: { displayName: 'Mac Studio', homeDir: '/Users/me' } }],
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/app' }, onChangeProjectTarget: () => {} });

        expect(screen.findAllByType(KeyboardAwareScrollView as never)).toHaveLength(1);
        // The same pane host as a wide page (one tree across widths), without side slots on a phone.
        expect(screen.findAllByType(AppPaneScopeHost)).toHaveLength(1);
        expect(screen.findHostByTestId('workflow-editor-flow-pane')).toBeNull();
        expect(screen.findByTestId('workflow-editor-name')).not.toBeNull();
        const order = [
            'workflow-editor-header',
            'workflow-editor-save-status',
            'workflow-editor-how-where',
            'workflow-editor-list-root',
        ];
        expect(renderedOrder(screen, order)).toEqual(order);
        // No page bar of its own, so the shell's tab bar keeps the bottom (owner 2026-11-10, item 25).
        expect(screen.findHostByTestId('workflow-editor-phone-bar')).toBeNull();
        // Run now stays the page's one primary, carried by the navigation header on a phone.
        const { NavigationHeaderActions } = await import('@/components/ui/layout/NavigationHeaderActions');
        expect(screen.findAllByType(NavigationHeaderActions).flatMap((node) => node.props.primary ? [node.props.primary.testID] : []))
            .toEqual(['workflow-editor-run-now']);
        // Save is the save line's own action; Add ends the document, as on a wide page.
        expect(screen.findHostByTestId('workflow-editor-save')).not.toBeNull();
        expect(screen.findHostByTestId('workflow-editor-add-root')).not.toBeNull();
        // The steps come first on a phone: with Where chosen, How and where it runs rests as its sentence.
        expect(screen.findByTestId('workflow-editor-where-chips')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-how-where-toggle');
        // Where it runs and the Agent are chosen in place in How and where it runs (owner 25, owner 2026-11-15):
        // the Where owner's chips and the shared engine chips, never a detour through Workflow settings.
        const whereRow = screen.findByTestId('workflow-editor-where-chips');
        const machineChip = whereRow?.findAll((node) => node.props?.testID === 'agent-input-machine-chip'
            && typeof node.props?.onPress === 'function')[0];
        await act(async () => { machineChip?.props.onPress(); });
        expect(screen.visibleModals()).toHaveLength(0);
        expect(screen.findAllByTestId('workflow-editor-machine-option:machine-1').length).toBeGreaterThan(0);
        expect(screen.findByTestId('workflow-editor-how-where-who')?.findAll((node) => node.props?.testID === 'workflow-editor-header-engine').length)
            .toBeGreaterThan(0);
        await screen.unmount();
    });

    const notifyMe = { kind: 'action' as const, id: 'notify', actionId: 'notifications.notify_me',
        input: { message: { kind: 'literal' as const, value: 'Done' } } };
    const readSpec = { kind: 'action' as const, id: 'read', actionId: 'action.spec.get',
        input: { id: { kind: 'literal' as const, value: 'session.list' } } };
    it.each([
        { name: 'a changing Action', lists: { blocks: [notifyMe] }, shown: true },
        { name: 'only a read-only Action', lists: { blocks: [readSpec] }, shown: false },
        { name: 'a changing Action under "If it fails"',
            lists: { blocks: [{ ...readSpec, onFailure: { then: 'continue' as const, steps: [notifyMe] } }] }, shown: true },
        { name: 'a changing Action under "When the run fails"', lists: { blocks: [readSpec], onRunFailure: [notifyMe] }, shown: true },
        { name: 'a changing Action under "Always at the end"', lists: { blocks: [readSpec], alwaysAtEnd: [notifyMe] }, shown: true },
    ])('offers the Workflow approval profile alone, without an agent step, for $name', async ({ lists, shown }) => {
        const harness = await loadHarness();
        const { agentTarget: _agent, ...defaults } = buildDraft(harness).defaults;
        const screen = await renderBody(harness, { draft: { ...buildDraft(harness), defaults, ...lists } });
        if (screen.findByTestId('workflow-editor-how-where-each-step') === null) await screen.pressByTestIdAsync('workflow-editor-how-where-toggle');
        expect(screen.findByTestId('workflow-editor-how-where-each-step')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-header-engine-approvalProfileId') !== null).toBe(shown);
        // Nothing here runs an Agent, so no Agent, model or permission choice appears beside it.
        expect(screen.findByTestId('workflow-editor-header-engine-agentTarget')).toBeNull();
        expect(screen.findByTestId('workflow-editor-header-engine-permissionMode')).toBeNull();
        await screen.unmount();
    });

    it('offers the Agent when the only agent step runs at the end', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness);
        const screen = await renderBody(harness, { draft: { ...draft, blocks: [readSpec], alwaysAtEnd: draft.blocks } });
        if (screen.findByTestId('workflow-editor-how-where-each-step') === null) await screen.pressByTestIdAsync('workflow-editor-how-where-toggle');
        expect(screen.findByTestId('workflow-editor-header-engine-agentTarget')).not.toBeNull();
        await screen.unmount();
    });

    it.each([
        { width: 390, hasHistory: false },
        { width: 390, hasHistory: true },
        { width: 1400, hasHistory: false },
    ])('keeps one visible Back in the hosted editor (width: $width, has history: $hasHistory)', async ({ width, hasHistory }) => {
        viewport.window = { width, height: 700 };
        paneState.detailsAvailable = width > 390;
        const harness = await loadHarness();
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const back = vi.fn();
        const replace = vi.fn();
        const wrapper = ({ children }: React.PropsWithChildren) => (
            <DestinationInstanceHost tabId="workflow-tab" ref={{ kind: 'workflows', params: { id: 'saved' } }}
                pathname="/workflows/saved" focused visible
                navigation={{ push: vi.fn(), back, replace, canGoBack: () => hasHistory }}>
                {children}
            </DestinationInstanceHost>
        );
        const screen = await renderBody(harness, { onRunNow: vi.fn() }, { wrapper });
        const header = screen.findHostByTestId('workflow-editor-header');
        await act(async () => { header?.props.onLayout?.({ nativeEvent: { layout: { width, height: 100, x: 0, y: 0 } } }); });
        const controls = screen.findAll((node) => typeof node.type === 'string' && node.props.testID === 'workflow-back');
        expect(controls).toHaveLength(1);
        const { StyleSheet } = await import('react-native');
        for (let node: typeof controls[number] | undefined = controls[0]; node; node = node.parent ?? undefined) {
            const style = StyleSheet.flatten(node.props.style);
            expect(style?.display).not.toBe('none');
            expect(style?.opacity).not.toBe(0);
        }
        // Wide, Back leads the tool band beside its mark (lab workflow-canvas-v2 `wc-eh`); no gutter hangs it outside.
        expect(screen.findHostByTestId('workflow-editor-header-back-gutter')).toBeNull();
        await screen.pressByTestIdAsync('workflow-back');
        expect(hasHistory ? back : replace).toHaveBeenCalledWith(...(hasHistory ? [] : ['/workflows']));
        expect(hasHistory ? replace : back).not.toHaveBeenCalled();
    });

    it('delegates the rendered Back to the host guard instead of the previous destination', async () => {
        const harness = await loadHarness();
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const onBack = vi.fn();
        const back = vi.fn();
        const replace = vi.fn();
        const wrapper = ({ children }: React.PropsWithChildren) => <DestinationInstanceHost
            tabId="workflow-tab" ref={{ kind: 'workflows', params: { id: 'new' } }} pathname="/workflows/new"
            focused visible navigation={{ push: vi.fn(), back, replace, canGoBack: () => true }}>
            {children}
        </DestinationInstanceHost>;
        const screen = await renderBody(harness, { onRunNow: vi.fn(), onBack }, { wrapper });
        await screen.pressByTestIdAsync('workflow-back');
        expect(onBack).toHaveBeenCalledOnce();
        expect(back).not.toHaveBeenCalled();
        expect(replace).not.toHaveBeenCalled();
    });
    it.each([false, true])('keeps generic phone chrome and exactly one Back (pushed: %s)', async hasHistory => {
        viewport.window = { width: 390, height: 844 };
        paneState.detailsAvailable = false;
        const harness = await loadHarness();
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const back = vi.fn(); const replace = vi.fn(); const onBack = vi.fn();
        // The editor names its own generic chrome ("Workflow"); nothing injects it (DESIGN-9 P12).
        const wrapper = ({ children }: React.PropsWithChildren) => <DestinationInstanceHost phone
            tabId="workflow-tab" ref={{ kind: 'workflow', params: { id: 'saved' } }} pathname="/workflows/saved"
            focused visible navigation={{ push: vi.fn(), back, replace, canGoBack: () => hasHistory }}>
            {children}
        </DestinationInstanceHost>;
        const screen = await renderBody(harness, { onRunNow: vi.fn(), onBack }, { wrapper });
        await act(async () => screen.findHostByTestId('workflow-editor-header')?.props.onLayout?.({ nativeEvent: { layout: { width: 390, height: 100, x: 0, y: 0 } } }));
        const chrome = screen.findHostByTestId('workspace-destination-header')!;
        expect(chrome).not.toBeNull();
        expect(chrome.findAll(node => typeof node.type === 'string' && node.children.includes('workflows.page.chromeTitle'))).not.toHaveLength(0);
        const backs = screen.findAll(node => typeof node.type === 'string' && node.props.accessibilityLabel === 'common.back');
        expect(backs).toHaveLength(1);
        // Pushed or deep-linked, Back lives in the bar, so the identity starts on the same edge.
        expect(chrome.findAll(node => node === backs[0])).toHaveLength(1);
        await act(async () => backs[0]!.props.onPress());
        expect(onBack).toHaveBeenCalledOnce();
        expect(back).not.toHaveBeenCalled();
        expect(replace).not.toHaveBeenCalled();
    });

    it.each([1440, 390])('opens this Workflow\'s own Runs from its head and its settings (%s px)', async width => {
        viewport.window = { width, height: 900 };
        paneState.detailsAvailable = width > 390;
        const harness = await loadHarness();
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const push = vi.fn();
        const wrapper = ({ children }: React.PropsWithChildren) => <DestinationInstanceHost
            tabId="workflow-tab" ref={{ kind: 'workflows', params: { id: 'saved' } }} pathname="/workflows/saved"
            focused visible navigation={{ push, back: vi.fn(), replace: vi.fn() }}>
            {children}
        </DestinationInstanceHost>;
        const screen = await renderBody(harness, { onRunNow: vi.fn(), onSave: () => {}, currentWorkflowRef: 'saved',
            projectTarget: { machineId: 'machine-1', directory: '/work/ledger' } }, { wrapper });
        await act(async () => screen.findHostByTestId('workflow-editor-header')?.props.onLayout?.({ nativeEvent: { layout: { width, height: 100, x: 0, y: 0 } } }));
        const runs = { pathname: '/workflows/runs', params: { workflow: 'saved' } };
        if (width === 390) {
            const menu = screen.findAll((node) => node.props?.testID === 'workflow-editor-menu' && Array.isArray(node.props?.actions))[0]!;
            await act(async () => { menu.props.actions.find((entry: { id: string }) => entry.id === 'runs').onSelect(); });
            // The phone says under the name where it runs, as the wide band does.
            const header = screen.findAll((node) => node.props?.testID === 'workflow-editor-header' && Array.isArray(node.props?.meta))[0]!;
            expect(header.props.meta.map((fact: { text: string }) => fact.text)).toEqual(['ledger', 'Mac Studio']);
        } else {
            await screen.pressByTestIdAsync('workflow-editor-runs');
        }
        expect(push).toHaveBeenLastCalledWith(runs);
        push.mockClear();
        await openWorkflowSettings(screen);
        await screen.pressByTestIdAsync('workflow-editor-settings-drawer-tabs:details');
        await screen.pressByTestIdAsync('workflow-editor-settings-drawer-details-runs');
        expect(push).toHaveBeenLastCalledWith(runs);
    });

    it('offers no Runs for a Workflow that is not saved yet', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, { onRunNow: vi.fn(), onSave: () => {} });
        expect(screen.findByTestId('workflow-editor-runs')).toBeNull();
    });

    it('has no duplicate workflow Back when the navigation column already supplies its destination', async () => {
        const harness = await loadHarness();
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
        const wrapper = ({ children }: React.PropsWithChildren) => <AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
            <DestinationInstanceHost tabId="workflow-tab" ref={{ kind: 'workflows', params: { id: 'saved' } }}
                pathname="/workflows/saved" focused visible navigation={{ push: vi.fn(), back: vi.fn(), replace: vi.fn() }}>
                {children}
            </DestinationInstanceHost>
        </AppShellColumnContext.Provider>;
        const screen = await renderBody(harness, { onRunNow: vi.fn() }, { wrapper });
        expect(screen.findHostByTestId('workflow-back')).toBeNull();
        expect(screen.findHostByTestId('workflow-editor-header-back-gutter')).toBeNull();
    });

    it.each([false, true])('only claims actions from its own navigation owner (hosted: %s)', async (hosted) => {
        const { NavigationRouteContext } = await import('expo-router/build/react-navigation/native/index');
        const { useStackHeaderActionsPublisher } = await import('@/components/navigation/stackHeaderActions');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { PageHeader } = await import('@/components/ui/layout/PageHeader');
        const retainedAction = vi.fn();
        const ownAction = vi.fn();
        const renderRetainedActions = () => React.createElement('Pressable', { testID: 'retained-route-back', onPress: retainedAction });
        function RetainedHeader() {
            useStackHeaderActionsPublisher('retained-expo-route', renderRetainedActions);
            return null;
        }
        const header = <PageHeader title="Workflow" actions={React.createElement('Pressable', { testID: 'workflow-own-action', onPress: ownAction })} />;
        const screen = await renderScreen(<NavigationRouteContext.Provider value={{ key: 'retained-expo-route', name: 'workflows/[id]' }}>
            <RetainedHeader />
            {hosted ? <DestinationInstanceHost tabId="workflow-tab" ref={{ kind: 'workflows', params: { id: 'saved' } }}
                pathname="/workflows/saved" focused visible
                navigation={{ push: vi.fn(), back: vi.fn(), replace: vi.fn(), canGoBack: () => true }}>{header}</DestinationInstanceHost> : header}
        </NavigationRouteContext.Provider>);
        expect(screen.findHostByTestId('retained-route-back') !== null).toBe(!hosted);
        await screen.pressByTestIdAsync('workflow-own-action');
        expect(ownAction).toHaveBeenCalledOnce();
        if (!hosted) {
            await screen.pressByTestIdAsync('retained-route-back');
            expect(retainedAction).toHaveBeenCalledOnce();
        }
    });

    it('lets a wrapper host keep one page scroll by composing the body without its own', async () => {
        const harness = await loadHarness();
        // The Automation wrappers own their scroll and offer no page commands.
        const screen = await renderBody(harness, { showNameField: false });

        expect(screen.findHostByTestId('workflow-editor-scroll')).toBeNull();
        expect(screen.findHostByTestId('workflow-editor-header')).toBeNull();
        expect(screen.findByTestId('workflow-editor-more-settings')).not.toBeNull();
    });

    it('hides an effect the host cannot offer instead of rendering it inert', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, { onRunNow: vi.fn(), saveStatus: { kind: 'unsaved' } });
        expect(screen.findByTestId('workflow-editor-save')).toBeNull();
        expect(screen.findByTestId('workflow-editor-schedule')).toBeNull();
    });

    it.each([
        [1440, 'workflow-editor-save-reason'],
        [390, 'workflow-editor-name-required'],
    ])('refuses Save without a name at %s px, says why on the page and announces it once', async (width, reasonTestID) => {
        viewport.window = { width, height: 900 };
        const harness = await loadHarness();
        const saved = vi.fn();
        const screen = await renderBody(harness, {
            draft: buildDraft(harness, { name: '  ' }),
            onSave: saved,
            saveStatus: { kind: 'unsaved' },
        });
        // Untouched, the page does not nag about the name.
        expect(screen.findByTestId(reasonTestID)).toBeNull();

        await screen.pressByTestIdAsync('workflow-editor-save');
        expect(saved).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(readAnnouncements()[0]).toContain('workflows.save.nameRequired'));
        expect(screen.findHostByTestId(reasonTestID)).not.toBeNull();
    });

    it('registers Save and Run through the canonical catalog and calls the visible-action owners', async () => {
        const harness = await loadHarness();
        const ran = vi.fn();
        const saved = vi.fn();
        await renderBody(harness, { onRunNow: ran, onSave: saved });
        await act(async () => { expect(executeWorkflowCommand('workflow.save')).toBe(true); });
        expect(saved).toHaveBeenCalledTimes(1);
        await act(async () => { expect(executeWorkflowCommand('workflow.run')).toBe(true); });
        expect(ran).toHaveBeenCalledTimes(1);
        expect(announcementWrites).not.toHaveBeenCalled();
    });

    it('disables Run now while the workflow has no steps, and its shortcut runs nothing (lab states-v-empty)', async () => {
        const harness = await loadHarness();
        const ran = vi.fn();
        const screen = await renderBody(harness, {
            draft: { ...buildDraft(harness), blocks: [] },
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            onRunNow: ran,
            onSave: () => {},
        });
        expect(screen.findHostByTestId('workflow-editor-run-now')?.props.accessibilityState?.disabled).toBe(true);
        await act(async () => { executeWorkflowCommand('workflow.run'); });
        expect(ran).not.toHaveBeenCalled();
    });

    it('ignores a shortcut repeat while its command is pending, without a second submission', async () => {
        const harness = await loadHarness();
        const ran = vi.fn();
        const saved = vi.fn();
        const screen = await renderBody(harness, { onRunNow: ran, onSave: saved, runPending: true, savePending: true });
        const runButton = screen.findHostByTestId('workflow-editor-run-now');
        const label = runButton?.findAll((node) => typeof node.type === 'string'
            && node.props.children === 'workflows.editor.runNow').at(0);
        // The native renderer has no paint tree. Follow the label's ancestors
        // to distinguish a readable label from the spinner's hidden label.
        const { StyleSheet } = await import('react-native');
        let readable = label !== undefined;
        for (let node: ReactTestInstance | undefined = label; node && node !== runButton; node = node.parent ?? undefined) {
            const style = StyleSheet.flatten(node.props.style);
            if (style?.opacity === 0 || style?.display === 'none') readable = false;
        }
        expect(readable).toBe(true);
        await act(async () => {
            executeWorkflowCommand('workflow.run');
            executeWorkflowCommand('workflow.save');
        });
        expect(ran).not.toHaveBeenCalled();
        expect(saved).not.toHaveBeenCalled();
        // A pending command is already acknowledged by its own label.
        expect(announcementWrites).not.toHaveBeenCalled();
    });

    it('keeps built-in Duplicate in the phone page header, not in a bar of its own', async () => {
        viewport.window = { width: 390, height: 700 };
        paneState.detailsAvailable = false;
        const harness = await loadHarness();
        const duplicate = vi.fn();
        const screen = await renderBody(harness, { documentPresentation: { editable: false }, onRunNow: vi.fn(), onDuplicate: duplicate });
        expect(screen.findHostByTestId('workflow-editor-phone-bar')).toBeNull();
        const header = screen.findHostByTestId('workflow-editor-header');
        expect(header?.findAll((node) => node.props.testID === 'workflow-editor-duplicate').length).toBeGreaterThan(0);
        await screen.pressByTestIdAsync('workflow-editor-duplicate');
        expect(duplicate).toHaveBeenCalledOnce();
        expect(screen.findByTestId('workflow-editor-save-status')).toBeNull();
    });

    it('keeps a built-in\'s source on the band\'s one facts line, never alone on a line (DESIGN-9 M4)', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, {
            documentPresentation: { editable: false }, onRunNow: vi.fn(), onDuplicate: vi.fn(),
            description: 'Several agents plan side by side, then the plan waits for your review.',
            headerMeta: [{ key: 'catalog', text: 'Built-in' }],
        });
        // Wide, the line under the title is the tool band's facts, one line that never wraps (lab workflow-canvas-v2
        // `wc-eh`, newer than the 2026-11-15 summary line): the source is a fact on it, never alone, and the
        // description stays out of it.
        const facts = screen.findHostByTestId('workflow-editor-header.subtitle');
        expect(facts?.props.accessibilityLabel).toContain('Built-in');
        expect(facts?.props.accessibilityLabel).not.toContain('Several agents plan side by side');
    });

    it('names the computer once on the band when the host names it too', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, { onRunNow: () => {}, onSave: () => {}, saveStatus: { kind: 'saved' },
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/shop' },
            headerMeta: [{ key: 'machine', text: 'Mac Studio' }, { key: 'repository', text: '~/shop · main' }] });
        const label = String(screen.findByTestId('workflow-editor-header.subtitle')?.props.accessibilityLabel);
        expect(label).toContain('~/shop · main');
        expect(label.split('Mac Studio')).toHaveLength(2);
    });

    /**
     * A shortcut, press or host intent that cannot proceed is refused audibly
     * with the same reason the page shows beside the control, and focus lands
     * on the step that carries the cause. It never vanishes silently and never
     * reaches the effect owner.
     */
    it('refuses a blocked shortcut with the visible reason and focuses the offending step', async () => {
        const harness = await loadHarness();
        const ran = vi.fn();
        const onSelectBlock = vi.fn();
        await renderBody(harness, {
            draft: buildDraft(harness, { text: '' }),
            onRunNow: ran,
            onSelectBlock,
        });
        await act(async () => { expect(executeWorkflowCommand('workflow.run')).toBe(true); });

        expect(ran).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(readAnnouncements()).toHaveLength(1));
        expect(readAnnouncements()[0]).toContain('workflows.a11y.commandRefused');
        // The refusal names what to fix, in the step's own words (DESIGN-5 P3).
        expect(readAnnouncements()[0]).toContain('workflows.issue.emptyPrompt');
        expect(onSelectBlock).toHaveBeenCalledWith('analyze');
        expect(promptFocus).toHaveBeenCalledTimes(1);
    });

    it('routes a host intent through the same gate as the visible action', async () => {
        const harness = await loadHarness();
        const ran = vi.fn();
        const scheduled = vi.fn();
        const commandsRef = React.createRef<import('./WorkflowEditorBody').WorkflowEditorCommands | null>();
        const blocked = await renderBody(harness, {
            draft: buildDraft(harness, { text: '' }),
            onRunNow: ran,
            onSchedule: scheduled,
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            commandsRef,
        });
        await act(async () => {
            commandsRef.current!.runNow();
            commandsRef.current!.schedule();
        });
        expect(ran).not.toHaveBeenCalled();
        expect(scheduled).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(readAnnouncements().at(-1)).toContain('workflows.a11y.commandRefused'));
        await blocked.unmount();

        const eligible = await renderBody(harness, {
            onRunNow: ran,
            onSchedule: scheduled,
            authoringFacts: { agentTargets: [{ id: 'agent:happier.agent.claude/claude',
                label: 'Claude Code', target: AGENT_TARGET, agentId: 'claude' }] },
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            commandsRef,
        });
        await act(async () => {
            commandsRef.current!.runNow();
            commandsRef.current!.schedule();
        });
        expect(ran).toHaveBeenCalledTimes(1);
        // Schedule opens this page's trigger settings; it is not a second host effect.
        expect(scheduled).not.toHaveBeenCalled();
        await eligible.unmount();
    });

    /**
     * Local invalid text is never a private editor fact: it enters the draft as
     * an unresolved value, so the one canonical validation blocks Run, Save,
     * Schedule and Export together and each states the same cause.
     */
    it('blocks every command on an unresolved input default and states the cause on each', async () => {
        const harness = await loadHarness();
        const handlers = { onRunNow: vi.fn(), onSave: vi.fn(), onSchedule: vi.fn(), onExportJson: vi.fn() };
        let draft: WorkflowEditorDraft = {
            ...buildDraft(harness),
            inputs: [{ name: 'count', valueType: 'number', required: false }],
        };
        function Controlled(): React.ReactElement {
            const [current, setCurrent] = React.useState(draft);
            draft = current;
            return React.createElement(harness.WorkflowEditorBody, {
                draft: current,
                onChange: setCurrent,
                machineName: 'Mac Studio',
                composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId: null,
                onSelectBlock: () => {},
                onCustomizeBlock: () => {},
                view: 'steps',
                onChangeView: () => {},
                projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
                ...handlers,
            } as never);
        }
        const screen = await renderScreen(React.createElement(Controlled));
        // Inputs are How and where it runs' "Asks for", open on a new workflow (owner 2026-11-15).
        await act(async () => { screen.changeTextByTestId('workflow-editor-input-0-default', 'many'); });

        expect(draft.inputs[0]).toMatchObject({ unresolvedDefaultText: 'many' });
        expect(draft.inputs[0]?.default).toBeUndefined();
        expect(screen.findByTestId('workflow-editor-input-0-default')?.props.value).toBe('many');
        // The compact table cell exposes its canonical repair through its accessible name.
        expect(screen.findByTestId('workflow-editor-input-0-default')?.props.accessibilityLabel).toContain('workflows.inputs.wrongType');
        await act(async () => {
            executeWorkflowCommand('workflow.save');
            executeWorkflowCommand('workflow.run');
        });
        expect(handlers.onSave).not.toHaveBeenCalled();
        expect(handlers.onRunNow).not.toHaveBeenCalled();
        // Both refusals state the one canonical cause.
        await vi.waitFor(() => expect(readAnnouncements()
            .filter(message => message.includes('workflows.a11y.commandRefused'))).toHaveLength(2));
        for (const message of readAnnouncements()) {
            expect(message).toContain('workflows.issue.fieldInvalid');
        }

        await act(async () => { screen.changeTextByTestId('workflow-editor-input-0-default', '3'); });
        expect(draft.inputs[0]?.default).toBe(3);
        await act(async () => { executeWorkflowCommand('workflow.run'); });
        expect(handlers.onRunNow).toHaveBeenCalledTimes(1);
    });

    it('authors a step result-wait timeout through the inspector and omits it when cleared', async () => {
        const harness = await loadHarness();
        let draft: WorkflowEditorDraft = buildDraft(harness);
        function Controlled(): React.ReactElement {
            const [current, setCurrent] = React.useState(draft);
            draft = current;
            return React.createElement(harness.WorkflowEditorBody, {
                draft: current,
                onChange: setCurrent,
                machineName: 'Mac Studio',
                composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId: 'analyze',
                onSelectBlock: () => {},
                onCustomizeBlock: () => {},
                view: 'steps',
                onChangeView: () => {},
                inspectorGroupDisclosure: new Map([['block:analyze:advanced', true]]),
            } as never);
        }
        const screen = await renderScreen(React.createElement(Controlled));
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        // The step options popover, over the same draft owner; the deadline is under Advanced.
        const options = screen;
        const timeLimit = 'workflow-editor-inspector-timeout';
        const limit = () => (draft.blocks[0] as { timeoutMs?: number }).timeoutMs;
        const chooseUnit = async (unit: string) => {
            await options.pressByTestIdAsync(`${timeLimit}-unit.trigger`);
            await options.pressByTestIdAsync(`${timeLimit}-unit:${unit}`);
        };
        // Off is no deadline: no number, no unit. On starts at 15 minutes.
        expect(options.findHostByTestId(timeLimit)).toBeNull();
        await act(async () => { options.findByTestId(`${timeLimit}-switch`)!.props.onValueChange(true); });
        expect(limit()).toBe(900_000);
        expect(options.findHostByTestId(timeLimit)?.props.value).toBe('15');
        await options.pressByTestIdAsync(`${timeLimit}-step.increment`);
        expect(limit()).toBe(960_000);
        await act(async () => { options.changeTextByTestId(timeLimit, '1.5'); });
        expect(harness.validateWorkflowEditorDraft(draft).normalizedDefinition?.blocks[0]).toMatchObject({ timeoutMs: 90_000 });
        // The unit changes what the number means, and the typed number stays.
        await chooseUnit('s');
        expect(limit()).toBe(1500);
        expect(options.findHostByTestId(timeLimit)?.props.value).toBe('1.5');
        await act(async () => { options.changeTextByTestId(timeLimit, ''); });
        const invalidLimit = harness.validateWorkflowEditorDraft(draft);
        expect(invalidLimit.valid).toBe(false);
        expect(invalidLimit.issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: '/blocks/0/timeoutMs' })]));
        expect(options.findByTestId(`${timeLimit}.error`)).not.toBeNull();
        await act(async () => { options.findByTestId(`${timeLimit}-switch`)!.props.onValueChange(false); });
        expect(draft.blocks[0]).not.toHaveProperty('timeoutMs');
        expect(options.findHostByTestId(timeLimit)).toBeNull();
    });

    /** What Start answers for the saved document: the run's own admission, with every Agent installed. */
    async function startAnswer(harness: Harness, draft: WorkflowEditorDraft) {
        const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
        const { buildBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
        const definition = harness.validateWorkflowEditorDraft(draft).normalizedDefinition;
        if (!definition) throw new Error('Expected a complete Workflow');
        const answer = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' },
            effects: {
                resolveTargetAvailability: async () => true,
                readScheduledRoleManagedDefaults: async () => ({}),
                readRoleSelection: async () => ({ defaultEngine: { agentTargetKey: buildBackendTargetKeyV2(AGENT_TARGET) } }),
            },
            context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine-1', executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
                origin: { kind: 'direct' }, metadata: { title: 'Review' }, authorization: { principal: { kind: 'host' } } } });
        return answer.ok ? answer.snapshot.materializedLeaves[0]?.executionTarget?.kind : answer.error.code;
    }

    it.each([
        { roleId: 'scout', refused: 'session', allowed: 'detached_run', why: 'roles.settings.runsAsBackgroundDescription' },
        { roleId: 'assistant', refused: 'detached_run', allowed: 'session', why: 'roles.settings.runsAsSessionDescription' },
    ] as const)('keeps where the Role $roleId can’t run visible with its reason, and says it where the Role is chosen', async ({ roleId, refused, allowed, why }) => {
        const harness = await loadHarness();
        const base = buildDraft(harness);
        let draft: WorkflowEditorDraft = { ...base, blocks: base.blocks.map(block => block.kind !== 'step' ? block
            : { ...block, execution: { roleId, executionTarget: { kind: refused } } }) };
        expect(await startAnswer(harness, draft)).toBe('role_runs_as_mismatch');
        function Controlled(): React.ReactElement {
            const [current, setCurrent] = React.useState(draft);
            draft = current;
            return React.createElement(harness.WorkflowEditorBody, {
                draft: current, onChange: setCurrent, machineName: 'Mac Studio', composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId: 'analyze', onSelectBlock: () => {}, onCustomizeBlock: () => {}, view: 'steps', onChangeView: () => {},
                executionTarget: 'session', runAsTargets: [{ kind: 'session', available: true }, { kind: 'detached_run', available: true }],
            } as never);
        }
        const screen = await renderScreen(<Controlled />);
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        await screen.pressByTestIdAsync('workflow-editor-step-io-centre-tabs:step');
        const problem = 'workflow-editor-step-io-step-analyze-role-refused';
        expect(screen.findByTestId(problem)).not.toBeNull();

        await screen.pressByTestIdAsync('workflow-editor-step-io-centre-tabs:settings');
        const choice = (kind: string) => screen.findHostByTestId(`workflow-editor-inspector-runs-in:${kind}`)?.props.accessibilityState;
        expect(choice(refused)).toMatchObject({ checked: true, disabled: true });
        expect(choice(allowed)).toMatchObject({ checked: false, disabled: false });
        expect(screen.getTextContent()).toContain(why);

        await screen.pressByTestIdAsync(`workflow-editor-inspector-runs-in:${allowed}`);
        expect(await startAnswer(harness, draft)).toBe(allowed);
        expect(choice(refused)).toMatchObject({ checked: false, disabled: true });
        await screen.pressByTestIdAsync('workflow-editor-step-io-centre-tabs:step');
        expect(screen.findByTestId(problem)).toBeNull();
    });

    it('leaves the workflow’s own Runs in open with a background Role, whose steps start in the background all the same', async () => {
        const harness = await loadHarness();
        const draft: WorkflowEditorDraft = { ...buildDraft(harness), defaults: { roleId: 'scout' } };
        expect(await startAnswer(harness, draft)).toBe('detached_run');
        const screen = await renderBody(harness, { draft, executionTarget: 'session', onChangeExecutionTarget: () => {},
            runAsTargets: [{ kind: 'session', available: true }, { kind: 'detached_run', available: true }] });
        expect(screen.findHostByTestId('workflow-editor-run-as:session')?.props.accessibilityState).toMatchObject({ checked: true, disabled: false });
    });

    /**
     * 04 §5.2 (block subject): each Step options row writes the step's own
     * property and its "Workflow default" or off state deletes it, so the step
     * inherits again. Only run when opens its editor in the same popover,
     * and the document's Step options chip reads what differs.
     */
    it('authors Runs in, Review before continuing and Only run when as own step properties', async () => {
        const harness = await loadHarness();
        let draft: WorkflowEditorDraft = buildDraft(harness);
        function Controlled(): React.ReactElement {
            const [current, setCurrent] = React.useState(draft);
            draft = current;
            return React.createElement(harness.WorkflowEditorBody, {
                draft: current,
                onChange: setCurrent,
                machineName: 'Mac Studio',
                composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId: 'analyze',
                onSelectBlock: () => {},
                onCustomizeBlock: () => {},
                view: 'steps',
                onChangeView: () => {},
                executionTarget: 'session',
                inspectorGroupDisclosure: new Map([...OPEN_SETTINGS_GROUPS, ['block:analyze:where', true]]),
            } as never);
        }
        const screen = await renderScreen(React.createElement(Controlled));
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');

        await screen.pressByTestIdAsync('workflow-editor-inspector-runs-in:detached_run');
        expect(draft.blocks[0]).toMatchObject({ execution: { executionTarget: { kind: 'detached_run' } } });
        await screen.pressByTestIdAsync('workflow-editor-inspector-runs-in-reset');
        expect(draft.blocks[0]).not.toHaveProperty('execution');

        await act(async () => { screen.findByTestId('workflow-editor-inspector-review-switch')?.props.onValueChange(true); });
        expect(draft.blocks[0]).toMatchObject({ pauseForReview: true });
        expect(screen.findHostByTestId('workflow-editor-step-analyze-changed-review')).not.toBeNull();
        await act(async () => { screen.findByTestId('workflow-editor-inspector-review-switch')?.props.onValueChange(false); });
        expect(draft.blocks[0]).not.toHaveProperty('pauseForReview');

        await screen.pressByTestIdAsync('workflow-editor-inspector-replies');
        expect(screen.findByTestId('workflow-editor-step-io-output-result-kind:fields')).not.toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-io-output-result-kind:fields');
        expect(draft.blocks[0]).toMatchObject({ result: { kind: 'json', schema: {
            type: 'object', properties: { field: { type: 'string' } }, required: ['field'], additionalProperties: false,
        } } });

        await screen.pressByTestIdAsync('workflow-editor-inspector-only-when');
        await screen.pressByTestIdAsync('workflow-editor-inspector-condition-add-condition');
        expect(draft.blocks[0]).toHaveProperty('onlyWhen');
        // The document states the condition quietly; it is edited in Step options only.
        expect(screen.findByTestId('workflow-editor-step-analyze-only-when')).not.toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-inspector-condition-remove');
        expect(draft.blocks[0]).not.toHaveProperty('onlyWhen');
    });

    it('edits the exact Agent Result schema in the wide Output pane', async () => {
        const harness = await loadHarness();
        let draft: WorkflowEditorDraft = buildDraft(harness);
        function Controlled(): React.ReactElement {
            const [current, setCurrent] = React.useState(draft);
            draft = current;
            return React.createElement(harness.WorkflowEditorBody, {
                draft: current,
                onChange: setCurrent,
                machineName: 'Mac Studio',
                composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId: 'analyze',
                onSelectBlock: () => {},
                onCustomizeBlock: () => {},
                view: 'steps',
                onChangeView: () => {},
                executionTarget: 'session', inspectorGroupDisclosure: OPEN_SETTINGS_GROUPS,
            } as never);
        }
        const screen = await renderScreen(React.createElement(Controlled));
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');

        const output = 'workflow-editor-step-io-output';
        await screen.pressByTestIdAsync(`${output}-format:result`);
        await screen.pressByTestIdAsync(`${output}-result-kind:fields`);
        const initialSchema = { type: 'object', properties: { field: { type: 'string' } },
            required: ['field'], additionalProperties: false };
        expect(draft.blocks[0]).toMatchObject({ result: { kind: 'json', schema: initialSchema } });
        await screen.pressByTestIdAsync(`${output}-edit-schema`);
        expect(JSON.parse(screen.findByTestId(`${output}-schema-source`)!.props.value)).toEqual(initialSchema);
        await act(async () => screen.changeTextByTestId(`${output}-schema-source`, '{"type":"broken"}'));
        await screen.pressByTestIdAsync(`${output}-schema-apply`);
        expect(screen.findByTestId(`${output}-schema-source.error`)).not.toBeNull();
        expect(draft.blocks[0]).toMatchObject({ result: { kind: 'json', schema: initialSchema } });
        const nextSchema = { ...initialSchema, properties: { field: { type: 'number' } } };
        await act(async () => screen.changeTextByTestId(`${output}-schema-source`, JSON.stringify(nextSchema)));
        await screen.pressByTestIdAsync(`${output}-schema-apply`);
        expect(draft.blocks[0]).toMatchObject({ result: { kind: 'json', schema: nextSchema } });
        expect(screen.visibleModals()).toHaveLength(0);
        expect(harness.validateWorkflowEditorDraft(draft).normalizedDefinition?.blocks[0]).toMatchObject({ result: { kind: 'json', schema: nextSchema } });
    });

    it('reads each Step options row as label and control on one line, its helper under the control (wc Round 7d)', async () => {
        const harness = await loadHarness();
        const { WorkflowFieldPair } = await import('@/components/workflows/editor/WorkflowStepDataEditor');
        let draft: WorkflowEditorDraft = buildDraft(harness);
        function Controlled(): React.ReactElement {
            const [current, setCurrent] = React.useState(draft);
            draft = current;
            return React.createElement(harness.WorkflowEditorBody, {
                draft: current, onChange: setCurrent, machineName: 'Mac Studio', composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId: 'analyze', onSelectBlock: () => {}, onCustomizeBlock: () => {},
                view: 'steps', onChangeView: () => {}, executionTarget: 'session', inspectorGroupDisclosure: OPEN_SETTINGS_GROUPS,
            } as never);
        }
        const screen = await renderScreen(React.createElement(Controlled));
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        // The label column and the control column of a Step options row (the How card has its own Conversation row).
        const columnsOf = (trackKey: string) => {
            const options = screen.findByTestId('workflow-editor-inspector-options');
            expect(options).not.toBeNull();
            const pair = options!.findAllByType(WorkflowFieldPair).find((node) => node.props.trackKey === trackKey);
            expect(pair).toBeDefined();
            // The pair draws one wrapper around its two columns.
            let row: ReactTestInstance = pair!;
            while (row.children.length === 1) row = row.children[0] as ReactTestInstance;
            const [label, control] = row.children as [ReactTestInstance, ReactTestInstance];
            return { label, control };
        };
        const inside = (node: ReactTestInstance, testID: string) => node.findAll((child) => child.props.testID === testID).length > 0;

        for (const [trackKey, helper] of [
            ['review', 'workflow-editor-inspector-review-note'],
        ] as const) {
            const { label, control } = columnsOf(trackKey);
            expect(inside(label, helper)).toBe(false);
            expect(inside(control, helper)).toBe(true);
        }

        // Runs in shows where its value comes from in its control, as the chips do: nothing while it follows the
        // workflow, and the way back beside the choice once the step changes it.
        expect(screen.findByTestId('workflow-editor-inspector-runs-in-state')).toBeNull();
        expect(screen.findByTestId('workflow-editor-inspector-runs-in-reset')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-inspector-runs-in:detached_run');
        const runsIn = columnsOf('runs-in');
        expect(inside(runsIn.label, 'workflow-editor-inspector-runs-in-reset')).toBe(false);
        expect(inside(runsIn.control, 'workflow-editor-inspector-runs-in-reset')).toBe(true);
        await screen.pressByTestIdAsync('workflow-editor-inspector-runs-in-reset');
        expect(draft.blocks[0]).not.toHaveProperty('execution');
    });

    it('reads a step Conversation in the Runs in idiom: quiet while it follows the workflow, Use workflow\'s once changed (WF-ACCEPT-1119B fix 1)', async () => {
        const harness = await loadHarness();
        let draft: WorkflowEditorDraft = buildDraft(harness);
        function Controlled(): React.ReactElement {
            const [current, setCurrent] = React.useState(draft);
            draft = current;
            return React.createElement(harness.WorkflowEditorBody, {
                draft: current, onChange: setCurrent, machineName: 'Mac Studio', composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId: 'analyze', onSelectBlock: () => {}, onCustomizeBlock: () => {},
                view: 'steps', onChangeView: () => {}, executionTarget: 'session', inspectorGroupDisclosure: OPEN_SETTINGS_GROUPS,
            } as never);
        }
        const screen = await renderScreen(React.createElement(Controlled));
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        const bar = () => screen.findAll((node) => node.props?.testIDPrefix === 'workflow-editor-inspector-continuity-conversation'
            && Array.isArray(node.props?.tabs))[0]!;
        const reset = 'workflow-editor-inspector-continuity-conversation-reset';

        // Following the workflow: the workflow's own value, quiet, with no extra "Default" choice and no way back to offer.
        expect(bar().props.tabs.map((tab: { id: string }) => tab.id)).not.toContain('default');
        expect(bar().props.activeTabId).toBe('shared_run');
        expect(bar().props.valueSource).toBe('inherited');
        expect(screen.findByTestId(reset)).toBeNull();

        // Choosing a value pins it, even the workflow's own (F24); the bar is then set and "Use workflow's" clears it.
        await screen.pressByTestIdAsync('workflow-editor-inspector-continuity-conversation:shared_run');
        expect(draft.blocks[0]).toMatchObject({ execution: { conversation: { kind: 'shared_run' } } });
        expect(bar().props.valueSource).toBe('set');
        await screen.pressByTestIdAsync('workflow-editor-inspector-continuity-conversation:fresh');
        expect(draft.blocks[0]).toMatchObject({ execution: { conversation: { kind: 'fresh' } } });
        await screen.pressByTestIdAsync(reset);
        expect(draft.blocks[0]).not.toHaveProperty('execution');
        expect(bar().props.valueSource).toBe('inherited');
    });

    it('adds a step input from This step as a labelled + action on the label edge (WF-ACCEPT-1119B fix 2)', async () => {
        const harness = await loadHarness();
        let draft: WorkflowEditorDraft = buildDraft(harness);
        function Controlled(): React.ReactElement {
            const [current, setCurrent] = React.useState(draft);
            draft = current;
            return React.createElement(harness.WorkflowEditorBody, {
                draft: current, onChange: setCurrent, machineName: 'Mac Studio', composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId: 'analyze', onSelectBlock: () => {}, onCustomizeBlock: () => {},
                view: 'steps', onChangeView: () => {}, executionTarget: 'session',
            } as never);
        }
        const screen = await renderScreen(React.createElement(Controlled));
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        expect(screen.findHostByTestId('workflow-editor-inspector-add-input')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-io-centre-tabs:step');
        const add = screen.findHostByTestId('workflow-editor-step-io-step-add-input');
        expect(add).not.toBeNull();
        // A + glyph leads its words, as every other add in the editor.
        expect(add!.findAll((node) => node.props?.name === 'plus').length).toBeGreaterThan(0);
        const before = (draft.blocks[0] as { input: readonly unknown[] }).input.length;
        await screen.pressByTestIdAsync('workflow-editor-step-io-step-add-input');
        expect((draft.blocks[0] as { input: readonly unknown[] }).input).toHaveLength(before + 1);
    });

    // WF-REDESIGN-1116 change a: a step picks its Workspace through the sessions' checkout picker, not segments.
    it('draws a step\'s Workspace as the checkout field, following the workflow until the step chooses', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, { projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' } });
        await activatePromptPreview(screen, 'workflow-editor-step-analyze-prompt');
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');

        const field = screen.findByTestId('workflow-editor-inspector-workspace-project-checkout');
        expect(field?.props.accessibilityLabel).toContain('workflows.workspace.sameAsWorkflow');
        expect(screen.findAll((node) => node.props?.testIDPrefix === 'workflow-editor-inspector-continuity-workspace')).toHaveLength(0);
        // Conversation stays the continuity owner's.
        expect(segmentedField(screen, 'workflow-editor-inspector-continuity-conversation')).toBeDefined();
    });

    it('opens Step options for a Wait for you and a Side by side group with their own rows', async () => {
        const harness = await loadHarness();
        const parallel = harness.createWorkflowBlock('parallel', new Set(['analyze']));
        const wait = harness.createWorkflowLeafBlock({ kind: 'wait' }, new Set(['analyze', parallel.id]));
        const draft = { ...buildDraft(harness), blocks: [...buildDraft(harness).blocks, parallel, wait] };
        const screen = await renderBody(harness, { draft });

        await screen.pressByTestIdAsync(`workflow-editor-wait-${wait.id}-options`);
        expect(screen.findByTestId('workflow-editor-inspector-result')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-inspector-only-when')).not.toBeNull();
        // A Wait has no agent turn: no Runs in, no Agent and model.
        expect(screen.findByTestId('workflow-editor-inspector-runs-in')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-io-close');

        await screen.pressByTestIdAsync(`workflow-editor-parallel-${parallel.id}-summary`);
        expect(screen.findByTestId(`workflow-editor-inspector-parallel-${parallel.id}-failure-policy:fail_stop`)).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-inspector-only-when')).not.toBeNull();
    });

    /**
     * 07 J19 / 04 §5.2 E17: dropping a Session onto an Agent step writes the
     * same `existing_session` binding as Conversation › A session…; a Session on
     * another machine than the workflow's Where is refused and writes nothing.
     */
    it('binds a Session dropped onto a step and refuses one from another machine', async () => {
        const harness = await loadHarness();
        const { useEntityDragDropRuntime } = await import('@/components/ui/treeDragDrop');
        const scope = await bindingHome();
        const changed = vi.fn();
        const ran = vi.fn();
        const saved = vi.fn();
        const initial = buildDraft(harness);
        let runtime: ReturnType<typeof useEntityDragDropRuntime> | undefined;
        function Realm() { runtime = useEntityDragDropRuntime(); return null; }
        const screen = await renderBody(harness, {
            draft: initial, sessionBindingScope: scope,
            onRunNow: ran, onSave: saved,
            onChange: changed,
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            projectMachines: [
                { id: 'machine-1', metadata: { displayName: 'Mac Studio', homeDir: '/Users/me' } },
                { id: 'machine-2', metadata: { displayName: 'Linux box', homeDir: '/home/me' } },
            ],
            sessionDropCandidates: [
                { sessionId: 'here', machineId: 'machine-1', label: 'Fix login' },
                { sessionId: 'there', machineId: 'machine-2', label: 'Elsewhere' },
            ],
        }, { wrapper: ({ children }) => <><Realm />{children}</>, createNodeMock: element => {
            // The renderer supplies a host descriptor, not a React element, at this OS geometry boundary.
            const props: unknown = element.props;
            return props !== null && typeof props === 'object' && 'testID' in props
                && props.testID === 'workflow-editor-step-analyze-session-drop'
                ? { getBoundingClientRect: () => ({ x: 10, y: 10, left: 10, top: 10, width: 500, height: 200 }) } : null;
        } });
        let sessionId = 'there';
        const retireSource = runtime!.registerSource({ id: 'workflow-source', scope, isCurrent: () => true,
            getItem: () => ({ kind: 'session', scope, address: { serverId: scope.serverId, sessionId } }) });
        const target = runtime!.getDestinations('workflow-source').find(destination => destination.label === 'workflows.editor.addStep')!;
        expect(target.admission).toMatchObject({ status: 'refused', reason: { code: 'workflow_where_machine_mismatch' } });
        const drop = async () => {
            let result: Awaited<ReturnType<NonNullable<typeof runtime>['perform']>> = null;
            await act(async () => {
                runtime!.begin('workflow-source'); runtime!.move({ x: 20, y: 20 });
                result = await runtime!.release();
            });
            return result;
        };

        const refused = await drop();
        // Never inserted as text into the composer, and nothing is bound.
        expect(refused).toMatchObject({ status: 'refused' });
        expect(changed).not.toHaveBeenCalled();

        sessionId = 'here';
        await act(async () => { runtime!.begin('workflow-source')!.choose(target.targetId); runtime!.cancel(); });
        expect(changed).not.toHaveBeenCalled();
        expect(await drop()).toMatchObject({ status: 'applied' });
        expect(changed).toHaveBeenCalledTimes(1);
        expect(changed.mock.calls[0]?.[0].blocks[0].execution.conversation)
            .toEqual({ kind: 'existing_session', sessionId: 'here', machineId: 'machine-1' });
        expect(changed.mock.calls[0]?.[0]).toEqual({ ...initial, blocks: [{ ...initial.blocks[0], execution: {
            conversation: { kind: 'existing_session', sessionId: 'here', machineId: 'machine-1' },
        } }] });
        expect(ran).not.toHaveBeenCalled();
        expect(saved).not.toHaveBeenCalled();
        await act(async () => { retireSource(); });
        await screen.unmount();
    });

    /**
     * WF-05 / plan 04 §3.2: a step can continue an arbitrary existing Session,
     * chosen through the canonical Session picker from the host's candidates,
     * and the choice records the exact Session and Machine the coordinator
     * requires. Without candidates the choice is stated unavailable, and a
     * recorded Session this host cannot list stays visible by its identity.
     */
    it('authors an existing Session continuation from the host-supplied candidates', async () => {
        const harness = await loadHarness();
        const scope = await bindingHome();
        const changed = vi.fn();
        const screen = await renderBody(harness, {
            sessionBindingScope: scope,
            onChange: changed,
            existingSessions: [
                { sessionId: 'session-1', machineId: 'machine-1', label: 'Fix login' },
                { sessionId: 'session-2', machineId: 'machine-1', label: 'Refactor sync' },
            ],
        });
        const field = segmentedField(screen, 'workflow-editor-defaults-continuity-conversation');
        const existing = field.props.options.find((option) => option.id === 'continue');
        expect(existing).toMatchObject({ label: 'workflows.page.inspector.conversationContinue' });
        expect(existing?.unavailableReason).toBeUndefined();
        expect(screen.findByTestId('workflow-editor-defaults-continuity-conversation-session-picker')).toBeNull();

        // "A session…" opens the canonical picker; nothing is authored until a Session is chosen.
        await act(async () => { field.props.onChange('continue'); });
        expect(changed).not.toHaveBeenCalled();
        expect(screen.findHostByTestId('workflow-editor-defaults-continuity-conversation-session-picker')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Fix login');
        expect(screen.getTextContent()).toContain('Refactor sync');
        await screen.pressByTestIdAsync('workflow-editor-defaults-continuity-conversation-session-session-2');

        expect(changed).toHaveBeenCalledTimes(1);
        const next = changed.mock.calls[0]?.[0];
        expect(next.defaults.conversation).toEqual({ kind: 'existing_session', sessionId: 'session-2', machineId: 'machine-1' });
        expect(harness.validateWorkflowEditorDraft(next).normalizedDefinition?.defaults.conversation)
            .toEqual({ kind: 'existing_session', sessionId: 'session-2', machineId: 'machine-1' });
    });

    it('retires mounted conversation binding before passive editor cleanup', async () => {
        const harness = await loadHarness();
        const scope = await bindingHome();
        const { invokeWorkflowAuthoringAction } = await import('@/sync/ops/actions/workflowAuthoringAction');
        const draft = buildDraft(harness);
        const changed = vi.fn();
        let result: ReturnType<typeof invokeWorkflowAuthoringAction> | undefined;
        function Host({ shown }: { shown: boolean }) {
            React.useLayoutEffect(() => {
                if (!shown) result = invokeWorkflowAuthoringAction({ actionId: 'workflow.authoring.conversation.bind',
                    input: { scope, draftId: draft.draftId, stepId: 'analyze', address: { serverId: scope.serverId, sessionId: 'session' } },
                    context: { serverId: scope.serverId, runtimeAccountId: scope.accountId },
                });
            }, [shown]);
            return shown ? <harness.WorkflowEditorBody draft={draft} onChange={changed} machineName="Mac Studio"
                composerScope={MACHINE_COMPOSER_SCOPE} sessionBindingScope={scope} selectedBlockId={null}
                onSelectBlock={() => {}} onCustomizeBlock={() => {}} view="steps" onChangeView={() => {}}
                sessionDropCandidates={[{ sessionId: 'session', machineId: 'machine-1', label: 'Review' }]} /> : null;
        }
        const screen = await renderScreen(<Host shown />);
        await screen.update(<Host shown={false} />);
        expect(await result).toEqual({ status: 'unavailable' });
        expect(changed).not.toHaveBeenCalled();
    });

    it('shows a recorded existing Session and offers none where it cannot be bound', async () => {
        const harness = await loadHarness();
        const scope = await bindingHome();
        const { createSessionFixture } = await import('@/dev/testkit');
        const session = createSessionFixture({ id: 'session-9', serverId: scope.serverId, metadata: {
            ...createSessionFixture().metadata!, name: 'Ship release', machineId: 'machine-1',
        } });
        getStorage().setState({ isDataReady: true, sessions: {},
            sessionListRowsByServerId: { [scope.serverId]: { [session.id]: session } } });
        const recorded = harness.setWorkflowDefaultField(
            buildDraft(harness),
            'conversation',
            { kind: 'existing_session', sessionId: 'session-9', machineId: 'machine-1' },
        );
        const listed = await renderBody(harness, {
            draft: recorded,
            sessionBindingScope: scope,
            existingSessions: [{ sessionId: 'session-9', machineId: 'machine-1', label: 'Ship release' }],
        });
        const field = segmentedField(listed, 'workflow-editor-defaults-continuity-conversation');
        expect(field.props.value).toBe('continue');
        // The continuation names the recorded Session.
        await waitForHomeGovernance(() => expect(listed.getTextContent()).toContain('Ship release'));
        await listed.unmount();

        await act(async () => { getStorage().setState(state => ({ sessionListRowsByServerId: {
            ...state.sessionListRowsByServerId, [scope.serverId]: {},
        } })); });
        const unlisted = await renderBody(harness, { draft: recorded, sessionBindingScope: scope });
        expect(unlisted.getTextContent()).toContain('session-9');
        expect(unlisted.getTextContent()).not.toContain('Ship release');
        await unlisted.unmount();

        const none = await renderBody(harness);
        // A host that cannot bind a Session offers no Session choice at all.
        const noneField = segmentedField(none, 'workflow-editor-defaults-continuity-conversation');
        expect(noneField.props.options.map((option) => option.id)).not.toContain('continue');
        await none.unmount();
    });

    it('keeps a pristine one-prompt draft free of invitations and validation text', async () => {
        const harness = await loadHarness();
        const empty = await renderBody(harness, {
            draft: buildDraft(harness, { text: '' }),
            onRunNow: () => {},
            onSave: () => {},
            saveStatus: { kind: 'notSaved' },
            projectTarget: null,
            machineName: null,
        });
        const text = empty.getTextContent();
        expect(text).not.toContain('workflows.editor.firstPromptTitle');
        expect(text).not.toContain('workflows.issue.');
        expect(text).not.toContain('workflows.page.issuesToFix');
        expect(text).toContain('workflows.page.saveStatus.notSaved');
    });

    it('keeps the machine control visibly unresolved rather than fabricating a default', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, { projectTarget: null, machineName: null });
        // The read-only Where field describes the unset target without asking someone who cannot edit to choose.
        const text = screen.getTextContent();
        expect(text).toContain('workflows.editor.targetNotChosen');
        expect(text).not.toContain('workflows.editor.targetRequired');
        expect(text).not.toContain('Mac Studio');
        expect(text).not.toContain('/Users/me/project');
        expect(text).not.toContain('workflows.issue.target_unavailable');
        await screen.unmount();
    });

    it('opens a step from a narrow page\'s Flow where its prompt is written', async () => {
        const harness = await loadHarness();
        function ControlledBody() {
            const [view, setView] = React.useState<React.ComponentProps<typeof harness.WorkflowEditorBody>['view']>('flow');
            const [selectedBlockId, setSelectedBlockId] = React.useState<string | null>('analyze');
            return React.createElement(harness.WorkflowEditorBody, {
                draft: buildDraft(harness),
                onChange: () => {},
                machineName: 'Mac Studio',
                composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId,
                onSelectBlock: setSelectedBlockId,
                onCustomizeBlock: setSelectedBlockId,
                view,
                onChangeView: setView,
                onRunNow: () => {},
            });
        }
        // A narrow window that is no phone shows the same Canvas; pressing a card opens its step.
        paneState.detailsAvailable = false;
        const screen = await renderScreen(React.createElement(ControlledBody));

        expect(screen.findByTestId('workflow-editor-flow-node-analyze')).not.toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-flow-node-analyze');
        await flushHookEffects();
        expect(screen.findByTestId('workflow-editor-step-io-close')).not.toBeNull();
        expect(liveComposerCount(screen)).toBe(1);
    });

    it('offers Each step runs in as one value choice and states an unavailable class instead of downgrading it', async () => {
        const harness = await loadHarness();
        const { resolveWorkflowRunAsTargets } = await import('../run/workflowRunAsTargets');
        const onChangeExecutionTarget = vi.fn();
        const screen = await renderBody(harness, {
            selectedBlockId: 'analyze',
            executionTarget: 'session',
            runAsTargets: resolveWorkflowRunAsTargets({ detachedExecutionRun: 'unsupported' }),
            onChangeExecutionTarget,
        });

        expect(screen.findHostByTestId('workflow-editor-run-as:session')?.props.accessibilityRole).toBe('radio');
        expect(screen.findHostByTestId('workflow-editor-run-as:session')?.props.accessibilityState)
            .toMatchObject({ checked: true });
        expect(screen.findByTestId('workflow-editor-run-as:attached_run')).toBeNull();
        expect(screen.findByTestId('workflow-editor-run-as:detached_run')).not.toBeNull();
        // The unavailable class keeps its reason on the row (SegmentedChoiceItem's own contract).
        expect(screen.getTextContent())
            .toContain('workflows.page.unavailable.machine_does_not_support_detached_runs');
        // It is the run default, never a step override.
        expect(screen.findByTestId('workflow-editor-inspector-run-as')).toBeNull();
    });

    it('keeps the name and description fields mounted through desktop, phone and desktop composition', async () => {
        viewport.window = { width: 1440, height: 800 };
        const harness = await loadHarness();
        const props = {
            draft: buildDraft(harness), onChange: () => {}, description: 'Review before publishing',
            composerScope: MACHINE_COMPOSER_SCOPE, machineName: 'Mac Studio',
            onChangeDescription: () => {}, selectedBlockId: null, onSelectBlock: () => {},
            onCustomizeBlock: () => {}, view: 'steps' as const, onChangeView: () => {}, onRunNow: () => {},
        };
        const screen = await renderScreen(<harness.WorkflowEditorBody {...props} />);
        const nameValue = screen.findHostByTestId('workflow-editor-name')?.props.value;
        expect(nameValue).toBe('Review');
        // The description is edited in More settings (round 1116b); the card keeps it across widths.
        await screen.pressByTestIdAsync('workflow-editor-more-settings-toggle');
        const description = screen.findHostByTestId('workflow-editor-more-settings-description');
        expect(description?.props.value).toBe('Review before publishing');
        for (const width of [390, 1440]) {
            viewport.window = { width, height: 800 };
            await screen.update(<harness.WorkflowEditorBody {...props} />);
            // The name moves between the phone's scrolling page title and the wide tool band (two lab compositions),
            // so its field is a new host; it commits every keystroke, so the name itself carries across.
            expect(screen.findHostByTestId('workflow-editor-name')?.props.value, `name at ${width}px`).toBe(nameValue);
            expect(screen.findHostByTestId('workflow-editor-more-settings-description') === description, `description at ${width}px`).toBe(true);
        }
    });

    it('keeps a narrow page\'s List mounted and out of reach while Flow shows', async () => {
        const harness = await loadHarness();
        function ControlledBody() {
            const [view, setView] = React.useState<React.ComponentProps<typeof harness.WorkflowEditorBody>['view']>('steps');
            return React.createElement(harness.WorkflowEditorBody, {
                draft: buildDraft(harness),
                onChange: () => {},
                machineName: 'Mac Studio',
                composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId: 'analyze',
                onSelectBlock: () => {},
                onCustomizeBlock: () => {},
                view,
                onChangeView: setView,
                onRunNow: () => {},
            });
        }
        paneState.detailsAvailable = false;
        const screen = await renderScreen(React.createElement(ControlledBody));
        expect(screen.findHostByTestId('workflow-editor-step-analyze-card')).not.toBeNull();

        await selectColumnTab('main', 'flow');
        // The document stays mounted while Canvas shows, but it must not be reachable by pointer or
        // assistive technology.
        const hiddenSteps = screen.findByTestId('workflow-editor-steps-presentation');
        expect(hiddenSteps).not.toBeNull();
        expect(hiddenSteps?.props.accessibilityElementsHidden).toBe(true);
        expect(hiddenSteps?.props.importantForAccessibility).toBe('no-hide-descendants');
        expect(hiddenSteps?.props.pointerEvents).toBe('none');

        await selectColumnTab('main', 'steps');
        expect(screen.findHostByTestId('workflow-editor-step-analyze-card')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-steps-presentation')?.props.accessibilityElementsHidden).toBeUndefined();
    });

    /**
     * Moving a step into a group re-parents it, which React commits as a remount.
     * Everything the portable document deliberately drops — which of two equal
     * tokens a mention is bound to, staged attachment bytes, the caret — exists
     * only in the live composer, so the move must not rebuild it. The authored
     * final output names the moved step, and relocation is not deletion.
     */
    it('keeps the live prompt document, exact duplicate-token mention, caret and staged bytes when a step moves into a loop', async ({ onTestFinished }) => {
        vi.useFakeTimers();
        onTestFinished(() => { vi.useRealTimers(); });
        const harness = await loadHarness();
        const stagedContent = {
            kind: 'stagedMedia' as const,
            handle: {
                v: 1 as const,
                id: 'stage-42',
                executionTarget: { serverId: 'server-a', machineId: 'machine-1' },
                owner: { pluginId: 'acme.issues', localId: 'issue' },
                mediaKind: 'image' as const,
                mimeType: 'image/png',
                name: 'issue-42.png',
                sizeBytes: 12,
                sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
            },
        };
        // Staged bytes only ever exist in the live composer, so the fixture seeds
        // them where they live. The first published document strips them back out,
        // which is exactly why custody — not the draft — has to retain them.
        const stagedAttachment = {
            v: 1 as const,
            instanceId: 'attachment-staged',
            attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: 'issue-42',
            value: { issueId: 42 },
            presentation: { label: 'Issue #42', typeLabel: 'Issue' },
            content: stagedContent,
        };
        const promptText = 'Compare @issue with @issue';
        const secondTokenStart = 'Compare @issue with '.length;
        let draft = harness.setWorkflowFinalOutput(
            harness.setWorkflowDefaultField(
                harness.createWorkflowEditorDraft({
                    draftId: 'draft-1',
                    name: 'Review',
                    blocks: [
                        {
                            kind: 'loop',
                            id: 'triage',
                            repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
                            body: [],
                        },
                        {
                            kind: 'step',
                            id: 'analyze',
                            document: {
                                text: promptText,
                                references: [],
                                attachments: [stagedAttachment],
                            },
                            input: [],
                            result: { kind: 'text' },
                        },
                    ] as never,
                }),
                'agentTarget',
                AGENT_TARGET,
            ),
            { kind: 'result', producer: { blockId: 'analyze', scope: { kind: 'current' } }, path: [] },
        );
        let renderDraft = (_next: WorkflowEditorDraft) => {};
        function ControlledBody() {
            const [current, setCurrent] = React.useState(draft);
            renderDraft = setCurrent as (next: WorkflowEditorDraft) => void;
            return React.createElement(harness.WorkflowEditorBody, {
                draft: current,
                onChange: (next: WorkflowEditorDraft) => {
                    draft = next as typeof draft;
                    setCurrent(next as typeof current);
                },
                machineName: 'Mac Studio',
                composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId: 'analyze',
                onSelectBlock: () => {},
                onCustomizeBlock: () => {},
                view: 'steps',
                onChangeView: () => {},
            });
        }
        const screen = await renderScreen(React.createElement(ControlledBody));

        expect(liveComposerCount(screen)).toBe(0);
        await activatePromptPreview(screen, 'workflow-editor-step-analyze-prompt');
        const composerRef = stepComposerRef(screen, 'analyze');
        expect(composerRef).toBeDefined();
        const initial = readComposerPresentationSnapshot(composerRef);
        if (!initial) throw new Error('Expected a mounted step composer');

        // A mention bound to the SECOND of two identical tokens: re-deriving it
        // from the portable form would silently move it to the first.
        await act(async () => {
            expect(applyComposerPresentationTransaction({
                ref: composerRef,
                transaction: {
                    expectedRevision: initial.revision,
                    operations: [{
                        kind: 'reference.insert',
                        reference: {
                            kind: 'partner.reference',
                            ref: 'partner:issue-42',
                            token: '@issue',
                            label: 'Issue #42',
                            start: secondTokenStart,
                            end: secondTokenStart + '@issue'.length,
                        },
                    }],
                },
            })).toEqual({ status: 'applied', revision: initial.revision + 1 });
        });
        const caret = { start: 8, end: 14 };
        const persistence = composerProps(screen, 'analyze').inputPersistence as Readonly<{
            onSelectionChangePersist: (selection: typeof caret, textLength: number) => void;
        }> | undefined;
        expect(persistence).toBeDefined();
        await act(async () => {
            persistence?.onSelectionChangePersist(caret, promptText.length);
        });

        await screen.pressByTestIdAsync('workflow-editor-step-analyze-actions');
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-actions-moveIn');
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });

        const loop = draft.blocks[0];
        expect(loop?.kind === 'loop' ? loop.body.map((block) => block.id) : []).toEqual(['analyze']);
        // One composer identity: the document was re-placed, not rebuilt.
        expect(stepComposerRef(screen, 'analyze')).toBe(composerRef);
        expect(readComposerPresentationSnapshot(composerRef)).toMatchObject({
            text: promptText,
            references: [{
                ref: 'partner:issue-42',
                start: secondTokenStart,
                end: secondTokenStart + '@issue'.length,
            }],
            attachments: [{ instanceId: 'attachment-staged', content: stagedContent }],
        });
        expect(composerProps(screen, 'analyze').inputPersistence).toMatchObject({
            initialSelection: caret,
        });
        // Relocation is not deletion: the authored final output still names it.
        expect(draft.finalOutput?.producer.blockId).toBe('analyze');
        expect(renderDraft).toBeTypeOf('function');
    });

    it.each(['onRunFailure', 'alwaysAtEnd'] as const)('retains a staged file in %s after adding a main step', async (list) => {
        const harness = await loadHarness();
        const stagedAttachment = {
            v: 1 as const,
            instanceId: 'staged-log',
            attachment: { pluginId: 'acme.logs', localId: 'log' },
            key: 'build-log',
            value: {},
            presentation: { label: 'Build log', typeLabel: 'Log' },
            content: {
                kind: 'stagedMedia' as const,
                handle: {
                    v: 1 as const,
                    id: 'stage-log',
                    executionTarget: { serverId: 'server-a', machineId: 'machine-1' },
                    owner: { pluginId: 'acme.logs', localId: 'log' },
                    mediaKind: 'image' as const,
                    mimeType: 'image/png',
                    name: 'build-log.png',
                    sizeBytes: 12,
                    sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
                },
            },
        };
        const base = buildDraft(harness);
        let draft: WorkflowEditorDraft = { ...base, [list]: [{
            kind: 'step', id: 'collect-log', input: [], result: { kind: 'text' },
            document: { text: 'Collect the log', references: [], attachments: [stagedAttachment] },
        }] };
        function Body() {
            const [current, setDraft] = React.useState(draft);
            const [selectedBlockId, onSelectBlock] = React.useState<string | null>('collect-log');
            return <harness.WorkflowEditorBody draft={current} onChange={(next) => {
                draft = next;
                setDraft(next);
            }} machineName="Mac Studio" composerScope={MACHINE_COMPOSER_SCOPE}
                selectedBlockId={selectedBlockId} onSelectBlock={onSelectBlock} onCustomizeBlock={() => {}}
                view="steps" onChangeView={() => {}} />;
        }
        const screen = await renderScreen(<Body />);
        await activatePromptPreview(screen, 'workflow-editor-step-collect-log-prompt');
        const ref = stepComposerRef(screen, 'collect-log');
        const initial = readComposerPresentationSnapshot(ref);
        expect(initial?.attachments).toMatchObject([{ instanceId: 'staged-log', content: stagedAttachment.content }]);
        await act(async () => {
            expect(applyComposerPresentationTransaction({
                ref,
                transaction: { expectedRevision: initial!.revision, operations: [{
                    kind: 'text.insert', position: { offset: initial!.text.length }, text: ' for this run',
                }] },
            }).status).toBe('applied');
        });
        expect(draft[list]?.[0]).toMatchObject({ document: { text: 'Collect the log for this run' } });
        expect(draft[list]?.[0]?.kind === 'step' && draft[list][0].document.attachments[0]).not.toHaveProperty('content');

        await screen.pressByTestIdAsync('workflow-editor-add-root');
        await screen.pressByTestIdAsync('selection-list:add-root:option:workflow-editor-add-root-step');
        expect(draft.blocks).toHaveLength(2);
        await activatePromptPreview(screen, 'workflow-editor-step-collect-log-prompt');
        expect(readComposerPresentationSnapshot(stepComposerRef(screen, 'collect-log'))?.attachments)
            .toMatchObject([{ instanceId: 'staged-log', content: stagedAttachment.content }]);
    });

    /**
     * A prompt composed in another composer — New Session, through the
     * Automation chip — arrives as a portable draft plus the exact live
     * document. The step composer must open on the exact one: the mention bound
     * to the second of two equal tokens, the staged bytes and the caret. Those
     * bytes cannot be saved, so the host hears the canonical refusal rather
     * than a Save that silently drops them.
     */
    it.each(['Compare @issue with @issue', ''])('opens a seeded step on the exact document and blocks staged bytes with prompt %j', async (text) => {
        const harness = await loadHarness();
        const secondTokenStart = 'Compare @issue with '.length;
        const selection = text.length === 0 ? { start: 0, end: 0 } : { start: 4, end: 9 };
        const portableAttachment = {
            v: 1 as const,
            instanceId: 'attachment-staged',
            attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: 'issue-42',
            value: { issueId: 42 },
            presentation: { label: 'Issue #42', typeLabel: 'Issue' },
        };
        const stagedContent = {
            kind: 'stagedMedia' as const,
            handle: {
                v: 1 as const,
                id: 'stage-42',
                executionTarget: { serverId: 'server-a', machineId: 'machine-1' },
                owner: { pluginId: 'acme.issues', localId: 'issue' },
                mediaKind: 'image' as const,
                mimeType: 'image/png',
                name: 'issue-42.png',
                sizeBytes: 12,
                sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
            },
        };
        const draft = harness.setWorkflowDefaultField(
            harness.createWorkflowEditorDraft({
                draftId: text.length === 0 ? 'seeded-empty-prompt' : 'seeded-written-prompt',
                name: 'Review',
                blocks: [{
                    kind: 'step',
                    id: 'analyze',
                    // The portable projection a saved definition may hold.
                    document: {
                        text,
                        references: text.length === 0 ? [] : [{
                            kind: 'partner.reference',
                            ref: 'partner:issue-42',
                            token: '@issue',
                            label: 'Issue #42',
                        }],
                        attachments: [portableAttachment],
                    },
                    input: [],
                    result: { kind: 'text' },
                }] as never,
            }),
            'agentTarget',
            AGENT_TARGET,
        );
        const onChange = vi.fn();
        const onValidationChange = vi.fn();
        const onSave = vi.fn();
        const onRunNow = vi.fn();
        const screen = await renderScreen(React.createElement(harness.WorkflowEditorBody, {
            draft,
            onChange,
            machineName: 'Mac Studio',
            composerScope: MACHINE_COMPOSER_SCOPE,
            selectedBlockId: 'analyze',
            onSelectBlock: () => {},
            onCustomizeBlock: () => {},
            view: 'steps',
            onChangeView: () => {},
            composerSeeds: [{
                blockId: 'analyze',
                document: {
                    text,
                    structuredInputMentions: text.length === 0 ? [] : [{
                        kind: 'partner.reference',
                        ref: 'partner:issue-42',
                        label: 'Issue #42',
                        tokenText: '@issue',
                        start: secondTokenStart,
                        end: secondTokenStart + '@issue'.length,
                    }],
                    composerAttachments: [{ ...portableAttachment, content: stagedContent }],
                },
                selection,
            }] as never,
            onValidationChange,
            onSave,
            onRunNow,
            saveStatus: { kind: 'unsaved' },
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
        }));

        expect(liveComposerCount(screen)).toBe(0);
        const composerRef = stepDocumentRef(screen, 'analyze');
        expect(readComposerPresentationSnapshot(composerRef)).toMatchObject({
            text,
            references: text.length === 0 ? [] : [{
                ref: 'partner:issue-42',
                start: secondTokenStart,
                end: secondTokenStart + '@issue'.length,
            }],
            attachments: [{ instanceId: 'attachment-staged', content: stagedContent }],
        });
        await activatePromptPreview(screen, 'workflow-editor-step-analyze-prompt');
        expect(composerProps(screen, 'analyze').inputPersistence).toMatchObject({
            initialSelection: selection,
        });
        // Opening on the exact document is not an authored edit.
        expect(onChange).not.toHaveBeenCalled();
        expect(onValidationChange.mock.lastCall?.[0]).toMatchObject({
            valid: false,
            issues: expect.arrayContaining([expect.objectContaining({
                code: 'unsupported_persisted_attachment',
                blockId: 'analyze',
            })]),
        });
        const validation = onValidationChange.mock.lastCall?.[0];
        const errors = validation.issues.filter((entry: { severity: string }) => entry.severity === 'error');
        expect(errors).toHaveLength(text.length === 0 ? 2 : 1);
        await act(async () => {
            executeWorkflowCommand('workflow.save');
            executeWorkflowCommand('workflow.run');
        });
        const readout = screen.findHostByTestId('workflow-editor-validity')?.props.accessibilityLabel;
        if (errors.length > 1) {
            expect(readout).toBe(`workflows.page.issuesToFix:${JSON.stringify({ count: errors.length, saveBlocked: true })}`);
        } else {
            expect([screen.findHostByTestId('workflow-editor-save-reason')?.props.children].flat().join(''))
                .toContain('workflows.issue.unsupported_persisted_attachment');
        }
        expect(onSave).not.toHaveBeenCalled();
        expect(onRunNow).not.toHaveBeenCalled();
        if (text.length === 0) expect(validation.normalizedDefinition).toBeUndefined();
    });

    /**
     * Deleting the block is the one thing that ends its composer's custody, so a
     * restored block starts a fresh document rather than resurrecting bytes the
     * author threw away.
     */
    it('releases a step composer when the step is truly deleted', async () => {
        const harness = await loadHarness();
        let draft = harness.setWorkflowDefaultField(
            harness.createWorkflowEditorDraft({
                draftId: 'draft-1',
                name: 'Review',
                blocks: [
                    {
                        kind: 'step', id: 'analyze',
                        document: { text: 'Analyze the repository', references: [], attachments: [] },
                        input: [], result: { kind: 'text' },
                    },
                    {
                        kind: 'step', id: 'implement',
                        document: { text: 'Implement the plan', references: [], attachments: [] },
                        input: [], result: { kind: 'text' },
                    },
                ],
            }),
            'agentTarget',
            AGENT_TARGET,
        );
        function ControlledBody() {
            const [current, setCurrent] = React.useState(draft);
            const history = useWorkflowEditorHistory<WorkflowEditorDraft>('composer-custody', (snapshot) => {
                draft = snapshot;
                setCurrent(snapshot);
            });
            const [selectedBlockId, onSelectBlock] = React.useState<string | null>(null);
            return React.createElement(harness.WorkflowEditorBody, {
                draft: current,
                history: history.controls,
                onCommitChange: history.commit,
                onChange: (next: WorkflowEditorDraft, label?: string, committed?: boolean) => {
                    history.record(current, next, label ?? 'Edit workflow', committed);
                    draft = next;
                    setCurrent(next);
                },
                machineName: 'Mac Studio',
                composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId,
                onSelectBlock,
                onCustomizeBlock: () => {},
                view: 'steps',
                onChangeView: () => {},
            });
        }
        const screen = await renderScreen(React.createElement(ControlledBody));
        await activatePromptPreview(screen, 'workflow-editor-step-analyze-prompt');
        const originalRef = stepComposerRef(screen, 'analyze');
        expect(originalRef?.instanceId).toBeDefined();

        await screen.pressByTestIdAsync('workflow-editor-step-analyze-actions');
        await vi.waitFor(() => expect(screen.findHostByTestId('workflow-editor-step-analyze-actions-remove')).not.toBeNull());
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-actions-remove');
        await vi.waitFor(() => expect(draft.blocks.map(block => block.id)).toEqual(['implement']));
        expect(draft.blocks.map((block) => block.id)).toEqual(['implement']);

        await screen.pressByTestIdAsync('workflow-editor-undo');
        await act(async () => {});
        expect(draft.blocks.map((block) => block.id)).toEqual(['analyze', 'implement']);
        // Removal moved editing to the surviving step; the restored one is edited again by activating it.
        await activatePromptPreview(screen, 'workflow-editor-step-analyze-prompt');
        const restoredRef = stepComposerRef(screen, 'analyze');
        expect(restoredRef.instanceId).not.toBe(originalRef.instanceId);
    });

    it('says no final output is selected until one is authored', async ({ onTestFinished }) => {
        vi.useFakeTimers();
        onTestFinished(() => { vi.useRealTimers(); });
        const harness = await loadHarness();
        // Selection is the contract, not copy or the presence of a menu option.
        const none = await renderBody(harness);
        expect(none.root.findAllByType(DropdownMenu).find(node => node.props.testID === 'workflow-editor-result-final-output-select')?.props.selectedId)
            .toBe('none');
        expect(none.findByTestId('workflow-editor-result-final-output-path')).toBeNull();
        await none.unmount();

        const bound = await renderBody(harness, {
            draft: harness.setWorkflowFinalOutput(buildDraft(harness), {
                kind: 'result',
                producer: { blockId: 'analyze', scope: { kind: 'current' } },
                path: [],
            }),
        });
        expect(bound.root.findAllByType(DropdownMenu).find(node => node.props.testID === 'workflow-editor-result-final-output-select')?.props.selectedId)
            .toBe('result:analyze');
        // The producer uses the document vocabulary, never a clipped prompt or internal id.
        expect(bound.getTextContent()).toContain('workflows.editor.addStep');
        await bound.pressByTestIdAsync('workflow-editor-result-final-output-trigger');
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        expect(bound.findByTestId('workflow-editor-result-final-output-path')).not.toBeNull();
    });

    it('authors and clears the deterministic final output through the shared draft owner', async ({ onTestFinished }) => {
        vi.useFakeTimers();
        onTestFinished(() => { vi.useRealTimers(); });
        const harness = await loadHarness();
        const changed = vi.fn();
        let current = buildDraft(harness);
        function ControlledBody() {
            const [draft, setDraft] = React.useState(current);
            return <harness.WorkflowEditorBody draft={draft} onChange={(next) => {
                current = next; changed(next); setDraft(next);
            }} machineName="Mac Studio" composerScope={MACHINE_COMPOSER_SCOPE}
                inspectorGroupDisclosure={OPEN_SETTINGS_GROUPS} selectedBlockId={null}
                onSelectBlock={() => {}} onCustomizeBlock={() => {}} view="steps" onChangeView={() => {}} />;
        }
        const screen = await renderScreen(<ControlledBody />);

        await screen.pressByTestIdAsync('workflow-editor-result-final-output-trigger');
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        await screen.pressByTestIdAsync('workflow-editor-result-final-output-option-analyze');
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        expect(changed.mock.calls[0]?.[0].finalOutput).toEqual({
            kind: 'result',
            producer: { blockId: 'analyze', scope: { kind: 'current' } },
            path: [],
        });
        await screen.pressByTestIdAsync('workflow-editor-result-final-output-trigger');
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        await screen.pressByTestIdAsync('workflow-editor-result-final-output-clear');
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        expect(current.finalOutput).toBeUndefined();
        expect(changed).toHaveBeenCalledTimes(2);
    });

    it('refuses Export through its gate on a draft the canonical codec cannot serialize', async () => {
        const harness = await loadHarness();
        const exportJson = vi.fn();
        const commandsRef = React.createRef<import('./WorkflowEditorBody').WorkflowEditorCommands | null>();
        await renderBody(harness, {
            draft: buildDraft(harness, { text: '' }),
            onExportJson: exportJson,
            commandsRef,
        });
        await act(async () => { commandsRef.current!.exportJson(); });
        expect(exportJson).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(readAnnouncements()).toHaveLength(1));
    });

    it('keeps every command live once the draft and its target are valid', async () => {
        const harness = await loadHarness();
        const runNow = vi.fn();
        const exportJson = vi.fn();
        const commandsRef = React.createRef<import('./WorkflowEditorBody').WorkflowEditorCommands | null>();
        const screen = await renderBody(harness, {
            onRunNow: runNow,
            onExportJson: exportJson,
            projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            commandsRef,
        });

        await screen.pressByTestIdAsync('workflow-editor-run-now');
        await act(async () => { commandsRef.current!.exportJson(); });
        expect(runNow).toHaveBeenCalledTimes(1);
        expect(exportJson).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId('workflow-editor-validity')).toBeNull();
    });

    it('commits a name edit as one undoable draft transaction, with cancellation leaving no history', async () => {
        const harness = await loadHarness();
        let draft = buildDraft(harness);
        function ControlledBody() {
            const [current, setCurrent] = React.useState(draft);
            const history = useWorkflowEditorHistory<WorkflowEditorDraft>('step-name-history', (snapshot) => {
                draft = snapshot;
                setCurrent(snapshot);
            });
            const [selectedBlockId, onSelectBlock] = React.useState<string | null>(null);
            return React.createElement(harness.WorkflowEditorBody, {
                draft: current, history: history.controls, onCommitChange: history.commit,
                onChange: (next: WorkflowEditorDraft, label?: string, committed?: boolean) => {
                    history.record(current, next, label ?? 'Edit workflow', committed);
                    draft = next;
                    setCurrent(next);
                },
                machineName: 'Mac Studio', composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId, onSelectBlock, onCustomizeBlock: () => {},
                view: 'steps', onChangeView: () => {},
            });
        }
        const screen = await renderScreen(React.createElement(ControlledBody));
        const field = () => screen.findByTestId('workflow-editor-step-analyze-label')!;
        await activatePromptPreview(screen, 'workflow-editor-step-analyze-prompt');
        expect(field().props.value).toBe('');
        await act(async () => { field().props.onFocus(); field().props.onChangeText('Inspect '); });
        // The trailing space stays in the field while canonical draft values are normalized.
        expect(field().props.value).toBe('Inspect ');
        await act(async () => field().props.onChangeText('Inspect the change'));
        await act(async () => field().props.onBlur());
        expect(draft.blocks[0]?.name).toBe('Inspect the change');
        await screen.pressByTestIdAsync('workflow-editor-undo');
        expect(draft.blocks[0]?.name).toBeUndefined();
        await screen.pressByTestIdAsync('workflow-editor-redo');
        expect(draft.blocks[0]?.name).toBe('Inspect the change');
        await act(async () => { field().props.onFocus(); field().props.onChangeText('Cancelled edit'); });
        // The Node renderer has no DOM KeyboardEvent constructor. React Native's payload here is a plain object.
        vi.stubGlobal('KeyboardEvent', class extends Event {});
        await act(async () => { field().props.onKeyPress({ nativeEvent: { key: 'Escape' }, preventDefault: () => {} }); field().props.onBlur(); });
        expect(draft.blocks[0]?.name).toBe('Inspect the change');
        await screen.pressByTestIdAsync('workflow-editor-undo');
        expect(draft.blocks[0]?.name).toBeUndefined();
    });

    it('offers labelled Undo/Redo from the host history and clears Redo after a new edit', async ({ onTestFinished }) => {
        vi.useFakeTimers();
        onTestFinished(() => { vi.useRealTimers(); });
        const harness = await loadHarness();
        let draft = harness.setWorkflowDefaultField(
            harness.createWorkflowEditorDraft({
                draftId: 'draft-1',
                name: 'Review',
                blocks: [
                    {
                        kind: 'step', id: 'analyze',
                        document: { text: 'Analyze the repository', references: [], attachments: [] },
                        input: [], result: { kind: 'text' },
                    },
                    {
                        kind: 'step', id: 'implement',
                        document: { text: 'Implement the plan', references: [], attachments: [] },
                        input: [], result: { kind: 'text' },
                    },
                ],
            }),
            'agentTarget',
            AGENT_TARGET,
        );
        let redoLabel: string | null = null;
        function ControlledBody() {
            const [current, setCurrent] = React.useState(draft);
            const history = useWorkflowEditorHistory<WorkflowEditorDraft>('removal-history', (snapshot) => {
                draft = snapshot;
                setCurrent(snapshot);
            });
            redoLabel = history.controls.redoLabel;
            return React.createElement(harness.WorkflowEditorBody, {
                draft: current,
                history: history.controls,
                onCommitChange: history.commit,
                onChange: (next: WorkflowEditorDraft, label?: string, committed?: boolean) => {
                    history.record(current, next, label ?? 'Edit workflow', committed);
                    draft = next;
                    setCurrent(next);
                },
                machineName: 'Mac Studio', composerScope: MACHINE_COMPOSER_SCOPE,
                inspectorGroupDisclosure: OPEN_SETTINGS_GROUPS,
                selectedBlockId: null, onSelectBlock: () => {}, onCustomizeBlock: () => {},
                view: 'steps', onChangeView: () => {},
            });
        }
        const screen = await renderScreen(React.createElement(ControlledBody));

        await screen.pressByTestIdAsync('workflow-editor-step-analyze-actions');
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-actions-remove');
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        expect(draft.blocks.map((block) => block.id)).toEqual(['implement']);

        expect(screen.getTextContent()).toContain('workflows.editor.removedBlock');
        await screen.pressByTestIdAsync('workflow-editor-undo');
        // Restored at its original position, not appended to the end.
        expect(draft.blocks.map((block) => block.id)).toEqual(['analyze', 'implement']);
        expect(redoLabel).toContain('workflows.editor.removedBlock');
        await screen.pressByTestIdAsync('workflow-editor-redo');
        expect(draft.blocks.map((block) => block.id)).toEqual(['implement']);
        await screen.pressByTestIdAsync('workflow-editor-undo');
        await screen.pressByTestIdAsync('workflow-editor-result-final-output-trigger');
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        await screen.pressByTestIdAsync('workflow-editor-result-final-output-option-implement');
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        expect(redoLabel).toBeNull();
        expect(draft.finalOutput).toMatchObject({ producer: { blockId: 'implement' } });
    });

    it.each([
        { step: 'first', action: 'remove', announcement: 'removed', title: 'Review the report' },
        { step: 'first', action: 'moveDown', announcement: 'reordered', title: 'Review the report' },
        { step: 'second', action: 'moveUp', announcement: 'reordered', title: 'Publish the report' },
    ])('announces the named step for $step $action', async ({ step, action, announcement, title }) => {
        const harness = await loadHarness();
        const initial = harness.setWorkflowDefaultField(harness.createWorkflowEditorDraft({ draftId: 'structural-announcements', name: 'Report',
            blocks: [{ kind: 'step', id: 'first', name: 'Review the report',
                document: { text: 'Read it', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            { kind: 'step', id: 'second', name: 'Publish the report',
                document: { text: 'Send it', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
        }), 'agentTarget', AGENT_TARGET);
        function ControlledBody() {
            const [draft, setDraft] = React.useState(initial);
            return <harness.WorkflowEditorBody draft={draft} onChange={setDraft}
                machineName="Mac Studio" composerScope={MACHINE_COMPOSER_SCOPE}
                selectedBlockId={null} onSelectBlock={() => {}} onCustomizeBlock={() => {}}
                view="steps" onChangeView={() => {}} />;
        }
        const screen = await renderScreen(<ControlledBody />);
        await screen.pressByTestIdAsync(`workflow-editor-step-${step}-actions`);
        announcementWrites.mockClear();
        await screen.pressByTestIdAsync(`workflow-editor-step-${step}-actions-${action}`);
        await vi.waitFor(() => {
            expect(readAnnouncements().filter(message => message.includes(`workflows.a11y.${announcement}`)))
                .toEqual([expect.stringContaining(title)]);
        });
    });

    it('announces the first blocking validation issue exactly once', async () => {
        const harness = await loadHarness();
        let changeDraft: React.Dispatch<React.SetStateAction<WorkflowEditorDraft>> = () => {};
        function ControlledBody() {
            const [draft, setDraft] = React.useState(buildDraft(harness));
            changeDraft = setDraft;
            return <harness.WorkflowEditorBody draft={draft} onChange={setDraft}
                machineName="Mac Studio" composerScope={MACHINE_COMPOSER_SCOPE}
                selectedBlockId={null} onSelectBlock={() => {}} onCustomizeBlock={() => {}}
                view="steps" onChangeView={() => {}} />;
        }
        await renderScreen(<ControlledBody />);
        announcementWrites.mockClear();
        await act(async () => changeDraft(buildDraft(harness, { text: '' })));
        await vi.waitFor(() => expect(readAnnouncements()).toHaveLength(1));
    });
});

/**
 * A workflow mounts the live composer only for the prompt being edited (UI-EDITORROWS); every other
 * prompt is a summary, or a picture when selected. Custody keeps exact references and caret, so moving
 * the one live composer between rows, re-placing a row and undoing never re-derives a document.
 */
describe('workflow editor prompt pictures', () => {
    const promptText = 'Compare @issue with @issue';
    const secondTokenStart = 'Compare @issue with '.length;

    it('keeps eight portable external-plugin attachment documents addressable without live composers at rest', async () => {
        const harness = await loadHarness();
        const draft = harness.createWorkflowEditorDraft({ draftId: 'attachment-pictures', name: 'Review',
            blocks: Array.from({ length: 8 }, (_, index) => ({
                kind: 'step' as const, id: `attached-${index}`,
                document: { text: 'Review this issue', references: [], attachments: [{
                    v: 1 as const, instanceId: `issue-${index}`, attachment: { pluginId: 'partner.issues', localId: 'issue' },
                    key: `issue-${index}`, value: { issueId: index }, presentation: { label: `Issue ${index}`, typeLabel: 'Issue' },
                }] }, input: [], result: { kind: 'text' as const },
            })),
        });
        const screen = await renderBody(harness, { draft, onSave: () => {} });
        expect(liveComposerCount(screen)).toBe(0);
        for (let index = 0; index < 8; index += 1) {
            const picture = await pictureOf(screen, `attached-${index}`);
            expect(picture?.props.attachmentRowItems).toMatchObject([{ label: `Issue ${index}` }]);
            // The tray is drawn by the shared attachment row, in the row's own place above the field.
            const prompt = screen.findHostByTestId(`workflow-editor-step-attached-${index}-prompt`)!;
            const tray = prompt.findAll(node => node.props.testID === 'agent-input-document-preview-attachments').at(0);
            expect(tray).toBeDefined();
            expect(tray!.findAll(node => typeof node.type === 'string' && node.children.includes(`Issue ${index}`))).not.toHaveLength(0);
        }
        expect(liveComposerCount(screen)).toBe(0);
        // The picture's tray is the live tray's size: neither the live row's tray section nor the
        // picture's frame bounds its height here (no host panel budget), so activation cannot resize it.
        const trayBounds = (node: ReactTestInstance | null) => {
            for (let current = node; current !== null; current = current.parent) {
                const style = [current.props.style].flat(4).filter(Boolean).reduce((all, entry) => ({ ...all, ...entry }), {});
                if (typeof style.maxHeight === 'number') return style.maxHeight;
            }
            return null;
        };
        await selectPromptRow(screen, 'attached-0');
        const pictureTray = screen.findHostByTestId('workflow-editor-step-attached-0-prompt')!
            .findAll(node => node.props.testID === 'agent-input-document-preview-attachments').at(0)!;
        expect(trayBounds(pictureTray)).toBeNull();
        await activatePromptPreview(screen, 'workflow-editor-step-attached-0-prompt');
        expect(liveComposerCount(screen)).toBe(1);
        expect(trayBounds(screen.findHostByTestId('agent-input-attachment-drop-target'))).toBeNull();
        await screen.unmount();
    });

    async function renderTwoStepEditor() {
        const harness = await loadHarness();
        let draft = harness.setWorkflowDefaultField(harness.createWorkflowEditorDraft({
            draftId: 'pictures',
            name: 'Review',
            blocks: [
                { kind: 'loop', id: 'triage', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [
                    { kind: 'wait', id: 'triage-ready', document: { text: 'Confirm readiness', references: [], attachments: [] } },
                ] },
                { kind: 'step', id: 'analyze', document: { text: promptText, references: [], attachments: [] }, input: [], result: { kind: 'text' } },
                { kind: 'step', id: 'implement', document: { text: 'Implement the plan', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            ] as never,
        }), 'agentTarget', AGENT_TARGET);
        let opened: string | null = null;
        function ControlledBody() {
            const [current, setCurrent] = React.useState(draft);
            const history = useWorkflowEditorHistory<WorkflowEditorDraft>('prompt-pictures', (snapshot) => {
                draft = snapshot;
                setCurrent(snapshot);
            });
            const [selectedBlockId, onSelectBlock] = React.useState<string | null>(null);
            return React.createElement(harness.WorkflowEditorBody, {
                draft: current,
                history: history.controls,
                onCommitChange: history.commit,
                onChange: (next: WorkflowEditorDraft, label?: string, committed?: boolean) => {
                    history.record(current, next, label ?? 'Edit workflow', committed);
                    draft = next;
                    setCurrent(next);
                },
                machineName: 'Mac Studio',
                composerScope: MACHINE_COMPOSER_SCOPE,
                onSave: () => {},
                selectedBlockId,
                onSelectBlock,
                onCustomizeBlock: (blockId: string) => { opened = blockId; },
                view: 'steps',
                onChangeView: () => {},
            });
        }
        const screen = await renderScreen(React.createElement(ControlledBody));
        return { screen, readDraft: () => draft, readOpened: () => opened };
    }

    async function pictureOf(screen: Awaited<ReturnType<typeof renderScreen>>, blockId: string) {
        await selectPromptRow(screen, blockId);
        const prompt = screen.findHostByTestId(`workflow-editor-step-${blockId}-prompt`);
        return prompt?.findAll(node => typeof node.props.onActivate === 'function' && Array.isArray(node.props.references)).at(0) ?? null;
    }

    it('keeps external plugin and client Action read/apply/focus on the exact inactive document until deletion or Account retirement', async () => {
        const homes = await serveActionHomes({ homes: [{ key: 'editor', serverUrl: 'https://inactive-editor.test', accountId: 'editor-account' }],
            route: request => createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined });
        bindingBoundaries.push(() => homes.dispose());
        const scope = { serverId: homes.homes.editor!.id, accountId: 'editor-account' };
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const { screen, readDraft } = await renderTwoStepEditor();
        await selectPromptRow(screen, 'analyze');
        const first = stepDocumentRef(screen, 'analyze');
        await selectPromptRow(screen, 'implement');
        const second = stepDocumentRef(screen, 'implement');
        await selectPromptRow(screen, 'analyze');
        expect(stepDocumentRef(screen, 'analyze')).toBe(first);
        const handlers = createComposerPresentationHostHandlers({ scope, owner: {
            identity: { pluginId: 'partner.editor-tools', localId: 'composer-tools' },
            occurrenceId: 'installed-tools-1', surfaceInstanceKey: 'tools-surface',
        } });
        const request = (method: PluginUiHostApiRequestEnvelopeV1['method'], payload: PluginUiHostApiRequestEnvelopeV1['payload']): PluginUiHostApiRequestEnvelopeV1 => ({
            version: 1, requestId: `editor:${method}`, method, payload,
            surface: { pluginId: 'partner.editor-tools', contributionId: 'composer-tools', surfaceId: 'tools-surface',
                placement: 'composerSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] },
        });
        expect(liveComposerCount(screen)).toBe(0);
        expect(handlers.readComposer!(request('readComposer', { ref: first }))).toMatchObject({ status: 'ready', snapshot: { text: promptText } });
        await activatePromptPreview(screen, 'workflow-editor-step-implement-prompt');
        const original = readMountedComposerPresentationSnapshot({ scope, ref: first })!;
        expect(original).not.toBeNull();
        await act(async () => {
            expect(await handlers.applyComposer!(request('applyComposer', { ref: first, transaction: {
                expectedRevision: original.revision, operations: [{ kind: 'text.insert', position: { offset: promptText.length }, text: ' via plugin' }],
            } }))).toMatchObject({ status: 'applied' });
        });
        const pluginEdited = readMountedComposerPresentationSnapshot({ scope, ref: first })!;
        await act(async () => {
            expect(await executor.execute('composer.transaction.apply', { scope, ref: first, transaction: {
                expectedRevision: pluginEdited.revision, operations: [{ kind: 'text.insert', position: { offset: pluginEdited.text.length }, text: ' via Action' }],
            } }, { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId })).toMatchObject({ ok: true, result: { status: 'applied' } });
        });
        const actionEdited = readMountedComposerPresentationSnapshot({ scope, ref: first })!;
        await act(async () => {
            expect(await executor.execute('composer.transaction.apply', { scope, ref: first, transaction: {
                expectedRevision: actionEdited.revision, operations: [{ kind: 'text.insert', position: { offset: actionEdited.text.length }, text: ' via agent' }],
            } }, { surface: 'agent', authority: 'account_automation', serverId: scope.serverId, runtimeAccountId: scope.accountId })).toMatchObject({ ok: true, result: { status: 'applied' } });
        });
        const block = readDraft().blocks.find(block => block.id === 'analyze');
        expect(block?.kind === 'step' && block.document.text).toBe(`${promptText} via plugin via Action via agent`);
        promptFocus.mockClear();
        await act(async () => { expect(handlers.focusComposer!(request('focusComposer', { ref: first }))).toEqual({ status: 'focused' }); });
        await flushHookEffects();
        expect(stepComposerRef(screen, 'analyze')).toBe(first);
        expect(promptFocus).toHaveBeenCalled();
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-actions');
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-actions-remove');
        expect(handlers.readComposer!(request('readComposer', { ref: first }))).toEqual({ status: 'unavailable', reason: 'scopeClosed', requestId: 'editor:readComposer' });
        expect(readMountedComposerPresentationSnapshot({ scope, ref: first })).toBeNull();
        expect(handlers.focusComposer!(request('focusComposer', { ref: first }))).toEqual({ status: 'unavailable', reason: 'scopeClosed' });
        expect(await handlers.applyComposer!(request('applyComposer', { ref: first, transaction: {
            expectedRevision: 0, operations: [{ kind: 'text.insert', position: { offset: 0 }, text: 'stale' }],
        } }))).toMatchObject({ status: 'composerUnavailable' });
        expect(handlers.readComposer!(request('readComposer', { ref: second }))).toMatchObject({ status: 'ready' });
        await act(async () => { await homes.switchAccount('editor', 'replacement-account'); });
        expect(handlers.readComposer!(request('readComposer', { ref: second }))).toEqual({ status: 'unavailable', reason: 'scopeClosed', requestId: 'editor:readComposer' });
        expect(readMountedComposerPresentationSnapshot({ scope, ref: second })).toBeNull();
        expect(handlers.focusComposer!(request('focusComposer', { ref: second }))).toEqual({ status: 'unavailable', reason: 'scopeClosed' });
        expect(await executor.execute('composer.transaction.apply', { scope, ref: second, transaction: {
            expectedRevision: 0, operations: [{ kind: 'text.insert', position: { offset: 0 }, text: 'stale' }],
        } }, { surface: 'agent', authority: 'account_automation', serverId: scope.serverId, runtimeAccountId: scope.accountId })).toMatchObject({ ok: true, result: { status: 'composerUnavailable' } });
        // Re-placement remounts the adapter, but cannot admit retained bytes to
        // the replacement Account under the retired document's exact ref.
        await screen.pressByTestIdAsync('workflow-editor-step-implement-actions');
        await screen.pressByTestIdAsync('workflow-editor-step-implement-actions-moveIn');
        const moved = readDraft().blocks[0];
        expect(moved?.kind === 'loop' && moved.body.map(block => block.id)).toEqual(['triage-ready', 'implement']);
        expect(handlers.readComposer!(request('readComposer', { ref: second }))).toEqual({ status: 'unavailable', reason: 'scopeClosed', requestId: 'editor:readComposer' });
        handlers.dispose();
        await screen.unmount();
    });

    it('moves the one live composer between prompts and keeps the exact reference, caret and Composer address of a picture through a move and undo', async () => {
        const { screen, readDraft } = await renderTwoStepEditor();
        expect(liveComposerCount(screen)).toBe(0);
        expect(await pictureOf(screen, 'analyze')).not.toBeNull();

        // Keyboard entry: focusing the picture opens the live composer and lands in it.
        const field = screen.findHostByTestId('workflow-editor-step-analyze-prompt')!.findAll(node =>
            node.props.testID === 'agent-input-document-preview-field' && typeof node.props.onFocus === 'function').at(0)!;
        promptFocus.mockClear();
        await act(async () => field.props.onFocus());
        await flushHookEffects();
        expect(liveComposerCount(screen)).toBe(1);
        expect(promptFocus).toHaveBeenCalled();
        const composerRef = stepComposerRef(screen, 'analyze');
        const initial = readComposerPresentationSnapshot(composerRef)!;
        await act(async () => {
            expect(applyComposerPresentationTransaction({ ref: composerRef, transaction: {
                expectedRevision: initial.revision,
                operations: [{ kind: 'reference.insert', reference: {
                    kind: 'partner.reference', ref: 'partner:issue-42', token: '@issue', label: 'Issue #42',
                    start: secondTokenStart, end: secondTokenStart + '@issue'.length,
                } }],
            } })).toEqual({ status: 'applied', revision: initial.revision + 1 });
        });
        const caret = { start: 8, end: 14 };
        await act(async () => {
            (composerProps(screen, 'analyze').inputPersistence as { onSelectionChangePersist: (selection: typeof caret, length: number) => void })
                .onSelectionChangePersist(caret, promptText.length);
        });

        // Editing the next prompt: the first becomes its picture, bound to the second token exactly.
        await activatePromptPreview(screen, 'workflow-editor-step-implement-prompt');
        expect(liveComposerCount(screen)).toBe(1);
        expect(() => stepComposer(screen, 'analyze')).toThrow();
        // FIX216: removing presentation demand must not retire the document's command address.
        expect(readComposerPresentationSnapshot(composerRef)).toMatchObject({ text: promptText, ref: composerRef, selection: caret });
        const exactReference = [{ start: secondTokenStart, end: secondTokenStart + '@issue'.length, ref: 'partner:issue-42', label: 'Issue #42' }];
        expect((await pictureOf(screen, 'analyze'))?.props.references).toEqual(exactReference);

        // Re-placed while it is a picture, then the move is undone.
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-actions');
        await vi.waitFor(() => expect(screen.findHostByTestId('workflow-editor-step-analyze-actions-moveIn')).not.toBeNull());
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-actions-moveIn');
        await vi.waitFor(() => {
            const loop = readDraft().blocks[0];
            expect(loop?.kind === 'loop' ? loop.body.map(block => block.id) : []).toEqual(['triage-ready', 'analyze']);
        });
        expect((await pictureOf(screen, 'analyze'))?.props.references).toEqual(exactReference);
        await screen.pressByTestIdAsync('workflow-editor-undo');
        await act(async () => {});
        expect(readDraft().blocks.map(block => block.id)).toEqual(['triage', 'analyze', 'implement']);
        expect((await pictureOf(screen, 'analyze'))?.props.references).toEqual(exactReference);
        expect(liveComposerCount(screen)).toBe(1);

        // Back to the first prompt: the same Composer address, exact document and caret.
        await activatePromptPreview(screen, 'workflow-editor-step-analyze-prompt');
        expect(liveComposerCount(screen)).toBe(1);
        expect(stepComposerRef(screen, 'analyze')).toBe(composerRef);
        expect(readComposerPresentationSnapshot(composerRef)).toMatchObject({
            text: promptText,
            references: [{ ref: 'partner:issue-42', start: secondTokenStart, end: secondTokenStart + '@issue'.length }],
        });
        expect(composerProps(screen, 'analyze').inputPersistence).toMatchObject({ initialSelection: caret });
        const implement = readDraft().blocks.find(block => block.id === 'implement');
        expect(implement?.kind === 'step' && implement.document.text).toBe('Implement the plan');
        await screen.unmount();
    });

    it('opens the live composer with the caret where the author pointed in the picture', async () => {
        const { screen } = await renderTwoStepEditor();
        const picture = await pictureOf(screen, 'implement');
        promptSelection.mockClear();
        promptFocus.mockClear();
        await act(async () => picture!.props.onActivate({ start: 4, end: 4 }));
        await flushHookEffects();
        expect(liveComposerCount(screen)).toBe(1);
        expect(promptFocus).toHaveBeenCalled();
        // Focusing must not move the caret off the restored point.
        expect(promptSelection.mock.calls.at(-1)?.[0]).toEqual({ start: 4, end: 4 });
        await screen.unmount();
    });

    it('opens Step options from a picture without mounting a composer', async () => {
        const pinned = await renderTwoStepEditor();
        await selectPromptRow(pinned.screen, 'analyze');
        expect(pinned.screen.findHostByTestId('workflow-editor-step-analyze-customize')).not.toBeNull();
        await pinned.screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        expect(pinned.readOpened()).toBe('analyze');
        expect(pinned.screen.findHostByTestId('workflow-editor-inspector-options')).not.toBeNull();
        expect(liveComposerCount(pinned.screen)).toBe(0);
        // Pictured controls retain their advertised keyboard/accessibility entry.
        const library = pinned.screen.findHostByTestId('workflow-editor-step-analyze-prompt')!
            .findAll(node => node.props.testID === 'agent-input-document-preview-prompt-library').at(0)!;
        expect(library.props).toMatchObject({ accessibilityRole: 'button', accessible: true, focusable: true });
        await pinned.screen.unmount();
    });
});

describe('WorkflowEditorBody unsaved draft commands', () => {
    it('keeps Run now the one primary through an edit, with one Save on the status line (07 "One primary per view")', async () => {
        const harness = await loadHarness();
        const commands = { onRunNow: () => {}, onSave: () => {} };
        const unsaved = await renderBody(harness, { ...commands, saveStatus: { kind: 'unsaved' } });
        const buttonProps = (screen: typeof unsaved, testID: string) =>
            screen.tree.findAll((node) => node.props?.testID === testID && node.props?.title !== undefined)[0]?.props;
        expect(buttonProps(unsaved, 'workflow-editor-save')).toBeUndefined();
        expect(buttonProps(unsaved, 'workflow-editor-run-now')?.display).toBeUndefined();
        expect(unsaved.findHostByTestId('workflow-editor-save-status')?.findAll((node) => node.props?.testID === 'workflow-editor-save').length).toBeGreaterThan(0);
        const saved = await renderBody(harness, { ...commands, saveStatus: { kind: 'saved', savedAtMs: 1 } });
        expect(saved.findByTestId('workflow-editor-save')).toBeNull();
        expect(buttonProps(saved, 'workflow-editor-run-now')?.display).toBeUndefined();
    });

    it('says up front what the workflow asks for when it runs', async () => {
        const harness = await loadHarness();
        const draft = { ...buildDraft(harness), inputs: [
            { name: 'backupTarget', valueType: 'json', required: true },
            { name: 'note', valueType: 'string', required: false },
            { name: 'level', valueType: 'string', required: true, default: 'quick' },
        ] };
        const screen = await renderBody(harness, { draft, onRunNow: () => {}, onSave: () => {} });
        // "Asks for" is How and where it runs' group (owner 2026-11-15), its inputs edited where they read.
        const asks = screen.findByTestId('workflow-editor-how-where-asks');
        expect(asks?.findAll((node) => node.props?.testID === 'workflow-editor-inputs').length).toBeGreaterThan(0);
        expect(screen.getTextContent()).toContain('workflows.inputs.title');
    });
});

describe('the Sentence view (round 1116c)', () => {
    const settle = () => act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); });
    function twoStepDraft(harness: Harness): WorkflowEditorDraft {
        const base = buildDraft(harness);
        return { ...base, blocks: [...base.blocks, { kind: 'step', id: 'fix', name: 'Fix it', document: { text: 'Fix what broke', references: [], attachments: [] },
            input: [], result: { kind: 'text' } }] };
    }
    function Controlled(props: Readonly<{ harness: Harness; initial: WorkflowEditorDraft; onDraft?: (draft: WorkflowEditorDraft) => void;
        onSelect?: (blockId: string | null) => void; view?: 'steps' | 'flow' | 'sentence' }>) {
        const [draft, setDraft] = React.useState(props.initial);
        const [selected, select] = React.useState<string | null>(null);
        const [view, setView] = React.useState<React.ComponentProps<Harness['WorkflowEditorBody']>['view']>(props.view ?? 'sentence');
        return <props.harness.WorkflowEditorBody draft={draft} onChange={(next) => { props.onDraft?.(next); setDraft(next); }}
            machineName="Mac Studio" composerScope={MACHINE_COMPOSER_SCOPE} selectedBlockId={selected}
            onSelectBlock={(id) => { props.onSelect?.(id); select(id); }} onCustomizeBlock={() => {}}
            view={view} onChangeView={setView} onSave={() => {}} onRunNow={() => {}} />;
    }

    it('joins the view switch and keeps Sentence while the page re-renders', async () => {
        const harness = await loadHarness();
        const screen = await renderScreen(<Controlled harness={harness} initial={buildDraft(harness)} view="steps" />);
        await flushHookEffects();
        // The tab strip's control and the page's scope Action select through one navigation owner.
        await selectColumnTab('main', 'sentence');
        await flushHookEffects();
        expect(screen.findHostByTestId('workflow-editor-sentence')).not.toBeNull();
        // Steps stays mounted but hidden, so its composers keep their caret.
        expect(screen.findHostByTestId('workflow-editor-steps-presentation')?.props.accessibilityElementsHidden).toBe(true);
        const name = screen.findHostByTestId('workflow-editor-name')!;
        await act(async () => invokeTestInstanceHandler(name, 'onChangeText', 'Renamed'));
        await flushHookEffects();
        expect(screen.findHostByTestId('workflow-editor-sentence')).not.toBeNull();
        await screen.unmount();
    });

    it('selects the first step when it opens with nothing selected, so its card is the live selected row', async () => {
        const harness = await loadHarness();
        const selections: (string | null)[] = [];
        const screen = await renderScreen(<Controlled harness={harness} initial={twoStepDraft(harness)} onSelect={(id) => selections.push(id)} />);
        await flushHookEffects();
        // Opening the view selects the step it shows, in the editor's one selection (Steps and Flow see it too).
        expect(selections).toEqual(['analyze']);
        await screen.unmount();
    });

    it('reads the Notify delivery default on its card while Send to is unbound, and the chip names the step alike either way (FIN-DESIGN-ACCEPT-10 P7)', async () => {
        const harness = await loadHarness();
        const base = buildDraft(harness);
        const notice = { kind: 'action', id: 'notify', actionId: 'notifications.notify_me',
            input: { message: { kind: 'literal', value: 'Tests finished' } } } as const;
        const renderNotice = async (block: WorkflowEditorDraft['blocks'][number]) => {
            const screen = await renderScreen(<Controlled harness={harness} initial={{ ...base, blocks: [block] }} />);
            await flushHookEffects();
            const chip = screen.findHostByTestId('workflow-editor-sentence-step:notify');
            const card = screen.findHostByTestId('workflow-editor-sentence-selection');
            const destination = card?.findAll((node) => node.props.testID === 'workflow-editor-action-notify-field-channels')[0];
            const destinationCopy = destination?.findAll((node) => typeof node.props.children === 'string')
                .map((node) => node.props.children);
            const sentenceCopy = chip?.props.accessibilityLabel;
            expect(sentenceCopy).toContain('workflows.triggers.then.notifyMe');
            expect(destination).toBeDefined();
            await screen.unmount();
            return { destinationCopy, sentenceCopy };
        };
        const unbound = await renderNotice(notice);
        expect(unbound.destinationCopy).toContain('Your delivery default');
        // One rule for the chip: it names the step, never the destination, chosen or default.
        expect(unbound.sentenceCopy).not.toContain('Your delivery default');
        const bound = await renderNotice({ ...notice, input: {
            ...notice.input, channels: { kind: 'literal', value: ['desktop'] },
        } });
        expect(bound.destinationCopy).not.toContain('Your delivery default');
        expect(bound.sentenceCopy).toBe(unbound.sentenceCopy);
    });

    it('uses the step Agent for its Sentence chip', async () => {
        const harness = await loadHarness();
        const initial = twoStepDraft(harness);
        const codex = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
        const draft: WorkflowEditorDraft = { ...initial, defaults: { ...initial.defaults, agentTarget: AGENT_TARGET },
            blocks: initial.blocks.map(block => block.kind === 'step' && block.id === 'fix'
                ? { ...block, execution: { agentTarget: codex } } : block) };
        const screen = await renderScreen(<Controlled harness={harness} initial={draft} />);
        const { AgentCatalogIdentityIcon } = await import('@/agents/presentation/AgentCatalogIdentityIcon');
        const readChipAgent = (id: string) => {
            const chip = screen.findHostByTestId(`workflow-editor-sentence-step:${id}`)!;
            return chip.findAllByType(AgentCatalogIdentityIcon)[0]?.props.entry.identity;
        };
        expect(readChipAgent('analyze')).toEqual(AGENT_TARGET.identity);
        expect(readChipAgent('fix')).toEqual(codex.identity);
        await screen.unmount();
    });

    it('selects a step from its chip, shares the selection with Steps and shows only that step\'s card', async () => {
        const harness = await loadHarness();
        const selections: (string | null)[] = [];
        const screen = await renderScreen(<Controlled harness={harness} initial={twoStepDraft(harness)} onSelect={(id) => selections.push(id)} />);
        await flushHookEffects();
        const cardSteps = () => screen.findHostByTestId('workflow-editor-sentence-selection')!
            .findAll((node) => typeof node.props.testID === 'string' && /^workflow-editor-step-(analyze|fix)$/.test(node.props.testID))
            .map((node) => node.props.testID as string);
        // The first step is shown on open.
        expect(new Set(cardSteps())).toEqual(new Set(['workflow-editor-step-analyze']));
        await screen.pressByTestIdAsync('workflow-editor-sentence-step:fix');
        await flushHookEffects();
        expect(selections.at(-1)).toBe('fix');
        expect(new Set(cardSteps())).toEqual(new Set(['workflow-editor-step-fix']));
        expect(screen.findHostByTestId('workflow-editor-sentence-step:fix')?.props.accessibilityState?.selected).toBe(true);
        await screen.unmount();
    });

    it('keeps a selected container shown while its nested step is selected', async () => {
        const harness = await loadHarness();
        const base = buildDraft(harness);
        const initial = { ...base, blocks: [...base.blocks, {
            kind: 'loop' as const, id: 'repeat', repetition: { kind: 'count' as const, count: { kind: 'literal' as const, value: 2 } },
            body: [{ kind: 'step' as const, id: 'inside', document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } }],
        }] };
        const selections: (string | null)[] = [];
        const screen = await renderScreen(<Controlled harness={harness} initial={initial} onSelect={(id) => selections.push(id)} />);
        await flushHookEffects();
        await screen.pressByTestIdAsync('workflow-editor-sentence-step:repeat');
        await flushHookEffects();
        const region = () => screen.findHostByTestId('workflow-editor-sentence-selection')!;
        const nestedHeading = region().findAll(node => node.props.testID === 'workflow-editor-step-inside-label'
            && typeof node.props.onPress === 'function').at(-1)!;
        expect(nestedHeading).toBeDefined();
        await act(async () => invokeTestInstanceHandler(nestedHeading, 'onPress'));
        await flushHookEffects();
        expect(selections.at(-1)).toBe('inside');
        expect(region().findAll(node => node.props.testID === 'workflow-editor-repeat-block').length).toBeGreaterThan(0);
        expect(region().findAll(node => node.props.testID === 'workflow-editor-step-inside').length).toBeGreaterThan(0);
        expect(screen.findHostByTestId('workflow-editor-sentence-step:repeat')?.props.accessibilityState?.selected).toBe(true);
        await screen.unmount();
    });

    it('reads an If with both branches and returns to the selected step in its If card', async () => {
        const harness = await loadHarness();
        const base = buildDraft(harness);
        const step = (id: string, name: string) => ({ kind: 'step' as const, id, name,
            document: { text: name, references: [], attachments: [] }, input: [], result: { kind: 'text' as const } });
        const initial = { ...base, blocks: [{
            kind: 'if' as const, id: 'gate', when: { kind: 'exists' as const, value: { kind: 'input' as const, name: 'goal' } },
            then: [step('ask', 'Ask me first'), step('deep', 'Review deeply')], otherwise: [step('quick', 'Review quickly')],
        }, ...base.blocks] };
        const selections: (string | null)[] = [];
        const screen = await renderScreen(<Controlled harness={harness} initial={initial} onSelect={(id) => selections.push(id)} />);
        await flushHookEffects();
        for (const id of ['ask', 'deep', 'quick', 'analyze']) {
            expect(screen.findHostByTestId(`workflow-editor-sentence-step:${id}`)).not.toBeNull();
        }
        expect(screen.findHostByTestId('workflow-editor-sentence-step:gate')).toBeNull();
        // The If is shown first, its condition chip marked as the open card.
        expect(screen.findHostByTestId('workflow-editor-sentence-if:gate')?.props.accessibilityState?.selected).toBe(true);
        await screen.pressByTestIdAsync('workflow-editor-sentence-step:quick');
        await flushHookEffects();
        expect(selections.at(-1)).toBe('quick');
        await screen.pressByTestIdAsync('workflow-editor-step-io-close');
        expect(screen.findHostByTestId('workflow-editor-sentence-step:quick')?.props.accessibilityState?.selected).toBe(true);
        expect(screen.findHostByTestId('workflow-editor-sentence-if:gate')?.props.accessibilityState?.selected).toBe(false);
        const region = screen.findHostByTestId('workflow-editor-sentence-selection')!;
        expect(region.findAll(node => node.props.testID === 'workflow-editor-step-quick').length).toBeGreaterThan(0);
        await screen.pressByTestIdAsync('workflow-editor-sentence-if:gate');
        await flushHookEffects();
        expect(selections.at(-1)).toBe('gate');
        await screen.unmount();
    });

    it('keeps Step options attached to a live card after leaving Sentence', async () => {
        const harness = await loadHarness();
        const { WorkflowStepIoOverlay } = await import('../editor/stepIo/WorkflowStepIoOverlay');
        const screen = await renderScreen(<Controlled harness={harness} initial={buildDraft(harness)} view="steps" />);
        await flushHookEffects();
        await selectColumnTab('main', 'sentence');
        await flushHookEffects();
        await screen.pressByTestIdAsync('workflow-editor-sentence-step:analyze');
        await flushHookEffects();
        await selectColumnTab('main', 'steps');
        await flushHookEffects();
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        const anchor = screen.findAllByType(WorkflowStepIoOverlay)[0]?.props.anchorRef.current;
        // A retired Sentence card must not clear the retained Steps card's platform ref.
        expect(anchor).not.toBeNull();
        expect(anchor?.measureInWindow).toBeTypeOf('function');
        await screen.unmount();
    });

    it('adds another step through the Steps view\'s own Add, then selects it', async () => {
        const harness = await loadHarness();
        let current: WorkflowEditorDraft | null = null;
        const selections: (string | null)[] = [];
        const screen = await renderScreen(<Controlled harness={harness} initial={buildDraft(harness)}
            onDraft={(draft) => { current = draft; }} onSelect={(id) => selections.push(id)} />);
        await flushHookEffects();
        await screen.pressByTestIdAsync('workflow-editor-sentence-add-step');
        const row = await vi.waitFor(() => {
            const match = screen.findAll((node) => typeof node.props.testID === 'string'
                && node.props.testID.endsWith(':option:workflow-editor-sentence-add-step-menu-step') && typeof node.props.onPress === 'function').at(-1);
            if (!match) throw new Error('No Add step option');
            return match;
        });
        await screen.pressByTestIdAsync(row.props.testID);
        await settle();
        const added = current!.blocks.at(-1)!;
        expect(current!.blocks).toHaveLength(2);
        expect(added.kind).toBe('step');
        expect(selections.at(-1)).toBe(added.id);
        expect(screen.findHostByTestId(`workflow-editor-sentence-step:${added.id}`)).not.toBeNull();
        await screen.unmount();
    });

    it('shows the Result chosen in Sentence the first time List opens', async () => {
        const harness = await loadHarness();
        let current: WorkflowEditorDraft | null = null;
        const screen = await renderScreen(<Controlled harness={harness} initial={buildDraft(harness)} onDraft={(draft) => { current = draft; }} />);
        await flushHookEffects();
        await screen.pressByTestIdAsync('workflow-editor-sentence-result-final-output-trigger');
        await settle();
        await screen.pressByTestIdAsync('workflow-editor-sentence-result-final-output-option-analyze');
        await settle();
        expect(current!.finalOutput).toEqual({ kind: 'result', producer: { blockId: 'analyze', scope: { kind: 'current' } }, path: [] });
        const sentenceLabel = screen.findHostByTestId('workflow-editor-sentence-result-final-output-trigger')?.props.accessibilityLabel;
        await selectColumnTab('main', 'steps');
        await flushHookEffects();
        const footLabel = screen.findHostByTestId('workflow-editor-result-final-output-trigger')?.props.accessibilityLabel;
        expect(sentenceLabel).toBe(footLabel);
        await screen.unmount();
    });

    it('selecting another step re-renders the card, never the placement or Result chips', async () => {
        const harness = await loadHarness();
        editorCosts.views.clear();
        const screen = await renderScreen(<Controlled harness={harness} initial={twoStepDraft(harness)} />);
        await flushHookEffects();
        for (const counter of editorCosts.views.values()) counter.reset();
        await screen.pressByTestIdAsync('workflow-editor-sentence-step:fix');
        await flushHookEffects();
        const renders = (pattern: RegExp) => [...editorCosts.views].filter(([id]) => pattern.test(id))
            .reduce((sum, [, counter]) => sum + counter.read().renders, 0);
        const measurement = {
            placementChips: renders(/^agent-input-(machine|path)-chip$|^workflow-editor-sentence-(machine|folder)$/),
            resultEditor: renders(/^workflow-editor-sentence-result-final-output-editor$/),
            card: renders(/^workflow-editor-step-fix$/),
        };
        console.info('WF-SENTENCE select-step cost', measurement);
        expect(measurement.card).toBeGreaterThan(0);
        expect(measurement.placementChips).toBe(0);
        expect(measurement.resultEditor).toBe(0);
        await screen.unmount();
    });

    it('W4-06: does not re-fire onValidationChange when keystrokes keep validation state and issues identical, and fires when validity transitions', async () => {
        const harness = await loadHarness();
        const emptyDraft = harness.setWorkflowDefaultField(
            harness.createWorkflowEditorDraft({
                draftId: 'validation-pub',
                name: 'Check',
                blocks: [{
                    kind: 'step', id: 'analyze',
                    document: { text: '', references: [], attachments: [] },
                    input: [], result: { kind: 'text' },
                }] as never,
            }),
            'agentTarget',
            AGENT_TARGET,
        );
        const onValidationChange = vi.fn();
        function ControlledValidation(props: Readonly<{ draft: WorkflowEditorDraft }>) {
            return React.createElement(harness.WorkflowEditorBody, {
                draft: props.draft,
                onChange: () => {},
                machineName: 'Mac Studio',
                composerScope: MACHINE_COMPOSER_SCOPE,
                selectedBlockId: 'analyze',
                onSelectBlock: () => {},
                onCustomizeBlock: () => {},
                view: 'steps',
                onChangeView: () => {},
                onValidationChange: (validation) => onValidationChange(validation),
                saveStatus: { kind: 'unsaved' },
                projectTarget: { machineId: 'machine-1', directory: '/Users/me/project' },
            });
        }
        const screen = await renderScreen(<ControlledValidation draft={emptyDraft} />);
        await flushHookEffects();
        expect(onValidationChange).toHaveBeenCalledTimes(1);
        expect(onValidationChange.mock.lastCall?.[0]).toMatchObject({ valid: false });

        const withText = (text: string): WorkflowEditorDraft => {
            const first = emptyDraft.blocks[0]!;
            if (first.kind !== 'step') throw new Error('Expected step');
            return { ...emptyDraft, blocks: [{ ...first, document: { ...first.document, text } }] };
        };

        // Transitioning invalid -> valid fires onValidationChange once.
        await screen.update(<ControlledValidation draft={withText('a')} />);
        await flushHookEffects();
        expect(onValidationChange).toHaveBeenCalledTimes(2);
        expect(onValidationChange.mock.lastCall?.[0]).toMatchObject({ valid: true, issues: [] });

        // Subsequent keystrokes keeping valid: true & issues: [] do NOT re-fire onValidationChange.
        for (const text of ['ab', 'abc', 'abcd', 'abcde', 'abcdef']) {
            await screen.update(<ControlledValidation draft={withText(text)} />);
            await flushHookEffects();
        }
        expect(onValidationChange).toHaveBeenCalledTimes(2);
        await screen.unmount();
    });
});

describe('Step I/O overlay (Plan D UD4)', () => {
    it.each([
        { count: 2, width: 1440 }, { count: 20, width: 1440 },
        { count: 2, width: 390 }, { count: 20, width: 390 },
    ])('suspends List row work while typing on the Canvas with $count steps at $width px', async ({ count, width }) => {
        viewport.window = { width, height: 900 };
        paneState.detailsAvailable = width > 390;
        const harness = await loadHarness();
        const home = await serveActionHomes({
            homes: [{ key: 'canvas', serverUrl: `https://workflow-hidden-list-${count}-${width}.test`, accountId: 'canvas-account' }],
            route: request => createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined,
        });
        bindingBoundaries.push(() => home.dispose());
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const rowPresentation = await import('../editor/workflowActionRowPresentation');
        const authoring = await import('@/sync/domains/workflows/workflowAuthoring');
        const { WorkflowBlockHeading } = await import('../editor/WorkflowBlockHeading');
        const { WorkflowStepPrompt } = await import('../editor/WorkflowStepEditor');
        const prompt = 'Analyze the repository';
        const draft = buildDraft(harness, { text: prompt });
        const selectedId = 'analyze';
        const store = harness.createWorkflowEditorReadable<WorkflowEditorDraft>({
            ...draft,
            blocks: [draft.blocks[0]!, ...Array.from({ length: count - 1 }, (_, index) => ({
                ...draft.blocks[0]!, id: `another-${index}`,
            }))],
        });
        let selected: string | null = null;
        let bound = false;
        function Editor() {
            const { binding } = useServerCredentialAccountScopeBinding(home.homes.canvas!.id);
            bound = Boolean(binding);
            const [selectedBlockId, selectBlock] = React.useState<string | null>(null);
            const [view, setView] = React.useState<React.ComponentProps<typeof harness.StoreWorkflowEditorBody>['view']>('steps');
            selected = selectedBlockId;
            return <harness.StoreWorkflowEditorBody accountLifetime={binding} draftStore={store} onChange={store.set} machineName="Mac Studio"
                composerScope={MACHINE_COMPOSER_SCOPE} selectedBlockId={selectedBlockId} onSelectBlock={selectBlock}
                onCustomizeBlock={() => {}} view={view} onChangeView={setView} onSave={() => {}} saveStatus={{ kind: 'unsaved' }} />;
        }

        // This projection visits every unselected step in the List, including on phone.
        // Count only this consumer. The actual row projection still executes.
        const visits = vi.spyOn(rowPresentation, 'projectWorkflowStepRowPresentation');
        const reports = vi.spyOn(authoring, 'listWorkflowFinalOutputOptions');
        const screen = await renderScreen(<Editor />);
        try {
            await vi.waitFor(() => expect(bound).toBe(true));
            expect(visits.mock.calls.length).toBeGreaterThanOrEqual(count - 1);
            await screen.pressByTestIdAsync('workflow-editor-view:flow');
            await screen.pressByTestIdAsync('workflow-editor-flow-node-analyze');
            if (screen.findByTestId('workflow-editor-step-io-tabs:step') &&
                !screen.findByTestId('workflow-editor-step-io-step-prompt')) {
                await screen.pressByTestIdAsync('workflow-editor-step-io-tabs:step');
            }
            await flushHookEffects();
            const steps = () => screen.findByTestId('workflow-editor-steps-presentation');
            expect(steps()?.props.accessibilityElementsHidden).toBe(true);
            expect(selected).toBe(selectedId);
            const stepInput = () => screen.findHostByTestId('workflow-editor-step-io-step-prompt')!.findAll(node =>
                node.props.testID === 'new-session-composer-input' && typeof node.props.onComposerChange === 'function').at(-1)!;
            visits.mockClear();
            reports.mockClear();
            const suffix = ' now';
            for (let index = 1; index <= suffix.length; index += 1) {
                const text = prompt + suffix.slice(0, index);
                await act(async () => stepInput().props.onComposerChange({ nativeEvent: {
                    text, selection: { start: text.length, end: text.length }, eventCount: index, references: [],
                } }));
                expect(harness.findWorkflowBlock(store.get(), selectedId)).toMatchObject({ document: { text } });
            }
            const hiddenVisits = visits.mock.calls.length;
            console.info(`Canvas typing at ${width}px, ${count} steps: ${hiddenVisits} hidden List row projections over ${suffix.length} edits`);
            expect(hiddenVisits).toBe(0);
            expect(reports).toHaveBeenCalledTimes(width === 390 ? 0 : suffix.length);
            await screen.pressByTestIdAsync('workflow-editor-step-io-close');
            reports.mockClear();
            await screen.pressByTestIdAsync('workflow-editor-view:steps');
            expect(steps()?.props.accessibilityElementsHidden).toBeUndefined();
            expect(reports).toHaveBeenCalledWith(store.get());
            await screen.pressByTestIdAsync('workflow-editor-result-final-output-trigger');
            await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-result-final-output-option-analyze')).not.toBeNull());
            expect(selected).toBe(selectedId);
            if (width === 390) {
                await screen.pressByTestIdAsync('workflow-editor-step-analyze-open');
                const field = screen.findAllByType(WorkflowStepPrompt)
                    .find(node => node.props.testID === 'workflow-editor-step-io-step-prompt');
                expect(field?.props.step.document.text).toBe(prompt + suffix);
            } else {
                const heading = screen.findAllByType(WorkflowBlockHeading).find(node => node.props.testID === 'workflow-editor-step-analyze-label');
                expect(heading?.props.selected).toBe(true);
                const field = screen.findAllByType(WorkflowStepPrompt)
                    .find(node => node.props.testID === 'workflow-editor-step-analyze-prompt');
                expect(field?.props.step.document.text).toBe(prompt + suffix);
            }
        } finally {
            visits.mockRestore();
            reports.mockRestore();
            await screen.unmount();
        }
    });

    it('keeps the Step I/O side panes still while typing a prompt, and the Canvas above follows once per change', async () => {
        const harness = await loadHarness();
        const { buildWorkflowResultFieldsContract } = await import('@happier-dev/protocol/workflows/workflowResultFieldsV1');
        const flow = await import('../flow/workflowFlowProjection');
        const values = await import('../editor/workflowConditionValueOptions');
        const result = (name: string) => buildWorkflowResultFieldsContract([{ name, type: 'text', required: true }]);
        const prompt = 'Analyze the repository.\nFocus on the build';
        const draft = buildDraft(harness, { text: prompt });
        const store = harness.createWorkflowEditorReadable<WorkflowEditorDraft>({
            ...draft,
            blocks: [
                ...Array.from({ length: 3 }, (_, index) => ({
                    kind: 'step' as const, id: `collect-${index}`, name: `Collect report ${index + 1}`,
                    document: { text: 'Collect the latest report', references: [], attachments: [] },
                    input: [], result: result(`report${index + 1}`),
                })),
                ...draft.blocks,
                ...Array.from({ length: 4 }, (_, index) => ({
                    kind: 'wait' as const, id: `review-${index}`,
                    document: { text: 'Review the analysis before publishing', references: [], attachments: [] },
                })),
            ],
        });
        const onValidationChange = vi.fn<NonNullable<React.ComponentProps<typeof harness.StoreWorkflowEditorBody>['onValidationChange']>>();
        function Editor() {
            const [selected, select] = React.useState<string | null>(null);
            return <harness.StoreWorkflowEditorBody draftStore={store} onChange={store.set} machineName="Mac Studio"
                composerScope={MACHINE_COMPOSER_SCOPE} selectedBlockId={selected} onSelectBlock={select}
                onCustomizeBlock={select} view="flow" onChangeView={() => {}} onRunNow={() => {}}
                onValidationChange={onValidationChange} />;
        }

        // Count real projection work alongside commits recorded at the native View boundary.
        const canvasProjection = vi.spyOn(flow, 'projectWorkflowFlow');
        const inputProjection = vi.spyOn(values, 'listWorkflowConditionValueOptions');
        try {
            editorCosts.views.clear();
            const screen = await renderScreen(<Editor />);
            const canvasCard = 'workflow-editor-flow-node-analyze';
            const zoom = () => screen.findByTestId('workflow-editor-flow-zoom')?.props.accessibilityLabel;
            const initialZoom = zoom();
            await screen.pressByTestIdAsync('workflow-editor-flow-zoom-in');
            const zoomed = zoom();
            expect(zoomed).not.toEqual(initialZoom);
            await screen.pressByTestIdAsync(canvasCard);
            await flushHookEffects();
            const inputPane = 'workflow-editor-step-io-input';
            const outputPane = 'workflow-editor-step-io-output';
            const canvas = editorCosts.views.get('workflow-editor-flow-canvas-surface');
            const input = editorCosts.views.get(inputPane);
            const output = editorCosts.views.get(outputPane);
            if (!canvas || !input || !output) throw new Error('Expected the Canvas and both Step I/O side panes');
            const option = (field: string) => screen.findAll(node => typeof node.props.testID === 'string'
                && node.props.testID.startsWith(`${inputPane}-option-`) && node.props.testID.includes(`"${field}"`)).length > 0;
            // The prompt edit contains no mention query, so suggestion lookups do not project inputs.
            const countInputProjections = () => inputProjection.mock.calls.filter(([, consumer]) =>
                consumer === 'analyze').length;
            // The nearest earlier step is the source that stands open.
            expect(option('report3')).toBe(true);
            expect(canvasProjection.mock.calls.length).toBeGreaterThan(0);
            expect(countInputProjections()).toBeGreaterThan(0);
            for (const counter of [canvas, input, output]) counter.reset();
            canvasProjection.mockClear();
            inputProjection.mockClear();

            const stepPrompt = () => screen.findHostByTestId('workflow-editor-step-io-step-prompt')!.findAll(node =>
                node.props.testID === 'new-session-composer-input' && typeof node.props.onComposerChange === 'function').at(-1)!;
            const typed = ' and tests';
            for (let index = 1; index <= typed.length; index += 1) {
                const text = prompt + typed.slice(0, index);
                await act(async () => stepPrompt().props.onComposerChange({ nativeEvent: {
                    text, selection: { start: text.length, end: text.length }, eventCount: index, references: [],
                } }));
                expect(harness.findWorkflowBlock(store.get(), 'analyze')).toMatchObject({ document: { text } });
            }
            await flushHookEffects();
            const typingCosts = {
                canvasProjections: canvasProjection.mock.calls.length, canvasCommits: canvas.read().commits,
                inputProjections: countInputProjections(), inputCommits: input.read().commits, outputCommits: output.read().commits,
            };
            const readValidation = onValidationChange.mock.lastCall?.[1];
            expect(readValidation?.().normalizedDefinition?.blocks.find(block => block.id === 'analyze'))
                .toMatchObject({ document: { text: prompt + typed } });

            // Writing the reply after a prompt edit keeps the native prompt in the same draft.
            await screen.pressByTestIdAsync('workflow-editor-step-io-centre-tabs:settings');
            await screen.pressByTestIdAsync('workflow-editor-inspector-replies');
            expect(screen.findByTestId('workflow-editor-step-io-output-result-kind:fields')).not.toBeNull();
            await screen.pressByTestIdAsync('workflow-editor-step-io-output-result-kind:fields');
            expect(harness.findWorkflowBlock(store.get(), 'analyze')).toMatchObject({
                document: { text: prompt + typed },
                result: result('field'),
            });

            // Genuine draft changes still reach the panes and the Canvas.
            await act(async () => {
                const upstream = harness.updateWorkflowBlock(store.get(), 'collect-2', block =>
                    block.kind === 'step' ? { ...block, result: result('publishedReport') } : block);
                store.set(harness.updateWorkflowBlock(upstream, 'analyze', block =>
                    block.kind === 'step' ? { ...block, name: 'Check the release', result: result('verdict') } : block));
            });
            expect(option('report3')).toBe(false);
            expect(option('publishedReport')).toBe(true);
            expect(screen.findByTestId('workflow-editor-step-io-output-result-field-verdict-header')).not.toBeNull();
            await screen.pressByTestIdAsync('workflow-editor-step-io-close');
            expect(screen.findHostByTestId(canvasCard)?.props.accessibilityLabel).toContain('Check the release');
            expect(zoom()).toEqual(zoomed);
            await screen.unmount();

            expect(typingCosts).toMatchObject({ inputProjections: 0, inputCommits: 0, outputCommits: 0 });
            // The Canvas stays in view above the pane, so it reads each change, and never more than that.
            expect(typingCosts.canvasProjections).toBeLessThanOrEqual(typed.length);
            expect(typingCosts.canvasCommits).toBeLessThanOrEqual(typed.length);
        } finally {
            canvasProjection.mockRestore();
            inputProjection.mockRestore();
        }
    });

    it('starts a phone with the steps: a missing Where stays open and every other setting folds to one line', async () => {
        viewport.window = { width: 390, height: 844 };
        paneState.detailsAvailable = false;
        const harness = await loadHarness();
        const draft = { ...buildDraft(harness), inputs: [{ name: 'goal', valueType: 'string' as const, required: true }] };
        const props = { draft, inspectorGroupDisclosure: new Map(), onChangeInspectorGroup: () => {}, onRunNow: () => {}, currentWorkflowRef: null,
            triggersSection: <></>, triggersSummary: 'Every night', onChangeProjectTarget: () => {}, projectMachines: [] };
        const missing = await renderBody(harness, { ...props, projectTarget: null });
        expect(missing.findByTestId('workflow-editor-when-body')).toBeNull();
        expect(missing.findByTestId('workflow-editor-how-where-where')).not.toBeNull();
        expect(missing.findByTestId('workflow-editor-how-where-each-step')).toBeNull();
        // The folded line says what is set in there.
        expect(String(missing.findByTestId('workflow-editor-how-where-rest-summary')?.props.children)).toContain('workflows.canvas.inputs 1');
        await missing.unmount();
        // With Where chosen a new workflow's card rests closed too, and its sentence keeps the trace.
        const chosen = await renderBody(harness, { ...props, projectTarget: { machineId: 'machine-1', directory: '/work' } });
        expect(chosen.findByTestId('workflow-editor-how-where-where')).toBeNull();
        expect(String(chosen.findByTestId('workflow-editor-how-where-summary')?.props.children)).toContain('workflows.canvas.inputs 1');
        await chosen.unmount();
        // What a suite was told not to do is said on the closed line of its steps' editor.
        const suite = await renderBody(harness, { ...props, draft: { ...draft, purpose: 'suite' as const, automaticLocatorRepair: false }, projectTarget: null });
        expect(suite.findByTestId('workflow-editor-suite-repairs')).not.toBeNull();
        const editSteps = suite.findAll((node) => Array.isArray(node.props?.actions)).flatMap((node) => node.props.actions as { id: string; onSelect: () => void }[])
            .find((action) => action.id === 'edit-steps')!;
        await act(async () => { editSteps.onSelect(); });
        expect(String(suite.findByTestId('workflow-editor-how-where-rest-summary')?.props.children)).toContain('workflowSuites.settings.repair: common.off');
        await suite.unmount();
        // The person's own choice still wins: the folded settings open in place.
        const open = await renderBody(harness, { ...props, projectTarget: null, inspectorGroupDisclosure: new Map([['card:howWhere', true]]) });
        expect(open.findByTestId('workflow-editor-how-where-each-step')).not.toBeNull();
        await open.unmount();
        viewport.window = { width: 1440, height: 1000 };
        paneState.detailsAvailable = true;
        const wide = await renderBody(harness, { ...props, projectTarget: null });
        expect(wide.findByTestId('workflow-editor-how-where-each-step')).not.toBeNull();
        expect(wide.findByTestId('workflow-editor-how-where-rest')).toBeNull();
        await wide.unmount();
    });

    it('says on the suite page who looks for repairs, and has one place to choose it', async () => {
        viewport.window = { width: 1440, height: 1000 };
        const harness = await loadHarness();
        const codex = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        const draft = { ...buildDraft(harness), purpose: 'suite' as const };
        const props = { onRunNow: () => {}, currentWorkflowRef: null, onChangeProjectTarget: () => {}, projectMachines: [], projectTarget: null };
        const tests = [{ kind: 'workflow' as const, id: 'sign-in', workflowRef: 'builtin:keep-going', input: {} }];
        const open = async (changes: Partial<typeof draft>) => {
            const screen = await renderBody(harness, { ...props, draft: { ...draft, ...changes } });
            const said = String(screen.findHostByTestId('workflow-editor-suite-repairs')?.props.accessibilityLabel);
            await screen.pressByTestIdAsync('workflow-editor-suite-repairs');
            const places = ['header-engine-agentTarget', 'more-settings-locator-repair-agent-agentTarget']
                .map((place) => screen.findByTestId(`workflow-editor-settings-drawer-${place}`) !== null);
            await screen.unmount();
            return { said, places };
        };
        const unchosen = await open({ blocks: tests, defaults: {} });
        expect(unchosen.said).toContain('workflowSuites.settings.repairAgentTest');
        expect(unchosen.places).toEqual([false, true]);
        const chosen = await open({ blocks: tests, defaults: { agentTarget: codex } });
        expect(chosen.said).toContain('common.on');
        expect(chosen.said).not.toContain('repairAgentTest');
        // A step of its own that already has its Agent: the suite's choice still stands at "Who runs it".
        const stepped = await open({ blocks: [...draft.blocks.map((block) => block.kind === 'step' ? { ...block, execution: { agentTarget: codex } } : block), ...tests], defaults: {} });
        expect(stepped.places).toEqual([true, false]);
        const off = await open({ blocks: tests, defaults: {}, automaticLocatorRepair: false });
        expect(off.said).not.toContain('repairAgent');
        expect(off.places).toEqual([false, false]);
    });

    it('shows a phone one page with one level of tabs, Input | Step | Settings | Output', async () => {
        viewport.window = { width: 390, height: 844 };
        paneState.detailsAvailable = false;
        const harness = await loadHarness();
        const screen = await renderBody(harness);
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-open');
        const tabs = screen.findAll((node) => node.props?.testIDPrefix === 'workflow-editor-step-io-tabs' && Array.isArray(node.props?.tabs))[0];
        expect((tabs?.props.tabs as ReadonlyArray<{ id: string }>).map((tab) => tab.id)).toEqual(['input', 'step', 'settings', 'output']);
        expect(screen.findByTestId('workflow-editor-step-io-output')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-io-tabs:output');
        expect(screen.findByTestId('workflow-editor-step-io-output')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-inspector-options')).toBeNull();
        // One pane at a time on a phone: no Expand there.
        expect(screen.findByTestId('workflow-editor-step-io-expand')).toBeNull();
    });

    it('lets a phone step page own its Back line: the route header steps aside while it is open', async () => {
        viewport.window = { width: 390, height: 844 };
        viewport.statusBar = 47;
        const { StyleSheet } = await import('react-native');
        paneState.detailsAvailable = false;
        const harness = await loadHarness();
        const screen = await renderBody(harness, { onRunNow: () => {} });
        const headerShown = () => {
            // The navigation test boundary renders a custom host tag.
            const screens = screen.findAll((node) => typeof node.type === 'string' && String(node.type) === 'StackScreen');
            return (screens.at(-1)?.props.options as { headerShown?: boolean } | undefined)?.headerShown;
        };
        expect(headerShown()).not.toBe(false);
        expect(screen.findByTestId('workflow-editor-view:steps')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-view:sentence')).not.toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-open');
        expect(screen.findByTestId('workflow-editor-view:steps')).toBeNull();
        expect(screen.findByTestId('workflow-editor-view:sentence')).toBeNull();
        // One Back line on the page, naming the workflow, beside the step's pager and Test (lab io-agent 390).
        expect(headerShown()).toBe(false);
        // With the route header gone, the Back line itself clears the status bar.
        expect(StyleSheet.flatten(screen.findHostByTestId('workflow-editor-step-io-back-line')?.props.style)).toMatchObject({ marginTop: 47 });
        await screen.pressByTestIdAsync('workflow-editor-step-io-close');
        // The navigator merges options over the ones already set, so the page has to ask for its header again.
        expect(headerShown()).toBe(true);
        expect(screen.findByTestId('workflow-editor-view:steps')).not.toBeNull();
    });

    it('renames the step in its header, writing the draft through the block-name edit', async () => {
        const harness = await loadHarness();
        const changed = vi.fn();
        const screen = await renderBody(harness, { onChange: changed, selectedBlockId: 'analyze' });
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        const field = screen.findAll((node) => node.props?.testID === 'workflow-editor-step-io-name' && typeof node.props?.onChangeText === 'function')[0]!;
        await act(async () => { field.props.onChangeText('Review the diff'); });
        const next = changed.mock.calls.at(-1)?.[0] as WorkflowEditorDraft;
        expect(harness.findWorkflowBlock(next, 'analyze')).toMatchObject({ name: 'Review the diff' });
        // The overlay is the step's only name field.
        expect(screen.findByTestId('workflow-editor-inspector-name')).toBeNull();
    });

    it('keeps Step I/O expanded across step navigation and reopening until restored', async () => {
        const harness = await loadHarness();
        const draft = buildDraft(harness);
        const screen = await renderBody(harness, { selectedBlockId: 'analyze',
            draft: { ...draft, blocks: [...draft.blocks, { ...draft.blocks[0]!, id: 'publish' }] } });
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        const label = () => screen.findAll((node) => node.props?.testID === 'workflow-editor-step-io-expand'
            && typeof node.props?.accessibilityLabel === 'string')[0]?.props.accessibilityLabel;
        expect(label()).toBe('common.expand');
        await screen.pressByTestIdAsync('workflow-editor-step-io-expand');
        expect(label()).toBe('workflows.run.stepIo.restore');
        // Still three columns while expanded.
        expect(screen.findByTestId('workflow-editor-step-io-input-pane')).not.toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-io-next');
        expect(label()).toBe('workflows.run.stepIo.restore');
        await screen.pressByTestIdAsync('workflow-editor-step-io-previous');
        expect(label()).toBe('workflows.run.stepIo.restore');
        await screen.pressByTestIdAsync('workflow-editor-step-io-close');
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        expect(label()).toBe('workflows.run.stepIo.restore');
        await screen.pressByTestIdAsync('workflow-editor-step-io-expand');
        expect(label()).toBe('common.expand');
    });

    it('switches the centre between Step and Settings, inherited Where folded to one summary line', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, { selectedBlockId: 'analyze', inspectorGroupDisclosure: new Map() });
        await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
        // Settings: nothing set on this step for where it runs, so the group is one line saying what it inherits.
        expect(screen.findByTestId('workflow-editor-inspector-group-where')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-inspector-workspace-row')).toBeNull();
        // The line already says these are the workflow's, so its Workspace reads by name, never "same as the workflow" again.
        const whereText = String(screen.findByTestId('workflow-editor-inspector-group-where-summary')?.props.children);
        expect(whereText).toContain('workflows.workspace.projectCheckout');
        expect(whereText).not.toContain('workflows.workspace.sameAsWorkflow');
        expect(screen.findByTestId('workflow-editor-step-io-step-prompt')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-io-centre-tabs:step');
        expect(screen.findByTestId('workflow-editor-step-io-step-prompt')).not.toBeNull();
        expect(screen.findByTestId('workflow-editor-inspector-group-where')).toBeNull();
        await screen.pressByTestIdAsync('workflow-editor-step-io-centre-tabs:settings');
        expect(screen.findByTestId('workflow-editor-inspector-group-where')).not.toBeNull();
    });

    it('renames a Result field in Output, and a later step reading it follows', async () => {
        const harness = await loadHarness();
        const { buildWorkflowResultFieldsContract } = await import('@happier-dev/protocol/workflows/workflowResultFieldsV1');
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        const initial = harness.setWorkflowDefaultField(harness.createWorkflowEditorDraft({
            draftId: 'fields-draft', name: 'Release',
            blocks: [
                { kind: 'step', id: 'analyze', document: { text: 'Check the build', references: [], attachments: [] }, input: [],
                    result: buildWorkflowResultFieldsContract([{ name: 'fixed', type: 'boolean', required: true }]) },
                { kind: 'step', id: 'reopen', document: { text: 'Reopen if needed', references: [], attachments: [] },
                    input: [{ kind: 'result', producer: { blockId: 'analyze', scope: { kind: 'current' } }, path: ['fixed'] }],
                    result: { kind: 'text' } },
            ],
        }), 'agentTarget', AGENT_TARGET);
        let latest: WorkflowEditorDraft = initial;
        function Host(): React.ReactElement {
            const [draft, setDraft] = React.useState(initial);
            return React.createElement(harness.WorkflowEditorBody, { draft, onChange: (next: WorkflowEditorDraft) => { latest = next; setDraft(next); },
                machineName: 'Mac Studio', composerScope: MACHINE_COMPOSER_SCOPE, selectedBlockId: 'analyze', onSelectBlock: () => {},
                onCustomizeBlock: () => {}, view: 'steps', onChangeView: () => {}, inspectorGroupDisclosure: OPEN_SETTINGS_GROUPS } as never);
        }
        try {
            const screen = await renderScreen(<Host />);
            await screen.pressByTestIdAsync('workflow-editor-step-analyze-customize');
            await screen.pressByTestIdAsync('workflow-editor-inspector-replies');
            expect(screen.findByTestId('workflow-editor-step-io-output-result-field-fixed-header')).not.toBeNull();
            await screen.pressByTestIdAsync('workflow-editor-step-io-output-result-field-fixed-header');
            const name = () => screen.findAll((node) => node.props?.testID === 'workflow-editor-step-io-output-result-field-fixed-name'
                && typeof node.props?.onChangeText === 'function')[0]!;
            await act(async () => { name().props.onChangeText('passed'); });
            await act(async () => { name().props.onBlur(); });
            expect(confirm).not.toHaveBeenCalled();
            expect(harness.findWorkflowBlock(latest, 'reopen')).toMatchObject({ input: [{ path: ['passed'] }] });
        } finally {
            confirm.mockRestore();
        }
    });

    it('inserts an earlier step\'s value at the prompt selection from Input as a typed reference, bound once', async () => {
        const harness = await loadHarness();
        const { buildWorkflowResultFieldsContract } = await import('@happier-dev/protocol/workflows/workflowResultFieldsV1');
        const initial = harness.setWorkflowDefaultField(harness.createWorkflowEditorDraft({
            draftId: 'insert-draft', name: 'Release',
            blocks: [
                { kind: 'step', id: 'analyze', document: { text: 'Check the build', references: [], attachments: [] }, input: [],
                    result: buildWorkflowResultFieldsContract([{ name: 'fixed', type: 'boolean', required: true }]) },
                { kind: 'step', id: 'reopen', document: { text: 'Reopen when needed', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            ],
        }), 'agentTarget', AGENT_TARGET);
        let latest: WorkflowEditorDraft = initial;
        function Host(): React.ReactElement {
            const [draft, setDraft] = React.useState(initial);
            return React.createElement(harness.WorkflowEditorBody, { draft, onChange: (next: WorkflowEditorDraft) => { latest = next; setDraft(next); },
                machineName: 'Mac Studio', composerScope: MACHINE_COMPOSER_SCOPE, selectedBlockId: 'reopen', onSelectBlock: () => {},
                onCustomizeBlock: () => {}, view: 'steps', onChangeView: () => {}, inspectorGroupDisclosure: OPEN_SETTINGS_GROUPS } as never);
        }
        const screen = await renderScreen(<Host />);
        await screen.pressByTestIdAsync('workflow-editor-step-reopen-customize');
        await screen.pressByTestIdAsync('workflow-editor-step-io-centre-tabs:step');
        const promptPersistence = composerProps(screen, 'reopen').inputPersistence;
        expect(promptPersistence).toBeDefined();
        await act(async () => { promptPersistence?.onSelectionChangePersist({ start: 7, end: 11 }, 'Reopen when needed'.length); });
        const optionIds = () => [...new Set(screen.findAll((node) => typeof node.props?.testID === 'string'
            && node.props.testID.startsWith('workflow-editor-step-io-input-option-') && typeof node.props?.onPress === 'function')
            .map((node) => node.props.testID as string))];
        // Only what runs before this step: the earlier step's result, never this step's own.
        expect(optionIds().length).toBeGreaterThan(0);
        const fixed = optionIds().find((id) => id.includes('fixed')) ?? optionIds()[0]!;
        await screen.pressByTestIdAsync(fixed);
        const reopen = harness.findWorkflowBlock(latest, 'reopen');
        if (reopen?.kind !== 'step') throw new Error('Expected the reopen step');
        expect(reopen.input).toHaveLength(1);
        expect(reopen.input[0]).toMatchObject({ kind: 'result', producer: { blockId: 'analyze' } });
        expect(reopen.document.references).toHaveLength(1);
        expect(reopen.document.text).toBe(`Reopen ${reopen.document.references[0]!.token} needed`);
        // The same value again reuses its input.
        await screen.pressByTestIdAsync(fixed);
        const again = harness.findWorkflowBlock(latest, 'reopen');
        if (again?.kind !== 'step') throw new Error('Expected the reopen step after inserting another reference');
        expect(again.input).toHaveLength(1);
        expect(again.document.references.map(reference => reference.ref)).toEqual(['workflowInput:0', 'workflowInput:0']);
    });

    it('opens the same report editor from Reports and from Workflow settings', async () => {
        const harness = await loadHarness();
        const { dispatchEscapeToLayerStack } = await import('@/keyboard/escape');
        const onChange = vi.fn();
        const screen = await renderBody(harness, { onSave: () => {}, onChange });
        const settingsEditor = 'workflow-editor-settings-drawer-reports-final-output-trigger';
        const menu = screen.findAll((node) => node.props?.testID === 'workflow-editor-menu' && Array.isArray(node.props?.actions))[0]!;
        const settings = (menu.props.actions as ReadonlyArray<{ id: string; onSelect: () => void }>)
            .find((entry) => entry.id === 'workflow-settings')!;
        await act(async () => { settings.onSelect(); });
        await screen.pressByTestIdAsync('workflow-editor-settings-drawer-tabs:details');
        await screen.pressByTestIdAsync(settingsEditor);
        const settingsOption = 'workflow-editor-settings-drawer-reports-final-output-option-analyze';
        await vi.waitFor(() => expect(screen.findByTestId(settingsOption)).not.toBeNull());
        await screen.pressByTestIdAsync(settingsOption);
        expect(onChange.mock.lastCall?.[0].finalOutput).toEqual({
            kind: 'result', producer: { blockId: 'analyze', scope: { kind: 'current' } }, path: [],
        });
        await act(async () => { dispatchEscapeToLayerStack({ key: 'Escape', preventDefault() {}, stopPropagation() {} }); });
        await vi.waitFor(() => expect(screen.findByTestId(settingsEditor)).toBeNull());
        await screen.pressByTestIdAsync('workflow-editor-result-final-output-trigger');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-editor-result-report-settings')).not.toBeNull());
        await screen.pressByTestIdAsync('workflow-editor-result-report-settings');
        expect(screen.findByTestId(settingsEditor)).not.toBeNull();
    });

    it('opens Workflow settings as a transient drawer from the page menu, closed with Esc', async () => {
        const harness = await loadHarness();
        const { dispatchEscapeToLayerStack } = await import('@/keyboard/escape');
        const screen = await renderBody(harness, { onSave: () => {}, triggersSummary: 'Manual' });
        const companion = () => screen.findByType(AppPaneScopeHost).props.destinationDetails;
        expect(companion()).toBeNull();
        const menu = screen.findAll((node) => node.props?.testID === 'workflow-editor-menu' && Array.isArray(node.props?.actions))[0]!;
        const action = (menu.props.actions as ReadonlyArray<{ id: string; onSelect: () => void }>).find((entry) => entry.id === 'workflow-settings')!;
        await act(async () => { action.onSelect(); });
        expect(companion()?.pane.props.testID).toBe('workflow-editor-settings-pane');
        // Beside the List, settings dock and the steps make room.
        expect(companion()?.overPage).toBeUndefined();
        await screen.pressByTestIdAsync('workflow-editor-settings-drawer-tabs:defaults');
        expect(screen.findByTestId('workflow-editor-settings-drawer-how-where')).not.toBeNull();
        // The panel is the settings page: its sections lie flat on it, with no caret that folds nothing (io-wfset).
        expect(screen.findHostByTestId('workflow-editor-settings-drawer-how-where-toggle')).toBeNull();
        let handled = false;
        await act(async () => { handled = dispatchEscapeToLayerStack({ key: 'Escape', preventDefault: () => {}, stopPropagation: () => {} }); });
        expect(handled).toBe(true);
        // Over a narrower page the drawer floats and closes after its exit motion; docked it closes at once.
        await vi.waitFor(() => expect(companion()).toBeNull());
    });

    it.each(['button', 'library'] as const)('shows why Run now needs a computer in Flow (%s)', async (entryPoint) => {
        const harness = await loadHarness();
        const onRunNow = vi.fn();
        const commandsRef = React.createRef<import('./WorkflowEditorBody').WorkflowEditorCommands | null>();
        const screen = await renderBody(harness, {
            view: 'flow', onSave: () => {}, onRunNow, commandsRef,
            projectTarget: null, projectMachines: [], onChangeProjectTarget: () => {},
        });
        if (entryPoint === 'button') await screen.pressByTestIdAsync('workflow-editor-run-now');
        else await act(async () => { commandsRef.current!.runNow(); });
        expect(screen.findByTestId('workflow-editor-settings-drawer-how-where-where')).not.toBeNull();
        expect(screen.getTextContent()).toContain('workflows.editor.targetRequired');
        expect(onRunNow).not.toHaveBeenCalled();
    });

    const settingsTabShown = (screen: Awaited<ReturnType<typeof renderBody>>, tab: string) => {
        const pane = screen.findHostByTestId(`workflow-editor-settings-drawer-tab-${tab}`);
        return pane !== null && pane.props.accessibilityElementsHidden !== true;
    };

    it('opens Workflow settings at the part the Starts card names, each time it is pressed (C08)', async () => {
        const harness = await loadHarness();
        const revealed: string[] = [];
        // The scroll is the platform's: each mounted View records that it was asked to come into view.
        const screen = await renderBody(harness, { view: 'flow', onSave: () => {}, onRunNow: () => {}, onEditWithAgent: () => {}, triggersSummary: 'Manual' }, {
            createNodeMock: (element) => {
                const testID = (element.props as { testID?: unknown }).testID;
                return element.type !== 'View' || typeof testID !== 'string' || !testID.startsWith('workflow-editor-settings-drawer-') ? null : {
                    addEventListener() {}, removeEventListener() {},
                    getBoundingClientRect: () => ({ left: 100, top: 100, width: 400, height: 40 }),
                    measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(100, 100, 400, 40),
                    scrollIntoView: () => { revealed.push(testID); },
                    measureLayout: () => { revealed.push(testID); },
                };
            },
        });
        const drawer = 'workflow-editor-settings-drawer';
        await screen.pressByTestIdAsync('workflow-editor-flow-starts-inputs');
        expect(settingsTabShown(screen, 'inputs')).toBe(true);
        // Over the Canvas, settings float and the map keeps its layout under them (lab io-wfset).
        expect(screen.findByType(AppPaneScopeHost).props.destinationDetails?.overPage).toBe(true);
        // They take no room from the header, so its actions keep their words.
        expect(screen.findAll((node) => node.props?.testID === 'workflow-editor-edit-with-agent')[0]?.props.title).toBe('workflows.authoring.edit');
        await screen.pressByTestIdAsync('workflow-editor-flow-starts-roles');
        expect(settingsTabShown(screen, 'roles')).toBe(true);
        expect(settingsTabShown(screen, 'inputs')).toBe(false);
        await screen.pressByTestIdAsync('workflow-editor-flow-starts-defaults');
        expect(revealed.at(-1)).toBe(`${drawer}-how-where-where`);
        const before = revealed.length;
        await screen.pressByTestIdAsync('workflow-editor-flow-starts-defaults');
        expect(revealed).toHaveLength(before + 1);
    });

    it('gives Workflow settings four tabs, each input a card of its own, and keeps what is half typed on a look at another tab', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, {
            onSave: () => {}, triggersSummary: 'Manual', currentWorkflowRef: 'wf-1', description: 'Triage',
            triggerDispatch: { priority: 'normal', maxActiveRuns: null, onChange: () => {} },
            draft: { ...buildDraft(harness), inputs: [{ name: 'release', valueType: 'string', required: false, description: 'The cycle' }] },
        });
        await openWorkflowSettings(screen);
        const drawer = 'workflow-editor-settings-drawer';
        expect(settingsTabShown(screen, 'inputs')).toBe(true);
        for (const field of ['name', 'type-trigger', 'required', 'default', 'description', 'remove']) {
            expect(screen.findByTestId(`${drawer}-input-0-${field}`), field).not.toBeNull();
        }
        expect(screen.findByTestId(`${drawer}-input-0-more`)).toBeNull();

        await screen.pressByTestIdAsync(`${drawer}-tabs:defaults`);
        expect(settingsTabShown(screen, 'inputs')).toBe(false);
        expect(settingsTabShown(screen, 'defaults')).toBe(true);
        await screen.pressByTestIdAsync(`${drawer}-more-settings-toggle`);
        const limit = `${drawer}-more-settings-dispatch-concurrency`;
        await act(async () => screen.changeTextByTestId(limit, '12x'));
        await screen.pressByTestIdAsync(`${drawer}-tabs:details`);
        expect(settingsTabShown(screen, 'details')).toBe(true);
        for (const field of ['details-name', 'details-description', 'reports-final-output-trigger', 'details-last-run']) {
            expect(screen.findByTestId(`${drawer}-${field}`), field).not.toBeNull();
        }
        await screen.pressByTestIdAsync(`${drawer}-tabs:roles`);
        expect(screen.findByTestId(`${drawer}-roles-add-role-trigger`)).not.toBeNull();
        await screen.pressByTestIdAsync(`${drawer}-tabs:defaults`);
        expect(screen.findByTestId(limit)?.props.value).toBe('12x');
    });

    it('opens the input that needs fixing on the Inputs tab of Workflow settings', async () => {
        const harness = await loadHarness();
        const screen = await renderBody(harness, {
            onSave: () => {}, onRunNow: () => {}, triggersSummary: 'Manual', projectTarget: { machineId: 'machine-1', directory: '/work/ledger' },
            draft: { ...buildDraft(harness), inputs: [{ name: 'payload', valueType: 'json', required: false, unresolvedDefaultText: '{"open":' }] },
        });
        await openWorkflowSettings(screen);
        await screen.pressByTestIdAsync('workflow-editor-settings-drawer-tabs:roles');
        await screen.pressByTestIdAsync('workflow-editor-run-now');
        await screen.pressByTestIdAsync('workflow-editor-validity');
        expect(settingsTabShown(screen, 'inputs')).toBe(true);
        expect(screen.findByTestId('workflow-editor-settings-drawer-input-0-default')?.props.value).toBe('{"open":');
    });

    it('opens Workflow settings on a phone as a page that leads back to the workflow', async () => {
        viewport.window = { width: 390, height: 844 };
        paneState.detailsAvailable = false;
        const harness = await loadHarness();
        const screen = await renderBody(harness, { onSave: () => {}, triggersSummary: 'Manual' });
        await openWorkflowSettings(screen);
        const drawer = 'workflow-editor-settings-drawer';
        expect(settingsTabShown(screen, 'inputs')).toBe(true);
        expect(screen.findByTestId(`${drawer}-header.close`)).toBeNull();
        await screen.pressByTestIdAsync(`${drawer}-tabs:details`);
        expect(screen.findByTestId(`${drawer}-details-name`)).not.toBeNull();
        await screen.pressByTestIdAsync(`${drawer}-header.back`);
        expect(screen.findByTestId(`${drawer}-details-name`)).toBeNull();
    });

    it('shows a pinned output in Output with its Unpin, and the last-run note once unpinned', async () => {
        const harness = await loadHarness();
        const { WorkflowStepIoOutputPane } = await import('../editor/stepIo/WorkflowStepIoOutputPane');
        const { useWorkflowRunInvocationHistory } = await import('../run/useWorkflowRunInvocationHistory');
        const { useWorkflowPinnedOutputs } = await import('../editor/WorkflowOutputPinControl');
        const { pinWorkflowOutput, unpinWorkflowOutput } = await import('@/sync/domains/workflows/workflowPinnedOutputs');
        const { createPlainArtifactHomeFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } =
            await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
        const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const { readWorkflowPinnedOutputs } = await import('@/sync/domains/workflows/workflowPinnedOutputs');
        const home = await createPlainArtifactHomeFixture('https://workflow-body-pins.test');
        bindingBoundaries.push(() => home.dispose());
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the mounted Account');
        const scope = lifetime.scope;
        function Publication() {
            const commands = useCurrentUiContextComposedCommands();
            usePublishCurrentUiContext(React.useMemo(() => ({ commands }), [commands]));
            return null;
        }
        const occurrencePath = { blockId: 'analyze', scope: [] };
        const draft = buildDraft(harness);
        function Host(): React.ReactElement {
            const store = harness.useControlledWorkflowEditorDraftStore(draft);
            const pins = useWorkflowPinnedOutputs(scope, 'workflow-pins');
            const history = useWorkflowRunInvocationHistory(null);
            return <WorkflowStepIoOutputPane draftStore={store} blockId="analyze" onChange={() => {}} editable runId={null}
                format="preview" onSelectFormat={() => {}}
                runDefinition={null} runHistory={history} runLifetime={null} occurrencePath={occurrencePath}
                pinScope={{ scope, workflowId: 'workflow-pins' }} pins={pins}
                testIDPrefix="workflow-editor-step-io" />;
        }
        pinWorkflowOutput(scope, 'workflow-pins', { occurrencePath, output: 'Pinned answer' });
        try {
            const screen = await renderMountedCurrentUiContext(<CurrentUiContextCommandsProvider authority={lifetime}>
                <Publication /><Host />
            </CurrentUiContextCommandsProvider>);
            expect(screen.findByTestId('workflow-editor-step-io-output-pinned')).not.toBeNull();
            expect(screen.getTextContent()).toContain('Pinned answer');
            await screen.pressByTestIdAsync('workflow-editor-step-io-output-unpin');
            await vi.waitFor(() => {
                expect(readWorkflowPinnedOutputs(scope, 'workflow-pins')).toEqual([]);
                expect(screen.findByTestId('workflow-editor-step-io-output-pinned')).toBeNull();
            });
            expect(screen.getTextContent()).not.toContain('Pinned answer');
            expect(screen.findByTestId('workflow-editor-step-io-output-empty')).not.toBeNull();
            await screen.unmount();
        } finally {
            unpinWorkflowOutput(scope, 'workflow-pins', occurrencePath);
        }
    });
});
