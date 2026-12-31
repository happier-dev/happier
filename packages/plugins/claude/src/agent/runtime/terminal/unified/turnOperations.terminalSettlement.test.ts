import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentSessionRuntimeEvent } from '@happier-dev/protocol/runtime';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/plugin-sdk/sessions';

import { createEventsFixture, createPluginContextFixture, createTerminalHostFixture } from '../../engine.testkit.js';
import { createClaudeNativeSessionRuntimeFromOperations } from '../../nativeRuntime.js';
import { createFakeControlPort } from './tuiControls/fakeControlPort.js';
import { createClaudeUnifiedTerminalTurnOperations } from './turnOperations.js';

async function createFixture(
  awaitTurnPublication?: (turnId: string, signal?: AbortSignal) => Promise<void>,
  followFailure?: Promise<Error>,
  source: 'startup' | 'resume' = 'startup',
  createFailure?: PluginError,
  auth?: Readonly<{ refreshRuntimeAuth: (request: unknown) => Promise<unknown> }>,
) {
  const terminal = createTerminalHostFixture();
  let exit: Parameters<NonNullable<typeof terminal.service.subscribeExit>>[1] | undefined;
  terminal.service.subscribeExit = vi.fn(async (_handle, listener) => {
    exit = listener;
    return { dispose() {} };
  });
  const fixture = createPluginContextFixture(terminal.service, createEventsFixture().service,
    auth ? { sessionAuth: { services: auth } } : undefined);
  const ctx = { ...fixture, agentRuntime: { ...fixture.agentRuntime, awaitTurnPublication } };
  // Native transcript files and terminal process are the external boundaries.
  vi.mocked(ctx.agentRuntime.transcripts.fileFollow.follow).mockResolvedValue({
    id: 'terminal-settlement-follow', drainNow: async () => {}, close: async () => {},
  });
  if (followFailure) {
    vi.mocked(ctx.agentRuntime.transcripts.followSource).mockResolvedValue({
      dispose: async () => {}, failure: followFailure,
    });
  }
  const operations = createClaudeUnifiedTerminalTurnOperations({
    ctx, directory: '/tmp/claude-project', happierSessionId: 'terminal-settlement',
    hostPreference: 'zellij', launchEnv: auth ? {
      HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
        kind: 'profile', serviceId: 'claude-subscription', profileId: 'profile-1',
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
      }]),
    } : {}, permissionMode: 'default',
    ...(source === 'resume' ? { launchIntent: { kind: 'resume_native', providerSessionId: 'claude-native' } } : {}),
  });
  const session = createClaudeNativeSessionRuntimeFromOperations(operations, {
    kind: 'create', sessionId: 'terminal-settlement', cwd: '/tmp/claude-project',
  }, { session: { services: {
    activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) },
  } } } as unknown as AgentSessionRuntimeContext);
  const events: AgentSessionRuntimeEvent[] = [];
  session.watch(event => events.push(event));
  if (createFailure) {
    vi.mocked(terminal.service.createOrAttachHost).mockRejectedValue(createFailure);
  } else {
    await operations.startProviderSession();
  }
  const readHooks = () => {
    const hooks = vi.mocked(ctx.agentRuntime.sessionHooks.startServer).mock.calls[0]?.[0];
    if (!hooks?.onSessionHook || !hooks.onPermissionHook) throw new Error('Native hooks were not bound');
    return { hook: hooks.onSessionHook, submit: hooks.onPermissionHook };
  };
  const hook: ReturnType<typeof readHooks>['hook'] = (...args) => readHooks().hook(...args);
  const submit: ReturnType<typeof readHooks>['submit'] = (...args) => readHooks().submit(...args);
  if (!createFailure) {
    await hook('claude-native', { hook_event_name: 'SessionStart', session_id: 'claude-native',
      transcript_path: '/tmp/claude-native.jsonl', source });
  }
  let sequence = 0;
  const row = async (value: Record<string, JsonValue>) => {
    const nativeRow = { ...value, sessionId: 'claude-native' };
    const follow = vi.mocked(ctx.agentRuntime.transcripts.fileFollow.follow).mock.calls[0]?.[0];
    if (!follow) throw new Error('Native file follower was not bound');
    await follow.onLine({ line: JSON.stringify(nativeRow), sourcePath: '/tmp/claude-native.jsonl', sequence: ++sequence });
    await session.observeSourceTranscript!({ providerSessionId: 'claude-native',
      sourceId: `source:${value.uuid}`, row: nativeRow });
  };
  const user = () => row({ type: 'user', uuid: 'native-user',
    message: { role: 'user', content: 'explain the change' } });
  const send = () => session.send({ inputIds: ['input-1'], input: { text: 'explain the change' },
    delivery: { kind: 'newTurn', turnId: 'host-turn' } });
  return { ctx, terminal, session, operations, events, hook, submit, row, user, send, exit: () => exit };
}

