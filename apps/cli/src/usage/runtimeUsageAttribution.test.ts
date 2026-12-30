import fastify from 'fastify';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { UsageEventIngestRequestSchema } from '@happier-dev/protocol';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentSessionRuntimeEventSchema } from '@happier-dev/protocol/runtime';
import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createSdkExecFixture, createEventsFixture, createPluginContextFixture,
    createSessionHooksFixture, createTerminalHostFixture,
} from '../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import { createClaudeAgentSdkTurnOperations } from '../../../../packages/plugins/claude/src/agent/runtime/remote/sdk/session';
import { createClaudeNativeSessionRuntimeFromOperations } from '../../../../packages/plugins/claude/src/agent/runtime/nativeRuntime';
import { createClaudeUnifiedTerminalTurnOperations } from '../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/turnOperations';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { CURSOR_PLUGIN } from '@happier-dev/plugins-cursor';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import {
    createExternalContributionFixtures, createLease, createNativeAgentRuntimeSessionPlanFixture,
    createNativeSessionClientTestPort, createSessionHostServiceOwners,
} from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createSessionClientUsageObservationPublisher } from '@/api/session/client/createSessionClientUsageObservationPublisher';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { createTempDir, removeTempDir, withTempDir } from '@/testkit/fs/tempDir';

afterEach(() => { vi.restoreAllMocks(); });

