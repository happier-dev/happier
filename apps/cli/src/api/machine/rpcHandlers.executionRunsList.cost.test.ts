import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';

const readProcessCensusMock = vi.fn(async (input: { pids?: readonly number[] }) => ({
  status: 'ok' as const,
  capturedAtMs: 1_000_000,
  logicalCpus: 4,
  rows: (input.pids ?? []).map((pid) => ({
    pid,
    ppid: 1,
    pgid: pid,
    start: { startTimeMs: 1_000 },
    principal: { kind: 'uid' as const, value: '1000' },
    name: 'happier',
    argv: ['happier'],
    memory: { bytes: 4096 },
    cpuTimeUs: 1000,
  })),
}));

vi.mock('@/processes/census/processCensus', () => ({
  readProcessCensus: (input: { pids?: readonly number[] }) => readProcessCensusMock(input),
}));

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { writeExecutionRunMarker } from '@/daemon/executionRunRegistry';
import { registerMachineRpcHandlers } from './rpcHandlers';

describe('DAEMON_EXECUTION_RUNS_LIST process census cost contract', () => {
  const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_PUBLIC_RELEASE_CHANNEL']);
  let homeDir: string | null = null;

  afterEach(async () => {
    vi.clearAllMocks();
    envScope.restore();
    reloadConfiguration();
    if (homeDir) {
      await removeTempDir(homeDir);
      homeDir = null;
    }
  });

  it('skips readProcessCensus when 0 runs or only terminal runs exist, and queries only running PIDs otherwise', async () => {
    homeDir = await createTempDir('happier-rpc-runs-list-cost-', tmpdir());
    envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' });
    reloadConfiguration();

    const registered = new Map<string, (raw: unknown, ctx?: unknown) => Promise<unknown>>();
    const rpcHandlerManager = {
      registerHandler: (method: string, handler: (raw: unknown, ctx?: unknown) => Promise<unknown>) => {
        registered.set(method, handler);
      },
    };
    registerMachineRpcHandlers({
      rpcHandlerManager: rpcHandlerManager as never,
      handlers: {
        spawnSession: async () => {
          throw new Error('Execution Runs list unexpectedly requested a Session spawn');
        },
        stopSession: async () => ({ status: 'not_found' }),
        requestShutdown: () => {},
      },
      deps: {
        currentMachineId: 'mach-1',
        currentServerId: 'srv-1',
      },
    });
    const handler = registered.get(RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST);
    expect(handler).toBeDefined();

    // Case 1: 0 runs -> 0 census calls.
    readProcessCensusMock.mockClear();
    const emptyRes = await handler!({});
    expect(emptyRes).toEqual({ runs: [] });
    expect(readProcessCensusMock).toHaveBeenCalledTimes(0);

    // Case 2: only terminal runs -> 0 census calls.
    for (let i = 0; i < 3; i += 1) {
      await writeExecutionRunMarker({
        pid: 60_000 + i,
        happySessionId: 'sess-1',
        runId: `term-${i}`,
        callId: `call-t-${i}`,
        sidechainId: `side-t-${i}`,
        intent: 'delegate',
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        permissionMode: 'read_only',
        approvalProfileId: null,
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
        status: 'succeeded',
        startedAtMs: 1_000 + i,
        updatedAtMs: 2_000 + i,
        finishedAtMs: 2_000 + i,
      });
    }
    readProcessCensusMock.mockClear();
    const terminalRes = await handler!({}) as { runs: Array<{ runId: string }> };
    expect(terminalRes.runs).toHaveLength(3);
    expect(readProcessCensusMock).toHaveBeenCalledTimes(0);

    // Case 3: 1 running run alongside 3 terminal runs + 1 finished run sharing the running PID ->
    // 1 census call for only the running PID, and process facts attach only to the running row.
    await writeExecutionRunMarker({
      pid: 70_001,
      happySessionId: 'sess-1',
      runId: 'term-shared-pid',
      callId: 'call-t-shared',
      sidechainId: 'side-t-shared',
      intent: 'delegate',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      permissionMode: 'read_only',
      approvalProfileId: null,
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      status: 'succeeded',
      startedAtMs: 2_500,
      updatedAtMs: 2_600,
      finishedAtMs: 2_600,
    });
    await writeExecutionRunMarker({
      pid: 70_001,
      happySessionId: 'sess-1',
      runId: 'running-1',
      callId: 'call-r-1',
      sidechainId: 'side-r-1',
      intent: 'delegate',
      backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
      permissionMode: 'read_only',
      approvalProfileId: null,
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      status: 'running',
      startedAtMs: 3_000,
      updatedAtMs: 3_000,
    });
    readProcessCensusMock.mockClear();
    const mixedRes = await handler!({}) as { runs: Array<{ runId: string; process?: { pid: number; memory?: number } }> };
    expect(mixedRes.runs).toHaveLength(5);
    expect(readProcessCensusMock).toHaveBeenCalledTimes(1);
    expect(readProcessCensusMock.mock.calls[0]?.[0]?.pids).toEqual([70_001]);
    expect(mixedRes.runs.find((r) => r.runId === 'running-1')?.process?.memory).toBe(4096);
    expect(mixedRes.runs.find((r) => r.runId === 'term-shared-pid')?.process).toBeUndefined();
    expect(mixedRes.runs.find((r) => r.runId === 'term-0')?.process).toBeUndefined();
  });
});