describe('Claude terminal native settlement', () => {
  it.each(['usage_limit', 'auth_error'] as const)('reports a dated native %s on its original turn', async source => {
    const refreshRuntimeAuth = vi.fn(async (_request: unknown) => ({ status: 'unavailable' as const }));
    const f = await createFixture(undefined, undefined, 'startup', undefined, { refreshRuntimeAuth });
    const timestamp = '2026-01-03T03:01:00.000Z';
    try {
      await f.send();
      await f.user();
      await f.hook('claude-native', { hook_event_name: 'StopFailure', session_id: 'claude-native', timestamp,
        ...(source === 'usage_limit'
          ? { error: 'rate_limit', last_assistant_message: "You've hit your session limit" }
          : { error: 'invalid_grant', last_assistant_message: 'OAuth access token has been revoked.' }),
      });
      expect(f.events.filter(event => event.kind === 'turn-start' || event.kind === 'turn-failed' || event.kind === 'turn-complete'))
        .toMatchObject([
          { kind: 'turn-start', turnId: 'host-turn' },
          { kind: 'turn-failed', turnId: 'host-turn', diagnostic: { details: { source, occurredAt: Date.parse(timestamp) } } },
        ]);
      if (source === 'auth_error') {
        expect(refreshRuntimeAuth).toHaveBeenCalledWith(expect.objectContaining({
          classification: expect.objectContaining({ runtimeIssueFingerprint: expect.stringContaining(String(Date.parse(timestamp))) }),
        }));
      }
    } finally { await f.session.dispose(); }
  });

  it('reports the clock of a dated helper refusal and leaves undated refusals undated without settling the parent', async () => {
    const refreshRuntimeAuth = vi.fn(async (_request: unknown) => ({ status: 'unavailable' as const }));
    const f = await createFixture(undefined, undefined, 'startup', undefined, { refreshRuntimeAuth });
    const timestamp = '2026-01-03T03:01:00.000Z';
    try {
      await f.send();
      await f.user();
      for (const date of [{ timestamp }, {}, {}]) {
        await f.hook('claude-native', { hook_event_name: 'StopFailure', session_id: 'claude-native',
          agent_id: 'helper', error: 'invalid_grant', last_assistant_message: 'OAuth access token has been revoked.', ...date });
      }
      expect(refreshRuntimeAuth.mock.calls.map(([request]) => request)).toMatchObject([
        { classification: { kind: 'auth_expired', runtimeIssueFingerprint: expect.stringContaining(String(Date.parse(timestamp))) } },
        { classification: { kind: 'auth_expired' } },
        { classification: { kind: 'auth_expired' } },
      ]);
      for (const [request] of refreshRuntimeAuth.mock.calls.slice(1)) {
        expect(request).not.toHaveProperty('classification.runtimeIssueFingerprint');
      }
      expect(f.events.filter(event => event.kind === 'turn-start' || event.kind === 'turn-failed' || event.kind === 'turn-complete'))
        .toMatchObject([{ kind: 'turn-start', turnId: 'host-turn' }]);
    } finally { await f.session.dispose(); }
  });

  it('carries the missing CLI refusal before any prompt was written', async () => {
    const code = SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING;
    const f = await createFixture(undefined, undefined, 'startup', new PluginError({
      code, message: 'Claude CLI not installed', retryable: false,
    }));
    try {
      await f.send();
      expect(f.events.filter(event => event.kind.startsWith('input-'))).toMatchObject([
        { kind: 'input-rejected', inputIds: ['input-1'], retryable: false, diagnostic: { code } },
      ]);
      expect(f.terminal.service.injectUserPrompt).not.toHaveBeenCalled();
    } finally { await f.session.dispose(); }
  });

  it('carries invalid prompt text as a non-retryable refusal of that input', async () => {
    const f = await createFixture();
    vi.mocked(f.terminal.service.injectUserPrompt).mockImplementationOnce(async (handle) => ({
      status: 'failed',
      phase: 'before_write',
      reason: 'invalid_prompt_text',
      recoverable: false,
      duplicateRisk: 'none',
      observedAt: 123,
      hostKind: handle.kind,
      hostSessionName: handle.sessionName,
    }));
    try {
      await f.session.send({ inputIds: ['invalid-input'], input: { text: 'bad\u0001prompt' },
        delivery: { kind: 'newTurn', turnId: 'host-turn' } });
      expect(f.events.filter(event => event.kind.startsWith('input-'))).toMatchObject([
        { kind: 'input-rejected', inputIds: ['invalid-input'], retryable: false,
          diagnostic: { code: 'invalid_prompt_text' } },
      ]);
    } finally { await f.session.dispose(); }
  });

  it.each(['readiness', 'injection'] as const)('reports a closed pane before writing from %s', async (observation) => {
    const f = await createFixture();
    try {
      if (observation === 'readiness') {
        vi.mocked(f.terminal.service.evaluateLiveness).mockResolvedValue({
          paneAlive: false, paneDead: true, observedAt: 123,
        });
      } else {
        vi.mocked(f.terminal.service.injectUserPrompt).mockImplementationOnce(async (handle) => ({
          status: 'failed',
          phase: 'liveness',
          reason: 'pane_dead',
          recoverable: false,
          duplicateRisk: 'none',
          observedAt: 123,
          hostKind: handle.kind,
          hostSessionName: handle.sessionName,
        }));
      }
      await f.send();
      await vi.waitFor(() => expect(f.events.filter(event => event.kind.startsWith('input-'))).toMatchObject([
        { kind: 'input-rejected', inputIds: ['input-1'], diagnostic: { code: 'host_retired_before_dispatch' } },
      ]));
      if (observation === 'readiness') expect(f.terminal.service.injectUserPrompt).not.toHaveBeenCalled();
    } finally { await f.session.dispose(); }
  });

  it('rejects a Send whose transcript follow failed before typing, then types the next Send', async () => {
    const f = await createFixture();
    const failureCause = { code: 'native_agent_identity_publication_unavailable', phase: 'client_start', failureReason: 'unknown' };
    const followFailure = Object.assign(new Error('Native Session identity publication is unavailable'), {
      code: failureCause.code, failureCause });
    const reopen = (transcriptPath: string) => f.hook('claude-native', { hook_event_name: 'SessionStart',
      session_id: 'claude-native', transcript_path: transcriptPath, source: 'resume' });
    try {
      vi.mocked(f.ctx.agentRuntime.transcripts.followSource).mockRejectedValueOnce(followFailure);
      await expect(reopen('/tmp/claude-reopened.jsonl')).rejects.toBe(followFailure);
      await expect(f.send()).resolves.toMatchObject({ status: 'rejected', diagnostic: { details: { failureCause } } });
      expect(f.events.filter(event => event.kind.startsWith('input-'))).toMatchObject([
        { kind: 'input-rejected', inputIds: ['input-1'] },
      ]);
      expect(f.terminal.service.injectUserPrompt).not.toHaveBeenCalled();
      await reopen('/tmp/claude-recovered.jsonl');
      await expect(f.session.send({ inputIds: ['input-2'], input: { text: 'try again' },
        delivery: { kind: 'newTurn', turnId: 'next-turn' } })).resolves.toEqual({ status: 'admitted' });
      expect(vi.mocked(f.terminal.service.injectUserPrompt).mock.calls.map(([, input]) => input.text)).toEqual(['try again']);
    } finally { await f.session.dispose(); }
  });

  it.each([
    { outcome: 'clears its own leftover before typing later input', escapeClears: true, typed: ['explain the change', 'later input'] },
    { outcome: 'holds later input while its own leftover stays', escapeClears: false, typed: ['explain the change'] },
  ])('keeps a Send uncertain when the terminal may already hold it, and $outcome', async ({ escapeClears, typed }) => {
    const f = await createFixture();
    let composer = '';
    const composerAtWrite: string[] = [];
    vi.mocked(f.terminal.service.captureInputState).mockImplementation(async () => ({
      stable: true, currentInput: `│ > ${composer} │`, observedAt: 1,
    }));
    vi.mocked(f.terminal.service.interruptTurn).mockImplementation(async () => { if (escapeClears) composer = ''; });
    const submit = vi.mocked(f.terminal.service.injectUserPrompt).getMockImplementation()!;
    vi.mocked(f.terminal.service.injectUserPrompt).mockImplementation(async (handle, input) => {
      composerAtWrite.push(composer);
      if (composerAtWrite.length > 1) return submit(handle, input);
      composer += input.text;
      return { status: 'failed', reason: 'timeout', phase: 'after_write_before_enter', recoverable: true,
        duplicateRisk: 'possible', observedAt: 1, hostKind: handle.kind, hostSessionName: handle.sessionName };
    });
    try {
      await expect(f.send()).resolves.toMatchObject({ status: 'unavailable' });
      expect(f.events.filter(event => event.kind.startsWith('input-'))).toMatchObject([
        { kind: 'input-custody-unknown', inputIds: ['input-1'] },
      ]);
      await f.session.send({ inputIds: ['input-2'], input: { text: 'later input' },
        delivery: { kind: 'newTurn', turnId: 'next-turn' } });
      expect(vi.mocked(f.terminal.service.injectUserPrompt).mock.calls.map(([, input]) => input.text)).toEqual(typed);
      expect(composerAtWrite).toEqual(typed.map(() => ''));
    } finally { await f.session.dispose(); }
  });

  it('keeps an interrupted submit’s late publication abort off the resubmitted Turn', async () => {
    const interrupted = new AbortController();
    const oldPublication = Promise.withResolvers<void>();
    const oldPublicationStarted = Promise.withResolvers<void>();
    const newPublication = Promise.withResolvers<void>();
    const newPublicationStarted = Promise.withResolvers<string>();
    const f = await createFixture(async (turnId, signal) => {
      if (turnId === 'host-turn') {
        oldPublicationStarted.resolve();
        await oldPublication.promise;
        signal?.throwIfAborted();
      } else {
        newPublicationStarted.resolve(turnId);
        await newPublication.promise;
      }
    });
    const prompt = { hook_event_name: 'UserPromptSubmit', session_id: 'claude-native', prompt: 'explain the change' };
    try {
      await f.send();
      const original = f.submit({ ...prompt, prompt_id: 'original' }, { signal: interrupted.signal });
      await oldPublicationStarted.promise;
      await f.row({ type: 'user', uuid: 'interrupted-user',
        message: { role: 'user', content: '[Request interrupted by user]' } });
      expect(f.events.filter(event => event.kind === 'turn-cancelled')).toMatchObject([{ turnId: 'host-turn' }]);

      const resubmitted = f.submit({ ...prompt, prompt_id: 'resubmitted' });
      const turnId = await newPublicationStarted.promise;
      interrupted.abort();
      oldPublication.resolve();
      expect(await original).toMatchObject({ continue: false });
      newPublication.resolve();
      expect(await resubmitted).toMatchObject({ continue: true });

      await f.hook('claude-native', { hook_event_name: 'Stop', session_id: 'claude-native', last_assistant_message: 'The answer' });
      await f.row({ type: 'assistant', uuid: 'recovery-answer', message: { role: 'assistant',
        content: [{ type: 'text', text: 'The answer' }], stop_reason: 'end_turn' } });
      expect(f.events.filter(event => event.kind === 'turn-failed')).toEqual([]);
      expect(f.events.filter(event => event.kind === 'turn-start')).toMatchObject([
        { turnId: 'host-turn', startedBy: 'host' }, { turnId, startedBy: 'provider' },
      ]);
      expect(f.events.find(event => event.kind === 'transcript-message-committed' && event.role === 'assistant'))
        .toMatchObject({ turnId, text: 'The answer' });
      expect(f.events.filter(event => event.kind === 'turn-complete')).toMatchObject([{ turnId }]);
    } finally {
      interrupted.abort();
      oldPublication.resolve();
      newPublication.resolve();
      await f.session.dispose();
    }
  });

  it('assigns the first prompt and reply after resume to the host Turn that sent the prompt', async () => {
    vi.useFakeTimers();
    const f = await createFixture(undefined, undefined, 'resume');
    try {
      await vi.advanceTimersByTimeAsync(800);
      expect(f.events.filter(event => event.kind === 'turn-cancelled')).toHaveLength(1);
      const eventCount = f.events.length;
      await expect(f.send()).resolves.toEqual({ status: 'admitted' });
      await f.user();
      await f.hook('claude-native', {
        hook_event_name: 'Stop', session_id: 'claude-native', last_assistant_message: 'The answer',
      });
      await f.row({ type: 'assistant', uuid: 'first-answer-after-resume', parentUuid: 'native-user',
        message: { role: 'assistant', content: [{ type: 'text', text: 'The answer' }], stop_reason: 'end_turn' } });

      const resumed = f.events.slice(eventCount);
      expect(resumed.filter(event => event.kind === 'input-accepted')).toMatchObject([
        { inputIds: ['input-1'], delivery: { kind: 'newTurn', turnId: 'host-turn' } },
      ]);
      expect(resumed.filter(event => event.kind === 'turn-start' || event.kind === 'turn-complete' || event.kind === 'turn-failed'))
        .toMatchObject([{ kind: 'turn-start', turnId: 'host-turn' }, { kind: 'turn-complete', turnId: 'host-turn' }]);
      expect(resumed.filter(event => event.kind === 'transcript-message-committed' && event.role === 'assistant'))
        .toMatchObject([{ turnId: 'host-turn', text: 'The answer' }]);
    } finally {
      await f.session.dispose();
      vi.useRealTimers();
    }
  });

  it('keeps Stop → SessionEnd → ordered answer completed without inventing a process failure', async () => {
    const f = await createFixture();
    try {
      await f.send();
      await f.user();
      await f.hook('claude-native', { hook_event_name: 'Stop', session_id: 'claude-native', last_assistant_message: 'The answer' });
      await f.hook('claude-native', { hook_event_name: 'SessionEnd', session_id: 'claude-native', reason: 'prompt_input_exit' });
      await f.row({ type: 'assistant', uuid: 'native-answer', message: { role: 'assistant',
        content: [{ type: 'text', text: 'The answer' }], stop_reason: 'end_turn' } });
      expect(f.events.filter(event => event.kind === 'turn-failed')).toEqual([]);
      expect(f.events.filter(event => event.kind === 'turn-complete')).toEqual([
        expect.objectContaining({ turnId: 'host-turn' }),
      ]);
      expect(f.events.findIndex(event => event.kind === 'transcript-message-committed'))
        .toBeLessThan(f.events.findIndex(event => event.kind === 'turn-complete'));
    } finally { await f.session.dispose(); }
  });

  it('settles an accepted Turn with its source failure when the ordered reply can no longer arrive', async () => {
    const source = Promise.withResolvers<Error>();
    const f = await createFixture(undefined, source.promise);
    try {
      await f.send();
      await f.user();
      await f.hook('claude-native', { hook_event_name: 'Stop', session_id: 'claude-native', last_assistant_message: 'The answer' });
      const completion = f.operations.waitForProviderTurnCompletion().catch(error => error);
      const failureCause = { code: 'plugin_external_follow_unavailable', phase: 'turn', failureReason: 'unknown' };
      const failure = Object.assign(new Error('Ordered transcript source is unavailable'), { failureCause });
      source.resolve(failure);
      await vi.waitFor(() => expect(f.events.filter(event => event.kind === 'turn-failed')).toMatchObject([
        { turnId: 'host-turn', diagnostic: { details: { failureCause } } },
      ]));
      expect(await completion).toBe(failure);
      expect(f.events.filter(event => event.kind === 'turn-complete')).toEqual([]);
    } finally { await f.session.dispose(); }
  });

  it('ends an idle Session on confirmed native exit without inventing a failed Turn', async () => {
    const f = await createFixture();
    try {
      await f.hook('claude-native', { hook_event_name: 'SessionEnd', session_id: 'claude-native', reason: 'prompt_input_exit' });
      f.exit()?.({ code: 0, signal: null, nativeExited: true });

      await vi.waitFor(() => expect(f.events.filter(event => event.kind === 'runtime-ended')).toMatchObject([
        { kind: 'runtime-ended', cause: 'processExited' },
      ]));
      expect(f.events.filter(event => event.kind === 'turn-start' || event.kind === 'turn-failed')).toEqual([]);
    } finally { await f.session.dispose(); }
  });

  it.each([
    { written: false, outcome: { kind: 'input-rejected', diagnostic: { code: 'host_retired_before_dispatch' } } },
    { written: true, outcome: { kind: 'input-custody-unknown' } },
  ] as const)('reports exact input custody before native exit (terminal write: $written)', async ({ written, outcome }) => {
    const f = await createFixture();
    try {
      if (!written) {
        vi.mocked(f.terminal.service.captureInputState).mockResolvedValue({
          stable: true, currentInput: '│ > /exit │', cursor: { x: 9, y: 0 }, observedAt: 300,
        });
      }
      await expect(f.send()).resolves.toEqual({ status: 'admitted' });
      expect(f.terminal.service.injectUserPrompt).toHaveBeenCalledTimes(written ? 1 : 0);

      await f.hook('claude-native', {
        hook_event_name: 'SessionEnd', session_id: 'claude-native', reason: 'prompt_input_exit',
      });
      f.exit()?.({ code: 0, signal: null, nativeExited: true });

      await vi.waitFor(() => expect(f.events.filter(event => event.kind === 'runtime-ended')).toHaveLength(1));
      expect(f.events.filter(event => event.kind.startsWith('input-') || event.kind === 'runtime-ended')).toMatchObject([
        { ...outcome, inputIds: ['input-1'] },
        { kind: 'runtime-ended', cause: 'processExited' },
      ]);
    } finally { await f.session.dispose(); }
  });

  it('fails the running Turn once when only the terminal wrapper is known to have exited', async () => {
    const f = await createFixture();
    try {
      await expect(f.send()).resolves.toEqual({ status: 'admitted' });
      await f.user();
      f.exit()?.({ code: 1, signal: null });

      await vi.waitFor(() => expect(f.events.filter(event => event.kind === 'turn-failed')).toMatchObject([
        { turnId: 'host-turn', diagnostic: { code: 'claude.process_exited' } },
      ]));
      expect(f.events.filter(event => event.kind === 'runtime-ended')).toEqual([]);
    } finally { await f.session.dispose(); }
  });

  it('preserves the real process exit after SessionEnd while a turn has no completion evidence', async () => {
    const f = await createFixture();
    try {
      await f.send();
      await f.user();
      await f.hook('claude-native', { hook_event_name: 'SessionEnd', session_id: 'claude-native' });
      f.exit()?.({ code: 137, signal: 'SIGKILL', nativeExited: true });
      await vi.waitFor(() => expect(f.events.filter(event => event.kind === 'turn-failed' || event.kind === 'runtime-ended')).toMatchObject([
        { kind: 'turn-failed', turnId: 'host-turn' },
        { kind: 'runtime-ended', cause: 'processExited' },
      ]));
      expect(f.events.find(event => event.kind === 'turn-failed')).toMatchObject({
        turnId: 'host-turn', diagnostic: { code: 'claude.process_exited', message: expect.stringContaining('code 137 signal SIGKILL') },
      });
    } finally { await f.session.dispose(); }
  });

  it.each([
    { timing: 'after injection', kind: 'model credits' },
    { timing: 'during injection', kind: 'model credits' },
    { timing: 'after injection', kind: 'RUN89 weekly limit' },
    { timing: 'during injection', kind: 'RUN89 weekly limit' },
  ] as const)('settles a native $kind after accepting input $timing', async ({ timing, kind }) => {
    const f = await createFixture();
    const creditsMessage = 'Fable 5.2 requires usage credits. Switch to another model to continue.';
    const fail = async () => {
      await f.user();
      await f.row(kind === 'RUN89 weekly limit' ? {
        type: 'assistant', uuid: 'native-api-error', isApiErrorMessage: true, isSidechain: false, error: 'rate_limit',
        message: { role: 'assistant', stop_reason: 'stop_sequence',
          content: [{ type: 'text', text: "You've hit your weekly limit · resets Nov 9, 4pm (Europe/Amsterdam)" }] },
      } : { type: 'assistant', uuid: 'native-api-error', isApiErrorMessage: true,
        apiError: 'model_requires_usage_credits', apiErrorType: 'rate_limit_error', apiErrorStatus: 429, error: 'rate_limit',
        message: { role: 'assistant', content: [{ type: 'text', text: creditsMessage }] } });
    };
    if (timing === 'during injection') {
      vi.mocked(f.terminal.service.injectUserPrompt).mockImplementationOnce(async (_handle, input) => {
        await fail();
        return { status: 'injected', injectedAt: 123, bytesWritten: input.text.length,
          hostKind: f.terminal.handle.kind, hostSessionName: f.terminal.handle.sessionName };
      });
    }
    try {
      await expect(f.send()).resolves.toEqual({ status: 'admitted' });
      if (timing === 'after injection') await fail();
      expect(f.events.filter(event => ['input-accepted', 'turn-start', 'turn-failed'].includes(event.kind)))
        .toEqual([
          expect.objectContaining({ kind: 'input-accepted', inputIds: ['input-1'] }),
          expect.objectContaining({ kind: 'turn-start', turnId: 'host-turn' }),
          expect.objectContaining({ kind: 'turn-failed', turnId: 'host-turn', diagnostic: kind === 'RUN89 weekly limit'
            ? expect.objectContaining({ code: 'claude.usage_limit', details: expect.objectContaining({
              source: 'usage_limit', usageLimit: expect.objectContaining({ limitCategory: 'usage_limit', quotaScope: 'account' }),
            }) })
            : expect.objectContaining({ message: creditsMessage, details: expect.objectContaining({
              source: 'agent_session_error',
              failureCause: expect.objectContaining({ failureReason: 'unclassified_provider_error', providerErrorMessage: creditsMessage }),
            }) }),
          }),
        ]);
      if (kind === 'model credits') {
        expect(f.events.find(event => event.kind === 'turn-failed')?.diagnostic?.details).not.toHaveProperty('usageLimit');
      }
      expect(f.events.filter(event => event.kind === 'input-custody-unknown')).toEqual([]);
      expect(f.events.filter(event => event.kind === 'turn-complete')).toEqual([]);
      expect(f.terminal.service.injectUserPrompt).toHaveBeenCalledTimes(1);
    } finally { await f.session.dispose(); }
  });

  it('releases the recognized usage limit before writing the waiting continuation and respects active compaction', async () => {
    const f = await createFixture();
    const read = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8');
    const idle = read('healthy-92862-idle.ansi');
    let screen = idle;
    const port = createFakeControlPort({ captures: [], onSendSpecialKey: key => {
      if (key === 'Escape') screen = idle;
    } });
    vi.mocked(f.terminal.service.controlPort).mockResolvedValue({ ...port,
      captureScreen: async () => ({ status: 'captured', capture: { text: screen, capturedAtMs: Date.now(), hostKind: 'zellij' } }) });
    vi.mocked(f.terminal.service.captureInputState).mockImplementation(async () => ({
      stable: true, currentInput: screen, observedAt: Date.now(),
    }));
    const writes = vi.mocked(f.terminal.service.injectUserPrompt);
    const send = (index: number, text: string) => f.session.send({
      inputIds: [`input-${index}`], input: { text }, delivery: { kind: 'newTurn', turnId: `turn-${index}` },
    });
    try {
      await f.hook('claude-native', { hook_event_name: 'PreCompact', session_id: 'claude-native', trigger: 'auto' });
      screen = read('claude-2.1.316-cropped-usage-limit.txt');
      await send(2, 'Continue');
      expect(writes).not.toHaveBeenCalled();
      expect(port.log).toEqual([]);
      await f.session.connectedServiceApplicationSettled?.();
      expect(port.log).toEqual([{ type: 'key', key: 'Escape' }]);
      expect(writes).not.toHaveBeenCalled();

      await f.hook('claude-native', { hook_event_name: 'PostCompact', session_id: 'claude-native', trigger: 'auto' });
      await vi.waitFor(() => expect(writes.mock.calls.map(([, input]) => input.text)).toEqual(['Continue']));
      await f.row({ type: 'user', uuid: 'first-continuation', message: { role: 'user', content: 'Continue' } });
      await f.hook('claude-native', { hook_event_name: 'Stop', session_id: 'claude-native' });
      await send(3, 'Follow-up');
      await vi.waitFor(() => expect(writes.mock.calls.map(([, input]) => input.text)).toEqual(['Continue', 'Follow-up']));
      expect(port.log).toEqual([{ type: 'key', key: 'Escape' }]);
    } finally { await f.session.dispose(); }
  });

  it.each([
    { message: 'waits before the account changes', sends: 'before' },
    { message: 'continues the Session after the account changed', sends: 'after' },
    { message: 'was refused while Claude was still running', sends: 'steered' },
    { message: 'never comes', sends: 'never' },
    { message: 'never comes and an unrelated chooser is open', sends: 'unrelated' },
  ] as const)('releases the usage-limit panel of a failed Turn for an exact account application or before a message: it $message', async ({ sends }) => {
    const f = await createFixture();
    const read = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8');
    let screen = read('healthy-92862-idle.ansi');
    const port = createFakeControlPort({ captures: [], onSendSpecialKey: key => {
      if (key === 'Escape') screen = read('healthy-92862-idle.ansi');
    } });
    vi.mocked(f.terminal.service.controlPort).mockResolvedValue({ ...port,
      captureScreen: async () => ({ status: 'captured', capture: { text: screen, capturedAtMs: 1, hostKind: 'zellij' } }) });
    vi.mocked(f.terminal.service.captureInputState).mockImplementation(async () => ({
      stable: true, currentInput: screen, observedAt: 1,
    }));
    const screenAtWrite: string[] = [];
    const write = vi.mocked(f.terminal.service.injectUserPrompt).getMockImplementation()!;
    vi.mocked(f.terminal.service.injectUserPrompt).mockImplementation(async (handle, input) => {
      screenAtWrite.push(screen);
      return write(handle, input);
    });
    const next = (kind: 'newTurn' | 'steer', turnId: string) => f.session.send({
      inputIds: ['input-2'], input: { text: 'go on' }, delivery: { kind, turnId } });
    try {
      await f.send();
      await f.user();
      screen = sends === 'unrelated'
        ? ['What do you want to do?', '❯ 1. Stop and wait for the build to finish', '  2. Cancel the build'].join('\n')
        : read('claude-2.1.316-cropped-usage-limit.txt');
      if (sends === 'steered') {
        await expect(next('steer', 'host-turn')).resolves.not.toMatchObject({ status: 'admitted' });
      }
      await f.hook('claude-native', { hook_event_name: 'StopFailure', session_id: 'claude-native',
        error: 'rate_limit', last_assistant_message: "You've hit your session limit" });
      expect(f.events.filter(event => event.kind === 'turn-failed')).toMatchObject([{ turnId: 'host-turn' }]);
      expect(port.log).toEqual([]);
      if (sends === 'before') await next('newTurn', 'next-turn');
      await f.session.connectedServiceApplicationSettled?.();
      if (sends !== 'before') expect(port.log).toEqual(sends === 'unrelated' ? [] : [{ type: 'key', key: 'Escape' }]);
      if (sends === 'after' || sends === 'steered') await next('newTurn', 'next-turn');
      const idle = read('healthy-92862-idle.ansi');
      expect(port.log).toEqual(sends === 'unrelated' ? [] : [{ type: 'key', key: 'Escape' }]);
      expect(screenAtWrite).toEqual(sends === 'never' || sends === 'unrelated' ? [idle] : [idle, idle]);
    } finally { await f.session.dispose(); }
  });
});
