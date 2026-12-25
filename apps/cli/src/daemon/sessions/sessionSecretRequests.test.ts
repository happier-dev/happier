import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createActionExecutor, type ApprovalRequest } from '@happier-dev/protocol';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';

import { mintSessionTrackingKey } from './sessionTrackingKey';
import { createSessionSecretRequestTargetResolver } from './sessionSecretRequests';
import { createConfidentialActionInputsExecutor } from '../surfaces/confidentialSecretFill';
import type { TrackedSession } from '../types';
import { cleanupSessionResources, type SpawnResourceCleanupByKey } from './cleanupSessionResources';

describe('Session command secret custody', () => {
  it.each(['private continuation', 'target exit'] as const)('settles an admitted Session secret through %s and confines its value', async mode => {
    const root = await mkdtemp(join(tmpdir(), 'happier-session-secret-'));
    try {
      const tracked: TrackedSession = { trackingKey: mintSessionTrackingKey(), pid: process.pid, startedBy: 'daemon',
        happySessionId: 'live-session', commandSecretCustody: { accountId: 'member', kind: 'local', stateRoot: root } };
      const other: TrackedSession = { ...tracked, trackingKey: mintSessionTrackingKey(), happySessionId: 'other-session' };
      const cleanup: SpawnResourceCleanupByKey = new Map();
      const retire = (session: TrackedSession) => cleanupSessionResources({ trackingKey: session.trackingKey,
        spawnResourceCleanupByKey: cleanup, sessionAttachCleanupByKey: new Map() });
      const canary = 'STAGING-COMMAND-SECRET-ONCE-1202';
      const registered: string[] = [];
      const published: Array<{ sessionId: string; message: string }> = [];
      const resolve = createSessionSecretRequestTargetResolver({
        trackedSessions: new Map([[tracked.trackingKey, tracked], [other.trackingKey, other]]),
        cleanup, machineId: () => 'target-machine', daemonAccountId: 'member', isQuiescing: () => false,
        registerTranscriptSecrets: async ({ values }) => { registered.push(...values); } });
      let approval: ApprovalRequest | null = null;
      const executor = createActionExecutor({
        approvalsCreate: async ({ request }) => { approval = structuredClone(request); return { artifactId: 'approval' }; },
        approvalsGet: async () => approval && structuredClone(approval),
        approvalsUpdate: async ({ request, expectedStatus }) => {
          if (!approval) throw new Error('Approval not created');
          const transition = decideApprovalRequestTransition(approval, request, { expectedStatus });
          if (!transition.ok) return transition;
          approval = ApprovalRequestV2Schema.parse(request);
          return { ok: true };
        },
        sessionSendMessage: async ({ sessionId, message, localId }) => {
          published.push({ sessionId, message });
          return { status: 'accepted', localId: localId ?? 'approval-outcome' };
        },
        isApprovalExecutionOriginCurrent: async () => true,
        resolveSessionSecretRequestTarget: resolve,
        confidentialActionInputs: createConfidentialActionInputsExecutor({ expectedScopeKey: 'member-scope',
          expectedAccountId: 'member', serverId: 'home', machineId: 'target-machine', readAccountMode: async () => 'plain' }),
      });
      const request = { purpose: 'Read an authorized test value', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } };
      expect(await executor.execute(SECRET_REQUEST_ACTION_ID_V1, request, {
        surface: 'agent', authority: 'account_automation', runtimeAccountId: 'member',
        serverId: 'home', serverIdentityId: 'srv_verified_home', defaultSessionMachineId: 'target-machine',
        actionRequestId: 'request', actionCaller: { kind: 'session', sessionId: 'live-session', starterDepth: 0, turnDepth: 0 },
      })).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'approval' } });
      const reviewed = ApprovalRequestV2Schema.parse(approval);
      expect(reviewed).toMatchObject({ actionArgs: request, createdBy: { sessionId: 'live-session' },
        executionOriginV1: { accountId: 'member', machineId: 'target-machine', sessionId: 'live-session' } });
      const continuation = { v: 1 as const, kind: 'action_inputs' as const, actionId: SECRET_REQUEST_ACTION_ID_V1,
        artifactId: 'approval', requestId: 'request', request, serverId: 'home', machineId: 'target-machine',
        accountEncryptionMode: 'plain' as const, choices: [{ path: 'value', choice: { kind: 'once' as const, value: canary } }] };
      const context = { surface: 'rpc' as const, authority: 'present_user' as const, serverId: 'home',
        serverIdentityId: 'srv_verified_home', defaultSessionMachineId: 'target-machine' };
      if (mode === 'target exit') {
        await expect(retire(other)).resolves.toBe(true);
        expect(ApprovalRequestV2Schema.parse(approval).status).toBe('open');
        await expect(retire(tracked)).resolves.toBe(true);
        expect(ApprovalRequestV2Schema.parse(approval)).toMatchObject({ status: 'failed',
          execution: { ok: false, errorCode: 'target_unavailable', effectAttempted: false } });
        await expect(executor.continueConfidentialApprovalRequest(continuation, { ...context, runtimeAccountId: 'member' }))
          .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
        expect(registered).toEqual([]);
        expect(await readdir(root)).toEqual([]);
        return;
      }
      const refused = await executor.continueConfidentialApprovalRequest(structuredClone(continuation),
        { ...context, runtimeAccountId: 'custodian' });
      expect(refused).toMatchObject({ ok: false, errorCode: 'approval_stale' });
      expect(ApprovalRequestV2Schema.parse(approval).status).toBe('open');
      expect(registered).toEqual([]);
      const outcome = await executor.continueConfidentialApprovalRequest(continuation, { ...context, runtimeAccountId: 'member' });
      expect(outcome, outcome.ok ? undefined : JSON.stringify(outcome)).toMatchObject({ ok: true, result: { kind: 'delivered', variable: 'API_TOKEN' } });
      const result = outcome.ok ? outcome.result : null;
      if (!result || typeof result !== 'object' || !('locator' in result) || typeof result.locator !== 'string') {
        throw new Error('Expected the admitted Session locator');
      }
      expect(await readFile(result.locator, 'utf8')).toBe(canary);
      expect(registered).toEqual([canary]);
      expect(published.map(({ sessionId }) => sessionId)).toEqual(['live-session']);
      expect(JSON.stringify(published)).toContain('API_TOKEN');
      expect(published[0]?.message).toContain(JSON.stringify(result.locator));
      expect(JSON.stringify({ outcome, approval, published })).not.toContain(canary);
      expect(ApprovalRequestV2Schema.parse(approval)).toMatchObject({ status: 'executed', execution: { ok: true } });
      await expect(retire(tracked)).resolves.toBe(true);
      await expect(readFile(result.locator)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await rm(root, { force: true, recursive: true }); }
  });

  it('only serves the bound requester after transcript protection, with owner-only bytes retired by Session cleanup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-session-secret-'));
    try {
      const tracked: TrackedSession = { trackingKey: mintSessionTrackingKey(), pid: process.pid, startedBy: 'daemon',
        happySessionId: 'live-session', commandSecretCustody: { accountId: 'member', kind: 'local', stateRoot: root } };
      const trackedSessions = new Map([[tracked.trackingKey, tracked]]);
      const cleanup: SpawnResourceCleanupByKey = new Map();
      const canary = 'confidential-delivery-canary';
      const protectedValues: string[] = [];
      let transcriptAvailable = false;
      const resolve = createSessionSecretRequestTargetResolver({ trackedSessions, cleanup, machineId: () => 'target-machine',
        daemonAccountId: 'member', isQuiescing: () => false, registerTranscriptSecrets: async input => {
          if (!transcriptAvailable) throw new Error('test boundary unavailable');
          expect(input.sessionId).toBe('live-session');
          protectedValues.push(...input.values);
        } });
      expect(resolve({ accountId: 'custodian', sessionId: 'live-session' })).toBeNull();
      expect(resolve({ accountId: 'different-member', sessionId: 'live-session' })).toBeNull();
      const target = resolve({ accountId: 'member', sessionId: 'live-session' });
      if (!target) throw new Error('Expected the admitted Session target');
      await expect(target.deliver({ variable: 'API_TOKEN', value: canary })).resolves
        .toMatchObject({ ok: false, errorCode: 'target_unavailable' });
      expect(cleanup.size).toBe(0);
      transcriptAvailable = true;
      const delivery = await target.deliver({ variable: 'API_TOKEN', value: canary });
      expect(protectedValues).toEqual([canary]);
      expect(JSON.stringify(delivery)).not.toContain(canary);
      const result = delivery.ok ? delivery.result : null;
      expect(result).toMatchObject({ kind: 'delivered', variable: 'API_TOKEN' });
      if (!result || typeof result !== 'object' || !('locator' in result) || typeof result.locator !== 'string') {
        throw new Error('Expected a private file locator');
      }
      expect(await readFile(result.locator, 'utf8')).toBe(canary);
      if (process.platform !== 'win32') expect((await stat(result.locator)).mode & 0o777).toBe(0o600);
      tracked.stopRequestedAtMs = 1;
      expect(resolve({ accountId: 'member', sessionId: 'live-session' })).toBeNull();
      await cleanup.get(tracked.trackingKey)?.();
      await expect(readFile(result.locator)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await rm(root, { force: true, recursive: true }); }
  });
});
