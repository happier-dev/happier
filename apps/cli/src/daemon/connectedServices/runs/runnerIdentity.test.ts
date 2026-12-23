import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import type { ApiMachineClient } from '@/api/apiMachine';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { createExecutionRunConnectedServicesRunnerIdentityCapture } from './runnerIdentity';

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'run-runner-identity-'));
  vi.stubEnv('HAPPIER_HOME_DIR', directory);
  reloadConfiguration();
});
afterEach(() => {
  vi.unstubAllEnvs();
  reloadConfiguration();
  rmSync(directory, { recursive: true, force: true });
});

const run = (status: ExecutionRunState['status']): ExecutionRunState => ({ runId: 'run-b', callId: 'call', sidechainId: 'side', depth: 0,
  sessionId: null, intent: 'delegate', backendId: 'codex', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Inspect.',
  requesterWorkAttributionV1: { serverId: 'home', accountId: 'account-b', machineId: 'machine', installationId: 'installation' },
  permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status, startedAtMs: 1,
  ...(status === 'running' ? {} : { finishedAtMs: 2 }), resumeHandle: null });

it.each(['running', 'succeeded'] as const)('prepares a home, but no account, for a %s detached Run of another Account', async status => {
  await retainExecutionRunState(run(status));
  const capture = createExecutionRunConnectedServicesRunnerIdentityCapture({ machineId: 'machine', serverId: 'home',
    externalActionAccountId: 'account-a', trackedSessionsByKey: new Map(), isCurrent: () => true,
    getApiMachineForSessions: () => ({ captureExecutionRunWorkflowRequester: () => null,
      captureExecutionRunResumeMaterialization: (runId: string, occurrence: string) => ({
        isCurrent: () => runId === 'run-b' && occurrence === 'resume-occurrence' }) }) as unknown as ApiMachineClient });
  const request = { runnerPid: process.pid, runId: 'run-b', controllerOccurrenceId: 'resume-occurrence' };
  expect(await capture(request)).toBeNull();
  const home = await capture({ ...request, requesterHome: true });
  expect(home).toMatchObject({ parentSessionId: null });
  expect(home).not.toHaveProperty('requesterSessionBootstrap');
  if (status === 'succeeded') expect(await capture({ ...request, controllerOccurrenceId: 'earlier', requesterHome: true })).toBeNull();
});
