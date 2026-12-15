import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import {
    HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { claudeRemoteAgentSdk } from './claudeRemoteAgentSdk';
import { makeMode } from './claudeRemoteAgentSdk.testkit';
import type { EnhancedMode } from '../loop';
import type { Options, Query } from '@anthropic-ai/claude-agent-sdk';
import { resolveClaudeProjectId } from '../utils/path';
import type { SessionWorkflowRunSnapshotV1 } from '@happier-dev/protocol';
import { createClaudeWorkflowActivitySource } from '../workflows/claudeWorkflowActivitySource';
import { completedNativeChildTranscript } from '../workflows/claudeWorkflowActivitySource.testkit';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { buildHappySessionControlArgs } from '@/daemon/sessionSpawnArgs';
import { partitionClaudeSessionArgs } from '../cli/partitionClaudeSessionArgs';

const ORIGINAL_CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR;

async function createMaterializedClaudeTranscript(sessionId: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'happier-claude-agent-sdk-resume-'));
    const transcriptPath = join(dir, `${sessionId}.jsonl`);
    await writeFile(transcriptPath, '{"type":"summary"}\n', 'utf8');
    return transcriptPath;
}

const {
    ensureJavaScriptRuntimeExecutableMock,
    refreshDaemonClaudeSubscriptionAnthropicAuthTokensForBridgeMock,
} = vi.hoisted(() => ({
    ensureJavaScriptRuntimeExecutableMock: vi.fn(async () => '/managed/js-runtime'),
    refreshDaemonClaudeSubscriptionAnthropicAuthTokensForBridgeMock: vi.fn(async () => ({
        accessToken: 'fresh-claude-access',
        anthropicAccountId: 'anthropic-account',
        expiresAt: 123_456,
    })),
}));

vi.mock('@/runtime/js/ensureJavaScriptRuntimeExecutable', () => ({
    ensureJavaScriptRuntimeExecutable: ensureJavaScriptRuntimeExecutableMock,
}));

vi.mock('@/daemon/controlClient', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/daemon/controlClient')>();
    return {
        ...actual,
        refreshDaemonClaudeSubscriptionAnthropicAuthTokensForBridge:
            refreshDaemonClaudeSubscriptionAnthropicAuthTokensForBridgeMock,
    };
});

afterEach(() => {
    if (typeof ORIGINAL_CLAUDE_CONFIG_DIR === 'string') {
        process.env.CLAUDE_CONFIG_DIR = ORIGINAL_CLAUDE_CONFIG_DIR;
    } else {
        delete process.env.CLAUDE_CONFIG_DIR;
    }
});

