import '@/testkit/async/mockNodeTimers';

import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, AgentSessionRuntimeEventSchema, buildUsageLimitIssueFingerprint, isSessionUsageLimitRecoveryForIssue, type AgentSessionRuntimeEvent, type SessionRuntimeIssueV1, type SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';

import { SessionMessageContentSchema, UserMessageSchema } from '@/api/types';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { enqueuePendingQueueV2MessageViaHttp } from '@/api/session/pendingQueueV2Transport';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { registerSessionUserMessageSendHandler } from '@/rpc/handlers/sessionUserMessageSend';
import { registerSessionControlHandlers } from '@/rpc/handlers/sessionControls';
import { answerLatestTurnInputsRead } from '@/testkit/backends/latestTurnInputs';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { withCodexNativeAttachFixture } from '../../../../../packages/plugins/codex/src/agent/runtime/appServer/runtime.nativeAttach.test-support';

import { createSessionUsageLimitRecoveryRuntime } from './createSessionUsageLimitRecoveryRuntime';
import { routeSessionUsageLimitRecoveryWaitResumeEnable } from './sessionUsageLimitRecoveryControlRouter';

const machine = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('@/session/transport/rpc/machineRpc', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>(), callExactMachineRpc: machine.call,
}));

describe('native usage-limit recovery composition', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(['known reset', 'reset learned on probe', 'stored wait after clock refresh'] as const)('checks an armed live Session and retains the same cancellable wait (%s)', async timing => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const sessionId = 'active-quota-check';
    const credentials = { token: 'active-quota-check-test', encryption: null };
    const knownTiming = timing !== 'reset learned on probe';
    const issue: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
      code: 'usage_limit', agentId: 'claude', agentTurnId: 'quota-turn', occurredAt: 1_000,
      usageLimit: { v: 1, resetAtMs: knownTiming ? 60_000 : null, retryAfterMs: knownTiming ? 59_000 : null,
        quotaScope: 'account', recoverability: 'wait' } };
    const issueFingerprint = timing === 'stored wait after clock refresh'
      ? 'usage-limit:claude:quota-turn:1000:60000' : buildUsageLimitIssueFingerprint(issue);
    let metadata = createTestMetadata({ flavor: 'claude', machineId: 'machine-local' });
    const rawSession = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
      latestTurnStatus: 'failed', latestTurnId: 'quota-turn', lastRuntimeIssue: issue });
    const recoveryWrites: Array<SessionUsageLimitRecoveryV1['status'] | undefined> = [];
    const recovery = createSessionUsageLimitRecoveryRuntime({ sessionId, currentMachineId: 'machine-local',
      getMetadata: () => metadata, updateMetadata: async update => {
        metadata = update(metadata);
        recoveryWrites.push(metadata.sessionUsageLimitRecoveryV1?.status);
      },
      readContext: async () => ({ credentials, rawSession, metadata, mode: 'plain', ctx: null }),
      runRequest: async operation => await operation(),
      getAccountSettings: () => accountSettingsParse({ usageLimitRecoverySettingsV1: { v: 1, resumePromptMode: 'off' } }),
      ...(knownTiming ? {} : { readNativeReadiness: async () => ({ status: 'waiting', retryAfterMs: 59_000 }) }),
    });
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' });
    registerSessionControlHandlers(rpc, { getSessionMetadata: () => metadata,
      sessionRuntimeControls: recovery.controls, isUsageLimitRecoveryEnabled: () => true });
    try {
      await expect(rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, {
        sessionId,
        ...(timing === 'stored wait after clock refresh' ? { issueFingerprint } : {}),
      })).resolves.toMatchObject({ ok: true, status: 'waiting' });
      const armed = metadata.sessionUsageLimitRecoveryV1;
      expect(armed).toMatchObject({ status: 'waiting', issueFingerprint, resetAtMs: 60_000, nextCheckAtMs: 60_000 });
      if (timing === 'stored wait after clock refresh') {
        rawSession.lastRuntimeIssue = { ...issue, usageLimit: { ...issue.usageLimit!, resetAtMs: 61_000 } };
      }
      recoveryWrites.length = 0;
      await expect(rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW, {
        sessionId, resumePromptMode: 'off',
      })).resolves.toMatchObject({ ok: true, status: 'waiting' });
      expect(metadata.sessionUsageLimitRecoveryV1).toEqual(armed);
      expect(recoveryWrites).toEqual(['checking', 'waiting']);
      await expect(rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, {
        sessionId, issueFingerprint, armedAtMs: 0,
      })).resolves.toMatchObject({ ok: false, errorCode: 'usage_limit_recovery_attempt_superseded' });
      expect(metadata.sessionUsageLimitRecoveryV1).toEqual(armed);
      await expect(rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, {
        sessionId,
      })).resolves.toMatchObject({ ok: true, status: 'cancelled' });
      expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({ status: 'cancelled', nextCheckAtMs: null });
    } finally { recovery.dispose(); rpc.clearHandlers(); vi.useRealTimers(); }
  });

  it.each([true, false])('keeps a card for an earlier failure from arming the current wait (active=%s)', async active => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000);
    const sessionId = 'stale-quota-card';
    const credentials = { token: 'stale-quota-card-test', encryption: null };
    const firstIssue: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed',
      source: 'usage_limit', code: 'usage_limit', agentId: 'claude', agentTurnId: 'first-turn', occurredAt: 1_000,
      usageLimit: { v: 1, resetAtMs: 60_000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } };
    const currentIssue = { ...firstIssue, agentTurnId: 'current-turn', occurredAt: 2_000,
      usageLimit: { ...firstIssue.usageLimit!, resetAtMs: 120_000 } };
    const rawSession = createSessionRecordFixture({ id: sessionId, active, encryptionMode: 'plain',
      latestTurnStatus: 'failed', latestTurnId: 'current-turn', lastRuntimeIssue: currentIssue });
    let metadata = createTestMetadata({ flavor: 'claude', machineId: 'machine-local' });
    const stageUsageLimitRecoveryMutation = vi.fn(async () => undefined);
    const recovery = createSessionUsageLimitRecoveryRuntime({ sessionId, currentMachineId: 'machine-local',
      getMetadata: () => metadata, updateMetadata: async update => { metadata = update(metadata); },
      readContext: async () => ({ credentials, rawSession, metadata, mode: 'plain', ctx: null }),
      runRequest: async operation => await operation(), getAccountSettings: () => null,
    });
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' });
    registerSessionControlHandlers(rpc, { getSessionMetadata: () => metadata,
      sessionRuntimeControls: recovery.controls, isUsageLimitRecoveryEnabled: () => true });
    const enable = (issueFingerprint?: string) => {
      const request = { sessionId, ...(issueFingerprint ? { issueFingerprint } : {}) };
      return routeSessionUsageLimitRecoveryWaitResumeEnable({
        token: credentials.token, credentials, sessionId, rawSession, metadata, currentMachineId: 'machine-local',
        ctx: null, mode: 'plain', stageUsageLimitRecoveryMutation, request,
        callLiveSessionRpc: () => rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, request),
      });
    };
    try {
      await expect(enable(buildUsageLimitIssueFingerprint(firstIssue))).resolves.toMatchObject({
        ok: false, errorCode: 'session_usage_limit_recovery_control_issue_mismatch',
      });
      expect(metadata.sessionUsageLimitRecoveryV1).toBeUndefined();
      expect(stageUsageLimitRecoveryMutation).not.toHaveBeenCalled();

      for (const fingerprint of [
        buildUsageLimitIssueFingerprint({ ...currentIssue, usageLimit: { ...currentIssue.usageLimit, resetAtMs: 110_000 } }),
        undefined,
      ]) {
        const result = await enable(fingerprint);
        expect(result).toMatchObject({ ok: true, status: 'waiting' });
        const armed = active ? metadata.sessionUsageLimitRecoveryV1
          : (result as { metadata?: typeof metadata }).metadata?.sessionUsageLimitRecoveryV1;
        expect(armed).toMatchObject({ nextCheckAtMs: 120_000 });
        expect(armed && isSessionUsageLimitRecoveryForIssue(currentIssue, armed)).toBe(true);
      }
    } finally { recovery.dispose(); rpc.clearHandlers(); vi.useRealTimers(); }
  });

  it.each([
    ['a pool whose accounts are all used up', { ok: true, windows: [
      { meterId: 'session', label: '5 hours', windowDurationMs: 18_000_000, remainingPct: 0, resetsAt: 60_000 },
      { meterId: 'weekly', label: 'Weekly', windowDurationMs: 604_800_000, remainingPct: 40, resetsAt: 500_000 },
    ] }, 60_000],
    ['a Plain Account, which Home answers', { ok: false, reasonCode: 'quota_unavailable', reason: 'confidential_path_unavailable' }, 60_000],
    ['an owner who hides the quota', { ok: false, reasonCode: 'quota_hidden' }, null],
  ] as const)('waits on a Team credential for the reset its owner shows (%s)', async (_name, quota, resetAtMs) => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    machine.call.mockReset().mockResolvedValue(quota);
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, headers: {}, data: { ok: true, routes: [], plainWindows: [
      { meterId: 'session', label: '5 hours', windowDurationMs: 18_000_000, remainingPct: 0, resetsAt: 60_000, observations: 2 },
    ] } });
    const sessionId = 'team-credential-wait';
    // The shared credential's own answer names no reset.
    const issue: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
      code: 'usage_limit', agentId: 'codex', agentTurnId: 'quota-turn', occurredAt: 1_000,
      usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } };
    let metadata = createTestMetadata({ flavor: 'codex', machineId: 'machine-local', modelSelectionIntentV2: { v: 2, updatedAt: 1, ref: {
      source: 'team_resource', agentTargetKey: 'agent:happier.agent.codex/codex', teamId: 'team-1', resourceId: 'shared-pool',
      modelId: 'gpt-5', deliveryMode: 'brokered', expectedResourceRevision: 1,
    } } });
    const rawSession = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
      latestTurnStatus: 'failed', latestTurnId: 'quota-turn', lastRuntimeIssue: issue });
    // The Agent's own sign-in on this computer says nothing about the shared credential.
    const readNativeReadiness = vi.fn(async () => ({ ok: false, errorCode: 'codex_usage_limit_probe_failed' }));
    const recovery = createSessionUsageLimitRecoveryRuntime({ sessionId, currentMachineId: 'machine-local',
      getMetadata: () => metadata, updateMetadata: async update => { metadata = update(metadata); },
      readContext: async () => ({ credentials: { token: 'team-wait-test', encryption: null }, rawSession, metadata, mode: 'plain', ctx: null }),
      runRequest: async operation => await operation(), isFeatureEnabled: async () => true, readNativeReadiness,
      getAccountSettings: () => accountSettingsParse({ usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait', resumePromptMode: 'off' } }),
    });
    try {
      await recovery.observeFailure(issue);
      expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({ status: 'waiting', resetAtMs, nextCheckAtMs: resetAtMs });
      await vi.advanceTimersByTimeAsync(59_000);
      expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({ status: resetAtMs === null ? 'waiting' : 'paused', nextCheckAtMs: null });
      expect(machine.call).toHaveBeenCalledOnce();
      expect(readNativeReadiness).not.toHaveBeenCalled();
    } finally { recovery.dispose(); vi.useRealTimers(); }
  });

  it.each([
    ['ask', 'auto_wait', undefined],
    ['wait', 'ask', 60_000],
    ['switch_then_wait', 'ask', 60_000],
  ] as const)('uses admitted %s when Account mode is %s', async (preference, mode, nextCheckAtMs) => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const sessionId = 'admitted-quota-choice';
    const issue: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
      code: 'usage_limit', agentId: 'codex', agentTurnId: 'quota-turn', occurredAt: 1_000,
      usageLimit: { v: 1, resetAtMs: 60_000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } };
    let metadata = createTestMetadata({ flavor: 'codex', machineId: 'machine-local' });
    const rawSession = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
      latestTurnStatus: 'failed', latestTurnId: 'quota-turn', lastRuntimeIssue: issue });
    const recovery = createSessionUsageLimitRecoveryRuntime({ sessionId, currentMachineId: 'machine-local',
      getMetadata: () => metadata, updateMetadata: async update => { metadata = update(metadata); },
      readContext: async () => ({ credentials: { token: 'quota-choice-test', encryption: null }, rawSession, metadata, mode: 'plain', ctx: null }),
      runRequest: async operation => await operation(), isFeatureEnabled: async () => true,
      getAccountSettings: () => accountSettingsParse({ usageLimitRecoverySettingsV1: { v: 1, mode } }),
    });
    try {
      await recovery.observeFailure(issue, preference);
      expect(metadata.sessionUsageLimitRecoveryV1?.nextCheckAtMs).toBe(nextCheckAtMs);
    } finally { recovery.dispose(); vi.useRealTimers(); }
  });

  it('leaves a wait the daemon took over untouched when its own earlier timer fires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const sessionId = 'daemon-took-the-wait';
    const issue: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
      code: 'usage_limit', agentId: 'claude', occurredAt: 1_000,
      usageLimit: { v: 1, resetAtMs: 60_000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } };
    let metadata = createTestMetadata({ flavor: 'claude', machineId: 'machine-local' });
    const rawSession = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
      latestTurnStatus: 'failed', latestTurnId: 'quota-turn', lastRuntimeIssue: issue });
    const recovery = createSessionUsageLimitRecoveryRuntime({ sessionId, currentMachineId: 'machine-local',
      getMetadata: () => metadata, updateMetadata: async update => { metadata = update(metadata); },
      readContext: async () => ({ credentials: { token: 'daemon-wait-test', encryption: null }, rawSession, metadata, mode: 'plain', ctx: null }),
      runRequest: async operation => await operation(), isFeatureEnabled: async () => true,
      getAccountSettings: () => accountSettingsParse({ usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } }),
    });
    try {
      await recovery.observeFailure(issue);
      const armed = metadata.sessionUsageLimitRecoveryV1;
      expect(armed).toMatchObject({ status: 'waiting', nextCheckAtMs: 60_000 });
      if (!armed) throw new Error('Expected an armed wait');
      // The failure also reaches the daemon, whose own attempt then keeps the same wait.
      const daemonWait = { ...armed, runtimeAuthRecoveryAttemptId: 'daemon-attempt' };
      metadata = { ...metadata, sessionUsageLimitRecoveryV1: daemonWait };
      await vi.advanceTimersByTimeAsync(120_000);
      expect(metadata.sessionUsageLimitRecoveryV1).toEqual(daemonWait);
    } finally { recovery.dispose(); vi.useRealTimers(); }
  });

  it.each(['publication', 'restore'] as const)('retains an admitted wait without polling and wakes on %s', async edge => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const sessionId = 'quota-publication-edge';
    const credentials = { token: 'publication-edge-test', encryption: null };
    const issue: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
      code: 'usage_limit', agentId: 'codex', agentTurnId: 'quota-turn', occurredAt: 1_000,
      usageLimit: { v: 1, resetAtMs: 2_000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } };
    let metadata = createTestMetadata({ flavor: 'codex', machineId: 'machine-local' });
    const raw = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
      metadata: JSON.stringify(metadata), latestTurnStatus: null, lastRuntimeIssue: null });
    let contextReads = 0;
    let featureAdmissions = 0;
    const recovery = createSessionUsageLimitRecoveryRuntime({ sessionId, currentMachineId: 'machine-local',
      getMetadata: () => metadata, updateMetadata: async update => { metadata = update(metadata); },
      readContext: async () => { contextReads += 1; return { credentials, rawSession: raw, metadata, mode: 'plain', ctx: null }; },
      runRequest: async operation => await operation(), isFeatureEnabled: async () => { featureAdmissions += 1; return true; },
      readNativeReadiness: async () => ({ ok: true, status: 'ready' }),
      nowMs: () => Date.now(), getAccountSettings: () => accountSettingsParse({ usageLimitRecoverySettingsV1: {
        v: 1, mode: 'auto_wait', resumePromptMode: 'off',
      } }),
    });
    try {
      await recovery.observeFailure(issue);
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({ status: 'waiting', nextCheckAtMs: null });
      await vi.advanceTimersByTimeAsync(600_001);
      expect(contextReads).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
      raw.latestTurnStatus = 'failed';
      raw.lastRuntimeIssue = issue;
      if (edge === 'publication') await recovery.observeFailure(issue);
      else await recovery.restore();
      expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({ status: 'paused', nextCheckAtMs: null });
      expect(featureAdmissions).toBe(1);
    } finally { recovery.dispose(); vi.useRealTimers(); }
  });

  it.each([false, true])('wakes at the known reset without re-admission (native probe: %s)', async hasProbe => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const sessionId = 'admitted-quota-wait';
    const credentials = { token: 'admitted-quota-test', encryption: null };
    const issue: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
      code: 'usage_limit', agentId: 'codex', agentTurnId: 'quota-turn', occurredAt: 1_000,
      usageLimit: { v: 1, resetAtMs: 2_000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } };
    let metadata = createTestMetadata({ flavor: 'codex', machineId: 'machine-local' });
    const raw = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
      metadata: JSON.stringify(metadata), latestTurnStatus: 'failed', latestTurnId: 'quota-turn', lastRuntimeIssue: issue });
    let featureAdmissions = 0;
    const recovery = createSessionUsageLimitRecoveryRuntime({ sessionId, currentMachineId: 'machine-local',
      getMetadata: () => metadata, updateMetadata: async update => { metadata = update(metadata); },
      readContext: async () => ({ credentials, rawSession: raw, metadata, mode: 'plain', ctx: null }),
      runRequest: async operation => await operation(),
      isFeatureEnabled: async () => ++featureAdmissions === 1,
      ...(hasProbe ? { readNativeReadiness: async () => ({ status: 'waiting' }) } : {}),
      nowMs: () => Date.now(),
      getAccountSettings: () => accountSettingsParse({ usageLimitRecoverySettingsV1: {
        v: 1, mode: 'auto_wait', resumePromptMode: 'off',
      } }),
    });
    try {
      await recovery.observeFailure(issue);
      expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({ status: 'waiting', nextCheckAtMs: 2_000 });
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject(hasProbe
        ? { status: 'waiting', resetAtMs: null, nextCheckAtMs: null }
        : { status: 'paused', nextCheckAtMs: null });
      expect(featureAdmissions).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally { recovery.dispose(); vi.useRealTimers(); }
  });

  it('replaces an older daemon-owned wait when a new accepted quota failure arrives', async () => {
    const issue: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
      code: 'usage_limit', agentId: 'codex', agentTurnId: 'new-turn', occurredAt: 300,
      usageLimit: { v: 1, resetAtMs: 900_000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } };
    const old: SessionUsageLimitRecoveryV1 = { v: 1, status: 'waiting', issueFingerprint: 'old-failure',
      runtimeAuthRecoveryAttemptId: 'old-attempt', armedAtMs: 100, resetAtMs: 200, nextCheckAtMs: 200,
      attemptCount: 1, maxAttempts: 3, lastProbeError: null, resumePromptMode: 'off', selectedAuth: { kind: 'native' } };
    let metadata = createTestMetadata({ sessionUsageLimitRecoveryV1: old });
    const recovery = createSessionUsageLimitRecoveryRuntime({ sessionId: 'new-quota-failure', currentMachineId: null,
      getMetadata: () => metadata, updateMetadata: async update => { metadata = update(metadata); },
      readContext: async () => null, runRequest: async operation => await operation(), isFeatureEnabled: async () => true,
      nowMs: () => 400, getAccountSettings: () => accountSettingsParse({ usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } }),
    });
    try {
      await recovery.observeFailure(issue);
      expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({
        issueFingerprint: buildUsageLimitIssueFingerprint(issue), resetAtMs: 900_000, armedAtMs: 400,
      });
      expect(metadata.sessionUsageLimitRecoveryV1?.runtimeAuthRecoveryAttemptId).toBeUndefined();
      const armed = metadata.sessionUsageLimitRecoveryV1;
      await recovery.observeFailure(issue);
      expect(metadata.sessionUsageLimitRecoveryV1).toEqual(armed);
    } finally { recovery.dispose(); }
  });

  it.each(['due-intent', 'healthy-no-intent', 'failed-no-intent'] as const)('admits fresh user input through its generic recovery owner (%s)', async scenario => {
    const sessionId = 'c123456789012345678901234';
    const credentials = { token: 'fresh-input-quota-test', encryption: null };
    const issue: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
      code: 'usage_limit', agentId: 'codex', agentTurnId: 'interrupted-turn', occurredAt: 100,
      usageLimit: { v: 1, resetAtMs: 200, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } };
    const intent: SessionUsageLimitRecoveryV1 = { v: 1, status: 'waiting', issueFingerprint: buildUsageLimitIssueFingerprint(issue),
      armedAtMs: 110, resetAtMs: 200, nextCheckAtMs: 200, attemptCount: 0, maxAttempts: 3,
      lastProbeError: null, resumePromptMode: 'standard', selectedAuth: { kind: 'native' } };
    let metadata = createTestMetadata({ flavor: 'codex', machineId: 'machine-local',
      ...(scenario === 'due-intent' ? { sessionUsageLimitRecoveryV1: intent } : {}) });
    const raw = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
      metadata: JSON.stringify(metadata), latestTurnStatus: scenario === 'healthy-no-intent' ? null : 'failed',
      latestTurnId: scenario === 'healthy-no-intent' ? null : 'failed-turn',
      lastRuntimeIssue: scenario === 'healthy-no-intent' ? null : issue });
    const recovery = createSessionUsageLimitRecoveryRuntime({ sessionId, currentMachineId: 'machine-local',
      getMetadata: () => metadata, updateMetadata: async update => { metadata = update(metadata); },
      readContext: async () => ({ credentials, rawSession: raw, metadata, mode: 'plain', ctx: null }),
      runRequest: async operation => await operation(), isFeatureEnabled: async () => true, nowMs: () => 300,
      getAccountSettings: () => accountSettingsParse({ usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } }),
    });
    const automaticPending: unknown[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
      } };
      if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: {
        session: { ...raw, metadata: JSON.stringify(metadata) },
      } };
      throw new Error(`Unexpected Home read: ${url}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, input: unknown) => {
      if (!String(url).endsWith(`/v2/sessions/${sessionId}/pending`)) throw new Error(`Unexpected Home write: ${url}`);
      automaticPending.push(input);
      return { status: 200, data: { didWrite: true, terminal: false } };
    });
    const admitted: unknown[] = [];
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' });
    const controls = recovery.controls;
    registerSessionUserMessageSendHandler(rpc, { workingDirectory: metadata.path, sessionId,
      getSessionMetadata: () => metadata, sessionRuntimeControls: controls,
      // The host's installed generic owner yields fresh input to ordinary Pending;
      // a provider-owned override still falls through to native revalidation.
      revalidateExplicitUserRequest: () => controls.checkUsageLimitRecoveryNow === recovery.controls.checkUsageLimitRecoveryNow
        ? { status: 'ready' } : null,
      // Pending transport is the external boundary; the registered RPC and generic controls stay real.
      enqueueSessionUserMessage: async request => { admitted.push(request); },
    });
    try {
      await expect(rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND, {
        text: 'Use this newer request instead.', localId: 'newer-user-input', meta: {},
      })).resolves.toEqual({ ok: true });
      expect(admitted).toEqual([{ text: 'Use this newer request instead.', localId: 'newer-user-input',
        meta: { source: 'ui', sentFrom: 'ui' } }]);
      expect(automaticPending).toEqual([]);
    } finally { recovery.dispose(); rpc.clearHandlers(); }
  });

  it('leaves ending a connected account\'s wait to the daemon that keeps it', async () => {
    const sessionId = 'auth-owned-quota-session';
    const intent: SessionUsageLimitRecoveryV1 = { v: 1, status: 'waiting', issueFingerprint: 'quota-failure',
      runtimeAuthRecoveryAttemptId: 'current-attempt', armedAtMs: 100, resetAtMs: 200, nextCheckAtMs: 200,
      attemptCount: 0, maxAttempts: 3, lastProbeError: null, resumePromptMode: 'standard', selectedAuth: { kind: 'native' } };
    let metadata = createTestMetadata({ sessionUsageLimitRecoveryV1: intent });
    const recovery = createSessionUsageLimitRecoveryRuntime({ sessionId, currentMachineId: 'machine-local',
      getMetadata: () => metadata, updateMetadata: async update => { metadata = update(metadata); },
      readContext: async () => null, runRequest: async operation => await operation(), getAccountSettings: () => null,
    });
    try {
      const result = await recovery.controls.cancelUsageLimitWaitResume({ sessionId, issueFingerprint: intent.issueFingerprint,
        armedAtMs: intent.armedAtMs, runtimeAuthRecoveryAttemptId: 'current-attempt' });
      expect(result).toMatchObject({ ok: false, errorCode: 'unsupported_session_runtime_method' });
      expect(metadata.sessionUsageLimitRecoveryV1).toEqual(intent);
    } finally { recovery.dispose(); }
  });

  it('starts a Session wait from a legacy request without writing Account settings', async () => {
    const sessionId = 'remember-quota-preference';
    const credentials = { token: 'remember-quota-test', encryption: null };
    const issue: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
      code: 'usage_limit', agentId: 'codex', agentTurnId: 'interrupted-turn', occurredAt: 100,
      usageLimit: { v: 1, resetAtMs: 200, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } };
    let metadata = createTestMetadata({ flavor: 'codex', machineId: 'machine-local' });
    const raw = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
      metadata: JSON.stringify(metadata), latestTurnStatus: 'failed', latestTurnId: 'interrupted-turn', lastRuntimeIssue: issue });
    const recovery = createSessionUsageLimitRecoveryRuntime({ sessionId, currentMachineId: 'machine-local',
      getMetadata: () => metadata, updateMetadata: async update => { metadata = update(metadata); },
      readContext: async () => ({ credentials, rawSession: raw, metadata, mode: 'plain', ctx: null }),
      runRequest: async operation => await operation(), isFeatureEnabled: async () => true, nowMs: () => 150,
      getAccountSettings: () => null,
    });
    // Account Settings HTTP is the external boundary; mutation preparation and retry stay real.
    let stored = { usageLimitRecoverySettingsV1: { v: 1, mode: 'ask', customResumePrompt: 'Keep going.' } };
    let version = 4;
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v2/account/settings')) {
        return { status: 200, data: { content: { t: 'plain', v: stored }, version } };
      }
      if (String(url).endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      }
      throw new Error(`Unexpected Home read: ${url}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, input: unknown) => {
      if (!String(url).endsWith('/v2/account/settings')) throw new Error(`Unexpected Home write: ${url}`);
      const body = input as { content: { t: 'plain'; v: typeof stored } };
      stored = body.content.v;
      version += 1;
      return { status: 200, data: { success: true, version } };
    });
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' });
    registerSessionControlHandlers(rpc, { getSessionMetadata: () => metadata,
      sessionRuntimeControls: recovery.controls, isUsageLimitRecoveryEnabled: () => true });
    const issueFingerprint = buildUsageLimitIssueFingerprint(issue);
    try {
      await expect(rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, {
        sessionId, issueFingerprint, rememberPreference: true,
      })).resolves.toMatchObject({ ok: true, status: 'waiting' });
      expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({ status: 'waiting', issueFingerprint });
      expect(version).toBe(4);
      expect(stored.usageLimitRecoverySettingsV1.mode).toBe('ask');
    } finally { recovery.dispose(); rpc.clearHandlers(); }
  });

  it('delivers auto-wait continuation through Pending into the next real Codex turn', async () => {
    const resetAt = new Date(Date.now() - 1_000).toISOString();
    await withCodexNativeAttachFixture(async native => {
      const sessionId = 'actual-happier-session';
      const credentials = { token: 'quota-composition-test', encryption: null };
      let metadata = createTestMetadata({ path: native.directory, machineId: 'machine-local', flavor: 'codex' });
      const raw = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
        metadata: JSON.stringify(metadata), latestTurnStatus: null, latestTurnId: null, lastRuntimeIssue: null });
      const recovery = createSessionUsageLimitRecoveryRuntime({ sessionId, currentMachineId: 'machine-local',
        getMetadata: () => metadata,
        updateMetadata: async update => { metadata = update(metadata); },
        readContext: async () => ({ credentials, rawSession: raw, metadata, mode: 'plain', ctx: null }),
        runRequest: async operation => await operation(),
        isFeatureEnabled: async () => true,
        getAccountSettings: () => accountSettingsParse({ usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } }),
      });
      const events: AgentSessionRuntimeEvent[] = [];
      const lifecycle = createSessionTurnLifecycle({ agentId: 'codex', session: {
        sessionId,
        // Home persistence is an external boundary. Its projection is updated from
        // actual canonical lifecycle mutations, including the classified failure.
        enqueueSessionTurnMutation: async mutation => {
          if (!('turnId' in mutation)) return;
          raw.latestTurnId = mutation.turnId;
          raw.latestTurnStatusObservedAt = mutation.observedAt;
          if (mutation.action === 'begin') raw.latestTurnStatus = 'in_progress';
          if (mutation.action === 'fail') { raw.latestTurnStatus = 'failed'; raw.lastRuntimeIssue = mutation.issue; }
          if (mutation.action === 'complete') raw.latestTurnStatus = 'completed';
        },
      },
      // This is the public terminal-acceptance hook installed by the host Session;
      // ApiSessionClient hook installation is covered separately by its owner tests.
      onAcceptedTurnFailure: async (_event, issue) => await recovery.observeFailure(issue),
      });
      const session = await native.openConfiguredSession();
      const subscription = session.watch(input => {
        const event = AgentSessionRuntimeEventSchema.parse(input);
        events.push(event);
        lifecycle.observeRuntimeEvent(event);
      });
      let delivered: Promise<unknown> | undefined;
      const pendingBodies: Array<Parameters<typeof enqueuePendingQueueV2MessageViaHttp>[0]['body']> = [];
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
          mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
          recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
        } };
        if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: {
          session: { ...raw, metadata: JSON.stringify(metadata) },
        } };
        const turnRead = answerLatestTurnInputsRead(String(url), sessionId, raw.latestTurnId!);
        if (turnRead) return turnRead;
        throw new Error(`Unexpected Home read: ${url}`);
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url, input: unknown) => {
        if (!String(url).endsWith(`/v2/sessions/${sessionId}/pending`)) throw new Error(`Unexpected Home write: ${url}`);
        // Axios is the external HTTP boundary. Read the actual authored envelope
        // with its canonical schema before delivering its admitted Pending input.
        const body = input as Parameters<typeof enqueuePendingQueueV2MessageViaHttp>[0]['body'];
        pendingBodies.push(body);
        if (!('content' in body)) throw new Error('Expected plain Pending content');
        const content = SessionMessageContentSchema.parse(body.content);
        if (content.t !== 'plain') throw new Error('Expected a plain Pending continuation');
        const message = UserMessageSchema.parse(content.v);
        delivered = session.send({ inputIds: [body.localId], input: { text: message.content.text },
          delivery: { kind: 'newTurn', turnId: 'continued-turn' } });
        return { status: 200, data: { didWrite: true, terminal: false } };
      });
      try {
        await expect(session.send({ inputIds: ['interrupted-input'], input: { text: 'Do the interrupted work' },
          delivery: { kind: 'newTurn', turnId: 'interrupted-turn' } })).resolves.toMatchObject({ status: 'admitted' });
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-failed', turnId: 'interrupted-turn' })));
        await lifecycle.drainAcceptedLifecycle();
        expect(raw.lastRuntimeIssue).toMatchObject({ source: 'usage_limit', usageLimit: { recoverability: 'wait' } });
        await vi.waitFor(() => expect(delivered).toBeDefined());
        await expect(delivered).resolves.toMatchObject({ status: 'admitted' });
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: 'continued-turn' })));
        await lifecycle.drainAcceptedLifecycle();
        expect(raw.latestTurnStatus).toBe('completed');
        expect(pendingBodies).toEqual([expect.objectContaining({
          requestedAction: { v: 1, kind: 'send_now' },
        })]);
        expect(pendingBodies[0]).not.toHaveProperty('deliveryMode');
        const turns = native.requests.filter(request => request.method === 'turn/start');
        expect(turns).toHaveLength(2);
        expect(turns[1]).toMatchObject({ params: { threadId: 'fresh-thread',
          input: [{ type: 'text', text: 'Usage limits are lifted. Continue where you left off.' }],
        } });
        expect(native.requests.filter(request => request.method === 'thread/resume')).toEqual([]);
      } finally {
        recovery.dispose();
        subscription.dispose();
        await lifecycle.drainAcceptedLifecycle();
      }
    }, {
      onTurnStart: ({ socket, params, turnId }) => {
        const error = turnId === 'provider-turn-1' ? {
          message: 'Usage limit reached', codexErrorInfo: 'UsageLimitExceeded', resetsAt: resetAt, additionalDetails: null,
        } : undefined;
        socket.send(JSON.stringify({ method: 'turn/completed', params: { threadId: params.threadId,
          turn: { id: turnId, status: error ? 'failed' : 'completed', ...(error ? { error } : {}) },
        } }));
      },
    });
  });
});
