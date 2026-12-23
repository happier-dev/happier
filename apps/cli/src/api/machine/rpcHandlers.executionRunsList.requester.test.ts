import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { writeExecutionRunMarker } from '@/daemon/executionRunRegistry';
import { registerMachineRpcHandlers } from './rpcHandlers';

const HOME = 'srv-1';
const MACHINE = 'mach-1';
const OWNER = 'machine-owner';
const GUEST = 'guest';

function attribution(accountId: string) {
  return { serverId: HOME, accountId, machineId: MACHINE, installationId: `installation-${accountId}` };
}

async function writeRun(runId: string, accountId: string) {
  await writeExecutionRunMarker({
    pid: process.pid, happySessionId: null, runId, callId: `call-${runId}`, sidechainId: `side-${runId}`, intent: 'delegate',
    backendTarget: { kind: 'backend', backendId: 'claude' }, permissionMode: 'read_only', approvalProfileId: null,
    retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', status: 'succeeded',
    startedAtMs: 1_000, updatedAtMs: 2_000, finishedAtMs: 2_000, requesterWorkAttributionV1: attribution(accountId),
  });
}

describe('DAEMON_EXECUTION_RUNS_LIST requester scope', () => {
  const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_PUBLIC_RELEASE_CHANNEL']);
  let homeDir: string | null = null;

  afterEach(async () => {
    envScope.restore();
    reloadConfiguration();
    if (homeDir) await removeTempDir(homeDir);
    homeDir = null;
  });

  it('gives an Agent working for a guest on the owner’s Machine only the guest’s Runs', async () => {
    homeDir = await createTempDir('happier-rpc-runs-list-requester-', tmpdir());
    envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable' });
    reloadConfiguration();
    const registered = new Map<string, (raw: unknown, ctx?: unknown) => Promise<unknown>>();
    registerMachineRpcHandlers({
      rpcHandlerManager: { registerHandler: (method: string, handler: (raw: unknown, ctx?: unknown) => Promise<unknown>) => {
        registered.set(method, handler);
      } } as never,
      handlers: {
        spawnSession: async () => { throw new Error('Execution Runs list unexpectedly requested a Session spawn'); },
        stopSession: async () => ({ status: 'not_found' }),
        requestShutdown: () => {},
      },
      deps: { currentMachineId: MACHINE, currentServerId: HOME, resolveHostHomeServerIdentityId: async () => HOME },
    });
    const list = registered.get(RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST)!;
    // Each Account has its own Run on the same Machine, so a fallback to the Machine owner shows the wrong one.
    await writeRun('run-owner', OWNER);
    await writeRun('run-guest', GUEST);
    const runIds = async (ctx: unknown) => ((await list({}, ctx)) as { runs: Array<{ runId: string }> }).runs.map(run => run.runId).sort();

    // The guest's Agent arrives with the guest's admitted Use context, not the Machine owner's.
    const guestAdmission = { machineAdmission: { role: 'use', actorAccountId: GUEST, custodianAccountId: OWNER,
      machineId: MACHINE, installationId: attribution(GUEST).installationId } };
    expect(await runIds(guestAdmission)).toEqual(['run-guest']);
    // Another Account's Use context on the same Machine sees neither.
    expect(await runIds({ machineAdmission: { ...guestAdmission.machineAdmission, actorAccountId: 'someone-else',
      installationId: 'installation-someone-else' } })).toEqual([]);
  });
});
