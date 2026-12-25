import { Console } from 'node:console';
import { PassThrough } from 'node:stream';
import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import type { AgentRuntimeFactory, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV } from '@happier-dev/plugin-sdk/connected-accounts';
import { SessionTurnMutationV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { projectSessionSummaryV1, SessionStatusResultSchema } from '@happier-dev/protocol/sessions/control/contract';

import { createKiloAgentRuntime } from '../../../../../packages/plugins/kilo/src/agent/runtime/factory.js';
import { KILO_CODEX_PURPOSE } from '../../../../../packages/plugins/kilo/src/agent/runtime/connectedAccounts.js';
import { createPiAgentRuntime } from '../../../../../packages/plugins/pi/src/agent/runtime/engine.js';
import { createCodeBuddyAgentRuntime } from '../../../../../packages/plugins/codebuddy/src/agent/runtime/factory.js';
import { CODEBUDDY_KEY_ACCOUNTS } from '../../../../../packages/plugins/codebuddy/src/agent/runtime/connectedAccounts.js';
import { createDroidAgentRuntime } from '../../../../../packages/plugins/droid/src/agent/runtime/factory.js';
import { DROID_NATIVE_KEY_PURPOSES } from '../../../../../packages/plugins/droid/src/agent/runtime/connectedAccount.js';
import { createCopilotAgentRuntime } from '../../../../../packages/plugins/copilot/src/agent/runtime/factory.js';
import { COPILOT_OPENAI_CODEX_PURPOSE_ID } from '../../../../../packages/plugins/copilot/src/agent/auth/services/accountPurposes.js';
import { createOpenCodeAgentRuntime } from '../../../../../packages/plugins/opencode/src/agent/runtime/nativeRuntime.js';
import { OPEN_CODE_OPENAI_API_KEY_PURPOSE_ID } from '../../../../../packages/plugins/opencode/src/agent/auth/services/purposes.js';
import { PI_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID } from '../../../../../packages/plugins/pi/src/agent/auth/services/requestAuth/purposes.js';
import { sanitizeNativeAgentSessionBoundaryError } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';
import { classifyPrimarySessionRuntimeIssue, readSessionPreparationFailureDiagnostic } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { reportSessionRunnerFailure } from '@/cli/resolveSessionRunnerFailureExitCode';
import { readSessionRunnerFailureCause } from '@/session/shared/spawnSessionContract';
import { logger } from '@/ui/logger';
import { deliverSessionTurnMutation } from '@/api/session/client/transport/mutations/deliverSessionTurnMutation';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { projectSessionSpawnFailure } from './projectSessionSpawnFailure';

vi.mock('axios');

describe('Connected Account default refusal', () => {
  it.each(['anthropic/claude-sonnet-4-5', 'google/gemini-2.5-pro'])('refuses an OpenCode model outside the selected account provider: %s', async modelId => {
    const purpose = OPEN_CODE_OPENAI_API_KEY_PURPOSE_ID;
    const service = { pluginId: 'happier.voice.openai', localId: 'openai' };
    const materialize = vi.fn(async () => { throw new Error('Foreign model must not acquire credentials'); });
    const open = vi.fn(async () => { throw new Error('Foreign model must not open native ACP'); });
    const context = { signal: new AbortController().signal,
      services: { connectedAccounts: { materialize,
        watch(_purpose: string, callback: () => void) { callback(); return { dispose() {} }; },
        async getBinding(requested: string) { return requested === purpose
          ? { purpose, service, account: { service, accountId: 'primary' }, target: { kind: 'account', displayName: 'Primary' } }
          : null; },
      } }, protocols: { acp: { open } },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = await createOpenCodeAgentRuntime({ plugin: { id: 'happier.agent.opencode', version: '0.0.0' },
      agent: { id: 'opencode' }, signal: context.signal });
    const failure = await runtime.sessions!.open({ kind: 'create', sessionId: 'opencode-foreign-model', cwd: '/workspace',
      configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: modelId, selectionSource: 'explicit', updatedAtMs: 1 },
        permissionIntent: { value: 'read-only', updatedAtMs: 0 }, options: {} },
    }, context).catch((error: unknown) => sanitizeNativeAgentSessionBoundaryError(error, true));
    expect(readSessionPreparationFailureDiagnostic(failure).failureCause).toMatchObject({
      code: 'opencode_connected_account_model_required', phase: 'client_start',
      failureReason: 'model_selection_required', retryable: false,
    });
    expect(materialize).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['pi', 'codebuddy', 'droid', 'kilo', 'copilot', 'opencode'] as const)('retains %s model-pick guidance through native startup, durable status and launch Action projection', async agentId => {
    const factories: Readonly<Record<typeof agentId, AgentRuntimeFactory>> = {
      pi: createPiAgentRuntime, codebuddy: createCodeBuddyAgentRuntime, droid: createDroidAgentRuntime, kilo: createKiloAgentRuntime, copilot: createCopilotAgentRuntime, opencode: createOpenCodeAgentRuntime,
    };
    const purpose = { pi: PI_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID,
      codebuddy: CODEBUDDY_KEY_ACCOUNTS[0].purpose, droid: DROID_NATIVE_KEY_PURPOSES[0].purpose,
      kilo: KILO_CODEX_PURPOSE, copilot: COPILOT_OPENAI_CODEX_PURPOSE_ID,
      opencode: OPEN_CODE_OPENAI_API_KEY_PURPOSE_ID }[agentId];
    const service = agentId === 'codebuddy' ? CODEBUDDY_KEY_ACCOUNTS[0].service
      : agentId === 'droid' ? DROID_NATIVE_KEY_PURPOSES[0].service
      : agentId === 'opencode' ? { pluginId: 'happier.voice.openai', localId: 'openai' }
      : { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    // The Connected Account and OS adapters are genuine host boundaries. Keep the
    // Agent preparation, refusal, host classifiers and persistence writer real.
    const services = {
      connectedAccounts: {
        materialize: vi.fn(async () => { throw new Error('Default model must not acquire credentials'); }),
        watch(_purpose: string, callback: () => void) { callback(); return { dispose() {} }; },
        async getBinding(requested: string) { return requested === purpose
          ? { purpose, service, account: { service, accountId: 'primary' }, target: { kind: 'account', displayName: 'Primary' } }
          : null; },
      },
      exec: { clients: { spawn: vi.fn(() => { throw new Error('Default model must not start the native Agent'); }) } },
    };
    const context = {
      signal: new AbortController().signal,
      services,
      session: { id: `${agentId}-default-refusal`, services },
      protocols: { acp: { open: vi.fn(async () => { throw new Error('Default model must not open native ACP'); }) } },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = await factories[agentId]({ plugin: { id: `happier.agent.${agentId}`, version: '0.0.0' },
      agent: { id: agentId }, signal: context.signal });
    if (!runtime.sessions) throw new Error('Missing Agent Session runtime');
    const failure = await runtime.sessions.open({
      kind: 'create', sessionId: `${agentId}-default-refusal`, cwd: '/workspace',
      // Kilo consumes the capability already admitted by the host at launch.
      ...(agentId === 'kilo' ? { launchEnvironment: {
        values: { [CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV]: '/private/request-auth-capability.json' }, unset: [],
      } } : {}),
      configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: 'read-only', updatedAtMs: 0 }, options: {} },
    }, context).catch((error: unknown) => sanitizeNativeAgentSessionBoundaryError(error, true));
    const expectedCause = {
      code: agentId === 'opencode' ? 'opencode_connected_account_model_required' : 'agent_startup_model_reconciliation_failed',
      phase: 'client_start', failureReason: 'model_selection_required', retryable: false,
    };
    expect(readSessionPreparationFailureDiagnostic(failure).failureCause).toMatchObject(expectedCause);
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', provider: agentId, error: failure });
    expect(issue).toMatchObject({ code: 'agent_startup_model_reconciliation_failed',
      sanitizedPreview: expect.stringMatching(/choose.*model/iu),
      failureCause: expectedCause });
    const mutations: unknown[] = [];
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }) });
    const lifecycle = createSessionTurnLifecycle({ session: { sessionId: 'c1234567890123456789012345',
      enqueueSessionTurnMutation: async mutation => {
        const delivered = await deliverSessionTurnMutation({ token: 'token', mutation,
          // Only the authenticated Home transport is substituted. Keep public
          // diagnostic privacy projection, strict decoding and status reading real.
          socket: { connected: true, emit: vi.fn(), emitWithAck: async (_event: string, payload: unknown) => {
            const published = SessionTurnMutationV1Schema.parse(payload);
            mutations.push(published);
            return { ok: true, receipt: { v: published.v, sessionId: published.sessionId, mutationId: published.mutationId,
              ...('turnId' in published && published.turnId ? { turnId: published.turnId } : {}),
              action: published.action, decision: 'applied', observedAt: published.observedAt, appliedAt: published.observedAt } };
          } },
        });
        expect(delivered).toEqual({ delivered: true, path: 'socket' });
      },
    } });
    try { await lifecycle.failTurn({ issue, allocateWhenIdle: true }); }
    finally { lifecycle.dispose(); }
    expect(mutations).toContainEqual(expect.objectContaining({ action: 'fail', issue: expect.objectContaining({
      code: issue.code, sanitizedPreview: issue.sanitizedPreview, failureCause: issue.failureCause,
    }) }));
    const publishedFailure = mutations.map(mutation => SessionTurnMutationV1Schema.parse(mutation))
      .find(mutation => mutation.action === 'fail');
    if (publishedFailure?.action !== 'fail') throw new Error('Missing public failure');
    const status = SessionStatusResultSchema.parse({ session: projectSessionSummaryV1({
      row: createSessionRecordFixture({ id: publishedFailure.sessionId, lastRuntimeIssue: publishedFailure.issue }),
      metadata: null, encryption: null,
    }) });
    expect(status.session.lastRuntimeIssue).toMatchObject({ sanitizedPreview: issue.sanitizedPreview,
      failureCause: { failureReason: 'model_selection_required', retryable: false } });

    const stderr = new PassThrough();
    let output = '';
    stderr.on('data', chunk => { output += String(chunk); });
    const writer = new Console({ stdout: stderr, stderr });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(writer.error.bind(writer));
    const file = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const fatal = vi.spyOn(logger, 'fatal').mockImplementation(() => {});
    try { expect(reportSessionRunnerFailure(failure)).toBe(1); }
    finally { consoleError.mockRestore(); file.mockRestore(); fatal.mockRestore(); stderr.end(); }
    const failureCause = readSessionRunnerFailureCause(output);
    expect(failureCause).toMatchObject(expectedCause);
    const result = SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
      errorCode: 'spawn_failed', errorMessage: 'Session launch failed',
      errorDetail: { kind: 'launch_error', code: 'spawn_failed', message: 'Session launch failed', failureCause },
    }));
    expect(result).toMatchObject({ type: 'error', retryable: false,
      launchError: { code: issue.code, message: issue.sanitizedPreview, failureCause } });
    expect(context.services.exec.clients.spawn).not.toHaveBeenCalled();
    expect(context.services.connectedAccounts.materialize).not.toHaveBeenCalled();
    expect(context.protocols.acp.open).not.toHaveBeenCalled();
  });
});
