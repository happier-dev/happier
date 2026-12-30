import { CODEX_CLOUD_UI } from '../../../ui/cloud.js';
import { describe, expect, it, vi } from 'vitest';
import type {
  AgentSessionOpenRequest,
  AgentSessionRuntimeContext,
  AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecService, PluginProcessHandle, PluginProcessOutput, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { PluginError } from '@happier-dev/plugin-sdk';
import { cloudProviderConformance } from '../../../../../../plugin-sdk/src/testing/cloudProviderConformance.js';

import { createCodexAgentRuntime } from '../engine.js';

const threadId = '5db9d20b-19f9-41b8-a786-0f42369fd81d';
const otherThreadId = '939ab012-62ca-4a14-81bf-3097fb72a8e7';
const input = {
  inputIds: ['first'] as [string],
  input: { text: 'What did I ask you to remember?' },
  delivery: { kind: 'newTurn', turnId: 'turn' } as const,
};
const encoder = new TextEncoder();
const threadStarted = { type: 'thread.started', thread_id: threadId };
const turnStarted = { type: 'turn.started' };
const assistantMessage = { type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: 'une rose 🌹' } };
const turnCompleted = { type: 'turn.completed' };

function createExecFixture(count = 1, gitOrigin?: string, cliInterrupt = false) {
  const children = Array.from({ length: count }, () => {
    const exited = Promise.withResolvers<PluginProcessResult>();
    const rootExited = Promise.withResolvers<PluginProcessResult['termination']>();
    let listener: ((chunk: PluginProcessOutput) => void) | undefined;
    let sequence = 0;
    const interrupt = vi.fn(async () => true);
    const handle = {
      ...(cliInterrupt ? { interrupt } : {}),
      write: async () => {},
      closeStdin: async () => {},
      waitForExit: () => rootExited.promise,
      wait: () => exited.promise,
      onOutput(onChunk) {
        listener = onChunk;
        return { dispose() { listener = undefined; } };
      },
      dispose: async () => {},
    } satisfies PluginProcessHandle;
    return {
      handle, interrupt,
      emit(...events: unknown[]) {
        // Split every byte, including multi-byte characters and JSON delimiters.
        for (const byte of encoder.encode(events.map(event => JSON.stringify(event) + '\n').join(''))) {
          listener?.({ sequence: ++sequence, stream: 'stdout', data: Uint8Array.of(byte) });
        }
      },
      exit(observed: PluginProcessResult['termination']['observed'] = { kind: 'exit', exitCode: 0 }, stderr = '') {
        const termination = { observed, requestedBy: { kind: 'none' } } as const;
        rootExited.resolve(termination);
        exited.resolve({
          termination,
          stdout: new Uint8Array(), stderr: encoder.encode(stderr),
          stdoutTruncated: false, stderrTruncated: false,
        });
      },
      loseProcess() {
        rootExited.resolve({ observed: { kind: 'signal', signal: 'SIGTERM' }, requestedBy: { kind: 'none' } });
      },
    };
  });
  let next = 0;
  const spawn = vi.fn<ExecService['spawn']>(async () => children[next++]!.handle);
  const gitExecutable = { kind: 'systemTool', id: { pluginId: 'happier.agent.codex', localId: 'git' } } as const;
  const run = vi.fn<ExecService['run']>(async ({ executable }) => {
    if (executable !== gitExecutable) {
      return await children[next++]!.handle.wait();
    }
    return {
      termination: { observed: { kind: 'exit', exitCode: gitOrigin === undefined ? 1 : 0 }, requestedBy: { kind: 'none' } },
      stdout: encoder.encode(gitOrigin ?? ''), stderr: new Uint8Array(),
      stdoutTruncated: false, stderrTruncated: false,
    };
  });
  const resolve = vi.fn<ExecService['systemTools']['resolve']>(async ({ toolId }) => ({
    executable: toolId === 'git'
      ? gitExecutable
      : { kind: 'systemTool', id: { pluginId: 'happier.agent.codex', localId: 'codex-cli' } },
    executablePath: toolId === 'git' ? '/fixture/git' : '/fixture/codex',
  }));
  const signal = new AbortController().signal;
  const context = {
    signal, session: { services: {} },
    services: {
      exec: {
        ...(cliInterrupt ? { supportsProcessInterrupt: true } : {}),
        spawn, systemTools: { resolve }, readEnvironment: () => ({}),
        run,
      },
    },
  } as unknown as AgentSessionRuntimeContext;
  const runtime = createCodexAgentRuntime({ plugin: { id: 'happier.agent.codex', version: '1.0.0' }, agent: { id: 'codex' }, signal });
  const descriptor = runtime.sessions.resolveCloudSourceDescriptor({ kind: 'resume', providerSessionId: threadId })!;
  const freshDescriptor = runtime.sessions.resolveCloudSourceDescriptor({ kind: 'environment', selection: { savedEnvironmentId: 'saved-env' } })!;
  const request = { sessionId: 'session', cwd: '/private-cwd', sessionDirectoryKind: 'managed', runtimeDescriptorV1: descriptor } as const;
  return {
    children, spawn, run, resolve, runtime, request, context, freshDescriptor,
    async open(openRequest: AgentSessionOpenRequest = { ...request, kind: 'resume', providerSessionId: threadId }) {
      const session = await runtime.sessions.open(openRequest, context);
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch(event => events.push(event));
      return { session, events };
    },
  };
}

