// @vitest-environment jsdom
import { afterAll, expect, it, vi } from 'vitest';
import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { DemoStory } from '@happier-dev/protocol/demo/story';
import { decodeTerminalStreamBytesFrame } from '@happier-dev/protocol/terminal/stream';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import type { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import { installDemoBrowserStorage } from './demoStorage';
import type { DemoClock } from './turnPlayer';

installDemoBrowserStorage();
afterAll(installBrowserStorageLockBoundary());
const { bootDemoRuntime } = await import('./demoBoot');
const { readCurrentServerCredentialAccountScopeLifetime } = await import('@/sync/domains/scope/serverCredentialAccountScope');
const defaultActions = await import('@/sync/ops/actions/defaultActionExecutor');
const { runtimeFetch } = await import('@/utils/system/runtimeFetch');
const { machineRpcWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');

type DemoActionId = Parameters<ReturnType<typeof defaultActions.createDefaultActionExecutor>['execute']>[0];

function parseDemoActionResult(id: DemoActionId, result: unknown) {
    const schema = getActionSpec(id).outputSchema;
    if (!schema) throw new Error(`Missing output schema for ${id}`);
    return schema.parse(result);
}

async function executeDemoAction(id: DemoActionId,
    input: unknown, scope: { serverId: string; accountId: string }) {
    const executor = defaultActions.createDefaultActionExecutor();
    const envelope = ActionExecuteResultSchema.parse(await executor.execute(id, input,
        { surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId }));
    if (!envelope.ok) throw new Error(envelope.errorCode ?? envelope.error);
    return parseDemoActionResult(id, envelope.result);
}

it('uses the mounted File owner to switch between the seeded source and working diff', async () => {
    const { story, scope } = await bootDemoRuntime(new URL('/?capture', location.origin));
    const { act, renderHook } = await import('@/dev/testkit/hooks/renderHook');
    const { useMountedScopeActionCommand } = await import('@/components/approvals/useMountedScopeActionCommand');
    const tabId = `file:${story.checkout.diff.path}`;
    type FileOwner = import('@/sync/ops/actions/scopeActionFamily').FileViewActionOwner;
    let current: FileOwner = { tabId, ...scope, active: true, mode: 'changes', changesScope: { kind: 'session' }, blame: false,
        availableModes: ['view', 'changes'], blameAvailable: false, changesScopeAvailable: true,
        set: patch => { current = { ...current, ...patch }; return true; },
    };
    const owner = { kind: 'file.view', read: () => current } as const;
    const hook = await renderHook(() => useMountedScopeActionCommand(scope));
    try {
        await act(async () => {
            expect(await hook.getCurrent()('file.view.set', { tabId, mode: 'view' }, owner)).toBe(true);
            expect(current.mode).toBe('view');
            expect(await hook.getCurrent()('file.view.set', { tabId, mode: 'changes', changesScope: { kind: 'workingTree' } }, owner)).toBe(true);
        });
        expect(current).toMatchObject({ mode: 'changes', changesScope: { kind: 'workingTree' } });
        await expect(defaultActions.createDefaultActionExecutor().execute('file.view.set', { tabId, mode: 'view' }, { surface: 'ui', ...scope }))
            .resolves.toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
        expect(current.mode).toBe('changes');
    } finally { await hook.unmount(); }
});

it('opens the shared checkout through the file browser and SCM entry points', async () => {
    const { story, scope } = await bootDemoRuntime(new URL('/?capture', location.origin));
    const { machineFilesystemListRoots, machineFilesystemListDirectory } = await import('@/sync/ops/machineFileBrowser');
    const { invokeWorkspaceFileSystemAction } = await import('@/sync/ops/workspaceFileSystem/actionInvocation');
    const { workspaceStatFile } = await import('@/sync/ops/workspaceFileSystem/fileReadWrite');
    const { workspaceFileSystemTargetFromScope } = await import('@/sync/ops/workspaceFileSystem/workspaceTarget');
    const { refreshWorkspaceFileDetails } = await import('@/components/workspaces/files/details/workspaceFileDetails/refreshWorkspaceFileDetails');
    const fs = await import('@happier-dev/protocol/actions/filesystemActionFamily');
    const { DaemonWorkspaceFileListResponseSchema } = await import('@happier-dev/protocol/machines/workspaceFiles');
    const scm = await import('@happier-dev/protocol/scm');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    const machineId = story.machines[0].id;
    const root = story.checkout.root;
    const options = { serverId: scope.serverId, accountId: scope.accountId };
    expect(await machineFilesystemListRoots(machineId, options)).toMatchObject({ ok: true, roots: [{ path: root }] });
    expect(await machineFilesystemListDirectory(machineId, { path: root, includeFiles: true }, options))
        .toMatchObject({ ok: true, entries: expect.arrayContaining([{ type: 'directory', name: 'src', path: root + '/src' }]) });
    const file = await invokeWorkspaceFileSystemAction({ machineId, rootPath: root, serverId: scope.serverId },
        'daemon.filesystem.readFile', { rootPath: root, path: story.checkout.diff.path }, options);
    expect(file.ok && fs.FilesystemReadFileOutputSchema.parse(file.result)).toMatchObject({ success: true });
    const workspace = { machineId, serverId: scope.serverId, rootPath: root };
    await expect(workspaceStatFile(workspaceFileSystemTargetFromScope(workspace), story.checkout.diff.path))
        .resolves.toMatchObject({ success: true, exists: true, kind: 'file',
            sizeBytes: new TextEncoder().encode(story.checkout.diff.after).length });
    const preview = await refreshWorkspaceFileDetails({
        scope: workspace,
        filePath: story.checkout.diff.path,
        diffMode: 'pending',
        fileEntryKind: 'modified',
    });
    expect(preview).toMatchObject({
        error: null,
        fileContent: { content: story.checkout.diff.after },
        diffContent: expect.stringContaining(story.checkout.diff.path),
    });
    const list = await invokeWorkspaceFileSystemAction({ machineId, rootPath: root, serverId: scope.serverId },
        'daemon.filesystem.listDirectory', { rootPath: root, path: 'src' }, options);
    expect(list.ok && fs.FilesystemListDirectoryOutputSchema.parse(list.result)).toMatchObject({ success: true });
    const tree = await invokeWorkspaceFileSystemAction({ machineId, rootPath: root, serverId: scope.serverId },
        'daemon.filesystem.getDirectoryTree', { rootPath: root, path: '.', maxDepth: 5 }, options);
    expect(tree.ok && fs.FilesystemGetDirectoryTreeOutputSchema.parse(tree.result)).toMatchObject({
        success: true, tree: { children: expect.arrayContaining([expect.objectContaining({ path: 'src' })]) },
    });
    const recent = await invokeWorkspaceFileSystemAction({ machineId, rootPath: root, serverId: scope.serverId },
        fs.FILESYSTEM_BROWSER_ACTION_IDS_V1.listFiles, { rootPath: root, query: story.checkout.diff.path }, options);
    expect(recent.ok && DaemonWorkspaceFileListResponseSchema.parse(recent.result)).toMatchObject({ ok: true, paths: [story.checkout.diff.path] });
    const rpc = (method: string, payload: unknown) => machineRpcWithServerScope({ machineId, ...options, method, payload });
    expect(scm.ScmBackendDescribeResponseSchema.parse(await rpc(RPC_METHODS.SCM_BACKEND_DESCRIBE, { cwd: root }))).toMatchObject({ isRepo: true });
    expect(scm.ScmStatusSnapshotResponseSchema.parse(await rpc(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: root })))
        .toMatchObject({ snapshot: { entries: [{ path: story.checkout.diff.path }] } });
    expect(scm.ScmDiffFileResponseSchema.parse(await rpc(RPC_METHODS.SCM_DIFF_FILE, { cwd: root, path: story.checkout.diff.path })))
        .toMatchObject({ success: true, diff: expect.stringContaining(story.checkout.diff.path) });
    const commit = { cwd: root, commit: 'HEAD' };
    const unavailableCommit = { success: false, errorCode: scm.SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED };
    expect(scm.ScmDiffCommitResponseSchema.parse(await rpc(RPC_METHODS.SCM_DIFF_COMMIT, commit))).toMatchObject(unavailableCommit);
    expect(await executeDemoAction('scm.diff.commit', commit, scope)).toMatchObject(unavailableCommit);
    expect(await executeDemoAction('scm.status.snapshot', { cwd: root }, scope)).toMatchObject({ success: true });
    expect(await executeDemoAction('scm.diff.file', { cwd: root, path: story.checkout.diff.path }, scope))
        .toMatchObject({ success: true, diff: expect.stringContaining(story.checkout.diff.path) });
});

it('holds an idle terminal read, wakes on input and settles on close without timers', async () => {
    const setTimeout = vi.fn(globalThis.setTimeout);
    const { story, scope } = await bootDemoRuntime(new URL('/?capture', location.origin), { now: Date.now, setTimeout, clearTimeout });
    const term = await import('@/sync/ops/machineTerminal');
    const machine = story.machines[0].id;
    const opts = { serverId: scope.serverId, accountId: scope.accountId };
    const open = await term.machineTerminalEnsure(machine, { terminalKey: 'checkout', cwd: story.checkout.root }, opts);
    expect(open.ok).toBe(true);
    if (!open.ok) throw new Error(open.error);
    const terminalId = open.terminalId;
    expect(await term.machineTerminalList(machine, opts)).toMatchObject({ ok: true, terminals: [{ terminalId }] });
    const read = (byteOffset: number) => term.machineTerminalStreamReadBytes(machine, { terminalId, byteOffset, holdForOutput: true }, opts);
    const first = await read(0);
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.code);
    const firstFrame = first.frames[0];
    expect(firstFrame?.t).toBe('bytes');
    if (firstFrame?.t !== 'bytes') throw new Error('Expected initial terminal output');
    expect(new TextDecoder().decode(decodeTerminalStreamBytesFrame(firstFrame))).toContain(story.checkout.terminal.frames.join(''));
    const settled = vi.fn();
    const waiting = read(first.nextByteOffset).then(value => { settled(); return value; });
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    expect(await term.machineTerminalInput(machine, { terminalId, data: 'pwd\r' }, opts)).toEqual({ ok: true });
    const next = await waiting;
    expect(next.ok && next.frames.some(frame => frame.t === 'bytes'
        && new TextDecoder().decode(decodeTerminalStreamBytesFrame(frame)).includes(story.checkout.root))).toBe(true);
    if (!next.ok) throw new Error(next.code);
    expect(await term.machineTerminalStreamSendInput(machine, { terminalId, event: { t: 'text', text: 'unknown\r' } }, opts)).toEqual({ ok: true });
    const help = await read(next.nextByteOffset);
    if (!help.ok) throw new Error(help.code);
    expect(help.frames.some(frame => frame.t === 'bytes'
        && new TextDecoder().decode(decodeTerminalStreamBytesFrame(frame)).includes('Type help'))).toBe(true);
    expect(await term.machineTerminalResize(machine, { terminalId, cols: 80, rows: 25 }, opts)).toEqual({ ok: true });
    const done = read(help.nextByteOffset);
    expect(await term.machineTerminalClose(machine, { terminalId }, opts)).toEqual({ ok: true });
    expect(await done).toMatchObject({ ok: true, done: true });
    const routing = { machineId: machine, serverId: scope.serverId };
    const action = (id: DemoActionId, input: object) => executeDemoAction(id, { ...routing, ...input }, scope);
    const opened = await action('machines.terminal.open', { terminalKey: 'action', cwd: story.checkout.root });
    expect(opened).toMatchObject({ ok: true, terminalId: expect.any(String) });
    const actionTerminal = { terminalId: (opened as { terminalId: string }).terminalId };
    expect(await action('machines.terminal.list', {})).toMatchObject({ ok: true, terminals: [actionTerminal] });
    const file = story.checkout.diff.path;
    expect(await action('machines.terminal.write', { ...actionTerminal,
        event: { t: 'text', text: `ls\rcat ${file}\rgit status\rgit diff\rhelp\rclear\r` } })).toEqual({ ok: true });
    const { TerminalStreamReadResponseSchema } = await import('@happier-dev/protocol/terminal/stream');
    const actionRead = TerminalStreamReadResponseSchema.parse(await action('machines.terminal.read', { ...actionTerminal, byteOffset: 0 }));
    if (!actionRead.ok) throw new Error(actionRead.code);
    const output = actionRead.frames.flatMap(frame => frame.t === 'bytes'
        ? [new TextDecoder().decode(decodeTerminalStreamBytesFrame(frame)).replaceAll('\r\n', '\n')] : []).join('');
    expect(output).toContain(Object.keys(story.checkout.files)[0].split('/')[0]);
    expect(output).toContain(story.checkout.files[file]);
    expect(output).toContain(`modified: ${file}`);
    expect(output).toContain(`+++ b/${file}`);
    expect(output).toContain('Try pwd, ls');
    expect(output).toContain('\x1b[2J');
    expect(await action('machines.terminal.close', actionTerminal)).toEqual({ ok: true });
    expect(setTimeout).not.toHaveBeenCalled();
});

