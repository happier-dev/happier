import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { MENTION_KIND_V1, buildMentionRefV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { createNewSessionPromptStore } from '@/components/sessions/new/hooks/screenModel/newSessionPromptStore';
import * as React from 'react';
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { registerStandardCleanupTarget, unregisterStandardCleanupTarget, standardCleanup } from '@/dev/testkit';
import renderer, { act } from 'react-test-renderer';
import { Platform } from 'react-native';
import type { ComposerAttachmentDraftV1} from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1, TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1 } from '@happier-dev/triage-protocol/v1';
import type { ComposerSnapshotV1 } from '@happier-dev/protocol/plugins/ui/composer';

import type { PickedAttachment } from '@/components/sessions/attachments/AttachmentFilePicker.types';
import type { NewSessionComposerDocument } from '@/components/sessions/new/hooks/screenModel/useNewSessionComposerDocument';
import type { HandleCreateSessionOptions } from '@/components/sessions/new/hooks/useCreateNewSession';
import type { NewSessionLaunchAttempt } from '@/components/sessions/new/modules/newSessionLaunchAttempt';
import { installNewSessionScreenModelCommonModuleMocks } from '@/components/sessions/new/hooks/newSessionScreenModelTestHelpers';
import {
    clearAllNewSessionAttachmentDrafts,
    readNewSessionAttachmentDrafts,
    writeNewSessionAttachmentDrafts,
} from './newSessionAttachmentDraftStore';
import { resolveNewSessionDraftAttachmentFlowId } from './newSessionDraftAttachmentFlowId';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const uploadAttachmentDraftsToSessionSpy = vi.hoisted(() => vi.fn());
const followUpSpawnedSessionWithServerScopeSpy = vi.hoisted(() => vi.fn(async (_params: unknown) => undefined));
const featureEnabledSpy = vi.hoisted(() => vi.fn((featureId: string) => featureId === 'attachments.uploads'));
const workspaceReviewDraftsState = vi.hoisted(() => ({
    draftsByRootPath: new Map<string, Array<{
        id: string;
        filePath: string;
        source: 'file' | 'diff';
        anchor: Record<string, unknown>;
        snapshot: {
            selectedLines: string[];
            beforeContext: string[];
            afterContext: string[];
        };
        body: string;
        includeInPrompt?: boolean;
        createdAt: number;
    }>>(),
}));
const upsertWorkspaceReviewCommentDraftSpy = vi.hoisted(() => vi.fn());
const deleteWorkspaceReviewCommentDraftSpy = vi.hoisted(() => vi.fn());
const reviewDraftHandlerScopeSpy = vi.hoisted(() => vi.fn());
const modalAlertSpy = vi.hoisted(() => vi.fn());
const modalShowSpy = vi.hoisted(() => vi.fn());
const resolveReviewCommentDraftAnchorsForPromptSpy = vi.hoisted(() => vi.fn(async (input: {
    drafts: Array<Record<string, unknown>>;
}) => input.drafts));
const readCachedSnapshotForMachinePathMock = vi.hoisted(() => vi.fn((_input: Readonly<{
    machineId: string;
    path: string;
}>) => null));
const deferOnWebSpy = vi.hoisted(() => vi.fn((callback: () => void) => callback()));

vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
    (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (featureId: string) => featureEnabledSpy(featureId),
}));

vi.mock('@/components/workspaces/files/details/workspaceFileDetails/useWorkspaceReviewCommentDraftHandlers', () => ({
    useWorkspaceReviewCommentDraftHandlers: (scope: WorkspaceScopeBase | null) => {
        reviewDraftHandlerScopeSpy(scope);
        return {
            onUpsertReviewCommentDraft: upsertWorkspaceReviewCommentDraftSpy,
            onDeleteReviewCommentDraft: deleteWorkspaceReviewCommentDraftSpy,
            onReviewCommentError: vi.fn(),
        };
    },
}));

vi.mock('@/components/sessions/attachments/useAttachmentsUploadConfig', () => ({
    useAttachmentsUploadConfig: () => ({
        uploadLocation: 'workspace',
        workspaceRelativeDir: '.happier/uploads',
        vcsIgnoreStrategy: 'git_info_exclude',
        vcsIgnoreWritesEnabled: true,
        maxFileBytes: 25 * 1024 * 1024,
    }),
}));

vi.mock('@/sync/domains/transfers/ops/uploadSessionAttachment', () => ({
    sessionAttachmentsUploadFile: (request: unknown) => uploadAttachmentDraftsToSessionSpy(request),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/followUpSpawnedSession', () => ({
    followUpSpawnedSessionWithServerScope: followUpSpawnedSessionWithServerScopeSpy,
}));

vi.mock('@/components/sessions/reviews/comments/resolveReviewCommentDraftAnchorsForPrompt', () => ({
    resolveReviewCommentDraftAnchorsForPrompt: resolveReviewCommentDraftAnchorsForPromptSpy,
}));

vi.mock('@/scm/scmRepositoryService', () => ({
    scmRepositoryService: {
        readCachedSnapshotForMachinePath: (input: Readonly<{
            machineId: string;
            path: string;
        }>) => readCachedSnapshotForMachinePathMock(input),
    },
}));

vi.mock('@/utils/platform/deferOnWeb', () => ({
    blurActiveElementOnWeb: vi.fn(),
    deferOnWeb: (callback: () => void) => deferOnWebSpy(callback),
}));

installNewSessionScreenModelCommonModuleMocks({
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                show: (...args: unknown[]) => modalShowSpy(...args),
                alert: (...args: unknown[]) => modalAlertSpy(...args),
                confirm: vi.fn(),
                prompt: vi.fn(),
            },
        }).module;
    },
    storage: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({
            useWorkspaceReviewCommentsDrafts: (scope: WorkspaceScopeBase | null | undefined) => (
                scope ? (workspaceReviewDraftsState.draftsByRootPath.get(scope.rootPath) ?? []) : []
            ),
        });
    },
});

const { useNewSessionComposerDocument } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionComposerDocument');
const { createSessionDraftRepository } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');

type HookValue = ReturnType<typeof import('./useNewSessionAttachmentsController').useNewSessionAttachmentsController>;

async function renderHook<Value extends object = HookValue>(
    useValue: () => Value,
): Promise<{ getCurrent: () => Value; rerender: () => Promise<void>; unmount: () => void }> {
    let current: Value | null = null;

    function Probe() {
        current = useValue();
        return null;
    }

    let tree: renderer.ReactTestRenderer | null = null;
    await act(async () => {
        tree = renderer.create(<Probe />);
        registerStandardCleanupTarget(tree);
        await flushHookEffects({ cycles: 1, turns: 1 });
    });

    return {
        getCurrent: () => {
            if (!current) throw new Error('hook not rendered');
            return current;
        },
        rerender: async () => {
            await act(async () => {
                tree!.update(<Probe />);
                await flushHookEffects({ cycles: 1, turns: 1 });
            });
        },
        unmount: async () => {
            await act(async () => {
                unregisterStandardCleanupTarget(tree);
                tree?.unmount();
                await flushHookEffects({ cycles: 1, turns: 1 });
            });
        },
    };
}

function createComposerSnapshot(input: Readonly<{
    text: string;
    attachments: readonly ComposerAttachmentDraftV1[];
    references?: ComposerSnapshotV1['references'];
    availability?: ComposerSnapshotV1['attachments'][number]['availability'];
}>): ComposerSnapshotV1 {
    return {
        revision: 7,
        ref: { kind: 'newSession', instanceId: 'new-session-composer-scope' },
        text: input.text,
        references: input.references ?? [],
        attachments: input.attachments.map((attachment) => ({
            ...attachment,
            availability: input.availability ?? { status: 'ready' },
        })),
        layout: 'wrap',
        capabilities: {
            text: true,
            references: true,
            attachments: true,
            submit: true,
        },
        state: {
            focused: false,
            editable: true,
            submittable: true,
            submitting: false,
            running: false,
        },
    };
}

function createComposerDocument(input: Readonly<{
    attachments: readonly ComposerAttachmentDraftV1[];
    snapshot: ComposerSnapshotV1 | null;
}>): Readonly<{
    composerDocument: NewSessionComposerDocument;
    captureSubmissionSnapshot: ReturnType<typeof vi.fn>;
    clearAcceptedSnapshot: ReturnType<typeof vi.fn>;
}> {
    const captureSubmissionSnapshot = vi.fn((_inputTextOverride?: string) => input.snapshot);
    const clearAcceptedSnapshot = vi.fn((_snapshot: ComposerSnapshotV1) => true);
    return {
        composerDocument: {
            ref: { kind: 'newSession', instanceId: 'new-session-composer-scope' },
            readScope: () => null,
            isCurrent: () => true,
            isReferenceSearchCurrent: () => true,
            revision: 7,
            attachments: input.attachments,
            structuredInputMentions: [],
            onStructuredInputMentionsChange: () => {},
            onExpressionAttachment: () => {},
            onDictationHandback: () => false,
            onComposerFocusChange: () => {},
            onComposerFocusRequestChange: () => {},
            onComposerBlurRequestChange: () => {},
            onComposerInputFlushRequestChange: () => {},
            onPromptPickerOpenRequestChange: () => {},
            flushComposerInput: () => {},
            onComposerActionBarLayoutChange: () => {},
            inputPersistence: {
                restoreToken: 'new-session-composer-scope',
                onSelectionChangePersist: () => {},
            },
            composerDecorations: [],
            composerInputLock: null,
            attachmentRowItems: [],
            hasSendableAttachments: input.attachments.length > 0,
            attachmentReadiness: { status: 'ready' },
            extraActionChips: [],
            beforeComposer: null,
            afterComposer: null,
            statusRegions: [],
            captureSubmissionSnapshot,
            clearAcceptedSnapshot,
            readCurrentDocumentSnapshot: () => input.snapshot,
        },
        captureSubmissionSnapshot,
        clearAcceptedSnapshot,
    };
}

function createLaunchAttempt(): NewSessionLaunchAttempt {
    return {
        attemptId: 'new-session-attempt-1',
        spawnNonce: 'new-session-spawn-1',
        scopeKey: 'server-a:account-a',
        createdSessionId: null,
        firstTurnLocalId: 'new-session-first-turn-1',
        attachmentMessageLocalId: 'new-session-attachment-local-1',
        configurationUpdatedAtMs: 0,
        status: 'created',
        prompt: {
            prompt: '',
            displayText: '',
            meta: null,
        },
        phaseErrors: {},
    };
}

