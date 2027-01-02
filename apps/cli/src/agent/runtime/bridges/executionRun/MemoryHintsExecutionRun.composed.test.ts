import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import type { AgentExecutionRunConversationEventV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import {
  LegacyHostSessionSystemRecordUpsertRequestSchema,
  LegacyHostSessionSystemRecordUpsertResponseSchema,
} from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import { runLlmTaskTextPrompt } from '@/agent/executionRuns/tasks/textPromptWithRunnerConfig';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { runMemoryHintsExecutionRun } from '@/daemon/memory/hints/runMemoryHintsExecutionRun';
import { openSummaryShardIndexDb } from '@/daemon/memory/summaryShardIndexDb';
import { syncMemoryHintsForSessionsOnce } from '@/daemon/memory/syncMemoryHintsForSessionsOnce';
import { registerCapabilitiesHandlers } from '@/rpc/handlers/capabilities';
import { registerExecutionRunRpcHandlers } from '@/rpc/handlers/executionRuns/registerExecutionRunRpcHandlers';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { commitMemorySystemRecords } from '@/session/systemRecords/memory/commitMemorySystemRecords';
import { MEMORY_SYSTEM_RECORD_KINDS } from '@/session/systemRecords/memory/memorySystemRecords';

import type { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';

// Model the installed publication filesystem without bypassing the catalog policy.
const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () => (
  import('@/plugins/projection/registry/builtIn/locators.testkit')
));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return createBundledPluginPublicationFsFixture(actual);
});

