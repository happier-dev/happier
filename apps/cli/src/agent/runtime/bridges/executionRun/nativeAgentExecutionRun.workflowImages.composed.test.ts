import { createServer, type Socket } from 'node:net';
import { createAcpAgentRuntime, type AgentConversationOpener, type AgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { expect, it, vi } from 'vitest';
import { createClaudeAgentRuntime } from '../../../../../../../packages/plugins/claude/src/agent/runtime/nativeRuntime';
import { createDetachedClaudeExec, createEventsFixture, createPluginContextFixture, createSdkExecFixture, createTerminalHostFixture } from '../../../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import { withCodexNativeAttachFixture } from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/runtime.nativeAttach.test-support.js';
import { createCodexAgentRuntime } from '../../../../../../../packages/plugins/codex/src/agent/runtime/engine.js';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createNativeAgentExecutionRunContextLeaseFactory, createNativeAgentExecutionRunHostRuntime } from './nativeAgentExecutionRun';

// Isolate only the OS-user startup lock of the Codex client.
vi.mock('node:os', async importOriginal => {
    const actual = await importOriginal<typeof import('node:os')>();
    return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: process.env.TMPDIR || actual.userInfo().homedir }) };
});

const PIXELS = 'iVBORw0KGgo=';
const signal = new AbortController().signal;

type AgentUnderTest = Readonly<{
    agentId: string;
    cwd: string;
    runtime: AgentRuntime;
    services: Partial<PluginServices>;
    env?: Readonly<Record<string, string>>;
    /** What the native process was sent for the turn. */
    readNativeTurn(): string;
}>;

async function withClaude(run: (agent: AgentUnderTest) => Promise<void>) {
    await withTempDir('happier-workflow-image-claude-', async cwd => {
        const sdk = createSdkExecFixture();
        const exec = createDetachedClaudeExec(sdk, async value => {
            if (!value || typeof value !== 'object' || Reflect.get(value, 'type') !== 'user') return;
            await sdk.emit({ type: 'result', uuid: 'judge-result', subtype: 'success', is_error: false, session_id: 'judge', result: 'better' });
        });
        const { logger, settings, storage } = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service);
        const runtime = createClaudeAgentRuntime({ plugin: { id: 'happier.agent.claude', version: '0.0.0' }, agent: { id: 'claude' }, signal });
        await run({ agentId: 'claude', cwd, runtime, services: { exec, logger, settings, storage }, readNativeTurn: () => JSON.stringify(sdk.written) });
    });
}

async function withCodex(run: (agent: AgentUnderTest) => Promise<void>) {
    await withCodexNativeAttachFixture(async ({ exec, launchEnvironment, directory, requests }) => {
        const runtime = await createCodexAgentRuntime({ plugin: { id: 'happier.agent.codex', version: '0.0.0' }, agent: { id: 'codex' }, signal });
        await run({ agentId: 'codex', cwd: directory, runtime, env: launchEnvironment.values,
            services: { exec, logger: { debug() {}, info() {}, warn() {}, error() {} } },
            readNativeTurn: () => JSON.stringify(requests.filter(request => request.method === 'turn/start')) });
    });
}

