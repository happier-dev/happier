import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilesystemWriteFileInputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { UiActionDispatchRequestV1Schema, sessionUiActionClientRpcMethod } from '@happier-dev/protocol/actions/clientDispatchV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { loadBrowserDaemonRuntimeForTests } from '@/dev/testkit/harness/browserDaemonRuntime';
import { readFileEditorApprovalReview } from '@happier-dev/protocol/actions/scopeActionFamily';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import type { WorkspaceFileEditorDraft } from './workspaceFileEditorDraft';
import { ScopeActionOutputSchemas } from '@happier-dev/protocol/actions/scopeActionFamily';

import { createDeferred, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createAccountTokenForTests, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import {
    answerWorkspaceFileDetailsAccountActions,
    cleanupWorkspaceFileDetailsActionBoundary,
    getWorkspaceFileDetailsActionBoundary,
    installWorkspaceFileDetailsActionBoundary,
    installWorkspaceFileDetailsCommonModuleMocks,
    prepareWorkspaceFileDetailsActionBoundary,
    workspaceFileDetailsApprovalHome,
} from './workspaceFileDetailsTestHelpers';
import type { WorkspaceFileEditorState } from './useWorkspaceFileEditorState';
import type { WorkspaceFileEditorHeaderModel } from './workspaceFileEditorHeaderModel';
import type { WorkspaceWriteFileResponse } from '@/sync/ops/workspaceFileSystem/fileReadWrite';

installWorkspaceFileDetailsCommonModuleMocks();
installWorkspaceFileDetailsActionBoundary();
let replayAtDaemon: ReturnType<typeof createActionExecutor>['replayApprovedApprovalRequest'] | undefined;
installSessionActionRpcBoundary((request, { signal }) => {
    if (replayAtDaemon && request.method === `${scope.machineId}:${RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED}`) {
        const { artifactId } = readRecord(request.params);
        if (typeof artifactId !== 'string') throw new Error('Expected approval Artifact id');
        return replayAtDaemon({ artifactId, signal, currentAccount: {
            accountId: 'account-a', serverId: scope.serverId, serverIdentityId: 'srv_workspace_file_details',
        } });
    }
    return { error: 'RPC method not found', errorCode: 'METHOD_NOT_FOUND' };
});

const { storage, useActiveServerAccountScope } = await import('@/sync/domains/state/storage');
const { publishAppliedActiveServerRuntimeAvailability } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
const { invokeScopeAction, prepareFileEditorApproval, readFileEditorApprovalDraft, readWorkspaceFileEditorHolder } = await import('@/sync/ops/actions/scopeActionFamily');
const { useWorkspaceFileEditorState } = await import('./useWorkspaceFileEditorState');
const { useWorkspaceFileEditorCommands } = await import('./useWorkspaceFileEditorCommands');
const { Platform } = await import('react-native');
const { Modal } = await import('@/modal');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');

type FileId = 'a' | 'b';
const scope = { serverId: '', machineId: 'm1', rootPath: '/repo' };
const editors = new Map<FileId, WorkspaceFileEditorState>();
const headers = new Map<FileId, WorkspaceFileEditorHeaderModel>();
const refreshAll = async () => {};
const actionBoundary = getWorkspaceFileDetailsActionBoundary();
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>>;
let accountReplacement: Awaited<ReturnType<typeof TokenStorage.setCredentialsForServerUrlWithRollback>>;

function editorFor(id: FileId): WorkspaceFileEditorState {
    const editor = editors.get(id);
    if (!editor) throw new Error(`Editor ${id} is not mounted`);
    return editor;
}

function RetainedEditor({ id, focused, target = scope, path = `src/${id}.ts`, drafts, fileText = `base ${id}`, fileHash = `base-${id}` }: Readonly<{
    id: FileId; focused: boolean; target?: typeof scope; path?: string;
    drafts?: Map<FileId, WorkspaceFileEditorDraft>;
    fileText?: string;
    fileHash?: string;
}>) {
    const account = useActiveServerAccountScope(target.serverId);
    const mountedRef = React.useRef(true);
    React.useEffect(() => () => { mountedRef.current = false; }, []);
    const [fileWriteSupported, setFileWriteSupported] = React.useState(true);
    const editor = useWorkspaceFileEditorState({
        scope: target, accountId: account?.accountId ?? null, filePath: path, displayMode: 'file',
        persistedDraft: drafts?.get(id),
        persistDraft: draft => { if (draft) drafts?.set(id, draft); else drafts?.delete(id); },
        fileText, fileHash, fileWriteSupported, setFileWriteSupported,
        fileEditorFeatureEnabled: true, filesEditorWebMonacoEnabled: true, filesEditorNativeCodeMirrorEnabled: true,
        active: focused, filesEditorAutoSave: false, filesEditorChangeDebounceMs: 100, mountedRef, refreshAll,
    });
    const header = useWorkspaceFileEditorCommands({ editor, tabKey: `file:${path}`,
        file: { scope: target, path },
        serverId: target.serverId, accountId: account?.accountId ?? null, focused, onStart: editor.startEditingFile });
    editors.set(id, editor);
    headers.set(id, header);
    return null;
}

function RetainedEditors({ focused }: Readonly<{ focused: FileId }>) {
    return <KeyboardShortcutProvider handlers={{}}>
        <RetainedEditor id="a" focused={focused === 'a'} />
        <RetainedEditor id="b" focused={focused === 'b'} />
    </KeyboardShortcutProvider>;
}

function writtenRequests() {
    return actionBoundary.calls.map(request => {
        const candidate = request as Parameters<typeof import('@/sync/runtime/orchestration/serverScopedRpc/guardedMachineRpc').callGuardedMachineRpcWithPolicy>[0];
        const parsed = FilesystemWriteFileInputSchema.parse(candidate.payload);
        return { path: parsed.path, content: Buffer.from(parsed.content, 'base64').toString('utf8'), expectedHash: parsed.expectedHash };
    });
}

describe('mounted file editor commands through the real editor, keyboard and Action owners', () => {
    beforeEach(async () => {
        // The DOM and credentials must share one browser-origin storage port.
        browser = await installBrowserRuntimeForTests({ url: 'https://editor.test' });
        browser.document.body.appendChild(browser.document.createElement('textarea'));
        scope.serverId = await prepareWorkspaceFileDetailsActionBoundary();
        accountReplacement = null;
        editors.clear(); headers.clear();
        actionBoundary.read.mockReset().mockImplementation(async () => { throw new Error('Unexpected Machine write'); });
        vi.mocked(Modal.confirm).mockResolvedValue(true);
    });

    afterEach(async () => {
        replayAtDaemon = undefined;
        await standardCleanup();
        browser.activate();
        await accountReplacement?.rollback();
        await act(async () => {
            storage.getState().clearProfileScope();
            publishAppliedActiveServerRuntimeAvailability(false);
        });
        await cleanupWorkspaceFileDetailsActionBoundary();
        browser.restore();
    });

    it.each(['unchanged', 'changed', 'restored', 'disk changed', 'closed', 'legacy', 'use theirs', 'discard draft'] as const)(
        'settles a reviewed editor Action when the draft is %s', async scenario => {
        const pane = (fileText?: string, fileHash?: string) => <KeyboardShortcutProvider handlers={{}}>
            <RetainedEditor id="a" focused fileText={fileText} fileHash={fileHash} />
        </KeyboardShortcutProvider>;
        const screen = await renderScreen(pane());
        const useMine = scenario === 'disk changed';
        const resolution = useMine ? 'useMine' : scenario === 'use theirs' ? 'useTheirs'
            : scenario === 'discard draft' ? 'discardDraft' : undefined;
        const actionId = resolution ? 'file.editor.resolve' : 'file.editor.save';
        const serverId = scope.serverId;
        const requester = { serverId, serverIdentityId: 'srv_workspace_file_details', runtimeAccountId: 'account-a' };
        const artifactId = 'review-editor-save';
        let stored: ApprovalRequest | null = null;
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            approvalsCreate: async ({ request }) => { stored = request; return { artifactId }; },
            approvalsGet: async () => stored,
            approvalsUpdate: async ({ request }) => { stored = request; return { ok: true }; },
            isApprovalExecutionOriginCurrent: async () => true,
            sessionSendMessage: async ({ localId }) => ({ status: 'accepted', localId }),
            buildApprovalPreview: ({ input, context }) => prepareFileEditorApproval(actionId, input, context),
            scopeAction: ({ actionId, input, context }) => invokeScopeAction(actionId, input, context),
        }));
        const draftA = 'Draft at Ask';
        const draftB = 'Later draft';
        const suggested = { tabId: 'file:src/a.ts', ...(resolution ? { resolution } : {}) };
        const agent = {
            ...requester, surface: 'agent', authority: 'account_automation', actionRequestId: 'agent-editor-save',
            defaultSessionId: 'requester-session', defaultSessionMachineId: scope.machineId,
            actionCaller: { kind: 'session', sessionId: 'requester-session', turnDepth: 0, starterDepth: 0 },
            actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {
                [actionId]: { approvalRequiredSurfaces: ['agent'] },
                'daemon.filesystem.writeFile': { approvalRequiredSurfaces: ['ui'] },
            } }),
        } as const;
        await act(async () => { editorFor('a').startEditingFile(); });
        const clean = await executor.execute(actionId, suggested, { ...agent, actionRequestId: 'clean-editor' });
        expect(clean).toMatchObject({ ok: false, errorCode: 'client_control_unavailable' });
        expect(stored).toBeNull();

        await act(async () => { editorFor('a').onEditorChange(draftA); });
        if (useMine || scenario === 'use theirs') await screen.update(pane('first changed disk', 'disk-1'));
        const requested = await executor.execute(actionId, suggested, agent);
        expect(requested).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId } });
        const request = (): ApprovalRequest => {
            if (!stored) throw new Error('Missing Approval record');
            return stored;
        };
        const storedJson = JSON.stringify(request());
        expect(storedJson).not.toContain(draftA);
        expect(storedJson).not.toContain('first changed disk');
        const review = readFileEditorApprovalReview(request().preview);
        const match = () => readFileEditorApprovalDraft(actionId, request().actionArgs, requester, review).snapshot;
        expect(review).toEqual({ path: 'src/a.ts', baseHash: useMine || scenario === 'use theirs' ? 'disk-1' : 'base-a',
            draftDigest: expect.stringMatching(/^[0-9a-f]{64}$/), ...(resolution ? { resolution } : {}) });
        expect(match()?.draft).toBe(draftA);
        expect(writtenRequests()).toEqual([]);
        if (scenario === 'changed' || scenario === 'restored') {
            await act(async () => { editorFor('a').onEditorChange(draftB); });
            expect(match()).toBeNull();
            if (scenario === 'restored') await act(async () => { editorFor('a').onEditorChange(draftA); });
        }
        if (scenario === 'closed') {
            await screen.unmount();
            expect(match()).toBeNull();
        }
        if (scenario === 'legacy') {
            const old = request();
            const preview = { ...readRecord(old.preview) };
            delete preview.fileEditorReview;
            stored = { ...old, preview };
        }
        actionBoundary.read.mockResolvedValueOnce(useMine
            ? { success: false, errorCode: 'hash_mismatch', error: 'Different disk version' }
            : { success: true, hash: 'reviewed-write' });
        let result: unknown;
        await act(async () => {
            result = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
                ...requester, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            });
        });
        if (scenario === 'changed' || scenario === 'legacy' || scenario === 'closed' || useMine) {
            const errorCode = scenario === 'closed' ? 'client_surface_unavailable' : useMine ? 'hash_mismatch' : 'approval_stale';
            expect(result).toMatchObject({ ok: true, result: { execution: { ok: false, errorCode } } });
        } else {
            expect(result).toMatchObject({ ok: true, result: { execution: { ok: true } } });
        }
        if (scenario === 'unchanged' || scenario === 'restored' || useMine) {
            expect(writtenRequests()).toEqual([{ path: '/repo/src/a.ts', content: draftA, expectedHash: useMine ? 'disk-1' : 'base-a' }]);
        } else {
            expect(writtenRequests()).toEqual([]);
        }
        if (useMine || scenario === 'changed' || scenario === 'legacy') {
            expect(editorFor('a').getEditorText()).toBe(scenario === 'changed' ? draftB : draftA);
            if (!useMine) expect(headers.get('a')?.refusal?.kind).toBe('approvalStale');
        }
        if (scenario === 'use theirs') expect(editorFor('a').getEditorText()).toBe('first changed disk');
        if (scenario === 'discard draft') expect(editorFor('a').readSnapshot().isEditingFile).toBe(false);
    });

    it.each(['unchanged', 'changed', 'no editor', 'other person'] as const)(
        'routes a daemon Save Ask to the mounted App and settles the Agent result (%s)', async scenario => {
        const actionId = 'file.editor.save';
        const agentSessionId = 'requester-session';
        const accountId = 'account-a';
        const custodianAccountId = 'machine-custodian';
        const serverId = scope.serverId;
        const serverIdentityId = 'srv_workspace_file_details';
        const draft = 'The draft reviewed by the person';
        const home = workspaceFileDetailsApprovalHome(serverId);
        await home.installRequester(agentSessionId, scope.machineId);
        await home.require(actionId, 'agent');
        await home.require('daemon.filesystem.writeFile', 'ui');
        const mounted = scenario === 'no editor' ? null : await renderScreen(<RetainedEditors focused="a" />);
        if (mounted) {
            await act(async () => {
                editorFor('a').startEditingFile();
                editorFor('a').onEditorChange(draft);
            });
        }
        const { createClientActionReverseDispatcher, readClientActionApprovalOwner } = await loadBrowserDaemonRuntimeForTests();
        const { createUiClientActionReverseHandler } = await import('@/sync/ops/actions/clientActionReverseDispatch');
        const { createLazyDefaultActionExecutor } = await import('@/sync/ops/actions/lazyDefaultActionExecutor');
        const receive = createUiClientActionReverseHandler({
            serverId, accountId, machineId: scope.machineId, sessionScoped: true, isCurrent: () => true,
        });
        const signal = new AbortController().signal;
        const wire = vi.fn(async (method: string, payload: unknown,
            options: { principalAccountId: string | undefined }) => {
            expect(options.principalAccountId).toBe(accountId);
            expect(method).toBe(sessionUiActionClientRpcMethod());
            const request = UiActionDispatchRequestV1Schema.parse(JSON.parse(JSON.stringify(payload)));
            expect(request).toMatchObject({ actionId, sessionId: agentSessionId,
                context: { surface: 'agent', actionCaller: { kind: 'session', sessionId: agentSessionId } } });
            expect(request.context).not.toHaveProperty('serverId');
            expect(request.context).not.toHaveProperty('runtimeAccountId');
            expect(request.context).not.toHaveProperty('approvedActionReplay');
            expect(request.context.approvalRequired).toBe(true);
            return { ok: true as const, result: await receive(request, { signal }) };
        });
        const read = (artifactId: string) => {
            const body = home.artifacts.readPlainBody(artifactId);
            return body ? ApprovalRequestV2Schema.parse(JSON.parse(body)) : null;
        };
        const daemonCreate = vi.fn(async () => { throw new Error('The App must create the question'); });
        const agentMessages: { sessionId: string; message: string }[] = [];
        const daemon = createActionExecutor(createActionExecutorBoundaryFixture({
            buildApprovalPreview: ({ defaultPreview }) => defaultPreview,
            readApprovalOwner: id => readClientActionApprovalOwner(id) ?? 'local',
            approvalsCreate: daemonCreate,
            approvalsGet: async ({ artifactId }) => read(artifactId),
            approvalsUpdate: async ({ artifactId, request }) => {
                const row = home.artifacts.read(artifactId);
                if (!row) throw new Error('The App must have stored the finished request');
                home.artifacts.replaceStoredRow({ ...row, body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }) });
                return { ok: true };
            },
            sessionSendMessage: async ({ sessionId, message, authoredInput }) => {
                agentMessages.push({ sessionId, message });
                if (!authoredInput || !('localId' in authoredInput) || !authoredInput.localId) throw new Error('Expected an authored approval result');
                return { status: 'accepted', localId: authoredInput.localId };
            },
            clientActionExecute: createClientActionReverseDispatcher(() => ({
                hasConnectedClientRpcHandler: () => true, callConnectedClientRpc: wire,
            })),
        }));
        replayAtDaemon = daemon.replayApprovedApprovalRequest;
        const agent = {
            surface: 'agent', authority: 'account_automation', runtimeAccountId: accountId,
            serverId, serverIdentityId, defaultSessionId: agentSessionId, defaultSessionMachineId: scope.machineId,
            machineAdmission: { actorAccountId: accountId, custodianAccountId, machineId: scope.machineId,
                installationId: 'serving-installation', role: 'use', encryptionMode: 'plain' },
            actionRequestAttributionV1: {
                requestRef: 'edit-request', persona: { serverId, sessionId: agentSessionId }, origin: null,
                requester: { serverId, accountId: scenario === 'other person' ? custodianAccountId : accountId },
            },
            actionRequestId: 'save-from-daemon', actionCaller: { kind: 'session', sessionId: agentSessionId, turnDepth: 0, starterDepth: 0 },
            actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {
                [actionId]: { approvalRequiredSurfaces: ['agent'] },
            } }),
        } as const;
        const requested = await daemon.execute(actionId, { tabId: 'file:src/a.ts' }, agent);
        if (scenario === 'other person') {
            expect(requested).toMatchObject({ ok: false, errorCode: 'client_not_available' });
            expect(wire).not.toHaveBeenCalled();
            expect(daemonCreate).not.toHaveBeenCalled();
            expect(home.artifacts.list()).toEqual([]);
            expect(writtenRequests()).toEqual([]);
            return;
        }
        expect(wire, JSON.stringify(requested)).toHaveBeenCalledOnce();
        if (scenario === 'no editor') {
            expect(requested).toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
            expect(home.artifacts.list()).toEqual([]);
            expect(daemonCreate).not.toHaveBeenCalled();
            expect(writtenRequests()).toEqual([]);
            return;
        }
        expect(requested, JSON.stringify(requested)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: expect.any(String) } });
        expect(daemonCreate).not.toHaveBeenCalled();
        const { artifactId } = readRecord(requested.ok ? requested.result : null);
        if (typeof artifactId !== 'string') throw new Error('Expected App Approval artifact id');
        const request = read(artifactId);
        expect(request?.executionOriginV1).toMatchObject({ accountId, serverId, serverIdentityId,
            caller: { kind: 'session', sessionId: agentSessionId } });
        expect(JSON.stringify(request)).not.toContain(draft);
        const binding = { serverId, runtimeAccountId: accountId };
        const review = readFileEditorApprovalReview(request?.preview);
        expect(review).toMatchObject({ path: 'src/a.ts', baseHash: 'base-a' });
        if (scenario === 'unchanged') await mounted?.update(<RetainedEditors focused="b" />);
        expect(readFileEditorApprovalDraft(actionId, request?.actionArgs, binding, review).snapshot?.draft).toBe(draft);
        expect(writtenRequests()).toEqual([]);
        if (scenario === 'changed') await act(async () => { editorFor('a').onEditorChange('An unreviewed edit'); });
        actionBoundary.read.mockResolvedValue({ success: true, hash: 'reviewed-write' });
        const app = createLazyDefaultActionExecutor();
        const decide = () => app.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
            surface: 'ui', authority: 'present_user', serverId, expectedAccountId: accountId,
        });
        const execution = scenario === 'changed' ? { ok: false, errorCode: 'approval_stale' } : { ok: true };
        await act(async () => {
            expect(await decide()).toMatchObject({ ok: true, result: { execution } });
            await decide();
        });
        expect(wire).toHaveBeenCalledOnce();
        expect(writtenRequests()).toEqual(scenario === 'changed' ? [] : [
            { path: '/repo/src/a.ts', content: draft, expectedHash: 'base-a' },
        ]);
        expect(Modal.confirm).not.toHaveBeenCalled();
        expect(agentMessages).toHaveLength(1);
        expect(agentMessages[0].sessionId).toBe(agentSessionId);
        expect(JSON.parse(agentMessages[0].message)).toMatchObject({ artifactId, actionId, execution });
        expect(agentMessages[0].message).not.toContain(draft);
        expect(await daemon.execute('approval.request.get', { artifactId }, agent)).toMatchObject({
            ok: true, result: { request: { status: scenario === 'changed' ? 'failed' : 'executed', execution } },
        });
    });

    it('keeps the working draft and its Compare choice when the person keeps editing', async () => {
        const { runGuardedNavigation } = await import('@/utils/navigation/runGuardedNavigation');
        const content = (name: string) => [`one`, `${name} A`, 'middle', 'spacer', 'another line', 'still unchanged', `${name} B`, 'end', ''].join('\n');
        const tree = (name: string) => <KeyboardShortcutProvider handlers={{}}>
            <RetainedEditor id="a" focused fileText={content(name)} fileHash={name} />
        </KeyboardShortcutProvider>;
        const screen = await renderScreen(tree('base'));
        const alert = vi.spyOn(Modal, 'alert').mockImplementation((_title, _message, buttons) => {
            buttons?.find(button => button.style === 'cancel')?.onPress?.();
        });
        try {
            await act(async () => { editorFor('a').startEditingFile(); });
            await act(async () => { editorFor('a').onEditorChange(content('mine')); });
            await screen.update(tree('theirs'));
            await act(async () => { editorFor('a').startComparison(); });
            await vi.waitFor(() => expect(editorFor('a').comparison?.places).toHaveLength(2));
            await act(async () => { editorFor('a').usePlaceTheirs(0); });
            expect(editorFor('a').comparison?.places[0]?.choice).toBe('theirs');
            const navigate = vi.fn();
            await act(async () => { expect(await runGuardedNavigation(navigate)).toBe(false); });
            expect(alert).toHaveBeenCalledOnce();
            expect(navigate).not.toHaveBeenCalled();
            expect(editorFor('a').comparison?.places[0]?.choice).toBe('theirs');
            expect(editorFor('a').getEditorText()).toBe(content('mine'));
        } finally {
            alert.mockRestore();
            await screen.unmount();
        }
    });

    it.each([
        { machineId: 'm1', rootPath: '/other' },
        { machineId: 'm2', rootPath: '/repo' },
    ])('discards only the named draft when another workspace has the same path (%j)', async other => {
        const path = 'src/shared.ts';
        const first = scope;
        const second = { ...other, serverId: scope.serverId };
        const drafts = new Map<FileId, WorkspaceFileEditorDraft>();
        const context = { serverId: scope.serverId, runtimeAccountId: 'account-a' };
        const tree = () => <KeyboardShortcutProvider handlers={{}}>
            <RetainedEditor id="a" focused={false} target={first} path={path} drafts={drafts} />
            <RetainedEditor id="b" focused target={second} path={path} drafts={drafts} />
        </KeyboardShortcutProvider>;
        const screen = await renderScreen(tree());
        try {
            await act(async () => {
                editorFor('a').startEditingFile();
                editorFor('b').startEditingFile();
            });
            await act(async () => {
                editorFor('a').onEditorChange('first draft');
                editorFor('b').onEditorChange('second draft');
            });
            const namedFirst = readWorkspaceFileEditorHolder(first, 'account-a', path)!.tabId;
            expect(readWorkspaceFileEditorHolder(second, 'account-a', path)?.file?.read().text).toBe('second draft');
            await act(async () => {
                expect(await invokeScopeAction('file.editor.save', { tabId: `file:${path}` }, context))
                    .toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
            });
            actionBoundary.read.mockResolvedValueOnce({ success: true, hash: 'saved-a' });
            await act(async () => {
                expect(await invokeScopeAction('file.editor.save', { tabId: namedFirst }, context))
                    .toEqual({ status: 'saved', hash: 'saved-a' });
            });
            expect(writtenRequests()).toEqual([{ path: '/repo/src/shared.ts', content: 'first draft', expectedHash: 'base-a' }]);
            await act(async () => editorFor('a').onEditorChange('new first draft'));
            await act(async () => {
                expect(await invokeScopeAction('file.editor.resolve', { tabId: namedFirst, resolution: 'discardDraft' }, context))
                    .toMatchObject({ status: 'resolved' });
            });
            expect(editorFor('b').getEditorText()).toBe('second draft');
            expect(editorFor('a').readSnapshot().isEditingFile).toBe(false);
            await act(async () => {
                expect(await invokeScopeAction('file.editor.resolve', { tabId: `file:${path}`, resolution: 'discardDraft' }, context))
                    .toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
            });
            expect(drafts.get('b')?.editorText).toBe('second draft');
        } finally { await screen.unmount(); }
        const reopened = await renderScreen(tree());
        try {
            expect(editorFor('a').readSnapshot().isEditingFile).toBe(false);
            expect(editorFor('b').getEditorText()).toBe('second draft');
        } finally { await reopened.unmount(); }
    });

    it('saves a named file that is also open elsewhere without being edited', async () => {
        const path = 'src/shared.ts';
        const context = { serverId: scope.serverId, runtimeAccountId: 'account-a' };
        const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}>
            <RetainedEditor id="a" focused path={path} />
            <RetainedEditor id="b" focused={false} path={path} />
        </KeyboardShortcutProvider>);
        try {
            await act(async () => editorFor('a').startEditingFile());
            await act(async () => editorFor('a').onEditorChange('edited once'));
            actionBoundary.read.mockResolvedValueOnce({ success: true, hash: 'saved-a' });
            await act(async () => {
                expect(await invokeScopeAction('file.editor.save', { tabId: editorFor('a').documentId }, context))
                    .toEqual({ status: 'saved', hash: 'saved-a' });
            });
            expect(writtenRequests()).toEqual([{ path: '/repo/src/shared.ts', content: 'edited once', expectedHash: 'base-a' }]);
        } finally { await screen.unmount(); }
    });

    it('refuses an Action save without writing or losing the draft when its engine snapshot is unconfirmed', async () => {
        const screen = await renderScreen(<RetainedEditors focused="a" />);
        try {
            await act(async () => { editorFor('a').startEditingFile(); editorFor('a').onEditorChange('pending draft'); });
            editorFor('a').editorHandleRef.current = { getValue: () => 'pending draft',
                flushPendingChange: async () => { throw new Error('editor_document_snapshot_unconfirmed'); } };
            await act(async () => {
                await expect(invokeScopeAction('file.editor.save', { tabId: 'file:src/a.ts' },
                    { serverId: scope.serverId, runtimeAccountId: 'account-a' })).resolves.toMatchObject({ ok: false, errorCode: 'client_control_unavailable' });
            });
            expect(writtenRequests()).toEqual([]);
            expect(editorFor('a').getEditorText()).toBe('pending draft');
            expect(editorFor('a').refusal?.kind).toBe('failed');
            expect(editorFor('a').isEditingFile).toBe(true);
        } finally { await screen.unmount(); }
    });

    it('saves only the focused retained editor by keyboard, saves an addressed background tab with its current hash, and retires Account custody', async () => {
        const screen = await renderScreen(<RetainedEditors focused="a" />);
        expect(storage.getState().profileScope).toEqual({ serverId: scope.serverId, accountId: 'account-a' });
        expect(readWorkspaceFileEditorHolder(scope, 'account-a', 'src/a.ts')?.file?.read()).toEqual({ savedText: 'base a', text: 'base a', unsaved: false });
        expect(readWorkspaceFileEditorHolder(scope, 'account-b', 'src/a.ts')).toBeNull();
        expect(readWorkspaceFileEditorHolder({ ...scope, rootPath: '/repo2' }, 'account-a', 'src/a.ts')).toBeNull();
        expect(readWorkspaceFileEditorHolder({ ...scope, machineId: 'another-machine' }, 'account-a', 'src/a.ts')).toBeNull();
        await act(async () => { editorFor('a').startEditingFile(); editorFor('b').startEditingFile(); });
        await act(async () => { editorFor('a').onEditorChange('Alice a'); editorFor('b').onEditorChange('Alice b'); });
        // Seed through the settings owner so Account hydration retains this preference.
        await act(async () => {
            storage.getState().applySettingsLocal({
                keyboardSingleKeyShortcutsEnabled: false, keyboardShortcutOverridesV1: {}, keyboardShortcutDisabledCommandIdsV1: [] });
        });
        expect(Platform.OS).toBe('web');
        expect(editorFor('a').readSnapshot()).toMatchObject({ isEditingFile: true, dirty: true });
        expect(editorFor('b').readSnapshot()).toMatchObject({ isEditingFile: true, dirty: true });
        expect(readWorkspaceFileEditorHolder(scope, 'account-a', 'src/b.ts')?.file?.read()).toEqual({ savedText: 'base b', text: 'Alice b', unsaved: true });
        expect({ disabled: storage.getState().settings.keyboardShortcutDisabledCommandIdsV1,
            overrides: storage.getState().settings.keyboardShortcutOverridesV1 }).toEqual({ disabled: [], overrides: {} });

        const keyboardSave = async (id: FileId, hash: string) => {
            const expectedWrites = actionBoundary.calls.length + 1;
            const response = createDeferred<WorkspaceWriteFileResponse>();
            actionBoundary.read.mockImplementationOnce(async () => response.promise);
            const event = new browser.window.KeyboardEvent('keydown', { key: 's', code: 'KeyS', altKey: true, bubbles: true, cancelable: true });
            await act(async () => {
                browser.window.document.querySelector('textarea')!.dispatchEvent(event);
                expect(event.defaultPrevented).toBe(true);
            });
            await waitForHomeGovernance(() => expect({ writes: actionBoundary.calls.length, refusal: editorFor(id).refusal },
                `Keyboard Save for ${id} reaches the Machine without a refusal`).toEqual({ writes: expectedWrites, refusal: null }));
            await act(async () => { response.resolve({ success: true, hash }); });
            await waitForHomeGovernance(async () => {
                // The HTTP result updates refs first, then effects restore keyboard availability.
                await flushHookEffects();
                expect(editorFor(id).readSnapshot()).toMatchObject({ hash, dirty: false });
            });
            await flushHookEffects();
            expect(editorFor(id).isSavingEdits).toBe(false);
            expect(headers.get(id)?.shortcutLabel).toMatch(/S$/);
        };
        await keyboardSave('a', 'saved-a');
        expect(headers.get('a')?.shortcutLabel).toMatch(/S$/);
        expect(writtenRequests()).toEqual([{ path: '/repo/src/a.ts', content: 'Alice a', expectedHash: 'base-a' }]);
        expect(editorFor('a').readSnapshot()).toMatchObject({ dirty: false, hash: 'saved-a' });
        expect(editorFor('b').readSnapshot()).toMatchObject({ dirty: true, hash: 'base-b' });

        await screen.update(<RetainedEditors focused="b" />);
        await act(async () => { editorFor('a').onEditorChange('Alice a again'); });
        await keyboardSave('b', 'saved-b');
        expect(writtenRequests()).toEqual([
            { path: '/repo/src/a.ts', content: 'Alice a', expectedHash: 'base-a' },
            { path: '/repo/src/b.ts', content: 'Alice b', expectedHash: 'base-b' },
        ]);

        actionBoundary.read.mockResolvedValueOnce({ success: true, hash: 'saved-background-a' });
        let saved: unknown;
        await act(async () => {
            saved = await invokeScopeAction('file.editor.save', { tabId: 'file:src/a.ts' },
                { serverId: scope.serverId, runtimeAccountId: 'account-a' });
            // This assertion runs before React commits the new header snapshot.
            expect(ScopeActionOutputSchemas['file.editor.save'].parse(saved)).toEqual({ status: 'saved', hash: 'saved-background-a' });
            expect(readWorkspaceFileEditorHolder(scope, 'account-a', 'src/a.ts')?.file?.read()).toEqual({ savedText: 'Alice a again', text: 'Alice a again', unsaved: false });
        });
        expect(writtenRequests()[2]).toEqual({ path: '/repo/src/a.ts', content: 'Alice a again', expectedHash: 'saved-a' });

        await act(async () => { editorFor('a').onEditorChange('Alice pending'); });
        const previousSaveControl = headers.get('a')!.onSave;
        const pendingResponse = createDeferred<WorkspaceWriteFileResponse>();
        actionBoundary.read.mockImplementationOnce(async () => pendingResponse.promise);
        let pendingAction: Promise<unknown> | undefined;
        await act(async () => {
            pendingAction = invokeScopeAction('file.editor.save', { tabId: 'file:src/a.ts' },
                { serverId: scope.serverId, runtimeAccountId: 'account-a' });
        });
        await waitForHomeGovernance(() => expect(actionBoundary.calls).toHaveLength(4));
        await act(async () => { storage.setState({ profileScope: { serverId: scope.serverId, accountId: 'account-b' } }); });
        await act(async () => {
            pendingResponse.resolve({ success: true, hash: 'late-alice-result' });
            expect(await pendingAction).toMatchObject({ ok: false, errorCode: 'client_control_unavailable' });
        });
        expect(editorFor('a').readSnapshot()).toMatchObject({ isEditingFile: false, dirty: false, hash: 'base-a' });
        expect(readWorkspaceFileEditorHolder(scope, 'account-a', 'src/a.ts')).toBeNull();
        expect(readWorkspaceFileEditorHolder(scope, 'account-b', 'src/a.ts')?.file?.read()).toEqual({ savedText: 'base a', text: 'base a', unsaved: false });
        await act(async () => { editorFor('a').startEditingFile(); });
        await act(async () => { editorFor('a').onEditorChange('Bob private draft'); });
        const writesBeforeStaleCalls = writtenRequests();
        await act(async () => {
            previousSaveControl();
            expect(await invokeScopeAction('file.editor.save', { tabId: 'file:src/a.ts' },
                { serverId: scope.serverId, runtimeAccountId: 'account-a' })).toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
        });
        expect(writtenRequests()).toEqual(writesBeforeStaleCalls);
        expect(editorFor('a').getEditorText()).toBe('Bob private draft');
        expect(editorFor('a').readSnapshot()).toMatchObject({ dirty: true, hash: 'base-a' });

        await act(async () => { storage.setState({ profileScope: { serverId: scope.serverId, accountId: 'account-a' } }); });
        await act(async () => { editorFor('a').startEditingFile(); });
        await act(async () => { editorFor('a').onEditorChange('Alice before the Account switch'); });
        // The header calls this canonical async Save; hold its completion across the pre-commit switch.
        const beforeCommitSaveControl = editorFor('a').saveFileEdits;
        const writesBeforeAccountPublication = writtenRequests();
        accountReplacement = await TokenStorage.setCredentialsForServerUrlWithRollback('https://workspace-file-details.test',
            { serverId: scope.serverId }, { token: createAccountTokenForTests('account-b', { currentAccount: true }) });
        expect(accountReplacement).not.toBeNull();
        actionBoundary.read.mockResolvedValueOnce({ success: true, hash: 'must-not-retarget' });
        await act(async () => {
            storage.setState({ profileScope: { serverId: scope.serverId, accountId: 'account-b' } });
            // The previous owner is invoked after Account publication, before React commits its replacement.
            expect(await beforeCommitSaveControl()).toBe(false);
        });
        expect(writtenRequests()).toEqual(writesBeforeAccountPublication);
        expect(editorFor('a').getEditorText()).toBe('base a');
        await answerWorkspaceFileDetailsAccountActions(scope.serverId, 'account-b', scope.machineId);
        await act(async () => { await restoreConnectionToActiveServer({ token: createAccountTokenForTests('account-b', { currentAccount: true }) }); });
        actionBoundary.read.mockReset().mockResolvedValueOnce({ success: true, hash: 'saved-bob' });
        await act(async () => { editorFor('a').startEditingFile(); });
        await act(async () => { editorFor('a').onEditorChange('Bob after credential replacement'); });
        let replacementSave: unknown;
        await act(async () => {
            replacementSave = await invokeScopeAction('file.editor.save', { tabId: 'file:src/a.ts' },
                { serverId: scope.serverId, runtimeAccountId: 'account-b' });
        });
        expect({ result: replacementSave, refusal: editorFor('a').refusal, account: storage.getState().profileScope }).toEqual({
            result: { status: 'saved', hash: 'saved-bob' }, refusal: null,
            account: { serverId: scope.serverId, accountId: 'account-b' },
        });
        expect(writtenRequests().slice(writesBeforeAccountPublication.length)).toEqual([
            { path: '/repo/src/a.ts', content: 'Bob after credential replacement', expectedHash: 'base-a' },
        ]);
    });
});
