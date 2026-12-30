import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPidPresent } from '@happier-dev/cli-common/process';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { buildRunScopedExecutionPermissionRequestId } from '@/agent/executionRuns/policy/runScopedExecutionPermissionHandler';
import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { reloadConfiguration } from '@/configuration';
import { gcExecutionRunMarkers } from '@/daemon/executionRunRegistry';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { ExecutionRunHostBridge, type ExecutionRunHostBridgeOptions } from './ExecutionRunHostBridge';
import { createRetainedRunRestartState } from './testkit/retainedRunRestartState.testkit';

// Resolve the real publication fixture before replacing the filesystem boundary.
const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () => (
  import('@/plugins/projection/registry/builtIn/locators.testkit')
));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return createBundledPluginPublicationFsFixture(actual);
});

// The dead host's transport is unavailable; retained state and process liveness stay real.
vi.mock('@/session/transport/rpc/sessionRpc', () => ({
  callSessionRpc: async () => { throw new Error('RPC method not available'); },
}));

let directory: string;
const bridges: ExecutionRunHostBridge[] = [];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'happier-execution-restart-'));
  vi.stubEnv('HAPPIER_HOME_DIR', directory);
  vi.stubEnv('HAPPIER_PUBLIC_RELEASE_CHANNEL', undefined);
  vi.stubEnv('HAPPIER_RELEASE_RING', undefined);
  vi.stubEnv('HAPPIER_RELEASE_CHANNEL', undefined);
  reloadConfiguration();
});

afterEach(async () => {
  try {
    await Promise.all(bridges.splice(0).map(manager => manager.dispose()));
  } finally {
    vi.unstubAllEnvs();
    reloadConfiguration();
    rmSync(directory, { recursive: true, force: true });
  }
});

function bridge(options: Pick<ExecutionRunHostBridgeOptions, 'getPermissionRequestStore' | 'sessionInteractionHost'>) {
  const manager = new ExecutionRunHostBridge({ parentProvider: 'test.agent', cwd: directory, sendAcp: async () => {}, ...options });
  bridges.push(manager);
  return manager;
}

describe('real retained host fixture', () => {
  let observer: ExecutionRunHostBridge;
  let child: ReturnType<typeof fork> | undefined;
  let phase: string;
  let completed: boolean;
  let stderr = '';

  const waitForHostMessage = (phase: string) => new Promise<unknown>((resolve, reject) => {
    child!.once('message', resolve);
    child!.once('error', reject);
    child!.once('exit', (code) => reject(new Error(`Retained host exited before ${phase} (${code}): ${stderr}`)));
  });

  afterEach(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
  });

  it.each(['ephemeral', 'resumable'] as const)('reconciles actual process death after an earlier empty baseline (%s)', async (retentionPolicy) => {
    phase = 'recovering empty baseline';
    completed = false;
    stderr = '';
    child = undefined;
    onTestFinished(() => {
      if (!completed) console.error('Actual retained host failure phase', phase);
    });
    const session = createMutableApiSessionClientFixture({ sessionId: 'parent-session' });
    const permissionHandler = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[restart test]' });
    const requests = new AgentStateRequestStore({ logPrefix: '[restart test]', session });
    observer = bridge({ getPermissionRequestStore: () => requests, sessionInteractionHost: {
      session, permissionHandler, machineId: 'machine',
    } });
    await observer.recoverRetainedRuns();
    const requestId = buildRunScopedExecutionPermissionRequestId({
      runId: 'restart-run', controllerOccurrenceId: 'old-controller', providerRequestId: 'approval',
    });
    const siblingId = buildRunScopedExecutionPermissionRequestId({
      runId: 'sibling-run', controllerOccurrenceId: 'other-controller', providerRequestId: 'approval',
    });
    for (const id of [requestId, siblingId]) {
      await requests.publishRequestAndWait({ requestId: id, toolName: 'Bash', toolInput: { command: 'printf test' }, createdAt: 1 });
    }
    phase = 'child readiness';
    child = fork(fileURLToPath(new URL('./testkit/retainedRunHost.fixture.ts', import.meta.url)), {
      execArgv: ['--import', fileURLToPath(new URL('../../../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url))],
      env: { ...process.env, TSX_TSCONFIG_PATH: fileURLToPath(new URL('../../../../../tsconfig.runtime.json', import.meta.url)) },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    expect(await waitForHostMessage('readiness')).toBe('ready');
    const host = child!;
    phase = 'retaining child state';
    const retained = waitForHostMessage('retaining state');
    host.send(createRetainedRunRestartState(directory, 'parent-session', retentionPolicy));
    expect(await retained).toBe('retained');
    phase = 'recognizing live child';
    // The daemon's boolean process-recognition adapter collapses an
    // unreadable process to false. It is not proof of owner death/reuse.
    await gcExecutionRunMarkers({
      nowMs: Date.now(), terminalTtlMs: 100,
      isPidAlive: isPidPresent, isPidSafeHappyProcess: () => false,
    });
    await observer.recoverRetainedRuns();
    expect(observer.get('restart-run')).toBeNull(); // No local authority over a live foreign host.
    expect(requests.readOutstandingRequest(requestId)).not.toBeNull();
    const exited = once(host, 'exit');
    host.kill('SIGKILL');
    await exited;
    phase = 'observing child host loss';
    if (retentionPolicy === 'ephemeral') await observer.recoverRetainedRuns();
    else await observer.waitForTerminal('restart-run');
    expect(session.getAgentStateSnapshot()?.completedRequests?.[requestId]).toMatchObject({ status: 'canceled' });
    expect(requests.readOutstandingRequest(siblingId)).not.toBeNull();
    expect(observer.getPublic('restart-run')).toMatchObject({
      status: 'failed', error: { code: 'execution_run_host_lost' },
      lifecycle: { state: retentionPolicy === 'resumable' ? 'recoverable' : 'unavailable' },
    });
    expect(await observer.waitForInputTurn('restart-run', 'exact-input')).toMatchObject({
      occurrenceId: 'old-occurrence', turn: { state: 'failed', inputIds: ['exact-input'] },
    });
    expect((await observer.takeWorkerUpdate('parent-session', new AbortController().signal))?.update)
      .toMatchObject({ ownerState: 'failed', transcriptPointer: { runId: 'restart-run' } });
    completed = true;
  });
});
