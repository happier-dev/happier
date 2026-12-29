import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createAgentSessionTurnInvariant } from '@happier-dev/agent-session-host/agentSessionTurnInvariant';
import { createCodexNativeAppServerSessionRuntime } from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/native.js';
import { withCodexNativeAttachFixture, codexNativePreparationFailureCases, codexNativeRetryProviderBinding } from '../../../../../../../packages/plugins/codex/src/agent/runtime/appServer/runtime.nativeAttach.test-support.js';
import { createCodexAgentRuntime } from '../../../../../../../packages/plugins/codex/src/agent/runtime/engine.js';
import { createVoiceSessionContextLease } from '@/agent/runtime/bridges/executionRun/testkit/nativeSessionContext';
import { createNativeAgentSessionInteractionHostRuntime,
  type NativeAgentSessionContextLeaseFactory } from '@/agent/runtime/bridges/executionRun/nativeAgentExecutionRun';
import { createLazyExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/hostRuntime/lazy';
import { withExecutionRunHostRuntimeCleanup } from '@/agent/runtime/bridges/executionRun/hostRuntime/cleanup';
import { CODEX_PREFLIGHT_SESSION_CONTROLS } from '@happier-dev/plugins-codex/agent/lifecycle/preflight/sessionControls';
import { createExecutionRunDiagnosticError, projectExecutionRunError } from '@/agent/runtime/bridges/executionRun/errors';

// Isolate only the OS-user startup lock; the client, native admission and host
// lifecycle owners execute against the fixture's real JSON-RPC socket.
vi.mock('node:os', async importOriginal => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: process.env.TMPDIR || actual.userInfo().homedir }) };
});

async function openRetainedCodexRun(runId: string, cwd: string, session: AgentSessionRuntime) {
  const host = createNativeAgentSessionInteractionHostRuntime({
    lease: { pluginId: 'happier.agent.codex', pluginVersion: '0.0.0', agentId: 'codex',
      localAgentId: 'codex', occurrenceId: runId, isCurrent: () => true },
    runtime: { sessions: { open: () => session } },
    options: { cwd, runId, scope: 'session_owned', backendId: 'codex', permissionMode: 'read_only' },
    sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false },
    createSessionContext: ({ services, signal }) => {
      const fixture = createVoiceSessionContextLease({ services, signal, async dispose() {} });
      return { ...fixture, context: { ...fixture.context, agent: { id: 'codex' },
        session: { ...fixture.context.session, id: 'actual-happier-session' } } };
    },
  });
  try {
    await host.provisionRuntime({ resumeRuntimeId: 'fresh-thread' });
    return host;
  } catch (error) {
    await host.dispose();
    throw error;
  }
}