describe('claudeRemoteAgentSdk options and hooks', () => {
    it('projects an authenticated SDK SubagentStart into the exact completed workflow child', async () => {
        let latest: SessionWorkflowRunSnapshotV1 | undefined;
        const source = createClaudeWorkflowActivitySource({
            backendId: 'claude', getCurrentClaudeSessionId: () => 'claude-session-1',
            commitRecord: async (snapshot) => { latest = snapshot; }, writeHeadlines: () => {},
        });
        for (const row of completedNativeChildTranscript()) source.observeTranscriptMessage(row);
        await source.flush();
        expect(latest?.status).toBe('complete');
        // The query is the external Agent SDK boundary; normalization, tracker and publisher stay real.
        const createQuery = vi.fn((_params: any) => ({
            async *[Symbol.asyncIterator]() {
                await _params.options.hooks.SubagentStart[0].hooks[0]({
                    hook_event_name: 'SubagentStart', agent_id: 'native-a', session_id: 'claude-session-1',
                });
                yield { type: 'result' };
            },
            close: vi.fn(), setPermissionMode: vi.fn(), setModel: vi.fn(), setMaxThinkingTokens: vi.fn(),
            supportedCommands: vi.fn(async () => []), supportedModels: vi.fn(async () => []),
        } as any));
        let sent = false;
        const onMessage = vi.fn();
        try {
            await claudeRemoteAgentSdk({
                sessionId: null, transcriptPath: null, path: '/tmp', claudeArgs: [], claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }), isAborted: () => false,
                nextMessage: async () => {
                    if (sent) return null;
                    sent = true;
                    return { message: 'hello', mode: makeMode({ permissionMode: 'default' }) };
                },
                onReady: () => {}, onSessionFound: () => {}, onMessage,
                onSessionHook: (data: unknown) => source.observeTranscriptMessage(data, { historicalReplay: false, authenticatedHook: true }),
                createQuery,
            });
            await source.flush();
            expect(latest?.agents.map(agent => [agent.id, agent.status])).toEqual([['a', 'active'], ['b', 'complete']]);
            expect(latest?.status).toBe('active');
            expect(onMessage.mock.calls.flat()).not.toContainEqual(expect.objectContaining({ hook_event_name: 'SubagentStart' }));
        } finally { source.dispose(); }
    });
    afterEach(() => {
        ensureJavaScriptRuntimeExecutableMock.mockReset();
        ensureJavaScriptRuntimeExecutableMock.mockResolvedValue('/managed/js-runtime');
        refreshDaemonClaudeSubscriptionAnthropicAuthTokensForBridgeMock.mockClear();
    });

    it('does not treat model-owned SubagentStop assistant text as provider auth evidence', async () => {
        const onRuntimeAuthFailureEvent = vi.fn();
        const createQuery = vi.fn((_params: any) => ({
            async *[Symbol.asyncIterator]() {
                const hook = _params.options.hooks.SubagentStop[0].hooks[0];
                await hook({
                    hook_event_name: 'SubagentStop',
                    agent_id: 'agent-generic',
                    error: 'Authentication failed',
                });
                await hook({
                    hook_event_name: 'SubagentStop',
                    agent_id: 'agent-revoked',
                    last_assistant_message: 'API Error: 401 OAuth access token has been revoked.',
                });
                yield { type: 'result' } as any;
            },
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
            supportedCommands: vi.fn(async () => []),
            supportedModels: vi.fn(async () => []),
        } as any));
        let didSendFirst = false;

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                if (didSendFirst) return null;
                didSendFirst = true;
                return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            onRuntimeAuthFailureEvent,
            createQuery,
        } as any);

        expect(onRuntimeAuthFailureEvent).not.toHaveBeenCalled();
    });

    it('yields stream-json user messages as objects (Agent SDK stringifies them)', async () => {
        let promptFirstChunk: unknown = null;
        let promptReadPromise: Promise<void> | null = null;

        const createQuery = vi.fn((_params: any) => {
            promptReadPromise = (async () => {
                const prompt = _params.prompt as AsyncIterable<unknown>;
                const iterator = prompt[Symbol.asyncIterator]();
                const first = await iterator.next();
                promptFirstChunk = first.value;
            })();

            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        await promptReadPromise;

        expect(typeof promptFirstChunk).toBe('object');
        expect(promptFirstChunk).toBeTruthy();
        const message = promptFirstChunk as any;
        expect(message.type).toBe('user');
        expect(message.message?.role).toBe('user');
        expect(message.message?.content?.[0]?.type).toBe('text');
        expect(message.message?.content?.[0]?.text).toBe('hello');
    });

    it('does not set allowedTools when the mode does not provide an allowlist override', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
                transcriptPath: null,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions).toBeTruthy();
        expect(capturedOptions.allowedTools).toBeUndefined();
    });

    it('passes debug and verbose flags via extraArgs when enabled', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return {
                message: 'hello',
                mode: makeMode({
                    permissionMode: 'default',
                    claudeRemoteDebugEnabled: true,
                    claudeRemoteVerboseEnabled: true,
                    claudeRemoteDebugCategories: ['mcp', 'api', 'bogus', 'file'],
                } as any),
            };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions).toBeTruthy();
        // Debug categories normalized to stable order, invalid dropped.
        expect(capturedOptions.extraArgs).toMatchObject({
            debug: 'api,mcp,file',
            verbose: null,
        });
    });

    it.each([
        { requestedModel: 'sonnet', runtimeModel: 'claude-sonnet-4-6', effort: 'low' },
        { requestedModel: 'claude-opus-4-6', runtimeModel: 'claude-opus-4-6', effort: 'max' },
    ])('passes effort when the mode specifies a reasoningEffort ($requestedModel/$effort)', async ({ requestedModel, runtimeModel, effort }) => {
        let capturedOptions: any = null;
        const onEffectiveModel = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    expect(onEffectiveModel).not.toHaveBeenCalled();
                    yield { type: 'system', subtype: 'init', model: runtimeModel, session_id: 'effort-init' } as any;
                    expect(onEffectiveModel).not.toHaveBeenCalled();
                    yield { type: 'assistant', message: { role: 'assistant', model: runtimeModel,
                        content: [{ type: 'text', text: 'Response' }] } };
                    yield { type: 'assistant', message: { role: 'assistant', model: 'claude-next',
                        content: [{ type: 'text', text: 'Next response' }] } };
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return {
                message: 'hello',
                mode: makeMode({ permissionMode: 'default', model: requestedModel, reasoningEffort: effort }),
            };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            onEffectiveModel,
            createQuery,
        } as any);

        expect(capturedOptions).toBeTruthy();
        expect(capturedOptions.model).toBe(requestedModel);
        expect(capturedOptions.effort).toBe(effort);
        expect(onEffectiveModel).toHaveBeenCalledWith({ modelId: runtimeModel, reasoningEffort: effort });
        expect(onEffectiveModel).toHaveBeenLastCalledWith({ modelId: 'claude-next' });
    });

    it.each([false, true])('merges ultracode and the pool continuation default into one SDK settings argument (pool %s)', async (pool) => {
        const envScope = createEnvKeyScope([HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, 'HAPPIER_CLAUDE_AUTO_CONTINUE_AT_USAGE_LIMIT']);
        envScope.patch({
            HAPPIER_CLAUDE_AUTO_CONTINUE_AT_USAGE_LIMIT: undefined,
            [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: pool ? JSON.stringify([{
                kind: 'group', serviceId: 'claude-subscription', groupId: 'pool',
                activeProfileId: 'work', fallbackProfileId: 'work', generation: 1,
            }]) : undefined,
        });
        try {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return {
                message: 'hello',
                mode: makeMode({ permissionMode: 'default', model: 'claude-fable-5', ultracode: true } as any),
            };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions).toBeTruthy();
        expect(capturedOptions.extraArgs).toMatchObject({
            settings: JSON.stringify({ ultracode: true, ...(pool ? { autoContinueAtUsageLimit: false } : {}) }),
        });
        } finally {
            envScope.restore();
        }
    });

    it('omits the ultracode settings extraArg for models without xhigh support', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return {
                message: 'hello',
                mode: makeMode({ permissionMode: 'default', model: 'claude-sonnet-4-6', ultracode: true } as any),
            };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions).toBeTruthy();
        const settingsArg = capturedOptions.extraArgs?.settings;
        expect(settingsArg).toBeUndefined();
    });

    it('passes a [1m]-suffixed model id unmutated while still resolving effort', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return {
                message: 'hello',
                mode: makeMode({ permissionMode: 'default', model: 'claude-sonnet-4-6[1m]', reasoningEffort: 'low' } as any),
            };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions).toBeTruthy();
        expect(capturedOptions.model).toBe('claude-sonnet-4-6[1m]');
        expect(capturedOptions.effort).toBe('low');
    });

    it('publishes the interrupted turn before the replacement prompt can settle', async () => {
        type CreateQuery = NonNullable<Parameters<typeof claudeRemoteAgentSdk>[0]['createQuery']>;
        let finishInput!: () => void;
        const inputFinished = new Promise<void>((resolve) => { finishInput = resolve; });
        let releaseReplacementResult!: () => void;
        const replacementResultReady = new Promise<void>((resolve) => { releaseReplacementResult = resolve; });
        let reachedInterruptedResult = false;
        let reportInterruptRequested = () => {};
        const interruptRequested = new Promise<void>((resolve) => { reportInterruptRequested = resolve; });
        const interrupt = vi.fn(async () => { reportInterruptRequested(); });
        // The SDK control response can acknowledge interrupt before its separate result frame.
        // Keep the real runner, prompt settlement and input iterable beneath that SDK boundary.
        const createQuery = (({ prompt }: Parameters<CreateQuery>[0]) => ({
            async *[Symbol.asyncIterator]() {
                const input = (prompt as AsyncIterable<import('@anthropic-ai/claude-agent-sdk').SDKUserMessage>)[Symbol.asyncIterator]();
                const first = await input.next();
                if (first.done) throw new Error('Expected initial prompt');
                yield { type: 'system', subtype: 'init', session_id: 'interrupted-session' };
                await interruptRequested;
                yield { type: 'result', subtype: 'error_during_execution', session_id: 'interrupted-session',
                    errors: ['Interrupted by user'], user_message_uuid: first.value.uuid, queued_turn_count: 0 };
                const replacement = await input.next();
                if (replacement.done) throw new Error('Expected replacement prompt');
                reachedInterruptedResult = true;
                await replacementResultReady;
                yield { type: 'result', subtype: 'success', session_id: 'interrupted-session',
                    result: 'Replacement answered', user_message_uuid: replacement.value.uuid, queued_turn_count: 0 };
                await inputFinished;
            },
            interrupt,
            close() { finishInput(); },
        })) as unknown as CreateQuery;
        const onReady = vi.fn();
        const onCompletionEvent = vi.fn();
        const prompts = [
            { message: 'first', mode: makeMode(), userMessageLocalIds: ['first'] },
            { message: 'replacement', mode: makeMode(), userMessageLocalIds: ['replacement'], pendingProviderAction: 'interrupt_and_send' as const },
        ];
        const runner = claudeRemoteAgentSdk({
            sessionId: null, transcriptPath: null, path: '/tmp', claudeArgs: [], claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }), isAborted: () => false,
            nextMessage: async () => {
                const prompt = prompts.shift();
                if (prompt) return prompt;
                await inputFinished;
                return null;
            },
            onReady, onCompletionEvent, onSessionFound: () => {}, onMessage: () => {}, createQuery,
        });
        void runner.catch(() => {});
        try {
            await vi.waitFor(() => { expect(reachedInterruptedResult).toBe(true); });
            expect(interrupt).toHaveBeenCalledOnce();
            expect(onReady.mock.calls).toEqual([['interrupted']]);
            expect(onCompletionEvent.mock.calls.flat()).not.toContainEqual(expect.stringContaining('error_during_execution'));
            releaseReplacementResult();
            await vi.waitFor(() => { expect(onReady.mock.calls).toEqual([['interrupted'], []]); });
        } finally {
            releaseReplacementResult();
            finishInput();
            await runner;
        }
    });

    it('targets a background task by ID while no foreground turn is active', async () => {
        const stopTask = vi.fn(async (_taskId: string) => {});
        const onReady = vi.fn();
        let capturedTurnInterrupt: null | (() => Promise<void>) = null;
        let resolveFinish: (() => void) | null = null;
        const finish = new Promise<void>((resolve) => {
            resolveFinish = () => resolve();
        });

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'system', subtype: 'init', session_id: 'sess_1' };
                    yield { type: 'system', subtype: 'task_started', task_id: 'task_1', task_type: 'local_bash', session_id: 'sess_1' };
                    yield { type: 'result', subtype: 'success', session_id: 'sess_1' };
                    await finish;
                },
                stopTask,
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) { await finish; return null; }
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        const runnerPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady,
            onSessionFound: () => {},
            onMessage: () => {},
            setTurnInterrupt: (next: (() => Promise<void>) | null) => {
                if (next) capturedTurnInterrupt = next;
            },
            createQuery,
        } as any);

        for (let i = 0; i < 50 && !capturedTurnInterrupt; i += 1) {
            // eslint-disable-next-line no-await-in-loop
            await new Promise((r) => setTimeout(r, 5));
        }
        if (!capturedTurnInterrupt) throw new Error('Expected claudeRemoteAgentSdk to register a turn interrupt handler');

        await vi.waitFor(() => expect(onReady).toHaveBeenCalledOnce());
        await (capturedTurnInterrupt as unknown as () => Promise<void>)();
        expect(stopTask).toHaveBeenCalledWith('task_1');
        (resolveFinish as unknown as (() => void) | null)?.();
        await runnerPromise;
    });

    it('never targets another session\'s task with stopTask(), and interrupts this turn instead', async () => {
        // Same shape as the test above, one field different: the task names a session this runtime
        // has not been told it owns. `init` declares the lineage, so the row is provably foreign
        // rather than merely unattributed (a task with no session id stays actionable). Adopted as
        // the interrupt target it does two wrong things at once - it asks the provider to kill
        // another session's work, and it silently replaces the interrupt that would have stopped
        // OUR turn.
        const stopTask = vi.fn(async (_taskId: string) => {});
        const interrupt = vi.fn(async () => {});
        let capturedTurnInterrupt: null | (() => Promise<void>) = null;
        let resolveFinish: (() => void) | null = null;
        let resolveForeignTaskSeen: (() => void) | null = null;
        const foreignTaskSeen = new Promise<void>((resolve) => { resolveForeignTaskSeen = () => resolve(); });
        const finish = new Promise<void>((resolve) => {
            resolveFinish = () => resolve();
        });

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'system', subtype: 'init', session_id: 'sess_mine' } as any;
                    yield { type: 'system', subtype: 'task_started', task_id: 'task_foreign', session_id: 'sess_someone_else' } as any;
                    resolveForeignTaskSeen?.();
                    await finish;
                    yield { type: 'result' } as any;
                },
                stopTask,
                interrupt,
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        const runnerPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            setTurnInterrupt: (next: (() => Promise<void>) | null) => {
                if (next) capturedTurnInterrupt = next;
            },
            createQuery,
        } as any);

        for (let i = 0; i < 50 && !capturedTurnInterrupt; i += 1) {
            // eslint-disable-next-line no-await-in-loop
            await new Promise((r) => setTimeout(r, 5));
        }
        if (!capturedTurnInterrupt) throw new Error('Expected claudeRemoteAgentSdk to register a turn interrupt handler');
        await foreignTaskSeen;

        await (capturedTurnInterrupt as unknown as () => Promise<void>)();
        expect(stopTask).not.toHaveBeenCalled();
        expect(interrupt).toHaveBeenCalled();
        (resolveFinish as unknown as (() => void) | null)?.();
        await runnerPromise;
    });

    it('does not emit duplicate assistant text after a foreground interrupt when streamed text already covered it', async () => {
        const interrupt = vi.fn(async () => {});
        let capturedTurnInterrupt: null | (() => Promise<void>) = null;

        const assistantText = 'hello';
        const emittedMessages: any[] = [];
        let writerClosed = false;

        let resolveAfterTaskStarted: (() => void) | null = null;
        const afterTaskStarted = new Promise<void>((resolve) => {
            resolveAfterTaskStarted = () => resolve();
        });

        let resolveContinue: (() => void) | null = null;
        const continueIterator = new Promise<void>((resolve) => {
            resolveContinue = () => resolve();
        });

        const streamedTranscriptWriter = {
            appendAssistantDelta: vi.fn(async () => {}),
            appendThinkingDelta: vi.fn(async () => {}),
            overrideAssistantText: vi.fn((text: string) => !writerClosed && text === assistantText),
            overrideThinkingText: vi.fn(() => false),
            flushAll: vi.fn(async (params: { reason: string }) => {
                if (params.reason === 'abort') writerClosed = true;
            }),
        };

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        session_id: '',
                        parent_tool_use_id: null,
                        event: { type: 'content_block_start', content_block: { type: 'text', text: assistantText } },
                    } as any;

                    yield { type: 'system', subtype: 'task_started', task_id: 'task_1', session_id: 'sess_1' } as any;
                    resolveAfterTaskStarted?.();
                    await continueIterator;

                    yield {
                        type: 'assistant',
                        session_id: '',
                        parent_tool_use_id: null,
                        message: { role: 'assistant', content: [{ type: 'text', text: assistantText }] },
                    } as any;

                    yield {
                        type: 'system',
                        subtype: 'task_updated',
                        task_id: 'task_1',
                        patch: { status: 'killed' },
                        session_id: 'sess_1',
                    } as any;
                    yield { type: 'result', subtype: 'error_during_execution', errors: ['Interrupted by user'] };
                },
                interrupt,
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        const runnerPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: (message: any) => emittedMessages.push(message),
            streamedTranscriptWriter,
            setTurnInterrupt: (next: (() => Promise<void>) | null) => {
                if (next) capturedTurnInterrupt = next;
            },
            createQuery,
        } as any);

        for (let i = 0; i < 50 && !capturedTurnInterrupt; i += 1) {
            // eslint-disable-next-line no-await-in-loop
            await new Promise((r) => setTimeout(r, 5));
        }
        if (!capturedTurnInterrupt) throw new Error('Expected claudeRemoteAgentSdk to register a turn interrupt handler');

        await afterTaskStarted;
        await (capturedTurnInterrupt as unknown as () => Promise<void>)();
        expect(interrupt).toHaveBeenCalledOnce();

        (resolveContinue as unknown as (() => void) | null)?.();
        await runnerPromise;

        const assistantMessagesWithText = emittedMessages.filter(
            (msg) =>
                msg &&
                typeof msg === 'object' &&
                msg.type === 'assistant' &&
                Array.isArray((msg as any).message?.content) &&
                (msg as any).message.content.some((b: any) => b?.type === 'text' && typeof b?.text === 'string' && b.text.length > 0),
        );
        expect(assistantMessagesWithText).toHaveLength(0);
    });

    it('does not emit buffered assistant text on AgentSdkAbortError when streamed transcript writer is present', async () => {
        const { AbortError: AgentSdkAbortError } = await import('@anthropic-ai/claude-agent-sdk');

        const assistantText = 'hello from stream events';
        const emittedMessages: any[] = [];

        const streamedTranscriptWriter = {
            appendAssistantDelta: vi.fn(async () => {}),
            appendThinkingDelta: vi.fn(async () => {}),
            overrideAssistantText: vi.fn(() => true),
            overrideThinkingText: vi.fn(() => true),
            flushAll: vi.fn(async () => {}),
        };

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        session_id: '',
                        parent_tool_use_id: null,
                        event: { type: 'content_block_start', content_block: { type: 'text', text: assistantText } },
                    } as any;

                    throw new AgentSdkAbortError();
                },
                stopTask: vi.fn(async () => {}),
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: (message: any) => emittedMessages.push(message),
            streamedTranscriptWriter,
            createQuery,
        } as any);

        const assistantMessagesWithText = emittedMessages.filter(
            (msg) =>
                msg &&
                typeof msg === 'object' &&
                msg.type === 'assistant' &&
                Array.isArray((msg as any).message?.content) &&
                (msg as any).message.content.some((b: any) => b?.type === 'text' && typeof b?.text === 'string' && b.text.length > 0),
        );
        expect(assistantMessagesWithText).toHaveLength(0);
    });

    it('does not re-emit result assistant text when assistant text was already published this turn (even without durable flush)', async () => {
        // Regression: when the streamed transcript writer cannot durably commit (e.g. the session
        // client is missing `sendAgentMessageCommitted`) but the streamed deltas still reached the
        // UI, the old fallback re-emitted the result text — producing duplicate assistant messages
        // AND a synthetic uuid that could later become an unsafe resume anchor.
        const assistantText = 'hello from stream events';
        const resultText = 'hello from result fallback';
        const emittedMessages: any[] = [];

        const streamedTranscriptWriter = {
            appendAssistantDelta: vi.fn(async () => {}),
            appendThinkingDelta: vi.fn(async () => {}),
            // The streamed writer advertises the text as already overridden (typical when deltas
            // are live-streamed) but `flushAll` reports no durable commit — this mirrors the
            // production case where `sendAgentMessageCommitted` was unavailable.
            overrideAssistantText: vi.fn(() => false),
            overrideThinkingText: vi.fn(() => false),
            flushAll: vi.fn(async () => ({
                assistant: { sawText: true, didDurablyFlush: false },
                assistantRoot: { sawText: true, didDurablyFlush: false },
                thinking: { sawText: false, didDurablyFlush: false },
                thinkingRoot: { sawText: false, didDurablyFlush: false },
            })),
        };

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        session_id: '',
                        parent_tool_use_id: null,
                        event: { type: 'content_block_start', content_block: { type: 'text', text: assistantText } },
                    } as any;

                    // Full assistant message carrying the same text reaches the UI — this is the
                    // path that calls `markAssistantTextPublished(text, sidechainId=null)` in
                    // production. The fallback must observe this and skip re-emission.
                    yield {
                        type: 'assistant',
                        session_id: '',
                        parent_tool_use_id: null,
                        message: { role: 'assistant', content: [{ type: 'text', text: assistantText }] },
                    } as any;

                    yield {
                        type: 'system',
                        subtype: 'task_notification',
                        task_id: 'task_1',
                        status: 'completed',
                        session_id: 'sess_1',
                    } as any;
                    yield { type: 'result', subtype: 'success', result: resultText } as any;
                },
                stopTask: vi.fn(async () => {}),
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: (message: any) => emittedMessages.push(message),
            streamedTranscriptWriter,
            createQuery,
        } as any);

        const assistantTexts = emittedMessages
            .filter((msg) => msg?.type === 'assistant' && Array.isArray((msg as any).message?.content))
            .flatMap((msg) =>
                ((msg as any).message.content as any[])
                    .filter((block) => block?.type === 'text' && typeof block?.text === 'string')
                    .map((block) => block.text),
            );

        // Streamed deltas already reached the transcript writer. Neither the later assembled
        // assistant nor the result fallback may emit another assistant message for that text.
        expect(streamedTranscriptWriter.appendAssistantDelta).toHaveBeenCalled();
        expect(assistantTexts).not.toContain(assistantText);
        expect(assistantTexts).not.toContain(resultText);
    });

    it('does not emit result assistant text when the streamed transcript writer durably flushed the turn', async () => {
        const assistantText = 'hello from stream events';
        const resultText = 'hello from result fallback';
        const emittedMessages: any[] = [];

        const streamedTranscriptWriter = {
            appendAssistantDelta: vi.fn(async () => {}),
            appendThinkingDelta: vi.fn(async () => {}),
            overrideAssistantText: vi.fn(() => true),
            overrideThinkingText: vi.fn(() => false),
            flushAll: vi.fn(async () => ({
                assistant: { sawText: true, didDurablyFlush: true },
                assistantRoot: { sawText: true, didDurablyFlush: true },
                thinking: { sawText: false, didDurablyFlush: false },
                thinkingRoot: { sawText: false, didDurablyFlush: false },
            })),
        };

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        session_id: '',
                        parent_tool_use_id: null,
                        event: { type: 'content_block_start', content_block: { type: 'text', text: assistantText } },
                    } as any;

                    yield {
                        type: 'assistant',
                        session_id: '',
                        parent_tool_use_id: null,
                        message: { role: 'assistant', content: [{ type: 'text', text: assistantText }] },
                    } as any;

                    yield {
                        type: 'system',
                        subtype: 'task_notification',
                        task_id: 'task_1',
                        status: 'completed',
                        session_id: 'sess_1',
                    } as any;
                    yield { type: 'result', subtype: 'success', result: resultText } as any;
                },
                stopTask: vi.fn(async () => {}),
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: (message: any) => emittedMessages.push(message),
            streamedTranscriptWriter,
            createQuery,
        } as any);

        const assistantTexts = emittedMessages
            .filter((msg) => msg?.type === 'assistant' && Array.isArray((msg as any).message?.content))
            .flatMap((msg) =>
                ((msg as any).message.content as any[])
                    .filter((block) => block?.type === 'text' && typeof block?.text === 'string')
                    .map((block) => block.text),
            );

        expect(assistantTexts).not.toContain(resultText);
    });

    it('still emits the root result assistant text when only sidechain assistant text durably flushed', async () => {
        const sidechainAssistantText = 'hello from sidechain stream events';
        const resultText = 'hello from root result fallback';
        const emittedMessages: any[] = [];

        const streamedTranscriptWriter = {
            appendAssistantDelta: vi.fn(async () => {}),
            appendThinkingDelta: vi.fn(async () => {}),
            overrideAssistantText: vi.fn(() => true),
            overrideThinkingText: vi.fn(() => false),
            flushAll: vi.fn(async () => ({
                assistant: { sawText: true, didDurablyFlush: true },
                assistantRoot: { sawText: false, didDurablyFlush: false },
                thinking: { sawText: false, didDurablyFlush: false },
                thinkingRoot: { sawText: false, didDurablyFlush: false },
                segments: [
                    {
                        kind: 'assistant',
                        sidechainId: 'tool_1',
                        sawText: true,
                        didDurablyFlush: true,
                        lastCommittedState: 'complete',
                    },
                ],
            })),
        };

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        session_id: '',
                        parent_tool_use_id: 'tool_1',
                        event: { type: 'content_block_start', content_block: { type: 'text', text: sidechainAssistantText } },
                    } as any;

                    yield {
                        type: 'assistant',
                        session_id: '',
                        parent_tool_use_id: 'tool_1',
                        message: { role: 'assistant', content: [{ type: 'text', text: sidechainAssistantText }] },
                    } as any;

                    yield {
                        type: 'system',
                        subtype: 'task_notification',
                        task_id: 'task_1',
                        status: 'completed',
                        session_id: 'sess_1',
                    } as any;
                    yield {
                        type: 'result',
                        subtype: 'success',
                        parent_tool_use_id: null,
                        result: resultText,
                    } as any;
                },
                stopTask: vi.fn(async () => {}),
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: (message: any) => emittedMessages.push(message),
            streamedTranscriptWriter,
            createQuery,
        } as any);

        const assistantTexts = emittedMessages
            .filter((msg) => msg?.type === 'assistant' && Array.isArray((msg as any).message?.content))
            .flatMap((msg) =>
                ((msg as any).message.content as any[])
                    .filter((block) => block?.type === 'text' && typeof block?.text === 'string')
                    .map((block) => block.text),
            );

        expect(assistantTexts).toContain(resultText);
    });

    it('repairs transcript on turn interrupt even when sessionId is discovered at runtime', async () => {
        const claudeConfigDir = await mkdtemp(join(tmpdir(), 'happier-claude-interrupt-repair-'));
        process.env.CLAUDE_CONFIG_DIR = claudeConfigDir;

        const workDir = await mkdtemp(join(tmpdir(), 'happier-claude-interrupt-repair-workdir-'));
        const projectDir = join(claudeConfigDir, 'projects', resolveClaudeProjectId(workDir));
        const transcriptPath = join(projectDir, 'sess_1.jsonl');
        await mkdir(projectDir, { recursive: true });

        await writeFile(
            transcriptPath,
            JSON.stringify({
                type: 'assistant',
                uuid: 'asst_1',
                sessionId: 'sess_1',
                isSidechain: false,
                message: {
                    role: 'assistant',
                    content: [
                        {
                            type: 'tool_use',
                            id: 'toolu_1',
                            name: 'Bash',
                            input: { command: 'sleep 1000' },
                        },
                    ],
                },
            }) + '\n',
            'utf8',
        );

        const interrupt = vi.fn(async () => {});
        let capturedTurnInterrupt: null | (() => Promise<void>) = null;
        let resolveFinish: (() => void) | null = null;
        const finish = new Promise<void>((resolve) => {
            resolveFinish = () => resolve();
        });

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'system', subtype: 'init', session_id: 'sess_1' } as any;
                    yield { type: 'system', subtype: 'task_started', task_id: 'task_1', session_id: 'sess_1' } as any;
                    await finish;
                    yield { type: 'result', subtype: 'error_during_execution', errors: ['Interrupted by user'] };
                },
                interrupt,
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        const runnerPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: workDir,
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            setTurnInterrupt: (next: (() => Promise<void>) | null) => {
                if (next) capturedTurnInterrupt = next;
            },
            createQuery,
        } as any);

        for (let i = 0; i < 50 && !capturedTurnInterrupt; i += 1) {
            // eslint-disable-next-line no-await-in-loop
            await new Promise((r) => setTimeout(r, 5));
        }
        if (!capturedTurnInterrupt) throw new Error('Expected claudeRemoteAgentSdk to register a turn interrupt handler');

        await (capturedTurnInterrupt as unknown as () => Promise<void>)();
        expect(interrupt).toHaveBeenCalledOnce();
        (resolveFinish as unknown as (() => void) | null)?.();
        await runnerPromise;

        const updatedTranscript = await readFile(transcriptPath, 'utf8');
        expect(updatedTranscript).toContain('"type":"tool_result"');
        expect(updatedTranscript).toContain('"tool_use_id":"toolu_1"');
    });

    it('forwards explicit effort even when it equals the catalog default', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return {
                message: 'hello',
                mode: makeMode({ permissionMode: 'default', model: 'claude-opus-4-6', reasoningEffort: 'high' } as any),
            };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions).toBeTruthy();
        expect(capturedOptions.model).toBe('claude-opus-4-6');
        expect(capturedOptions.effort).toBe('high');
    });

    it('uses the resolved JavaScript runtime path instead of a raw node default', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(ensureJavaScriptRuntimeExecutableMock).toHaveBeenCalled();
        expect(capturedOptions?.executable).toBe('/managed/js-runtime');
    });

    it('passes all settingSources by default (Agent SDK defaults to an empty list when unset)', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
                transcriptPath: null,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions).toBeTruthy();
        expect(capturedOptions.settingSources).toEqual(['user', 'project', 'local']);
        // Agent SDK 0.2.123 converts an absent value to `--permission-mode default`, which
        // overrides the user's settings. A runtime null is the SDK boundary's omit sentinel.
        expect(capturedOptions.permissionMode).toBeNull();
    });

    it('forwards settingSources when explicitly set on the mode', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return {
                message: 'hello',
                mode: makeMode({ permissionMode: 'default', claudeRemoteSettingSources: 'project' } as any),
            };
        });

            await claudeRemoteAgentSdk({
                sessionId: null,
                transcriptPath: null,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions).toBeTruthy();
        expect(capturedOptions.settingSources).toEqual(['project']);
    });

    it('keeps settingSources fail-closed when the legacy mode explicitly selects none', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ permissionMode: 'default', claudeRemoteSettingSources: 'none' } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions).toBeTruthy();
        expect(capturedOptions.settingSources).toEqual([]);
    });

    it('sets resumeSessionAt when resuming and caller provides an anchor uuid', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        const dir = await mkdtemp(join(tmpdir(), 'happier-claude-agent-sdk-'));
        const transcriptPath = join(dir, 'sess_1.jsonl');
        await writeFile(transcriptPath, `${JSON.stringify({ uuid: 'line_1' })}\n`);

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        await claudeRemoteAgentSdk({
            sessionId: 'sess_1',
            transcriptPath,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            resumeSessionAt: 'asst_uuid_99',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions?.resume).toBe('sess_1');
        expect(capturedOptions?.resumeSessionAt).toBe('asst_uuid_99');
    });

    it('injects Happier MCP servers when provided', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        const happierMcpServers = {
            happier: { command: 'node', args: ['happier-mcp.mjs', '--url', 'http://127.0.0.1:1234'] },
        };

            await claudeRemoteAgentSdk({
                sessionId: null,
                transcriptPath: null,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                happierMcpServers,
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions).toBeTruthy();
        expect(capturedOptions.mcpServers).toEqual(happierMcpServers);
    });

    it('merges --mcp-config mcpServers into injected MCP servers when using the Agent SDK runner', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        const happierMcpServers = {
            happier: { command: 'node', args: ['happier-mcp.mjs', '--url', 'http://127.0.0.1:1234'] },
        };
        const userMcpConfig = JSON.stringify({
            mcpServers: {
                custom: { type: 'http', url: 'http://127.0.0.1:9999' },
            },
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: ['--mcp-config', userMcpConfig],
            claudeExecutablePath: '/tmp/claude',
            happierMcpServers,
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions).toBeTruthy();
        expect(capturedOptions.mcpServers).toEqual(expect.objectContaining({
            custom: { type: 'http', url: 'http://127.0.0.1:9999' },
            happier: expect.anything(),
        }));
        // Happier MCP always wins on name collisions.
        expect(capturedOptions.mcpServers.happier).toEqual(happierMcpServers.happier);
    });

    it('forwards explicit GUI/profile env keys into the Claude subprocess env even when not allowlisted', async () => {
        const originalToken = process.env.GITHUB_TOKEN;
        const originalMarker = process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON;
        process.env.GITHUB_TOKEN = 'ghp_test';
        process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON = JSON.stringify(['GITHUB_TOKEN']);

        try {
            let capturedOptions: any = null;

            const createQuery = vi.fn((_params: any) => {
                capturedOptions = _params.options;
                return {
                    async *[Symbol.asyncIterator]() {
                        yield { type: 'result' } as any;
                    },
                    close: vi.fn(),
                    setPermissionMode: vi.fn(),
                    setModel: vi.fn(),
                    setMaxThinkingTokens: vi.fn(),
                    supportedCommands: vi.fn(async () => []),
                    supportedModels: vi.fn(async () => []),
                } as any;
            });

            let didSendFirst = false;
            const nextMessage = vi.fn(async () => {
                if (didSendFirst) return null;
                didSendFirst = true;
                return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
            });

            await claudeRemoteAgentSdk({
                sessionId: null,
                happySessionId: 'managed-session-1',
                transcriptPath: null,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage,
                onReady: () => {},
                onSessionFound: () => {},
                onMessage: () => {},
                createQuery,
            } as any);

            expect(capturedOptions).toBeTruthy();
            expect(capturedOptions.env).toBeTruthy();
            expect(capturedOptions.env.GITHUB_TOKEN).toBe('ghp_test');
            expect(capturedOptions.env.HAPPIER_SESSION_ID).toBe('managed-session-1');
            expect(capturedOptions.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON).toBeUndefined();
        } finally {
            if (originalToken === undefined) delete process.env.GITHUB_TOKEN;
            else process.env.GITHUB_TOKEN = originalToken;
            if (originalMarker === undefined) delete process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON;
            else process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON = originalMarker;
        }
    });

    it.each(['', '   ', 'offline-local-session'])(
        'removes an inherited managed session id when the supplied id is unusable (%j)',
        async (happySessionId: string) => {
            const originalSessionId = process.env.HAPPIER_SESSION_ID;
            const originalMarker = process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON;
            process.env.HAPPIER_SESSION_ID = 'outer-session';
            process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON = JSON.stringify(['HAPPIER_SESSION_ID']);

            try {
                let capturedOptions: any = null;
                const createQuery = vi.fn((_params: any) => {
                    capturedOptions = _params.options;
                    return {
                        async *[Symbol.asyncIterator]() {
                            yield { type: 'result' } as any;
                        },
                        close: vi.fn(),
                        setPermissionMode: vi.fn(),
                        setModel: vi.fn(),
                        setMaxThinkingTokens: vi.fn(),
                        supportedCommands: vi.fn(async () => []),
                        supportedModels: vi.fn(async () => []),
                    } as any;
                });
                let didSendFirst = false;

                await claudeRemoteAgentSdk({
                    sessionId: null,
                    happySessionId,
                    transcriptPath: null,
                    path: '/tmp',
                    claudeArgs: [],
                    claudeExecutablePath: '/tmp/claude',
                    canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                    isAborted: () => false,
                    nextMessage: async () => {
                        if (didSendFirst) return null;
                        didSendFirst = true;
                        return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
                    },
                    onReady: () => {},
                    onSessionFound: () => {},
                    onMessage: () => {},
                    createQuery,
                } as any);

                expect(capturedOptions.env.HAPPIER_SESSION_ID).toBeUndefined();
            } finally {
                if (originalSessionId === undefined) delete process.env.HAPPIER_SESSION_ID;
                else process.env.HAPPIER_SESSION_ID = originalSessionId;
                if (originalMarker === undefined) delete process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON;
                else process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON = originalMarker;
            }
        },
    );

    it('does not forward Claude OAuth refresh material into the normal subprocess env allowlist', async () => {
        const originals = {
            refreshToken: process.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN,
            scopes: process.env.CLAUDE_CODE_OAUTH_SCOPES,
        };
        process.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN = 'refresh-secret';
        process.env.CLAUDE_CODE_OAUTH_SCOPES = 'user:inference';

        try {
            let capturedOptions: any = null;

            const createQuery = vi.fn((_params: any) => {
                capturedOptions = _params.options;
                return {
                    async *[Symbol.asyncIterator]() {
                        yield { type: 'result' } as any;
                    },
                    close: vi.fn(),
                    setPermissionMode: vi.fn(),
                    setModel: vi.fn(),
                    setMaxThinkingTokens: vi.fn(),
                    supportedCommands: vi.fn(async () => []),
                    supportedModels: vi.fn(async () => []),
                } as any;
            });

            let didSendFirst = false;
            const nextMessage = vi.fn(async () => {
                if (didSendFirst) return null;
                didSendFirst = true;
                return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
            });

            await claudeRemoteAgentSdk({
                sessionId: null,
                transcriptPath: null,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage,
                onReady: () => {},
                onSessionFound: () => {},
                onMessage: () => {},
                createQuery,
            } as any);

            expect(capturedOptions.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN).toBeUndefined();
            expect(capturedOptions.env.CLAUDE_CODE_OAUTH_SCOPES).toBeUndefined();
        } finally {
            if (originals.refreshToken === undefined) delete process.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN;
            else process.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN = originals.refreshToken;
            if (originals.scopes === undefined) delete process.env.CLAUDE_CODE_OAUTH_SCOPES;
            else process.env.CLAUDE_CODE_OAUTH_SCOPES = originals.scopes;
        }
    });

    it('does not forward Claude OAuth refresh material even when explicitly requested for subprocess env', async () => {
        const originals = {
            refreshToken: process.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN,
            scopes: process.env.CLAUDE_CODE_OAUTH_SCOPES,
            marker: process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON,
            explicitAllowed: process.env.HAPPIER_CLAUDE_EXPLICIT_ENV_ALLOWED_TEST,
        };
        process.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN = 'refresh-secret';
        process.env.CLAUDE_CODE_OAUTH_SCOPES = 'user:inference';
        process.env.HAPPIER_CLAUDE_EXPLICIT_ENV_ALLOWED_TEST = 'allowed-explicit-value';
        process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON = JSON.stringify([
            'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
            'CLAUDE_CODE_OAUTH_SCOPES',
            'HAPPIER_CLAUDE_EXPLICIT_ENV_ALLOWED_TEST',
        ]);

        try {
            let capturedOptions: any = null;

            const createQuery = vi.fn((_params: any) => {
                capturedOptions = _params.options;
                return {
                    async *[Symbol.asyncIterator]() {
                        yield { type: 'result' } as any;
                    },
                    close: vi.fn(),
                    setPermissionMode: vi.fn(),
                    setModel: vi.fn(),
                    setMaxThinkingTokens: vi.fn(),
                    supportedCommands: vi.fn(async () => []),
                    supportedModels: vi.fn(async () => []),
                } as any;
            });

            let didSendFirst = false;
            const nextMessage = vi.fn(async () => {
                if (didSendFirst) return null;
                didSendFirst = true;
                return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
            });

            await claudeRemoteAgentSdk({
                sessionId: null,
                transcriptPath: null,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage,
                onReady: () => {},
                onSessionFound: () => {},
                onMessage: () => {},
                createQuery,
            } as any);

            expect(capturedOptions.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN).toBeUndefined();
            expect(capturedOptions.env.CLAUDE_CODE_OAUTH_SCOPES).toBeUndefined();
            expect(capturedOptions.env.HAPPIER_CLAUDE_EXPLICIT_ENV_ALLOWED_TEST).toBe('allowed-explicit-value');

            // Auth isolation happens via the subprocess env.
            expect(capturedOptions.hooks.PreToolUse).toBeUndefined();
        } finally {
            if (originals.refreshToken === undefined) delete process.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN;
            else process.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN = originals.refreshToken;
            if (originals.scopes === undefined) delete process.env.CLAUDE_CODE_OAUTH_SCOPES;
            else process.env.CLAUDE_CODE_OAUTH_SCOPES = originals.scopes;
            if (originals.marker === undefined) delete process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON;
            else process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON = originals.marker;
            if (originals.explicitAllowed === undefined) delete process.env.HAPPIER_CLAUDE_EXPLICIT_ENV_ALLOWED_TEST;
            else process.env.HAPPIER_CLAUDE_EXPLICIT_ENV_ALLOWED_TEST = originals.explicitAllowed;
        }
    });

    it('logs redacted Claude runtime auth diagnostics for the runner and subprocess env', async () => {
        const transcriptPath = await createMaterializedClaudeTranscript('session-1');
        const originals = {
            apiKey: process.env.ANTHROPIC_API_KEY,
            oauthToken: process.env.CLAUDE_CODE_OAUTH_TOKEN,
            configDir: process.env.CLAUDE_CONFIG_DIR,
            selection: process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY],
        };
        const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
        process.env.ANTHROPIC_API_KEY = 'sk-ant-secret';
        process.env.CLAUDE_CODE_OAUTH_TOKEN = 'claude-oauth-secret';
        process.env.CLAUDE_CONFIG_DIR = '/Users/test/.claude';
        process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY] = JSON.stringify([{
            kind: 'group',
            serviceId: 'claude-subscription',
            groupId: 'claude',
            activeProfileId: 'batiplus',
            fallbackProfileId: 'leeroy_batiplus',
            generation: 4,
        }]);

        try {
            const createQuery = vi.fn((_params: any) => {
                return {
                    async *[Symbol.asyncIterator]() {
                        yield { type: 'result' } as any;
                    },
                    close: vi.fn(),
                    setPermissionMode: vi.fn(),
                    setModel: vi.fn(),
                    setMaxThinkingTokens: vi.fn(),
                    supportedCommands: vi.fn(async () => []),
                    supportedModels: vi.fn(async () => []),
                } as any;
            });

            let didSendFirst = false;
            const nextMessage = vi.fn(async () => {
                if (didSendFirst) return null;
                didSendFirst = true;
                return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
            });

            await claudeRemoteAgentSdk({
                sessionId: 'session-1',
                transcriptPath,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage,
                onReady: () => {},
                onSessionFound: () => {},
                onMessage: () => {},
                createQuery,
            } as any);

            const diagnosticCall = debugSpy.mock.calls.find((call) => call[0] === '[claudeRemoteAgentSdk] Claude runtime auth diagnostic');
            expect(diagnosticCall?.[1]).toMatchObject({
                sessionId: 'session-1',
                connectedServiceSelection: {
                    kind: 'group',
                    serviceId: 'claude-subscription',
                    groupId: 'claude',
                    activeProfileId: 'batiplus',
                    fallbackProfileId: 'leeroy_batiplus',
                    generation: 4,
                },
                runnerEnv: {
                    hasAnthropicApiKey: true,
                    hasClaudeCodeOauthToken: true,
                    hasClaudeConfigDir: true,
                    hasHappierConnectedServiceSelections: true,
                },
                childEnv: {
                    hasAnthropicApiKey: false,
                    // claude-subscription authenticates through the materialized config dir, NOT the
                    // OAuth token env var. `isolateClaudeRuntimeAuthEnv` correctly strips
                    // CLAUDE_CODE_OAUTH_TOKEN from the child env for a config-dir-only subscription
                    // selection (no materialized auth env keys), so the diagnostic must report it absent.
                    hasClaudeCodeOauthToken: false,
                    hasClaudeConfigDir: true,
                    hasHappierConnectedServiceSelections: false,
                },
            });
            expect(JSON.stringify(diagnosticCall)).not.toContain('secret');
            expect(JSON.stringify(diagnosticCall)).not.toContain('/Users/test/.claude');
        } finally {
            debugSpy.mockRestore();
            if (originals.apiKey === undefined) delete process.env.ANTHROPIC_API_KEY;
            else process.env.ANTHROPIC_API_KEY = originals.apiKey;
            if (originals.oauthToken === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
            else process.env.CLAUDE_CODE_OAUTH_TOKEN = originals.oauthToken;
            if (originals.configDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
            else process.env.CLAUDE_CONFIG_DIR = originals.configDir;
            if (originals.selection === undefined) delete process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY];
            else process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY] = originals.selection;
        }
    });

    it('passes a Claude subscription OAuth refresh callback that delegates forced refresh to the daemon bridge', async () => {
        const transcriptPath = await createMaterializedClaudeTranscript('session-1');
        const originalSelection = process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY];
        process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY] = JSON.stringify([{
            kind: 'group',
            serviceId: 'claude-subscription',
            groupId: 'claude',
            activeProfileId: 'primary',
            fallbackProfileId: 'backup',
            generation: 7,
        }]);

        let capturedOptions: any = null;
        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        try {
            await claudeRemoteAgentSdk({
                sessionId: 'session-1',
                transcriptPath,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                claudeSubscriptionAccessTokenRefreshSelection: {
                    kind: 'group',
                    serviceId: 'claude-subscription',
                    groupId: 'claude',
                    activeProfileId: 'primary',
                    fallbackProfileId: 'backup',
                    generation: 7,
                },
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage,
                onReady: () => {},
                onSessionFound: () => {},
                onMessage: () => {},
                createQuery,
            } as any);

            expect(capturedOptions).toBeTruthy();
            expect(typeof capturedOptions.getOAuthToken).toBe('function');
            await expect(capturedOptions.getOAuthToken({ signal: new AbortController().signal })).resolves.toBe('fresh-claude-access');
            expect(refreshDaemonClaudeSubscriptionAnthropicAuthTokensForBridgeMock).toHaveBeenCalledWith({
                sessionId: 'session-1',
                selection: {
                    kind: 'group',
                    serviceId: 'claude-subscription',
                    groupId: 'claude',
                    activeProfileId: 'primary',
                    fallbackProfileId: 'backup',
                    generation: 7,
                },
                forceRefresh: false,
            });
        } finally {
            if (originalSelection === undefined) delete process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY];
            else process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY] = originalSelection;
        }
    });

    it('uses the explicit Claude subscription refresh binding instead of rereading ambient runner env', async () => {
        const transcriptPath = await createMaterializedClaudeTranscript('session-explicit-binding');
        const originalSelection = process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY];
        process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY] = JSON.stringify([{
            kind: 'group',
            serviceId: 'claude-subscription',
            groupId: 'stale',
            activeProfileId: 'stale-profile',
            fallbackProfileId: 'stale-fallback',
            generation: 1,
        }]);

        let capturedOptions: any = null;
        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        try {
            await claudeRemoteAgentSdk({
                sessionId: 'session-explicit-binding',
                transcriptPath,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                claudeSubscriptionAccessTokenRefreshSelection: {
                    kind: 'profile',
                    serviceId: 'claude-subscription',
                    profileId: 'selected-profile',
                },
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage,
                onReady: () => {},
                onSessionFound: () => {},
                onMessage: () => {},
                createQuery,
            } as any);

            expect(typeof capturedOptions?.getOAuthToken).toBe('function');
            await expect(capturedOptions.getOAuthToken({ signal: new AbortController().signal })).resolves.toBe('fresh-claude-access');
            expect(refreshDaemonClaudeSubscriptionAnthropicAuthTokensForBridgeMock).toHaveBeenCalledWith({
                sessionId: 'session-explicit-binding',
                selection: {
                    kind: 'profile',
                    serviceId: 'claude-subscription',
                    profileId: 'selected-profile',
                },
                forceRefresh: false,
            });
        } finally {
            if (originalSelection === undefined) delete process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY];
            else process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY] = originalSelection;
        }
    });

    it('does not derive getOAuthToken from ambient runner env without an explicit connected-service binding', async () => {
        const transcriptPath = await createMaterializedClaudeTranscript('ambient-env-session');
        const originalSelection = process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY];
        process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY] = JSON.stringify([{
            kind: 'profile',
            serviceId: 'claude-subscription',
            profileId: 'ambient-profile',
        }]);

        let capturedOptions: any = null;
        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        try {
            await claudeRemoteAgentSdk({
                sessionId: 'ambient-env-session',
                transcriptPath,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage,
                onReady: () => {},
                onSessionFound: () => {},
                onMessage: () => {},
                createQuery,
            } as any);

            expect(capturedOptions).toBeTruthy();
            expect(capturedOptions).not.toHaveProperty('getOAuthToken');
            expect(refreshDaemonClaudeSubscriptionAnthropicAuthTokensForBridgeMock).not.toHaveBeenCalled();
        } finally {
            if (originalSelection === undefined) delete process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY];
            else process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY] = originalSelection;
        }
    });

    it('does not provide getOAuthToken for native Claude sessions', async () => {
        const transcriptPath = await createMaterializedClaudeTranscript('native-session');
        const originalSelection = process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY];
        delete process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY];

        let capturedOptions: any = null;
        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
        });

        try {
            await claudeRemoteAgentSdk({
                sessionId: 'native-session',
                transcriptPath,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                claudeSubscriptionAccessTokenRefreshSelection: null,
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage,
                onReady: () => {},
                onSessionFound: () => {},
                onMessage: () => {},
                createQuery,
            } as any);

            expect(capturedOptions).toBeTruthy();
            expect(capturedOptions).not.toHaveProperty('getOAuthToken');
            expect(refreshDaemonClaudeSubscriptionAnthropicAuthTokensForBridgeMock).not.toHaveBeenCalled();
        } finally {
            if (originalSelection === undefined) delete process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY];
            else process.env[HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY] = originalSelection;
        }
    });

    it('applies permission control while waiting for a prompt and unregisters it on teardown', async () => {
        let finishQuery: () => void = () => {};
        const queryFinished = new Promise<void>(resolve => { finishQuery = resolve; });
        let releaseNextPrompt: () => void = () => {};
        const nextPrompt = new Promise<null>(resolve => { releaseNextPrompt = () => resolve(null); });
        type PermissionModeApplier = (permissionMode: EnhancedMode['permissionMode']) => Promise<void>;
        let applyPermissionMode: PermissionModeApplier | null = null;
        const getApplier = (): PermissionModeApplier | null => applyPermissionMode;
        let finishFirstControl: () => void = () => {};
        const firstControl = new Promise<void>(resolve => { finishFirstControl = resolve; });
        const setPermissionMode = vi.fn(async () => {}).mockImplementationOnce(() => firstControl);
        const createQuery: NonNullable<Parameters<typeof claudeRemoteAgentSdk>[0]['createQuery']> = () => ({
            async *[Symbol.asyncIterator]() {
                yield { type: 'result' };
                await queryFinished;
            },
            close: finishQuery,
            setPermissionMode,
            setModel: async () => {}, setMaxThinkingTokens: async () => {},
            supportedCommands: async () => [], supportedModels: async () => [],
        } as unknown as Query); // Only the consumed external SDK query boundary is replaced.
        let sentInitial = false;
        const opts = {
            sessionId: null, transcriptPath: null, path: '/tmp', claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow' as const, updatedInput: {} }), isAborted: () => false,
            nextMessage: async () => {
                if (sentInitial) return nextPrompt;
                sentInitial = true;
                return { message: 'hello', mode: makeMode() };
            },
            onReady: () => {}, onSessionFound: () => {}, onMessage: () => {}, createQuery,
            setPermissionModeApplier: (apply: typeof applyPermissionMode) => { applyPermissionMode = apply; },
        };
        const runner = claudeRemoteAgentSdk(opts);
        try {
            await vi.waitFor(() => expect(applyPermissionMode).toBeTypeOf('function'));
            const apply = getApplier();
            if (!apply) throw new Error('Expected registered permission mode control');
            const bypass = apply('yolo');
            const restore = apply('default');
            await vi.waitFor(() => expect(setPermissionMode).toHaveBeenCalledWith('bypassPermissions'));
            finishFirstControl();
            await Promise.all([bypass, restore]);
            expect(setPermissionMode).toHaveBeenCalledWith('bypassPermissions');
            expect(setPermissionMode).toHaveBeenLastCalledWith('default');
        } finally {
            finishFirstControl();
            releaseNextPrompt();
            finishQuery();
            await runner;
        }
        expect(applyPermissionMode).toBeNull();
    });

    it('holds a refused model prompt without metadata retries and permits a later model change', async () => {
        type PermissionApplier = (permissionMode: EnhancedMode['permissionMode']) => Promise<void>;
        let applyPermission: PermissionApplier | null = null;
        const delivered: string[] = [];
        const controls: string[] = [];
        let controlsAfterMetadata: string[] = [];
        const onAccepted = vi.fn();
        const onFailure = vi.fn();
        const onCompletionEvent = vi.fn();
        const warn = vi.spyOn(logger, 'warnFile');
        const createQuery: NonNullable<Parameters<typeof claudeRemoteAgentSdk>[0]['createQuery']> = ({ prompt }) => ({
            async *[Symbol.asyncIterator]() {
                if (typeof prompt === 'string') throw new Error('Expected streaming input');
                for await (const message of prompt) {
                    delivered.push(JSON.stringify(message.message.content));
                    yield message;
                    yield { type: 'result' };
                }
            },
            close() {},
            async setPermissionMode() {},
            async setModel(model: string) {
                controls.push(model);
                if (model === 'rejected-model') throw new Error('Model validation timed out');
            },
            async setMaxThinkingTokens() {},
            async supportedCommands() { return []; },
            async supportedModels() { return []; },
        } as unknown as Query); // The external SDK boundary consumes and acknowledges real runner input.
        let promptIndex = 0;
        try {
            await claudeRemoteAgentSdk({
                sessionId: null, transcriptPath: null, path: '/tmp', claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }), isAborted: () => false,
                nextMessage: async () => {
                    promptIndex += 1;
                    if (promptIndex === 1) return {
                        message: 'initial prompt', mode: makeMode({ model: 'original-model' }), userMessageLocalIds: ['initial'],
                    };
                    if (promptIndex === 2) return {
                        message: 'must remain pending', mode: makeMode({ model: 'rejected-model' }), userMessageLocalIds: ['rejected'],
                    };
                    if (promptIndex === 3) {
                        // Metadata wakes must apply permissions without retrying the refused model.
                        await applyPermission?.('acceptEdits');
                        await applyPermission?.('acceptEdits');
                        controlsAfterMetadata = [...controls];
                        return {
                            message: 'recovered prompt', mode: makeMode({ model: 'working-model' }), userMessageLocalIds: ['recovered'],
                        };
                    }
                    return null;
                },
                setPermissionModeApplier: (apply) => { applyPermission = apply; },
                onReady: () => {}, onSessionFound: () => {}, onMessage: () => {}, createQuery,
                onPromptAcceptedByProvider: onAccepted, onPromptTransportFailure: onFailure, onCompletionEvent,
            });
            expect(controlsAfterMetadata).toEqual(['rejected-model']);
            expect(delivered).toHaveLength(2);
            expect(delivered.join(' ')).not.toContain('must remain pending');
            expect(onAccepted.mock.calls.map(([outcome]) => outcome.userMessageLocalIds)).toEqual([['initial'], ['recovered']]);
            expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ kind: 'rejected_before_effect', userMessageLocalIds: ['rejected'] }));
            expect(controls).toEqual(['rejected-model', 'working-model']);
            expect(onCompletionEvent.mock.calls.flat().join(' ')).toContain('Model validation timed out');
            expect(onCompletionEvent.mock.calls.flat().join(' ')).toContain('original-model');
            expect(warn).toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });

    it.each(['settings_rejected', 'interrupt_rejected'] as const)('keeps Send Now settings out of the selected foreground when %s', async (rejection) => {
        let finishFirstTurn = () => {};
        const firstTurnFinished = new Promise<void>((resolve) => { finishFirstTurn = resolve; });
        const observations: string[] = [];
        const onFailure = vi.fn(() => finishFirstTurn());
        const interrupt = vi.fn(async () => {
            observations.push('interrupt request');
            if (rejection === 'interrupt_rejected') throw new Error('Interrupt rejected');
            finishFirstTurn();
        });
        const createQuery: NonNullable<Parameters<typeof claudeRemoteAgentSdk>[0]['createQuery']> = ({ prompt }) => ({
            async *[Symbol.asyncIterator]() {
                if (typeof prompt === 'string') throw new Error('Expected streaming input');
                let submissions = 0;
                for await (const input of prompt) {
                    if (submissions++ > 0) throw new Error('Unexpected Send Now submission');
                    await firstTurnFinished;
                    observations.push('foreground result');
                    yield { type: 'result', subtype: 'success', user_message_uuid: input.uuid };
                }
            },
            interrupt,
            close() {},
            async setPermissionMode(permissionMode: string) {
                observations.push(`permission: ${permissionMode}`);
            },
            async setModel(model: string) {
                observations.push(`model: ${model}`);
                throw new Error('Model rejected');
            },
        } as unknown as Query);
        let promptIndex = 0;
        await claudeRemoteAgentSdk({
            sessionId: null, transcriptPath: null, path: '/tmp', claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }), isAborted: () => false,
            nextMessage: async () => {
                promptIndex += 1;
                if (promptIndex === 1) return { message: 'initial', mode: makeMode({ model: 'original' }) };
                if (promptIndex === 2) return {
                    message: 'replacement',
                    mode: makeMode({ model: 'rejected', permissionMode: 'acceptEdits' }),
                    pendingProviderAction: 'interrupt_and_send',
                    userMessageLocalIds: ['replacement'],
                };
                return null;
            },
            onReady: () => {}, onSessionFound: () => {}, onMessage: () => {}, createQuery,
            onPromptTransportFailure: onFailure,
        });
        expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({
            kind: 'rejected_before_effect',
            userMessageLocalIds: ['replacement'],
        }));
        expect(observations).toEqual(rejection === 'interrupt_rejected'
            ? ['interrupt request', 'foreground result']
            : ['interrupt request', 'foreground result', 'model: rejected']);
    });

    it('applies live setModel, setPermissionMode, and setMaxThinkingTokens before the next queued message of a daemon-started session', async () => {
        const transcriptPath = await createMaterializedClaudeTranscript('session-runtime-settings');
        let response: any = null;
        const createQuery = vi.fn((_params: any) => {
            response = {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
            return response;
        });

        let callCount = 0;
        const nextMessage = vi.fn(async () => {
            callCount += 1;
            // First turn settings are baked into the initial query; no setter calls expected for it.
            if (callCount === 1) {
                return { message: 'first', mode: makeMode({ permissionMode: 'default', model: 'claude-model-a' } as any) };
            }
            // Second turn changes model, permission mode, and max-thinking → live setters before send.
            if (callCount === 2) {
                return {
                    message: 'second',
                    mode: makeMode({
                        permissionMode: 'acceptEdits',
                        model: 'claude-model-b',
                        claudeRemoteMaxThinkingTokens: 5000,
                    } as any),
                };
            }
            return null;
        });

        await claudeRemoteAgentSdk({
            sessionId: 'session-runtime-settings',
            transcriptPath,
            path: '/tmp',
            // Use the args a real daemon-started runner receives. With `claudeArgs: []` this test
            // missed that the daemon's startup `--model` pinned the model for the whole session.
            claudeArgs: partitionClaudeSessionArgs([
                '--happy-starting-mode', 'remote',
                '--started-by', 'daemon',
                ...buildHappySessionControlArgs({ modelId: 'claude-model-a', modelUpdatedAt: 1 }),
            ]).providerArgs,
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        // Live runtime setters fired exactly once each, with the second turn's desired values,
        // before the second user message was delivered to the running SDK session.
        expect(createQuery).toHaveBeenCalledTimes(1);
        expect(response?.setModel).toHaveBeenCalledTimes(1);
        expect(response?.setModel).toHaveBeenCalledWith('claude-model-b');
        expect(response?.setPermissionMode).toHaveBeenCalledTimes(1);
        expect(response?.setPermissionMode).toHaveBeenCalledWith('acceptEdits');
        expect(response?.setMaxThinkingTokens).toHaveBeenCalledTimes(1);
        expect(response?.setMaxThinkingTokens).toHaveBeenCalledWith(5000);
    });

    it('forwards the resolved Claude config dir override to the Claude subprocess env', async () => {
        const originalHappierClaudeConfigDir = process.env.HAPPIER_CLAUDE_CONFIG_DIR;
        const originalClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
        process.env.HAPPIER_CLAUDE_CONFIG_DIR = '/tmp/happier-claude-config';
        delete process.env.CLAUDE_CONFIG_DIR;

        try {
            let capturedOptions: any = null;

            const createQuery = vi.fn((_params: any) => {
                capturedOptions = _params.options;
                return {
                    async *[Symbol.asyncIterator]() {
                        yield { type: 'result' } as any;
                    },
                    close: vi.fn(),
                    setPermissionMode: vi.fn(),
                    setModel: vi.fn(),
                    setMaxThinkingTokens: vi.fn(),
                    supportedCommands: vi.fn(async () => []),
                    supportedModels: vi.fn(async () => []),
                } as any;
            });

            let didSendFirst = false;
            const nextMessage = vi.fn(async () => {
                if (didSendFirst) return null;
                didSendFirst = true;
                return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
            });

            await claudeRemoteAgentSdk({
                sessionId: null,
                transcriptPath: null,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage,
                onReady: () => {},
                onSessionFound: () => {},
                onMessage: () => {},
                createQuery,
            } as any);

            expect(capturedOptions).toBeTruthy();
            expect(capturedOptions.env).toBeTruthy();
            expect(capturedOptions.env.CLAUDE_CONFIG_DIR).toBe('/tmp/happier-claude-config');
            expect(capturedOptions.env.HAPPIER_CLAUDE_CONFIG_DIR).toBeUndefined();
        } finally {
            if (originalHappierClaudeConfigDir === undefined) delete process.env.HAPPIER_CLAUDE_CONFIG_DIR;
            else process.env.HAPPIER_CLAUDE_CONFIG_DIR = originalHappierClaudeConfigDir;
            if (originalClaudeConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
            else process.env.CLAUDE_CONFIG_DIR = originalClaudeConfigDir;
        }
    });

    it('leaves unset XDG directories unset so Claude Code uses its native user caches', async () => {
        const transcriptPath = await createMaterializedClaudeTranscript('sess_1');
        const originals = {
            XDG_DATA_HOME: process.env.XDG_DATA_HOME,
            XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
            XDG_STATE_HOME: process.env.XDG_STATE_HOME,
        };

        delete process.env.XDG_DATA_HOME;
        delete process.env.XDG_CACHE_HOME;
        delete process.env.XDG_STATE_HOME;

        try {
            let capturedOptions: any = null;

            const createQuery = vi.fn((_params: any) => {
                capturedOptions = _params.options;
                return {
                    async *[Symbol.asyncIterator]() {
                        yield { type: 'result' } as any;
                    },
                    close: vi.fn(),
                    setPermissionMode: vi.fn(),
                    setModel: vi.fn(),
                    setMaxThinkingTokens: vi.fn(),
                    supportedCommands: vi.fn(async () => []),
                    supportedModels: vi.fn(async () => []),
                } as any;
            });

            let didSendFirst = false;
            const nextMessage = vi.fn(async () => {
                if (didSendFirst) return null;
                didSendFirst = true;
                return { message: 'hello', mode: makeMode({ permissionMode: 'default' } as any) };
            });

            await claudeRemoteAgentSdk({
                sessionId: 'sess_1',
                transcriptPath,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage,
                onReady: () => {},
                onSessionFound: () => {},
                onMessage: () => {},
                createQuery,
            } as any);

            expect(capturedOptions?.env).toBeTruthy();
            expect(capturedOptions.env.XDG_DATA_HOME).toBeUndefined();
            expect(capturedOptions.env.XDG_CACHE_HOME).toBeUndefined();
            expect(capturedOptions.env.XDG_STATE_HOME).toBeUndefined();
        } finally {
            if (originals.XDG_DATA_HOME === undefined) delete process.env.XDG_DATA_HOME;
            else process.env.XDG_DATA_HOME = originals.XDG_DATA_HOME;
            if (originals.XDG_CACHE_HOME === undefined) delete process.env.XDG_CACHE_HOME;
            else process.env.XDG_CACHE_HOME = originals.XDG_CACHE_HOME;
            if (originals.XDG_STATE_HOME === undefined) delete process.env.XDG_STATE_HOME;
            else process.env.XDG_STATE_HOME = originals.XDG_STATE_HOME;
        }
    });

    it('injects Claude Code experimental Agent Teams env var when enabled on the mode', async () => {
        const original = process.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS;
        delete process.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS;

        try {
            let capturedOptions: any = null;

            const createQuery = vi.fn((_params: any) => {
                capturedOptions = _params.options;
                return {
                    async *[Symbol.asyncIterator]() {
                        yield { type: 'result' } as any;
                    },
                    close: vi.fn(),
                    setPermissionMode: vi.fn(),
                    setModel: vi.fn(),
                    setMaxThinkingTokens: vi.fn(),
                    supportedCommands: vi.fn(async () => []),
                    supportedModels: vi.fn(async () => []),
                } as any;
            });

            let didSendFirst = false;
            const nextMessage = vi.fn(async () => {
                if (didSendFirst) return null;
                didSendFirst = true;
                return {
                    message: 'hello',
                    mode: makeMode({ permissionMode: 'default', claudeCodeExperimentalAgentTeamsEnabled: true } as any),
                };
            });

            await claudeRemoteAgentSdk({
                sessionId: null,
                transcriptPath: null,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage,
                onReady: () => {},
                onSessionFound: () => {},
                onMessage: () => {},
                createQuery,
            } as any);

            expect(capturedOptions).toBeTruthy();
            expect(capturedOptions.env).toBeTruthy();
            expect(capturedOptions.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS).toBe('1');
        } finally {
            if (typeof original === 'string') process.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS = original;
            else delete process.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS;
        }
    });

    it.each([
        { uid: 1000, sandbox: undefined, bubblewrap: undefined, allowed: true },
        { uid: 0, sandbox: undefined, bubblewrap: undefined, allowed: false },
        { uid: 0, sandbox: '0', bubblewrap: 'true', allowed: false },
        { uid: 0, sandbox: '1', bubblewrap: undefined, allowed: true },
        { uid: 0, sandbox: undefined, bubblewrap: '1', allowed: true },
    ])('pre-enables bypass only where Claude permits it ($uid/$sandbox/$bubblewrap)', async ({ uid, sandbox, bubblewrap, allowed }) => {
        const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
        Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'linux' });
        const uidDescriptor = Object.getOwnPropertyDescriptor(process, 'getuid');
        const previousSandbox = process.env.IS_SANDBOX;
        const previousBubblewrap = process.env.CLAUDE_CODE_BUBBLEWRAP;
        Object.defineProperty(process, 'getuid', { configurable: true, value: () => uid });
        if (sandbox === undefined) delete process.env.IS_SANDBOX;
        else process.env.IS_SANDBOX = sandbox;
        if (bubblewrap === undefined) delete process.env.CLAUDE_CODE_BUBBLEWRAP;
        else process.env.CLAUDE_CODE_BUBBLEWRAP = bubblewrap;
        try {
            let capturedOptions: any = null;

            const createQuery = vi.fn((_params: any) => {
                capturedOptions = _params.options;
                return {
                    async *[Symbol.asyncIterator]() {
                        yield { type: 'result' } as any;
                    },
                    close: vi.fn(),
                    setPermissionMode: vi.fn(),
                    setModel: vi.fn(),
                    setMaxThinkingTokens: vi.fn(),
                    supportedCommands: vi.fn(async () => []),
                    supportedModels: vi.fn(async () => []),
                } as any;
            });

            const runOnce = async (modeOverrides: any) => {
                capturedOptions = null;
                let didSendFirst = false;
                const nextMessage = vi.fn(async () => {
                    if (didSendFirst) return null;
                    didSendFirst = true;
                    return { message: 'hello', mode: makeMode(modeOverrides) };
                });

                await claudeRemoteAgentSdk({
                    sessionId: null,
                    transcriptPath: null,
                    path: '/tmp',
                    claudeArgs: [],
                    claudeExecutablePath: '/tmp/claude',
                    canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                    isAborted: () => false,
                    nextMessage,
                    onReady: () => {},
                    onSessionFound: () => {},
                    onMessage: () => {},
                    createQuery,
                } as any);

                return capturedOptions;
            };

            for (const permissionMode of ['default', 'safe-yolo', 'acceptEdits', 'bypassPermissions'] as const) {
                const options = await runOnce({ permissionMode });
                expect(options?.allowDangerouslySkipPermissions).toBe(allowed);
                expect(options?.permissionMode).toBe(permissionMode === 'default' ? null : permissionMode === 'safe-yolo' ? 'auto' : permissionMode);
            }
            expect((await runOnce({ permissionMode: 'default', agentModeId: 'plan' }))?.allowDangerouslySkipPermissions).toBe(allowed);
        } finally {
            Object.defineProperty(process, 'platform', platformDescriptor);
            if (uidDescriptor) Object.defineProperty(process, 'getuid', uidDescriptor);
            else Reflect.deleteProperty(process, 'getuid');
            if (previousSandbox === undefined) delete process.env.IS_SANDBOX;
            else process.env.IS_SANDBOX = previousSandbox;
            if (previousBubblewrap === undefined) delete process.env.CLAUDE_CODE_BUBBLEWRAP;
            else process.env.CLAUDE_CODE_BUBBLEWRAP = previousBubblewrap;
        }
    });

    it('uses the Agent SDK omit sentinel when Happier resolves to default, but passes non-default modes', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        const runOnce = async (modeOverrides: any) => {
            capturedOptions = null;
            let didSendFirst = false;
            const nextMessage = vi.fn(async () => {
                if (didSendFirst) return null;
                didSendFirst = true;
                return { message: 'hello', mode: makeMode(modeOverrides) };
            });
            await claudeRemoteAgentSdk({
                sessionId: null,
                transcriptPath: null,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage,
                onReady: () => {},
                onSessionFound: () => {},
                onMessage: () => {},
                createQuery,
            } as any);
            return capturedOptions;
        };

        // Default → null sentinel → no CLI flag → Claude reads settings.json defaultMode
        expect((await runOnce({ permissionMode: 'default' }))?.permissionMode).toBeNull();
        // agentModeId === 'plan' still resolves to 'plan' (non-default), so it IS passed
        expect((await runOnce({ permissionMode: 'default', agentModeId: 'plan' }))?.permissionMode).toBe('plan');
        // Non-default explicit modes still forwarded
        expect((await runOnce({ permissionMode: 'bypassPermissions' }))?.permissionMode).toBe('bypassPermissions');
        expect((await runOnce({ permissionMode: 'acceptEdits' }))?.permissionMode).toBe('acceptEdits');
    });

    it('prefers CLI model overrides over mode.model', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return {
                message: 'hello',
                mode: makeMode({ model: 'mode-model', fallbackModel: 'mode-fallback' } as any),
            };
        });

            await claudeRemoteAgentSdk({
                sessionId: null,
                transcriptPath: null,
                path: '/tmp',
                claudeArgs: ['--model', 'cli-model', '--fallback-model', 'cli-fallback'],
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions?.model).toBe('cli-model');
        expect(capturedOptions?.fallbackModel).toBe('cli-fallback');
    });

    it('does not crash when remote settings updates fail', async () => {
        let response: any = null;
        const createQuery = vi.fn((_params: any) => {
            response = {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(async () => {
                    throw new Error('setPermissionMode failed');
                }),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
            return response;
        });

        let callCount = 0;
        const nextMessage = vi.fn(async () => {
            callCount += 1;
            if (callCount === 1) return { message: 'first', mode: makeMode() };
            if (callCount === 2) return { message: 'second', mode: makeMode({ permissionMode: 'yolo' }) };
            return null;
        });

        await expect(
                claudeRemoteAgentSdk({
                    sessionId: null,
                    transcriptPath: null,
                    path: '/tmp',
                    claudeArgs: [],
                    claudeExecutablePath: '/tmp/claude',
                    canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                    isAborted: () => false,
                nextMessage,
                onReady: () => {},
                onSessionFound: () => {},
                onMessage: () => {},
                createQuery,
            } as any),
        ).resolves.toBeUndefined();

        expect(createQuery).toHaveBeenCalledTimes(1);
        expect(response?.setPermissionMode).toHaveBeenCalledTimes(1);
    });

    it('does not redundantly apply runtime settings when mode is unchanged', async () => {
        let response: any = null;
        const createQuery = vi.fn((_params: any) => {
            response = {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
            return response;
        });

        let callCount = 0;
        const nextMessage = vi.fn(async () => {
            callCount += 1;
            if (callCount === 1) return { message: 'first', mode: makeMode({ permissionMode: 'default', model: 'model-a' }) };
            if (callCount === 2) return { message: 'second', mode: makeMode({ permissionMode: 'default', model: 'model-a' }) };
            return null;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(createQuery).toHaveBeenCalledTimes(1);
        expect(response?.setPermissionMode).toHaveBeenCalledTimes(0);
        expect(response?.setModel).toHaveBeenCalledTimes(0);
        expect(response?.setMaxThinkingTokens).toHaveBeenCalledTimes(0);
    });

    it('switches a follow-up read-only turn into dontAsk before sending it to the running SDK session', async () => {
        let response: any = null;
        const createQuery = vi.fn((_params: any) => {
            response = {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
            return response;
        });

        let callCount = 0;
        const nextMessage = vi.fn(async () => {
            callCount += 1;
            if (callCount === 1) return { message: 'first', mode: makeMode({ permissionMode: 'default' }) };
            if (callCount === 2) return { message: 'second', mode: makeMode({ permissionMode: 'read-only' }) };
            return null;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(response?.setPermissionMode).toHaveBeenCalledWith('dontAsk');
    });

    it('uses SessionStart hook to publish sessionId + transcript path', async () => {
        const onSessionFound = vi.fn();

        let capturedHooks: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedHooks = _params.options?.hooks;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode() };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound,
            onMessage: () => {},
            createQuery,
        } as any);

        expect(createQuery).toHaveBeenCalledTimes(1);
        expect(capturedHooks?.SessionStart?.[0]?.hooks?.length).toBe(1);

        await capturedHooks.SessionStart[0].hooks[0](
            {
                hook_event_name: 'SessionStart',
                session_id: 'sess_123',
                transcript_path: '/tmp/sess_123.jsonl',
                cwd: '/tmp',
            },
            undefined,
            { signal: new AbortController().signal },
        );

        expect(onSessionFound).toHaveBeenCalledWith(
            'sess_123',
            expect.objectContaining({ transcript_path: '/tmp/sess_123.jsonl' }),
        );
    });

    it.each(['session_id', 'sessionId'] as const)(
        'offers the derived transcript path on result after SessionStart reports %s without a path',
        async (sessionIdKey) => {
            const onSessionFound = vi.fn();
            const sessionId = 'sess_999';
            const cwd = tmpdir();
            const claudeConfigDir = join(cwd, 'claude-hook-test-config');
            process.env.CLAUDE_CONFIG_DIR = claudeConfigDir;

            // The mock is the external SDK boundary. Its query emits the hook before its result.
            const createQuery = vi.fn(({ options }: { options?: Record<string, unknown> }) => ({
                async *[Symbol.asyncIterator]() {
                    const hooks = options?.hooks as Options['hooks'];
                    const sessionStart = hooks?.SessionStart?.[0]?.hooks?.[0];
                    if (!sessionStart) throw new Error('Expected Claude SessionStart hook');
                    await sessionStart(
                        { hook_event_name: 'SessionStart', [sessionIdKey]: sessionId, cwd } as Parameters<typeof sessionStart>[0],
                        undefined,
                        { signal: new AbortController().signal },
                    );
                    expect(onSessionFound).toHaveBeenLastCalledWith(sessionId, { hook_event_name: 'SessionStart' });
                    yield { type: 'result' };
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            }) as unknown as Query);
            let didSendFirst = false;
            const nextMessage = vi.fn(async () => {
                if (didSendFirst) return null;
                didSendFirst = true;
                return { message: 'hello', mode: makeMode() };
            });

            await claudeRemoteAgentSdk({
                sessionId: null,
                transcriptPath: null,
                path: cwd,
                claudeArgs: [],
                claudeExecutablePath: join(cwd, 'claude'),
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage,
                onReady: () => {},
                onSessionFound,
                onMessage: () => {},
                createQuery,
            });

            expect(onSessionFound).toHaveBeenLastCalledWith(
                sessionId,
                expect.objectContaining({
                    transcript_path: join(claudeConfigDir, 'projects', resolveClaudeProjectId(cwd), `${sessionId}.jsonl`),
                }),
            );
        },
    );

    it('supports SessionStart hook transcriptPath (camelCase) when publishing transcript path', async () => {
        const onSessionFound = vi.fn();

        let capturedHooks: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedHooks = _params.options?.hooks;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode() };
        });

            await claudeRemoteAgentSdk({
                sessionId: null,
                transcriptPath: null,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage,
            onReady: () => {},
            onSessionFound,
            onMessage: () => {},
            createQuery,
        } as any);

        expect(createQuery).toHaveBeenCalledTimes(1);

        await capturedHooks.SessionStart[0].hooks[0](
            {
                hook_event_name: 'SessionStart',
                session_id: 'sess_456',
                transcriptPath: '/tmp/sess_456.jsonl',
                cwd: '/tmp',
            },
            undefined,
            { signal: new AbortController().signal },
        );

        expect(onSessionFound).toHaveBeenCalledWith('sess_456', expect.objectContaining({ transcriptPath: '/tmp/sess_456.jsonl' }));
    });

    it('publishes a derived transcript path when system init provides session_id without SessionStart hook data', async () => {
        const onSessionFound = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'system', subtype: 'init', session_id: 'sess_init' } as any;
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
            const nextMessage = vi.fn(async () => {
                if (didSendFirst) return null;
                didSendFirst = true;
                return { message: 'hello', mode: makeMode() };
            });

            process.env.CLAUDE_CONFIG_DIR = '/tmp/claude_cfg';

            await claudeRemoteAgentSdk({
                sessionId: null,
                transcriptPath: null,
                path: '/tmp',
                claudeArgs: [],
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage,
            onReady: () => {},
            onSessionFound,
            onMessage: () => {},
            createQuery,
        } as any);

        expect(onSessionFound).toHaveBeenCalledWith(
            'sess_init',
            expect.objectContaining({
                transcript_path: `/tmp/claude_cfg/projects/${resolveClaudeProjectId('/tmp')}/sess_init.jsonl`,
            }),
        );
    });

    it('maps claudeRemoteSettingSourcesV2 into Agent SDK settingSources', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteSettingSourcesV2: ['user', 'project'], claudeRemoteAgentSdkEnabled: true } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions?.settingSources).toEqual(['user', 'project']);
    });

    it('passes all settingSources when claudeRemoteSettingSourcesV2 selects all sources', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteSettingSourcesV2: ['user', 'project', 'local'], claudeRemoteAgentSdkEnabled: true } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions?.settingSources).toEqual(['user', 'project', 'local']);
    });

    it('keeps settingSources fail-closed when claudeRemoteSettingSourcesV2 explicitly selects no sources', async () => {
        let capturedOptions: any = null;

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteSettingSourcesV2: [], claudeRemoteAgentSdkEnabled: true } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions?.settingSources).toEqual([]);
    });

    it('publishes supportedCommands to callback without blocking the loop', async () => {
        const onCapabilities = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => [{ name: 'compact', description: 'Compact context', argumentHint: '' }]),
                supportedModels: vi.fn(async () => [{ id: 'm1', displayName: 'Model 1' }]),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            onCapabilities,
            createQuery,
        } as any);

        expect(onCapabilities).toHaveBeenCalledWith(
            expect.objectContaining({
                slashCommands: ['compact'],
                slashCommandDetails: [{ command: 'compact', description: 'Compact context' }],
            }),
        );
    });

    it('applies allowlisted advanced options JSON without allowing control-plane overrides', async () => {
        let capturedOptions: any = null;
        const prevArtifactsDir = process.env.HAPPIER_CLAUDE_DEBUG_ARTIFACTS_DIR;
        process.env.HAPPIER_CLAUDE_DEBUG_ARTIFACTS_DIR = '/tmp/happier-claude-debug-artifacts';

        try {
            const createQuery = vi.fn((_params: any) => {
                capturedOptions = _params.options;
                return {
                    async *[Symbol.asyncIterator]() {
                        yield { type: 'result' } as any;
                    },
                    close: vi.fn(),
                    setPermissionMode: vi.fn(),
                    setModel: vi.fn(),
                    setMaxThinkingTokens: vi.fn(),
                    supportedCommands: vi.fn(async () => []),
                    supportedModels: vi.fn(async () => []),
                } as any;
            });

            await claudeRemoteAgentSdk({
                sessionId: null,
                transcriptPath: null,
                path: '/tmp',
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage: async () => ({
                    message: 'hello',
                    mode: makeMode({
                        claudeRemoteAgentSdkEnabled: true,
                        claudeRemoteAdvancedOptionsJson: JSON.stringify({
                            plugins: [{ type: 'local', path: '/tmp/plugin' }],
                            hooks: { SessionStart: [] },
                            pathToClaudeCodeExecutable: null,
                        }),
                    }),
                }),
                onReady: () => {},
                onSessionFound: () => {},
                onMessage: () => {},
                createQuery,
            } as any);

            expect(capturedOptions?.plugins).toEqual([{ type: 'local', path: '/tmp/plugin' }]);
            expect(capturedOptions?.pathToClaudeCodeExecutable).toBe('/tmp/claude');
            expect(capturedOptions?.hooks?.SessionStart?.[0]?.hooks?.length).toBe(1);
            expect(typeof capturedOptions?.debugFile).toBe('string');
            expect(capturedOptions?.debugFile).toMatch(/^\/tmp\/happier-claude-debug-artifacts\//);
            expect(typeof capturedOptions?.stderr).toBe('function');
        } finally {
            if (typeof prevArtifactsDir === 'string') process.env.HAPPIER_CLAUDE_DEBUG_ARTIFACTS_DIR = prevArtifactsDir;
            else delete process.env.HAPPIER_CLAUDE_DEBUG_ARTIFACTS_DIR;
        }
    });

    it('omits debugFile and stderr when subprocess artifacts are disabled', async () => {
        const prevEnabled = process.env.HAPPIER_SUBPROCESS_ARTIFACTS_ENABLED;

        let capturedOptions: any = null;
        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        try {
            process.env.HAPPIER_SUBPROCESS_ARTIFACTS_ENABLED = '0';

            let didSendFirst = false;
            const nextMessage = vi.fn(async () => {
                if (didSendFirst) return null;
                didSendFirst = true;
                return { message: 'hello', mode: makeMode() };
            });

                await claudeRemoteAgentSdk({
                    sessionId: null,
                    transcriptPath: null,
                    path: '/tmp',
                    claudeArgs: [],
                    claudeExecutablePath: '/tmp/claude',
                    canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                    isAborted: () => false,
                    nextMessage,
                onReady: () => {},
                onSessionFound: () => {},
                onMessage: () => {},
                createQuery,
            } as any);

            expect(capturedOptions?.debugFile).toBeUndefined();
            expect(capturedOptions?.stderr).toBeUndefined();
        } finally {
            if (prevEnabled === undefined) delete process.env.HAPPIER_SUBPROCESS_ARTIFACTS_ENABLED;
            else process.env.HAPPIER_SUBPROCESS_ARTIFACTS_ENABLED = prevEnabled;
        }
    });

    it('uses one native SDK prompt and preserves its provider occurrence and session updates', async () => {
        let capturedOptions: any = null;
        const updatedInput = { file_path: '/tmp/file.txt' };
        const updatedPermissions = [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }];
        const suggestions = [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }];
        const canCallTool = vi.fn(async () => ({ behavior: 'allow', updatedInput, updatedPermissions }));

        const createQuery = vi.fn((_params: any) => {
            capturedOptions = _params.options;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode() };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool,
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedOptions?.hooks?.PermissionRequest).toBeUndefined();
        expect(capturedOptions?.hooks?.PreToolUse).toBeUndefined();
        const signal = new AbortController().signal;
        const output = await capturedOptions.canUseTool('Read', { file_path: '/tmp/file.txt' }, {
            suggestions,
            blockedPath: '/tmp/blocked.txt',
            decisionReason: 'requires approval',
            agentID: 'agent_456',
            toolUseID: 'toolu_123',
            signal,
        });

        expect(canCallTool).toHaveBeenCalledWith(
            'Read',
            { file_path: '/tmp/file.txt' },
            expect.anything(),
            expect.objectContaining({
                toolUseId: 'toolu_123',
                agentId: 'agent_456',
                suggestions,
                blockedPath: '/tmp/blocked.txt',
                decisionReason: 'requires approval',
                nativePrompt: true,
            }),
        );
        expect(output).toEqual({ behavior: 'allow', updatedInput, updatedPermissions });
    });

    it('does not register a PreToolUse hook that rewrites Bash commands', async () => {
        let capturedHooks: any = null;
        const createQuery = vi.fn((_params: any) => {
            capturedHooks = _params.options?.hooks;
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (didSendFirst) return null;
            didSendFirst = true;
            return { message: 'hello', mode: makeMode() };
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(capturedHooks?.PreToolUse).toBeUndefined();
    });

});
