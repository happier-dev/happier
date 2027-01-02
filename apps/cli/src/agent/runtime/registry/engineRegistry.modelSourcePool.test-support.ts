import { join } from 'node:path';

import type { AgentSessionNativeHomeService, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import { expect, vi } from 'vitest';

import type { SessionBrokerApplicationEvidence } from '@/providers/broker/sessionBrokerApplicationEvidence';

import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { createNativeAgentSessionInteractionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { runSessionLoopLifecycle, type SessionLoopLifecycleParams } from '@/agent/runtime/session/loop/lifecycle';
import { createLifecycleParams, createMetadata, resolveEmptyLifecyclePromptPlan } from '@/agent/runtime/session/loop/lifecycle.testkit';
import { createDeferred } from '@/testkit/async/deferred';

import {
  createEventsFixture, createPluginContextFixture, createSdkExecFixture, createTerminalHostFixture,
} from '../../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import { createClaudeNativeSessionRuntimeFromOperations } from '../../../../../../packages/plugins/claude/src/agent/runtime/nativeRuntime';
import { createClaudeAgentSdkTurnOperations } from '../../../../../../packages/plugins/claude/src/agent/runtime/remote/sdk/session';
import { PI_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID } from '../../../../../../packages/plugins/pi/src/agent/auth/services/qualifiedPurposes';
import { PI_REQUEST_AUTH_CAPABILITY_PATH_ENV } from '../../../../../../packages/plugins/pi/src/agent/auth/services/requestAuth/index';
import { createPiAgentRuntime } from '../../../../../../packages/plugins/pi/src/agent/runtime/engine';
import { hostBoundaries } from '../../../../../../packages/plugins/pi/src/agent/runtime/nativeProcess.test-support';
import { PI_ASSISTANT_USAGE_RECORD_TYPE } from '../../../../../../packages/plugins/pi/src/agent/tools/extensionSource';

const providerSessionId = '01a221eb-92f1-724c-a468-7d220e4cf02d';
const modelId = 'gpt-4.1-nano';

type PiOpeningInput = {
  input: { text: string; localId: string };
  onNativeSpawn: () => Promise<void>;
  onNativePrompt: (message: string) => Promise<void>;
};

type PiChatGptBinding = Omit<NonNullable<Awaited<ReturnType<
  AgentSessionRuntimeContext['services']['connectedAccounts']['getBinding']
>>>, 'purpose'>;

async function openNativeSession(
  agent: 'claude' | 'pi', sessionId: string, cwd: string, piOpeningInput?: PiOpeningInput, piChatGptBinding?: PiChatGptBinding,
  claude?: { launchEnv: Record<string, string>; nativeHome: AgentSessionNativeHomeService },
) {
  const identity = { plugin: { id: `happier.agent.${agent}`, version: '0.0.0' }, agent: { id: agent } };
  const signal = new AbortController().signal;
  if (agent === 'claude') {
    const exec = createSdkExecFixture();
    const base = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
    const ctx = claude ? { ...base, agentRuntime: { ...base.agentRuntime, nativeHome: claude.nativeHome } } : base;
    const launchEnv = claude?.launchEnv ?? {};
    const operations = createClaudeAgentSdkTurnOperations({
      ctx, directory: cwd, launchEnv, permissionMode: 'default', initialProviderSessionId: providerSessionId, happierSessionId: sessionId,
    });
    const context = { ...identity, signal, session: { id: sessionId, services: {
      activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) },
    } } } as unknown as AgentSessionRuntimeContext;
    const session = createClaudeNativeSessionRuntimeFromOperations(operations,
      { kind: 'resume', sessionId, cwd, providerSessionId, launchEnvironment: { values: launchEnv, unset: [] } }, context);
    return {
      session, context,
      countPrompts: () => exec.written.filter(row => (row as { type?: unknown } | null)?.type === 'user').length,
      countClaudeSpawns: () => exec.spawnClient.mock.calls.length,
      async answer() {
        await exec.emit({ type: 'result', subtype: 'success', is_error: false, session_id: providerSessionId, result: 'Done' });
      },
      async refuse(response: { status: number; body: string; resetAtMs: number | null }) {
        if (response.status === 401) {
          await exec.emit({ type: 'assistant', error: 'authentication_failed', api_error_type: 'authentication_error',
            api_error_status: 401, message: { role: 'assistant', content: [{ type: 'text', text: response.body }] } });
          await exec.emit({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: providerSessionId,
            errors: [`401 ${response.body}`] });
          return;
        }
        await exec.emit({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: providerSessionId,
          errors: [response.resetAtMs === null ? `${response.status} ${response.body}`
            : `Claude AI usage limit reached|${Math.floor(response.resetAtMs / 1000)}`] });
      },
    };
  }
  const provider = piChatGptBinding ? 'openai-codex' : 'openai';
  const process = hostBoundaries(signal, { sessionId: providerSessionId, sessionFile: join(cwd, 'native.jsonl'),
    messageCount: 1, model: { id: modelId, provider } });
  if (piChatGptBinding) {
    process.getBinding.mockImplementation(async purpose => purpose === PI_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID
      ? { purpose, ...piChatGptBinding }
      : null);
  }
  if (piOpeningInput) {
    const spawn = process.spawn.getMockImplementation()!;
    process.spawn.mockImplementationOnce(async spec => {
      const handle = await spawn(spec);
      await piOpeningInput.onNativeSpawn();
      return handle;
    });
    const write = process.write.getMockImplementation()!;
    process.write.mockImplementation(async command => {
      if (isJsonObject(command) && command.type === 'prompt' && typeof command.message === 'string') {
        await piOpeningInput.onNativePrompt(command.message);
      }
      await write(command);
    });
  }
  const context = { ...process.context, ...identity };
  const runtime = await createPiAgentRuntime({ ...identity, signal });
  if (!runtime.sessions) throw new Error('Pi does not provide Session operations');
  const session = await runtime.sessions.open({ kind: 'create', cwd, sessionId,
    configuration: { model: { value: `${provider}/${modelId}`, updatedAtMs: 1 }, mode: { value: null, updatedAtMs: 0 },
      permissionIntent: { value: 'read-only', updatedAtMs: 0 }, options: {} },
    launchEnvironment: { values: { PI_CODING_AGENT_DIR: cwd,
      ...(piChatGptBinding ? { [PI_REQUEST_AUTH_CAPABILITY_PATH_ENV]: join(cwd, 'request-auth.json') } : {}),
    }, unset: [] },
  }, context);
  return {
    session, context,
    countPrompts: () => process.write.mock.calls.filter(([row]) => isJsonObject(row) && row.type === 'prompt').length,
    async answer() {
      await process.emit({ type: 'agent_start' });
      const message = { role: 'assistant', provider, model: modelId,
        stopReason: 'stop', content: [{ type: 'text', text: 'Done' }] };
      await process.emit({ type: 'message_update', message,
        assistantMessageEvent: { type: 'text_delta', delta: 'Done' } });
      await process.emit({ type: 'message_end', message });
      await process.emit({
        type: PI_ASSISTANT_USAGE_RECORD_TYPE, nativeSessionId: providerSessionId, inferenceId: 'fixture-answer',
        model: modelId, stopReason: 'stop', usage: { input: 3, output: 1, totalTokens: 4 },
      });
      await process.emit({ type: 'agent_end', willRetry: false });
    },
    async refuse(response: { status: number; body: string; errorMessage?: string }) {
      await process.emit({ type: 'agent_start' });
      await process.emit({ type: 'message_end', message: { role: 'assistant', provider, model: modelId, content: [],
        stopReason: 'error', errorMessage: response.errorMessage ?? `${response.status} ${response.body}` } });
      await process.emit({ type: 'agent_end', willRetry: false });
    },
  };
}