it('opens and closes the mounted terminal through the demo Account lifetime', async () => {
    const { story, scope } = await bootDemoRuntime(new URL('/?capture', location.origin));
    const { renderHook } = await import('@/dev/testkit');
    const { useMachineTerminalActionAdmission } = await import('@/hooks/machine/useMachineTerminalActionAdmission');
    const request = { terminalKey: 'demo-mounted-shell', cwd: story.checkout.root, cols: 80, rows: 24 };
    const hook = await renderHook(() => useMachineTerminalActionAdmission({
        terminalKey: request.terminalKey, serverId: scope.serverId, machineId: story.machines[0].id,
    }));
    try {
        const signal = new AbortController().signal;
        await expect(hook.getCurrent().capture(signal)).resolves.toMatchObject({ scope });
        const opened = await hook.getCurrent().admit(request, false, signal);
        expect(opened).toMatchObject({ ok: true });
        if (!opened.ok) throw new Error(opened.errorCode);
        await expect(hook.getCurrent().close(opened.terminalId, scope)).resolves.toBe(true);
    } finally { await hook.unmount(); }
});

function demoComposerReply({ discussionId, localId, replyTarget, content }: DemoStory['discussion']['reply']) {
    if (!localId) throw new Error('Expected a local ID for the demo reply');
    return { discussionId, localId, replyTarget, content } satisfies Parameters<ReturnType<typeof createDiscussionClient>['reply']>[0];
}

