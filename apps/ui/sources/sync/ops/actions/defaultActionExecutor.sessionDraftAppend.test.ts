import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaStageItem } from '@/components/ui/media/stage/mediaStageItems';
import { createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { buildUiActionDispatchRequestV1 } from '@happier-dev/protocol/actions/clientDispatchV1';
import { BrowserContextMessagePayloadV1Schema } from '@happier-dev/protocol/browser/context/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createActionExecutor} from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionFixture } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { SessionDraftMutateRequestV2Schema, SessionDraftMutateResponseV2Schema, type SessionDraftRecordV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { createWorkspaceState, reduceWorkspaceState, type WorkspaceAction } from '@/components/appShell/workspace/workspaceState';
import type { AppWindowRecord } from '@/desktop/window/appWindowBoot';

const native = vi.hoisted(() => ({ label: 'main',
    listeners: new Map<string, Set<(payload: unknown) => void>>(),
    listenerWindows: new WeakMap<(payload: unknown) => void, string>(),
    forwarded: [] as Array<Record<string, unknown>>,
    beforeForward: undefined as (() => void) | undefined,
    holdResultListener: undefined as Promise<void> | undefined,
    records: [] as AppWindowRecord[],
    invokeSecureStorage: undefined as ((command: string, args?: Readonly<Record<string, unknown>>) => Promise<unknown>) | undefined,
}));

// Human approval presentation is an external interaction; unexpected questions are declined.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: false }).module);
// Separate renderer labels and Tauri events are the process boundary. All Action and draft owners run for real.
vi.mock('@/utils/platform/desktopHost', async importOriginal => ({
    ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
    getDesktopHostWindowLabel: () => native.label,
    isDesktopHost: () => true,
    // The native role boundary disables background projection; Action ingress remains mounted.
    useDesktopHostRoleAvailability: () => null,
    getDesktopHostAvailability: async () => ({ windows: { kind: 'available' } }),
    invokeDesktopHost: async (command: string, args: { payload: Record<string, unknown> }) => {
        if (command.startsWith('desktop_secure_storage_')) return await native.invokeSecureStorage?.(command, args);
        if (command === 'desktop_app_window_restore') return native.records;
        if (command === 'desktop_window_emit_action') {
            native.forwarded.push(args.payload);
            native.beforeForward?.();
            const target = String(args.payload.targetWindowLabel ?? 'main');
            native.label = target;
            // The native host delivers a request to its target window only.
            native.listeners.get('desktopWindow://action')?.forEach(listener => {
                if (native.listenerWindows.get(listener) === target) listener(args.payload);
            });
        } else if (command === 'desktop_window_emit_action_result') {
            native.label = 'main';
            native.listeners.get('desktopWindow://action-result')?.forEach(listener => listener(args.payload));
        }
    },
    listenDesktopHostEvent: async (event: string, listener: (payload: unknown) => void) => {
        if (event === 'desktopWindow://action-result' && native.holdResultListener) {
            const held = native.holdResultListener; native.holdResultListener = undefined;
            await held;
        }
        const listeners = native.listeners.get(event) ?? new Set();
        native.listeners.set(event, listeners); listeners.add(listener);
        native.listenerWindows.set(listener, native.label);
        return () => { listeners.delete(listener); };
    },
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { createAppShellAction } = await import('./appShellAction');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { registerDesktopAppWindowWorkspace } = await import('@/desktop/window/appWindowRuntime');
const { registerDesktopAppWindowActionResponder } = await import('./desktopAppWindowActionDispatch');
const { createUiClientActionReverseHandler } = await import('./clientActionReverseDispatch');
const { captureLazyActionAccountContext } = await import('./actionAccountContext');
await (await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage')).prepareSessionDraftPersistenceStorage();
const { resetSessionDraftValueCachesForTests } = await import('@/dev/testkit/sessionDraftRepositoryTestkit');
const { writeExistingSessionDraft, getSessionDraftSnapshot, readSessionDiscussionSelectionSourceFromDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { createExistingSessionComposerDocumentOwner } = await import('@/components/sessions/composer/existingSessionComposerDocumentOwner');
const { readComposerPresentationSnapshot } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
const { appendSessionDraftText } = await import('@/components/sessions/composer/sessionDraftAppendAction');
const { sendTranscriptSelectionToSession } = await import('@/components/sessions/transcript/messageSelection/sendTranscriptSelectionToSession');
const { sendDiscussionSelectionToSession } = await import('@/components/discussions/sendDiscussionSelectionToSession');
const originalState = storage.getState();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let serverId: string;
const actionId = 'session.draft.append';
const executor = () => createDefaultActionExecutor();

async function prepareDraftHome() {
    storage.setState(originalState, true);
    await homes.reset();
    serverId = await homes.addHome({ name: 'Draft destination', serverUrl: 'https://draft-destination.test', accountId: 'alice' });
    connection = await restoreServerAccountForTest({ serverUrl: 'https://draft-destination.test', accountId: 'alice',
        request: createSessionReadBatchFetchBoundary(homes.request) });
    storage.getState().activateProfileScope({ serverId, accountId: 'alice' });
    await storage.getState().activateSettingsScope({ serverId, accountId: 'alice' });
    storage.getState().clearSessionLocalStateScope();
    storage.getState().activateSessionLocalStateScope({ serverId, accountId: 'alice' });
    resetSessionDraftValueCachesForTests();
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { drafts: { enabled: true } } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    let remoteDraft: SessionDraftRecordV2 | null = null;
    homes.answer(serverId, '/v2/account/session-drafts/read', { select: () => ({ body: remoteDraft
        ? { status: 'present', record: remoteDraft } : { status: 'absent' } }) });
    homes.answer(serverId, '/v2/account/session-drafts/list', { select: () => ({ body: { items: remoteDraft ? [remoteDraft] : [] } }) });
    for (const epoch of ['v1', 'v2']) homes.answer(serverId, `/${epoch}/account/session-drafts/mutate`, { select: input => {
        const request = SessionDraftMutateRequestV2Schema.parse(input);
        remoteDraft = { address: request.address, content: request.content,
            revision: (remoteDraft?.revision ?? 0) + 1, createdAt: 1, updatedAt: 2 };
        return { body: SessionDraftMutateResponseV2Schema.parse({ status: 'updated', record: remoteDraft }) };
    } });
    installSessionActionFixture({ homes, storage, serverId, session: { id: 'lead' } });
    // The Home acknowledges the tuple it was asked to commit: each version advances by exactly one.
    homes.answer(serverId, 'PATCH /v2/sessions/lead', { select: input => {
        const patch = input as { mode: string; source?: { metadata: { version: number }; agentState: { version: number } };
            sharedMetadata?: { expectedVersion: number }; agentState?: { expectedVersion: number } };
        const metadata = patch.mode === 'owner_migration' ? patch.source!.metadata.version : patch.sharedMetadata!.expectedVersion;
        const agentState = patch.mode === 'owner_migration' ? patch.source!.agentState.version : patch.agentState!.expectedVersion;
        return { body: { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: metadata + 1 }, agentState: { version: agentState + 1 } } };
    } });
}

async function cleanDraftHome() {
    await standardCleanup();
    native.label = 'main'; native.forwarded.length = 0; native.listeners.clear(); native.beforeForward = undefined; native.records = [];
    native.holdResultListener = undefined;
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
    resetSessionDraftValueCachesForTests();
    storage.setState(originalState, true);
}

describe('Session draft append through the real Action executor', () => {
    beforeEach(prepareDraftHome);
    afterEach(cleanDraftHome);
    it.each(['current', 'stale'] as const)('handles a %s reviewed prompt link without repeating its preflight snapshot', async (review) => {
        const scope = { serverId, accountId: 'alice' };
        const ref = { kind: 'session' as const, sessionId: 'lead' };
        writeExistingSessionDraft({ scope, sessionId: ref.sessionId, patch: { text: 'Existing draft' } });
        const composer = createExistingSessionComposerDocumentOwner({ scope, ref });
        const { projectComposerDocumentSnapshot } = await import('@/components/sessions/composer/composerSnapshotProjection');
        const { registerSessionComposerPresentationTarget } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
        const { PromptLinkComposerBanner } = await import('@/components/sessions/composerBanners/PromptLinkComposerBanner');
        const readSnapshot = vi.fn(() => projectComposerDocumentSnapshot({ owner: composer, attachmentCatalog: { entriesById: null },
            presentation: { layout: 'wrap', focused: true, editable: true, submittable: true, submitting: false, running: false } }));
        let readsAtCommit = 0;
        const stop = registerSessionComposerPresentationTarget({ serverId, sessionId: ref.sessionId }, {
            readScope: () => scope, readRevision: () => composer.read().revision, readSnapshot,
            replace: () => composer.read().revision,
            commitDocument: ({ expectedRevision, mutation }) => {
                readsAtCommit = readSnapshot.mock.calls.length;
                return composer.apply(expectedRevision, mutation);
            },
        });
        try {
            const dismiss = vi.fn();
            const screen = await renderScreen(React.createElement(PromptLinkComposerBanner, {
                scope, composerRef: ref, offer: { text: 'Linked prompt', removedOffsets: [] },
                blocked: false, collapsed: false, onHide: vi.fn(), onDismiss: dismiss,
            }));
            if (review === 'stale') {
                writeExistingSessionDraft({ scope, sessionId: ref.sessionId, patch: { text: 'Newer draft' } });
            }
            readSnapshot.mockClear();
            await act(async () => { screen.pressByTestId('prompt-link-apply'); });
            if (review === 'current') {
                expect(composer.read().document.text).toBe('Existing draft\n\nLinked prompt');
                expect(dismiss).toHaveBeenCalledTimes(1);
                expect(readsAtCommit).toBe(2);
            } else {
                expect(composer.read().document.text).toBe('Newer draft');
                expect(dismiss).not.toHaveBeenCalled();
                expect(readsAtCommit).toBe(0);
                expect(readSnapshot).toHaveBeenCalledTimes(1);
            }
        } finally { stop(); }
    });

    it('does not reinsert a cleared linked prompt after queued edit and still inserts a distinct offer', async () => {
        const scope = { serverId, accountId: 'alice' };
        const ref = { kind: 'session' as const, sessionId: 'lead' };
        const composer = createExistingSessionComposerDocumentOwner({ scope, ref });
        const { readPromptLinkOffer } = await import('@/components/appShell/workspace/promptLinkParams');
        const { PromptLinkComposerBanner, usePromptLinkComposerBanner } = await import('@/components/sessions/composerBanners/PromptLinkComposerBanner');
        const { projectComposerDocumentSnapshot } = await import('@/components/sessions/composer/composerSnapshotProjection');
        const { registerSessionComposerPresentationTarget } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
        const stop = registerSessionComposerPresentationTarget({ serverId, sessionId: ref.sessionId }, {
            readScope: () => scope, readRevision: () => composer.read().revision,
            readSnapshot: () => projectComposerDocumentSnapshot({ owner: composer, attachmentCatalog: { entriesById: null },
                presentation: { layout: 'wrap', focused: true, editable: true, submittable: true, submitting: false, running: false } }),
            replace: () => composer.read().revision,
            commitDocument: ({ expectedRevision, mutation }) => composer.apply(expectedRevision, mutation),
        });
        function Entry({ offer, editingQueuedMessage }: {
            offer: ReturnType<typeof readPromptLinkOffer>;
            editingQueuedMessage: boolean;
        }) {
            const banner = usePromptLinkComposerBanner(offer);
            return banner.offer && !editingQueuedMessage ? React.createElement(PromptLinkComposerBanner, {
                key: banner.entryRevision,
                scope, composerRef: ref, offer: banner.offer, automaticInsertion: banner.automaticInsertion, blocked: false,
                collapsed: banner.collapsed, onHide: banner.toggle, onDismiss: banner.dismiss,
            }) : null;
        }
        try {
            const first = readPromptLinkOffer({ prompt: 'First linked prompt' }, 'session');
            const second = readPromptLinkOffer({ prompt: 'Second linked prompt' }, 'session');
            const screen = await renderScreen(React.createElement(Entry, { offer: first, editingQueuedMessage: false }));
            expect(composer.read().document.text).toBe('First linked prompt');
            await act(async () => { writeExistingSessionDraft({ scope, sessionId: ref.sessionId, patch: { text: '' } }); });
            await screen.update(React.createElement(Entry, { offer: first, editingQueuedMessage: true }));
            expect(screen.findByTestId('prompt-link-composer-banner')).toBeNull();
            await screen.update(React.createElement(Entry, { offer: first, editingQueuedMessage: false }));
            expect(composer.read().document.text).toBe('');
            await screen.update(React.createElement(Entry, { offer: second, editingQueuedMessage: false }));
            expect(composer.read().document.text).toBe('Second linked prompt');
            await screen.unmount();
        } finally { stop(); }
    });

    it('treats person overlay typing as direct composer input even when UI Actions require approval', async () => {
        const scope = { serverId, accountId: 'alice' };
        const ref = { kind: 'session' as const, sessionId: 'lead' };
        writeExistingSessionDraft({ scope, sessionId: 'lead', patch: { text: 'Draft' } });
        await homes.requireUiApproval(serverId, 'composer.transaction.apply');
        native.records = [{ windowId: 'person-draft', layoutId: 'person-draft', homeId: serverId,
            accountId: scope.accountId, selectedAddress: ref }];
        const state = createWorkspaceState({ id: 'person-session', target: { kind: 'session', params: { id: 'lead', ...scope } },
            pinned: false, preview: false, presentation: { windowId: 'person-draft' } });
        const releasePlacement = registerDesktopAppWindowWorkspace({ windowId: 'main-layout', scope, getState: () => state,
            dispatch: () => {}, catalog: [], activateTab: () => {}, placementMetrics: { cascadeOffset: 24, screenInset: 24 } });
        native.label = 'destination_person-draft';
        const stopResponder = await registerDesktopAppWindowActionResponder();
        const composer = createExistingSessionComposerDocumentOwner({ scope, ref });
        const { projectComposerDocumentSnapshot } = await import('@/components/sessions/composer/composerSnapshotProjection');
        const { registerSessionComposerPresentationTarget } = await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
        const releaseComposer = registerSessionComposerPresentationTarget({ serverId, sessionId: ref.sessionId }, {
            readScope: () => scope, readRevision: () => composer.read().revision,
            readSnapshot: () => projectComposerDocumentSnapshot({ owner: composer, attachmentCatalog: { entriesById: null },
                presentation: { layout: 'wrap', focused: true, editable: true, submittable: true, submitting: false, running: false } }),
            replace: () => composer.read().revision,
            commitDocument: ({ expectedRevision, mutation }) => composer.apply(expectedRevision, mutation),
            commitDocumentEmitsChange: true,
        });
        const realms: string[] = [];
        const stopObserving = composer.observe(() => realms.push(native.label));
        native.label = 'main';
        const { DesktopActivityOverlayRuntimeShared } = await import('@/activity/adapters/desktop/runtime/DesktopActivityOverlayRuntime.shared');
        const { executeDesktopActivityOverlayAction } = await import('@/activity/adapters/desktop/runtime/desktopActivityOverlayActions');
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.show).mockClear(); vi.mocked(Modal.confirm).mockClear();
        await renderScreen(React.createElement(DesktopActivityOverlayRuntimeShared));
        try {
            native.label = 'activity_overlay';
            let result: unknown;
            await act(async () => { result = await executeDesktopActivityOverlayAction({ ...scope,
                request: buildUiActionDispatchRequestV1({ actionId: 'composer.transaction.apply',
                    input: { scope, ref, transaction: { expectedRevision: composer.read().revision,
                        operations: [{ kind: 'text.insert', position: { offset: 5 }, text: ' typed by person' }] } },
                    context: { surface: 'ui', authority: 'present_user' } }) }); });
            expect(composer.read().document.text, JSON.stringify(result)).toBe('Draft typed by person');
            expect(result).toMatchObject({ ok: true, result: { status: 'applied' } });
            expect(realms).toEqual(['destination_person-draft']);
            expect(native.forwarded.filter(request => request.targetWindowLabel === 'destination_person-draft')).toHaveLength(1);
            expect(homes.artifacts(serverId).list()).toHaveLength(0);
            expect(Modal.show).not.toHaveBeenCalled(); expect(Modal.confirm).not.toHaveBeenCalled();
            await homes.requireActionApproval(serverId, 'composer.transaction.apply', 'agent');
            native.label = 'activity_overlay';
            let agentResult: unknown;
            await act(async () => { agentResult = await executeDesktopActivityOverlayAction({ ...scope,
                request: buildUiActionDispatchRequestV1({ actionId: 'composer.transaction.apply',
                    input: { scope, ref, transaction: { expectedRevision: composer.read().revision,
                        operations: [{ kind: 'text.insert', position: { offset: 0 }, text: 'Agent proposal: ' }] } },
                    context: { surface: 'agent', authority: 'account_automation', actionRequestId: 'agent-composer-proposal' } }) }); });
            expect(agentResult, JSON.stringify(agentResult)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
            expect(homes.artifacts(serverId).list()).toHaveLength(1);
            expect(composer.read().document.text).toBe('Draft typed by person');
            expect(native.forwarded.filter(request => request.targetWindowLabel === 'destination_person-draft')).toHaveLength(1);
        } finally {
            native.listeners.get('desktopAppWindow://records')?.forEach(listener => listener([]));
            stopObserving(); releaseComposer(); stopResponder(); releasePlacement();
        }
    });

    it('delivers an actual activity-overlay request through the mounted main ingress once to the window composer', async () => {
        const scope = { serverId, accountId: 'alice' };
        writeExistingSessionDraft({ scope, sessionId: 'lead', patch: { text: 'Existing draft' } });
        native.records = [{ windowId: 'overlay-draft', layoutId: 'overlay-draft', homeId: serverId,
            accountId: scope.accountId, selectedAddress: { kind: 'session', sessionId: 'lead' } }];
        const state = createWorkspaceState({ id: 'overlay-session', target: { kind: 'session', params: { id: 'lead', ...scope } },
            pinned: false, preview: false, presentation: { windowId: 'overlay-draft' } });
        const releasePlacement = registerDesktopAppWindowWorkspace({ windowId: 'main-layout', scope, getState: () => state,
            dispatch: () => {}, catalog: [], activateTab: () => {}, placementMetrics: { cascadeOffset: 24, screenInset: 24 } });
        native.label = 'destination_overlay-draft';
        const stopResponder = await registerDesktopAppWindowActionResponder();
        const composer = createExistingSessionComposerDocumentOwner({ scope, ref: { kind: 'session', sessionId: 'lead' } });
        const observedRealms: string[] = [];
        const stopObserving = composer.observe(() => observedRealms.push(native.label));
        native.label = 'main';
        const { DesktopActivityOverlayRuntimeShared } = await import('@/activity/adapters/desktop/runtime/DesktopActivityOverlayRuntime.shared');
        const { executeDesktopActivityOverlayInteractionWithResult } = await import('@/activity/adapters/desktop/runtime/desktopActivityOverlayBridge');
        await renderScreen(React.createElement(DesktopActivityOverlayRuntimeShared));
        try {
            native.label = 'activity_overlay';
            await act(async () => {
                await executeDesktopActivityOverlayInteractionWithResult({ requestId: 'overlay-edit', actionIdentifier: RPC_METHODS.UI_ACTION_EXECUTE,
                    data: { serverId, accountId: scope.accountId, request: buildUiActionDispatchRequestV1({ actionId,
                        input: { sessionId: 'lead', text: 'From the overlay' }, context: { surface: 'ui', authority: 'present_user' } }) } });
            });
            expect(composer.read().document.text).toBe('Existing draft\n\nFrom the overlay');
            expect(observedRealms).toEqual(['destination_overlay-draft']);
            expect(native.forwarded).toHaveLength(2);
            expect(native.forwarded[0]).toMatchObject({ windowLabel: 'activity_overlay', actionIdentifier: RPC_METHODS.UI_ACTION_EXECUTE });
            expect(native.forwarded[1]).toMatchObject({ windowLabel: 'main', targetWindowLabel: 'destination_overlay-draft' });
        } finally {
            native.listeners.get('desktopAppWindow://records')?.forEach(listener => listener([]));
            stopObserving(); stopResponder(); releasePlacement();
        }
    });

    it('watches only the addressed window draft, publishes one changed replica, and releases on overlay retarget', async () => {
        const scope = { serverId, accountId: 'alice' };
        writeExistingSessionDraft({ scope, sessionId: 'lead', patch: { text: 'Initial watched draft' } });
        native.records = [{ windowId: 'watched-draft', layoutId: 'watched-draft', homeId: serverId,
            accountId: scope.accountId, selectedAddress: { kind: 'session', sessionId: 'lead' } }];
        const state = createWorkspaceState({ id: 'watched-session', target: { kind: 'session', params: { id: 'lead', ...scope } },
            pinned: false, preview: false, presentation: { windowId: 'watched-draft' } });
        const releasePlacement = registerDesktopAppWindowWorkspace({ windowId: 'main-layout', scope, getState: () => state,
            dispatch: () => {}, catalog: [], activateTab: () => {}, placementMetrics: { cascadeOffset: 24, screenInset: 24 } });
        native.label = 'destination_watched-draft';
        const stopResponder = await registerDesktopAppWindowActionResponder();
        native.label = 'main';
        const { DesktopActivityOverlayRuntimeShared } = await import('@/activity/adapters/desktop/runtime/DesktopActivityOverlayRuntime.shared');
        await renderScreen(React.createElement(DesktopActivityOverlayRuntimeShared));
        const { watchDesktopActivityOverlaySessionDraft } = await import('@/activity/adapters/desktop/runtime/desktopActivityOverlayActions');
        const snapshots: string[] = [];
        let stopWatch: (() => Promise<void>) | undefined;
        try {
            native.label = 'activity_overlay';
            await act(async () => { stopWatch = await watchDesktopActivityOverlaySessionDraft({ ...scope, sessionId: 'lead' },
                snapshot => snapshots.push(snapshot?.text ?? 'unavailable')); });
            expect(snapshots).toEqual(['Initial watched draft']);
            const watchRequest = native.forwarded.find(request => request.actionIdentifier === 'desktop.sessionDraft.watch'
                && request.windowLabel === 'activity_overlay');
            const { emitDesktopWindowActionResult } = await import('@/utils/platform/desktopWindowActionBridge');
            await act(async () => {
                await emitDesktopWindowActionResult({ windowLabel: 'activity_overlay', requestId: String(watchRequest?.requestId),
                    phase: 'admitted', ok: true });
                await emitDesktopWindowActionResult({ windowLabel: 'activity_overlay', requestId: String(watchRequest?.requestId),
                    phase: 'settled', ok: false, errorCode: 'target_unavailable' });
            });
            expect(snapshots).toEqual(['Initial watched draft']);
            const bridgeRequestsBeforeTyping = native.forwarded.length;
            native.label = 'destination_watched-draft';
            await act(async () => {
                writeExistingSessionDraft({ scope, sessionId: 'sibling', patch: { text: 'Unrelated edit' } });
                writeExistingSessionDraft({ scope, sessionId: 'lead', patch: { text: 'Changed in window' } });
            });
            expect(snapshots).toEqual(['Initial watched draft', 'Changed in window']);
            expect(native.forwarded).toHaveLength(bridgeRequestsBeforeTyping);
            // A returned owner reconstructs the persisted revision, so rebind must not duplicate the document.
            const { prepareSessionDraftWindowTransfer, resumeSessionDraftWindowPresentation } = await import('@/sync/ops/sessionDrafts/sessionDraftWindowTransfer');
            await prepareSessionDraftWindowTransfer({ ...scope, sessionId: 'lead' });
            const revision = getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 'lead' })?.revision;
            const stopReturned = await resumeSessionDraftWindowPresentation({ ...scope, sessionId: 'lead' });
            expect(getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 'lead' })?.revision).toBe(revision);
            await act(async () => {
                native.label = 'main';
                native.listeners.get('desktopAppWindow://records')?.forEach(listener => listener([]));
                releasePlacement();
            });
            expect(snapshots).toEqual(['Initial watched draft', 'Changed in window']);
            await act(async () => { writeExistingSessionDraft({ scope, sessionId: 'lead', patch: { text: 'Changed after return' } }); });
            expect(snapshots).toEqual(['Initial watched draft', 'Changed in window', 'Changed after return']);
            stopReturned();
            await stopWatch?.(); stopWatch = undefined;
            await act(async () => { writeExistingSessionDraft({ scope, sessionId: 'lead', patch: { text: 'After retarget' } }); });
            expect(snapshots).toEqual(['Initial watched draft', 'Changed in window', 'Changed after return']);
        } finally {
            await stopWatch?.();
            native.listeners.get('desktopAppWindow://records')?.forEach(listener => listener([]));
            stopResponder(); releasePlacement();
        }
    });

    it.each(['abort during listener setup', 'native emit failure'] as const)('releases overlay draft observation after %s', async failure => {
        const { watchDesktopActivityOverlaySessionDraft } = await import('@/activity/adapters/desktop/runtime/desktopActivityOverlayActions');
        const cancellation = new AbortController();
        native.label = 'activity_overlay';
        const setup = createDeferred<void>();
        if (failure === 'abort during listener setup') native.holdResultListener = setup.promise;
        else native.beforeForward = () => {
            if (native.forwarded.at(-1)?.actionIdentifier === 'desktop.sessionDraft.watch') throw new Error('native command refused');
        };
        const snapshots: unknown[] = [];
        const watching = watchDesktopActivityOverlaySessionDraft({ serverId, accountId: 'alice', sessionId: 'lead' },
            snapshot => snapshots.push(snapshot), { signal: cancellation.signal });
        if (failure === 'abort during listener setup') { cancellation.abort(); setup.resolve(); }
        await expect(watching).rejects.toMatchObject({ code: failure === 'abort during listener setup' ? 'cancelled' : 'bridge_emit_failed' });
        expect(native.listeners.get('desktopWindow://action-result')?.size ?? 0).toBe(0);
        expect(snapshots).toEqual([]);
    });

    it.each(['ui', 'agent'] as const)('forwards a %s draft edit once to the actual window composer without re-admission and leaves local typing off IPC', async surface => {
        const scope = { serverId, accountId: 'alice' };
        writeExistingSessionDraft({ scope, sessionId: 'lead', patch: { text: 'Existing draft' } });
        native.records = [{ windowId: 'draft-window', layoutId: 'draft-window', homeId: serverId,
            accountId: scope.accountId, selectedAddress: { kind: 'session', sessionId: 'lead' } }];
        let state = createWorkspaceState({ id: 'session-tab', target: { kind: 'session', params: { id: 'lead', ...scope } },
            pinned: false, preview: false, presentation: { windowId: 'draft-window' } });
        const dispatch = (action: WorkspaceAction) => { state = reduceWorkspaceState(state, action); };
        const releasePlacement = registerDesktopAppWindowWorkspace({ windowId: 'main-layout', scope, getState: () => state,
            dispatch, catalog: [], activateTab: () => {}, placementMetrics: { cascadeOffset: 24, screenInset: 24 } });
        native.label = 'destination_draft-window';
        const stopResponder = await registerDesktopAppWindowActionResponder();
        const composer = createExistingSessionComposerDocumentOwner({ scope, ref: { kind: 'session', sessionId: 'lead' } });
        const observedRealms: string[] = [];
        const stopObserving = composer.observe(() => { observedRealms.push(native.label); });
        try {
            native.label = 'main';
            native.beforeForward = () => storage.getState().applySettingsLocal({
                actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { enabled: false } } }),
            });
            const input = { sessionId: 'lead', text: 'Overlay edit' };
            const result = surface === 'ui'
                ? await executor().execute(actionId, input,
                    { surface, authority: 'present_user', serverId, runtimeAccountId: 'alice' })
                : (await createUiClientActionReverseHandler({ serverId, accountId: 'alice', isCurrent: () => true })({
                    v: 1, actionId, input, context: { surface, authority: 'account_automation' },
                }, { signal: new AbortController().signal })).execution;
            expect(result).toMatchObject({ ok: true, result: { status: 'appended' } });
            expect(native.forwarded).toHaveLength(1);
            expect(native.forwarded[0]).toMatchObject({ targetWindowLabel: 'destination_draft-window',
                actionIdentifier: 'desktop.clientAction.execute.admitted' });
            expect(composer.read().document.text).toBe('Existing draft\n\nOverlay edit');
            expect(observedRealms).toContain('destination_draft-window');
            const forwardedBeforeTyping = native.forwarded.length;
            native.label = 'destination_draft-window';
            writeExistingSessionDraft({ scope, sessionId: 'lead', patch: { text: 'Typed in window' } });
            expect(composer.read().document.text).toBe('Typed in window');
            expect(native.forwarded).toHaveLength(forwardedBeforeTyping);
        } finally {
            native.listeners.get('desktopAppWindow://records')?.forEach(listener => listener([]));
            stopObserving(); stopResponder(); releasePlacement();
        }
    });

    it('forwards an admitted mounted Work read once to its addressed window owner', async () => {
        const scope = { serverId, accountId: 'alice' };
        native.records = [{ windowId: 'work-window', layoutId: 'work-window', homeId: serverId,
            accountId: scope.accountId, selectedAddress: { kind: 'session', sessionId: 'lead' } }];
        const state = createWorkspaceState({ id: 'work-tab', target: { kind: 'session', params: { id: 'lead', ...scope } },
            pinned: false, preview: false, presentation: { windowId: 'work-window' } });
        const releasePlacement = registerDesktopAppWindowWorkspace({ windowId: 'main-layout', scope, getState: () => state,
            dispatch: () => {}, catalog: [], activateTab: () => {}, placementMetrics: { cascadeOffset: 24, screenInset: 24 } });
        const { projectWork } = await import('@/components/sessions/work/workProjection');
        const { registerMountedWorkReadOwner } = await import('./mountedWorkReadAction');
        const projection = projectWork({ sessionId: 'lead', reportSessions: [], agentEntries: [], workflowHeadlineRuns: [],
            managedRuns: [], ownTriggerRunIds: new Set(), describeAgentStatus: () => '', describeProgress: () => '' });
        const readingRealms: string[] = [];
        const releaseOwner = registerMountedWorkReadOwner({ scope, sessionId: 'lead', isCurrent: () => true,
            read: () => { readingRealms.push(native.label); return { projection, transcriptLoaded: true,
                managedRuns: { phase: 'loaded', refreshFailed: false } }; } });
        native.label = 'destination_work-window';
        const stopResponder = await registerDesktopAppWindowActionResponder();
        try {
            native.label = 'main';
            const result = await createUiClientActionReverseHandler({ serverId, accountId: 'alice', isCurrent: () => true })({
                v: 1, actionId: 'session.work.get', input: { sessionId: 'lead' },
                context: { surface: 'agent', authority: 'account_automation' },
            }, { signal: new AbortController().signal });
            expect(result).toMatchObject({ execution: { ok: true, result: {
                status: 'ready', sessionId: 'lead', summary: projection.summary,
            } } });
            expect(readingRealms).toEqual(['destination_work-window']);
            expect(native.forwarded).toHaveLength(1);
        } finally {
            native.listeners.get('desktopAppWindow://records')?.forEach(listener => listener([]));
            stopResponder(); releaseOwner(); releasePlacement();
        }
    });

    it('subscribes to the exact returned draft before reacquiring it and releases that subscription', async () => {
        const target = { serverId, accountId: 'alice', sessionId: 'lead' };
        writeExistingSessionDraft({ scope: target, sessionId: target.sessionId, patch: { text: 'Persisted draft' } });
        const { prepareSessionDraftWindowTransfer, resumeSessionDraftWindowPresentation } = await import('@/sync/ops/sessionDrafts/sessionDraftWindowTransfer');
        await prepareSessionDraftWindowTransfer(target);
        let notifications = 0;
        const release = await resumeSessionDraftWindowPresentation(target, () => { notifications++; });
        expect(notifications).toBe(1);
        release();
        writeExistingSessionDraft({ scope: target, sessionId: target.sessionId, patch: { text: 'Returned local edit' } });
        expect(notifications).toBe(1);
        expect(readComposerPresentationSnapshot({ kind: 'session', sessionId: target.sessionId })?.text).toBe('Returned local edit');
    });

    it('appends through the repository composer owner without a metadata seed or message', async () => {
        const scope = { serverId, accountId: 'alice' };
        writeExistingSessionDraft({ scope, sessionId: 'lead', patch: { text: 'Existing draft' } });
        const result = await executor().execute(actionId, {
            sessionId: 'lead', text: 'From reviewer:\nUse checkpoints.', sourceSessionId: 'lead',
        }, { surface: 'ui', authority: 'present_user', serverId, runtimeAccountId: 'alice' });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: {
            status: 'appended', sessionId: 'lead', createdAtMs: expect.any(Number),
        } });
        const writes = homes.requestsFor('/v2/sessions/lead').filter(request => request.input != null);
        expect(writes).toHaveLength(0);
        expect(readComposerPresentationSnapshot({ kind: 'session', sessionId: 'lead' })?.text)
            .toBe('Existing draft\n\nFrom reviewer:\nUse checkpoints.');
        expect(getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 'lead' })).not.toBeNull();
        expect(homes.requests.some(request => request.path.includes('/messages') && request.input != null)).toBe(false);
    });

    it('refuses disabled draft append before writing destination metadata', async () => {
        storage.getState().applySettingsLocal({ actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { enabled: false } } }) });
        const result = await executor().execute(actionId, { sessionId: 'lead', text: 'Do not append' },
            { surface: 'ui', authority: 'present_user', serverId, runtimeAccountId: 'alice' });
        expect(result).toMatchObject({ ok: false, errorCode: 'action_disabled' });
        expect(homes.requestsFor('/v2/sessions/lead').filter(request => request.input != null).length).toBe(0);
    });

    it('returns the composer attachment limit and accepts a retry after removal', async () => {
        const scope = { serverId, accountId: 'alice' };
        const ref = { kind: 'session' as const, sessionId: 'lead' };
        writeExistingSessionDraft({ scope, sessionId: ref.sessionId, patch: { text: 'Existing draft' } });
        const browserContext = BrowserContextMessagePayloadV1Schema.parse({
            contexts: [{ v: 1, kind: 'browserPageReference', contextId: 'page', sourceViewId: 'capture',
                sourceAdapterKind: 'userBrowserExtension', fidelity: 'injectedPage', redactionLevel: 'metadataOnly',
                lifecycleState: 'available', capturedAtMs: 1, navigationGeneration: 0,
                title: 'Captured page', url: 'https://example.test/a' }],
            attachments: [{ v: 1, attachmentId: 'attachment', contextId: 'page', sourceViewId: 'capture',
                capturedNavigationGeneration: 0, currentNavigationGeneration: 0, state: 'available',
                requiresReconfirmBeforeSend: false }],
        });
        const executeCaptureAction = createUiClientActionReverseHandler({ serverId, accountId: 'alice', isCurrent: () => true });
        const context = { surface: 'ui', authority: 'account_automation' } as const;
        const rpcContext = { signal: new AbortController().signal };
        const { buildBrowserCaptureComposerAttachment } = await import('@happier-dev/protocol/browser/context/composerAttachment');
        const { MAX_COMPOSER_ATTACHMENT_INSTANCES_V1: maximum } = await import('@happier-dev/protocol/runtime/input/composerAttachmentV1');
        const { createExistingSessionComposerDocumentOwner } = await import('@/components/sessions/composer/existingSessionComposerDocumentOwner');
        const owner = createExistingSessionComposerDocumentOwner({ scope, ref });
        const attachments = Array.from({ length: maximum - 1 }, (_, index) =>
            buildBrowserCaptureComposerAttachment(browserContext, 'capture-' + index, 'Browser'));
        owner.replaceDocument({ ...owner.read().document, composerAttachments: attachments });
        const append = () => executeCaptureAction(
            { v: 1, actionId, input: { sessionId: ref.sessionId, browserContext }, context }, rpcContext);
        await expect(append()).resolves.toMatchObject({ execution: { ok: true, result: { status: 'appended' } } });
        const fullDraft = owner.read().document;
        const fullAttachments = fullDraft.composerAttachments ?? [];
        expect(fullAttachments).toHaveLength(maximum);
        const { execution } = await append();
        expect(execution).toMatchObject({
            ok: false, errorCode: 'composer_attachment_limit',
            details: { status: 'limitExceeded', limit: 'composerAttachments', maximum, actual: maximum + 1 },
        });
        expect(owner.read().document).toEqual(fullDraft);
        owner.replaceDocument({ ...fullDraft, composerAttachments: fullAttachments.slice(1) });
        await expect(append()).resolves.toMatchObject({ execution: { ok: true, result: { status: 'appended' } } });
        expect(owner.read().document.composerAttachments).toHaveLength(maximum);
    });

    it.each(['existing Session', 'fresh Side Chat'] as const)('attaches a Browser capture to the exact %s draft and sends it as structured context', async (destination) => {
        const scope = { serverId, accountId: 'alice' };
        const ref = { kind: 'session' as const, sessionId: 'lead' };
        writeExistingSessionDraft({ scope, sessionId: ref.sessionId, patch: { text: 'Existing draft' } });
        const browserContext = {
            contexts: [{ v: 1, kind: 'browserPageReference', contextId: 'page', sourceViewId: 'capture',
                sourceAdapterKind: 'userBrowserExtension', fidelity: 'injectedPage', redactionLevel: 'metadataOnly',
                lifecycleState: 'available', capturedAtMs: 1, navigationGeneration: 0,
                title: 'Captured page', url: 'https://example.test/a' }],
            attachments: [{ v: 1, attachmentId: 'attachment', contextId: 'page', sourceViewId: 'capture',
                capturedNavigationGeneration: 0, currentNavigationGeneration: 0, state: 'available',
                requiresReconfirmBeforeSend: false }],
        };
        const executeCaptureAction = createUiClientActionReverseHandler({ serverId, accountId: 'alice', isCurrent: () => true });
        const context = { surface: 'ui', authority: 'account_automation' } as const;
        const rpcContext = { signal: new AbortController().signal };
        const { buildComposerSnapshotStructuredInputMetaOverrides, composerAttachmentDraftToView } = await import('@/components/sessions/composer/composerScopeAdapters');
        let snapshot: Parameters<typeof buildComposerSnapshotStructuredInputMetaOverrides>[0] | null;
        if (destination === 'existing Session') {
            const { execution: result } = await executeCaptureAction(
                { v: 1, actionId, input: { sessionId: ref.sessionId, browserContext }, context }, rpcContext);
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'appended', sessionId: ref.sessionId } });
            snapshot = readComposerPresentationSnapshot(ref);
        } else {
            const { SIDE_CHAT_ACTION_IDS } = await import('@happier-dev/protocol/actions/sideChatActionIds');
            const { registerSideChatActionOwner } = await import('@/components/sessions/sideChat/sideChatActionOwner');
            const { createSideChatPresentation } = await import('@/components/sessions/sideChat/sideChatPresentation');
            const { createNewSessionComposerDocumentOwner } = await import('@/components/sessions/composer/newSessionComposerDocumentOwner');
            let instanceId = '';
            const presentation = createSideChatPresentation(serverId, true);
            const stop = registerSideChatActionOwner({
                lifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
                presentation, isWindowPresented: () => true,
                open: async () => ({ status: 'unavailable', reason: 'route_claim_unavailable' }),
                openDraft: ({ draftId }) => { instanceId = draftId; return true; },
                close: presentation.close,
            });
            try {
                const { execution: result } = await executeCaptureAction(
                    { v: 1, actionId: SIDE_CHAT_ACTION_IDS.open, input: { fresh: true, browserContext }, context }, rpcContext);
                expect(result, JSON.stringify(result)).toEqual({ ok: true, result: { status: 'applied' } });
                expect(instanceId).not.toBe('');
                const { document } = createNewSessionComposerDocumentOwner({ scope, ref: { kind: 'newSession', instanceId } }).read();
                snapshot = { text: document.text, references: [], attachments: document.composerAttachments
                    .map(attachment => composerAttachmentDraftToView(attachment, { entriesById: null })) };
                expect(readComposerPresentationSnapshot(ref)).toMatchObject({ text: 'Existing draft', attachments: [] });
            } finally { stop(); }
        }
        expect(snapshot).toMatchObject({ text: destination === 'existing Session' ? 'Existing draft' : '', attachments: [
            { presentation: { label: 'Captured page' }, availability: { status: 'ready' } },
        ] });
        const { projectComposerAttachmentRowItems } = await import('@/components/sessions/composer/composerAttachmentProjection');
        expect(projectComposerAttachmentRowItems({ attachments: snapshot!.attachments
            .map(attachment => ({ ...attachment, availability: { status: 'ready' } })) }))
            .toMatchObject([{ kind: 'badge', label: 'Captured page' }]);
        const meta = buildComposerSnapshotStructuredInputMetaOverrides(snapshot!);
        expect(meta).toEqual({ happierStructuredInputV1: { v: 1, browserContext } });
        const { SessionUserMessageSendRequestSchema } = await import('@happier-dev/protocol/sessions/userMessageRpc');
        expect(SessionUserMessageSendRequestSchema.parse({ text: snapshot!.text, meta }).meta).toEqual(meta);
        const { SessionSpawnNewInitialInputV1Schema } = await import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2');
        expect(SessionSpawnNewInitialInputV1Schema.parse({ structuredInput: meta.happierStructuredInputV1 }))
            .toEqual({ structuredInput: meta.happierStructuredInputV1 });
    });

    it('refuses provenance from another Home before appending', async () => {
        const scope = { serverId, accountId: 'alice' };
        writeExistingSessionDraft({ scope, sessionId: 'lead', patch: { text: 'Existing draft' } });
        const result = await executor().execute(actionId, { sessionId: 'lead', text: 'Wrong Home source',
            discussionSource: { kind: 'discussion', serverId: 'other-home', discussionId: 'discussion', messageIds: ['message'] } },
            { surface: 'ui', authority: 'present_user', serverId, runtimeAccountId: 'alice' });
        expect(result).toMatchObject({ ok: true, result: { status: 'unavailable' } });
        expect(readComposerPresentationSnapshot({ kind: 'session', sessionId: 'lead' })?.text).toBe('Existing draft');
        expect(readSessionDiscussionSelectionSourceFromDraft(getSessionDraftSnapshot(scope,
            { kind: 'session', sessionId: 'lead' })?.document)).toBeNull();
    });

    it.each(['transcript', 'discussion'] as const)('appends %s selections through the same Action before revealing the composer', async source => {
        const scope = { serverId, accountId: 'alice' };
        writeExistingSessionDraft({ scope, sessionId: 'lead', patch: { text: 'Existing draft' } });
        let revealed = false;
        const reveal = () => {
            expect(readComposerPresentationSnapshot({ kind: 'session', sessionId: 'lead' })?.text)
                .toBe('Existing draft\n\nSelected words');
            expect(readSessionDiscussionSelectionSourceFromDraft(getSessionDraftSnapshot(scope,
                { kind: 'session', sessionId: 'lead' })?.document)).toEqual(source === 'discussion'
                ? { kind: 'discussion', serverId, discussionId: 'discussion', messageIds: ['message'] } : null);
            revealed = true;
        };
        const result = source === 'transcript'
            ? await sendTranscriptSelectionToSession({ sourceSessionId: 'source', sourceServerId: serverId,
                sourceMachineId: null, sourceSessionName: null, selectedMessages: [{ id: 'message', role: 'user', text: 'Selected words' }],
                bulkCopyFormat: 'plain', template: '{{MESSAGES}}', roleLabels: { user: 'You', assistant: 'Assistant' },
                chooseDestinationSessionId: async () => ({ kind: 'existingSession', sessionId: 'lead', serverId }),
                appendToDraft: appendSessionDraftText, openNewSession: async () => false, openBulkComposer: vi.fn(), navigateToSession: reveal })
            : await sendDiscussionSelectionToSession({ sessionId: 'lead', serverId, selectedText: 'Selected words',
                source: { kind: 'discussion', serverId, discussionId: 'discussion', messageIds: ['message'] },
                template: '{{MESSAGES}}', sourceSessionName: null, appendToDraft: appendSessionDraftText,
                revealPrimaryComposer: reveal, focusPrimaryComposer: () => true });
        expect(result).toBe(true);
        expect(revealed).toBe(true);
        expect(homes.requestsFor('/v2/sessions/lead').filter(request => request.input != null).length).toBe(0);
        expect(homes.requests.some(request => request.path.includes('/messages') && request.input != null)).toBe(false);
    });

    it.each([true, false])('appends to the exact inactive Home without replacing the visible Home or its same-id draft (sync=%s)', async synchronized => {
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { drafts: { enabled: synchronized } } } });
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const destinationScope = { serverId, accountId: 'alice' };
        writeExistingSessionDraft({ scope: destinationScope, sessionId: 'lead', patch: { text: 'Destination draft' } });
        const visibleServerId = await homes.addHome({ name: 'Visible Home', serverUrl: 'https://visible-draft.test', accountId: 'bob' });
        await connection?.dispose();
        connection = await restoreServerAccountForTest({ serverUrl: 'https://visible-draft.test', accountId: 'bob',
            additionalRequestOrigins: ['https://draft-destination.test'],
            request: createSessionReadBatchFetchBoundary(homes.request) });
        const visibleScope = { serverId: visibleServerId, accountId: 'bob' };
        storage.getState().activateProfileScope(visibleScope);
        await storage.getState().activateSettingsScope(visibleScope);
        storage.getState().activateSessionLocalStateScope(visibleScope);
        installSessionActionFixture({ homes, storage, serverId: visibleServerId, session: { id: 'lead' } });
        writeExistingSessionDraft({ scope: visibleScope, sessionId: 'lead', patch: { text: 'Visible draft' } });
        const discussionSource = { kind: 'discussion' as const, serverId, discussionId: 'discussion', messageIds: ['message'] };
        const result = await executor().execute(actionId, { sessionId: 'lead', text: 'Cross Home selection', discussionSource },
            { surface: 'ui', authority: 'present_user', serverId, runtimeAccountId: 'alice' });
        expect(result).toMatchObject({ ok: true, result: { status: 'appended', sessionId: 'lead' } });
        const destination = createExistingSessionComposerDocumentOwner({ scope: destinationScope, ref: { kind: 'session', sessionId: 'lead' } });
        expect(destination.read().document.text).toBe('Destination draft\n\nCross Home selection');
        expect(readSessionDiscussionSelectionSourceFromDraft(getSessionDraftSnapshot(destinationScope,
            { kind: 'session', sessionId: 'lead' })?.document)).toEqual(discussionSource);
        expect(readComposerPresentationSnapshot({ kind: 'session', sessionId: 'lead' })?.text).toBe('Visible draft');
        expect(storage.getState().profileScope).toEqual(visibleScope);

        const { DesktopActivityOverlayRuntimeShared } = await import('@/activity/adapters/desktop/runtime/DesktopActivityOverlayRuntime.shared');
        const { executeDesktopActivityOverlayAction, watchDesktopActivityOverlaySessionDraft } =
            await import('@/activity/adapters/desktop/runtime/desktopActivityOverlayActions');
        await renderScreen(React.createElement(DesktopActivityOverlayRuntimeShared));
        const snapshots: Array<{ revision: number; text: string } | null> = [];
        const target = { ...destinationScope, sessionId: 'lead' };
        const watch = async () => {
            native.label = 'activity_overlay';
            return watchDesktopActivityOverlaySessionDraft(target, snapshot => { snapshots.push(snapshot); });
        };
        let stop = await watch();
        try {
            expect(snapshots.at(-1)?.text).toBe('Destination draft\n\nCross Home selection');
            native.label = 'activity_overlay';
            const result = await executeDesktopActivityOverlayAction({ ...destinationScope,
                request: buildUiActionDispatchRequestV1({ actionId: 'composer.transaction.apply',
                    input: { scope: destinationScope, ref: { kind: 'session', sessionId: target.sessionId },
                        transaction: { expectedRevision: snapshots.at(-1)!.revision,
                            operations: [{ kind: 'text.set', text: 'Edited in the overlay' }] } },
                    context: { surface: 'ui', authority: 'present_user' } }) });
            expect(result).toMatchObject({ ok: true, result: { status: 'applied' } });
            expect(snapshots.at(-1)?.text).toBe('Edited in the overlay');
            await stop();
            snapshots.length = 0;
            stop = await watch();
            expect(snapshots.at(-1)?.text).toBe('Edited in the overlay');
            expect(readComposerPresentationSnapshot({ kind: 'session', sessionId: 'lead' })?.text).toBe('Visible draft');
            expect(storage.getState().profileScope).toEqual(visibleScope);
        } finally { await stop(); }
    });

    it('refuses a retired captured Account without appending under its replacement credentials', async () => {
        const account = await captureLazyActionAccountContext(serverId);
        try {
            await homes.switchAccount(serverId, 'bob');
            expect(account.accountOnlyLifetime.isCurrent()).toBe(false);
            const result = await createActionExecutor(createActionExecutorBoundaryFixture({ appShellAction: createAppShellAction(account) })).execute(actionId,
                { sessionId: 'lead', text: 'Alice draft' },
                { surface: 'ui', authority: 'present_user', serverId, runtimeAccountId: 'alice' });
            expect(result).toMatchObject({ ok: false });
            expect(homes.requestsFor('/v2/sessions/lead').filter(request => request.input != null).length).toBe(0);
        } finally { account.dispose(); }
    });
});

