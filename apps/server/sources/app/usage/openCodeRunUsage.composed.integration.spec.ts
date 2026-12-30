import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AgentExecutionRunConversationEventV1, AgentExecutionRunRuntimeContextV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentExternalSessionsManagedEndpointRead, AgentExternalSessionsReadAccountingRequest } from '@happier-dev/plugin-sdk/sessions/external';
import { USAGE_NATIVE_EVENT_INGEST_BATCH_PATH, UsageAnalyticsQueryRequestSchema, UsageEventHttpIngestRequestSchema,
    UsageNativeEventIngestBatchRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createNativeAgentExecutionRunHostRuntime } from '../../../../cli/src/agent/runtime/bridges/executionRun/nativeAgentExecutionRun';
import { ExecutionBudgetRegistry } from '../../../../cli/src/daemon/executionBudget/ExecutionBudgetRegistry';
import { readOrCreateDeviceLocalSecretStorage } from '../../../../cli/src/daemon/deviceLocalSecretStorage';
import { createNativeUsageCaptureStore } from '../../../../cli/src/usage/collector/nativeUsageCaptureState';
import { createNativeUsageCollector } from '../../../../cli/src/usage/collector/nativeUsageCollector';
import { createUsageObservationPublisher } from '../../../../cli/src/usage/createUsageObservationPublisher';
import { createContextFixture } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/assembly.managedServices.testkit';
import { createOpenCodeExecutionRunConversation } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/executionRunRuntime';
import type { OpenCodeServerClient } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/openCodeServerClient';
import { createOpenCodeServerRuntime } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/runtime';
import { createOpenCodeExternalSessionsContribution } from '../../../../../packages/plugins/opencode/src/agent/surfaces/sessions/external/contribution';
import { finishUsageCountDiscovery, querySettledUsage } from './counted/usageCount.testkit';
import { ingestNativeUsageEvents, ingestUsageEvent } from './ingestUsageEvent';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-opencode-run-usage-', initAuth: false });
    await finishUsageCountDiscovery();
}, 120_000);
afterAll(async () => { await harness.close(); });

