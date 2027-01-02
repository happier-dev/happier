import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createInMemoryReviewRecordPortV1 } from '../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';

const harness = vi.hoisted(() => ({ overrides: undefined as Record<string, unknown> | undefined }));

vi.mock('@/session/actions/createCliActionExecutorHarness', async importOriginal => {
  const actual = await importOriginal<typeof import('@/session/actions/createCliActionExecutorHarness')>();
  return { ...actual, createCliActionExecutorHarness: (...args: Parameters<typeof actual.createCliActionExecutorHarness>) => {
    harness.overrides = args[1] as Record<string, unknown>;
    return actual.createCliActionExecutorHarness(...args);
  } };
});

afterEach(() => { vi.restoreAllMocks(); harness.overrides = undefined; });

it('names the reviewer’s Run on the Review an Agent starts in its own Session', async () => {
  const { createHappierMcpServer } = await import('@/mcp/createHappierMcpServer');
  const sessionId = 'session-of-the-lead';
  const machineId = 'machine-of-the-lead';
  const runId = 'run-of-the-reviewer';
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    expect(new URL(String(url)).pathname).toBe(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`);
    return projectAccountRowsReadHttpResponse([], String(url), body);
  });
  const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: sessionId, encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy' });
  rpcHandlerManager.registerHandler('execution.run.start', async () => ({ runId, callId: 'review-call', sidechainId: 'review-call' }));
  const runtime = createHappierMcpServer({
    sessionId, rpcHandlerManager, updateMetadata: () => {},
    getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://home.test', serverIdentityId: 'home' }),
    getMetadataSnapshot: () => createTestMetadata({ machineId, path: '/shop' }),
    getCurrentSessionLocation: () => ({ machineId, path: '/shop' }),
    getActiveTurnAdmissionWitness: () => ({ turnId: 'turn', inputId: 'input', userMessageSeq: 1, userMessageSeqs: [1],
      agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } }),
  } as unknown as Parameters<typeof createHappierMcpServer>[0]);
  try {
    // The Session's tools build their Action executor at the first call.
    await runtime.executeTool({ toolName: 'action_execute', toolCallId: 'first-call',
      args: { actionId: 'execution.run.list', input: {} } });
    expect(harness.overrides).toBeDefined();
    const reviewRecords = createInMemoryReviewRecordPortV1();
    const executor = createActionExecutor({ ...harness.overrides, reviewRecords: () => reviewRecords,
      reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
    } as unknown as Parameters<typeof createActionExecutor>[0]);
    const started = await executor.execute('review.start', { sessionId, scope: 'repository', instructions: 'Review the checkout.',
      reviewers: [{ kind: 'engine', engineId: 'codex' }] }, { surface: 'cli', authority: 'present_user',
      runtimeAccountId: 'owner', defaultSessionId: sessionId, defaultSessionMachineId: machineId });
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { results: [{ ok: true, result: { runId } }] } });
    const { reviewRound } = (started as { result: { reviewRound: { reviewId: string } } }).result;
    expect((await reviewRecords.read(reviewRound.reviewId))?.rounds).toMatchObject([{
      state: 'running', runs: [{ kind: 'execution', runId, sessionId, machineId }],
    }]);
  } finally {
    await runtime.mcp.close();
  }
});