/** Every Agent on the host's ACP runtime opens its Run this way. */
async function withAcp(acceptsImages: boolean, run: (agent: AgentUnderTest) => Promise<void>) {
    await withTempDir('happier-workflow-image-acp-', async cwd => {
        const prompts: unknown[] = [];
        const sockets = new Set<Socket>();
        const server = createServer(socket => {
            sockets.add(socket);
            socket.once('close', () => sockets.delete(socket));
            let buffer = '';
            socket.setEncoding('utf8');
            socket.on('data', chunk => {
                buffer += chunk;
                const lines = buffer.split('\n');
                buffer = lines.pop() ?? '';
                for (const line of lines) {
                    if (!line.trim()) continue;
                    const request = JSON.parse(line) as { id?: string | number; method?: string; params?: unknown };
                    if (request.id === undefined) continue;
                    if (request.method === 'session/prompt') prompts.push(request.params);
                    socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result: request.method === 'initialize'
                        ? { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: acceptsImages } }, authMethods: [] }
                        : request.method === 'session/new' ? { sessionId: 'native-run' } : { stopReason: 'end_turn' } })}\n`);
                }
            });
        });
        await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected TCP address');
        const runtime = createAcpAgentRuntime({ transport: { kind: 'tcp', host: '127.0.0.1', port: address.port } });
        try {
            await run({ agentId: 'acp', cwd, runtime, services: {}, readNativeTurn: () => JSON.stringify(prompts) });
        } finally {
            for (const socket of sockets) socket.destroy();
            await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
    });
}

/** Deliver one Workflow step with a captured image to a background Run of the Agent, then read what it did. */
async function deliverCapturedImage(agent: AgentUnderTest, settled: (turn: Readonly<{
    delivery: ReturnType<ReturnType<typeof createNativeAgentExecutionRunHostRuntime>['deliverInput']>;
    consumed: readonly number[];
}>) => Promise<void>) {
    const runId = `workflow-image-${agent.agentId}`;
    const pluginId = `happier.agent.${agent.agentId}`;
    const lease = { pluginId, pluginVersion: '0.0.0', agentId: `${pluginId}/${agent.agentId}`,
        localAgentId: agent.agentId, occurrenceId: runId, isCurrent: () => true };
    const consumed: number[] = [];
    const start = { intent: 'delegate', runClass: 'bounded', retentionPolicy: 'ephemeral', ioMode: 'request_response',
        readWorkflowInputImages: () => async () => [{ id: 'frame', url: `data:image/png;base64,${PIXELS}`, mimeType: 'image/png' }],
        recordWorkflowImageConsumption: (_localInputId: string, count: number) => { consumed.push(count); } } as const;
    const createExecutionRunContext = createNativeAgentExecutionRunContextLeaseFactory({ lease, runId, start, permissionMode: 'read-only',
        controllerOccurrenceId: 'controller', callId: 'call', sidechainId: 'sidechain', runtimeRegistry: null,
        directory: agent.cwd, machineId: 'machine', accountSettings: null });
    const host = createNativeAgentExecutionRunHostRuntime({
        runtime: agent.runtime, openRun: (agent.runtime.sessions?.open as AgentConversationOpener | undefined), lease, supportsResume: false,
        services: Promise.resolve(Object.assign({}, createUnavailablePluginServices(), agent.services)),
        options: { cwd: agent.cwd, runId, scope: 'detached', backendId: lease.agentId, permissionMode: 'read-only', start,
            ...(agent.env ? { isolation: { env: { ...agent.env } } } : {}) },
        createExecutionRunContext, resolveStructuredInputForDispatch: createExecutionRunContext.resolveStructuredInputForDispatch,
    });
    try {
        const { runtimeId } = await host.provisionRuntime();
        const delivery = host.deliverInput(runtimeId, { text: 'Compare', structuredInput: { v: 1, workflowImageInputCount: 1 } }, { localId: 'judge-input' });
        await settled({ delivery, consumed });
    } finally { await host.dispose(); }
}

it.each([
    ['Claude', withClaude],
    ['Codex', withCodex],
    ['an ACP Agent', (run: (agent: AgentUnderTest) => Promise<void>) => withAcp(true, run)],
] as const)('shows a Workflow step’s captured image to a background Run of %s', async (_name, withAgent) => {
    await withAgent(async agent => {
        await deliverCapturedImage(agent, async ({ delivery, consumed }) => {
            await expect(delivery).resolves.toMatchObject({ status: 'admitted' });
            await vi.waitFor(() => expect(agent.readNativeTurn()).toContain(PIXELS));
            expect(consumed).toEqual([1]);
        });
    });
});

it('refuses the image with its reason before an ACP Agent without image support gets a prompt', async () => {
    await withAcp(false, async agent => {
        await deliverCapturedImage(agent, async ({ delivery, consumed }) => {
            await expect(delivery).rejects.toMatchObject({ code: 'browser_media_unavailable',
                message: 'The selected model does not accept image attachments.' });
            expect(agent.readNativeTurn()).toBe('[]');
            expect(consumed).toEqual([]);
        });
    });
});
