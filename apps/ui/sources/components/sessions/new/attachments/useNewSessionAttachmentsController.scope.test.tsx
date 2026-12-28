import { afterEach, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import type { HandleCreateSessionOptions } from '../hooks/useCreateNewSession';
import { storage } from '@/sync/domains/state/storageStore';
import { EMPTY_SCM_CAPABILITIES } from '@/scm/core/snapshotMappers';
import { buildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import { act, createDeferred, createMachineFixture, createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { Modal } from '@/modal';
import { resolveWorkspaceTargetForSessionFromState } from '@/sync/domains/session/resolveWorkspaceTargetForSessionFromState';
import { useWorkspaceReviewCommentsDrafts } from '@/sync/store/hooks';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { seedAndOpenNewSession } from '../newSessionSeedComposer';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { createNewSessionPromptStore } from '../hooks/screenModel/newSessionPromptStore';
import { useNewSessionComposerDocument } from '../hooks/screenModel/useNewSessionComposerDocument';
import { useNewSessionRepoScmSnapshot } from '../hooks/screenModel/useNewSessionRepoScmSnapshot';
import { useNewSessionAttachmentsController } from './useNewSessionAttachmentsController';
import { resolveNewSessionDraftAttachmentFlowId } from './newSessionDraftAttachmentFlowId';
import {
    clearAcceptedNewSessionAttachmentDrafts,
    clearAllNewSessionAttachmentDrafts,
    clearNewSessionAttachmentDrafts,
    newSessionAttachmentDraftKey,
    readNewSessionAttachmentDrafts,
    subscribeNewSessionAttachmentDraftRemoval,
    writeNewSessionAttachmentDrafts,
} from './newSessionAttachmentDraftStore';
import { flushAttachmentDraftsForKey } from '@/components/sessions/attachments/attachmentDraftMemoryStore';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
    (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());

const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(machineRpc);
});

afterEach(async () => {
    machineRpc.mockReset();
    await standardCleanup();
    clearAllNewSessionAttachmentDrafts();
    resetSessionDraftRepositoryForTests();
});

it('shares folder review drafts with the Session through reload, repository discovery and Discard', async () => {
    const previous = storage.getState();
    const activeScope = { serverId: 'home-a', accountId: 'account-a' };
    const active = await activateStorageAccountScope(activeScope);
    const targetServerId = 'home-b';
    const selectedMachineId = 'machine-a';
    const rootPath = '/repo';
    const selectedPath = '/repo/src';
    const comment = {
        filePath: 'src/a.ts', source: 'file' as const,
        anchor: { kind: 'fileLine' as const, startLine: 4, lineHash: 'lh1:1234567890abcdef' as const },
        snapshot: { selectedLines: ['const n = 1;'], beforeContext: [], afterContext: [] },
        includeInPrompt: true, createdAt: 1,
    };
    const draftA = { ...comment, id: 'outside', body: 'Keep the focused Home comment' };
    const draftB = { ...comment, id: 'target', body: 'Check the target Home change' };
    const rootDraft = { ...comment, id: 'root', body: 'Keep the repository root comment' };
    const focusedKey = buildWorkspaceCacheKey({ serverId: activeScope.serverId, machineId: selectedMachineId, rootPath: selectedPath });
    const makeSession = (id: string, path: string) => createSessionFixture({
        id, serverId: targetServerId,
        metadata: { host: 'localhost', machineId: selectedMachineId, path, homeDir: '/home/user' },
    });
    storage.setState({
        sessions: { root: makeSession('root', rootPath), nested: makeSession('nested', selectedPath) },
        machines: {}, sessionListRowsByServerId: {},
        machineListByServerId: { [targetServerId]: [createMachineFixture({ id: selectedMachineId, active: true })] },
    });
    const rootScope = resolveWorkspaceTargetForSessionFromState(storage.getState(), { sessionId: 'root', serverId: targetServerId });
    const nestedScope = resolveWorkspaceTargetForSessionFromState(storage.getState(), { sessionId: 'nested', serverId: targetServerId });
    if (!rootScope || !nestedScope) throw new Error('Expected both Session folders to resolve');
    storage.getState().activateSessionLocalStateScope(activeScope);
    storage.getState().upsertWorkspaceReviewCommentDraft(focusedKey, draftA);
    storage.getState().upsertWorkspaceReviewCommentDraft(rootScope.workspaceCacheKey, rootDraft);
    storage.getState().upsertWorkspaceReviewCommentDraft(nestedScope.workspaceCacheKey, draftB);
    storage.getState().clearSessionLocalStateScope();
    storage.getState().activateSessionLocalStateScope(activeScope);
    const promptStore = createNewSessionPromptStore('Check the workspace');
    const handleCreateSession = vi.fn<(options?: HandleCreateSessionOptions) => void>();
    const response = createDeferred<unknown>();
    machineRpc.mockImplementation(async (request: { method: string; serverId?: string }) => {
        if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT && request.serverId === targetServerId) return response.promise;
        return { success: false, errorCode: 'NOT_SUPPORTED' };
    });
    const hook = await renderHook(() => {
        const { snapshot } = useNewSessionRepoScmSnapshot({
            serverId: targetServerId, machineId: selectedMachineId, path: selectedPath, enrichWorktrees: false,
        });
        const composer = useNewSessionAttachmentsController({
            flowId: 'find-review-comments',
            isCreating: false,
            promptStore,
            handleCreateSession,
            selectedProfileId: null,
            selectedMachineId,
            selectedPath,
            targetServerId,
        });
        return { ...composer, snapshot, rootDrafts: useWorkspaceReviewCommentsDrafts(rootScope), nestedDrafts: useWorkspaceReviewCommentsDrafts(nestedScope) };
    });
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    try {
        expect(hook.getCurrent().rootDrafts).toEqual([rootDraft]);
        expect(hook.getCurrent().nestedDrafts).toEqual([draftB]);
        await vi.waitFor(() => expect(machineRpc).toHaveBeenCalledWith(expect.objectContaining({
            machineId: selectedMachineId, serverId: targetServerId, method: RPC_METHODS.SCM_STATUS_SNAPSHOT,
            payload: expect.objectContaining({ cwd: selectedPath, detail: 'facts' }),
        })));
        await act(async () => response.resolve({
            success: true,
            snapshot: {
                projectKey: `${selectedMachineId}:${rootPath}`, fetchedAt: 1,
                repo: { isRepo: true, rootPath },
                branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
                stashCount: 0, hasConflicts: false, entries: [],
                totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
                capabilities: EMPTY_SCM_CAPABILITIES,
            },
        }));
        await vi.waitFor(() => expect(hook.getCurrent().snapshot?.repo.rootPath).toBe(rootPath));
        expect(hook.getCurrent().actionChips.some(chip => chip.key === 'review-comments')).toBe(true);
        await act(async () => { hook.getCurrent().handleSend(); });
        await vi.waitFor(() => expect(handleCreateSession).toHaveBeenCalledOnce());
        expect(handleCreateSession.mock.calls[0]?.[0]).toMatchObject({
            inputTextOverride: expect.stringContaining(draftB.body),
            initialInputReviewComments: { comments: [expect.objectContaining({ id: draftB.id })] },
        });
        expect(handleCreateSession.mock.calls[0]?.[0]?.inputTextOverride).not.toContain(draftA.body);
        expect(handleCreateSession.mock.calls[0]?.[0]?.inputTextOverride).not.toContain(rootDraft.body);
        await act(async () => {
            const badge = hook.getCurrent().attachmentRowItems.find(item => item.key === 'review-comments');
            if (badge?.kind !== 'badge' || !badge.onRemove) throw new Error('Expected a removable review comments badge');
            badge.onRemove();
            const discard = alert.mock.lastCall?.[2]?.find(button => button.style === 'destructive')?.onPress;
            if (!discard) throw new Error('Expected a Discard button');
            discard();
        });
        expect(hook.getCurrent().nestedDrafts).toEqual([]);
        expect(hook.getCurrent().rootDrafts).toEqual([rootDraft]);
        await act(async () => {
            storage.getState().clearSessionLocalStateScope();
            storage.getState().activateSessionLocalStateScope(activeScope);
        });
        expect(hook.getCurrent().nestedDrafts).toEqual([]);
        expect(hook.getCurrent().rootDrafts).toEqual([rootDraft]);
        expect(storage.getState().reviewCommentsDraftsByWorkspaceCacheKey[focusedKey]).toEqual([draftA]);
    } finally {
        alert.mockRestore();
        await hook.unmount();
        storage.getState().clearSessionLocalStateScope();
        if (previous.sessionLocalStateScope) storage.getState().activateSessionLocalStateScope(previous.sessionLocalStateScope);
        active.dispose();
        storage.setState(previous);
    }
});