describe('native start admission through the retained Run owner', () => {
  it('opens one Codex app-server fork through the retained Run owner', async () => {
    await withCodexNativeAttachFixture(async ({ exec, launchEnvironment, directory, requests }) => {
      const controller = new AbortController();
      const runtime = await createCodexAgentRuntime({ plugin: { id: 'happier.agent.codex', version: '0.0.0' },
        agent: { id: 'codex' }, signal: controller.signal });
      const createSessionContext: NativeAgentSessionContextLeaseFactory = ({ services, signal }) =>
        createVoiceSessionContextLease({ services: { ...services, exec, logger: {
          debug() {}, info() {}, warn() {}, error() {},
        } }, signal, async dispose() {} });
      const opened = vi.fn();
      const prepareReplay = vi.fn<() => Promise<void>>();
      const runId = 'side-question-fork';
      const common = { runtime, createSessionContext, generationSignal: controller.signal,
        lease: { pluginId: 'happier.agent.codex', pluginVersion: '0.0.0', agentId: 'codex', localAgentId: 'codex',
          occurrenceId: runId, isCurrent: () => true },
        options: { cwd: directory, runId, scope: 'session_owned' as const, backendId: 'codex',
          permissionMode: 'read_only', isolation: { env: launchEnvironment.values },
          configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: 'fixture-model', updatedAtMs: 1 },
            permissionIntent: { value: 'read-only' as const, updatedAtMs: 1 }, options: {} },
          start: { intent: 'side_question' as const, runClass: 'bounded' as const, retentionPolicy: 'resumable' as const,
            sideQuestionNativeFork: {
              source: { sessionId: 'parent-session', providerSessionId: 'source-thread', cwd: directory },
              onOpened: opened, prepareReplay,
            },
          },
        },
      };
      const host = createNativeAgentSessionInteractionHostRuntime({ ...common,
          sessionCapabilities: { open: ['create', 'resume', 'fork'], delivery: ['newTurn'], cancel: true } });
      try {
        await host.provisionRuntime();
        expect(requests.filter(({ method }) => method === 'thread/fork')).toMatchObject([
          { params: { threadId: 'source-thread' } },
        ]);
        expect(requests.some(({ method }) => method === 'thread/start')).toBe(false);
        expect(opened).toHaveBeenCalledOnce();
        expect(prepareReplay).not.toHaveBeenCalled();
      } finally {
        await host.dispose();
        controller.abort();
      }
    });
  });

  it.each(['create', 'resume'] as const)('bounds custom Provider retries through the Session-owned Run entry (%s)', async kind => {
    const logger = { debug: vi.fn(), warn: vi.fn() };
    const modelProvider = 'happier_0123456789abcdef0123456789abcdef';
    const providerBinding = codexNativeRetryProviderBinding();
    await withCodexNativeAttachFixture(async ({ runtime: seed, exec, launchEnvironment, directory, requests, emitNotification }) => {
      if (kind === 'resume') await seed.prepareProviderCliAttach();
      const controller = new AbortController();
      const runtime = await createCodexAgentRuntime({ plugin: { id: 'happier.agent.codex', version: '0.0.0' },
        agent: { id: 'codex' }, signal: controller.signal });
      const createSessionContext: NativeAgentSessionContextLeaseFactory = ({ services, signal }) =>
        createVoiceSessionContextLease({ services: { ...services, exec, logger: {
          ...logger, info() {}, error() {},
        } }, signal, async dispose() {} });
      const runId = `custom-retry-${kind}`;
      const common = { runtime, createSessionContext, generationSignal: controller.signal,
        lease: { pluginId: 'happier.agent.codex', pluginVersion: '0.0.0', agentId: 'codex', localAgentId: 'codex',
          occurrenceId: runId, isCurrent: () => true },
        options: { cwd: directory, runId, scope: 'session_owned' as const, backendId: 'codex',
          permissionMode: 'read_only', isolation: { env: launchEnvironment.values }, providerBinding,
          configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: 'gpt-5', updatedAtMs: 1 },
            permissionIntent: { value: 'read-only' as const, updatedAtMs: 1 }, options: {} },
          start: { intent: 'delegate' as const, runClass: 'bounded' as const,
            retentionPolicy: 'resumable' as const } },
      };
      const host = createNativeAgentSessionInteractionHostRuntime({ ...common,
          sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } });
      try {
        const { runtimeId } = await host.provisionRuntime(kind === 'resume' ? { resumeRuntimeId: 'fresh-thread' } : undefined);
        await expect(host.deliverInput(runtimeId, { text: 'Reply OK.' })).resolves.toMatchObject({ status: 'admitted' });
        const method = kind === 'resume' ? 'thread/resume' : 'thread/start';
        expect(requests.findLast(request => request.method === method)?.params).toMatchObject({
          modelProvider, config: { ...providerBinding.materialization.engineConfig.config,
            'features.unbounded_connection_retries': false },
        });
        expect(logger.debug).toHaveBeenCalledWith('Codex app-server thread retry policy', {
          method, isExecutionRun: true, hasUnboundedConnectionRetriesOverride: true, unboundedConnectionRetries: false,
        });
        const error = { codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } }, message: 'Connection failed' };
        emitNotification('error', { threadId: 'fresh-thread', turnId: 'turn-1', willRetry: true, error });
        await vi.waitFor(() => expect(logger.debug).toHaveBeenCalledWith(
          'Codex app-server awaiting terminal notification after provider error', expect.objectContaining({ willRetry: true }),
        ));
        expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1);
        expect(requests.filter(request => request.method === 'turn/interrupt')).toHaveLength(0);
        const completion = host.waitForTurnCompletion();
        const failure = expect(completion).rejects.toBeInstanceOf(Error);
        emitNotification('turn/completed', { threadId: 'fresh-thread', turn: { id: 'turn-1', status: 'failed', error } });
        await failure;
        expect(logger.debug.mock.calls.filter(([message]) => message === 'Codex app-server thread retry policy'))
          .toHaveLength(requests.filter(request => request.method === 'thread/start' || request.method === 'thread/resume').length);
      } finally { await host.dispose(); controller.abort(); }
    }, { logger, turnIdForStart: () => 'turn-1' });
  });

  it.each(codexNativePreparationFailureCases())('retains the cause of $title before dispatch through the Session and public Run', async ({ phase, code, retryable, options }) => {
    const warnings: unknown[] = [];
    await withCodexNativeAttachFixture(async ({ runtime, requests, directory }) => {
      const session = createCodexNativeAppServerSessionRuntime(runtime, 'actual-happier-session');
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch(event => events.push(event));
      const runId = 'preparation-cause-run';
      const run = await openRetainedCodexRun(runId, directory, session);
      try {
        const result = await run.deliverInput(runId, { text: 'PRIVATE_PROMPT' }, { localId: 'preparation-input' });
        expect(result).toMatchObject({ status: 'rejected', diagnostic: {
          code, details: { failureCause: { phase } },
        } });
        if ('initializeFailure' in options) expect(result).toMatchObject({ diagnostic: {
          details: { failureCause: { providerErrorCode: options.initializeFailure.code } },
        } });
        const rejected = events.filter(event => event.kind === 'input-rejected');
        expect(rejected).toHaveLength(1);
        expect(rejected[0]).toMatchObject({ retryable });
        expect(events.filter(event => ['turn-start', 'turn-failed', 'input-custody-unknown'].includes(event.kind))).toHaveLength(0);
        if (!result.diagnostic) throw new Error('Missing preparation diagnostic');
        const publicError = projectExecutionRunError(createExecutionRunDiagnosticError(result.diagnostic, 1, 'codex'));
        expect(publicError).toMatchObject({ code, runtimeIssueV1: { code, failureCause: { phase } } });
        expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(0);
        expect(warnings).toHaveLength(1);
        expect(JSON.stringify([events, publicError, warnings])).not.toContain('PRIVATE_');
      } finally { await run.dispose(); }
    }, { ...options, logger: { debug() {}, warn: (...args) => { warnings.push(args); } } });
  });

  it('carries a native HTTP 401 through the Session issue and public Run error without retrying', async () => {
    await withCodexNativeAttachFixture(async ({ openConfiguredSession, emitNotification, requests, directory }) => {
      const runtime = await openConfiguredSession();
      const failed = new Promise<Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }>>(resolve => {
        runtime.watch(event => { if (event.kind === 'turn-failed') resolve(event); });
      });
      const runId = 'native-auth-run';
      const run = await openRetainedCodexRun(runId, directory, runtime);
      try {
        await expect(run.deliverInput(runId, { text: 'hello' }, { localId: 'native-auth-input' }))
          .resolves.toMatchObject({ status: 'admitted' });
        const completion = run.waitForTurnCompletion!().catch((error: unknown) => error);
        const turnStart = requests.find(request => request.method === 'turn/start');
        emitNotification('turn/completed', { threadId: turnStart?.params.threadId, turn: {
          id: 'turn-1', status: 'failed', error: {
            message: 'Missing bearer or basic authentication in header. PRIVATE_BODY',
            codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } },
          },
        } });
        const event = await failed;
        expect(event.diagnostic).toMatchObject({ code: 'provider_endpoint_auth_required',
          message: 'Sign in to Codex or choose a Codex account.', details: { source: 'auth_error',
            failureCause: { phase: 'turn', failureReason: 'authentication_required', httpStatus: 401 } } });
        const publicError = projectExecutionRunError(await completion);
        expect(publicError).toMatchObject({ code: 'agent_signed_out', message: 'Sign in to Codex or choose an account for Codex.', runtimeIssueV1: {
          code: 'provider_endpoint_auth_required', source: 'auth_error', agentId: 'codex',
          failureCause: { phase: 'turn', failureReason: 'authentication_required', httpStatus: 401 },
        } });
        expect(JSON.stringify(publicError)).not.toContain('PRIVATE_');
        expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1);
      } finally { await run.dispose(); }
    }, { turnIdForStart: () => 'turn-1' });
  });
  it('reports the prepared Run prefix reservation at the provider scalar boundary', async () => {
    const readMaxInputUnicodeCharacters = () => CODEX_PREFLIGHT_SESSION_CONTROLS.resolveMaxInputUnicodeCharacters({ accountSettings: null });
    const limit = readMaxInputUnicodeCharacters();
    if (limit === null) throw new Error('Native Codex input capacity is unavailable');
    const skillIndex = 'Available Run skills: 🧭 review';
    const prefixCharacters = Array.from(skillIndex).length + 2;
    for (const overflow of [0, 1]) {
      await withCodexNativeAttachFixture(async ({ exec, launchEnvironment, directory, requests }) => {
        const controller = new AbortController();
        const runtime = await createCodexAgentRuntime({ plugin: { id: 'happier.agent.codex', version: '0.0.0' },
          agent: { id: 'codex' }, signal: controller.signal });
        let contextPreparations = 0;
        const createSessionContext: NativeAgentSessionContextLeaseFactory = ({ services, signal }) => {
          contextPreparations += 1;
          // Substitute process and log sinks; the host, Codex runtime and codec stay real.
          const lease = createVoiceSessionContextLease({ services: { ...services, exec,
            logger: { debug() {}, info() {}, warn() {}, error() {} } }, signal, async dispose() {} });
          return { ...lease, skillIndex };
        };
        const common = { runtime, createSessionContext, readMaxInputUnicodeCharacters, generationSignal: controller.signal,
          lease: { pluginId: 'happier.agent.codex', pluginVersion: '0.0.0', agentId: 'codex', localAgentId: 'codex',
            occurrenceId: `budget-${overflow}`, isCurrent: () => true },
          options: { cwd: directory, runId: `budget-${overflow}`, scope: 'session_owned' as const, backendId: 'codex',
            permissionMode: 'read_only', isolation: { env: launchEnvironment.values },
            configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: 'fixture-model', updatedAtMs: 1 },
              permissionIntent: { value: 'read-only' as const, updatedAtMs: 1 }, options: {} },
            start: { intent: 'review' as const, runClass: 'bounded' as const,
              retentionPolicy: 'resumable' as const } },
        };
        const nativeHost = createNativeAgentSessionInteractionHostRuntime({ ...common,
            sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } });
        const host = createLazyExecutionRunHostRuntime({ resolveRuntime: async () =>
          withExecutionRunHostRuntimeCleanup(nativeHost, async () => {}) });
        try {
          expect(host.prepareInputBudget).toBeTypeOf('function');
          const budget = await host.prepareInputBudget!();
          expect(budget).toBe(limit - prefixCharacters);
          if (budget === undefined) throw new Error('Prepared native Run input budget is unavailable');
          await expect(host.prepareInputBudget!()).resolves.toBe(budget);
          expect(contextPreparations).toBe(1);
          expect(requests.filter(request => ['thread/start', 'turn/start'].includes(request.method))).toEqual([]);
          const { runtimeId } = await host.provisionRuntime();
          const input = { text: `${'x'.repeat(budget - 1 + overflow)}🧭`, structuredInput: { v: 1, skillMentions: [
            { id: 'review', name: 'review', path: '/skills/review/SKILL.md', displayName: 'Review' },
          ] } };
          const delivery = host.deliverInput(runtimeId, input);
          if (!overflow) {
            await expect(delivery).resolves.toMatchObject({ status: 'admitted' });
          } else {
            await expect(delivery).resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'provider_input_too_large' } });
          }
          const turnStarts = requests.filter(request => request.method === 'turn/start');
          expect(turnStarts).toHaveLength(1);
          const submitted = turnStarts[0]?.params.input;
          expect(submitted).toContainEqual({ type: 'text', text: `${skillIndex}\n\n${input.text}` });
          expect(submitted).toContainEqual({ type: 'skill', name: 'review', path: '/skills/review/SKILL.md' });
          expect(contextPreparations).toBe(1);
        } finally { await host.dispose(); controller.abort(); }
      }, { maxInputUnicodeCharacters: limit });
    }
  });

  it.each([
    { title: 'generic application refusal', characters: 12, code: -32000, data: { privateBody: 'PRIVATE_PROVIDER_DETAIL' }, reason: 'provider_request_rejected', structuredInput: undefined },
    { title: 'provider size refusal above 1 MB', characters: 1_048_577, code: -32602,
      data: { input_error_code: 'input_too_large', max_chars: 1_048_576, actual_chars: 1_048_577, privateBody: 'PRIVATE_PROVIDER_DETAIL' },
      reason: 'provider_input_too_large', structuredInput: undefined },
    { title: 'provider size refusal with structured input', characters: 1_048_577, code: -32602,
      data: { input_error_code: 'input_too_large', max_chars: 1_048_576, actual_chars: 1_048_577, privateBody: 'PRIVATE_PROVIDER_DETAIL' },
      reason: 'provider_input_too_large', structuredInput: { v: 1, skillMentions: [
        { id: 'review', name: 'review', path: '/skills/review/SKILL.md', displayName: 'Review' },
      ] } },
  ])('settles $title without an accepted turn or orphan running Run', async ({ characters, code, data, reason, structuredInput }) => {
    await withCodexNativeAttachFixture(async ({ openConfiguredSession, requests, directory }) => {
      const session = await openConfiguredSession();
      const events: AgentSessionRuntimeEvent[] = [];
      const invariant = createAgentSessionTurnInvariant({ sessionId: 'actual-happier-session' });
      const violations: string[] = [];
      session.watch(event => {
        events.push(event);
        const observation = invariant.observe(event);
        if (observation.status === 'rejected') violations.push(observation.diagnostic.code);
      });
      const runId = 'refused-run';
      const run = await openRetainedCodexRun(runId, directory, session);
      try {
        const result = await run.deliverInput(runId, { text: 'x'.repeat(characters),
          ...(structuredInput ? { structuredInput } : {}),
        }, { localId: 'exact-refused-input' });
        expect(result).toMatchObject({ status: 'rejected', diagnostic: { code: reason,
          details: { providerErrorCode: code, method: 'turn/start', messageClass: 'JsonRpcApplicationError' } } });
        expect(events.filter(event => event.kind === 'input-rejected')).toEqual([
          expect.objectContaining({ inputIds: ['exact-refused-input'], retryable: false, diagnostic: result.diagnostic }),
        ]);
        expect(events.filter(event => ['input-accepted', 'input-custody-unknown', 'turn-start', 'turn-failed', 'runtime-ended'].includes(event.kind))).toEqual([]);
        const failure = await run.waitForTurnCompletion!().catch((error: unknown) => error);
        const publicError = projectExecutionRunError(failure);
        expect(publicError).toMatchObject({ code: reason });
        expect(invariant.read()).toMatchObject({ activeTurnId: null, knownTurnCount: 0, pendingAcceptedTurnCount: 0 });
        expect(violations).toEqual([]);
        expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1);
        const input = requests.find(request => request.method === 'turn/start')?.params.input;
        expect(Array.isArray(input) && input[0]?.text.length).toBe(characters);
        if (structuredInput) expect(input).toContainEqual({ type: 'skill', name: 'review', path: '/skills/review/SKILL.md' });
        expect(JSON.stringify([events, publicError, result])).not.toContain('PRIVATE_PROVIDER_DETAIL');
        if (reason === 'provider_input_too_large') expect(result.diagnostic?.details).toMatchObject({ maxChars: 1_048_576, actualChars: characters });
      } finally { await run.dispose(); }
    }, { turnStartFailure: { code, message: 'PRIVATE_PROVIDER_DETAIL', data } });
  });

  it.each([
    { name: 'a refused command', status: 'denied', targetItemId: 'command-1', itemStatus: 'declined', refusedRow: 'command-1' },
    { name: 'a refusal without an item', status: 'denied', targetItemId: null, itemStatus: 'completed', refusedRow: 'review-1' },
    { name: 'an approval', status: 'approved', targetItemId: 'command-1', itemStatus: 'completed', refusedRow: null },
    { name: 'an unknown status', status: 'some-later-status', targetItemId: 'command-1', itemStatus: 'completed', refusedRow: null },
  ])("shows $name by Codex's own reviewer in the Run", async ({ status, targetItemId, itemStatus, refusedRow }) => {
    await withCodexNativeAttachFixture(async ({ directory, openConfiguredSession, emitNotification }) => {
      const host = await openRetainedCodexRun('reviewed-run', directory, await openConfiguredSession());
      const messages: Array<Readonly<{ type: string }>> = [];
      const unsubscribe = host.subscribeMessages(message => messages.push(message));
      try {
        await host.deliverInput('reviewed-run', { text: 'Remove the build.' }, { turnId: 'reviewed-turn' });
        const turn = { threadId: 'fresh-thread', turnId: 'provider-turn-1' };
        const item = { type: 'commandExecution', id: 'command-1', command: 'rm -rf build', cwd: directory, status: 'inProgress',
          commandActions: [], processId: null, aggregatedOutput: null, exitCode: null, durationMs: null };
        emitNotification('item/started', { ...turn, item });
        // Shape from Codex CLI 0.177.3, which sends the item's own end right after it.
        emitNotification('item/autoApprovalReview/completed', { ...turn, startedAtMs: 1, completedAtMs: 2, reviewId: 'review-1', targetItemId,
          decisionSource: 'agent', review: { status, riskLevel: 'high', userAuthorization: 'low', rationale: 'It deletes files.' },
          action: { type: 'command', source: 'shell', command: item.command, cwd: directory } });
        emitNotification('item/completed', { ...turn, item: { ...item, status: itemStatus, ...(itemStatus === 'completed' ? { exitCode: 0 } : {}) } });
        emitNotification('turn/completed', { threadId: turn.threadId, turn: { id: turn.turnId, status: 'completed' } });
        await host.waitForTurnCompletion?.();
        const refused = messages.filter(message => message.type === 'tool-result' && 'isError' in message && message.isError === true);
        expect(refused).toEqual(refusedRow ? [expect.objectContaining({ callId: refusedRow, result: expect.objectContaining({
          failureReason: "Codex's automatic review refused this (high risk): It deletes files." }) })] : []);
        expect(messages).toContainEqual(expect.objectContaining({ type: 'tool-result', callId: 'command-1' }));
      } finally {
        unsubscribe();
        await host.dispose();
      }
    });
  });

  it('keeps a provider refusal private through the native retained Run host', async () => {
    await withCodexNativeAttachFixture(async ({ exec, launchEnvironment, directory, requests }) => {
      const controller = new AbortController();
      const runtime = await createCodexAgentRuntime({ plugin: { id: 'happier.agent.codex', version: '0.0.0' },
        agent: { id: 'codex' }, signal: controller.signal });
      const runId = 'retained-refused-run';
      const host = createNativeAgentSessionInteractionHostRuntime({
        runtime, generationSignal: controller.signal,
        createSessionContext: ({ services, signal }) =>
          createVoiceSessionContextLease({ services: { ...services, exec, logger: {
            debug() {}, info() {}, warn() {}, error() {},
          } }, signal, async dispose() {} }),
        lease: { pluginId: 'happier.agent.codex', pluginVersion: '0.0.0', agentId: 'codex', localAgentId: 'codex',
          occurrenceId: runId, isCurrent: () => true },
        options: { cwd: directory, runId, scope: 'session_owned', backendId: 'codex',
          permissionMode: 'read_only', isolation: { env: launchEnvironment.values },
          configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: 'fixture-model', updatedAtMs: 1 },
            permissionIntent: { value: 'read-only', updatedAtMs: 1 }, options: {} },
          start: { intent: 'delegate', runClass: 'long_lived', retentionPolicy: 'resumable' } },
        sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
      });
      const observeOutcome = vi.fn();
      const unsubscribe = host.subscribeProviderInputOutcomes?.(observeOutcome);
      try {
        const { runtimeId } = await host.provisionRuntime();
        const admission = await host.deliverInput(runtimeId, { text: 'Reply OK.' }, { localId: 'refused-input' });
        expect(admission).toMatchObject({ status: 'rejected', diagnostic: { code: 'provider_request_rejected' } });
        expect(requests.filter(({ method }) => method === 'turn/start')).toHaveLength(1);
        expect(observeOutcome).toHaveBeenCalledWith(expect.objectContaining({
          kind: 'rejected_before_effect', localId: 'refused-input',
          diagnostic: expect.objectContaining({ code: 'provider_request_rejected' }),
        }));
        expect(JSON.stringify({ admission, observations: observeOutcome.mock.calls })).not.toContain('PRIVATE_PROVIDER_DETAIL');
      } finally {
        unsubscribe?.();
        await host.dispose();
        controller.abort();
      }
    }, { turnStartFailure: { code: -32000, message: 'PRIVATE_PROVIDER_DETAIL' } });
  });

  it('keeps a disconnect without a response unknown and discards unaccepted lifecycle', async () => {
    await withCodexNativeAttachFixture(async ({ openConfiguredSession }) => {
      const session = await openConfiguredSession();
      const events: AgentSessionRuntimeEvent[] = [];
      const invariant = createAgentSessionTurnInvariant({ sessionId: 'actual-happier-session' });
      const violations: string[] = [];
      session.watch(event => {
        events.push(event);
        const observation = invariant.observe(event);
        if (observation.status === 'rejected') violations.push(observation.diagnostic.code);
      });
      const result = await session.send({ inputIds: ['lost-input'], input: { text: 'Reply OK.' },
        delivery: { kind: 'newTurn', turnId: 'lost-turn' } });
      expect(result).toMatchObject({ status: 'unavailable', diagnostic: { code: 'codex_send_outcome_unknown' } });
      expect(events.filter(event => event.kind === 'input-custody-unknown')).toHaveLength(1);
      expect(events.filter(event => ['input-accepted', 'input-rejected', 'turn-start', 'turn-failed'].includes(event.kind))).toEqual([]);
      expect(invariant.read()).toMatchObject({ activeTurnId: null, knownTurnCount: 0, pendingAcceptedTurnCount: 0 });
      expect(violations).toEqual([]);
    }, { disconnectBeforeTurnStartResponse: true });
  });

  it('preserves accepted turn output and completion while a steer request is refused', async () => {
    let publishAcceptedTurnOutput!: () => void;
    await withCodexNativeAttachFixture(async ({ openConfiguredSession, emitNotification }) => {
      publishAcceptedTurnOutput = () => {
        emitNotification('item/agentMessage/delta', {
          threadId: 'fresh-thread', turnId: 'provider-turn-1', itemId: 'accepted-message', delta: 'Existing accepted turn output.',
        });
        emitNotification('turn/completed', {
          threadId: 'fresh-thread', turn: { id: 'provider-turn-1', status: 'completed' },
        });
      };
      const session = await openConfiguredSession();
      const events: AgentSessionRuntimeEvent[] = [];
      const invariant = createAgentSessionTurnInvariant({ sessionId: 'actual-happier-session' });
      const violations: string[] = [];
      session.watch(event => {
        events.push(event);
        const observation = invariant.observe(event);
        if (observation.status === 'rejected') violations.push(observation.diagnostic.code);
      });
      await expect(session.send({ inputIds: ['accepted-input'], input: { text: 'Start the turn.' },
        delivery: { kind: 'newTurn', turnId: 'accepted-turn' } })).resolves.toMatchObject({ status: 'admitted' });
      const result = await session.send({ inputIds: ['refused-steer'], input: { text: 'Steer this turn.' },
        delivery: { kind: 'steer', turnId: 'accepted-turn' } });
      expect(result).toMatchObject({ status: 'unavailable', diagnostic: { code: 'codex_send_outcome_unknown' } });
      await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
        kind: 'turn-complete', turnId: 'accepted-turn',
      })));
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'message-delta', turnId: 'accepted-turn', text: 'Existing accepted turn output.',
      }));
      expect(events.filter(event => event.kind === 'input-accepted')).toEqual([
        expect.objectContaining({ inputIds: ['accepted-input'] }),
      ]);
      expect(events.filter(event => event.kind === 'turn-start')).toEqual([
        expect.objectContaining({ turnId: 'accepted-turn' }),
      ]);
      expect(invariant.read()).toMatchObject({ activeTurnId: null, pendingAcceptedTurnCount: 0 });
      expect(violations).toEqual([]);
    }, {
      turnSteerFailure: { code: -32000, message: 'Steer refused' },
      beforeTurnSteerRequest: async () => publishAcceptedTurnOutput(),
    });
  });

  it('does not publish an unaccepted turn failure after deferred quota evidence settles', async () => {
    let deferQuotaSnapshot = false;
    let releaseQuotaSnapshot!: () => void;
    const quotaSnapshotReleased = new Promise<void>(resolve => { releaseQuotaSnapshot = resolve; });
    let observeQuotaSnapshot!: () => void;
    const quotaSnapshotRequested = new Promise<void>(resolve => { observeQuotaSnapshot = resolve; });
    await withCodexNativeAttachFixture(async ({ runtime }) => {
      const session = createCodexNativeAppServerSessionRuntime(runtime, 'actual-happier-session');
      const events: AgentSessionRuntimeEvent[] = [];
      const invariant = createAgentSessionTurnInvariant({ sessionId: 'actual-happier-session' });
      const violations: string[] = [];
      session.watch(event => {
        events.push(event);
        const observation = invariant.observe(event);
        if (observation.status === 'rejected') violations.push(observation.diagnostic.code);
      });
      try {
        const sending = session.send({ inputIds: ['quota-refused-input'], input: { text: 'Reply OK.' },
          delivery: { kind: 'newTurn', turnId: 'quota-refused-turn' } });
        const first = await Promise.race([
          quotaSnapshotRequested.then(() => 'quota-requested'),
          sending.then(() => 'send-settled'),
        ]);
        expect(first).toBe('quota-requested');
        await new Promise<void>(resolve => setImmediate(resolve));
        releaseQuotaSnapshot();
        const result = await sending;
        expect(result).toMatchObject({ status: 'rejected', retryable: false, diagnostic: {
          code: 'provider_request_rejected',
          details: { providerErrorCode: -32000, method: 'turn/start', messageClass: 'JsonRpcApplicationError' },
        } });
        await vi.waitFor(() => expect(runtime.isTurnInFlight()).toBe(false));
        expect(events.filter(event => event.kind === 'input-rejected')).toEqual([
          expect.objectContaining({ inputIds: ['quota-refused-input'], retryable: false, diagnostic: result.diagnostic }),
        ]);
        expect(events.filter(event => ['input-accepted', 'input-custody-unknown', 'turn-start', 'turn-failed'].includes(event.kind))).toEqual([]);
        expect(invariant.read()).toMatchObject({ activeTurnId: null, knownTurnCount: 0, pendingAcceptedTurnCount: 0 });
        expect(violations).toEqual([]);
      } finally {
        releaseQuotaSnapshot();
        await session.dispose();
      }
    }, {
      accountUsage: {
        resolveSourceContext: async () => null,
        recordSnapshot: async () => ({ status: 'recorded' }),
        adoptProvisionalRecord: async () => ({
          status: 'adopted', fromRecordId: 'paug_v1_from', toRecordId: 'paug_v1_to',
        }),
      },
      turnStartFailure: { code: -32000, message: 'Usage limit exceeded', data: { codexErrorInfo: 'UsageLimitExceeded' } },
      beforeTurnStartResponse: async () => { deferQuotaSnapshot = true; },
      rateLimitsRead: async () => {
        if (deferQuotaSnapshot) {
          observeQuotaSnapshot();
          await quotaSnapshotReleased;
        }
        return {};
      },
    });
  });
});