describe('runtime usage attribution producer → host → ingest', () => {
    it('sends Cursor Cloud usage for the finished computer turn after a later turn answers', async () => {
        const { manifest, activate } = CURSOR_PLUGIN;
        const plugin = await createPluginTestkit({ manifest, module: { activate } });
        onTestFinished(() => plugin.dispose());
        const agent = readAgentCatalogSnapshot({ agentId: 'cursor' }).agentDefinitionsById.get('cursor');
        const factory = plugin.registration('agents', 'cursor')?.factory;
        if (!agent || !factory) throw new Error('Missing registered Cursor Agent');
        const lease = { ...createLease(agent.id), pluginId: manifest.id };
        const runtime = await factory({ plugin: { id: manifest.id, version: manifest.version },
            agent: { id: agent.id }, signal: lease.retirementSignal });
        const descriptor = runtime.sessions?.resolveCloudSourceDescriptor?.({ kind: 'environment',
            selection: { savedEnvironmentId: 'saved-one' } });
        if (!descriptor) throw new Error('Missing Cursor Cloud placement');

        const app = fastify();
        const posted: Array<{ authorization: string | undefined; usage: unknown }> = [];
        app.post('/v2/usage-events', async request => {
            posted.push({ authorization: request.headers.authorization, usage: UsageEventIngestRequestSchema.parse(request.body) });
            return { ok: true };
        });
        const serverUrl = 'https://cursor-usage-home.test';
        const restoreAxios = installAxiosFastifyAdapter({ app, origin: serverUrl });
        onTestFinished(async () => { restoreAxios(); await app.close(); });
        const token = 'computer-session-owner';
        const sessionId = 'computer-cursor-session';
        const publisher = createSessionClientUsageObservationPublisher({
            token, transport: { serverId: 'cursor-usage-home', serverUrl,
                createSessionSocketTransport: () => { throw new Error('No socket in this fixture'); } },
            getSessionMetadata: () => ({ machineId: 'cursor-computer' }),
            emitUsageEvent: () => null,
        });

        const usageRequests: string[] = [];
        const firstRead = Promise.withResolvers<void>();
        const releaseFirstRead = Promise.withResolvers<void>();
        const vendorAgentId = 'bc-00000000-0000-0000-0000-000000000001';
        const agentPath = '/v1/agents/' + vendorAgentId;
        const encode = new TextEncoder();
        const unavailable = createUnavailablePluginServices();
        const http: typeof unavailable.http = {
            ...unavailable.http,
            async request(request) {
                const url = new URL(request.url);
                let body: unknown;
                let status = 200;
                if (url.pathname === '/v1/environments/saved-one') {
                    body = { id: 'saved-one', name: 'Named environment' };
                } else if (request.method === 'POST' && url.pathname === '/v1/agents') {
                    body = { agent: { id: vendorAgentId }, run: { id: 'run-one', agentId: vendorAgentId, status: 'CREATING' } };
                } else if (request.method === 'POST' && url.pathname === agentPath + '/runs') {
                    body = { run: { id: 'run-two', agentId: vendorAgentId, status: 'CREATING' } };
                } else if (url.pathname === agentPath + '/usage') {
                    const runId = url.searchParams.get('runId') ?? '';
                    usageRequests.push(runId);
                    if (runId === 'run-one') {
                        firstRead.resolve();
                        await releaseFirstRead.promise;
                        body = { runs: [{ id: runId, usage: {
                            inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 10,
                        } }] };
                    } else {
                        status = 503;
                        body = { error: { message: 'Usage is unavailable' } };
                    }
                } else throw new Error('Unexpected Cursor request ' + url.pathname);
                return { status, finalUrl: request.url, headers: {}, body: encode.encode(JSON.stringify(body)) };
            },
            async requestStream(request) {
                const path = new URL(request.url).pathname;
                const runId = path === agentPath + '/runs/run-one/stream' ? 'run-one' : 'run-two';
                expect(path).toBe(agentPath + '/runs/' + runId + '/stream');
                async function* chunks() {
                    yield encode.encode('event: result\ndata: ' + JSON.stringify({
                        runId, status: 'FINISHED', text: 'answer for ' + runId,
                    }) + '\n\n');
                }
                return { status: 200, finalUrl: request.url, headers: { 'content-type': 'text/event-stream' },
                    chunks: chunks(), async dispose() {} };
            },
        };
        const directory = '/tmp/computer-cursor-usage';
        const binding = buildPluginSessionBindingInput({
            credentials: { token, encryption: null }, directory, startedBy: 'terminal',
            backendTarget: { kind: 'backend', backendId: agent.id },
        });
        const { backend } = createExternalContributionFixtures(agent.id);
        const plan = await createNativeAgentRuntimeSessionPlanFixture({
            runtime, lease, agent, backend: { ...backend, pluginId: manifest.id, provenance: 'first_party', source: { kind: 'bundled' } },
            sessionInput: { ...binding, bootstrap: { ...binding.bootstrap, runtimeDescriptorV1: descriptor } },
            createSessionHostServiceOwners,
            createInvocationServices: async () => ({ ...unavailable, http,
                connectedAccounts: { ...unavailable.connectedAccounts, getBinding: async () => null,
                    materialize: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Basic fixture' } }) },
                logger: { ...unavailable.logger, warn() {} },
            }),
        });
        const started = await plan.config.createSessionRuntime({
            directory, metadata: { runtimeDescriptorV1: descriptor }, machineId: 'cursor-computer',
            session: createNativeSessionClientTestPort(sessionId, {
                publishUsageObservation: (input: Omit<Parameters<typeof publisher.publish>[0], 'sessionId'>) =>
                    publisher.publish({ sessionId, ...input }),
            }),
            transcriptSession: {}, messageBuffer: {}, mcpServers: {}, permissionHandler: {},
            getPermissionMode: () => 'default', setThinking() {}, memoryRecallGuidanceEnabled: false,
        } as never);
        const terminal: Array<{ kind: string; turnId: string | undefined }> = [];
        const unsubscribe = started.operations.subscribeRuntimeEvents(event => {
            if ('kind' in event && (event.kind === 'turn-complete' || event.kind === 'turn-failed')) {
                terminal.push({ kind: event.kind, turnId: event.turnId });
            }
        });
        let firstFinished = false;
        const firstDelivery = started.operations.sendTurnPrompt('first prompt', { localId: 'input-one', turnId: 'turn-one' })
            .then(() => { firstFinished = true; });
        try {
            await Promise.race([firstRead.promise, firstDelivery.then(() => {
                if (usageRequests.length === 0) throw new Error('The computer did not request Cursor run usage');
            })]);
            expect(usageRequests).toEqual(['run-one']);
            expect(posted).toHaveLength(0);
            const deliveryFinishedBeforeUsage = await vi.waitFor(() => expect(firstFinished).toBe(true))
                .then(() => true, () => false);
            if (!deliveryFinishedBeforeUsage) releaseFirstRead.resolve();
            await firstDelivery;
            await started.operations.sendTurnPrompt('second prompt', { localId: 'input-two', turnId: 'turn-two' });
            await vi.waitFor(() => expect(usageRequests).toEqual(['run-one', 'run-two']));
            expect(terminal).toEqual([
                { kind: 'turn-complete', turnId: 'turn-one' }, { kind: 'turn-complete', turnId: 'turn-two' },
            ]);
            if (deliveryFinishedBeforeUsage) expect(posted).toHaveLength(0);
            releaseFirstRead.resolve();
            await vi.waitFor(() => expect(posted).toMatchObject([{
                authorization: 'Bearer ' + token,
                usage: { sessionId, turnId: 'turn-one', machineId: 'cursor-computer', scope: 'turn_delta',
                    tokens: { input: 7, output: 3, total: 10 } },
            }]));
            expect(deliveryFinishedBeforeUsage, 'Turn delivery finished before the vendor usage response').toBe(true);
        } finally {
            releaseFirstRead.resolve();
            await firstDelivery.catch(() => undefined);
            unsubscribe();
            await started.operations.resetOrDisposeRuntime('session_closed');
        }
    });

    it('retains the terminal foreground turn without assigning its unbound sidechain to that turn', async () => {
        await withTempDir('terminal-usage-attribution-', async directory => {
            const transcriptPath = join(directory, 'native.jsonl');
            await writeFile(transcriptPath, '');
            // Canonical plugin fixture follows the real temporary file. Only OS
            // terminal launch and external host services are boundary fixtures.
            const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service,
                { transcriptFileFollowAllowedPaths: [transcriptPath] });
            const operations = createClaudeUnifiedTerminalTurnOperations({ ctx, directory,
                happierSessionId: 'terminal-usage-session', launchEnv: {}, permissionMode: 'default', hostPreference: 'zellij',
                knownProviderSession: { providerSessionId: 'native-session', transcriptPath } });
            const context = { session: { services: {
                activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) },
            } } } as unknown as AgentSessionRuntimeContext;
            const session = createClaudeNativeSessionRuntimeFromOperations(operations,
                { kind: 'create', sessionId: 'terminal-usage-session', cwd: directory }, context);
            const events: unknown[] = [];
            session.watch(event => { if (event.kind === 'usage-observed') events.push(AgentSessionRuntimeEventSchema.parse(event)); });
            try {
                await operations.startProviderSession();
                operations.beginProviderTurn('terminal-paid-turn');
                await appendFile(transcriptPath, JSON.stringify({ type: 'assistant', uuid: 'main-record', sessionId: 'native-session',
                    message: { id: 'main-request', model: 'claude-haiku-4-5', usage: { input_tokens: 10, output_tokens: 2 } } }) + '\n');
                await vi.waitFor(() => expect(events).toHaveLength(1));
                expect(events[0]).toMatchObject({ kind: 'usage-observed', turnId: 'terminal-paid-turn', scope: 'turn_delta' });
                await appendFile(transcriptPath, JSON.stringify({ type: 'assistant', uuid: 'sidechain-record', sessionId: 'native-session',
                    isSidechain: true, parent_tool_use_id: 'unbound-task',
                    message: { id: 'sidechain-request', model: 'claude-haiku-4-5', usage: { input_tokens: 5, output_tokens: 1 } } }) + '\n');
                await vi.waitFor(() => expect(events).toHaveLength(2));
                expect(events[1]).not.toHaveProperty('turnId');
            } finally { await session.dispose(); }
        });
    });
    it('keeps the actual Claude request turn and admitted Project on the strict ingest boundary', async () => {
        const exec = createSdkExecFixture();
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service,
            { exec: exec.service, sessionHooks: createSessionHooksFixture().service });
        const operations = createClaudeAgentSdkTurnOperations({ ctx, directory: '/private/repository', launchEnv: {},
            permissionMode: 'default', happierSessionId: 'usage-session', initialModelId: 'claude-haiku-4-5' });
        // SDK host services are the external boundary to the Agent leaf. All
        // turn, observation, event and HTTP publication logic beneath it is real.
        const context = { session: { services: {
            activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) },
        } } } as unknown as AgentSessionRuntimeContext;
        const session = createClaudeNativeSessionRuntimeFromOperations(operations,
            { kind: 'create', sessionId: 'usage-session', cwd: '/private/repository' }, context);
        const directory = await createTempDir('usage-attribution-');
        onTestFinished(() => removeTempDir(directory));
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
        const app = fastify();
        const posted: unknown[] = [];
        app.post('/v2/usage-events', async request => {
            posted.push(request.body);
            return { ok: true };
        });
        const restoreAxios = installAxiosFastifyAdapter({ app, origin: 'https://usage-attribution.test' });
        onTestFinished(async () => {
            restoreAxios();
            await app.close();
        });
        const publisher = createSessionClientUsageObservationPublisher({ token: 'token',
            transport: { serverId: 'home', serverUrl: 'https://usage-attribution.test',
                createSessionSocketTransport: () => { throw new Error('unused'); } },
            getSessionMetadata: () => ({ machineId: 'machine', projectId: 'accepted-project',
                workspaceId: 'accepted-checkout', path: '/private/repository' }),
            emitUsageEvent: () => null,
        });
        const bridge = createNativeAgentSessionOperations(session, 'usage-session', undefined, undefined, {
            provider: 'claude',
            resolveAccountingWitness: async nativeSessionId => ({
                nativeSessionId, storage,
                authority: { serverId: 'home', accountId: 'account', machineId: 'machine' },
                agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
            }),
            publish: input => publisher.publish({ sessionId: 'usage-session', ...input }),
        }, undefined, undefined, {
            context, cwd: '/private/repository', connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
            cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
        });
        const unsubscribe = bridge.subscribeRuntimeEvents(() => undefined);
        try {
            await bridge.sendTurnPrompt('say ready', { localId: 'input-paid-turn', turnId: 'host-paid-turn' });
            await exec.emit({ type: 'assistant', uuid: 'native-record', session_id: 'native-session',
                message: { id: 'native-inference', role: 'assistant', model: 'claude-haiku-4-5', content: [],
                    usage: { input_tokens: 10, output_tokens: 2 } } });
            await vi.waitFor(() => expect(posted).toHaveLength(1));
            const ingest = UsageEventIngestRequestSchema.parse(posted[0]);
            expect(ingest).toMatchObject({ sessionId: 'usage-session', turnId: 'host-paid-turn',
                projectKey: 'accepted-project', workspaceId: 'accepted-checkout', machineId: 'machine',
                scope: 'turn_delta', tokens: { input: 10, output: 2, cacheRead: null, cacheWrite: null, total: null } });
            expect(JSON.stringify(posted)).not.toContain('/private/repository');
        } finally { unsubscribe(); await bridge.resetOrDisposeRuntime('runtime_recovery'); }
    });
});