it('recovers seeded media from the document Home and Account while another Home is active', async () => {
    const activeScope = { serverId: 'home-a', accountId: 'account-a' };
    const draftScope = { serverId: 'home-b', accountId: 'account-b' };
    const active = await activateStorageAccountScope(activeScope);
    try {
        await prepareSessionDraftPersistenceStorage();
        const draftId = '00000000-0000-4000-8000-000000000049';
        const bytes = new Uint8Array([137, 80, 78, 71]);
        expect(seedAndOpenNewSession({
            seed: {}, media: { items: [{ kind: 'image', source: {
                kind: 'memory', bytes, name: 'capture.png', mimeType: 'image/png',
            } }] }, scope: draftScope, isCurrent: () => true, createDraftId: () => draftId,
            navigateToNewSession: () => {},
        })).toMatchObject({ kind: 'opened', draftId });
        const flowId = resolveNewSessionDraftAttachmentFlowId(draftId);
        await flushAttachmentDraftsForKey(newSessionAttachmentDraftKey(flowId, draftScope));
        const draft = readNewSessionDraftFromRepository({ scope: draftScope, draftId });
        const promptStore = createNewSessionPromptStore(draft?.input ?? '');
        const mounted = await renderHook(() => {
            const composerDocument = useNewSessionComposerDocument({
                draftId, draftScope, scopeKey: 'home-b-account-b', promptStore,
                persistedAttachments: [], composerAttachmentEntriesById: {},
                canSubmitRef: { current: true }, isSubmitting: false,
            });
            return useNewSessionAttachmentsController({
                flowId, composerDocument, promptStore, isCreating: false,
                handleCreateSession: () => {}, selectedProfileId: null,
                targetServerId: 'execution-home-c',
            });
        });
        expect(mounted.getCurrent().drafts).toHaveLength(1);
        expect(mounted.getCurrent().drafts[0]?.source).toMatchObject({ kind: 'memory', bytes });
        await mounted.unmount();

        const otherAccountPrompt = createNewSessionPromptStore('');
        const isolated = await renderHook(() => {
            const composerDocument = useNewSessionComposerDocument({
                draftId, draftScope: { ...draftScope, accountId: 'account-a' },
                scopeKey: 'home-b-account-a', promptStore: otherAccountPrompt,
                persistedAttachments: [], composerAttachmentEntriesById: {},
                canSubmitRef: { current: true }, isSubmitting: false,
            });
            return useNewSessionAttachmentsController({
                flowId, composerDocument, promptStore: otherAccountPrompt, isCreating: false,
                handleCreateSession: () => {}, selectedProfileId: null,
                targetServerId: draftScope.serverId,
            });
        });
        await act(async () => { await flushAttachmentDraftsForKey(newSessionAttachmentDraftKey(flowId, { ...draftScope, accountId: 'account-a' })); });
        expect(isolated.getCurrent().drafts).toEqual([]);
        await isolated.unmount();

        const removed = vi.fn();
        const unsubscribe = subscribeNewSessionAttachmentDraftRemoval(flowId, removed, draftScope);
        try {
            await flushAttachmentDraftsForKey(newSessionAttachmentDraftKey(flowId, draftScope));
            const original = readNewSessionAttachmentDrafts(flowId, draftScope)[0]!;
            const successor = { ...original, id: 'successor-picture' };
            writeNewSessionAttachmentDrafts(flowId, [original, successor], draftScope);
            expect(clearAcceptedNewSessionAttachmentDrafts(flowId, [original], draftScope)).toEqual([successor]);
            expect(readNewSessionAttachmentDrafts(flowId, draftScope)).toEqual([successor]);
            clearNewSessionAttachmentDrafts(flowId, activeScope);
            expect(removed).not.toHaveBeenCalled();
            expect(readNewSessionAttachmentDrafts(flowId, draftScope)).toEqual([successor]);
            clearNewSessionAttachmentDrafts(flowId, draftScope);
            expect(removed).toHaveBeenCalledOnce();
            expect(readNewSessionAttachmentDrafts(flowId, draftScope)).toEqual([]);
            await flushAttachmentDraftsForKey(newSessionAttachmentDraftKey(flowId, draftScope));
        } finally {
            unsubscribe();
        }
    } finally {
        await standardCleanup();
        active.dispose();
    }
});
