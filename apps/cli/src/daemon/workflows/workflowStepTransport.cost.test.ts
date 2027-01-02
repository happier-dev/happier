import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { publishServerHttpRuntimeOrigin } from '@/api/client/serverHttpBaseUrl';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { FeaturesResponseSchema, type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol';
import { observeWorkflowInvocationRecoveryEvidence } from './invocationRecoveryObserver';
import { createWorkflowRunSessionStartupScope, deriveWorkflowSessionCreationTag } from './workflowSessionStartup';
import { runAdmittedObservedWorkflowSessionStartup } from './workflowSessionStartup.testkit';
import * as persistence from '@/persistence';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { normalizeSpawnSessionNonceResolution } from '@happier-dev/protocol/sessions/spawnSessionNonce';

vi.mock('@/api/session/sockets', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/session/sockets')>();
  const { createApiSessionSocketStub } = await import('@/testkit/backends/apiSessionSocketHarness');
  const { createSocketTransportAdapter } = await import('@happier-dev/sync-client');
  return {
    ...actual,
    createSessionScopedSocketConnection: () => {
      const socket = createApiSessionSocketStub();
      return { socket, transport: createSocketTransportAdapter(socket) };
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetInMemoryAccountSettingsContextForTests();
  resetActiveAccountSettingsSnapshotForTests();
});

describe('W10-A CLI workflow startup & session transport cost contracts', () => {
  it('observeWorkflowInvocationRecoveryEvidence reuses authorized session target (1 GET /v2/sessions/:id) and overlaps independent machine RPCs', async () => {
    const credentials = { token: 'header.eyJzdWIiOiJhY2MtMSJ9.sig', encryption: null };
    const sessionId = 'c123456789012345678901234';
    const machineId = 'machine-1';
    const localInputId = 'local-input-1';
    const releaseHome = publishServerHttpRuntimeOrigin('http://127.0.0.1:43199', 'https');

    let sessionGetCalls = 0;
    vi.spyOn(axios, 'get').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === `/v2/sessions/${sessionId}`) {
        sessionGetCalls += 1;
        return {
          status: 200,
          data: {
            session: createSessionRecordFixture({
              id: sessionId,
              encryptionMode: 'plain',
              active: true,
              metadata: JSON.stringify({
                path: '/repo',
                host: 'fixture',
                machineId,
                flavor: 'claude',
              }),
            }),
          },
        };
      }
      if (path.endsWith('/reply')) {
        return { status: 200, data: { v: 1, status: 'none' } };
      }
      if (path.endsWith(`/messages/by-local-id/${localInputId}`)) {
        return { status: 200, data: { message: {
          id: 'input', localId: localInputId, seq: 7, createdAt: 7, updatedAt: 7,
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Work' } } },
        } } };
      }
      if (path.endsWith('/turns')) {
        return { status: 200, data: { v: 1, sessionId, updatedAt: 12, turns: [{
          turnId: 'turn', status: 'completed', startedAt: 7, updatedAt: 12, terminalAt: 12,
          transcriptAnchors: { startUserMessageSeq: 7, userMessageSeqs: [7],
            startSeqInclusive: 7, endSeqInclusive: 12, finalAssistantMessageSeq: null },
        }] } };
      }
      if (path.endsWith('/messages')) {
        return { status: 200, data: { hasMore: false, messages: [] } };
      }
      if (path.endsWith('/pending')) {
        return { status: 200, data: { pending: [], version: 0 } };
      }
      if (path === '/v1/account/encryption/currentness') {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      }
      throw new Error(`Unexpected Home boundary: ${path}`);
    });

    let activeRpcCount = 0;
    let maxConcurrentRpcCount = 0;
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });

    const overlapTransport = async () => {
      activeRpcCount += 1;
      if (activeRpcCount > maxConcurrentRpcCount) maxConcurrentRpcCount = activeRpcCount;
      // Release once both RPCs are in flight concurrently, or after a short tick if sequential.
      if (activeRpcCount >= 2) releaseGate();
      await Promise.race([gate, new Promise((resolve) => setTimeout(resolve, 40))]);
      activeRpcCount -= 1;
    };

    vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async (params) => {
      await overlapTransport();
      if (params.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
        return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
          protocolVersion: 1,
          projection: {
            v: 2,
            generation: 1,
            agentsById: {
              claude: {
                id: 'claude',
                capabilities: { sessions: { open: ['resume'], delivery: ['newTurn'], cancel: true } },
              },
            },
          },
        });
      }
      return {};
    });

    const progress: WorkflowProgressEnvelopeV1 = {
      kind: 'happier.workflow-progress.v1',
      blockKind: 'step',
      invocationPath: { blockId: 'step-1', scope: [] },
      attempt: '0',
      logicalInvocationRecordId: 'inv-1',
      workspace: {
        descriptor: {
          machineId,
          directory: '/repo',
          checkoutRootPath: '/repo',
        },
      },
      execution: {
        kind: 'session',
        sessionId,
        localInputId,
      },
    };

    try {
      const evidence = await observeWorkflowInvocationRecoveryEvidence({
        runId: 'wf-run-1',
        credentials,
        machineId,
        progress,
        inspectContinuation: async (targetMachineId, request) => {
          expect(targetMachineId).toBe(machineId);
          expect(request).toEqual({ sessionId, selection: { v: 1, agentId: 'claude' } });
          await overlapTransport();
          return { status: 'answered', inspection: { type: 'available', protocolVersion: 1, sameSessionTransition: true } };
        },
        getRun: async () => {
          throw new Error('session observation should not call getRun');
        },
      });
      expect(evidence.canReattach).toBe(true);
      expect(evidence.canContinueConversation).toBe(true);
      // Before fix: 2 GET /v2/sessions/:id calls + sequential machine RPCs (maxConcurrent === 1).
      expect(sessionGetCalls).toBe(1);
      expect(maxConcurrentRpcCount).toBe(2);
    } finally {
      releaseHome();
    }
  });

  it('workflowSessionStartup deduplicates concurrent in-flight /v1/features fetches across parallel session spawns', async () => {
    const credentials = {
      token: `header.${Buffer.from(JSON.stringify({ sub: 'acc-1' })).toString('base64url')}.sig`,
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32) },
    };
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);

    let featuresFetchCalls = 0;
    let releaseFeatures!: () => void;
    const featuresGate = new Promise<void>((resolve) => {
      releaseFeatures = resolve;
    });
    const readyFeatures = FeaturesResponseSchema.parse({
      features: {},
      capabilities: { serverIdentity: { serverIdentityId: 'server-identity-1' } },
    });

    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url);
      if (url.pathname === '/v1/features/authenticated' || url.pathname === '/v1/features') {
        featuresFetchCalls += 1;
        await featuresGate;
        return new Response(JSON.stringify(readyFeatures), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200 });
    }));

    const startupScope = createWorkflowRunSessionStartupScope();
    const operations = createHostActionOperationRuntime({
      machineId: 'machine-1',
      resolveAccountId: async () => 'acc-1',
    });
    const machineAdmissionTransport = async () => ({ status: 'accepted' as const, localId: 'unused' });

    const controllers = Array.from({ length: 4 }, () => new AbortController());
    const startups = runWithServerHttpBaseUrl('http://127.0.0.1:43198', () =>
      controllers.map((controller, idx) =>
        runAdmittedObservedWorkflowSessionStartup({
          creationKey: `workflow:par:${idx}`,
          runStartupScope: startupScope,
          request: {
            credentials,
            serverId: 'server-1',
            machineId: 'machine-1',
            directory: process.cwd(),
            spawnNonce: `workflow:par:${idx}`,
            sessionCreationTag: deriveWorkflowSessionCreationTag('server-1', 'run-parallel-1', `workflow:par:${idx}`),
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
            machineAdmissionTransport,
          },
        }, {
          serverId: 'server-1',
          machineId: 'machine-1',
          observeExecution: operations.observeExecution,
          rpcContext: {},
          transport: () => ({
            spawn: async () => {
              controller.abort();
              throw new Error('aborted_after_features');
            },
            resolveSpawnSessionByNonce: async () => normalizeSpawnSessionNonceResolution(null),
          }),
          observeOperation: (target, options) => operations.handlers.getV2({
            operationId: target.operationId,
            ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
            ...(options.includeSetupReview ? { includeSetupReview: true } : {}),
          }, options.signal ? { signal: options.signal } : undefined),
          cancelOperation: async (target) => operations.runner.cancel({ accountId: 'acc-1', machineId: 'machine-1' }, target.operationId),
          cleanupOnFailure: async () => {},
        }).catch(() => undefined),
      ),
    );

    // Let all 4 reach resolveScopedFeatures concurrently, then release the single in-flight fetch.
    await new Promise((resolve) => setTimeout(resolve, 60));
    releaseFeatures();
    await Promise.all(startups);
    startupScope.dispose();

    // Before fix: 4 duplicate GET /v1/features/authenticated requests! After fix: 1.
    expect(featuresFetchCalls).toBe(1);
  });
});