export async function startModelSourcePoolAppSession(params: {
  agent: 'claude' | 'pi';
  sessionId: string;
  cwd: string;
  model: SessionModelRef;
  catalogEntry: SessionLoopLifecycleParams['agentCatalogEntry'];
  piOpeningInput?: PiOpeningInput;
  piChatGptBinding?: PiChatGptBinding;
  claudeNativeHome?: AgentSessionNativeHomeService;
  environment?: Record<string, string>;
  appliedTeamModel?: NonNullable<ReturnType<NonNullable<SessionLoopLifecycleParams['hookRuntime']['readAppliedTeamCredentialModel']>>>;
  readFailureEvidence: SessionBrokerApplicationEvidence['readFailureEvidence'];
  notifyTurnLifecycle: NonNullable<SessionLoopLifecycleParams['deps']['notifyDaemonConnectedServiceTurnLifecycleFn']>;
  observeNewPendingPersonMessage?: SessionLoopLifecycleParams['session']['observeNewPendingPersonMessage'];
  projectTurnMutation?: (mutation: Parameters<NonNullable<SessionLoopLifecycleParams['session']['enqueueSessionTurnMutation']>>[0]) => void;
}) {
  const { agent, sessionId, cwd } = params;
  const base = createLifecycleParams({ sessionId, policyAgentId: agent, runPermissionModePromptLoopFn: runPermissionModePromptLoop });
  base.session.getProjectKey = () => null;
  if (params.observeNewPendingPersonMessage) {
    base.session.observeNewPendingPersonMessage = params.observeNewPendingPersonMessage;
  }
  let promptCount = 0;
  if (params.piOpeningInput) {
    promptCount += 1;
    base.permissionModeState.messageQueue.push(
      { ...params.piOpeningInput.input, userMessageSeq: promptCount }, { permissionMode: 'default' },
    );
  }
  const native = await openNativeSession(agent, sessionId, cwd, params.piOpeningInput, params.piChatGptBinding,
    params.claudeNativeHome ? { launchEnv: params.environment ?? {}, nativeHome: params.claudeNativeHome } : undefined);
  if (agent === 'pi') {
    // The stand-in Home acknowledges each transcript row so the resumed turn can settle.
    let committedSequence = 0;
    Object.assign(base.session, {
      enqueueAgentMessageCommitted: vi.fn<NonNullable<SessionLoopLifecycleParams['session']['enqueueAgentMessageCommitted']>>(async () => ({
        persisted: true, delivered: true, committedSequence: ++committedSequence,
      })),
    });
  }
  const runtime = createNativeAgentSessionInteractionOperations({
    session: native.session, context: native.context, sessionId, cwd,
    capabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
  });
  const mutations = vi.mocked(base.session.enqueueSessionTurnMutation!);
  if (params.projectTurnMutation) {
    mutations.mockImplementation(async mutation => { params.projectTurnMutation?.(mutation); });
  }
  const ready = createDeferred<() => void>();
  const running = runInHostedSessionScope({ environment: params.environment ?? {} }, () => runSessionLoopLifecycle({
    ...base, opts: { ...base.opts, startedBy: 'daemon' }, agentCatalogEntry: params.catalogEntry, runtime,
    hookRuntime: params.appliedTeamModel ? { ...runtime, readAppliedTeamCredentialModel: () => params.appliedTeamModel } : runtime,
    readActiveModelSelection: () => params.model,
    runtimeDirectory: cwd, runtimeMetadata: { ...createMetadata(), path: cwd, happyHomeDir: cwd },
    resolveFreshSessionSystemPrompt: resolveEmptyLifecyclePromptPlan,
    deps: { ...base.deps, notifyDaemonConnectedServiceTurnLifecycleFn: params.notifyTurnLifecycle,
      readTeamCredentialFailureEvidence: params.readFailureEvidence,
      registerRunnerTerminationHandlersFn: registration => {
        const handlers = registerRunnerTerminationHandlers({ ...registration, processLifecycleOwnership: 'caller' });
        ready.resolve(() => { handlers.requestTermination({ kind: 'killSession' }); });
        return handlers;
      } },
  }));
  void running.catch(error => ready.reject(error));
  const stop = await ready.promise;
  let failedCount = 0;
  let completedCount = 0;
  const answerTurn = async () => {
    await native.answer();
    completedCount += 1;
    await expect.poll(() => mutations.mock.calls.filter(([row]) => row.action === 'complete').length).toBe(completedCount);
  };
  return {
    countClaudeSpawns: () => native.countClaudeSpawns?.() ?? 0,
    answerTurn,
    readActiveTurnId: () => runtime.readActiveTurnAdmissionWitness?.()?.turnId ?? null,
    async prompt(input: { text: string; localId: string }) {
      promptCount += 1;
      base.permissionModeState.messageQueue.push({ ...input, userMessageSeq: promptCount }, { permissionMode: 'default' });
      await expect.poll(native.countPrompts).toBe(promptCount);
    },
    async refuse(response: { status: number; body: string; resetAtMs: number | null; errorMessage?: string }) {
      await native.refuse(response);
      failedCount += 1;
      await expect.poll(() => mutations.mock.calls.filter(([row]) => row.action === 'fail').length).toBe(failedCount);
      const failed = mutations.mock.calls.filter(([row]) => row.action === 'fail').at(-1)?.[0];
      if (!failed || failed.action !== 'fail') throw new Error('Expected the App Session failure');
      return failed.issue;
    },
    answerPiTurn: answerTurn,
    async dispose() {
      stop();
      await running;
      await runtime.resetOrDisposeRuntime();
    },
  };
}
