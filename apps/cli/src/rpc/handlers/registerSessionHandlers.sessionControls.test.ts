import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { Metadata } from '@/api/types';
import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import { createSessionClientTranscriptApi } from '@/api/session/client/transcript/sessionClientTranscriptApi';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { COMPOSER_SOURCE_REF_PRIVATE_META_FIELD_V1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import {
  SessionPendingMessageComposerAdmissionPrepareRequestV1Schema,
  SessionUsageLimitRecoveryV1Schema,
  SessionRuntimeIssueV1Schema,
} from '@happier-dev/protocol';
import { registerSessionHandlers } from './registerSessionHandlers';
import type { SessionRuntimeControls } from './sessionControls';

async function loadRegisterSessionHandlers() {
  // This harness represents a Session client; machine registration has its own scope contract test.
  return (...[registrar, workingDirectory, options]: Parameters<typeof registerSessionHandlers>) =>
    registerSessionHandlers(registrar, workingDirectory, {
      ...options,
      sessionId: options?.sessionId ?? 'session-1',
    });
}

function createRegistrar(): { handlers: Map<string, RpcHandler>; registrar: RpcHandlerRegistrar } {
  const handlers = new Map<string, RpcHandler>();
  return {
    handlers,
    registrar: {
      registerHandler(method, handler) {
        handlers.set(method, handler);
      },
    },
  };
}

describe('registerSessionHandlers session controls', () => {
  it('uses the work-state snapshot’s private Session title', async () => {
    const { handlers, registrar } = createRegistrar();
    const register = await loadRegisterSessionHandlers();
    const workState = { v: 1 as const, backendId: 'codex', updatedAt: 400,
      items: [{ id: 'item-private-id', kind: 'task' as const, origin: 'happier' as const,
        status: 'blocked' as const, title: 'Resolve a conflict', updatedAt: 400 }] };
    const getSessionMetadata = vi.fn(() => ({ path: '/repo', host: 'a-host', machineId: 'machine-1',
      homeDir: '/tmp', happyHomeDir: '/tmp/.happier', happyLibDir: '/tmp/.happier/lib', happyToolsDir: '/tmp/.happier/tools',
      summary: { text: 'Incident response', updatedAt: 400 }, sessionWorkStateV1: workState }));
    register(registrar, '/tmp', { getSessionMetadata });
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_WORK_STATE_GET)?.({})).resolves.toMatchObject({
      workState, sessionTitle: 'Incident response',
    });
    expect(getSessionMetadata).toHaveBeenCalledOnce();
  });

  it('observes through the same transitioning Session controls and settles a lost custody wait', async () => {
    const { handlers, registrar } = createRegistrar();
    const register = await loadRegisterSessionHandlers();
    const { applySessionRuntimeControls } = await import('@/api/session/sessionRuntimeControls');
    type Controls = Parameters<typeof applySessionRuntimeControls>[0];
    const controls: Controls = {};
    const demand = new AbortController();
    const observed = { status: 'unavailable', code: 'vendor_history_not_entitled' } as const;
    const wait = vi.fn(async () => {
      if (demand.signal.aborted) return false;
      applySessionRuntimeControls(controls, { observeCloudTranscript: async () => observed });
      return true;
    });
    register(registrar, '/tmp', { sessionRuntimeControls: controls, waitForSessionRuntimeControls: wait });
    const handler = handlers.get(SESSION_RPC_METHODS.SESSION_CLOUD_TRANSCRIPT_OBSERVE_V1);
    if (!handler) throw new Error('Session observation is not registered');
    await expect(handler({}, { signal: demand.signal })).resolves.toEqual(observed);
    expect(wait).toHaveBeenCalledOnce();
    applySessionRuntimeControls(controls, null);
    demand.abort();
    await expect(handler({}, { signal: demand.signal })).resolves.toEqual({ status: 'unavailable', code: 'target_unavailable' });
  });

  it.each(['get', 'set', 'clear'] as const)('retains content-free native Goal error details through %s RPC', async operation => {
    const { registerSessionControlHandlers } = await import('./sessionControls');
    const { handlers, registrar } = createRegistrar();
    const details = { stage: `thread/goal/${operation}`, errorClass: 'JsonRpcApplicationError', errorCode: '-32600' };
    // The runtime-control port is the external Agent process boundary.
    const failure = async () => ({ ok: false, errorCode: 'external_goal_failed', error: 'external_goal_failed',
      details: { ...details, privateText: 'PRIVATE_TOKEN' }, goalControlFailure: { phase: 'native_effect' } });
    registerSessionControlHandlers(registrar, {
      sessionRuntimeControls: { refreshGoal: failure, setGoal: failure, clearGoal: failure },
    });
    const method = operation === 'get' ? SESSION_RPC_METHODS.SESSION_GOAL_GET
      : operation === 'set' ? SESSION_RPC_METHODS.SESSION_GOAL_SET : SESSION_RPC_METHODS.SESSION_GOAL_CLEAR;
    const result = await handlers.get(method)?.(operation === 'set' ? { objective: 'Keep Goal' } : {});
    expect(result).toMatchObject({ ok: false, errorCode: 'external_goal_failed', details,
      goalControlFailure: { phase: 'native_effect' } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_TOKEN');
    details.errorCode = 'PRIVATE_TOKEN';
    const unknownCode = await handlers.get(method)?.(operation === 'set' ? { objective: 'Keep Goal' } : {});
    expect(unknownCode).toMatchObject({ details: { stage: details.stage,
      errorClass: details.errorClass, errorCode: null } });
    expect(JSON.stringify(unknownCode)).not.toContain('PRIVATE_TOKEN');
  });

  it.each(['current', 'new', 'no_issue', 'unavailable'] as const)(
    'qualifies a live Check Now against the action-time public issue (%s)', async (observation) => {
      const { registerSessionControlHandlers } = await import('./sessionControls');
      const { handlers, registrar } = createRegistrar();
      const checkRuntimeAuthUsageLimitRecovery = vi.fn(async () => ({ ok: true, status: 'waiting' }));
      const checkUsageLimitRecoveryNow = vi.fn(async () => ({ ok: true, status: 'ready' }));
      registerSessionControlHandlers(registrar, {
        isUsageLimitRecoveryEnabled: () => true,
        getSessionMetadata: () => ({ path: '/repo', host: 'test-host', machineId: 'machine-1',
          homeDir: '/tmp', happyHomeDir: '/tmp/.happier', happyLibDir: '/tmp/.happier/lib', happyToolsDir: '/tmp/.happier/tools',
          sessionUsageLimitRecoveryV1: SessionUsageLimitRecoveryV1Schema.parse({
            v: 1, status: 'waiting', issueFingerprint: 'usage-limit:codex:turn-1:1000:5000',
            armedAtMs: 1_000, resetAtMs: 5_000, nextCheckAtMs: 5_000, attemptCount: 0,
            maxAttempts: 3, lastProbeError: null, selectedAuth: { kind: 'native' },
            runtimeAuthRecoveryAttemptId: 'old-attempt',
          }),
        }),
        // This callback is the authenticated relay read boundary; routing below it stays real.
        readCurrentUsageLimitRecoveryIssue: async () => {
          if (observation === 'unavailable') throw new Error('relay unavailable');
          if (observation === 'no_issue') return null;
          return SessionRuntimeIssueV1Schema.parse({
            v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
            agentId: 'codex', agentTurnId: 'turn-1', occurredAt: observation === 'new' ? 2_000 : 1_000,
            usageLimit: { v: 1, resetAtMs: 5_000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
          });
        },
        sessionRuntimeControls: { checkUsageLimitRecoveryNow }, checkRuntimeAuthUsageLimitRecovery,
      });
      const result = await handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW)?.({ sessionId: 'session-1' });
      expect(result).toMatchObject(observation === 'unavailable'
        ? { ok: false, status: 'session_unreachable' }
        : { ok: true, status: observation === 'new' ? 'ready' : 'waiting' });
      expect(checkRuntimeAuthUsageLimitRecovery.mock.calls.length).toBe(observation === 'current' || observation === 'no_issue' ? 1 : 0);
      expect(checkUsageLimitRecoveryNow.mock.calls.length).toBe(observation === 'new' ? 1 : 0);
    },
  );

  it('routes a daemon-owned live check through daemon custody before native Agent recovery', async () => {
    const { registerSessionControlHandlers } = await import('./sessionControls');
    const { handlers, registrar } = createRegistrar();
    const checkRuntimeAuthUsageLimitRecovery = vi.fn(async () => ({ ok: true, status: 'waiting' }));
    const checkUsageLimitRecoveryNow = vi.fn(async () => ({ ok: true, status: 'ready' }));
    registerSessionControlHandlers(registrar, {
      isUsageLimitRecoveryEnabled: () => true,
      getSessionMetadata: () => ({ path: '/repo', host: 'test-host', machineId: 'machine-1',
        homeDir: '/tmp', happyHomeDir: '/tmp/.happier', happyLibDir: '/tmp/.happier/lib', happyToolsDir: '/tmp/.happier/tools',
        sessionUsageLimitRecoveryV1: SessionUsageLimitRecoveryV1Schema.parse({
          v: 1, status: 'waiting', resumePromptMode: 'standard', issueFingerprint: 'usage-limit:live-check',
          armedAtMs: 1_000, resetAtMs: 5_000, nextCheckAtMs: 5_000, attemptCount: 0,
          maxAttempts: 3, lastProbeError: null, selectedAuth: { kind: 'native' },
          runtimeAuthRecoveryAttemptId: 'runtime-auth-attempt:live-check',
        }),
      }),
      sessionRuntimeControls: { checkUsageLimitRecoveryNow },
      checkRuntimeAuthUsageLimitRecovery,
    });
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW)?.({
      sessionId: 'session-1', resumePromptMode: 'off',
    })).resolves.toEqual({ ok: true, status: 'waiting', sessionId: 'session-1' });
    expect(checkRuntimeAuthUsageLimitRecovery).toHaveBeenCalledWith({
      sessionId: 'session-1', attemptId: 'runtime-auth-attempt:live-check', resumePromptMode: 'off',
    });
    expect(checkUsageLimitRecoveryNow).not.toHaveBeenCalled();
  });

  it("forwards daemon-kept waits and answers Session-kept waits locally", async () => {
    const { registerSessionControlHandlers } = await import('./sessionControls');
    const { handlers, registrar } = createRegistrar();
    const forwarded: unknown[] = [];
    const unsupported = async () => ({ ok: false, errorCode: 'unsupported_session_runtime_method' });
    let runtimeAuthRecoveryAttemptId: string | undefined = 'runtime-auth-attempt:kept';
    registerSessionControlHandlers(registrar, {
      isUsageLimitRecoveryEnabled: () => true,
      getSessionMetadata: () => ({ path: '/repo', host: 'test-host', machineId: 'machine-1',
        homeDir: '/tmp', happyHomeDir: '/tmp/.happier', happyLibDir: '/tmp/.happier/lib', happyToolsDir: '/tmp/.happier/tools',
        sessionUsageLimitRecoveryV1: SessionUsageLimitRecoveryV1Schema.parse({
          v: 1, status: 'waiting', resumePromptMode: 'standard', issueFingerprint: 'usage-limit:kept',
          armedAtMs: 1_000, resetAtMs: 5_000, nextCheckAtMs: 5_000, attemptCount: 0,
          maxAttempts: 3, lastProbeError: null, selectedAuth: { kind: 'native' },
          ...(runtimeAuthRecoveryAttemptId ? { runtimeAuthRecoveryAttemptId } : {}),
        }),
      }),
      sessionRuntimeControls: { enableUsageLimitWaitResume: unsupported, cancelUsageLimitWaitResume: unsupported },
      forwardUsageLimitWaitToDaemon: async (operation, request) => {
        forwarded.push([operation, request]);
        return { ok: true, status: operation === 'enable' ? 'waiting' : 'cancelled' };
      },
    });
    const enable = () => handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)?.({
      sessionId: 'session-1', issueFingerprint: 'usage-limit:kept' });
    await expect(enable()).resolves.toEqual({ ok: true, status: 'waiting', sessionId: 'session-1' });
    expect(forwarded).toEqual([['enable', { sessionId: 'session-1', issueFingerprint: 'usage-limit:kept' }]]);
    runtimeAuthRecoveryAttemptId = undefined;
    await expect(enable()).resolves.toMatchObject({ ok: false, errorCode: 'unsupported_session_runtime_method' });
    expect(forwarded).toHaveLength(1);
  });

  it.each(['current', 'stale', 'different_session', 'connected_account'] as const)('uses only the addressed live Session’s current native issue for reset credit (%s)', async match => {
    const { handlers, registrar } = createRegistrar();
    const register = await loadRegisterSessionHandlers();
    const consumeUsageLimitResetCredit = vi.fn(async () => ({ ok: true, status: 'ready' }));
    const issueFingerprint = 'usage-limit:codex:turn-1:1000:5000';
    register(registrar, '/tmp', {
      isUsageLimitRecoveryEnabled: () => true,
      readCurrentUsageLimitRecoveryIssue: async () => SessionRuntimeIssueV1Schema.parse({
        v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
        agentId: 'codex', agentTurnId: 'turn-1', occurredAt: 1_000,
        usageLimit: { v: 1, resetAtMs: 5_000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait',
          ...(match === 'connected_account' ? { connectedService: { serviceId: 'openai-codex', profileId: 'work', groupId: null } } : {}) },
      }),
      sessionRuntimeControls: { consumeUsageLimitResetCredit },
    });
    const handler = handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT);
    if (!handler) throw new Error('Reset credit is not registered');
    const result = await handler({
      sessionId: match === 'different_session' ? 'another-session' : 'session-1',
      issueFingerprint: match === 'stale' ? 'usage-limit:codex:turn-0:500:4000' : issueFingerprint,
      resumePromptMode: 'off',
    });
    if (match === 'current') {
      expect(result).toMatchObject({ ok: true, status: 'ready', sessionId: 'session-1' });
      expect(consumeUsageLimitResetCredit).toHaveBeenCalledExactlyOnceWith({
        sessionId: 'session-1', issueFingerprint, resumePromptMode: 'off',
      });
    } else {
      expect(result).toMatchObject({ ok: false,
        errorCode: match === 'different_session' ? 'invalid_parameters' : 'session_usage_limit_recovery_control_issue_mismatch' });
      expect(consumeUsageLimitResetCredit).not.toHaveBeenCalled();
    }
  });

  it('reads opened native goal ownership without invoking provider goal refresh', async () => {
    const { registerSessionControlHandlers } = await import('./sessionControls');
    for (const native of [true, false]) {
      const { handlers, registrar } = createRegistrar();
      const refreshGoal = vi.fn(async () => undefined);
      registerSessionControlHandlers(registrar, { sessionRuntimeControls: native
        ? { refreshGoal, setGoal: async () => undefined, clearGoal: async () => undefined } : {} });
      await expect(handlers.get(SESSION_RPC_METHODS.SESSION_GOAL_GET)?.({ capabilitiesOnly: true }))
        .resolves.toMatchObject({ nativeGoalOwner: native });
      expect(refreshGoal).not.toHaveBeenCalled();
    }
  });
  it('prepares whole Pending input and settles only an explicitly accepted payload', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const admittedAttachment = {
      v: 1 as const,
      instanceId: 'issue-42',
      attachment: { pluginId: 'acme.issues', localId: 'issue' },
      key: '42',
      value: { issueId: 43, prepared: true },
      presentation: { label: 'Issue #43', typeLabel: 'Issue' },
    };
    const preparedAttachment = { ...admittedAttachment, content: { kind: 'sessionMedia' as const, mediaId: 'media-42' } };
    const sourceComposerRef = { kind: 'pendingMessage' as const, sessionId: 'session-1', localId: 'pending-original' };
    const handle = {
      v: 1 as const, id: 'prepared-child', executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
      owner: admittedAttachment.attachment, mediaKind: 'image' as const, mimeType: 'image/png' as const,
      name: 'issue.png', sizeBytes: 42, sha256: 'a'.repeat(64),
    };
    const stagedMediaReleaseIntents = [
      { handle, executionTarget: handle.executionTarget, owner: handle.owner,
        claimant: { composer: { kind: 'session' as const, sessionId: 'session-1' }, attachmentInstanceId: admittedAttachment.instanceId } },
      { handle: { ...handle, id: 'prepared-source' }, executionTarget: handle.executionTarget, owner: handle.owner,
        claimant: { composer: sourceComposerRef, attachmentInstanceId: admittedAttachment.instanceId } },
    ];
    const stagedMediaHandles = stagedMediaReleaseIntents.map(({ handle }) => handle);
    const settled: string[] = [];
    const preparedMeta = {
        happierStructuredInputV1: { v: 1, composerAttachments: [preparedAttachment] },
        happier: {
          kind: 'session_media.v1',
          payload: {
            media: [{
              id: 'media-42',
              role: 'input',
              category: 'attachment',
              mediaKind: 'image',
              mimeType: 'image/png',
              name: 'issue.png',
              path: '.happier/uploads/issue.png',
              sizeBytes: 42,
              sha256: 'a'.repeat(64),
              origin: { source: 'user-upload' },
            }],
          },
        },
    };
    let daemonTransformPayload: Record<string, unknown> | undefined;
    const transcriptApi = createSessionClientTranscriptApi({
      token: 'token',
      sessionId: 'session-1',
      outboundShapeLogger: { log: () => undefined },
      getSocket: () => ({ connected: false, emit: () => undefined }),
      getLatestTurnSnapshot: () => null,
      getSessionConnectionSupervisor: () => null,
      getMetadataSnapshot: () => null,
      updateAgentState: async () => undefined,
      updateMetadata: async () => undefined,
      enqueueCommittedTranscriptMessage: async () => ({ persisted: true, delivered: false }),
      enqueueCommittedVoiceAgentTranscriptTurn: async () => ({ persisted: true, delivered: true }),
      usageObservationPublisher: { publish: async () => undefined },
      buildOutboundSessionMessagePayload: (content) => ({ t: 'plain', v: content }),
      toolCallCanonicalNameByProviderAndId: new Map(),
      permissionToolCallRawInputByProviderAndId: new Map(),
      toolCallInputByProviderAndId: new Map(),
      admitSessionUserMessage: async ({ localId }) => ({ status: 'accepted', localId }),
      findPersistedSessionUserMessageAdmission: async () => null,
      getTranscriptQueryContext: () => ({
        encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy', encryptionMode: 'e2ee',
      }),
      // The daemon transport is the boundary; transcript preparation and
      // structured-input admission below the Session RPC stay real.
      transformSessionInputBeforeCommit: async (payload) => {
        daemonTransformPayload = payload;
        return {
          transformed: { ...payload, text: 'prepared text', meta: preparedMeta, preparedComposerAttachments: [preparedAttachment] },
          settlement: {
            onAccepted: () => { settled.push('accepted'); },
            onDefinitiveAdmissionFailure: () => { settled.push('abandoned'); },
            stagedMediaHandles,
            stagedMediaReleaseIntents,
            workingDirectory: '/workspace',
            createdWorkspaceRelativePaths: [],
          },
        };
      },
    });
    const acceptPendingMessageComposerAdmission = vi.fn<NonNullable<SessionRuntimeControls['acceptPendingMessageComposerAdmission']>>(async () => undefined);

    registerSessionHandlers(registrar, process.cwd(), {
      sessionRuntimeControls: {
        preparePendingMessageComposerAdmission: transcriptApi.preparePendingMessageComposerAdmission,
        acceptPendingMessageComposerAdmission,
      },
    });

    const prepareRequest = {
      localId: 'pending-successor-1',
      text: 'draft text',
      structuredInput: { v: 1 as const, composerAttachments: [admittedAttachment] },
      sourceComposerRef,
    };
    expect(SessionPendingMessageComposerAdmissionPrepareRequestV1Schema.safeParse(prepareRequest))
      .toMatchObject({ success: true });
    await expect(handlers.get(
      SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1,
    )?.(prepareRequest)).resolves.toEqual({
      ok: true,
      text: 'prepared text',
      structuredInput: { v: 1, composerAttachments: [preparedAttachment] },
      stagedMediaHandles,
      stagedMediaReleaseIntents,
      sessionMediaCleanup: { workingDirectory: '/workspace', createdWorkspaceRelativePaths: [] },
      sessionMediaMetadata: {
        key: 'happier',
        envelope: {
          kind: 'session_media.v1',
          payload: {
            media: [{
              id: 'media-42',
              role: 'input',
              category: 'attachment',
              mediaKind: 'image',
              mimeType: 'image/png',
              name: 'issue.png',
              path: '.happier/uploads/issue.png',
              sizeBytes: 42,
              sha256: 'a'.repeat(64),
              origin: { source: 'user-upload' },
            }],
          },
        },
      },
    });
    expect(daemonTransformPayload).toMatchObject({
      sessionId: 'session-1',
      localId: 'pending-successor-1',
      text: 'draft text',
      meta: {
        happierStructuredInputV1: prepareRequest.structuredInput,
        [COMPOSER_SOURCE_REF_PRIVATE_META_FIELD_V1]: prepareRequest.sourceComposerRef,
      },
    });
    expect(acceptPendingMessageComposerAdmission).not.toHaveBeenCalled();
    expect(settled).toEqual([]);

    const abandoned = SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ABANDONED_V1;
    const settlementRequest = { sessionId: 'session-1', localId: 'pending-successor-1',
      structuredInput: { v: 1, composerAttachments: [admittedAttachment] }, stagedMediaHandles, stagedMediaReleaseIntents };
    const sessionMediaCleanup = { workingDirectory: '/elsewhere',
      createdWorkspaceRelativePaths: ['.happier/session-media/messages/other.png'] };
    // Only what this Session prepared for exactly this message is taken back; the folder and names in the request count for nothing.
    for (const other of [{ localId: 'another-message' }, { stagedMediaHandles: [] }]) {
      await expect(handlers.get(abandoned)?.({ ...settlementRequest, ...other, sessionMediaCleanup })).resolves.toEqual({ ok: true });
    }
    expect(settled).toEqual([]);
    for (let repeat = 0; repeat < 2; repeat += 1) {
      await expect(handlers.get(abandoned)?.({ ...settlementRequest, sessionMediaCleanup })).resolves.toEqual({ ok: true });
    }
    expect(settled).toEqual(['abandoned']);

    await handlers.get(SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1)?.(prepareRequest);
    await expect(handlers.get(
      SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ACCEPTED_V1,
    )?.(settlementRequest)).resolves.toEqual({ ok: true });
    const [acceptedRequest, settlement] = acceptPendingMessageComposerAdmission.mock.calls[0]!;
    expect(acceptedRequest).toEqual(settlementRequest);
    await settlement!.onAccepted();
    // The message has its files now, so they can't be taken back.
    await expect(handlers.get(abandoned)?.({ ...settlementRequest, sessionMediaCleanup })).resolves.toEqual({ ok: true });
    expect(settled).toEqual(['abandoned', 'accepted']);
  });

  it('routes goal RPCs to runtime goal controls and returns current work state', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const refreshGoal = vi.fn(async () => {});
    const setGoal = vi.fn(async () => {});
    const clearGoal = vi.fn(async () => {});
    const workState = {
      v: 1,
      backendId: 'codex',
      updatedAt: 1,
      items: [
        {
          id: 'goal:thread-1',
          kind: 'goal',
          origin: 'vendor',
          status: 'active',
          title: 'Ship goal controls',
          updatedAt: 1,
        },
      ],
      primaryItemId: 'goal:thread-1',
    };

    registerSessionHandlers(registrar, process.cwd(), {
      getSessionMetadata: () => ({
        path: process.cwd(),
        host: 'test-host',
        homeDir: '/tmp',
        happyHomeDir: '/tmp/.happier',
        happyLibDir: '/tmp/.happier/lib',
        happyToolsDir: '/tmp/.happier/tools',
        sessionWorkStateV1: workState,
      }) as Metadata & { sessionWorkStateV1: typeof workState },
      sessionRuntimeControls: {
        refreshGoal,
        setGoal,
        clearGoal,
      },
    });

    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_GOAL_GET)?.({})).resolves.toEqual({ workState });
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_GOAL_SET)?.({
      objective: '  Ship native goal  ',
      status: 'paused',
      tokenBudget: 1200,
    })).resolves.toEqual({ workState });
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_GOAL_CLEAR)?.({})).resolves.toEqual({ workState });

    expect(refreshGoal).toHaveBeenCalledTimes(1);
    expect(setGoal).toHaveBeenCalledWith('Ship native goal', {
      status: 'paused',
      tokenBudget: 1200,
    });
    expect(clearGoal).toHaveBeenCalledTimes(1);
  });

  it('refuses automated completion of a live Goal without the current evidence and revision', async () => {
    const { registerSessionControlHandlers } = await import('./sessionControls');
    const { completeSessionGoalByPersonV1, completeSessionGoalWithReviewsV1, writeSessionGoalConditionFieldsV1 } = await import('@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge');
    const { handlers, registrar } = createRegistrar();
    const condition = { kind: 'qualitative', id: 'check', name: 'Checkout',
      words: 'Checkout works.', mustStay: false, proof: 'self' };
    const goal = { id: 'goal:thread-1', kind: 'goal', origin: 'vendor', status: 'active', title: 'Ship checkout',
      updatedAt: 1, revision: 'goal-1', conditions: [condition] };
    const setGoal = vi.fn(async () => {});
    const clearGoal = vi.fn(async (_options?: unknown): Promise<unknown> => undefined);
    let metadata: Record<string, unknown> = {
      sessionWorkStateV1: { v: 1, backendId: 'codex', updatedAt: 1, items: [goal] },
    };
    registerSessionControlHandlers(registrar, {
      getSessionMetadata: () => metadata as Metadata,
      sessionRuntimeControls: { setGoal, clearGoal },
      goalConditionWriter: {
        canWriteOwnerMetadata: () => true,
        canWriteGoalConditions: () => true,
        updateGoalConditions: async request => {
          const saved = 'metReviewConditionIds' in request
              ? completeSessionGoalWithReviewsV1(metadata, request.expectedRevision, request.metReviewConditionIds, 2)
            : 'completeByPerson' in request
              ? completeSessionGoalByPersonV1(metadata, request.expectedRevision, 2)
              : writeSessionGoalConditionFieldsV1(metadata, request, 2);
          if (!saved.ok) return saved;
          metadata = saved.metadata;
          return { workState: saved.workState };
        },
      },
    });
    const automate = { signal: new AbortController().signal, callerAuthority: 'account_automation' as const };
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_GOAL_SET)!({ status: 'complete' }, automate))
      .resolves.toMatchObject({ ok: false, errorCode: 'goal_conditions_open' });
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_GOAL_SET_IF_CURRENT)!({
      status: 'complete', expectedRevision: 'goal-1',
    }, automate)).resolves.toMatchObject({ ok: false, errorCode: 'goal_conditions_open' });
    // A JSON claim is never a present-person credential.
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_GOAL_SET)!({
      status: 'complete', completeByPerson: true,
    }, automate)).resolves.toMatchObject({ ok: false, errorCode: 'goal_conditions_open' });
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_GOAL_SET)!({ status: 'complete' }, {
      ...automate, callerAuthority: 'present_user',
    })).resolves.toMatchObject({ workState: { items: [{ status: 'complete', completedAt: 2, conditions: [condition] }] } });
    expect(metadata.sessionWorkStateV1).toMatchObject({ items: [expect.not.objectContaining({ conditionAnswers: expect.anything() })] });
    expect(setGoal).not.toHaveBeenCalled();
    // The refused automations never reach the Agent. The person's Finish does: with its own Goal still
    // open, Codex would keep working on what the person has finished.
    expect(clearGoal.mock.calls).toEqual([[{ keepsFinishedGoal: expect.objectContaining({ id: goal.id, title: goal.title }) }]]);

    // The saved Finish stands when the Agent can't be told, and the failure is reported beside it.
    metadata = { sessionWorkStateV1: { v: 1, backendId: 'codex', updatedAt: 1, items: [goal] } };
    clearGoal.mockResolvedValueOnce({ ok: false, error: 'gone', errorCode: 'codex_goal_thread_unavailable' });
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_GOAL_SET)!({ status: 'complete' }, {
      ...automate, callerAuthority: 'present_user',
    })).resolves.toMatchObject({ workState: { items: [{ status: 'complete' }] }, agentGoalFailure: 'codex_goal_thread_unavailable' });

    // The yes that reaches the Goal is told to the Agent the same way. A yes that leaves it open isn't.
    clearGoal.mockClear();
    const person = { ...automate, callerAuthority: 'present_user' as const, actingAccountId: 'person' };
    const looked = { ...condition, id: 'looked', proof: 'person' };
    const say = () => handlers.get(SESSION_RPC_METHODS.SESSION_GOAL_SET_CONDITIONS)!({
      conditionAnswer: { conditionId: looked.id, revision: 'goal-1', answer: 'yes' } }, person);
    metadata = { sessionWorkStateV1: { v: 1, backendId: 'codex', updatedAt: 1, items: [{ ...goal, conditions: [condition, looked] }] } };
    await expect(say()).resolves.toMatchObject({ workState: { items: [{ status: 'active' }] } });
    expect(clearGoal).not.toHaveBeenCalled();
    metadata = { sessionWorkStateV1: { v: 1, backendId: 'codex', updatedAt: 1, items: [{ ...goal, conditions: [looked] }] } };
    await expect(say()).resolves.toMatchObject({ workState: { items: [{ status: 'complete' }] } });
    expect(clearGoal.mock.calls).toEqual([[{ keepsFinishedGoal: expect.objectContaining({ id: goal.id, title: goal.title }) }]]);

    // An Agent can finish a Goal that only its Review held open, and the Agent's own Goal ends with it. A host that
    // can't read Reviews leaves it open.
    clearGoal.mockClear();
    const reviewed = { ...condition, id: 'reviewed', proof: 'independent', source: { kind: 'review', round: { reviewId: 'review', roundOrdinal: 1 } } };
    metadata = { sessionWorkStateV1: { v: 1, backendId: 'codex', updatedAt: 1, items: [{ ...goal, conditions: [reviewed] }] } };
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_GOAL_SET_IF_CURRENT)!({ status: 'complete', expectedRevision: 'goal-1' }, automate))
      .resolves.toMatchObject({ ok: false, errorCode: 'goal_conditions_open' });
    expect(clearGoal).not.toHaveBeenCalled();
  });

  it('finishes a Goal without conditions for an Agent whose own control cannot', async () => {
    const { registerSessionControlHandlers } = await import('./sessionControls');
    const { completeSessionGoalByPersonV1, completeSessionGoalWithReviewsV1 } = await import('@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge');
    const { handlers, registrar } = createRegistrar();
    const goal = { id: 'goal:thread-1', kind: 'goal', origin: 'vendor', status: 'active', title: 'Tidy up', updatedAt: 1, revision: 'goal-1' };
    const condition = { kind: 'qualitative', id: 'check', name: 'Checkout', words: 'Checkout works.', mustStay: false, proof: 'self' };
    const open = (fields: object = {}) => ({ sessionWorkStateV1: { v: 1, backendId: 'claude', updatedAt: 1, items: [{ ...goal, ...fields }] } });
    let metadata: Record<string, unknown> = open();
    const finishedBy: string[] = [];
    const clearGoal = vi.fn(async (_options?: unknown): Promise<unknown> => undefined);
    const prepareNativeGoalOwner = vi.fn(async () => {});
    registerSessionControlHandlers(registrar, {
      getSessionMetadata: () => metadata as Metadata,
      // Claude's own control takes only a new objective.
      sessionRuntimeControls: { clearGoal, prepareNativeGoalOwner,
        setGoal: async () => ({ ok: false, status: 'unsupported', errorCode: 'external_goal_mutation_unsupported', error: 'unsupported' }) },
      goalConditionWriter: {
        canWriteOwnerMetadata: () => true,
        canWriteGoalConditions: () => true,
        updateGoalConditions: async request => {
          if (!('metReviewConditionIds' in request) && !('completeByPerson' in request)) throw new Error('Not a finish');
          finishedBy.push('completeByPerson' in request ? 'person' : 'agent');
          const saved = 'completeByPerson' in request ? completeSessionGoalByPersonV1(metadata, request.expectedRevision, 2)
            : completeSessionGoalWithReviewsV1(metadata, request.expectedRevision, request.metReviewConditionIds, 2);
          if (!saved.ok) return saved;
          metadata = saved.metadata;
          return { workState: saved.workState };
        },
      },
    });
    const set = handlers.get(SESSION_RPC_METHODS.SESSION_GOAL_SET)!;
    const agent = { signal: new AbortController().signal, callerAuthority: 'account_automation' as const,
      sessionActionOrigin: { v: 1 as const, requestId: 'request-1', sourceTurnId: 'turn-1', callerPermissionMode: null,
        caller: { kind: 'session' as const, sessionId: 'session-1', turnDepth: 0, starterDepth: 0 } } };

    await expect(set({ status: 'complete' }, agent)).resolves.toMatchObject({ workState: { items: [{ status: 'complete', completedAt: 2 }] } });
    expect(finishedBy).toEqual(['agent']);
    expect(clearGoal.mock.calls).toEqual([[{ keepsFinishedGoal: expect.objectContaining({ id: goal.id, title: goal.title }) }]]);
    expect(prepareNativeGoalOwner).not.toHaveBeenCalled();

    // Everything else the Agent's control can't do stays unsupported, also beside a finish.
    metadata = open();
    for (const request of [{ status: 'paused' }, { objective: 'Something else' }, { tokenBudget: 5 },
      { status: 'complete', objective: 'Something else' }, { status: 'complete', tokenBudget: 5 }]) {
      await expect(set(request, agent), JSON.stringify(request)).resolves.toMatchObject({ ok: false, errorCode: 'external_goal_mutation_unsupported' });
    }
    metadata = open({ conditions: [condition] });
    await expect(set({ status: 'complete' }, agent)).resolves.toMatchObject({ ok: false, errorCode: 'goal_conditions_open' });
    expect(metadata).toMatchObject(open());
    expect(finishedBy).toEqual(['agent']);

    await expect(set({ status: 'complete' }, { signal: agent.signal, callerAuthority: 'present_user' }))
      .resolves.toMatchObject({ workState: { items: [{ status: 'complete' }] } });
    expect(finishedBy).toEqual(['agent', 'person']);
  });

  it('acknowledges guarded completion of a Goal already settled by native evidence', async () => {
    const { registerSessionControlHandlers } = await import('./sessionControls');
    const { mergeSessionWorkStateMetadataV1, withCheckedCondition, writeSessionGoalCheckAnswersV1 } = await import('@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge');
    const { handlers, registrar } = createRegistrar();
    const condition = { kind: 'qualitative', id: 'check', name: 'Checkout',
      words: 'Checkout works.', mustStay: false, proof: 'self' } as const;
    const goal = { id: 'goal:thread-1', kind: 'goal', origin: 'vendor', status: 'complete', title: 'Ship checkout',
      updatedAt: 1, conditions: [condition] } as const;
    const claimed = mergeSessionWorkStateMetadataV1({ metadata: {},
      nextOwned: { v: 1, backendId: 'claude', updatedAt: 1, items: [{ ...goal, conditions: [condition] }] },
    });
    const revision = claimed.sessionWorkStateV1.items[0]?.revision;
    if (typeof revision !== 'string') throw new Error('Goal revision unavailable');
    const answer = withCheckedCondition({ conditionId: condition.id, revision, verdict: 'met',
      invocation: { runId: 'run', invocationRecordId: 'check', invocationAttempt: '0' },
    }, condition);
    const reached = writeSessionGoalCheckAnswersV1(claimed, { goalId: goal.id, revision, answers: [answer] }, 2);
    if (!reached.ok) throw new Error('Goal evidence publication failed');
    const setGoal = vi.fn(async () => ({ ok: false, errorCode: 'session_goal_control_unsupported', error: 'unsupported' }));
    registerSessionControlHandlers(registrar, {
      getSessionMetadata: () => reached.metadata as Metadata,
      sessionRuntimeControls: { setGoal },
    });
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_GOAL_SET_IF_CURRENT)!({
      status: 'complete', expectedRevision: revision,
    }, { signal: new AbortController().signal, callerAuthority: 'account_automation' })).resolves.toMatchObject({
      workState: { items: [{ revision, providerStatus: 'complete', status: 'complete' }] },
    });
    expect(setGoal).not.toHaveBeenCalled();
  });

  it('routes catalog and inline review RPCs to runtime controls', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const listVendorPlugins = vi.fn(async () => ({
      vendorPlugins: [{ vendorPluginRef: 'plugin://gmail@openai-curated', name: 'gmail' }],
    }));
    const listSkills = vi.fn(async () => ({
      skills: [{ name: 'reviewer', origin: 'codex_native' }],
    }));
    const startInlineReview = vi.fn(async () => ({ ok: true, reviewTurnId: 'turn-review-native' }));

    registerSessionHandlers(registrar, process.cwd(), {
      sessionRuntimeControls: {
        listVendorPlugins,
        listSkills,
        startInlineReview,
      },
    });

    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_VENDOR_PLUGIN_CATALOG_LIST)?.({ cwd: ' /override ' })).resolves.toEqual({
      vendorPlugins: [{ vendorPluginRef: 'plugin://gmail@openai-curated', name: 'gmail' }],
    });
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_SKILL_CATALOG_LIST)?.({ cwd: '/override ' })).resolves.toEqual({
      skills: [{ name: 'reviewer', origin: 'codex_native' }],
    });

    const reviewRequest = {
      reviewers: [{ kind: 'engine', engineId: 'codex' }],
      instructions: 'Check correctness.',
      runLocation: 'current_session',
      changeType: 'uncommitted',
      base: { kind: 'none' },
    };
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_REVIEW_START_INLINE)?.(reviewRequest)).resolves.toEqual({
      ok: true,
      reviewTurnId: 'turn-review-native',
    });

    expect(listVendorPlugins).toHaveBeenCalledWith({ cwd: '/override' });
    expect(listSkills).toHaveBeenCalledWith({ cwd: '/override ' });
    expect(startInlineReview).toHaveBeenCalledWith(reviewRequest);
  });

  it('routes connected-service auth invalidation RPCs to runtime controls', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const invalidateConnectedServiceAuthTransports = vi.fn(async () => undefined);

    registerSessionHandlers(registrar, process.cwd(), {
      sessionRuntimeControls: {
        invalidateConnectedServiceAuthTransports,
      },
    });

    await expect(
      handlers.get(SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_INVALIDATE_TRANSPORTS)?.({}),
    ).resolves.toEqual({ ok: true });

    expect(invalidateConnectedServiceAuthTransports).toHaveBeenCalledTimes(1);
  });

  it('routes generic connected-service auth apply and identity RPCs to runtime controls', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const applyConnectedServiceAuthGeneration = vi.fn(async () => ({
      ok: true,
      appliedVia: 'direct_live_hot_auth',
      activeAccountId: 'acct_1',
      recovery: { status: 'resumed' },
    }));
    const readConnectedServiceRuntimeIdentity = vi.fn(async () => ({
      ok: true,
      serviceId: 'openai-codex',
      identity: {
        strategy: 'provider_account_id',
        proofStrength: 'exact',
        providerAccountId: 'acct_1',
      },
    }));

    registerSessionHandlers(registrar, process.cwd(), {
      sessionRuntimeControls: {
        applyConnectedServiceAuthGeneration,
        readConnectedServiceRuntimeIdentity,
      },
    });

    await expect(handlers.get('session.connectedServiceAuth.applyGeneration')?.({
      serviceId: ' openai-codex ',
      reason: 'usage_limit',
      expected: { profileId: ' work ', groupId: ' happier ', generation: ' 42 ' },
      authGeneration: {
        kind: 'oauth',
        providerAccountId: 'acct_1',
      },
    })).resolves.toEqual({
      ok: true,
      appliedVia: 'direct_live_hot_auth',
      activeAccountId: 'acct_1',
      recovery: { status: 'resumed' },
    });
    await expect(handlers.get('session.connectedServiceAuth.readRuntimeIdentity')?.({
      serviceId: ' openai-codex ',
      reason: 'same_provider_account_exhausted',
      requireExactProof: true,
      expected: { generation: 42 },
    })).resolves.toEqual({
      ok: true,
      serviceId: 'happier.agent.codex/openai-codex',
      identity: {
        strategy: 'provider_account_id',
        proofStrength: 'exact',
        providerAccountId: 'acct_1',
      },
    });

    expect(applyConnectedServiceAuthGeneration).toHaveBeenCalledWith({
      serviceId: 'happier.agent.codex/openai-codex',
      reason: 'usage_limit',
      expected: { profileId: 'work', groupId: 'happier', generation: '42' },
      authGeneration: {
        kind: 'oauth',
        providerAccountId: 'acct_1',
      },
    });
    expect(readConnectedServiceRuntimeIdentity).toHaveBeenCalledWith({
      serviceId: 'happier.agent.codex/openai-codex',
      reason: 'same_provider_account_exhausted',
      requireExactProof: true,
      expected: { generation: 42 },
    });
  });

  it('rejects malformed connected-service auth apply requests before calling runtime controls', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const applyConnectedServiceAuthGeneration = vi.fn(async () => ({ ok: true }));

    registerSessionHandlers(registrar, process.cwd(), {
      sessionRuntimeControls: {
        applyConnectedServiceAuthGeneration,
      },
    });

    await expect(handlers.get('session.connectedServiceAuth.applyGeneration')?.({
      serviceId: 'openai-codex',
      reason: 'usage_limit',
      authGeneration: {},
    })).resolves.toEqual({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(applyConnectedServiceAuthGeneration).not.toHaveBeenCalled();
  });

  it('fails closed when connected-service auth controls return malformed exact proof', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const applyConnectedServiceAuthGeneration = vi.fn(async () => ({
      ok: true,
      appliedVia: 'direct_live_hot_auth',
      verification: {
        proofStrength: 'exact',
        source: 'applied_credential',
      },
    }));
    const readConnectedServiceRuntimeIdentity = vi.fn(async () => ({
      ok: true,
      serviceId: 'openai-codex',
      identity: {
        strategy: 'provider_account_id',
        proofStrength: 'exact',
      },
    }));

    registerSessionHandlers(registrar, process.cwd(), {
      sessionRuntimeControls: {
        applyConnectedServiceAuthGeneration,
        readConnectedServiceRuntimeIdentity,
      },
    });

    await expect(handlers.get('session.connectedServiceAuth.applyGeneration')?.({
      serviceId: 'openai-codex',
      reason: 'usage_limit',
      authGeneration: { kind: 'oauth', providerAccountId: 'acct_1' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'malformed_runtime_control_result',
      error: 'malformed_runtime_control_result',
    });
    await expect(handlers.get('session.connectedServiceAuth.readRuntimeIdentity')?.({
      serviceId: 'openai-codex',
      reason: 'same_provider_account_exhausted',
      requireExactProof: true,
    })).resolves.toEqual({
      ok: false,
      errorCode: 'malformed_runtime_control_result',
      error: 'malformed_runtime_control_result',
    });
  });

  it('freezes legacy materialize-next as a side-effect-free upgrade deferral', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const wakePendingMaterialization = vi.fn();
    registerSessionHandlers(registrar, process.cwd(), { sessionRuntimeControls: { wakePendingMaterialization } });
    await expect(handlers.get('session.pendingQueue.materializeNext')?.({ reconcileWhenEmpty: 'force' })).resolves.toEqual({
      ok: true, didMaterialize: false, result: { type: 'deferred', reason: 'runtime_upgrade_required' },
    });
    expect(wakePendingMaterialization).not.toHaveBeenCalled();
  });

  it('discovers and publishes V1 wake without returning materializer results', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const wakePendingMaterialization = vi.fn();
    registerSessionHandlers(registrar, process.cwd(), { sessionRuntimeControls: { wakePendingMaterialization } });
    await expect(handlers.get('session.pendingQueue.wake.capability.get.v1')?.({})).resolves.toEqual({
      ok: true, capability: 'pending_queue_wake_v1', protocolVersion: 1, method: 'session.pendingQueue.wake.v1',
    });
    await expect(handlers.get('session.pendingQueue.wake.v1')?.({ protocolVersion: 1 })).resolves.toEqual({ ok: true, result: 'wake_published' });
    expect(wakePendingMaterialization).toHaveBeenCalledTimes(1);
  });

  it('routes terminal composer clear RPCs to runtime controls with typed result normalization', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const clearTerminalComposer = vi.fn(async () => ({
      ok: true,
      status: 'cleared',
      sessionId: 'sess_1',
      providerDiagnostic: 'ignored but preserved',
    }));

    registerSessionHandlers(registrar, process.cwd(), {
      sessionRuntimeControls: {
        clearTerminalComposer,
      } as any,
    });

    await expect(handlers.get('session.terminalComposer.clear')?.({
      sessionId: 'sess_1',
      expectedStateAtMs: 42,
    })).resolves.toEqual({
      ok: true,
      status: 'cleared',
      sessionId: 'sess_1',
      providerDiagnostic: 'ignored but preserved',
    });

    expect(clearTerminalComposer).toHaveBeenCalledWith({
      sessionId: 'sess_1',
      expectedStateAtMs: 42,
    });
  });

  it('passes concrete terminal composer clear runtime failures through without malformed downgrades', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();

    for (const status of ['no_live_terminal', 'host_dead'] as const) {
      const { handlers, registrar } = createRegistrar();
      const clearTerminalComposer = vi.fn(async () => ({
        ok: false,
        status,
        sessionId: 'sess_1',
        errorCode: status,
        error: status,
      }));

      registerSessionHandlers(registrar, process.cwd(), {
        sessionRuntimeControls: {
          clearTerminalComposer,
        } as any,
      });

      await expect(handlers.get('session.terminalComposer.clear')?.({
        sessionId: 'sess_1',
      })).resolves.toEqual({
        ok: false,
        status,
        sessionId: 'sess_1',
        errorCode: status,
        error: status,
      });

      expect(clearTerminalComposer).toHaveBeenCalledWith({
        sessionId: 'sess_1',
      });
    }
  });

  it('fails terminal composer clear closed for malformed input, missing runtime control, and malformed runtime output', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const malformedRuntimeResult = vi.fn(async () => ({
      ok: true,
      status: 'claude_specific_status',
      sessionId: 'sess_1',
    }));

    {
      const { handlers, registrar } = createRegistrar();
      registerSessionHandlers(registrar, process.cwd(), {
        sessionRuntimeControls: {
          clearTerminalComposer: malformedRuntimeResult,
        } as any,
      });

      await expect(handlers.get('session.terminalComposer.clear')?.({
        sessionId: '   ',
      })).resolves.toEqual({
        ok: false,
        errorCode: 'invalid_parameters',
        error: 'invalid_parameters',
      });
      expect(malformedRuntimeResult).not.toHaveBeenCalled();

      await expect(handlers.get('session.terminalComposer.clear')?.({
        sessionId: 'sess_1',
      })).resolves.toEqual({
        ok: false,
        status: 'clear_failed',
        sessionId: 'sess_1',
        errorCode: 'malformed_runtime_control_result',
        error: 'malformed_runtime_control_result',
      });
    }

    {
      const { handlers, registrar } = createRegistrar();
      registerSessionHandlers(registrar, process.cwd(), {
        sessionRuntimeControls: {},
      });

      await expect(handlers.get('session.terminalComposer.clear')?.({
        sessionId: 'sess_1',
      })).resolves.toEqual({
        ok: false,
        status: 'unsupported',
        sessionId: 'sess_1',
        errorCode: 'unsupported_session_runtime_method',
        error: 'unsupported_session_runtime_method:session.terminalComposer.clear',
      });
    }
  });

  it('fails V1 discovery closed when the wake publisher is not attached yet', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();

    registerSessionHandlers(registrar, process.cwd(), {
      sessionRuntimeControls: {},
    });

    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_CAPABILITY_GET_V1)?.({})).resolves.toEqual({
      ok: false,
      error: 'pending_materialization_wake_unavailable',
      errorCode: 'runtime_upgrade_required',
    });
  });

  it('routes usage-limit recovery RPCs to runtime controls', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const enableUsageLimitWaitResume = vi.fn(async () => ({ ok: true, recovery: { status: 'waiting' } }));
    const cancelUsageLimitWaitResume = vi.fn(async () => ({ ok: true, recovery: { status: 'cancelled' } }));
    const checkUsageLimitRecoveryNow = vi.fn(async () => ({ ok: true, status: 'waiting' }));

    registerSessionHandlers(registrar, process.cwd(), {
      sessionId: 'sess_1',
      isUsageLimitRecoveryEnabled: async () => true,
      sessionRuntimeControls: {
        enableUsageLimitWaitResume,
        cancelUsageLimitWaitResume,
        checkUsageLimitRecoveryNow,
      },
    });

    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)?.({
      sessionId: 'sess_1',
      issueFingerprint: 'usage-limit:sess_1:reset',
      resumePromptMode: 'off',
    })).resolves.toEqual({ ok: true, status: 'waiting', sessionId: 'sess_1' });
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL)?.({
      sessionId: 'sess_1',
      issueFingerprint: 'usage-limit:sess_1:reset',
      armedAtMs: 1_700_000_000_000,
      runtimeAuthRecoveryAttemptId: 'runtime-auth-attempt:exact-1',
    })).resolves.toEqual({ ok: true, status: 'cancelled', sessionId: 'sess_1' });
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW)?.({
      sessionId: 'sess_1',
      provider: 'codex',
      resumePromptMode: 'off',
    })).resolves.toEqual({ ok: true, status: 'waiting', sessionId: 'sess_1' });

    expect(enableUsageLimitWaitResume).toHaveBeenCalledWith({
      sessionId: 'sess_1',
      issueFingerprint: 'usage-limit:sess_1:reset',
      resumePromptMode: 'off',
    });
    expect(cancelUsageLimitWaitResume).toHaveBeenCalledWith({
      sessionId: 'sess_1',
      issueFingerprint: 'usage-limit:sess_1:reset',
      armedAtMs: 1_700_000_000_000,
      runtimeAuthRecoveryAttemptId: 'runtime-auth-attempt:exact-1',
    });
    expect(checkUsageLimitRecoveryNow).toHaveBeenCalledWith({
      sessionId: 'sess_1',
      agentId: 'codex',
      resumePromptMode: 'off',
    });
  });

  it('rejects whitespace-only usage-limit fingerprints before calling runtime controls', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const enableUsageLimitWaitResume = vi.fn(async () => ({ ok: true }));
    const cancelUsageLimitWaitResume = vi.fn(async () => ({ ok: true }));

    registerSessionHandlers(registrar, process.cwd(), {
      sessionRuntimeControls: {
        enableUsageLimitWaitResume,
        cancelUsageLimitWaitResume,
      },
    });

    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)?.({
      sessionId: 'sess_1',
      issueFingerprint: '   ',
    })).resolves.toEqual({
      ok: false,
      status: 'malformed_response',
      errorCode: 'invalid_parameters',
    });
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL)?.({
      sessionId: 'sess_1',
      issueFingerprint: '   ',
    })).resolves.toEqual({
      ok: false,
      status: 'malformed_response',
      errorCode: 'invalid_parameters',
    });

    expect(enableUsageLimitWaitResume).not.toHaveBeenCalled();
    expect(cancelUsageLimitWaitResume).not.toHaveBeenCalled();
  });

  it('fails closed when usage-limit recovery is disabled', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const enableUsageLimitWaitResume = vi.fn(async () => ({ ok: true }));
    const cancelUsageLimitWaitResume = vi.fn(async () => ({ ok: true }));
    const checkUsageLimitRecoveryNow = vi.fn(async () => ({ ok: true }));

    registerSessionHandlers(registrar, process.cwd(), {
      sessionId: 'sess_1',
      isUsageLimitRecoveryEnabled: async () => false,
      sessionRuntimeControls: {
        enableUsageLimitWaitResume,
        cancelUsageLimitWaitResume,
        checkUsageLimitRecoveryNow,
      },
    });

    const expected = {
      ok: false,
      status: 'unsupported',
      sessionId: 'sess_1',
      errorCode: 'feature_disabled',
    };

    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)?.({
      sessionId: 'sess_1',
    })).resolves.toEqual(expected);
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL)?.({
      sessionId: 'sess_1',
    })).resolves.toEqual(expected);
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW)?.({
      sessionId: 'sess_1',
    })).resolves.toEqual(expected);

    expect(enableUsageLimitWaitResume).not.toHaveBeenCalled();
    expect(cancelUsageLimitWaitResume).not.toHaveBeenCalled();
    expect(checkUsageLimitRecoveryNow).not.toHaveBeenCalled();
  });

  it('returns unsupported when connected-service auth invalidation controls are unavailable', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();

    registerSessionHandlers(registrar, process.cwd(), {
      sessionRuntimeControls: {},
    });

    await expect(
      handlers.get(SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_INVALIDATE_TRANSPORTS)?.({}),
    ).resolves.toEqual({
      ok: false,
      errorCode: 'unsupported_session_runtime_method',
      error: `unsupported_session_runtime_method:${SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_INVALIDATE_TRANSPORTS}`,
    });
  });

  it('returns unsupported when generic connected-service auth controls are unavailable', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();

    registerSessionHandlers(registrar, process.cwd(), {
      sessionRuntimeControls: {},
    });

    await expect(handlers.get('session.connectedServiceAuth.applyGeneration')?.({
      serviceId: 'openai-codex',
      reason: 'usage_limit',
      authGeneration: { kind: 'oauth' },
    })).resolves.toEqual({
      ok: false,
      errorCode: 'unsupported_session_runtime_method',
      error: 'unsupported_session_runtime_method:session.connectedServiceAuth.applyGeneration',
    });
    await expect(handlers.get('session.connectedServiceAuth.readRuntimeIdentity')?.({
      serviceId: 'openai-codex',
      reason: 'diagnostic',
    })).resolves.toEqual({
      ok: false,
      errorCode: 'unsupported_session_runtime_method',
      error: 'unsupported_session_runtime_method:session.connectedServiceAuth.readRuntimeIdentity',
    });
  });

  it('fails closed when neither runtime controls nor registered-field durable delivery are available', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();

    registerSessionHandlers(registrar, process.cwd(), {
      isUsageLimitRecoveryEnabled: async () => true,
      getSessionMetadata: () => ({
        path: process.cwd(),
        host: 'test-host',
        homeDir: '/tmp',
        happyHomeDir: '/tmp/.happier',
        happyLibDir: '/tmp/.happier/lib',
        happyToolsDir: '/tmp/.happier/tools',
      }) as Metadata,
    });

    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)?.({
      sessionId: 'sess_1',
      issueFingerprint: 'usage-limit:sess_1:reset',
    })).resolves.toEqual({
      ok: false,
      status: 'unsupported',
      sessionId: 'sess_1',
      errorCode: 'unsupported_session_runtime_method',
    });
  });

  it('returns unsupported and enqueues nothing when active runtime usage controls are absent', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const enqueueRegisteredSessionStateFieldMutation = vi.fn();
    const enqueueRegisteredSessionStateFieldMutationAndWaitForDelivery = vi.fn();

    registerSessionHandlers(registrar, process.cwd(), {
      sessionId: 'sess_1',
      isUsageLimitRecoveryEnabled: async () => true,
      getSessionMetadata: () => ({
        path: process.cwd(),
        sessionUsageLimitRecoveryV1: SessionUsageLimitRecoveryV1Schema.parse({
          v: 1,
          status: 'waiting',
          resumePromptMode: 'standard',
          issueFingerprint: 'usage-limit:sess_1:reset',
          armedAtMs: 100,
          resetAtMs: null,
          nextCheckAtMs: null,
          attemptCount: 0,
          maxAttempts: 3,
          lastProbeError: null,
          selectedAuth: { kind: 'native' },
        }),
      }) as Metadata,
      enqueueRegisteredSessionStateFieldMutation,
      enqueueRegisteredSessionStateFieldMutationAndWaitForDelivery,
    } as unknown as Parameters<typeof registerSessionHandlers>[2]);

    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)?.({
      sessionId: 'sess_1',
      issueFingerprint: 'usage-limit:sess_1:reset',
    })).resolves.toEqual({
      ok: false,
      status: 'unsupported',
      sessionId: 'sess_1',
      errorCode: 'unsupported_session_runtime_method',
    });
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL)?.({
      sessionId: 'sess_1',
      issueFingerprint: 'usage-limit:sess_1:reset',
      armedAtMs: 100,
    })).resolves.toEqual({
      ok: false,
      status: 'unsupported',
      sessionId: 'sess_1',
      errorCode: 'unsupported_session_runtime_method',
    });
    expect(enqueueRegisteredSessionStateFieldMutation).not.toHaveBeenCalled();
    expect(enqueueRegisteredSessionStateFieldMutationAndWaitForDelivery).not.toHaveBeenCalled();
  });

  it('lets runtime message controls intercept provider-specific messages before enqueueing', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const handleUserMessage = vi.fn(async () => ({
      handled: true as const,
      result: { ok: true, reviewTurnId: 'turn-review-native' },
    }));
    const enqueueSessionUserMessage = vi.fn(async () => {});

    registerSessionHandlers(registrar, process.cwd(), {
      enqueueSessionUserMessage,
      sessionRuntimeControls: {
        handleUserMessage,
      },
    });

    const request = {
      text: '/codex.review focus on regressions',
      localId: 'local-review-command',
      meta: { source: 'test' },
    };
    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND)?.(request)).resolves.toEqual({
      ok: true,
      reviewTurnId: 'turn-review-native',
    });

    expect(handleUserMessage).toHaveBeenCalledWith({
      ...request,
      meta: {
        sentFrom: 'ui',
        source: 'ui',
      },
    });
    expect(enqueueSessionUserMessage).not.toHaveBeenCalled();
  });

  it('revalidates recovery before a provider-specific message control can deliver', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const checkUsageLimitRecoveryNow = vi.fn(async () => ({ ok: true, status: 'waiting' }));
    const handleUserMessage = vi.fn(async () => ({
      handled: true as const,
      result: { ok: true, nativeTurnId: 'must-not-deliver' },
    }));

    registerSessionHandlers(registrar, process.cwd(), {
      sessionId: 'sess_1',
      getSessionMetadata: () => ({} as never),
      sessionRuntimeControls: {
        checkUsageLimitRecoveryNow,
        handleUserMessage,
      },
    });

    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND)?.({
      text: '/native first turn',
      localId: 'provider-specific-recovery-gate',
      meta: { source: 'test' },
    })).resolves.toMatchObject({
      ok: false,
      status: 'waiting',
      errorCode: 'session_user_message_recovery_pending',
    });

    expect(checkUsageLimitRecoveryNow).toHaveBeenCalledExactlyOnceWith({ sessionId: 'sess_1' });
    expect(handleUserMessage).not.toHaveBeenCalled();
  });

  it('generates one opaque id at common ingress before recovery and provider delivery', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const checkUsageLimitRecoveryNow = vi.fn(async () => ({ ok: true, status: 'ready' }));
    const handleUserMessage = vi.fn(async (_request: { localId?: string }) => ({ handled: true as const, result: { ok: true } }));
    registerSessionHandlers(registrar, process.cwd(), {
      sessionId: 'sess_1',
      sessionRuntimeControls: { checkUsageLimitRecoveryNow, handleUserMessage },
    });

    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND)?.({
      text: '/native generated identity',
      meta: { source: 'legacy-client' },
    })).resolves.toEqual({ ok: true });

    const generatedLocalId = handleUserMessage.mock.calls[0]?.[0].localId;
    expect(generatedLocalId).toEqual(expect.any(String));
    expect(generatedLocalId?.trim()).toBe(generatedLocalId);
    expect(generatedLocalId?.length).toBeGreaterThan(0);
    expect(checkUsageLimitRecoveryNow).toHaveBeenCalledOnce();
  });

  it('fails closed on a whitespace-only id before recovery, provider, or generic delivery', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const checkUsageLimitRecoveryNow = vi.fn(async () => ({ ok: true, status: 'ready' }));
    const handleUserMessage = vi.fn(async () => ({ handled: false as const }));
    const enqueueSessionUserMessage = vi.fn(async () => {});
    registerSessionHandlers(registrar, process.cwd(), {
      sessionId: 'sess_1',
      enqueueSessionUserMessage,
      sessionRuntimeControls: { checkUsageLimitRecoveryNow, handleUserMessage },
    });

    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND)?.({
      text: 'must not deliver',
      localId: ' \t ',
      meta: {},
    })).resolves.toEqual({
      ok: false,
      error: 'Invalid params',
      errorCode: 'session_user_message_invalid_input',
    });
    expect(checkUsageLimitRecoveryNow).not.toHaveBeenCalled();
    expect(handleUserMessage).not.toHaveBeenCalled();
    expect(enqueueSessionUserMessage).not.toHaveBeenCalled();
  });

  it('requires one typed provider-neutral recovery decision before prompt delivery', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const checkUsageLimitRecoveryNow = vi.fn(async () => ({ ok: true, status: 'waiting' }));
    const enqueueSessionUserMessage = vi.fn(async () => {});

    registerSessionHandlers(registrar, process.cwd(), {
      sessionId: 'sess_1',
      getSessionMetadata: () => ({
        sessionUsageLimitRecoveryV1: {
          v: 1,
          status: 'waiting',
          issueFingerprint: 'usage-limit:claude:turn-1',
          armedAtMs: 100,
          resetAtMs: null,
          nextCheckAtMs: 200,
          attemptCount: 0,
          maxAttempts: 3,
          lastProbeError: null,
          resumePromptMode: 'standard',
          selectedAuth: { kind: 'native' },
        },
      } as never),
      enqueueSessionUserMessage,
      sessionRuntimeControls: { checkUsageLimitRecoveryNow },
    });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND)?.({
        text: 'fresh Claude prompt',
        localId: 'fresh-request-1',
        meta: { source: 'test' },
      })).resolves.toEqual({
        ok: false,
        status: 'waiting',
        errorCode: 'session_user_message_recovery_pending',
        error: 'session_user_message_recovery_pending',
      });
    }

    expect(checkUsageLimitRecoveryNow).toHaveBeenCalledExactlyOnceWith({ sessionId: 'sess_1' });
    expect(enqueueSessionUserMessage).not.toHaveBeenCalled();
  });

  it('fails closed on a bounded recovery decision failure and preserves exact request ids', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const checkUsageLimitRecoveryNow = vi.fn(async () => {
      throw new Error('recovery owner unavailable');
    });
    const enqueueSessionUserMessage = vi.fn(async () => {});

    registerSessionHandlers(registrar, process.cwd(), {
      sessionId: 'sess_1',
      getSessionMetadata: () => null,
      enqueueSessionUserMessage,
      sessionRuntimeControls: { checkUsageLimitRecoveryNow },
    });

    for (const localId of [' request-1', 'request-1 ', ' request-1'] as const) {
      await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND)?.({
        text: 'fresh prompt',
        localId,
        meta: { source: 'test' },
      })).resolves.toMatchObject({
        ok: false,
        status: 'unavailable',
        errorCode: 'session_user_message_recovery_control_unavailable',
      });
    }

    expect(checkUsageLimitRecoveryNow).toHaveBeenCalledTimes(2);
    expect(enqueueSessionUserMessage).not.toHaveBeenCalled();
  });

  it('bounds a never-settling recovery control and never delivers after its late result', async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    let resolveRecovery!: (value: { ok: true; status: 'ready' }) => void;
    const checkUsageLimitRecoveryNow = vi.fn(() => new Promise<{ ok: true; status: 'ready' }>((resolve) => {
      resolveRecovery = resolve;
    }));
    const handleUserMessage = vi.fn(async () => ({ handled: true as const, result: { ok: true } }));
    const enqueueSessionUserMessage = vi.fn(async () => {});

    registerSessionHandlers(registrar, process.cwd(), {
      sessionId: 'sess_1',
      getSessionMetadata: () => null,
      enqueueSessionUserMessage,
      sessionRuntimeControls: { checkUsageLimitRecoveryNow, handleUserMessage },
    });
    const result = handlers.get(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND)?.({
      text: 'must remain blocked',
      localId: 'stalled-control',
      meta: { source: 'test' },
    });
    await vi.advanceTimersByTimeAsync(7_500);
    await expect(result).resolves.toMatchObject({
      ok: false,
      status: 'unavailable',
      errorCode: 'session_user_message_recovery_control_unavailable',
    });
    resolveRecovery({ ok: true, status: 'ready' });
    await vi.advanceTimersByTimeAsync(0);

    expect(handleUserMessage).not.toHaveBeenCalled();
    expect(enqueueSessionUserMessage).not.toHaveBeenCalled();
  });

  it('owns one complete outcome per exact localId and fails payload collisions closed', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const checkUsageLimitRecoveryNow = vi.fn(async () => ({ ok: true, status: 'ready' }));
    const handleUserMessage = vi.fn(async (request: { localId?: string }) => ({
      handled: true as const,
      result: { ok: true, delivery: `provider:${request.localId}` },
    }));

    registerSessionHandlers(registrar, process.cwd(), {
      sessionId: 'sess_1',
      sessionRuntimeControls: { checkUsageLimitRecoveryNow, handleUserMessage },
    });
    const handler = handlers.get(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND)!;
    const request = { text: '/native exact', localId: 'opaque-id', meta: { source: 'test' } };
    const [first, replay] = await Promise.all([handler(request), handler(request)]);

    expect(replay).toEqual(first);
    await expect(handler({ ...request, text: '/native collision' })).resolves.toEqual({
      ok: false,
      error: 'session_user_message_id_payload_conflict',
      errorCode: 'session_user_message_id_payload_conflict',
    });
    await expect(handler({ ...request, localId: ' opaque-id' })).resolves.toEqual({
      ok: true,
      delivery: 'provider: opaque-id',
    });
    expect(checkUsageLimitRecoveryNow).toHaveBeenCalledTimes(2);
    expect(handleUserMessage).toHaveBeenCalledTimes(2);
  });

  it('keeps the outcome registry bounded after more than 1000 completed deliveries', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const handleUserMessage = vi.fn(async (request: { localId?: string }) => ({
      handled: true as const,
      result: { ok: true, localId: request.localId },
    }));
    registerSessionHandlers(registrar, process.cwd(), { sessionRuntimeControls: { handleUserMessage } });
    const handler = handlers.get(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND)!;

    for (let index = 0; index < 1_005; index += 1) {
      await handler({ text: `message-${index}`, localId: `completed-${index}`, meta: {} });
    }
    await expect(handler({ text: 'message-1004', localId: 'completed-1004', meta: {} }))
      .resolves.toEqual({ ok: true, localId: 'completed-1004' });
    await expect(handler({ text: 'collision', localId: 'completed-1004', meta: {} })).resolves.toMatchObject({
      ok: false,
      errorCode: 'session_user_message_id_payload_conflict',
    });
    // The oldest terminal result was evicted, so this id admits a fresh payload.
    // An unbounded Map would reject it as a collision instead.
    await expect(handler({ text: 'new after eviction', localId: 'completed-0', meta: {} }))
      .resolves.toEqual({ ok: true, localId: 'completed-0' });
    expect(handleUserMessage).toHaveBeenCalledTimes(1_006);
  });

  it('never evicts in-flight outcomes when the registry is full', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const handleUserMessage = vi.fn(async (request: { localId?: string }) => {
      await blocked;
      return { handled: true as const, result: { ok: true, localId: request.localId } };
    });
    registerSessionHandlers(registrar, process.cwd(), { sessionRuntimeControls: { handleUserMessage } });
    const handler = handlers.get(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND)!;
    const inFlight = Array.from({ length: 1_000 }, (_, index) => handler({
      text: `in-flight-${index}`,
      localId: `in-flight-${index}`,
      meta: {},
    }));
    await vi.waitFor(() => expect(handleUserMessage).toHaveBeenCalledTimes(1_000));

    const exactReplay = handler({ text: 'in-flight-0', localId: 'in-flight-0', meta: {} });
    await expect(handler({ text: 'different', localId: 'in-flight-0', meta: {} })).resolves.toMatchObject({
      ok: false,
      errorCode: 'session_user_message_id_payload_conflict',
    });
    await expect(handler({ text: 'overflow', localId: 'in-flight-overflow', meta: {} })).resolves.toMatchObject({
      ok: false,
      errorCode: 'session_user_message_delivery_registry_unavailable',
    });
    expect(handleUserMessage).toHaveBeenCalledTimes(1_000);

    release();
    await expect(exactReplay).resolves.toEqual({ ok: true, localId: 'in-flight-0' });
    await Promise.all(inFlight);
  });

  it('allows a prompt without a recovery control only when durable metadata has no blocking intent', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const enqueueSessionUserMessage = vi.fn(async () => {});

    registerSessionHandlers(registrar, process.cwd(), {
      sessionId: 'sess_1',
      getSessionMetadata: () => ({} as never),
      enqueueSessionUserMessage,
      sessionRuntimeControls: {},
    });

    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND)?.({
      text: 'ordinary fresh prompt',
      localId: 'fresh-without-blocking-intent',
      meta: { source: 'test' },
    })).resolves.toEqual({ ok: true });
    expect(enqueueSessionUserMessage).toHaveBeenCalledOnce();
  });

  it('registers session.userMessage.send when runtime controls can handle messages without an enqueue hook', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const handleUserMessage = vi.fn(async () => ({
      handled: true as const,
      result: { ok: true, nativeTurnId: 'native-turn-1' },
    }));

    registerSessionHandlers(registrar, process.cwd(), {
      sessionRuntimeControls: {
        handleUserMessage,
      },
    });

    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND)?.({
      text: '/native first turn',
      localId: 'local-native-1',
      meta: { source: 'test' },
    })).resolves.toEqual({
      ok: true,
      nativeTurnId: 'native-turn-1',
    });

    expect(handleUserMessage).toHaveBeenCalledWith({
      text: '/native first turn',
      localId: 'local-native-1',
      meta: {
        sentFrom: 'ui',
        source: 'ui',
      },
    });
  });

  it('admits composer references against the submitted text at the request boundary', async () => {
    // The protocol sanitizer parses metadata independently of the message it accompanies, so
    // the half of the token contract that needs the text can only be enforced
    // where both are in hand — this handler. Without the text the whole check is inert, so the
    // wiring itself is the contract being asserted here, not just the protocol helper.
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const { handlers, registrar } = createRegistrar();
    const handleUserMessage = vi.fn(async () => ({ handled: false as const }));

    registerSessionHandlers(registrar, process.cwd(), {
      enqueueSessionUserMessage: vi.fn(async () => {}),
      sessionRuntimeControls: {
        handleUserMessage,
      },
    });

    await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND)?.({
      text: 'see @src/a.ts and @src/b.ts',
      meta: {
        happierStructuredInputV1: {
          v: 1,
          mentions: [
            { kind: 'happier.file', ref: 'file:src/a.ts', token: '@src/a.ts' },
            // The submitted text carries `@src/b.ts`, never `@src/z.ts`.
            { kind: 'happier.file', ref: 'file:src/z.ts', token: '@src/z.ts' },
          ],
        },
      },
    })).resolves.toEqual({ ok: true });

    expect(handleUserMessage).toHaveBeenCalledWith(expect.objectContaining({
      meta: expect.objectContaining({
        happierStructuredInputV1: expect.objectContaining({
          mentions: [expect.objectContaining({ ref: 'file:src/a.ts' })],
        }),
      }),
    }));
  });

  it('sanitizes uploaded image metadata before runtime message controls', async () => {
    const registerSessionHandlers = await loadRegisterSessionHandlers();
    const root = await mkdtemp(join(tmpdir(), 'happier-session-user-message-'));
    const { handlers, registrar } = createRegistrar();
    const handleUserMessage = vi.fn(async () => ({ handled: false as const }));
    const enqueueSessionUserMessage = vi.fn(async () => {});

    try {
      const uploadedPath = '.happier/uploads/messages/m1/screen.png';
      const uploadedContent = Buffer.from('fake image bytes');
      const sha256 = createHash('sha256').update(uploadedContent).digest('hex');
      await mkdir(join(root, '.happier', 'uploads', 'messages', 'm1'), { recursive: true });
      await writeFile(join(root, uploadedPath), uploadedContent);

      registerSessionHandlers(registrar, root, {
        enqueueSessionUserMessage,
        sessionRuntimeControls: {
          handleUserMessage,
        },
      });

      await expect(handlers.get(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND)?.({
        text: 'inspect upload',
        localId: 'local-upload-image',
        meta: {
          happier: {
            kind: 'attachments.v1',
            payload: {
              attachments: [
                {
                  name: 'screen.png',
                  path: uploadedPath,
                  mimeType: 'image/png',
                  sizeBytes: uploadedContent.byteLength,
                  sha256,
                },
              ],
            },
          },
          happierStructuredInputV1: {
            v: 1,
            attachments: [
              {
                kind: 'image',
                mimeType: 'image/png',
                localPath: uploadedPath,
                sha256,
                provenance: { kind: 'sessionAttachmentUpload' },
              },
              {
                kind: 'image',
                mimeType: 'image/png',
                localPath: '.happier/uploads/messages/m1/forged.png',
                sha256: '0'.repeat(64),
                provenance: { kind: 'sessionAttachmentUpload' },
              },
            ],
          },
        },
      })).resolves.toEqual({ ok: true });

      expect(handleUserMessage).toHaveBeenCalledWith(expect.objectContaining({
        meta: expect.objectContaining({
          happierStructuredInputV1: expect.objectContaining({
            imageInputs: [
              expect.objectContaining({
                localPath: uploadedPath,
                path: uploadedPath,
              }),
            ],
          }),
        }),
      }));
      expect(enqueueSessionUserMessage).toHaveBeenCalledWith(expect.objectContaining({
        meta: expect.objectContaining({
          happierStructuredInputV1: expect.objectContaining({
            imageInputs: [
              expect.objectContaining({
                localPath: uploadedPath,
                path: uploadedPath,
              }),
            ],
          }),
        }),
      }));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  describe('exact admitted-input turn cancellation', () => {
    const method = SESSION_RPC_METHODS.SESSION_INPUT_CANCEL_EXACT_TURN_V1;

    it('cancels the active turn only when it was admitted from the exact requested input', async () => {
      const registerSessionHandlers = await loadRegisterSessionHandlers();
      const { handlers, registrar } = createRegistrar();
      const cancelActiveTurn = vi.fn(async () => undefined);

      registerSessionHandlers(registrar, process.cwd(), {
        sessionRuntimeControls: {
          readActiveTurnInputId: () => 'automation:run:run-42',
          cancelActiveTurn,
        } as any,
      });

      await expect(handlers.get(method)?.({
        sessionId: 'sess_1',
        localId: 'automation:run:run-42',
      })).resolves.toEqual({
        ok: true,
        status: 'cancelled',
        sessionId: 'sess_1',
        localId: 'automation:run:run-42',
      });

      expect(cancelActiveTurn).toHaveBeenCalledTimes(1);
    });

    it('never cancels a different active turn', async () => {
      const registerSessionHandlers = await loadRegisterSessionHandlers();
      const { handlers, registrar } = createRegistrar();
      const cancelActiveTurn = vi.fn(async () => undefined);

      registerSessionHandlers(registrar, process.cwd(), {
        sessionRuntimeControls: {
          readActiveTurnInputId: () => 'user:composer:other-input',
          cancelActiveTurn,
        } as any,
      });

      await expect(handlers.get(method)?.({
        sessionId: 'sess_1',
        localId: 'automation:run:run-42',
      })).resolves.toEqual({
        ok: false,
        status: 'notCurrent',
        sessionId: 'sess_1',
        localId: 'automation:run:run-42',
      });

      expect(cancelActiveTurn).not.toHaveBeenCalled();
    });

    it('is a typed no-op when the exact input is terminal or was never the current turn', async () => {
      const registerSessionHandlers = await loadRegisterSessionHandlers();
      const { handlers, registrar } = createRegistrar();
      const cancelActiveTurn = vi.fn(async () => undefined);

      registerSessionHandlers(registrar, process.cwd(), {
        sessionRuntimeControls: {
          readActiveTurnInputId: () => null,
          cancelActiveTurn,
        } as any,
      });

      await expect(handlers.get(method)?.({
        sessionId: 'sess_1',
        localId: 'automation:run:run-42',
      })).resolves.toEqual({
        ok: false,
        status: 'notRunning',
        sessionId: 'sess_1',
        localId: 'automation:run:run-42',
      });

      expect(cancelActiveTurn).not.toHaveBeenCalled();
    });

    it('reports unsupported for a runtime without the exact-turn cancellation facts and rejects malformed input', async () => {
      const registerSessionHandlers = await loadRegisterSessionHandlers();
      {
        const { handlers, registrar } = createRegistrar();
        registerSessionHandlers(registrar, process.cwd(), {
          sessionRuntimeControls: {} as any,
        });
        await expect(handlers.get(method)?.({
          sessionId: 'sess_1',
          localId: 'automation:run:run-42',
        })).resolves.toEqual(expect.objectContaining({
          ok: false,
          status: 'unsupported',
          sessionId: 'sess_1',
          localId: 'automation:run:run-42',
          errorCode: 'unsupported_session_runtime_method',
        }));
      }
      {
        const { handlers, registrar } = createRegistrar();
        const cancelActiveTurn = vi.fn(async () => undefined);
        registerSessionHandlers(registrar, process.cwd(), {
          sessionRuntimeControls: {
            readActiveTurnInputId: () => 'automation:run:run-42',
            cancelActiveTurn,
          } as any,
        });
        await expect(handlers.get(method)?.({ sessionId: 'sess_1' })).resolves.toEqual({
          ok: false,
          errorCode: 'invalid_parameters',
          error: 'invalid_parameters',
        });
        expect(cancelActiveTurn).not.toHaveBeenCalled();
      }
    });

    it('reports a typed failure when the incumbent turn cancel throws', async () => {
      const registerSessionHandlers = await loadRegisterSessionHandlers();
      const { handlers, registrar } = createRegistrar();

      registerSessionHandlers(registrar, process.cwd(), {
        sessionRuntimeControls: {
          readActiveTurnInputId: () => 'automation:run:run-42',
          cancelActiveTurn: async () => {
            throw new Error('runtime_cancel_failed');
          },
        } as any,
      });

      await expect(handlers.get(method)?.({
        sessionId: 'sess_1',
        localId: 'automation:run:run-42',
      })).resolves.toEqual(expect.objectContaining({
        ok: false,
        status: 'cancel_failed',
        sessionId: 'sess_1',
        localId: 'automation:run:run-42',
      }));
    });
  });
});


describe('Goal capabilities selected Role policy read', () => {
  it.each([true, false, null] as const)('returns the live selected-surface decision (denial=%s)', async supported => {
    const { registerSessionControlHandlers } = await import('./sessionControls');
    const { decideExecutionRunRolePolicy } = await import('@/agent/runtime/bridges/executionRun/rolePolicy');
    const { handlers, registrar } = createRegistrar();
    const request = { scope: 'detached' as const, intent: 'agent' as const, runClass: 'long_lived' as const,
      retentionPolicy: 'resumable' as const, workspaceWrites: 'deny' as const };
    // External native runtime facet availability and declarations are the boundary.
    const controls = { ...(supported === null ? {} : { readExecutionRunRolePolicy: () => decideExecutionRunRolePolicy({ ...request,
        hasParentSessionCustody: false, agentExposesSessionRuntime: true,
        sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: true, executionRunContext: { versions: [1] },
          ...(supported ? { workspaceWrites: 'deny' } : {}) }, executionRunCapabilities: null }) }) };
    registerSessionControlHandlers(registrar, { sessionRuntimeControls: controls,
      waitForSessionRuntimeControls: async () => { throw new Error('Role admission must never wait for runtime opening'); } });
    const { SessionGoalGetResponseV1Schema } = await import('@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc');
    const result = SessionGoalGetResponseV1Schema.parse(await handlers.get(SESSION_RPC_METHODS.SESSION_GOAL_GET)!({ capabilitiesOnly: true, rolePolicy: request }));
    expect(result).toMatchObject({ rolePolicy: supported === null ? { status: 'undecidable' }
      : supported ? { status: 'enforceable', surface: 'retained_agent_session' }
      : { status: 'refused', code: 'role_policy_unenforceable', surface: 'retained_agent_session' } });
  });
});