it('saves a backed-off Memory synopsis through detached Machine Start while the source Session stays asleep', async () => {
  const savedRecords = new Map<string, unknown>();
  await withAdmittedSessionRun({
    advertiseStoredContentCompatibility: true,
    machineRunAgentIsolation: requester => ({
      requesterIdentity: { kind: 'isolated', requester, separationRequired: false },
      read: () => undefined,
    }),
    registerHomeRoutes(home, { token }) {
      home.put<{ Params: { sessionId: string } }>('/v2/sessions/:sessionId/system-records', async request => {
        expect(request.headers.authorization).toBe(`Bearer ${token}`);
        const body = LegacyHostSessionSystemRecordUpsertRequestSchema.parse(request.body);
        const time = new Date(9_000).toISOString();
        const response = LegacyHostSessionSystemRecordUpsertResponseSchema.parse({
          record: { ...body, id: body.localId, sessionId: request.params.sessionId, createdAt: time, updatedAt: time },
        });
        savedRecords.set(body.kind, response.record);
        return response;
      });
    },
    run: async fixture => {
      const { serverId, accountId, machineId, installationId } = fixture.requesterWorkAttributionV1;
      const sourceSessionId = fixture.session.sessionId;
      const agentTargetKey = readBackendTargetKeyV2({ kind: 'agent', identity: fixture.agentIdentity });
      if (!agentTargetKey) throw new Error('Missing fixture Agent target');
      const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain' });
      const { credentials } = fixture;
      registerCapabilitiesHandlers(rpc);
      let manager: ExecutionRunHostBridge | undefined;
      const registration = registerExecutionRunRpcHandlers(rpc, {
        sessionId: null, cwd: fixture.directory, machineId, serverId, runtimeAccountId: accountId,
        serverUrl: fixture.serverHttpBaseUrl, parentProvider: 'daemon.executionRuns',
        readPromptCredentials: async () => credentials, sendAcp: async () => undefined,
        onManagerCreated: created => { manager = created; },
      });
      const startRequests: unknown[] = [];
      const startResults: unknown[] = [];
      const waitResults: unknown[] = [];
      const launcherFailures: unknown[] = [];
      const commitFailures: unknown[] = [];
      const executor = createCliActionExecutorFromCredentials({
        credentials, machineId, serverId, serverApiUrl: fixture.serverHttpBaseUrl,
        machineActionDirectTargetTransport: {
          machineId,
          async invoke(method, request, options) {
            // Model the accepted Machine ingress supplied by Home on the real transport.
            const result = await rpc.invokeLocal(method, request, {
              ...options,
              rpcContext: {
                ...options?.rpcContext,
                callerAuthority: 'account_automation',
                machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId,
                  machineId, installationId, role: 'manage', encryptionMode: 'plain' },
                verifyMachineAdmissionCurrent: async () => true,
              },
            });
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_START) {
              startResults.push(result);
              startRequests.push(request);
            }
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_WAIT) waitResults.push(result);
            return result;
          },
        },
      });
      const summary = 'Quasar handoff is ready for review.';
      const synopsis = { v: 1, seqTo: 1, updatedAtMs: 9_000, synopsis: summary };
      const output = JSON.stringify({
        shard: { v: 1, seqFrom: 1, seqTo: 1, createdAtFromMs: 9_000, createdAtToMs: 9_000,
          summary, keywords: [], entities: [], decisions: [] },
        synopsis,
      });
      fixture.nativeDetachedOpen.mockImplementation(async () => {
        let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
        return {
          watch(listener) { publish = listener; return { dispose() {} }; },
          async send(request) {
            const { turnId } = request.delivery;
            publish?.({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
            publish?.({ kind: 'turn-start', turnId, startedBy: 'host' });
            publish?.({ kind: 'message-delta', turnId, channel: 'assistant', text: output });
            publish?.({ kind: 'turn-complete', turnId });
            return { status: 'admitted' };
          },
          async cancel(request) { return { status: 'requested', turnId: request.turnId }; },
          async dispose() {},
        };
      });
      const tier1 = openSummaryShardIndexDb({ dbPath: join(fixture.directory, 'hint-backoff.sqlite') });
      try {
        let nowMs = 10_000;
        const deferred: number[] = [];
        tier1.markHintRunFailure({ sessionId: sourceSessionId, nowMs: 9_000, backoffBaseMs: 4_000, backoffMaxMs: 16_000 });
        const sync = () => syncMemoryHintsForSessionsOnce({
          sessionIds: [sourceSessionId], tier1, now: () => nowMs, onDeferred: atMs => deferred.push(atMs),
          settings: { enabled: true, indexMode: 'hints', backfillPolicy: 'all_history',
            hints: { enabled: true, updateMode: 'continuous', idleDelayMs: 0, windowSizeMessages: 40,
              maxShardChars: 12_000, maxSummaryChars: 500, maxKeywords: 5, maxEntities: 5, maxDecisions: 5,
              maxRunsPerHour: 999, maxShardsPerSession: 250, failureBackoffBaseMs: 4_000, failureBackoffMaxMs: 16_000 } },
          fetchRecentIndexableItems: async sessionId => ({ sessionEncryptionMode: 'plain', items: [{
            sessionId, id: '1', seq: 1, createdAtMs: 9_000, role: 'user', kind: 'user_message',
            text: 'quasar handoff', textChars: 14,
          }] }),
          runSummarizer: (prompt, sessionId, signal) => runMemoryHintsExecutionRun({
            credentials, machineId, sessionId, prompt, signal, sessionAgentTargetKey: null,
            choice: { v: 1, permissionMode: 'read_only',
              modelSelection: { agentTargetKey, providerConnectionId: null, modelId: 'default' } },
            runTextPrompt: request => runLlmTaskTextPrompt({
              ...request,
              executeStart: (input, context) => executor.execute('execution.run.start', input, context),
            }),
          }).catch((error: unknown) => {
            launcherFailures.push(error);
            throw error;
          }),
          commitArtifacts: ({ sessionId, shardPayload, synopsisPayload }, signal) =>
            commitMemorySystemRecords({
              credentials, sessionId, mode: 'plain', shard: { sessionId, payload: shardPayload },
              synopsis: synopsisPayload ? { sessionId, payload: synopsisPayload } : null, signal,
            }).catch((error: unknown) => {
              commitFailures.push(error);
              throw error;
            }),
        });
        await sync();
        expect(deferred).toEqual([13_000]);
        expect(startResults).toEqual([]);
        expect(savedRecords.size).toBe(0);

        nowMs = deferred[0]!;
        await sync();
        expect(startResults, `Launcher failures: ${launcherFailures.map(String).join(', ')}`)
          .toEqual([expect.objectContaining({ runId: expect.any(String) })]);
        expect(startRequests).toEqual([expect.objectContaining({ intent: 'memory_hints' })]);
        expect(waitResults, `Launcher failures: ${launcherFailures.map(String).join(', ')}`)
          .toEqual([expect.objectContaining({
            ok: true, status: 'succeeded', result: expect.objectContaining({ latestToolResult: expect.stringContaining(summary) }),
          })]);
        expect(launcherFailures).toEqual([]);
        expect(commitFailures.map(String)).toEqual([]);
        expect(savedRecords.get(MEMORY_SYSTEM_RECORD_KINDS.summaryShard)).toMatchObject({
          sessionId: sourceSessionId, content: { t: 'plain', v: expect.objectContaining({ seqFrom: 1, seqTo: 1, summary }) },
        });
        expect(savedRecords.get(MEMORY_SYSTEM_RECORD_KINDS.synopsis)).toMatchObject({
          sessionId: sourceSessionId, content: { t: 'plain', v: expect.objectContaining({ seqTo: 1, synopsis: summary }) },
        });
        expect(fixture.nativeDetachedOpen).toHaveBeenCalledOnce();
        expect(fixture.nativeOpen).not.toHaveBeenCalled();
      } finally {
        tier1.close();
        try { await manager?.dispose(); }
        finally { registration.dispose(); }
      }
    },
  });
});
