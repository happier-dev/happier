import type { AgentConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { describe, expect, it, vi } from 'vitest';
import { withCodexNativeAttachFixture } from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/runtime.nativeAttach.test-support.js';
import { createCodexAgentRuntime } from '../../../../../../../packages/plugins/codex/src/agent/runtime/engine.js';
import type { AgentMessage } from '@/agent/core/AgentMessage';
import type { ExecutionRunBackendStartContext } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createNativeAgentExecutionRunContextLeaseFactory, createNativeAgentExecutionRunHostRuntime,
    createNativeAgentSessionInteractionHostRuntime } from './nativeAgentExecutionRun';
import { createVoiceSessionContextLease } from './testkit/nativeSessionContext';

// Isolate only the OS-user startup lock of the Codex client.
vi.mock('node:os', async importOriginal => {
    const actual = await importOriginal<typeof import('node:os')>();
    return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: process.env.TMPDIR || actual.userInfo().homedir }) };
});

type NativeFixture = Parameters<Parameters<typeof withCodexNativeAttachFixture>[0]>[0];

/** The real host and Codex runtime over the fixture's socket: a Run inside its Session, or on its own. */
async function openCodexRun(fixture: NativeFixture, scope: 'session_owned' | 'detached', start: ExecutionRunBackendStartContext) {
    const runId = 'codex-background-task';
    const controller = new AbortController();
    const runtime = await createCodexAgentRuntime({ plugin: { id: 'happier.agent.codex', version: '0.0.0' },
        agent: { id: 'codex' }, signal: controller.signal });
    const lease = { pluginId: 'happier.agent.codex', pluginVersion: '0.0.0', agentId: 'happier.agent.codex/codex',
        localAgentId: 'codex', occurrenceId: runId, isCurrent: () => true };
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const options = { cwd: fixture.directory, runId, scope, backendId: 'codex', permissionMode: 'no_tools',
        isolation: { env: fixture.launchEnvironment.values }, start: { runClass: 'bounded', ioMode: 'request_response',
            retentionPolicy: 'ephemeral', ...start } } as const;
    if (scope === 'session_owned') {
        return createNativeAgentSessionInteractionHostRuntime({ runtime, lease, options, generationSignal: controller.signal,
            sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
            createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({
                services: { ...services, exec: fixture.exec, logger }, signal, async dispose() {} }) });
    }
    const createExecutionRunContext = createNativeAgentExecutionRunContextLeaseFactory({ lease, runId, start: options.start,
        permissionMode: 'no_tools', controllerOccurrenceId: 'controller', callId: 'call', sidechainId: 'sidechain',
        runtimeRegistry: null, directory: fixture.directory, machineId: 'machine', accountSettings: null });
    return createNativeAgentExecutionRunHostRuntime({ runtime, openRun: runtime.sessions?.open as AgentConversationOpener,
        lease, options, supportsResume: false, generationSignal: controller.signal, createExecutionRunContext,
        services: Promise.resolve(Object.assign({}, createUnavailablePluginServices(), { exec: fixture.exec, logger })) });
}

describe.each(['session_owned', 'detached'] as const)('Codex and tasks without tools (%s)', scope => {
    it.each([
        ['a Session title', { intent: 'task', intentInput: { taskId: 'session_title' } }],
        ['a dictation cleanup', { intent: 'task', intentInput: { taskId: 'voice_cleanup' } }],
        ['a commit message', { intent: 'scm_commit_message' }],
        ['memory hints', { intent: 'memory_hints' }],
        ['a deployment suggestion', { intent: 'task', intentInput: { taskId: 'deploy_suggestion' } }],
        ['the summary of an older Session', { intent: 'task', intentInput: { taskId: 'session_replay_summary' } }],
    ] as const)('writes %s, with everything Codex can switch off switched off', async (_name, start) => {
        await withCodexNativeAttachFixture(async fixture => {
            const host = await openCodexRun(fixture, scope, start);
            try {
                const { runtimeId } = await host.provisionRuntime();
                await expect(host.deliverInput(runtimeId, { text: 'Write it.' })).resolves.toMatchObject({ status: 'admitted' });
                const thread = fixture.requests.find(request => request.method === 'thread/start')?.params;
                expect(thread).toMatchObject({ approvalPolicy: 'never', permissions: ':read-only', ephemeral: true });
                // The title is no conversation: it stays out of the person's Codex history.
                expect(fixture.requests.some(request => request.method === 'thread/name/set')).toBe(false);
                const launch = fixture.nativeLaunches[0]?.join(' ') ?? '';
                for (const off of ['shell_tool', 'apps', 'plugins', 'hooks']) expect(launch).toContain(`features.${off}=false`);
                expect(launch).toContain('notify=[]');
            } finally { await host.dispose(); }
        }, { turnIdForStart: () => 'turn-1' });
    });

    it('returns the title although Codex first asked for a tool and was refused', async () => {
        await withCodexNativeAttachFixture(async fixture => {
            const host = await openCodexRun(fixture, scope, { intent: 'task', intentInput: { taskId: 'session_title' } });
            const messages: AgentMessage[] = [];
            host.subscribeMessages(message => { messages.push(message); });
            try {
                const { runtimeId } = await host.provisionRuntime();
                await host.deliverInput(runtimeId, { text: 'Write it.' });
                const turn = { threadId: 'fresh-thread', turnId: 'turn-1' };
                const patch = { id: 'patch', type: 'fileChange', changes: [{ path: 'a.txt', kind: { type: 'add' }, diff: '+a' }] };
                fixture.emitNotification('item/started', { ...turn, item: { ...patch, status: 'inProgress' } });
                fixture.emitNotification('item/completed', { ...turn, item: { ...patch, status: 'declined' } });
                fixture.emitNotification('item/agentMessage/delta', { ...turn, itemId: 'title', delta: 'Fix the login page' });
                fixture.emitNotification('item/completed', { ...turn, item: { id: 'title', type: 'agentMessage', text: 'Fix the login page' } });
                const completion = host.waitForTurnCompletion!();
                fixture.emitNotification('turn/completed', { threadId: 'fresh-thread', turn: { id: 'turn-1', status: 'completed' } });
                await completion;
                expect(JSON.stringify(messages)).toContain('Fix the login page');
            } finally { await host.dispose(); }
        }, { turnIdForStart: () => 'turn-1' });
    });

    it.each([
        ['a Run a person limited to no tools', { intent: 'delegate' }],
        ['a side question a person set to no tools', { intent: 'side_question' }],
        ['a Workflow step without tools', { intent: 'agent', intentInput: {} }],
    ] as const)('still refuses %s', async (_name, start) => {
        await withCodexNativeAttachFixture(async fixture => {
            const host = await openCodexRun(fixture, scope, start as ExecutionRunBackendStartContext);
            try {
                const outcome = await (async () => {
                    const { runtimeId } = await host.provisionRuntime();
                    return await host.deliverInput(runtimeId, { text: 'Do it.' });
                })().catch((error: unknown) => error);
                expect(outcome).toMatchObject(outcome instanceof Error
                    ? { code: 'codex_tool_restriction_unsupported_runtime' }
                    : { status: 'rejected', diagnostic: { code: 'codex_tool_restriction_unsupported_runtime' } });
                expect(fixture.requests.some(request => request.method === 'thread/start')).toBe(false);
            } finally { await host.dispose(); }
        });
    });
});
