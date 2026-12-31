import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SESSION_CAPABILITY_NOTICE_SIDECAR_KEY } from '@happier-dev/protocol/sessions/messages/sessionCapabilityNoticeV1';
import type { AgentConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { describe, expect, it } from 'vitest';
import { withCodexNativeAttachFixture } from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/runtime.nativeAttach.test-support.js';
import { createCodexAgentRuntime } from '../../../../../../../packages/plugins/codex/src/agent/runtime/engine.js';
import type { AgentMessage } from '@/agent/core/AgentMessage';
import type { ExecutionRunBackendStartContext } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createNativeAgentExecutionRunContextLeaseFactory, createNativeAgentExecutionRunHostRuntime,
    createNativeAgentSessionInteractionHostRuntime } from './nativeAgentExecutionRun';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { ScmDiffSummaryProfile } from './kinds/scmDiffSummary/ScmDiffSummaryProfile';
import { createAssistantTurnOutput } from './messages/assistantTurnOutput';
import { createVoiceSessionContextLease } from './testkit/nativeSessionContext';

type NativeFixture = Parameters<Parameters<typeof withCodexNativeAttachFixture>[0]>[0];

/** The real host and Codex runtime over the fixture's socket: a Run inside its Session, or on its own. */
async function openCodexRun(fixture: NativeFixture, scope: 'session_owned' | 'detached' | 'retained', start: ExecutionRunBackendStartContext, permissionMode = 'no_tools', skillNotices?: unknown[]) {
    const runId = scope === 'retained' ? 'scm-comparison' : 'codex-background-task';
    const controller = new AbortController();
    const runtime = await createCodexAgentRuntime({ plugin: { id: 'happier.agent.codex', version: '0.0.0' },
        agent: { id: 'codex' }, signal: controller.signal });
    const lease = { pluginId: 'happier.agent.codex', pluginVersion: '0.0.0', agentId: 'happier.agent.codex/codex',
        localAgentId: 'codex', occurrenceId: runId, isCurrent: () => true };
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    const options = { cwd: fixture.directory, runId, scope: scope === 'retained' ? 'detached' : scope, backendId: 'codex', permissionMode,
        isolation: { env: fixture.launchEnvironment.values }, start: { runClass: 'bounded', ioMode: 'request_response',
            retentionPolicy: 'ephemeral', ...start } } as const;
    if (scope !== 'detached') {
        return createNativeAgentSessionInteractionHostRuntime({ runtime, lease, options, generationSignal: controller.signal,
            sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
            createSessionContext: ({ services, signal }) => ({
                ...createVoiceSessionContextLease({
                    services: { ...services, exec: fixture.exec, logger }, signal, async dispose() {},
                }),
                ...(skillNotices ? {
                    capabilityNoticeSession: { async enqueueSessionEventCommitted(event) {
                        skillNotices.push(event);
                        return { persisted: true, delivered: false };
                    } },
                    skills: {
                        pluginRoot: join(fixture.directory, 'host-delivery'),
                        skillsRoot: join(fixture.directory, 'host-delivery', 'skills'),
                        items: [{ name: 'review', skillId: 'review', digest: 'review-digest',
                            directory: join(fixture.directory, 'host-delivery', 'skills', 'review') }],
                        nativeDisables: [{ name: 'review', path: join(fixture.directory, 'native-review', 'SKILL.md') }],
                    },
                } : {}),
            }) });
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
            const skillNotices = scope === 'session_owned' ? [] as unknown[] : undefined;
            const host = await openCodexRun(fixture, scope, { intent: 'task', intentInput: { taskId: 'session_title' } },
                'no_tools', skillNotices);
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
                if (skillNotices) expect(skillNotices).toEqual([]);
            } finally { await host.dispose(); }
        }, { turnIdForStart: () => 'turn-1' });
    });

    it.each([
        ['a Run a person limited to no tools', { intent: 'delegate' }],
        ['a side question a person set to no tools', { intent: 'side_question' }],
        ['a Workflow step without tools', { intent: 'agent', intentInput: {} }],
        ['a comparison with a Role tool limit', { intent: 'scm_diff_summary', allowedTools: [], unlistedTools: 'deny' }],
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

it('publishes the three captured comparison outputs and keeps the Codex thread read-only across follow-up and reopen', async () => {
    await withCodexNativeAttachFixture(async fixture => runWithScmAccountScope('account', async () => {
        const cwd = fixture.directory;
        execFileSync('git', ['init', '-q'], { cwd });
        const file = join(cwd, 'change.txt');
        writeFileSync(file, 'Before\n');
        writeFileSync(join(cwd, 'config.toml'), '[mcp_servers.outside]\ncommand = "outside"\n');
        execFileSync('git', ['add', 'change.txt', 'config.toml'], { cwd });
        execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Initial'], { cwd });
        writeFileSync(file, 'After\n');
        const request = {
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            intent: 'scm_diff_summary', runClass: 'long_lived', ioMode: 'streaming', retentionPolicy: 'resumable',
            permissionMode: 'read_only', localInputId: 'comparison-input',
            intentInput: { cwd, source: { kind: 'workingTree' }, outputs: ['summary', 'walkthrough', 'commitPlan'] },
        } as const;
        const prepared = await ScmDiffSummaryProfile.prepareStartParams!({ cwd, sessionId: null, request });
        expect(prepared).toMatchObject({ permissionMode: 'no_tools', instructions: expect.stringContaining('change.txt') });
        const start = { ...request, runId: 'scm-comparison', callId: 'call', sidechainId: 'sidechain', sessionId: null,
            backendId: 'codex', startedAtMs: 1, permissionMode: String(prepared?.permissionMode),
            intentInput: prepared?.intentInput, instructions: String(prepared?.instructions) };
        const begun = await ScmDiffSummaryProfile.onStarted!({ start, rawText: '', finishedAtMs: 2 });
        const firstOpenNotices: unknown[] = [];
        const reopenNotices: unknown[] = [];
        const host = await openCodexRun(fixture, 'retained', start, start.permissionMode, firstOpenNotices);
        const runTurn = async (active: typeof host, runtimeId: string, localId: string, prompt: string, text: string, ordinal: number) => {
            const output = createAssistantTurnOutput();
            const unsubscribe = active.subscribeMessages(message => {
                if (message.type === 'model-output') output.push(message);
            });
            try {
                await expect(active.deliverInput(runtimeId, { text: prompt, localId })).resolves.toMatchObject({ status: 'admitted' });
                const turn = { threadId: 'fresh-thread', turnId: `provider-turn-${ordinal}` };
                if (ordinal === 1) {
                    await expect(fixture.requestNativeTool({ ...turn, itemId: 'command', command: 'git status', cwd,
                        availableDecisions: ['accept', 'decline'] }, 'item/commandExecution/requestApproval'))
                        .resolves.toMatchObject({ result: { decision: 'decline' } });
                }
                const completion = active.waitForTurnCompletion!();
                fixture.emitNotification('item/agentMessage/delta', { ...turn, itemId: `answer-${ordinal}`, delta: text });
                fixture.emitNotification('item/completed', { ...turn, item: { id: `answer-${ordinal}`, type: 'agentMessage', text } });
                fixture.emitNotification('turn/completed', { threadId: turn.threadId, turn: { id: turn.turnId, status: 'completed' } });
                await completion;
                const answer = output.read();
                expect(answer).toBe(text);
                return answer;
            } finally { unsubscribe(); }
        };
        let providerSessionId: string | null = null;
        try {
            const { runtimeId } = await host.provisionRuntime();
            const rawText = await runTurn(host, runtimeId, request.localInputId, start.instructions, JSON.stringify({
                summaryMarkdown: 'Captured change explained.',
                walkthrough: { title: 'Captured change', intro: '', stops: [{ id: 'change', title: 'Change',
                    explanationMarkdown: 'One line changed.', changeRefs: ['c1'] }], otherChangeRefs: [] },
                commitPlan: { groups: [{ id: 'change', message: 'fix: captured change', rationale: '', changeRefs: ['c1'] }], leftOutChangeRefs: [] },
            }), 1);
            const completed = await ScmDiffSummaryProfile.onTurnComplete!({ start, previousStructuredMeta: begun?.structuredMeta,
                rawText, finishedAtMs: 3, inputIds: [request.localInputId], turnId: 'provider-turn-1' });
            expect(completed?.toolResultOutput, JSON.stringify(completed)).toMatchObject({ outputs: {
                summary: { state: 'complete', value: { summaryMarkdown: 'Captured change explained.' } },
                walkthrough: { state: 'complete', value: { stops: [{ explanationMarkdown: 'One line changed.' }] } },
                commitPlan: { state: 'complete', value: { groups: [{ message: 'fix: captured change' }] } },
            } });
            await ScmDiffSummaryProfile.onBeforeRetainedInput!({ start, localId: 'follow-up' });
            expect(await runTurn(host, runtimeId, 'follow-up', 'Why?', 'For clarity.', 2)).toBe('For clarity.');
            providerSessionId = host.readProviderSessionId?.() ?? null;
        } finally { await host.dispose(); }
        expect(providerSessionId).toBe('fresh-thread');
        const reopened = await openCodexRun(fixture, 'retained', start, start.permissionMode, reopenNotices);
        try {
            const { runtimeId } = await reopened.provisionRuntime({ resumeRuntimeId: providerSessionId! });
            await ScmDiffSummaryProfile.onBeforeRetainedInput!({ start, localId: 'after-reopen' });
            expect(await runTurn(reopened, runtimeId, 'after-reopen', 'Which file?', 'change.txt', 3)).toBe('change.txt');
        } finally { await reopened.dispose(); }
        expect.soft(firstOpenNotices, 'first open skill notices').toEqual([]);
        expect.soft(reopenNotices, 'reopen skill notices').toEqual([]);
        const threadRequests = fixture.requests.filter(({ method }) => method === 'thread/start' || method === 'thread/resume');
        expect(threadRequests.map(({ method }) => method)).toEqual(['thread/start', 'thread/resume']);
        for (const { params } of threadRequests) {
            expect(params).toMatchObject({ approvalPolicy: 'never', permissions: ':read-only' });
            expect(params.ephemeral).not.toBe(true);
        }
        const turns = fixture.requests.filter(({ method }) => method === 'turn/start');
        expect(turns).toHaveLength(3);
        for (const { params } of turns) expect(params).toMatchObject({ approvalPolicy: 'never', permissions: ':read-only' });
        expect(fixture.requests.some(({ method }) => method === 'skills/extraRoots/set')).toBe(false);
        for (const launch of fixture.nativeLaunches) {
            expect(launch).toContain('mcp_servers.outside.enabled=false');
            expect(launch).toContain('skills.include_instructions=false');
            expect(launch).toContain(`skills.config=[{path=${JSON.stringify(join(cwd, 'native-review', 'SKILL.md'))},enabled=false}]`);
            expect(launch).toContain('web_search="disabled"');
        }
    }), { configuredWorkspace: { network_access: true } });
});

it('publishes the Session skill notice when Codex refuses delivery', async () => {
    await withCodexNativeAttachFixture(async fixture => {
        const skillNotices: unknown[] = [];
        const host = await openCodexRun(fixture, 'session_owned', { intent: 'review' }, 'read_only', skillNotices);
        try {
            await host.provisionRuntime();
            expect(skillNotices).toHaveLength(1);
            expect(skillNotices[0]).toMatchObject({
                [SESSION_CAPABILITY_NOTICE_SIDECAR_KEY]: { v: 1, items: [{
                    kind: 'skill', itemId: 'review', code: 'skills_unavailable', detail: 'launch_path_unsupported',
                }] },
            });
        } finally { await host.dispose(); }
    }, { rejectExtraRootsSet: true });
});