it('reconciles Discussion replies and preserves exact-read refusals through the client', async () => {
    const setTimeout = vi.fn(globalThis.setTimeout);
    const { backend, story, scope } = await bootDemoRuntime(new URL('/?capture', location.origin), { now: Date.now, setTimeout, clearTimeout });
    const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
    const { getDiscussionRepository, retireDiscussionRepository } = await import('@/sync/ops/discussions/discussionRepositoryRegistry');
    const { DISCUSSION_HTTP_PATHS_V1, DiscussionExactMessagesResponseV1Schema, DiscussionAttentionResponseV1Schema } =
        await import('@happier-dev/protocol/discussions/api');
    const client = () => createDiscussionClient({ scope, availability: 'available' });
    const { summary, messages } = story.discussion;
    const reply = demoComposerReply(story.discussion.reply);
    expect(await client().list()).toMatchObject({ kind: 'succeeded', value: { discussions: [{ id: summary.id }] } });
    expect(await client().get(summary.id)).toMatchObject({ kind: 'succeeded' });
    expect(await client().read(summary.id, { limit: 1 })).toMatchObject({ kind: 'succeeded', value: { hasMoreOlder: true, messages: [messages[1]] } });
    const address = { serverId: scope.serverId };
    const repository = () => getDiscussionRepository({ scope, address, client: client() });
    await repository().refreshDiscussion(summary.id);
    expect(repository().getSnapshot().threads[summary.id].messages.map(message => message.id)).toEqual(messages.map(message => message.id));
    const draftAddress = { kind: 'discussion', discussionId: summary.id } as const;
    const { captureSessionDraftCurrentness } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
    const currentness = captureSessionDraftCurrentness({ scope, address: draftAddress });
    expect(await repository().post({ ...reply,
        draftSubmission: { scope, address: draftAddress, currentness } })).toMatchObject({ kind: 'succeeded', value: { message: { localId: reply.localId } } });
    expect(await client().reply(reply)).toMatchObject({ kind: 'succeeded', value: { messageSeq: 3 } });
    expect(await client().read(summary.id, { localId: reply.localId })).toMatchObject({ kind: 'succeeded', value: { messages: [{ localId: reply.localId }] } });
    expect(await client().read(summary.id)).toMatchObject({ kind: 'succeeded', value: { messageSeq: 4 } });
    retireDiscussionRepository({ scope, address });
    await repository().refreshDiscussion(summary.id);
    expect(repository().getSnapshot().threads[summary.id].messages.filter(message => message.localId === reply.localId)).toHaveLength(1);
    expect(await client().attention()).toMatchObject({ kind: 'succeeded', value: { discussions: [{ discussion: { id: summary.id } }] } });
    const exact = [{ discussionId: summary.id, messageId: messages[0].id }];
    expect(await client().exactMessages(exact)).toMatchObject({ kind: 'succeeded', value: { discussions: [{ messages: [messages[0]] }] } });
    DiscussionAttentionResponseV1Schema.parse(await (await runtimeFetch(DISCUSSION_HTTP_PATHS_V1.attention)).json());
    DiscussionExactMessagesResponseV1Schema.parse(await (await runtimeFetch(DISCUSSION_HTTP_PATHS_V1.exactMessages,
        { method: 'POST', body: JSON.stringify({ messages: exact }) })).json());
    backend.registerHttp(DISCUSSION_HTTP_PATHS_V1.exactMessages, () => Response.json({ error: 'demo_unavailable' }, { status: 503 }));
    expect(await client().exactMessages(exact)).toEqual({ kind: 'failed', errorCode: 'demo_unavailable' });
    backend.registerHttp(DISCUSSION_HTTP_PATHS_V1.exactMessages, async () => {
        const { demoUnavailableError } = await import('@/sync/runtime/demoUnavailable');
        throw demoUnavailableError('exact messages');
    });
    expect(await client().exactMessages(exact)).toEqual({ kind: 'failed', errorCode: 'demo_unavailable' });
    expect(await repository().setReadState(summary.id, 4)).toEqual({ kind: 'stopped', errorCode: 'demo_unavailable' });
    const { replyTarget: _target, ...post } = reply;
    expect(await client().post({ ...post, localId: 'top-level' })).toMatchObject({ kind: 'succeeded', value: { messageSeq: 5 } });
    expect(setTimeout).not.toHaveBeenCalled();
    retireDiscussionRepository({ scope, address });
});

