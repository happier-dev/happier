import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DaemonExecutionRunListResponseSchema } from '@happier-dev/protocol/daemon/executionRuns';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { reloadConfiguration } from '@/configuration';
import { withClaudeEngine } from '@/testkit/engines/claude';
import { startRun } from '@/testkit/engines/host';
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

  async function registerRunList() {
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
    return registered.get(RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST)!;
  }

  it('gives an Agent working for a guest on the owner’s Machine only the guest’s Runs', async () => {
    const list = await registerRunList();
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

  it.each(['idle', 'approval', 'limit', 'exit'] as const)('lists the Run as seen on its page when it reaches %s', async situation => {
    const list = await registerRunList();
    await withClaudeEngine(async engine => {
      const { vendor } = engine;
      if (situation === 'exit') vendor.loseNextAnswer();
      const run = await startRun(engine, 'one');
      try {
        await vi.waitFor(() => expect(vendor.prompts).not.toHaveLength(0));
        if (situation === 'approval') {
          void vendor.askForTool({ name: 'Bash', input: { command: 'touch a' } }).catch(() => {});
          await vi.waitFor(() => expect(run.readRun()?.attention?.kind).toBe('permission_required'));
        } else {
          if (situation === 'limit') await vendor.hitUsageLimit();
          if (situation === 'idle') {
            await vendor.say('Answer');
            await vendor.finishTurn();
          }
          await run.outcome();
        }
        await vi.waitFor(async () => {
          const page = run.readRun()!;
          const entry = DaemonExecutionRunListResponseSchema.parse(await list({})).runs.find(row => row.runId === page.runId);
          expect(entry?.status).toBe(page.status);
          if (situation === 'idle') {
            expect(page.turnInFlight).toBe(false);
            expect(entry?.turnInFlight).toBe(false);
          } else if (situation === 'approval') {
            expect(entry?.attentionKinds).toEqual(['permission']);
          } else {
            const issue = page.error?.runtimeIssueV1;
            expect(issue?.source).toBe(situation === 'limit' ? 'usage_limit' : 'agent_process_exit');
            expect(entry?.error).toMatchObject({ runtimeIssueV1: { source: issue?.source } });
            if (situation === 'limit') {
              expect(issue?.usageLimit?.resetAtMs).toEqual(expect.any(Number));
              expect(entry?.error).toMatchObject({ runtimeIssueV1: { usageLimit: { resetAtMs: issue?.usageLimit?.resetAtMs } } });
            }
          }
        });
      } finally {
        await run.dispose();
      }
    });
  }, 20_000);
});