describe('Codex Cloud Session Exec boundary', () => {
  it('preserves the provider reason for a failed Cloud turn', async () => {
    const fixture = createExecFixture();
    const { session, events } = await fixture.open();
    try {
      const sent = session.send(input);
      await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledOnce());
      fixture.children[0]!.emit(threadStarted, turnStarted, {
        type: 'turn.failed', error: { message: 'The selected model is unavailable' },
      });
      fixture.children[0]!.exit({ kind: 'exit', exitCode: 1 });
      await expect(sent).resolves.toEqual({ status: 'admitted' });
      expect(events.at(-1)).toMatchObject({ kind: 'turn-failed', turnId: 'turn',
        diagnostic: { code: 'provider_request_rejected', message: 'The selected model is unavailable' } });
      expect(events).toContainEqual(expect.objectContaining({ kind: 'transcript-message-committed', turnId: 'turn',
        role: 'assistant', text: 'The selected model is unavailable' }));
    } finally {
      await session.dispose();
    }
  });

  it('declares Cloud Resume by ID when the resolver opens a Cloud descriptor for that ID', async () => {
    const fixture = createExecFixture();
    expect(fixture.request.runtimeDescriptorV1).toMatchObject({ agent: { source: 'cloud', providerSessionId: threadId } });
    expect(CODEX_CLOUD_UI).toHaveProperty('cloudResumeById', true);
  });

  it('starts on the default checkout after the host reasserts the open Cloud policy', async () => {
    const fixture = createExecFixture(1, 'https://github.com/happier-qa/cloud-fixture.git');
    const configuration = {
      mode: { value: null, updatedAtMs: 0 },
      model: { value: null, updatedAtMs: 0 },
      permissionIntent: { value: 'default' as const, updatedAtMs: 0 },
      options: {},
    };
    const { session } = await fixture.open({
      ...fixture.request, cwd: '/checkout', sessionDirectoryKind: 'path', kind: 'create', configuration,
      runtimeDescriptorV1: fixture.runtime.sessions.resolveCloudSourceDescriptor({ kind: 'environment' })!,
    });
    const update = { ...configuration, workspaceWrites: 'allow' as const,
      permissionIntent: { ...configuration.permissionIntent, updatedAtMs: 1 } };
    await expect(session.updateConfiguration?.(update)).resolves.toEqual({ status: 'applied', changed: [] });
    await expect(session.updateConfiguration?.({ ...update, workspaceWrites: 'deny' })).resolves.toMatchObject({
      status: 'unsupported', diagnostic: { code: 'cloud_permission_policy_unsupported' },
    });
    const send = session.send(input);
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledOnce());
    expect(fixture.spawn.mock.calls[0]?.[0].args).toEqual(['exec', '--cloud', '--json', '--skip-git-repo-check', '-']);
    fixture.children[0]!.emit(threadStarted, turnStarted, turnCompleted);
    fixture.children[0]!.exit();
    await expect(send).resolves.toEqual({ status: 'admitted' });
  });

  it.each([
    'https://github.com/hapier-qa/cloud-fixture.git',
    'git@github.com:hapier-qa/cloud-fixture.git',
    'ssh://git@ssh.github.com:443/hapier-qa/cloud-fixture.git',
    'https://fixture@github.com:443/hapier-qa/cloud-fixture.git?fixture=1',
  ])('starts through the default GitHub project environment for %s', async origin => {
    const fixture = createExecFixture(2, origin);
    const runtimeDescriptorV1 = fixture.runtime.sessions.resolveCloudSourceDescriptor({
      kind: 'environment',
    });
    expect(runtimeDescriptorV1).not.toBeNull();
    const { session } = await fixture.open({
      ...fixture.request, cwd: '/checkout', sessionDirectoryKind: 'path', kind: 'create',
      runtimeDescriptorV1: runtimeDescriptorV1!,
    });
    expect(fixture.run).toHaveBeenCalledWith(expect.objectContaining({
      executable: { kind: 'systemTool', id: { pluginId: 'happier.agent.codex', localId: 'git' } },
      cwd: '/checkout', args: ['remote', 'get-url', 'origin'],
    }), expect.objectContaining({ signal: fixture.context.signal }));
    const send = session.send({ ...input, causalPermissionAuthority: {
      kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo',
    } });
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledOnce());
    expect(fixture.spawn.mock.calls[0]?.[0]).toMatchObject({
      cwd: '/checkout', args: ['exec', '--cloud', '--json', '--skip-git-repo-check', '-'],
    });
    fixture.children[0]!.emit(threadStarted, turnStarted, turnCompleted);
    fixture.children[0]!.exit();
    await expect(send).resolves.toEqual({ status: 'admitted' });

    const followup = session.send({ ...input, inputIds: ['next'], delivery: { kind: 'newTurn', turnId: 'next-turn' } });
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledTimes(2));
    expect(fixture.spawn.mock.calls[1]?.[0].args).toEqual(['exec', '--cloud', '--json', '--skip-git-repo-check', 'resume', threadId, '-']);
    fixture.children[1]!.emit(threadStarted, turnStarted, turnCompleted);
    fixture.children[1]!.exit();
    await expect(followup).resolves.toEqual({ status: 'admitted' });
    expect(fixture.run).toHaveBeenCalledOnce();
  });

  it.each([undefined, 'github.com/hapier-qa/cloud-fixture', 'https://github.com.example.com/a/b',
    'https://github.com/a/../b/c', 'https://github.com/a/r%65po', 'ssh://git@ssh.github.com:8443/a/b'])(
    'refuses a default Cloud environment without a qualifying origin (%s)', async origin => {
      const fixture = createExecFixture(1, origin);
      const runtimeDescriptorV1 = fixture.runtime.sessions.resolveCloudSourceDescriptor({
        kind: 'environment',
      });
      expect(runtimeDescriptorV1).not.toBeNull();
      await expect(fixture.open({
        ...fixture.request, kind: 'create', sessionDirectoryKind: 'path', runtimeDescriptorV1: runtimeDescriptorV1!,
      })).rejects.toMatchObject({
        code: 'codex_cloud_github_origin_required', message: expect.stringMatching(/GitHub\.com origin.*saved environment ID/),
      });
      expect(fixture.resolve).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ toolId: 'git' }));
      expect(fixture.spawn).not.toHaveBeenCalled();
    },
  );

  it('starts in the saved environment, streams before child exit and follows up on the same thread', async () => {
    const fixture = createExecFixture(2);
    const { request } = fixture;
    const { session, events } = await fixture.open({
      ...request, kind: 'create',
      runtimeDescriptorV1: fixture.freshDescriptor,
    });
    expect(fixture.spawn).not.toHaveBeenCalled();
    const send = session.send(input);
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledOnce());
    const [initial, followup] = fixture.children;
    expect(fixture.spawn.mock.calls[0]?.[0]).toMatchObject({
      cwd: '/private-cwd',
      args: ['exec', '--cloud', '--json', '--skip-git-repo-check', '--env', 'saved-env', '-'],
      stdin: encoder.encode(input.input.text),
    });
    initial!.emit(threadStarted);
    cloudProviderConformance.providerThread(events, threadId);
    initial!.emit(turnStarted, assistantMessage);
    expect(events.slice(1)).toMatchObject([
      { kind: 'input-accepted', inputIds: ['first'] },
      { kind: 'turn-start', turnId: 'turn' },
      { kind: 'transcript-message-committed', turnId: 'turn', text: 'une rose 🌹' },
    ]);
    // A replayed native item keeps the same deduplication key at the host boundary.
    const beforeReplay = events.slice();
    const message = beforeReplay.find(event => event.kind === 'transcript-message-committed');
    if (!message?.messageId) throw new Error('Expected the Codex assistant message identity');
    initial!.emit(assistantMessage);
    cloudProviderConformance.stableReplay(beforeReplay, events.slice(beforeReplay.length), message.messageId);
    cloudProviderConformance.noPromptEcho(events, input.input.text);
    initial!.emit(turnCompleted);
    initial!.exit();
    await expect(send).resolves.toEqual({ status: 'admitted' });
    cloudProviderConformance.admittedPrompt(events, fixture.spawn.mock.calls.map(([call]) => new TextDecoder().decode(call.stdin)), 'first', input.input.text);
    cloudProviderConformance.terminal(events, 'turn', 'turn-complete');

    const next = session.send({ ...input, inputIds: ['next'], delivery: { kind: 'newTurn', turnId: 'next-turn' } });
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledTimes(2));
    expect(fixture.spawn.mock.calls[1]?.[0].args).toEqual(['exec', '--cloud', '--json', '--skip-git-repo-check', 'resume', threadId, '-']);
    followup!.emit(threadStarted, turnStarted, turnCompleted);
    followup!.exit();
    await expect(next).resolves.toEqual({ status: 'admitted' });
    expect(events.at(-1)).toMatchObject({ kind: 'turn-complete', turnId: 'next-turn' });
  });

  it('refuses cancellation and configuration changes while continuing to observe the Cloud turn', async () => {
    const fixture = createExecFixture();
    const { session, events } = await fixture.open({
      ...fixture.request, kind: 'create', runtimeDescriptorV1: fixture.freshDescriptor,
    });
    const turn = session.send(input);
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledOnce());
    const [child] = fixture.children;
    child!.emit(threadStarted, turnStarted);
    try {
      cloudProviderConformance.unsupportedStop(session);
      expect(await session.cancel?.({ turnId: 'turn', reason: 'user' })).toMatchObject({ status: 'unsupported' });
      expect(await session.updateConfiguration?.({
        mode: { value: null, updatedAtMs: 0 },
        model: { value: 'another-model', updatedAtMs: 1 },
        permissionIntent: { value: null, updatedAtMs: 0 },
        options: {},
      })).toMatchObject({ status: 'unsupported', diagnostic: { code: 'cloud_configuration_unsupported' } });
    } finally {
      child!.emit(assistantMessage, turnCompleted);
      child!.exit();
      await turn;
    }
    expect(events.at(-1)).toMatchObject({ kind: 'turn-complete', turnId: 'turn' });
    expect(fixture.spawn).toHaveBeenCalledOnce();
  });

  it.each(['silent', 'completed'] as const)('interrupts only the active 0.180.0 Cloud observer when its exit is %s', async outcome => {
    const fixture = createExecFixture(2, undefined, true);
    const { session, events } = await fixture.open();
    const [previous, child] = fixture.children;
    const stop = (turnId = 'turn') => session.cancel!({ turnId, reason: 'user' });
    expect(session.explicitTurnCancellationSupported).toBeUndefined();

    const first = session.send({ ...input, inputIds: ['previous'], delivery: { kind: 'newTurn', turnId: 'previous' } });
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledOnce());
    previous!.emit(threadStarted, turnStarted, turnCompleted);
    previous!.exit();
    await first;

    const current = session.send(input);
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledTimes(2));
    try {
      child!.emit(threadStarted);
      await expect(stop()).resolves.toEqual({ status: 'notRunning' });
      child!.emit(turnStarted);
      await expect(stop('previous')).resolves.toEqual({ status: 'notRunning' });
      await expect(stop()).resolves.toEqual({ status: 'requested', turnId: 'turn', outcomeReportedByRuntime: true });
      await expect(stop()).resolves.toEqual({ status: 'requested', turnId: 'turn', outcomeReportedByRuntime: true });
      expect(previous!.interrupt).not.toHaveBeenCalled();
      expect(child!.interrupt).toHaveBeenCalledOnce();
      expect(events.filter(event => 'turnId' in event && event.turnId === 'turn').map(event => event.kind))
        .toEqual(['turn-start']);
      if (outcome === 'completed') {
        child!.emit(turnCompleted);
        await expect(stop()).resolves.toEqual({ status: 'notRunning' });
      }
    } finally {
      // The tagged CLI's JSONL processor emits no terminal row for Interrupted.
      child!.exit();
      await current;
      await session.dispose();
    }
    const terminalEvents = events.filter(event =>
      (event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled') && event.turnId === 'turn');
    expect(terminalEvents).toHaveLength(1);
    expect(terminalEvents[0]).toMatchObject(outcome === 'completed'
      ? { kind: 'turn-complete', turnId: 'turn' }
      : { kind: 'turn-failed', turnId: 'turn', diagnostic: { code: 'outcome_unknown' } });
  });

  it.each([
    ['observer loss after allocation', threadStarted, [{ kind: 'provider-session-id', providerSessionId: threadId }, { kind: 'input-custody-unknown' }]],
    ['mismatched retained thread', { ...threadStarted, thread_id: otherThreadId }, [{ kind: 'input-custody-unknown' }]],
  ] as const)('reports uncertain custody on %s', async (_label, identity, expected) => {
    const fixture = createExecFixture();
    const { session, events } = await fixture.open();
    const send = session.send(input);
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledOnce());
    fixture.children[0]!.emit(identity, ...(identity.thread_id === otherThreadId ? [turnStarted, assistantMessage] : []));
    fixture.children[0]!.loseProcess();
    await expect(send).resolves.toEqual({ status: 'admitted' });
    expect(events).toMatchObject(expected);
    cloudProviderConformance.ambiguousSubmit(events, fixture.spawn.mock.calls.map(([call]) => new TextDecoder().decode(call.stdin)), 'first', input.input.text);
  });

  it('keeps the allocated thread through a diagnostic and resumes it on a later deliberate send', async () => {
    const fixture = createExecFixture(2);
    const { request } = fixture;
    const { session, events } = await fixture.open({
      ...request, kind: 'create',
      runtimeDescriptorV1: fixture.freshDescriptor,
    });
    const first = session.send(input);
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledOnce());
    fixture.children[0]!.emit(threadStarted, { type: 'item.completed', item: { id: 'item_0', type: 'error', message: 'A transport warning' } });
    fixture.children[0]!.exit({ kind: 'signal', signal: 'SIGTERM' });
    await expect(first).resolves.toEqual({ status: 'admitted' });
    expect(events).toMatchObject([{ kind: 'provider-session-id', providerSessionId: threadId }, { kind: 'input-custody-unknown' }]);
    expect(events.find(event => event.kind === 'input-custody-unknown')?.issue.message).not.toContain('second conversation');

    const next = session.send({ ...input, inputIds: ['next'], delivery: { kind: 'newTurn', turnId: 'next-turn' } });
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledTimes(2));
    expect(fixture.spawn.mock.calls[1]?.[0].args).toEqual(['exec', '--cloud', '--json', '--skip-git-repo-check', 'resume', threadId, '-']);
    fixture.children[1]!.emit(threadStarted, turnStarted, turnCompleted);
    fixture.children[1]!.exit();
    await expect(next).resolves.toEqual({ status: 'admitted' });
  });

  it.each(['create', 'resume'] as const)('reports the scope of a lost %s receipt before a new send', async (kind) => {
    const fixture = createExecFixture(2);
    const { session, events } = kind === 'create'
      ? await fixture.open({ ...fixture.request, kind, runtimeDescriptorV1: fixture.freshDescriptor })
      : await fixture.open();
    try {
      const first = session.send(input);
      await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledOnce());
      fixture.children[0]!.loseProcess();
      await expect(first).resolves.toEqual({ status: 'admitted' });
      expect(fixture.spawn).toHaveBeenCalledOnce();
      const uncertain = events.find(event => event.kind === 'input-custody-unknown');
      expect(uncertain?.issue.details).toEqual(kind === 'create' ? { firstConversationMayStillBeRunning: true } : undefined);
      expect(uncertain?.issue.message?.includes('second conversation')).toBe(kind === 'create');

      const next = session.send({ input: { text: 'Different message' }, inputIds: ['next'], delivery: { kind: 'newTurn', turnId: 'next-turn' } });
      await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledTimes(2));
      const launches = fixture.spawn.mock.calls.map(([call]) => call);
      expect(launches.every(call => call.args.includes('resume') === (kind === 'resume'))).toBe(true);
      expect(launches.map(call => new TextDecoder().decode(call.stdin))).toEqual([input.input.text, 'Different message']);
      fixture.children[1]!.emit(threadStarted, turnStarted, turnCompleted);
      fixture.children[1]!.exit();
      await expect(next).resolves.toEqual({ status: 'admitted' });
    } finally {
      await session.dispose();
    }
  });

  it.each(['--cloud', '--env'])('returns update required when Codex rejects %s', async (flag) => {
    const fixture = createExecFixture();
    const request = fixture.request;
    const { session } = await fixture.open(flag === '--cloud' ? undefined : {
      ...request, kind: 'create',
      runtimeDescriptorV1: fixture.freshDescriptor,
    });
    const send = session.send(input);
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledOnce());
    fixture.children[0]!.exit({ kind: 'exit', exitCode: 2 }, `error: unexpected argument '${flag}' found`);
    await expect(send).resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'agent_cli_update_required' } });
  });

  it.each([
    ['Sign in with ChatGPT to use Codex Cloud.', 'provider_endpoint_auth_required'],
    ['remote thread already has an active turn', 'turn_in_progress'],
  ])('returns the typed vendor refusal %s without accepting input', async (stderr, code) => {
    const fixture = createExecFixture();
    const { session, events } = await fixture.open();
    const send = session.send(input);
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledOnce());
    fixture.children[0]!.exit({ kind: 'exit', exitCode: 1 }, stderr);
    await expect(send).resolves.toMatchObject({ status: 'rejected', diagnostic: { code } });
    expect(events).toMatchObject([{ kind: 'input-rejected', diagnostic: { code } }]);
  });

  it('keeps accepted work and exposes vendor approval after the observer exits', async () => {
    const fixture = createExecFixture();
    const { session, events } = await fixture.open();
    const send = session.send(input);
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledOnce());
    expect(fixture.spawn.mock.calls[0]?.[0].args).toEqual(['exec', '--cloud', '--json', '--skip-git-repo-check', 'resume', threadId, '-']);
    fixture.children[0]!.emit(threadStarted, turnStarted, assistantMessage);
    fixture.children[0]!.exit({ kind: 'exit', exitCode: 1 }, `Cloud thread ${threadId} is waiting for approval or user input.`);
    await expect(send).resolves.toEqual({ status: 'admitted' });
    cloudProviderConformance.actionNeeded(events, { code: 'approval_context_unavailable' });
    expect(events).toMatchObject([
      { kind: 'provider-session-id', providerSessionId: threadId },
      { kind: 'input-accepted', inputIds: ['first'] },
      { kind: 'turn-start', turnId: 'turn' },
      { kind: 'transcript-message-committed', text: 'une rose 🌹' },
      { kind: 'turn-failed', turnId: 'turn', diagnostic: { code: 'approval_context_unavailable' } },
    ]);
  });

  it('settles an accepted turn as an unobserved outcome when only the root exits', async () => {
    const fixture = createExecFixture();
    const { session, events } = await fixture.open();
    const send = session.send(input);
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledOnce());
    fixture.children[0]!.emit(threadStarted, turnStarted, assistantMessage);
    fixture.children[0]!.loseProcess();
    await expect(send).resolves.toEqual({ status: 'admitted' });
    expect(events.at(-1)).toMatchObject({ kind: 'turn-failed', diagnostic: { code: 'codex_cloud_observation_lost' } });
    expect(events.some(event => event.kind === 'turn-complete' || event.kind === 'turn-cancelled')).toBe(false);
  });

  it('returns a busy refusal once Codex identifies the retained thread but before it accepts a turn', async () => {
    const fixture = createExecFixture();
    const { session, events } = await fixture.open();
    const send = session.send(input);
    await vi.waitFor(() => expect(fixture.spawn).toHaveBeenCalledOnce());
    fixture.children[0]!.emit(threadStarted);
    fixture.children[0]!.exit({ kind: 'exit', exitCode: 1 }, 'remote thread already has an active turn');
    await expect(send).resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'turn_in_progress' } });
    expect(events).toMatchObject([
      { kind: 'provider-session-id', providerSessionId: threadId },
      { kind: 'input-rejected', diagnostic: { code: 'turn_in_progress' } },
    ]);
  });

  it('refuses a checkoutless default launch before resolving Codex', async () => {
    const fixture = createExecFixture();
    await expect(fixture.open({
      ...fixture.request, kind: 'create',
      runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'appServer', appServerTransport: 'cloud' } },
    })).rejects.toMatchObject({ code: 'codex_cloud_github_origin_required' });
    expect(fixture.resolve).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ toolId: 'git' }));
    expect(fixture.spawn).not.toHaveBeenCalled();
  });

  it('preserves the typed missing Tool refusal without spawning', async () => {
    const fixture = createExecFixture();
    fixture.resolve.mockRejectedValueOnce(new PluginError({ code: 'plugin_exec_system_tool_unavailable' }));
    const { session, events } = await fixture.open();
    await expect(session.send(input)).resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'plugin_exec_system_tool_unavailable' } });
    expect(events).toMatchObject([{ kind: 'input-rejected' }]);
    expect(fixture.spawn).not.toHaveBeenCalled();
  });

  it('refuses a retained request whose identity contradicts its Cloud descriptor', async () => {
    const fixture = createExecFixture();
    await expect(fixture.open({
      ...fixture.request,
      kind: 'resume',
      providerSessionId: threadId,
      runtimeDescriptorV1: fixture.runtime.sessions.resolveCloudSourceDescriptor({
        kind: 'resume', providerSessionId: otherThreadId,
      })!,
    })).rejects.toMatchObject({ code: 'agent_startup_transport_failed' });
    expect(fixture.resolve).not.toHaveBeenCalled();
  });

  it('refuses a different Provider binding before resolving a Cloud tool', async () => {
    const fixture = createExecFixture();
    await expect(fixture.open({
      ...fixture.request,
      kind: 'resume',
      providerSessionId: threadId,
      providerBinding: {
        connectionId: 'other-provider',
        upstream: { protocol: 'openai-responses', normalizedUrl: 'https://other.invalid', credential: 'apiKey' },
        model: { id: 'private-model', name: 'Private model' },
        materialization: { v: 1, kind: 'spawnEnv' },
      },
    })).rejects.toMatchObject({ code: 'agent_startup_transport_failed' });
    expect(fixture.resolve).not.toHaveBeenCalled();
  });
});