it('counts OpenCode native history when a direct Run has no accounting witness', async () => {
    const account = await db.account.create({ data: { publicKey: 'opencode-run-usage' } });
    const machine = await db.machine.create({ data: { accountId: account.id, id: 'opencode-run-machine', metadata: '{}' } });
    const directory = await mkdtemp(join(tmpdir(), 'happier-opencode-run-usage-'));
    const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(directory, 'device.key') });
    const nativeSession = 'run-conversation';
    const tokens = { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 }, total: 12 };

    // One OpenCode server: the Run talks to it, and the history reader reads it later.
    let messages: { info: Record<string, unknown>; parts: unknown[] }[] = [];
    const client = {
        sessionCreate: async () => ({ id: nativeSession }),
        sessionUpdatePermissions: async () => undefined,
        sessionSetAgent: async () => undefined, sessionSetInstructions: async () => undefined, sessionSetModel: async () => undefined,
        sessionReadSelection: async () => ({ agent: null, model: null }),
        agentsList: async () => [], sessionReadAgent: async () => null,
        sessionPromptAsync: async input => {
            const id = 'msg_00000000000100000000000000';
            messages = [{ info: { id, role: 'user', sessionID: nativeSession, time: { created: Date.now() } },
                parts: input.parts ? [...input.parts] : [{ type: 'text', text: input.text }] }];
            return undefined;
        },
        sessionAbort: async () => undefined, sessionStatus: async () => ({ type: 'idle' }),
        sessionChildInventory: async () => null, sessionTodo: async () => [],
        sessionMessages: async () => messages,
        permissionList: async () => [], questionList: async () => [], providersList: async () => [],
        subscribeGlobalEvents: async ({ signal }) => new Promise<void>(resolve =>
            signal.addEventListener('abort', () => resolve(), { once: true })),
    } satisfies Partial<OpenCodeServerClient>;
    const managedEndpointRead: AgentExternalSessionsManagedEndpointRead = async ({ pathAndQuery }) => {
        const path = new URL(pathAndQuery, 'http://test').pathname;
        const response = path === '/api/info' ? new Response('Not Found', { status: 404 })
            : new Response(JSON.stringify(path === '/global/health' ? { healthy: true, version: '1.2.20' }
                : path === '/experimental/session' || path === '/session' ? [{ id: nativeSession, time: { created: 1, updated: 100 } }]
                    : path === `/session/${nativeSession}/message` ? messages : []), { headers: { 'content-type': 'application/json' } });
        return { ok: response.ok, status: response.status, statusText: response.statusText,
            headers: Object.fromEntries(response.headers.entries()), body: response.body };
    };

    // The HTTP transport is the boundary: both ways use the real publisher and the Home's real ingest.
    const posted: unknown[] = [];
    const publisher = createUsageObservationPublisher({ token: 'token', apiServerUrl: 'https://home.test', emitUsageEvent: () => null,
        async postJson({ path, body }) {
            if (path !== USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) {
                posted.push(body);
                const { subject: _accountRuntime, ...event } = UsageEventHttpIngestRequestSchema.parse(body);
                return { ok: true, data: (await ingestUsageEvent(account.id, event)).body };
            }
            const batch = UsageNativeEventIngestBatchRequestSchema.parse(JSON.parse(JSON.stringify(body)));
            return { ok: true, data: await ingestNativeUsageEvents(account.id, batch.events, () => false, batch.sourceCoverage) };
        } });

    const runId = 'opencode-direct-run';
    const operations = createOpenCodeServerRuntime({
        ctx: createContextFixture({ systemToolResolveError: new Error('Provider launch is outside the test') }), directory, executionRunId: runId, permissionMode: 'read-only', client: client as unknown as OpenCodeServerClient,
        mcpRegistration: Promise.resolve({ requiredHappier: { status: 'ready' }, registeredServers: [] }),
        mcpProjection: { registrations: [], requiredHappierServerName: null, requiredHappierConfigurationPresent: false },
    });
    const reported: Extract<AgentExecutionRunConversationEventV1, { kind: 'usage-observed' }>[] = [];
    const lease = { pluginId: 'happier.agent.opencode', pluginVersion: '1.0.0', agentId: 'opencode', localAgentId: 'opencode',
        occurrenceId: 'opencode-run-occurrence', isCurrent: () => true };
    const host = createNativeAgentExecutionRunHostRuntime({
        runtime: { sessions: { open: async () => { throw new Error('A direct Run opens no Session'); } } }, lease,
        async openRun() {
            await operations.openSession({ kind: 'create' });
            const conversation = createOpenCodeExecutionRunConversation({ operations, executionRunId: runId,
                disposeOperations: () => operations.resetOrDisposeRuntime() });
            conversation.watch(event => { if (event.kind === 'usage-observed') reported.push(event); });
            return conversation;
        },
        retainedSessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
        options: { cwd: directory, runId, scope: 'detached', backendId: 'opencode', permissionMode: 'read_only',
            start: { intent: 'agent', runClass: 'bounded', retentionPolicy: 'ephemeral',
                finiteAccountUsage: { publish: publisher.publishAccountRuntime } } },
        // Only the Run's host services are a fixture; the OpenCode runtime above does not use them.
        createExecutionRunContext: async ({ signal }) => ({ context: { scope: { kind: 'execution_run', executionRunId: runId },
            executionRun: { id: runId, services: {} }, services: {}, protocols: {}, signal } as unknown as AgentExecutionRunRuntimeContextV1,
        async dispose() {} }),
    });
    const contribution = createOpenCodeExternalSessionsContribution({ env: {} });
    const source = { kind: 'opencodeServer', baseUrl: 'http://127.0.0.1:4096' };
    const descriptor = { agent: { pluginId: 'happier.agent.opencode', localId: 'opencode' }, source, root: 'opencode-data',
        sourceKey: 'opencode-data', supported: true };
    const collector = createNativeUsageCollector({
        authority: { serverId: 'home', accountId: account.id, machineId: machine.id }, storage,
        store: createNativeUsageCaptureStore({ authority: { serverId: 'home', accountId: account.id, machineId: machine.id }, storage,
            path: join(directory, 'capture.sealed') }),
        budgetRegistry: new ExecutionBudgetRegistry(), discoverSources: async () => [descriptor], resolveRoot: async () => descriptor,
        readAccounting: async (capture, signal) => await contribution.readAccounting!({ source: capture.source, cursor: capture.cursor, signal,
            managedEndpointRead, deadlineAtMs: Date.now() + 30_000, maxSerializedBytes: 100_000 } as AgentExternalSessionsReadAccountingRequest),
        subscribeSource: async () => ({ dispose() {} }), publishNativeBatch: publisher.publishNativeBatch,
        deleteHistory: async () => ({ success: true, deletedEventCount: 0 }),
    });
    const total = async () => (await querySettledUsage(account.id, UsageAnalyticsQueryRequestSchema.parse({}))).totals.tokens.total ?? 0;
    try {
        await host.provisionRuntime({ initialPrompt: 'say ready' });
        const now = Date.now();
        messages = [...messages, { info: { id: 'run-answer', role: 'assistant', sessionID: nativeSession, parentID: messages[0]!.info.id,
            finish: 'stop', modelID: 'test-model', time: { created: now + 1, completed: now + 2 }, tokens },
        parts: [{ type: 'text', text: 'ready' }] }];
        await operations.handleProviderEvent({ type: 'session.idle', properties: { sessionID: nativeSession } });
        await host.waitForTurnCompletion?.();
        // The Run knows its use, under the names OpenCode's own history has for it.
        expect(reported.at(-1)).toMatchObject({ tokens: { total: 12 },
            accounting: { nativeSessionId: nativeSession, inferenceId: 'run-answer' } });

        const [capture] = await collector.discover();
        await collector.setConsent(capture!.sourceId, true);
        await collector.flushPending();
        expect(await total()).toBe(12);
        // Without an accounting witness, a replayable reply is counted only by its native history.
        expect(posted).toEqual([]);
    } finally {
        await host.dispose();
        await collector.dispose();
        await rm(directory, { recursive: true, force: true });
    }
});