it('serves Workflow pages and refreshes the submitted run through scoped invalidation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const pending = new Set<ReturnType<typeof setTimeout>>();
    const clock: DemoClock = {
        now: Date.now,
        setTimeout(callback, delay) {
            const timer = setTimeout(() => {
                pending.delete(timer);
                callback();
            }, delay);
            pending.add(timer);
            return timer;
        },
        clearTimeout(timer) {
            pending.delete(timer);
            clearTimeout(timer);
        },
    };
    try {
        const { story, scope } = await bootDemoRuntime(new URL(location.href), clock);
        await vi.advanceTimersByTimeAsync(12_500);
        expect(pending.size).toBe(0);
        const { subscribeVisibleWorkflowRunListInvalidation } = await import('@/sync/domains/workflows/workflowRunListInvalidation');
        const { callWorkflowAction } = await import('@/sync/domains/workflows/callWorkflowAction');
        const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
        const lifetime = readCurrentServerCredentialAccountScopeLifetime(scope.serverId)!;
        const runId = '88888888-8888-4888-8888-888888888888';
        const invalidate = vi.fn();
        const other = vi.fn();
        const stop = subscribeVisibleWorkflowRunListInvalidation({ lifetime, runId, invalidate, isVisibleWindowLoaded: () => true });
        const stopOther = subscribeVisibleWorkflowRunListInvalidation({ lifetime, runId: 'other-run', invalidate: other, isVisibleWindowLoaded: () => true });
        try {
            const call = (actionId: DemoActionId, input: unknown) => callWorkflowAction({
                actionId, input, accountLifetime: lifetime,
                parseResult: result => parseDemoActionResult(actionId, result),
            });
            const definitionId = story.workflow.id;
            expect(await call('workflow.definition.list', {})).toMatchObject({ definitions: [{ definitionId }] });
            expect(await call('workflow.definition.get', { definitionId })).toMatchObject({ definition: story.workflow.definition });
            expect(await call('artifact.access.grants.list', { artifactId: definitionId })).toMatchObject({
                artifactId: definitionId, ownerAccountId: scope.accountId, access: 'owner', grants: [],
            });
            const start = { runId, source: { kind: 'saved', definitionId, revision: { headerVersion: 1, bodyVersion: 1 } } };
            expect(await call('workflow.run.start', start)).toMatchObject({ admission: 'created', run: { id: runId, state: 'running' } });
            expect(await call('workflow.run.start', start)).toMatchObject({ admission: 'existing', run: { id: runId } });
            expect(await call('workflow.run.list', { runIds: [runId] })).toMatchObject({ runs: [{ id: runId }] });
            const discussion = createDiscussionClient({ scope, availability: 'available' });
            const { summary } = story.discussion;
            const reply = demoComposerReply(story.discussion.reply);
            expect(await discussion.reply(reply)).toMatchObject({ kind: 'succeeded', value: { messageSeq: summary.messageSeq + 1 } });
            expect(await discussion.read(summary.id)).toMatchObject({ kind: 'succeeded', value: { messageSeq: summary.messageSeq + 1 } });
            await vi.advanceTimersByTimeAsync(story.workflow.runSteps.at(-1)!.atMs);
            expect(await discussion.read(summary.id)).toMatchObject({ kind: 'succeeded', value: { messageSeq: summary.messageSeq + 2 } });
            expect(await call('workflow.run.get', { runId })).toMatchObject({ run: { id: runId, state: 'succeeded' } });
            expect(await call('workflow.run.invocations.list', { runId, includeContent: true })).toMatchObject({
                invocations: story.workflow.runSteps.at(-1)!.invocations.invocations.map(() => ({ runId, lifecycle: 'completed' })),
            });
            expect(invalidate).toHaveBeenCalledTimes(story.workflow.runSteps.length);
            expect(invalidate).toHaveBeenLastCalledWith({ runIds: [runId], summaryCurrent: false });
            expect(other).not.toHaveBeenCalled();
            expect(pending.size).toBe(0);
        } finally { stop(); stopOther(); }

        const capture = await bootDemoRuntime(new URL('/?capture', location.origin), clock);
        const captureRunId = '99999999-9999-4999-8999-999999999999';
        expect(await executeDemoAction('workflow.run.start', { runId: captureRunId, executionTarget: { kind: 'session' }, source: {
            kind: 'inline', sourceArtifactId: capture.story.workflow.id, definition: capture.story.workflow.definition,
        } }, capture.scope)).toMatchObject({ admission: 'created', run: { id: captureRunId, state: 'succeeded' } });
        expect(await executeDemoAction('workflow.run.get', { runId: captureRunId }, capture.scope)).toMatchObject({
            acceptedContext: { source: { kind: 'inline', sourceArtifactId: capture.story.workflow.id } },
        });
        expect(pending.size).toBe(0);
    } finally { vi.useRealTimers(); }
});
