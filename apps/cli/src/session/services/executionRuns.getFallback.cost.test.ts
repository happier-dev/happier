import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: vi.fn((...args: Parameters<typeof actual.open>) => actual.open(...args)),
    readFile: vi.fn((...args: Parameters<typeof actual.readFile>) => actual.readFile(...args)),
  };
});

vi.mock('@/session/transport/rpc/sessionRpc', () => ({
  callSessionRpc: vi.fn(async () => ({ ok: false, errorCode: 'RPC_METHOD_NOT_AVAILABLE', error: 'RPC method not available' })),
}));

vi.mock('./getSessionHistory', () => ({
  readRawSessionHistoryRows: vi.fn(async () => []),
}));

import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { retainExecutionRunState, writeExecutionRunMarker } from '@/daemon/executionRunRegistry';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { getExecutionRun } from './executionRuns';

function makeRunState(runId: string, startedAtMs: number): ExecutionRunState {
  return {
    runId,
    callId: `call-${runId}`,
    sidechainId: `side-${runId}`,
    sessionId: 'sess-1',
    depth: 0,
    intent: 'review',
    backendId: 'claude',
    backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
    instructions: 'check',
    permissionMode: 'read_only',
    retentionPolicy: 'resumable',
    runClass: 'bounded',
    ioMode: 'request_response',
    status: 'succeeded',
    startedAtMs,
    finishedAtMs: startedAtMs + 500,
  } as ExecutionRunState;
}

describe('getExecutionRun fallback O(1) lookup cost contract', () => {
  const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_PUBLIC_RELEASE_CHANNEL']);
  let homeDir: string | null = null;

  afterEach(async () => {
    vi.restoreAllMocks();
    envScope.restore();
    reloadConfiguration();
    if (homeDir) {
      await removeTempDir(homeDir);
      homeDir = null;
    }
  });

  it('opens only the requested run sealed file and marker file instead of scanning all retained runs and markers', async () => {
    homeDir = await createTempDir('happier-execrun-get-cost-', tmpdir());
    envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' });
    reloadConfiguration();

    for (let i = 0; i < 20; i += 1) {
      await retainExecutionRunState(makeRunState(`retained-${i}`, 10_000 + i));
      await writeExecutionRunMarker({
        pid: 40_000 + i,
        happySessionId: 'sess-1',
        runId: `marker-only-${i}`,
        callId: `call-m-${i}`,
        sidechainId: `side-m-${i}`,
        intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        permissionMode: 'read_only',
        approvalProfileId: null,
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
        status: 'succeeded',
        startedAtMs: 20_000 + i,
        updatedAtMs: 20_500 + i,
        finishedAtMs: 20_500 + i,
      });
    }

    const openSpy = vi.mocked(fsPromises.open);
    const readFileSpy = vi.mocked(fsPromises.readFile);

    // 1. Retained run lookup must open only the single requested .sealed file (1, not 20+).
    openSpy.mockClear();
    const retainedRes = await getExecutionRun({
      token: 'tok',
      sessionId: 'sess-1',
      ctx: { encryptionMode: 'plain' },
      request: { runId: 'retained-7' },
    });
    expect(retainedRes).toMatchObject({ ok: true, data: { run: { runId: 'retained-7', status: 'succeeded' } } });
    const sealedOpens = openSpy.mock.calls.map(([p]) => String(p)).filter((p) => p.endsWith('.sealed'));
    expect(sealedOpens.length).toBe(1);

    // 2. Marker-only lookup must read only the requested run's marker path (<= 2 exact paths, never all 20 markers).
    openSpy.mockClear();
    readFileSpy.mockClear();
    const markerRes = await getExecutionRun({
      token: 'tok',
      sessionId: 'sess-1',
      ctx: { encryptionMode: 'plain' },
      request: { runId: 'marker-only-12' },
    });
    expect(markerRes).toMatchObject({ ok: true, data: { run: { runId: 'marker-only-12', status: 'succeeded' } } });
    const markerReads = readFileSpy.mock.calls.map(([p]) => String(p)).filter((p) => p.includes('run-') && p.endsWith('.json'));
    expect(markerReads.length).toBeLessThanOrEqual(2);
    const markerFallbackSealedOpens = openSpy.mock.calls.map(([p]) => String(p)).filter((p) => p.endsWith('.sealed'));
    expect(markerFallbackSealedOpens.length).toBe(0);
  });
});