describe('useNewSessionAttachmentsController (attachments.uploads)', () => {
    afterEach(standardCleanup);
    beforeEach(() => {
        clearAllNewSessionAttachmentDrafts();
        uploadAttachmentDraftsToSessionSpy.mockReset();
        followUpSpawnedSessionWithServerScopeSpy.mockReset();
        featureEnabledSpy.mockClear();
        workspaceReviewDraftsState.draftsByRootPath.clear();
        upsertWorkspaceReviewCommentDraftSpy.mockReset();
        deleteWorkspaceReviewCommentDraftSpy.mockReset();
        reviewDraftHandlerScopeSpy.mockReset();
        modalAlertSpy.mockReset();
        modalShowSpy.mockReset();
        resolveReviewCommentDraftAnchorsForPromptSpy.mockReset();
        resolveReviewCommentDraftAnchorsForPromptSpy.mockImplementation(async (input: {
            drafts: Array<Record<string, unknown>>;
        }) => input.drafts);
        readCachedSnapshotForMachinePathMock.mockReset();
        readCachedSnapshotForMachinePathMock.mockImplementation(() => null);
        deferOnWebSpy.mockReset();
        deferOnWebSpy.mockImplementation((callback: () => void) => callback());
    });

    it.each([true, false])('admits only reviewed files when the temporary launch flag is %s', async (isTemporaryComputer) => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-runner-folder-admission', isCreating: false,
            promptStore: createNewSessionPromptStore(''), handleCreateSession: vi.fn(),
            selectedProfileId: null, targetServerId: 'server-a', isTemporaryComputer,
        }));
        await act(async () => {
            hook.getCurrent().addWebFiles([], { sources: [
                { kind: 'folder', name: 'project', mimeType: 'inode/directory', entries: [] },
                { kind: 'memory', name: 'notes.txt', bytes: new Uint8Array([1]) },
            ] });
        });
        expect(hook.getCurrent().drafts.map(draft => draft.source.kind)).toEqual(
            isTemporaryComputer ? ['memory'] : ['folder', 'memory'],
        );
        if (isTemporaryComputer) {
            expect(hook.getCurrent().attachmentDropHint).toBeTruthy();
            expect(modalAlertSpy).toHaveBeenCalledWith(expect.any(String), hook.getCurrent().attachmentDropHint);
        } else {
            expect(hook.getCurrent().attachmentDropHint).toBeUndefined();
            expect(modalAlertSpy).not.toHaveBeenCalled();
        }
        await hook.unmount();
    });

    it('passes a live input text override through simple sends before prompt state catches up', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-live-text',
            isCreating: false,
            promptStore: createNewSessionPromptStore(''),
            handleCreateSession,
            selectedProfileId: null,
            targetServerId: 'server-a',
            baseActionChips: [],
        }));

        await act(async () => {
            hook.getCurrent().handleSend({ inputTextOverride: 'large live prompt' });
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(handleCreateSession).toHaveBeenCalledWith({ inputTextOverride: 'large live prompt' });
        await hook.unmount();
    });

    it('captures a legacy text-only prompt before the deferred create callback can observe a cleared store', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const promptStore = createNewSessionPromptStore('Ship the captured prompt');
        const handleCreateSession = vi.fn();
        let deferredCreate: (() => void) | null = null;
        deferOnWebSpy.mockImplementation((callback: () => void) => {
            deferredCreate = callback;
        });
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-legacy-text-capture',
            isCreating: false,
            promptStore,
            handleCreateSession,
            selectedProfileId: null,
            targetServerId: 'server-a',
            baseActionChips: [],
        }));

        await act(async () => {
            hook.getCurrent().handleSend();
            promptStore.setPrompt('');
            await flushHookEffects({ cycles: 1, turns: 1 });
            deferredCreate?.();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(handleCreateSession).toHaveBeenCalledWith({
            inputTextOverride: 'Ship the captured prompt',
        });
        await hook.unmount();
    });

    it('puts the message into the start itself when its computer does not exist yet', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        const { composerDocument } = createComposerDocument({
            attachments: [],
            snapshot: createComposerSnapshot({ text: 'First words', attachments: [] }),
        });
        // A machine Preset is chosen: the computer is made by this start, so none can be named here.
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            isCreating: false,
            promptStore: createNewSessionPromptStore('First words'),
            handleCreateSession,
            selectedProfileId: null,
            selectedMachineId: null,
            composerDocument,
        }));
        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        expect(handleCreateSession).toHaveBeenCalledTimes(1);
        const options = handleCreateSession.mock.calls[0]?.[0] as HandleCreateSessionOptions;
        expect(options.inputTextOverride).toBe('First words');
        // Nothing is left for this page to send later, so closing it loses nothing.
        expect(options.initialMessage).toBeUndefined();
        expect(options.afterCreated).toBeUndefined();
        await hook.unmount();
    });

    it.each([false, true])('holds the first Send for the committed Session and replays its exact input (with a Task Take: %s)', async (withTaskTake) => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        const firstTurn = 'First message for the copied Bot';
        const promptStore = createNewSessionPromptStore(firstTurn);
        const { composerDocument, clearAcceptedSnapshot } = createComposerDocument({
            attachments: [],
            snapshot: createComposerSnapshot({ text: firstTurn, attachments: [] }),
        });
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            isCreating: false,
            promptStore,
            handleCreateSession,
            selectedProfileId: null,
            selectedMachineId: 'target-machine',
            firstMessageRequiresSession: true,
            composerDocument,
        }));
        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        expect(handleCreateSession).toHaveBeenCalledTimes(1);
        const options = handleCreateSession.mock.calls[0]?.[0] as HandleCreateSessionOptions;
        expect(options.initialMessage).toBe('skip');
        if (!options.afterCreated) throw new Error('expected the committed Session continuation');
        expect(followUpSpawnedSessionWithServerScopeSpy).not.toHaveBeenCalled();
        followUpSpawnedSessionWithServerScopeSpy.mockRejectedValueOnce(new Error('response lost'));
        const launchAttempt = createLaunchAttempt();
        const attachment = TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1;
        const taskValue = { entryRef: { entryKey: 'the-taken-task', scopeKey: 'account-a' } };
        const target = { sessionId: 'copied-bot', sessionTarget: { serverId: 'server-a', accountId: 'account-a', sessionId: 'copied-bot' },
            effectiveSpawnServerId: 'server-a', launchAttempt,
            ...(withTaskTake ? { taskTakeReceipt: {
                action: { pluginId: attachment.pluginId, localId: TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1 },
                result: { firstMessageAttachment: { attachmentLocalId: attachment.localId,
                    value: { key: 'the-taken-task', value: taskValue, presentation: { label: 'The exact Task' } } } },
            } } : {}),
        };
        await expect(options.afterCreated(target)).rejects.toThrow('response lost');
        expect(promptStore.getPrompt()).toBe(firstTurn);
        await options.afterCreated(target);
        expect(followUpSpawnedSessionWithServerScopeSpy.mock.calls).toEqual([
            [expect.objectContaining({ sessionId: 'copied-bot', initialMessageText: firstTurn, messageLocalId: launchAttempt.firstTurnLocalId })],
            [expect.objectContaining({ sessionId: 'copied-bot', initialMessageText: firstTurn, messageLocalId: launchAttempt.firstTurnLocalId })],
        ]);
        await act(async () => {
            options.onAfterCreatedSettled?.({ status: 'accepted', sessionId: 'copied-bot' });
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        if (withTaskTake) {
            const [first, replay] = followUpSpawnedSessionWithServerScopeSpy.mock.calls;
            expect(first).toEqual(replay);
            expect(first?.[0]).toMatchObject({ metaOverrides: { happierStructuredInputV1: {
                composerAttachments: [expect.objectContaining({ attachment, value: taskValue })],
            } } });
        }
        expect(clearAcceptedSnapshot).toHaveBeenCalledTimes(1);
        await hook.unmount();
    });

    it('routes a text-only mounted Composer through one coordinator admission and preserves text edited before acceptance', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const promptStore = createNewSessionPromptStore('Original text-only first turn');
        const handleCreateSession = vi.fn();
        const canSubmitRef = { current: true };
        const mountedComposerDocument = { current: null as NewSessionComposerDocument | null };
        const hook = await renderHook(() => {
            mountedComposerDocument.current = useNewSessionComposerDocument({
                promptStore,
                persistedAttachments: [],
                composerAttachmentEntriesById: {},
                scopeKey: 'server-a/account-a',
                canSubmitRef,
                isSubmitting: false,
            });
            return useNewSessionAttachmentsController({
                flowId: 'flow-text-only-composer',
                isCreating: false,
                promptStore,
                handleCreateSession,
                selectedProfileId: null,
                targetServerId: 'server-a',
                selectedMachineId: 'machine-a',
                baseActionChips: [],
                composerDocument: mountedComposerDocument.current,
            });
        });

        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(handleCreateSession).toHaveBeenCalledTimes(1);
        expect(handleCreateSession).toHaveBeenCalledWith(expect.objectContaining({
            inputTextOverride: 'Original text-only first turn',
            onAfterCreatedSettled: expect.any(Function),
            deferAcceptedDraftClearToDocument: true,
        }));

        const createOptions = handleCreateSession.mock.calls[0]?.[0] as HandleCreateSessionOptions | undefined;
        const onAfterCreatedSettled = createOptions?.onAfterCreatedSettled;
        const composerDocument = mountedComposerDocument.current;
        if (!onAfterCreatedSettled || !composerDocument) {
            throw new Error('expected coordinator-owned New Session admission callbacks');
        }
        expect(createOptions?.afterCreated).toBeUndefined();
        expect(createOptions?.temporaryComputerSubmission).toBeUndefined();

        await act(async () => {
            promptStore.setPrompt('Newer text typed before acceptance');
            await flushHookEffects({ cycles: 1, turns: 1 });
            onAfterCreatedSettled({ status: 'accepted', sessionId: 'session-text-only' });
            await Promise.resolve();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(followUpSpawnedSessionWithServerScopeSpy).not.toHaveBeenCalled();
        expect(promptStore.getPrompt()).toBe('Newer text typed before acceptance');
        expect(composerDocument.captureSubmissionSnapshot()?.text).toBe('Newer text typed before acceptance');
        await hook.unmount();
    });

    it('sends a tray-only first-turn file after a synced draft drops an earlier attachment chip', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const promptStore = createNewSessionPromptStore('');
        const handleCreateSession = vi.fn<(options?: HandleCreateSessionOptions) => void>();
        const canSubmitRef = { current: true };
        const hook = await renderHook(() => {
            const document = useNewSessionComposerDocument({
                promptStore, persistedAttachments: [], composerAttachmentEntriesById: {},
                scopeKey: 'server-a/account-a', canSubmitRef, isSubmitting: false,
            });
            const controller = useNewSessionAttachmentsController({
                flowId: 'flow-attachment-replacement', isCreating: false, promptStore,
                handleCreateSession, targetServerId: 'server-a', selectedMachineId: 'machine-a',
                selectedProfileId: null, baseActionChips: [], composerDocument: document,
            });
            return { document, controller };
        });
        uploadAttachmentDraftsToSessionSpy.mockResolvedValue({
            success: true, path: '.happier/uploads/tray.txt', sizeBytes: 4, sha256: 'a'.repeat(64),
            attachmentHandle: { v: 1, sessionId: 'session-replacement', id: 'issued-tray' },
        });

        await act(async () => {
            const { document, controller } = hook.getCurrent();
            const [file] = controller.addWebFiles([new File(['old'], 'old.txt')], { inline: true });
            const ref = buildMentionRefV1('attachment', file!.id);
            const token = formatInlineReferenceTokenV1({ label: 'old.txt', ref });
            promptStore.setPrompt(token);
            document.onStructuredInputMentionsChange([{
                kind: MENTION_KIND_V1.file, ref, tokenText: token, label: 'old.txt', start: 0, end: token.length,
            }]);
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        expect(hook.getCurrent().document.captureSubmissionSnapshot()?.references).toHaveLength(1);
        await act(async () => {
            promptStore.setPrompt('Use the tray file');
            hook.getCurrent().document.onStructuredInputMentionsChange([]);
            hook.getCurrent().controller.addWebFiles([new File(['tray'], 'tray.txt')]);
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        await act(async () => {
            hook.getCurrent().controller.handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        const creation = handleCreateSession.mock.calls[0]?.[0];
        const afterCreated = creation?.afterCreated;
        if (!afterCreated || !creation?.onAfterCreatedSettled) throw new Error('expected the first-turn follow-up');
        await act(async () => {
            const sessionTarget = { serverId: 'server-a', accountId: 'account-a', sessionId: 'session-replacement' };
            await afterCreated({ sessionId: sessionTarget.sessionId, sessionTarget, effectiveSpawnServerId: sessionTarget.serverId,
                launchAttempt: createLaunchAttempt() });
            creation.onAfterCreatedSettled?.({ status: 'accepted', sessionId: sessionTarget.sessionId });
        });
        expect(uploadAttachmentDraftsToSessionSpy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            file: expect.objectContaining({ kind: 'web', file: expect.objectContaining({ name: 'tray.txt' }) }),
        }));
        expect(followUpSpawnedSessionWithServerScopeSpy).toHaveBeenCalledWith(expect.objectContaining({
            initialMessageText: 'Use the tray file',
            metaOverrides: { happierStructuredInputV1: { v: 1, sessionAttachments: [
                { v: 1, sessionId: 'session-replacement', id: 'issued-tray' },
            ] } },
        }));
        await hook.unmount();
    });

    it('retains Temporary Computer settlement when a stale Machine selection remains', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        const { composerDocument } = createComposerDocument({
            attachments: [],
            snapshot: createComposerSnapshot({ text: 'Temporary first turn', attachments: [] }),
        });
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            isCreating: false,
            promptStore: createNewSessionPromptStore('Temporary first turn'),
            handleCreateSession,
            selectedProfileId: null,
            selectedMachineId: 'stale-machine',
            isTemporaryComputer: true,
            composerDocument,
        }));
        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        expect(handleCreateSession).toHaveBeenCalledWith(expect.objectContaining({
            initialMessage: 'skip',
            temporaryComputerSubmission: expect.any(Object),
            afterCreated: expect.any(Function),
        }));
        const afterCreated = (handleCreateSession.mock.calls[0]?.[0] as HandleCreateSessionOptions).afterCreated;
        await act(async () => {
            await afterCreated?.({
                sessionId: 'temporary-session',
                sessionTarget: { serverId: 'server-a', accountId: 'account-a', sessionId: 'temporary-session' },
                effectiveSpawnServerId: 'server-a',
                launchAttempt: createLaunchAttempt(),
                preuploadedAttachments: [],
            });
        });
        expect(followUpSpawnedSessionWithServerScopeSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'temporary-session',
            messageLocalId: 'new-session-first-turn-1',
        }));
        await hook.unmount();
    });

    it('alerts and keeps the New Session draft before creating a Session when an attachment is missing', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        const ref = buildMentionRefV1('attachment', 'missing-upload');
        const token = formatInlineReferenceTokenV1({ label: 'missing.png', ref });
        const prose = 'Review ';
        const text = prose + token;
        const snapshot = createComposerSnapshot({
            text, attachments: [],
            references: [{ kind: MENTION_KIND_V1.file, ref, token, start: prose.length, end: text.length, label: 'missing.png' }],
        });
        const { composerDocument, clearAcceptedSnapshot } = createComposerDocument({ attachments: [], snapshot });
        const promptStore = createNewSessionPromptStore(text);
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-missing-upload', isCreating: false, promptStore, handleCreateSession,
            selectedProfileId: 'profile-work', targetServerId: 'server-a', selectedMachineId: 'machine-a',
            baseActionChips: [], composerDocument,
        }));
        try {
            await act(async () => {
                hook.getCurrent().handleSend();
                await flushHookEffects({ cycles: 1, turns: 1 });
            });
            expect(handleCreateSession).not.toHaveBeenCalled();
            expect(clearAcceptedSnapshot).not.toHaveBeenCalled();
            expect(modalAlertSpy).toHaveBeenCalledExactlyOnceWith(
                'composerReferences.attachmentNotAvailableHere', 'composerReferences.attachmentNotAvailableHereDetail',
            );
        } finally {
            await hook.unmount();
        }
    });

    it('admits one detached New Session Composer snapshot before exact document clearing', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        const composerAttachment = {
            v: 1,
            instanceId: 'issue-42',
            attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42',
            value: { issueId: 42 },
            presentation: {
                label: 'Issue #42',
                typeLabel: 'Issue',
            },
        } satisfies ComposerAttachmentDraftV1;
        const snapshot = createComposerSnapshot({
            text: 'Check @issue',
            attachments: [composerAttachment],
            references: [{
                kind: 'partner.reference',
                ref: 'partner:issue-42',
                token: '@issue',
                start: 6,
                end: 12,
                label: 'Issue #42',
            }],
        });
        const {
            composerDocument,
            captureSubmissionSnapshot,
            clearAcceptedSnapshot,
        } = createComposerDocument({
            attachments: [composerAttachment],
            snapshot,
        });
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-composer-attachment',
            isCreating: false,
            promptStore: createNewSessionPromptStore('Check @issue'),
            handleCreateSession,
            selectedProfileId: 'profile-work',
            targetServerId: 'server-a',
            selectedMachineId: 'machine-a',
            baseActionChips: [],
            composerDocument,
        }));

        await act(async () => {
            hook.getCurrent().handleSend({
                structuredInputMetaOverrides: {
                    legacyOptionContext: { preserve: true },
                    happierStructuredInputV1: {
                        v: 1,
                        mentions: [{
                            kind: 'partner.reference',
                            ref: 'partner:issue-42',
                            token: '@issue',
                            start: 6,
                            end: 12,
                            label: 'Issue #42',
                        }],
                    },
                },
            });
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(captureSubmissionSnapshot).toHaveBeenCalledWith(undefined);
        expect(handleCreateSession).toHaveBeenCalledWith(expect.objectContaining({
            inputTextOverride: 'Check @issue',
            initialInputStructuredInput: {
                v: 1,
                mentions: [{ kind: 'partner.reference', ref: 'partner:issue-42', token: '@issue', label: 'Issue #42' }],
                composerAttachments: [composerAttachment],
            },
            onAfterCreatedSettled: expect.any(Function),
            deferAcceptedDraftClearToDocument: true,
        }));

        const createOptions = handleCreateSession.mock.calls[0]?.[0] as HandleCreateSessionOptions | undefined;
        const onAfterCreatedSettled = createOptions?.onAfterCreatedSettled;
        if (!onAfterCreatedSettled) {
            throw new Error('expected canonical New Session admission callbacks');
        }
        expect(createOptions?.afterCreated).toBeUndefined();
        await act(async () => {
            expect(clearAcceptedSnapshot).not.toHaveBeenCalled();
            onAfterCreatedSettled({ status: 'accepted', sessionId: 'session-1' });
            await Promise.resolve();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(followUpSpawnedSessionWithServerScopeSpy).not.toHaveBeenCalled();
        expect(clearAcceptedSnapshot).toHaveBeenCalledWith(expect.objectContaining({
            ref: { kind: 'newSession', instanceId: 'new-session-composer-scope' },
            revision: 7,
            text: 'Check @issue',
            attachments: [{
                ...composerAttachment,
                availability: { status: 'ready' },
            }],
        }));
        // The document owner associates its field-currentness capture with
        // this exact object. Admission receives a detached clone, but accepted
        // clearing must keep the original capture identity rather than feeding
        // the clone back into that owner.
        expect(clearAcceptedSnapshot.mock.calls[0]?.[0]).toBe(snapshot);
        await hook.unmount();
    });

    it('carries the submitted issue into the deferred start and retries the same first turn', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const { TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1 } = await import('@happier-dev/triage-protocol/v1');
        const handleCreateSession = vi.fn();
        const source = { pluginId: 'acme.ledger', localId: 'ledger' };
        const composerAttachment = {
            v: 1,
            instanceId: 'issue-42',
            attachment: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1,
            key: '42',
            value: {
                v: 1,
                entryRef: { source, kindId: 'ticket', collisionScope: 'acme/ledger', entryId: '42' },
                sourceInstance: { source, sourceInstanceId: 'b6226e41-f641-4c38-9af0-f08551555070' },
            },
            presentation: { label: 'Issue #42', typeLabel: 'Issue' },
        } satisfies ComposerAttachmentDraftV1;
        const { composerDocument, clearAcceptedSnapshot } = createComposerDocument({
            attachments: [composerAttachment],
            snapshot: createComposerSnapshot({ text: '', attachments: [composerAttachment] }),
        });
        followUpSpawnedSessionWithServerScopeSpy
            .mockRejectedValueOnce(new Error('first generic follow-up failed'))
            .mockResolvedValueOnce(undefined);
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-composer-attachment-retry',
            isTemporaryComputer: true,
            isCreating: false,
            promptStore: createNewSessionPromptStore(''),
            handleCreateSession,
            selectedProfileId: null,
            targetServerId: 'server-a',
            baseActionChips: [],
            composerDocument,
        }));

        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        const createOptions = handleCreateSession.mock.calls[0]?.[0] as HandleCreateSessionOptions | undefined;
        expect(createOptions).toMatchObject({
            initialMessage: 'skip',
            deferredIssueReviewerAttachments: [composerAttachment],
        });
        const afterCreated = createOptions?.afterCreated;
        const onAfterCreatedSettled = createOptions?.onAfterCreatedSettled;
        if (!afterCreated || !onAfterCreatedSettled) {
            throw new Error('expected canonical New Session admission callbacks');
        }
        const launchAttempt = createLaunchAttempt();
        await expect(afterCreated({
            sessionId: 'session-created',
            effectiveSpawnServerId: 'server-a',
            sessionTarget: { serverId: 'server-a', accountId: 'account-a', sessionId: 'session-created' },
            launchAttempt,
        })).rejects.toThrow('first generic follow-up failed');
        await afterCreated({
            sessionId: 'session-created',
            effectiveSpawnServerId: 'server-a',
            sessionTarget: { serverId: 'server-a', accountId: 'account-a', sessionId: 'session-created' },
            launchAttempt,
        });
        await act(async () => {
            onAfterCreatedSettled({ status: 'accepted', sessionId: 'session-created' });
            await Promise.resolve();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(followUpSpawnedSessionWithServerScopeSpy).toHaveBeenCalledTimes(2);
        for (const [input] of followUpSpawnedSessionWithServerScopeSpy.mock.calls) {
            expect(input).toEqual(expect.objectContaining({
                sessionId: 'session-created',
                messageLocalId: launchAttempt.firstTurnLocalId,
            }));
        }
        expect(clearAcceptedSnapshot).toHaveBeenCalledTimes(1);
        await hook.unmount();
    });

    it('retains a Composer attachment after automation rejects it, then clears that exact snapshot for a later ordinary New Session admission', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        const composerAttachment = {
            v: 1,
            instanceId: 'issue-42',
            attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42',
            value: { issueId: 42 },
            presentation: {
                label: 'Issue #42',
                typeLabel: 'Issue',
            },
        } satisfies ComposerAttachmentDraftV1;
        const snapshot = createComposerSnapshot({ text: 'Check @issue', attachments: [composerAttachment] });
        const {
            composerDocument,
            clearAcceptedSnapshot,
        } = createComposerDocument({
            attachments: [composerAttachment],
            snapshot,
        });
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-composer-attachment-automation-rejected',
            isCreating: false,
            promptStore: createNewSessionPromptStore('Check @issue'),
            handleCreateSession,
            selectedProfileId: null,
            targetServerId: 'server-a',
            baseActionChips: [],
            composerDocument,
        }));

        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        const rejectedOptions = handleCreateSession.mock.calls[0]?.[0] as HandleCreateSessionOptions | undefined;
        expect(rejectedOptions).toEqual(expect.objectContaining({
            inputTextOverride: 'Check @issue',
            onAfterCreatedSettled: expect.any(Function),
        }));
        rejectedOptions?.onAfterCreatedSettled?.({ status: 'rejected' });
        await act(async () => {
            await Promise.resolve();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        expect(clearAcceptedSnapshot).not.toHaveBeenCalled();

        handleCreateSession.mockClear();
        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        const ordinarySessionOptions = handleCreateSession.mock.calls[0]?.[0] as HandleCreateSessionOptions | undefined;
        const onAfterCreatedSettled = ordinarySessionOptions?.onAfterCreatedSettled;
        if (!onAfterCreatedSettled) throw new Error('expected ordinary New Session admission callbacks');
        await act(async () => {
            onAfterCreatedSettled({ status: 'accepted', sessionId: 'session-ordinary' });
            await Promise.resolve();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(clearAcceptedSnapshot).toHaveBeenCalledWith(expect.objectContaining({
            text: 'Check @issue',
            attachments: [{
                ...composerAttachment,
                availability: { status: 'ready' },
            }],
        }));
        await hook.unmount();
    });

    it('retains a contentless Composer snapshot when New Session admission is rejected', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        const composerAttachment = {
            v: 1,
            instanceId: 'issue-42',
            attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42',
            value: { issueId: 42 },
            presentation: {
                label: 'Issue #42',
                typeLabel: 'Issue',
            },
        } satisfies ComposerAttachmentDraftV1;
        const {
            composerDocument,
            clearAcceptedSnapshot,
        } = createComposerDocument({
            attachments: [composerAttachment],
            snapshot: createComposerSnapshot({ text: '', attachments: [composerAttachment] }),
        });
        followUpSpawnedSessionWithServerScopeSpy.mockRejectedValueOnce(new Error('follow-up failed'));
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-composer-attachment-failure',
            isTemporaryComputer: true,
            isCreating: false,
            promptStore: createNewSessionPromptStore(''),
            handleCreateSession,
            selectedProfileId: null,
            targetServerId: 'server-a',
            baseActionChips: [],
            composerDocument,
        }));

        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        const createOptions = handleCreateSession.mock.calls[0]?.[0] as HandleCreateSessionOptions | undefined;
        const afterCreated = createOptions?.afterCreated;
        const onAfterCreatedSettled = createOptions?.onAfterCreatedSettled;
        if (!afterCreated || !onAfterCreatedSettled) {
            throw new Error('expected canonical New Session admission callbacks');
        }
        await expect(afterCreated({
            sessionId: 'session-1',
            effectiveSpawnServerId: 'server-a',
            sessionTarget: { serverId: 'server-a', accountId: 'account-a', sessionId: 'session-1' },
            launchAttempt: createLaunchAttempt(),
        })).rejects.toThrow('follow-up failed');
        onAfterCreatedSettled({ status: 'rejected' });
        await act(async () => {
            await Promise.resolve();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(followUpSpawnedSessionWithServerScopeSpy).toHaveBeenCalledWith({
            sessionId: 'session-1',
            targetServerId: 'server-a',
            initialMessageText: '',
            displayText: undefined,
            messageLocalId: 'new-session-first-turn-1',
            profileId: null,
            metaOverrides: {
                happierStructuredInputV1: {
                    v: 1,
                    composerAttachments: [composerAttachment],
                },
            },
        });
        expect(clearAcceptedSnapshot).not.toHaveBeenCalled();
        await hook.unmount();
    });

    it.each([
        ['unavailable', { status: 'unavailable' }],
        ['invalid', { status: 'invalid' }],
    ] as const)('refuses a %s Composer attachment before New Session admission while retaining the draft', async (
        _availabilityStatus,
        availability,
    ) => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        const composerAttachment = {
            v: 1,
            instanceId: 'issue-42',
            attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42',
            value: { issueId: 42 },
            presentation: {
                label: 'Issue #42',
                typeLabel: 'Issue',
            },
        } satisfies ComposerAttachmentDraftV1;
        const snapshot = createComposerSnapshot({
            text: 'Keep this New Session draft',
            attachments: [composerAttachment],
            availability,
        });
        const {
            composerDocument,
            captureSubmissionSnapshot,
            clearAcceptedSnapshot,
        } = createComposerDocument({
            attachments: [composerAttachment],
            snapshot,
        });
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: `flow-composer-${_availabilityStatus}-blocked`,
            isCreating: false,
            promptStore: createNewSessionPromptStore(''),
            handleCreateSession,
            selectedProfileId: null,
            targetServerId: 'server-a',
            baseActionChips: [],
            composerDocument,
        }));

        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(captureSubmissionSnapshot).toHaveBeenCalledWith(undefined);
        expect(handleCreateSession).not.toHaveBeenCalled();
        expect(clearAcceptedSnapshot).not.toHaveBeenCalled();
        expect(modalAlertSpy).toHaveBeenCalledWith('common.error', 'common.unavailable');
        expect(captureSubmissionSnapshot.mock.results[0]?.value).toMatchObject({
            text: 'Keep this New Session draft',
            attachments: [expect.objectContaining({ availability })],
        });
        await hook.unmount();
    });

    it('reports a typed failure when a semantic Composer document cannot capture its snapshot', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        const composerAttachment = {
            v: 1,
            instanceId: 'issue-42',
            attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42',
            value: { issueId: 42 },
            presentation: {
                label: 'Issue #42',
                typeLabel: 'Issue',
            },
        } satisfies ComposerAttachmentDraftV1;
        const { composerDocument, captureSubmissionSnapshot } = createComposerDocument({
            attachments: [composerAttachment],
            snapshot: null,
        });
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-composer-snapshot-unavailable',
            isCreating: false,
            promptStore: createNewSessionPromptStore(''),
            handleCreateSession,
            selectedProfileId: null,
            targetServerId: 'server-a',
            baseActionChips: [],
            composerDocument,
        }));

        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(captureSubmissionSnapshot).toHaveBeenCalledWith(undefined);
        expect(handleCreateSession).not.toHaveBeenCalled();
        const details = modalAlertSpy.mock.lastCall?.[2]?.find((button: { quiet?: boolean }) => button.quiet);
        expect(details).toBeDefined();
        details.onPress();
        expect(modalAlertSpy.mock.lastCall?.[1]).toContain('composer_submission_unavailable');
        // Technical details name the refusing fact, not only the generic code.
        expect(modalAlertSpy.mock.lastCall?.[1]).toContain('snapshot_unavailable');
        await hook.unmount();
    });

    it('admits a seeded draft when only its plugin presentation refreshes', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn<(options?: HandleCreateSessionOptions) => void>();
        const promptStore = createNewSessionPromptStore('Investigate the captured database request');
        const canSubmitRef = { current: true };
        let phase: 'idle' | 'ready' = 'idle';
        const hook = await renderHook(() => {
            const composerDocument = useNewSessionComposerDocument({
                scopeKey: 'investigation', promptStore, persistedAttachments: [],
                composerAttachmentEntriesById: {}, canSubmitRef, isSubmitting: false,
                composerPluginProjection: { machineId: 'machine-a', serverId: 'server-a', phase, inputs: null },
            });
            return useNewSessionAttachmentsController({
                composerDocument, isCreating: false, promptStore, handleCreateSession,
                selectedProfileId: null, targetServerId: 'server-a', selectedMachineId: 'machine-a',
            });
        });
        const send = hook.getCurrent().handleSend;
        phase = 'ready';
        await hook.rerender();
        await act(async () => {
            send();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        const submitted = handleCreateSession.mock.lastCall?.[0];
        expect(submitted?.inputTextOverride).toBe(promptStore.getPrompt());
        expect(modalAlertSpy).not.toHaveBeenCalled();
        await act(async () => { submitted?.onAfterCreatedSettled?.({ status: 'accepted', sessionId: 'started' }); });
        expect(promptStore.getPrompt()).toBe('');
        await hook.unmount();
    });

    it('names the unavailable plugin attachment when Send is pressed before its Machine admits it', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        await prepareSessionDraftPersistenceStorage();
        const handleCreateSession = vi.fn<(options?: HandleCreateSessionOptions) => void>();
        const promptStore = createNewSessionPromptStore('Read the attached issue');
        const hook = await renderHook(() => {
            const composerDocument = useNewSessionComposerDocument({
                draftId: 'draft-seeded-issue', draftScope: { serverId: 'server-a', accountId: 'account-a' },
                scopeKey: 'server-a/account-a', promptStore, persistedAttachments: [],
                // The seeded issue is waiting for a Machine projection that does not offer it (yet).
                persistedAttachmentSeeds: [{
                    instanceId: 'seed-issue', pluginId: 'acme.issues', attachmentLocalId: 'issue',
                    value: { key: '42', value: { issueId: 42 }, presentation: { label: 'Issue #42' } },
                }],
                composerAttachmentEntriesById: {}, canSubmitRef: { current: true }, isSubmitting: false,
            });
            return useNewSessionAttachmentsController({
                composerDocument, isCreating: false, promptStore, handleCreateSession,
                selectedProfileId: null, targetServerId: 'server-a', selectedMachineId: 'machine-a',
            });
        });
        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        expect(handleCreateSession).not.toHaveBeenCalled();
        // The owner already knows which fact is missing; it is not a generic submission refusal.
        expect(modalAlertSpy).toHaveBeenCalledWith('common.error', 'common.unavailable');
        await hook.unmount();
    });

    it('releases a mounted deleted draft and does not republish its sources after a later update', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        await prepareSessionDraftPersistenceStorage();
        const scope = { serverId: 'server-a', accountId: 'account-a' };
        const draftId = '00000000-0000-4000-8000-000000000804';
        const flowId = resolveNewSessionDraftAttachmentFlowId(draftId);
        const values = new Map<string, string>();
        const repository = createSessionDraftRepository({
            storage: { getString: (key) => values.get(key), getAllKeys: () => [...values.keys()], set: (key, value) => { values.set(key, value); }, delete: (key) => { values.delete(key); } },
            scope, syncEnabled: false,
            cipher: { seal: async () => { throw new Error('local deletion needs no encryption'); }, open: async () => null },
        });
        repository.writeNewSessionDraft({ scope, draftId, patch: { text: 'delete me' }, materializationIntent: 'userEdit' });
        writeNewSessionAttachmentDrafts(flowId, [{ id: 'file', status: 'pending', source: { kind: 'memory', bytes: new Uint8Array([1]), name: 'file.txt' } }], scope);
        const promptStore = createNewSessionPromptStore('');
        const hook = await renderHook(() => {
            const composerDocument = useNewSessionComposerDocument({
                draftId, draftScope: scope, scopeKey: 'deleted-draft-scope', promptStore,
                persistedAttachments: [], composerAttachmentEntriesById: {},
                canSubmitRef: { current: true }, isSubmitting: false,
            });
            return useNewSessionAttachmentsController({
                flowId, composerDocument, isCreating: false, promptStore,
                handleCreateSession: vi.fn(), selectedProfileId: null, targetServerId: 'server-a',
            });
        });
        expect(hook.getCurrent().drafts).toHaveLength(1);
        await act(async () => {
            await expect(repository.deleteSessionDraft({ scope, address: { kind: 'newSession', draftId } })).resolves.toBe(true);
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        expect(hook.getCurrent().drafts).toEqual([]);
        expect(readNewSessionAttachmentDrafts(flowId, scope)).toEqual([]);
        // An in-flight picker can still finish before navigation unmounts the
        // old controller. It cannot reacquire custody of the deleted flow.
        await act(async () => {
            hook.getCurrent().addPickedAttachments([{ kind: 'native', uri: 'file:///tmp/late.txt', name: 'late.txt' }]);
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        await hook.rerender();
        expect(hook.getCurrent().drafts).toEqual([]);
        expect(readNewSessionAttachmentDrafts(flowId, scope)).toEqual([]);
        await hook.unmount();
    });

    it('restores attachment drafts when the new-session flow remounts with the same flow id', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();

        const first = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-1',
            isCreating: false,
            promptStore: createNewSessionPromptStore(''),
            handleCreateSession,
            selectedProfileId: null,
            targetServerId: 'server-a',
            baseActionChips: [],
        }));

        const picked: readonly PickedAttachment[] = [{
            kind: 'native',
            uri: 'file:///tmp/note.txt',
            name: 'note.txt',
            sizeBytes: 12,
            mimeType: 'text/plain',
        }];

        await act(async () => {
            first.getCurrent().addPickedAttachments(picked);
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(first.getCurrent().drafts).toHaveLength(1);
        expect(first.getCurrent().agentInputAttachments).toEqual([
            expect.objectContaining({ label: 'note.txt', status: 'pending' }),
        ]);

        await first.unmount();

        const second = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-1',
            isCreating: false,
            promptStore: createNewSessionPromptStore(''),
            handleCreateSession,
            selectedProfileId: null,
            targetServerId: 'server-a',
            baseActionChips: [],
        }));

        expect(second.getCurrent().drafts).toHaveLength(1);
        expect(second.getCurrent().agentInputAttachments).toEqual([
            expect.objectContaining({ label: 'note.txt', status: 'pending' }),
        ]);
    });

    it('does not clear stored attachment drafts during a transient disabled feature decision', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();

        const first = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-feature-loading',
            isCreating: false,
            promptStore: createNewSessionPromptStore(''),
            handleCreateSession,
            selectedProfileId: null,
            targetServerId: 'server-a',
            baseActionChips: [],
        }));

        await act(async () => {
            first.getCurrent().addPickedAttachments([{
                kind: 'native',
                uri: 'file:///tmp/note.txt',
                name: 'note.txt',
                sizeBytes: 12,
                mimeType: 'text/plain',
            }]);
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        await first.unmount();

        featureEnabledSpy.mockImplementation((featureId: string) => (
            featureId === 'attachments.uploads' ? false : featureId === 'files.reviewComments'
        ));

        try {
            const disabled = await renderHook(() => useNewSessionAttachmentsController({
                flowId: 'flow-feature-loading',
                isCreating: false,
                promptStore: createNewSessionPromptStore(''),
                handleCreateSession,
                selectedProfileId: null,
                targetServerId: 'server-a',
                baseActionChips: [],
            }));
            await disabled.unmount();

            expect(readNewSessionAttachmentDrafts('flow-feature-loading')).toEqual([
                expect.objectContaining({ status: 'pending' }),
            ]);
        } finally {
            featureEnabledSpy.mockImplementation((featureId: string) => featureId === 'attachments.uploads');
        }
    });

    it('refuses to send staged attachments using bundled Factory Cloud behavior and keeps the draft', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const { resolveAgentUiBehavior } = await import('@/agents/registry/registryUiBehavior');
        const { translateAgentCloudLabel } = await import('@/agents/registry/agentCloudDeclarationPresentation');
        const handleCreateSession = vi.fn();
        const promptStore = createNewSessionPromptStore('Investigate this issue');
        let textOnlyReason: string | undefined;
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-factory-cloud-text', isCreating: false, promptStore,
            handleCreateSession, selectedProfileId: null, targetServerId: 'server-b', textOnlyReason,
        }));
        try {
            await act(async () => {
                hook.getCurrent().addPickedAttachments([{
                    kind: 'native', uri: 'file:///tmp/note.txt', name: 'note.txt', sizeBytes: 12, mimeType: 'text/plain',
                }]);
                await flushHookEffects({ cycles: 1, turns: 1 });
            });
            const cloudBehavior = resolveAgentUiBehavior('droid');
            const textOnlyKey = cloudBehavior.cloud?.textOnlyKey;
            textOnlyReason = textOnlyKey ? translateAgentCloudLabel(cloudBehavior)(textOnlyKey) : undefined;
            await hook.rerender();
            await act(async () => {
                hook.getCurrent().handleSend();
                await flushHookEffects({ cycles: 1, turns: 1 });
            });
            expect(handleCreateSession).not.toHaveBeenCalled();
            expect(modalAlertSpy).toHaveBeenCalledWith('common.error', expect.any(String));
            expect(hook.getCurrent().drafts).toEqual([expect.objectContaining({ status: 'pending' })]);
            expect(hook.getCurrent().attachmentsUploadsEnabled).toBe(false);

            textOnlyReason = undefined;
            await hook.rerender();
            await act(async () => {
                hook.getCurrent().handleSend();
                await flushHookEffects({ cycles: 1, turns: 1 });
            });
            expect(handleCreateSession).toHaveBeenCalledWith(expect.objectContaining({ initialMessage: 'skip' }));
        } finally { await hook.unmount(); }
    });

    it('triggers the web file picker exactly once when the attachment chip is pressed', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const originalOs = Platform.OS;
        (Platform as any).OS = 'web';

        try {
            const handleCreateSession = vi.fn();
            const hook = await renderHook(() => useNewSessionAttachmentsController({
                flowId: 'flow-pick-once',
                isCreating: false,
                promptStore: createNewSessionPromptStore(''),
                handleCreateSession,
                selectedProfileId: null,
                targetServerId: 'server-a',
                baseActionChips: [],
            }));

            const openFiles = vi.fn(() => undefined);
            const open = vi.fn(() => undefined);
            const openImages = vi.fn(() => undefined);
            hook.getCurrent().filePickerRef.current = {
                openFiles,
                open,
                openImages,
            } as any;

            const attachmentChip = hook.getCurrent().actionChips.find((chip) => chip.key === 'attachments-add');
            expect(attachmentChip).toBeTruthy();

            const rendered = attachmentChip!.render({
                chipStyle: () => ({}),
                showLabel: true,
                iconColor: '#000',
                textStyle: {},
                countTextStyle: {},
                chipAnchorRef: { current: null },
                popoverAnchorRef: { current: null },
                toggleCollapsedPopover: vi.fn(),
            }) as React.ReactElement<{ onPress?: () => void }>;

            rendered.props.onPress?.();

            expect(openFiles).toHaveBeenCalledTimes(1);
            expect(open).not.toHaveBeenCalled();
        } finally {
            (Platform as any).OS = originalOs;
        }
    });

    it.each([
        { text: 'Investigate this bug' },
        { text: '' },
        { text: '/crew read notes.txt', planFirstText: 'read notes.txt' },
    ])('uploads and sends the staged file with prompt $text', async ({ text, planFirstText }) => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        uploadAttachmentDraftsToSessionSpy.mockResolvedValue({
            success: true,
            path: '.happier/uploads/note.txt', sizeBytes: 12, sha256: 'a'.repeat(64),
            attachmentHandle: { v: 1, sessionId: 'session-1', id: 'issued-note' },
        });

        const promptStore = createNewSessionPromptStore('Investigate this bug');
        const { composerDocument } = createComposerDocument({ attachments: [], snapshot: createComposerSnapshot({ text, attachments: [] }) });
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-success',
            composerDocument,
            isCreating: false,
            promptStore,
            handleCreateSession,
            selectedProfileId: 'profile-work',
            targetServerId: 'server-b',
            baseActionChips: [],
        }));

        await act(async () => {
            hook.getCurrent().addPickedAttachments([{
                kind: 'native',
                uri: 'file:///tmp/note.txt',
                name: 'note.txt',
                sizeBytes: 12,
                mimeType: 'text/plain',
            }]);
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        await act(async () => {
            promptStore.setPrompt(text);
            expect(hook.getCurrent().drafts).toHaveLength(1);
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(handleCreateSession).toHaveBeenCalledWith(expect.objectContaining({
            initialMessage: 'skip',
            afterCreated: expect.any(Function),
        }));

        const afterCreated = handleCreateSession.mock.calls[0]?.[0]?.afterCreated;
        expect(typeof afterCreated).toBe('function');

        await act(async () => {
            await afterCreated({
                sessionId: 'session-1',
                effectiveSpawnServerId: 'server-a',
                planFirstText,
                sessionTarget: { serverId: 'server-a', accountId: 'account-created', sessionId: 'session-1' },
                launchAttempt: {
                    attachmentMessageLocalId: 'new-session-attachment-local-1',
                },
            });
        });

        expect(uploadAttachmentDraftsToSessionSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'session-1',
            sessionTarget: { serverId: 'server-a', accountId: 'account-created', sessionId: 'session-1' },
            messageLocalId: 'new-session-attachment-local-1',
            file: expect.objectContaining({ kind: 'native', name: 'note.txt' }),
        }));
        expect(followUpSpawnedSessionWithServerScopeSpy).toHaveBeenCalledWith({
            sessionId: 'session-1',
            targetServerId: 'server-a',
            initialMessageText: planFirstText ?? text,
            displayText: undefined,
            messageLocalId: 'new-session-attachment-local-1',
            profileId: 'profile-work',
            metaOverrides: {
                happierStructuredInputV1: { v: 1, sessionAttachments: [{ v: 1, sessionId: 'session-1', id: 'issued-note' }] },
            },
        });

        await act(async () => {
            handleCreateSession.mock.calls[0]?.[0]?.onAfterCreatedSettled?.({ status: 'accepted', sessionId: 'session-1' });
        });
        await hook.unmount();

        const remounted = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-success',
            isCreating: false,
            promptStore: createNewSessionPromptStore('Investigate this bug'),
            handleCreateSession,
            selectedProfileId: 'profile-work',
            targetServerId: 'server-b',
            baseActionChips: [],
        }));

        expect(remounted.getCurrent().drafts).toHaveLength(0);
    });

    it('keeps the first Send identity from the file upload through Bot message admission when its reply is lost', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn<(options?: HandleCreateSessionOptions) => void>();
        const scope = { serverId: 'target-home', accountId: 'creator' };
        const sessionTarget = { ...scope, sessionId: 'copied-bot' };
        const launchAttempt = createLaunchAttempt();
        const input = createNewSessionPromptStore('Read my file');
        const { composerDocument } = createComposerDocument({ attachments: [],
            snapshot: createComposerSnapshot({ text: 'Read my file', attachments: [] }),
        });
        uploadAttachmentDraftsToSessionSpy.mockResolvedValue({
            success: true, path: '.happier/uploads/note.txt', sizeBytes: 12, sha256: 'a'.repeat(64),
            attachmentHandle: { v: 1, sessionId: sessionTarget.sessionId, id: 'issued-note' },
        });
        followUpSpawnedSessionWithServerScopeSpy.mockRejectedValueOnce(new Error('response lost'));
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-bot-first-file', isCreating: false, firstMessageRequiresSession: true,
            promptStore: input, handleCreateSession, targetServerId: scope.serverId, selectedProfileId: null,
            baseActionChips: [], composerDocument,
        }));
        await act(async () => {
            hook.getCurrent().addPickedAttachments([{
                kind: 'native', uri: 'file:///tmp/note.txt', name: 'note.txt', sizeBytes: 12, mimeType: 'text/plain',
            }]);
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        const afterCreated = handleCreateSession.mock.calls[0]?.[0]?.afterCreated;
        if (!afterCreated) throw new Error('expected the committed Session to own the first message');
        await act(async () => {
            const { readRecoverableAttachmentDrafts } = await import('@/components/sessions/attachments/recoverableAttachmentDrafts');
            const sendAfterCreation = async () => afterCreated({
                sessionId: sessionTarget.sessionId, sessionTarget, effectiveSpawnServerId: scope.serverId, launchAttempt,
            });
            const failure = await sendAfterCreation().catch((error: unknown) => error);
            expect(failure).toMatchObject({ message: 'response lost' });
            expect(readRecoverableAttachmentDrafts(failure)).toMatchObject([{
                source: { uri: 'file:///tmp/note.txt' },
                attachmentHandle: { v: 1, sessionId: sessionTarget.sessionId, id: 'issued-note' },
            }]);
        });
        expect(uploadAttachmentDraftsToSessionSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionTarget, messageLocalId: launchAttempt.firstTurnLocalId,
        }));
        expect(followUpSpawnedSessionWithServerScopeSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: sessionTarget.sessionId, messageLocalId: launchAttempt.firstTurnLocalId,
            metaOverrides: { happierStructuredInputV1: { v: 1, sessionAttachments: [{ v: 1, sessionId: sessionTarget.sessionId, id: 'issued-note' }] } },
        }));
        expect(hook.getCurrent().drafts).toHaveLength(1);
        await hook.unmount();
    });

    it('names the Session from a first-line TITLE and follows up with only the body when attachments defer the first turn', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        uploadAttachmentDraftsToSessionSpy.mockResolvedValue({
            success: true,
            path: '.happier/uploads/note.txt', sizeBytes: 12, sha256: 'a'.repeat(64),
            attachmentHandle: { v: 1, sessionId: 'session-1', id: 'issued-note' },
        });
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-title-attachment',
            isCreating: false,
            promptStore: createNewSessionPromptStore('TITLE: Bug hunt\nInvestigate this bug'),
            handleCreateSession,
            selectedProfileId: null,
            targetServerId: 'server-b',
            baseActionChips: [],
        }));
        await act(async () => {
            hook.getCurrent().addPickedAttachments([{
                kind: 'native', uri: 'file:///tmp/note.txt', name: 'note.txt', sizeBytes: 12, mimeType: 'text/plain',
            }]);
            await flushHookEffects({ cycles: 1, turns: 1 });
        });
        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        const createOptions = handleCreateSession.mock.calls[0]?.[0];
        expect(createOptions).toMatchObject({ initialMessage: 'skip', initialTitle: 'Bug hunt' });
        await act(async () => {
            await createOptions.afterCreated({
                sessionId: 'session-1',
                effectiveSpawnServerId: 'server-a',
                sessionTarget: { serverId: 'server-a', accountId: 'account-created', sessionId: 'session-1' },
                launchAttempt: { attachmentMessageLocalId: 'new-session-attachment-local-1' },
            });
        });
        expect(followUpSpawnedSessionWithServerScopeSpy).toHaveBeenCalledWith(expect.objectContaining({
            initialMessageText: 'Investigate this bug',
        }));
    });

    it('sends the same marked picture notes and first-turn id from the Temporary Computer submission after reload', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const { buildTemporaryComputerFirstPromptDelivery } = await import('../navigation/settleMaterializedTemporaryComputerSession');
        const text = 'TITLE: Bug hunt\nInvestigate this bug';
        const expectedPrompt = `Investigate this bug\n\nNumbered marks on [Image #1]:\n1. Check this button`;
        const handleCreateSession = vi.fn((_options?: HandleCreateSessionOptions) => {});
        const { composerDocument } = createComposerDocument({
            attachments: [],
            snapshot: createComposerSnapshot({ text, attachments: [] }),
        });
        const flowId = 'flow-runner-preuploaded';
        const picture = { kind: 'memory', name: 'screen.png', bytes: new Uint8Array([1]), mimeType: 'image/png' } as const;
        writeNewSessionAttachmentDrafts(flowId, [{
            id: 'screen',
            status: 'pending',
            source: picture,
            edit: {
                original: picture,
                document: {
                    v: 1,
                    image: { width: 10, height: 10, scale: 1 },
                    marks: [{ id: 'step-1', kind: 'step', at: { x: 2, y: 3 }, color: 'red', size: 'm', note: 'Check this button' }],
                },
            },
        }], null);
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId,
            composerDocument,
            isCreating: false,
            promptStore: createNewSessionPromptStore(text),
            handleCreateSession,
            selectedProfileId: 'profile-work',
            targetServerId: 'server-b',
            isTemporaryComputer: true,
            baseActionChips: [],
        }));

        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        const options = handleCreateSession.mock.calls[0]![0]!;
        expect(options.initialTitle).toBe('Bug hunt');
        const verifiedAttachment = {
            id: 'screen',
            name: 'screen.png',
            path: '.happier/uploads/screen.png',
            mimeType: 'image/png',
            sizeBytes: 1,
            sha256: 'a'.repeat(64),
            attachmentHandle: { v: 1, sessionId: 'runner-session-1', id: 'runner-issued-note' },
        } as const;
        await act(async () => {
            await options.afterCreated!({
                sessionId: 'runner-session-1',
                sessionTarget: { serverId: 'server-a', accountId: 'account-a', sessionId: 'runner-session-1' },
                effectiveSpawnServerId: 'server-a',
                launchAttempt: {
                    ...createLaunchAttempt(),
                    attachmentMessageLocalId: 'runner-attachment-local-1',
                    firstTurnLocalId: 'runner-first-turn-local-1',
                },
                preuploadedAttachments: [verifiedAttachment],
            });
        });

        expect(uploadAttachmentDraftsToSessionSpy).not.toHaveBeenCalled();
        expect(followUpSpawnedSessionWithServerScopeSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'runner-session-1',
            targetServerId: 'server-a',
            initialMessageText: expectedPrompt,
            messageLocalId: 'runner-first-turn-local-1',
            metaOverrides: {
                happierStructuredInputV1: { v: 1, sessionAttachments: [verifiedAttachment.attachmentHandle] },
            },
        }));
        expect(hook.getCurrent().drafts).toHaveLength(0);
        await hook.unmount();

        const persistedComposer: ComposerSnapshotV1 = JSON.parse(JSON.stringify(options.temporaryComputerSubmission!.composer));
        const recoveredDelivery = buildTemporaryComputerFirstPromptDelivery({
            composer: persistedComposer,
            uploaded: [verifiedAttachment],
        });
        expect(recoveredDelivery.initialMessageText).toBe(expectedPrompt);
    });

    it('carries review-comment-only first turns in spawn initialInput and clears only accepted drafts', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        const { composerDocument } = createComposerDocument({
            attachments: [],
            snapshot: createComposerSnapshot({ text: 'Focus on correctness', attachments: [] }),
        });
        featureEnabledSpy.mockImplementation((featureId: string) => featureId === 'files.reviewComments');
        workspaceReviewDraftsState.draftsByRootPath.set('/repo/worktree-a', [{
            id: 'draft-1',
            filePath: 'src/a.ts',
            source: 'diff',
            anchor: {
                kind: 'diffLine',
                startLine: 1,
                side: 'after',
                oldLine: 1,
                newLine: 1,
            },
            snapshot: {
                selectedLines: ['+export const a = 2;'],
                beforeContext: ['-export const a = 1;'],
                afterContext: [],
            },
            body: 'Please verify this project change.',
            createdAt: 1,
        }, {
            id: 'draft-2',
            filePath: 'src/b.ts',
            source: 'diff',
            anchor: {
                kind: 'diffLine',
                startLine: 2,
                side: 'after',
                oldLine: 2,
                newLine: 2,
            },
            snapshot: {
                selectedLines: ['+export const b = 2;'],
                beforeContext: [],
                afterContext: [],
            },
            body: 'Keep this draft but do not send it yet.',
            includeInPrompt: false,
            createdAt: 2,
        }]);

        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-review-comments',
            isCreating: false,
            promptStore: createNewSessionPromptStore('Focus on correctness'),
            handleCreateSession,
            selectedProfileId: 'profile-work',
            selectedMachineId: 'machine-1',
            selectedPath: '/repo/worktree-a',
            targetServerId: 'server-b',
            baseActionChips: [],
            composerDocument,
        }));

        const reviewCommentsChip = hook.getCurrent().actionChips.find((chip) => chip.key === 'review-comments');
        expect(reviewCommentsChip).toBeTruthy();
        const collapsedActionResult = reviewCommentsChip?.collapsedAction?.({
            tint: '#000',
            dismiss: vi.fn(),
            blurInput: vi.fn(),
            openCollapsedPopover: vi.fn(),
        });
        const collapsedAction = Array.isArray(collapsedActionResult)
            ? collapsedActionResult[0]
            : collapsedActionResult;
        expect(collapsedAction?.selected).toBeUndefined();
        expect(reviewDraftHandlerScopeSpy).toHaveBeenCalledWith({
            serverId: 'server-b',
            machineId: 'machine-1',
            rootPath: '/repo/worktree-a',
        });

        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(handleCreateSession).toHaveBeenCalledWith(expect.objectContaining({
            inputTextOverride: expect.stringContaining('Please verify this project change.'),
            initialInputReviewComments: {
                displayText: 'Review comments (1)',
                comments: [expect.objectContaining({ id: 'draft-1', filePath: 'src/a.ts' })],
            },
        }));
        const createOptions = handleCreateSession.mock.calls[0]?.[0];
        expect(createOptions.afterCreated).toBeUndefined();
        expect(followUpSpawnedSessionWithServerScopeSpy).not.toHaveBeenCalled();
        expect(resolveReviewCommentDraftAnchorsForPromptSpy).toHaveBeenCalledWith(expect.objectContaining({
            reviewScope: {
                serverId: 'server-b',
                machineId: 'machine-1',
                rootPath: '/repo/worktree-a',
            },
        }));
        expect(createOptions.inputTextOverride).toContain('src/a.ts');
        expect(createOptions.inputTextOverride).not.toContain('src/b.ts');
        expect(deleteWorkspaceReviewCommentDraftSpy).not.toHaveBeenCalled();
        await act(async () => {
            createOptions.onAfterCreatedSettled({ status: 'accepted', sessionId: 'session-1' });
        });
        expect(deleteWorkspaceReviewCommentDraftSpy).toHaveBeenCalledWith('draft-1', expect.objectContaining({ id: 'draft-1' }));
        expect(deleteWorkspaceReviewCommentDraftSpy).not.toHaveBeenCalledWith('draft-2', expect.anything());
    });

    it('reads a first-line TITLE before review comments wrap the daemon first turn', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        const { composerDocument } = createComposerDocument({
            attachments: [],
            snapshot: createComposerSnapshot({ text: 'TITLE: Review fix\nFocus on correctness', attachments: [] }),
        });
        featureEnabledSpy.mockImplementation((featureId: string) => featureId === 'files.reviewComments');
        workspaceReviewDraftsState.draftsByRootPath.set('/repo/worktree-a', [{
            id: 'draft-1',
            filePath: 'src/a.ts',
            source: 'diff',
            anchor: { kind: 'diffLine', startLine: 1, side: 'after', oldLine: 1, newLine: 1 },
            snapshot: { selectedLines: ['+export const a = 2;'], beforeContext: [], afterContext: [] },
            body: 'Please verify this project change.',
            createdAt: 1,
        }]);
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-review-comments-title',
            isCreating: false,
            promptStore: createNewSessionPromptStore('TITLE: Review fix\nFocus on correctness'),
            handleCreateSession,
            selectedProfileId: null,
            selectedMachineId: 'machine-1',
            selectedPath: '/repo/worktree-a',
            targetServerId: 'server-b',
            baseActionChips: [],
            composerDocument,
        }));

        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        const createOptions = handleCreateSession.mock.calls[0]?.[0];
        expect(createOptions.initialTitle).toBe('Review fix');
        expect(createOptions.inputTextOverride).toContain('Please verify this project change.');
        expect(createOptions.inputTextOverride).not.toContain('reviews.comments.');
        expect(createOptions.inputTextOverride).toContain('Focus on correctness');
        expect(createOptions.inputTextOverride).not.toContain('TITLE:');
    });

    it('freezes included review comments into the serializable Temporary-computer submission before materialization', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        featureEnabledSpy.mockImplementation((featureId: string) => featureId === 'files.reviewComments');
        workspaceReviewDraftsState.draftsByRootPath.set('/repo/worktree-a', [{
            id: 'draft-reviewed',
            filePath: 'src/reviewed.ts',
            source: 'diff',
            anchor: {
                kind: 'diffLine',
                startLine: 4,
                side: 'after',
                oldLine: 4,
                newLine: 4,
            },
            snapshot: {
                selectedLines: ['+export const reviewed = true;'],
                beforeContext: [],
                afterContext: [],
            },
            body: 'Preserve this exact reviewed effect.',
            createdAt: 1,
        }, {
            id: 'draft-excluded',
            filePath: 'src/excluded.ts',
            source: 'diff',
            anchor: {
                kind: 'diffLine',
                startLine: 8,
                side: 'after',
                oldLine: 8,
                newLine: 8,
            },
            snapshot: {
                selectedLines: ['+export const excluded = true;'],
                beforeContext: [],
                afterContext: [],
            },
            body: 'Do not include this draft.',
            includeInPrompt: false,
            createdAt: 2,
        }]);
        const { composerDocument } = createComposerDocument({
            attachments: [],
            snapshot: createComposerSnapshot({ text: 'Review the selected change', attachments: [] }),
        });
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-runner-review-comments',
            isCreating: false,
            promptStore: createNewSessionPromptStore('Review the selected change'),
            handleCreateSession,
            selectedProfileId: null,
            selectedMachineId: 'machine-1',
            isTemporaryComputer: true,
            selectedPath: '/repo/worktree-a',
            targetServerId: 'server-b',
            baseActionChips: [],
            composerDocument,
        }));

        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        const createOptions = handleCreateSession.mock.calls[0]?.[0] as HandleCreateSessionOptions | undefined;
        const frozenSubmission = JSON.stringify(createOptions?.temporaryComputerSubmission);
        expect(frozenSubmission).toContain('draft-reviewed');
        expect(frozenSubmission).toContain('Preserve this exact reviewed effect.');
        expect(frozenSubmission).not.toContain('draft-excluded');
        expect(deleteWorkspaceReviewCommentDraftSpy).not.toHaveBeenCalled();
        await hook.unmount();
    });

    it('holds the review comments chip while the session is being created', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const { buildCollapsedExtraControlActions } = await import('@/components/sessions/agentInput/controls/buildCollapsedExtraControlActions');
        featureEnabledSpy.mockImplementation((featureId: string) => featureId === 'files.reviewComments');
        workspaceReviewDraftsState.draftsByRootPath.set('/repo', [{
            id: 'draft-launching',
            filePath: 'src/index.ts',
            source: 'file',
            anchor: { kind: 'fileLine', startLine: 3 },
            snapshot: { selectedLines: ['const x = 1;'], beforeContext: [], afterContext: [] },
            body: 'Keep this.',
            createdAt: 1,
        }]);

        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-launching-review-comments',
            isCreating: true,
            promptStore: createNewSessionPromptStore('launching'),
            handleCreateSession: vi.fn(),
            selectedProfileId: null,
            selectedMachineId: 'machine-1',
            selectedPath: '/repo',
            targetServerId: 'server-a',
            baseActionChips: [],
        }));

        const chips = hook.getCurrent().actionChips;
        expect(chips.find((chip) => chip.key === 'review-comments')).toBeTruthy();
        const collapsed = buildCollapsedExtraControlActions({
            chips,
            tint: 'currentColor',
            dismiss: vi.fn(),
            blurInput: vi.fn(),
            openCollapsedOptionsPopover: vi.fn(),
        });
        const reviewActions = Object.values(collapsed).flat().filter((action) => action.id === 'review-comments');
        expect(reviewActions.length).toBeGreaterThan(0);
        expect(reviewActions.every((action) => action.disabled === true)).toBe(true);
    });

    it('discovers workspace review comments when the selected path is home-relative', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        featureEnabledSpy.mockImplementation((featureId: string) => featureId === 'files.reviewComments');
        workspaceReviewDraftsState.draftsByRootPath.set('/Users/leeroy/Documents/Development/happier-demo-projects/atlas', [{
            id: 'draft-home',
            filePath: 'src/middleware/requestId.test.ts',
            source: 'diff',
            anchor: {
                kind: 'diffLine',
                startLine: 8,
                side: 'after',
                oldLine: 8,
                newLine: 8,
            },
            snapshot: {
                selectedLines: ['+process.env.JWT_SECRET = "test-secret";'],
                beforeContext: [],
                afterContext: [],
            },
            body: 'Please verify this line.',
            createdAt: 1,
        }]);

        const params = {
            flowId: 'flow-review-comments-home-relative',
            isCreating: false,
            promptStore: createNewSessionPromptStore(''),
            handleCreateSession,
            selectedProfileId: 'profile-work',
            selectedMachineId: 'machine-1',
            selectedMachineHomeDir: '/Users/leeroy',
            selectedPath: '~/Documents/Development/happier-demo-projects/atlas',
            targetServerId: 'server-b',
            baseActionChips: [],
        } satisfies Parameters<typeof useNewSessionAttachmentsController>[0] & { selectedMachineHomeDir: string };

        const hook = await renderHook(() => useNewSessionAttachmentsController(params));

        const reviewCommentsChip = hook.getCurrent().actionChips.find((chip) => chip.key === 'review-comments');
        expect(reviewCommentsChip).toBeTruthy();
        expect(reviewDraftHandlerScopeSpy).toHaveBeenCalledWith({
            serverId: 'server-b',
            machineId: 'machine-1',
            rootPath: '/Users/leeroy/Documents/Development/happier-demo-projects/atlas',
        });
    });

    it('keeps attachment metadata when selected review comments are sent with uploads', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        featureEnabledSpy.mockImplementation((featureId: string) =>
            featureId === 'files.reviewComments' || featureId === 'attachments.uploads'
        );
        uploadAttachmentDraftsToSessionSpy.mockResolvedValue({
            success: true,
            path: '.happier/uploads/note.txt', sizeBytes: 12, sha256: 'a'.repeat(64),
            attachmentHandle: { v: 1, sessionId: 'session-1', id: 'issued-note' },
        });
        workspaceReviewDraftsState.draftsByRootPath.set('/repo/worktree-a', [{
            id: 'draft-1',
            filePath: 'src/a.ts',
            source: 'diff',
            anchor: {
                kind: 'diffLine',
                startLine: 1,
                side: 'after',
                oldLine: 1,
                newLine: 1,
            },
            snapshot: {
                selectedLines: ['+export const a = 2;'],
                beforeContext: ['-export const a = 1;'],
                afterContext: [],
            },
            body: 'Please verify this project change.',
            createdAt: 1,
        }]);

        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-review-comments-attachments',
            isCreating: false,
            promptStore: createNewSessionPromptStore('Focus on correctness'),
            handleCreateSession,
            selectedProfileId: 'profile-work',
            selectedMachineId: 'machine-1',
            selectedPath: '/repo/worktree-a',
            targetServerId: 'server-b',
            baseActionChips: [],
        }));

        await act(async () => {
            hook.getCurrent().addPickedAttachments([{
                kind: 'native',
                uri: 'file:///tmp/note.txt',
                name: 'note.txt',
                sizeBytes: 12,
                mimeType: 'text/plain',
            }]);
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        const afterCreated = handleCreateSession.mock.calls[0]?.[0]?.afterCreated;
        expect(typeof afterCreated).toBe('function');

        await act(async () => {
            await afterCreated({
                sessionId: 'session-1',
                effectiveSpawnServerId: 'server-b',
                launchAttempt: {
                    attachmentMessageLocalId: 'new-session-attachment-local-1',
                },
            });
        });

        expect(followUpSpawnedSessionWithServerScopeSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'session-1',
            targetServerId: 'server-b',
            displayText: expect.not.stringContaining('[attachments'),
            metaOverrides: {
                happier: {
                    kind: 'review_comments.v1',
                    payload: {
                        sessionId: 'session-1',
                        comments: [
                            expect.objectContaining({
                                id: 'draft-1',
                                filePath: 'src/a.ts',
                            }),
                        ],
                    },
                },
                happierStructuredInputV1: { v: 1, sessionAttachments: [{ v: 1, sessionId: 'session-1', id: 'issued-note' }] },
            },
        }));
        expect(deleteWorkspaceReviewCommentDraftSpy).toHaveBeenCalledWith('draft-1', expect.objectContaining({ id: 'draft-1' }));
    });

    it('hides the review comments chip when the selected path changes away from the matching workspace', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        featureEnabledSpy.mockImplementation((featureId: string) => featureId === 'files.reviewComments');
        workspaceReviewDraftsState.draftsByRootPath.set('/repo/worktree-a', [{
            id: 'draft-1',
            filePath: 'src/a.ts',
            source: 'diff',
            anchor: {
                kind: 'diffLine',
                startLine: 1,
                side: 'after',
                oldLine: 1,
                newLine: 1,
            },
            snapshot: {
                selectedLines: ['+export const a = 2;'],
                beforeContext: ['-export const a = 1;'],
                afterContext: [],
            },
            body: 'Please verify this project change.',
            createdAt: 1,
        }]);

        let selectedPath = '/repo/worktree-a';
        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-review-comments-unlink',
            isCreating: false,
            promptStore: createNewSessionPromptStore('Focus on correctness'),
            handleCreateSession,
            selectedProfileId: 'profile-work',
            selectedMachineId: 'machine-1',
            selectedPath,
            targetServerId: 'server-b',
            baseActionChips: [],
        }));

        expect(hook.getCurrent().actionChips.some((chip) => chip.key === 'review-comments')).toBe(true);

        selectedPath = '/repo/other';
        await hook.rerender();

        expect(hook.getCurrent().actionChips.some((chip) => chip.key === 'review-comments')).toBe(false);

        await act(async () => {
            hook.getCurrent().handleSend();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(handleCreateSession).toHaveBeenCalledWith({ inputTextOverride: 'Focus on correctness' });
    });

    it('opens the shared review-comments modal and lets users detach or discard matching workspace review comments', async () => {
        const { useNewSessionAttachmentsController } = await import('./useNewSessionAttachmentsController');
        const handleCreateSession = vi.fn();
        featureEnabledSpy.mockImplementation((featureId: string) => featureId === 'files.reviewComments');
        workspaceReviewDraftsState.draftsByRootPath.set('/repo/worktree-a', [{
            id: 'draft-1',
            filePath: 'src/a.ts',
            source: 'diff',
            anchor: {
                kind: 'diffLine',
                startLine: 1,
                side: 'after',
                oldLine: 1,
                newLine: 1,
            },
            snapshot: {
                selectedLines: ['+export const a = 2;'],
                beforeContext: ['-export const a = 1;'],
                afterContext: [],
            },
            body: 'Please verify this project change.',
            createdAt: 1,
        }]);

        const hook = await renderHook(() => useNewSessionAttachmentsController({
            flowId: 'flow-review-comments-discover',
            isCreating: false,
            promptStore: createNewSessionPromptStore('Focus on correctness'),
            handleCreateSession,
            selectedProfileId: 'profile-work',
            selectedMachineId: 'machine-1',
            selectedPath: '/repo/worktree-a',
            targetServerId: 'server-b',
            baseActionChips: [],
        }));

        const reviewCommentsChip = hook.getCurrent().actionChips.find((chip) => chip.key === 'review-comments');
        expect(reviewCommentsChip).toBeTruthy();
        expect('composerAttachmentBadge' in (reviewCommentsChip ?? {})).toBe(false);
        const reviewCommentsBadge = hook.getCurrent().attachmentRowItems.find((item) => item.key === 'review-comments');
        expect(reviewCommentsBadge).toMatchObject({
            kind: 'badge',
            testID: 'agent-input-review-comments-attachment-badge',
        });
        if (!reviewCommentsBadge || !('kind' in reviewCommentsBadge) || reviewCommentsBadge.kind !== 'badge') {
            throw new Error('Expected review comments attachment-row badge');
        }
        expect(reviewCommentsBadge?.testID).toBe('agent-input-review-comments-attachment-badge');

        await act(async () => {
            reviewCommentsBadge?.onPress?.();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(modalShowSpy).toHaveBeenCalledTimes(1);
        const modalConfig = modalShowSpy.mock.calls[0]?.[0] as any;
        expect(modalConfig?.component?.name).toBe('ReviewCommentsDraftsModal');

        await act(async () => {
            reviewCommentsBadge?.onRemove?.();
            await flushHookEffects({ cycles: 1, turns: 1 });
        });

        expect(modalAlertSpy).toHaveBeenCalledTimes(1);
        const buttons = modalAlertSpy.mock.calls[0]?.[2] as any[];
        const detachButton = buttons.find((button) => button.text === 'files.reviewComments.detachFromPrompt');
        const discardButton = buttons.find((button) => button.style === 'destructive');
        expect(detachButton).toBeTruthy();
        expect(discardButton).toBeTruthy();

        detachButton.onPress();
        expect(upsertWorkspaceReviewCommentDraftSpy).toHaveBeenCalledWith(expect.objectContaining({
            id: 'draft-1',
            includeInPrompt: false,
        }));

        discardButton.onPress();
        expect(deleteWorkspaceReviewCommentDraftSpy.mock.calls).toEqual([['draft-1']]);
    });
});
