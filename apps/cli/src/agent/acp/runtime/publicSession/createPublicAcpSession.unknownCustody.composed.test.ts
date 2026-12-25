import { createNativeAgentSessionOperations } from '@happier-dev/agent-session-host/nativeSessionOperations';
import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { expect, it, vi } from 'vitest';

import { createAcpSubprocessEnvScope, writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createPublicAcpSession } from './createPublicAcpSession';

it('releases the wait after a lost prompt response from the same live ACP Agent', async () => {
    await withTempDir('acp-unknown-delivery-', async cwd => {
        const script = writeAcpTestAgentScript({ dir: cwd, fileName: 'agent.mjs', source: String.raw`
            import { createInterface } from 'node:readline';
            const write = frame => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
            let prompts = 0;
            for await (const line of createInterface({ input: process.stdin })) {
                const { id, method, params } = JSON.parse(line);
                if (method === 'initialize') write({ id, result: { protocolVersion: 1 } });
                else if (method === 'session/new') write({ id, result: { sessionId: 'native-session' } });
                else if (method === 'session/prompt' && ++prompts === 2) {
                    if (params.sessionId !== 'native-session' || !params.prompt.some(block => block.text === 'Next act')) {
                        write({ id, error: { code: -32602, message: 'Unexpected second prompt' } });
                        continue;
                    }
                    write({ method: 'session/update', params: { sessionId: 'native-session', update: {
                        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Next answer' },
                    } } });
                    write({ id, result: { stopReason: 'end_turn' } });
                } else if (method !== 'session/prompt' && id !== undefined) write({ id, result: {} });
            }
        ` });
        const env = createAcpSubprocessEnvScope();
        const lifetime = new AbortController();
        const sessionId = 'acp-live-session';
        const logger = { debug() {}, warn() {}, infoFile() {} };
        const session = await createPublicAcpSession({ kind: 'create', sessionId, cwd }, {
            transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture' } },
        }, {
            pluginId: 'acme.agent.fixture', agentId: 'fixture', signal: lifetime.signal, isCurrent: () => !lifetime.signal.aborted,
            systemTools: { resolve: async ({ toolId }) => ({
                toolId, launch: { kind: 'binary', executablePath: process.execPath, args: [script] },
            }) },
            interactions: { async request() { throw new Error('Unexpected interaction'); } },
            media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
            models: { bind: () => ({ dispose() {} }) },
            modes: { bind: () => ({ dispose() {} }) },
        });
        const { operations: runtime } = createNativeAgentSessionOperations({
            host: { logger, classifyRuntimeIssue() { throw new Error('The ACP Agent must stay alive'); } },
            session, expectedSessionId: sessionId,
            directFacets: {
                context: { session: { services: {} }, signal: lifetime.signal } as AgentSessionRuntimeContext,
                cwd, connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'] },
                cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
            },
        });
        const events: AgentSessionRuntimeEvent[] = [];
        runtime.subscribeRuntimeEvents(event => events.push(event));
        try {
            env.patch({ HAPPIER_ACP_PROMPT_LIVENESS_TIMEOUT_MS: '100' });
            await runtime.sendTurnPrompt('Unanswered act', { localId: 'first', turnId: 'first' });
            const wait = runtime.waitForTurnCompletion();
            void wait.catch(() => undefined);
            await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
                kind: 'input-custody-unknown', inputIds: ['first'],
            })));
            await expect(runtime.waitForTurnCompletion({ timeoutMs: 200 })).resolves.toBeUndefined();
            await expect(wait).resolves.toBeUndefined();
            expect(events).not.toContainEqual(expect.objectContaining({ kind: 'turn-start', turnId: 'first' }));
            await expect(runtime.sendTurnPrompt('Unanswered act', { localId: 'first', turnId: 'first' })).rejects.toThrow();

            env.patch({ HAPPIER_ACP_PROMPT_LIVENESS_TIMEOUT_MS: '5000' });
            await runtime.sendTurnPrompt('Next act', { localId: 'next', turnId: 'next' });
            await expect(runtime.waitForTurnCompletion({ timeoutMs: 1000 })).resolves.toBeUndefined();
            expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: 'next' }));
            expect(events).toContainEqual(expect.objectContaining({ kind: 'message-delta', text: 'Next answer' }));
            expect(events).not.toContainEqual(expect.objectContaining({ kind: 'runtime-ended' }));
        } finally {
            env.restore();
            await runtime.resetOrDisposeRuntime('runtime_recovery');
            lifetime.abort();
        }
    });
});
