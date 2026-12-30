import axios from 'axios';
import { expect, it, vi } from 'vitest';
import { buildUsageLimitIssueFingerprint, createActionExecutor } from '@happier-dev/protocol';
import { SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { normalizeSessionUsageLimitRecoveryOperationResultV1 } from '@happier-dev/protocol/sessions/control/sessionUsageLimitRecoveryOperationResultV1';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { SessionMessageContentSchema, UserMessageSchema } from '@/api/types';
import { registerSessionControlHandlers } from '@/rpc/handlers/sessionControls';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { answerLatestTurnInputsRead } from '@/testkit/backends/latestTurnInputs';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { withClaudeEngine } from '@/testkit/engines/claude';
import { withCodexEngine } from '@/testkit/engines/codex';
import { openSession } from '@/testkit/engines/host';
import type { SimulatedEngine } from '@/testkit/engines/types';

import { createSessionUsageLimitRecoveryRuntime } from './createSessionUsageLimitRecoveryRuntime';
import { routeSessionUsageLimitRecoveryWaitResumeEnable } from './sessionUsageLimitRecoveryControlRouter';

it.each([
  { name: 'Claude without a reset date', withEngine: withClaudeEngine, timed: false, stop: false },
  { name: 'Codex without a reset date', withEngine: withCodexEngine, timed: false, stop: false },
  { name: 'Claude before the reset date', withEngine: withClaudeEngine, timed: true, stop: false },
  { name: 'Claude refused by Home', withEngine: withClaudeEngine, timed: false, stop: false, homeUnavailable: true },
  { name: 'Codex stopped during the retry', withEngine: withCodexEngine, timed: false, stop: true },
])('tries the interrupted turn once per App press for $name', async ({ withEngine, timed, stop, homeUnavailable }) => {
  await withEngine(async (engine: SimulatedEngine) => {
    const sessionId = 'native-explicit-retry';
    const credentials = { token: 'native-explicit-retry-test', encryption: null };
    let metadata = createTestMetadata({ path: engine.cwd, machineId: 'machine-local', flavor: engine.agentId });
    const raw = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
      latestTurnStatus: null, latestTurnId: null, lastRuntimeIssue: null });
    const recovery = createSessionUsageLimitRecoveryRuntime({ sessionId, currentMachineId: 'machine-local',
      getMetadata: () => metadata, updateMetadata: async update => { metadata = update(metadata); },
      readContext: async () => ({ credentials, rawSession: raw, metadata, mode: 'plain', ctx: null }),
      runRequest: async operation => await operation(), getAccountSettings: () => null,
    });
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' });
    registerSessionControlHandlers(rpc, { getSessionMetadata: () => metadata,
      sessionRuntimeControls: recovery.controls, isUsageLimitRecoveryEnabled: () => true });
    const actionId = SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.waitResumeEnable;
    const actions = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ['ui'] } }),
      sessionUsageLimitWaitResumeEnable: request => routeSessionUsageLimitRecoveryWaitResumeEnable({
        token: credentials.token, credentials, sessionId, rawSession: raw, metadata, currentMachineId: 'machine-local',
        mode: 'plain', ctx: null, request,
        callLiveSessionRpc: () => rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, request),
      }),
    });
    const press = () => actions.execute(actionId, {
      sessionId, issueFingerprint: buildUsageLimitIssueFingerprint(raw.lastRuntimeIssue!), resumePromptMode: 'standard',
    }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
    const conversation = await openSession({ ...engine, fixtureSessionId: sessionId,
      // Project the turn mutations at the Home boundary as the real Agent emits them.
      onTurnMutation: mutation => {
        if (!('turnId' in mutation)) return;
        raw.latestTurnId = mutation.turnId;
        raw.latestTurnStatusObservedAt = mutation.observedAt;
        if (mutation.action === 'begin') raw.latestTurnStatus = 'in_progress';
        if (mutation.action === 'fail') {
          raw.latestTurnStatus = 'failed';
          raw.lastRuntimeIssue = mutation.issue;
        }
        if (mutation.action === 'complete') raw.latestTurnStatus = 'completed';
      },
    }, null);
    const get = vi.spyOn(axios, 'get');
    const beforeGet = get.getMockImplementation();
    get.mockImplementation(async (url, config) => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      }
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) {
        return { status: 200, data: { session: { ...raw, metadata: JSON.stringify(metadata) } } };
      }
      const turnRead = answerLatestTurnInputsRead(String(url), sessionId, raw.latestTurnId!);
      if (turnRead) return turnRead;
      if (beforeGet) return await beforeGet(url, config);
      throw new Error(`Unexpected Home read: ${url}`);
    });
    const post = vi.spyOn(axios, 'post');
    const beforePost = post.getMockImplementation();
    let refusePendingAtHome = homeUnavailable === true;
    const continuationRequestsAt: number[] = [];
    post.mockImplementation(async (url, body: unknown, config) => {
      if (!String(url).endsWith(`/v2/sessions/${sessionId}/pending`)) {
        if (beforePost) return await beforePost(url, body, config);
        throw new Error(`Unexpected Home write: ${url}`);
      }
      if (refusePendingAtHome) throw new axios.AxiosError('Home unavailable', 'ECONNREFUSED');
      continuationRequestsAt.push(Date.now());
      expect(body).toMatchObject({ requestedAction: { v: 1, kind: 'send_now' } });
      const content = SessionMessageContentSchema.parse((body as { content?: unknown }).content);
      if (content.t !== 'plain') throw new Error('Expected plain Pending input');
      const message = UserMessageSchema.parse(content.v);
      await conversation.send(message.content.text);
      return { status: 200, data: { didWrite: true, terminal: false } };
    });
    const refuse = async () => {
      if (!timed && engine.agentId === 'claude') {
        await engine.vendor.replay!([{ type: 'result', uuid: '$id', session_id: '$conversation', subtype: 'success',
          is_error: true, api_error_status: 429, result: "You've hit your limit" }]);
      } else {
        await engine.vendor.hitUsageLimit();
      }
      await expect(conversation.outcome()).resolves.toMatchObject({ status: 'failed' });
      expect(raw.lastRuntimeIssue).toMatchObject({ source: 'usage_limit',
        usageLimit: { resetAtMs: timed ? expect.any(Number) : null } });
      if (timed) expect(raw.lastRuntimeIssue?.usageLimit?.resetAtMs).toBeGreaterThan(Date.now());
    };
    try {
      await conversation.send('Finish the interrupted work.');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await refuse();
      expect(metadata.sessionUsageLimitRecoveryV1).toBeUndefined();

      if (timed) {
        // Home reports a short reset so the real scheduler can cross the boundary.
        const issue = raw.lastRuntimeIssue!;
        const resetAtMs = Date.now() + 2_500;
        raw.lastRuntimeIssue = { ...issue, usageLimit: { ...issue.usageLimit!, resetAtMs } };
        await expect(press()).resolves.toMatchObject({ ok: true, result: { status: 'waiting' } });
        expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({ nextCheckAtMs: resetAtMs });
        expect(continuationRequestsAt).toHaveLength(0);
        expect(engine.vendor.prompts).toHaveLength(1);
        await vi.waitFor(() => {
          expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({ status: 'cancelled' });
          expect(engine.vendor.prompts).toHaveLength(2);
        }, { timeout: 5_000 });
        expect(continuationRequestsAt).toHaveLength(1);
        expect(continuationRequestsAt[0]).toBeGreaterThanOrEqual(resetAtMs);
        await engine.vendor.say('The interrupted work is finished.');
        await engine.vendor.finishTurn();
        await expect(conversation.outcome()).resolves.toMatchObject({ status: 'completed' });
        expect(engine.vendor.prompts).toHaveLength(2);
        return;
      }

      if (homeUnavailable) {
        const errorCode = 'session_usage_limit_recovery_resume_failed';
        const failure = await press();
        expect(failure).toMatchObject({ ok: false, errorCode });
        expect(normalizeSessionUsageLimitRecoveryOperationResultV1(failure, { sessionId }))
          .toMatchObject({ ok: false, errorCode, status: 'session_unreachable' });
        expect(metadata.sessionUsageLimitRecoveryV1).toMatchObject({
          status: 'cancelled', nextCheckAtMs: null, lastProbeError: errorCode,
        });
        expect(engine.vendor.prompts).toHaveLength(1);
        refusePendingAtHome = false;
      }

      const firstPress = press();
      const repeatedPress = press();
      await expect(firstPress).resolves.toMatchObject({ ok: true });
      await expect(repeatedPress).resolves.toMatchObject({ ok: true });
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
      await refuse();
      expect(metadata.sessionUsageLimitRecoveryV1?.status).toBe('cancelled');

      await expect(press()).resolves.toMatchObject({ ok: true });
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(3));
      expect(engine.vendor.prompts.map(prompt => prompt.text)).toEqual([
        expect.stringContaining('Finish the interrupted work.'),
        expect.stringContaining('Continue where you left off'),
        expect.stringContaining('Continue where you left off'),
      ]);
      if (stop) {
        await conversation.stop();
        await expect(conversation.outcome()).resolves.toMatchObject({ status: 'cancelled' });
        expect(engine.vendor.prompts).toHaveLength(3);
        return;
      }

      const queued = conversation.sendWhileBusy('Now handle the waiting message.', 'wait for turn');
      await engine.vendor.say('The interrupted work is finished.');
      await engine.vendor.finishTurn();
      await expect(queued).resolves.toBeUndefined();
      await vi.waitFor(() => expect(engine.vendor.prompts.at(3)?.text).toContain('Now handle the waiting message.'));
      await engine.vendor.say('The waiting message is finished.');
      await engine.vendor.finishTurn();
      await vi.waitFor(() => expect(conversation.readOutcomes().map(outcome => outcome.status))
        .toEqual(['failed', 'failed', 'completed', 'completed']));
      expect(engine.vendor.prompts).toHaveLength(4);
    } finally {
      recovery.dispose();
      rpc.clearHandlers();
      await conversation.dispose();
      vi.restoreAllMocks();
    }
  });
}, 20_000);