describe('Marked picture copy through the desktop Media stage', () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;

    beforeEach(async () => {
        Object.defineProperty(Platform, 'OS', { value: 'web' });
        await prepareDraftHome();
    });
    afterEach(async () => {
        try {
            await cleanDraftHome();
        } finally {
            Object.defineProperty(Platform, 'OS', originalPlatform);
        }
    });

    it('copies a marked stage picture to a same-id Session on an inactive Home', async () => {
        const destinationScope = { serverId, accountId: 'alice' };
        const target = { ...destinationScope, sessionId: 'lead' };
        writeExistingSessionDraft({ scope: destinationScope, sessionId: target.sessionId, patch: { text: 'Destination draft' } });
        const visibleServerId = await homes.addHome({ name: 'Visible Home', serverUrl: 'https://visible-draft.test', accountId: 'bob' });
        await connection?.dispose();
        connection = await restoreServerAccountForTest({ serverUrl: 'https://visible-draft.test', accountId: 'bob',
            additionalRequestOrigins: ['https://draft-destination.test'],
            request: createSessionReadBatchFetchBoundary(homes.request) });
        const visibleScope = { serverId: visibleServerId, accountId: 'bob' };
        storage.getState().activateProfileScope(visibleScope);
        await storage.getState().activateSettingsScope(visibleScope);
        storage.getState().activateSessionLocalStateScope(visibleScope);
        installSessionActionFixture({ homes, storage, serverId: visibleServerId, session: { id: target.sessionId } });
        writeExistingSessionDraft({ scope: visibleScope, sessionId: target.sessionId, patch: { text: 'Visible draft' } });

        const { useMediaStageAnnotation } = await import('@/components/ui/media/stage/useMediaStageAnnotation');
        const { installImageAnnotationCanvasBoundary } = await import('@/dev/testkit/mocks/imageAnnotationCanvas');
        const { createDesktopSecureStorageBoundary } = await import('@/dev/testkit/mocks/desktopSecureStorage');
        const files = await import('@/components/sessions/attachments/sessionAttachmentDraftStore');
        const { loadAttachmentDraftsForKey } = await import('@/components/sessions/attachments/attachmentDraftMemoryStore');
        native.invokeSecureStorage = createDesktopSecureStorageBoundary().invoke;
        vi.stubGlobal('indexedDB', new IDBFactory());
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: native.invokeSecureStorage });
        const canvas = installImageAnnotationCanvasBoundary();
        const source = { uri: 'blob:marked-picture', width: 40, height: 30, scale: 1 };
        // The gallery keeps one item for a shown picture; marks belong to that item.
        const item: MediaStageItem = { kind: 'image', title: 'Review.png',
            source: { enabled: true, source: { kind: 'uri', uri: source.uri } } };
        const stage = await renderHook(() => useMediaStageAnnotation(item));
        try {
            await act(async () => { await stage.getCurrent().enter(source); });
            const { uri: _uri, ...image } = source;
            await act(async () => { await stage.getCurrent().done({ v: 1, image, marks: [{
                id: 'step', kind: 'step', at: { x: 20, y: 15 }, note: 'Verify the total', color: 'red', size: 's',
            }] }); });
            expect(stage.getCurrent().choosingSession).toBe(true);
            let copied = false;
            await act(async () => {
                copied = await stage.getCurrent().copyToSession({ serverId, sessionId: target.sessionId });
            });
            expect(copied, stage.getCurrent().failure ?? undefined).toBe(true);
            const attachmentScope = files.resolveSessionAttachmentDraftScope(target);
            expect(files.readSessionAttachmentDrafts(attachmentScope)).toHaveLength(0);
            await loadAttachmentDraftsForKey(files.sessionAttachmentDraftKey(attachmentScope));
            expect(files.readSessionAttachmentDrafts(attachmentScope)).toMatchObject([{
                source: { kind: 'memory', name: 'Review.png', bytes: new Uint8Array([9, 8, 7]) },
            }]);
            expect(files.readSessionAttachmentDrafts(files.resolveSessionAttachmentDraftScope({
                ...visibleScope, sessionId: target.sessionId,
            }))).toEqual([]);
            const destination = createExistingSessionComposerDocumentOwner({ scope: destinationScope, ref: { kind: 'session', sessionId: target.sessionId } });
            expect(destination.read().document.text).toContain('Destination draft\n\n[Review.png]');
            expect(destination.read().document.text).toContain('Numbered marks:\n1. Verify the total');
            expect(readComposerPresentationSnapshot({ kind: 'session', sessionId: target.sessionId })?.text).toBe('Visible draft');
            expect(storage.getState().profileScope).toEqual(visibleScope);
            expect(canvas.encodeCount()).toBe(1);
        } finally {
            await stage.unmount();
            vi.unstubAllGlobals();
            native.invokeSecureStorage = undefined;
        }
    });
});
