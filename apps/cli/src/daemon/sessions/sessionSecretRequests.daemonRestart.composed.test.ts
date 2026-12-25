import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createActionExecutor, type ApprovalRequest } from '@happier-dev/protocol';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';

import { deriveAgentIsolationMemberIdentity } from '../agentIsolation/provisioning';
import { readOrCreateDeviceLocalSecretStorage } from '../deviceLocalSecretStorage';
import { persistAcceptedSpawnMarker } from '../spawn/persistAcceptedSpawnMarker';
import { createConfidentialActionInputsExecutor } from '../surfaces/confidentialSecretFill';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import type { TrackedSession } from '../types';
import type { SpawnResourceCleanupByKey } from './cleanupSessionResources';
import { reattachTrackedSessionsFromMarkers } from './reattachFromMarkers';
import { createSessionSecretRequestTargetResolver, projectSessionCommandSecretCustody } from './sessionSecretRequests';
import { mintSessionTrackingKey, type SessionTrackingKey } from './sessionTrackingKey';

const sessionId = 'live-session';
const machineId = 'machine';

/** A Session's own process that outlives the daemon that started it, tracked and recorded by that daemon. */
async function withLiveSession(facts: Pick<TrackedSession, 'commandSecretCustody'>,
  run: (daemon: Readonly<{ sessions: Map<SessionTrackingKey, TrackedSession>;
    restart(): Promise<Map<SessionTrackingKey, TrackedSession>> }>) => Promise<void>): Promise<void> {
  await withConfiguredDaemonTestHome({ prefix: 'session-secret-restart-' }, async ({ homeDir }) => {
    const entrypoint = join(homeDir, 'versions', '0.0.1', 'package-dist', 'index.mjs');
    await mkdir(join(entrypoint, '..'), { recursive: true });
    await writeFile(entrypoint, "process.send('ready'); setInterval(() => {}, 1000);\n");
    vi.stubEnv('HAPPIER_CLI_SUBPROCESS_ENTRYPOINT', entrypoint);
    const child = spawn(process.execPath, [entrypoint, '--happy-starting-mode', 'remote', '--started-by', 'daemon'],
      { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const exited = once(child, 'exit');
    try {
      await once(child, 'message');
      const tracked: TrackedSession = { trackingKey: mintSessionTrackingKey(), pid: child.pid!, startedBy: 'daemon',
        happySessionId: sessionId, ...facts,
        spawnOptions: { directory: homeDir, backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' } } };
      await persistAcceptedSpawnMarker({ trackedSession: tracked,
        deviceLocalSecretStorage: await readOrCreateDeviceLocalSecretStorage({ path: join(homeDir, 'device-key.json') }) });
      await run({ sessions: new Map([[tracked.trackingKey, tracked]]), async restart() {
        const sessions = new Map<SessionTrackingKey, TrackedSession>();
        await reattachTrackedSessionsFromMarkers({ trackedSessionsByKey: sessions, credentials: null });
        expect([...sessions.values()].map(session => session.happySessionId)).toEqual([sessionId]);
        return sessions;
      } });
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
      vi.unstubAllEnvs();
    }
  });
}

/** One daemon's secret owner and the Actions its Agents call. The Home's stored asks outlive the daemon. */
function createDaemon(sessions: Map<SessionTrackingKey, TrackedSession>, asks: Map<string, ApprovalRequest>, accountMode: 'plain' | 'e2ee') {
  const cleanup: SpawnResourceCleanupByKey = new Map();
  const context = { serverId: 'home', serverIdentityId: 'srv_home', defaultSessionMachineId: machineId, runtimeAccountId: 'person' };
  const executor = createActionExecutor({
    approvalsCreate: async ({ request }) => {
      const artifactId = `ask-${asks.size + 1}`;
      asks.set(artifactId, structuredClone(request));
      return { artifactId };
    },
    approvalsGet: async ({ artifactId }) => structuredClone(asks.get(artifactId) ?? null),
    approvalsUpdate: async ({ artifactId, request, expectedStatus }) => {
      const transition = decideApprovalRequestTransition(asks.get(artifactId)!, request, { expectedStatus });
      if (!transition.ok) return transition;
      asks.set(artifactId, ApprovalRequestV2Schema.parse(request));
      return { ok: true };
    },
    sessionSendMessage: async ({ localId }) => ({ status: 'accepted', localId: localId ?? 'outcome' }),
    isApprovalExecutionOriginCurrent: async () => true,
    resolveSessionSecretRequestTarget: createSessionSecretRequestTargetResolver({ trackedSessions: sessions, cleanup,
      machineId: () => machineId, isQuiescing: () => false, registerTranscriptSecrets: async () => {} }),
    confidentialActionInputs: createConfidentialActionInputsExecutor({ expectedScopeKey: 'scope', expectedAccountId: 'person',
      serverId: 'home', machineId, readAccountMode: async () => accountMode }),
  });
  const input = { purpose: 'Deploy', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } };
  return {
    /** The Agent uses Happier's tool. */
    async ask(requestId: string): Promise<string> {
      const asked = await executor.execute(SECRET_REQUEST_ACTION_ID_V1, input, { ...context, surface: 'agent',
        authority: 'account_automation', actionRequestId: requestId,
        actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } });
      expect(asked).toMatchObject({ ok: true });
      return ActionApprovalRequestCreatedResultSchema.parse(asked.ok ? asked.result : null).artifactId;
    },
    /** The person types the secret. */
    async answer(artifactId: string, requestId: string, value: string): Promise<string> {
      const answered = await executor.continueConfidentialApprovalRequest({ v: 1, kind: 'action_inputs',
        actionId: SECRET_REQUEST_ACTION_ID_V1, artifactId, requestId, request: input, serverId: 'home', machineId,
        accountEncryptionMode: accountMode, choices: [{ path: 'value', choice: { kind: 'once', value } }],
      }, { ...context, surface: 'rpc', authority: 'present_user' });
      expect(answered).toMatchObject({ ok: true, result: { kind: 'delivered', variable: 'API_TOKEN' } });
      const locator = answered.ok ? (answered.result as { locator: string }).locator : '';
      return await readFile(locator, 'utf8');
    },
  };
}

it.each(['plain', 'e2ee'] as const)('lets a running Session of an own %s Account ask for a secret and receive it after its daemon restarted', async accountMode => {
  await withLiveSession({ commandSecretCustody: projectSessionCommandSecretCustody({ accountId: 'person', daemonAccountId: 'person' }) },
    async ({ sessions, restart }) => {
      const asks = new Map<string, ApprovalRequest>();
      const before = createDaemon(sessions, asks, accountMode);
      expect(await before.answer(await before.ask('first'), 'first', 'first-value')).toBe('first-value');
      const waiting = await before.ask('asked-before');

      const after = createDaemon(await restart(), asks, accountMode);
      expect(await after.answer(waiting, 'asked-before', 'typed-after')).toBe('typed-after');
      expect(await after.answer(await after.ask('asked-after'), 'asked-after', 'second-value')).toBe('second-value');
    });
}, 30_000);

it("keeps a guest's secret with their own user on this computer after its daemon restarted, and nobody else's", async () => {
  const requesterIdentity = { kind: 'isolated' as const, separationRequired: true, homeServerIdentityId: 'srv_home',
    requester: { serverId: 'home', accountId: 'guest', machineId, installationId: 'installation' } };
  const identity = { ...deriveAgentIsolationMemberIdentity(requesterIdentity), agentUid: 2_001, agentGid: 2_001 };
  const native = { kind: 'member' as const, requesterIdentity, identity, snapshot: undefined };
  const custody = projectSessionCommandSecretCustody({ accountId: 'guest', daemonAccountId: 'person', native,
    nativeStateRoot: join(identity.home, 'state') });
  expect(custody).toMatchObject({ kind: 'member' });
  await withLiveSession({ commandSecretCustody: custody }, async ({ restart }) => {
    // Running as the guest's own user is the OS boundary; what reaches it is what this test reads.
    const prepareNativeOperation = vi.fn(async () => { throw new Error('No other user in this test'); });
    const resolve = createSessionSecretRequestTargetResolver({ trackedSessions: await restart(), cleanup: new Map(),
      machineId: () => machineId, isQuiescing: () => false, prepareNativeOperation, registerTranscriptSecrets: async () => {} });
    expect(resolve({ sessionId, accountId: 'person' })).toBeNull();
    const target = resolve({ sessionId, accountId: 'guest' });
    expect(target).not.toBeNull();
    expect(await target!.deliver({ variable: 'API_TOKEN', value: 'guest-value' })).toMatchObject({ ok: false });
    expect(prepareNativeOperation).toHaveBeenCalledWith(expect.objectContaining({ requesterIdentity, allowMemberPreparation: false }));
  });
}, 30_000);

it('still refuses a secret for a guest whose Session runs as the user of this computer', async () => {
  const custody = projectSessionCommandSecretCustody({ accountId: 'guest', daemonAccountId: 'person' });
  await withLiveSession({ commandSecretCustody: custody }, async ({ restart }) => {
    const resolve = createSessionSecretRequestTargetResolver({ trackedSessions: await restart(), cleanup: new Map(),
      machineId: () => machineId, isQuiescing: () => false });
    expect(resolve({ sessionId, accountId: 'guest' })).toBeNull();
    expect(resolve({ sessionId, accountId: 'person' })).toBeNull();
  });
}, 30_000);
