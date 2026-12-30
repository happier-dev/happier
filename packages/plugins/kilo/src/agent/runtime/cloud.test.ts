import { KILO_CLOUD_UI } from '../../ui/cloud.js';
import assert from 'node:assert/strict';
import { describe, expect, it, vi } from 'vitest';

import { PluginError } from '@happier-dev/plugin-sdk';
import type { AgentSessionOpenRequest, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ConnectedAccountsService } from '@happier-dev/plugin-sdk/connected-accounts';
import type { ExecService, PluginProcessHandle, PluginProcessOutput, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';

import { cloudProviderConformance } from '../../../../../plugin-sdk/src/testing/cloudProviderConformance.js';

import { activate } from '../../activate.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';

const taskId = 'workspace_b2c0f838-68cf-4e31-b89c-38ad469e8201';
const messageId = 'msg_000000000001abcdefghijklmn';
const assistantId = 'msg_000000000002abcdefghijklmn';
const input = { inputIds: ['input'] as [string], input: { text: 'Read README.md' }, delivery: { kind: 'newTurn', turnId: 'turn' } as const };
const submittedText = ({ stdin }: { stdin?: Uint8Array }) => new TextDecoder().decode(stdin);
const cloudKey = 'fixture-kilo-cloud-key';
const cloudService = { pluginId: PLUGIN_MANIFEST.id, localId: 'kilo-cloud' };
const cloudAccount = { service: cloudService, accountId: 'selected-kilo-cloud-account' };

const request = {
  kind: 'create', sessionId: 'session', cwd: '/private-controller',
  runtimeDescriptorV1: {
    v: 1, agentId: 'kilo', agent: { source: 'cloud', repository: { repo: 'hapier-qa/field-guide-site', branch: 'main' } },
  },
} as const satisfies AgentSessionOpenRequest;

async function fixture() {
  const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
  const registration = activation.registration('agents', 'kilo');
  if (!registration?.factory) throw new Error('Expected registered Kilo runtime');
  const signal = new AbortController().signal;
  const spawn = vi.fn<ExecService['spawn']>().mockRejectedValue(new PluginError({
    code: 'credential_scope_denied', message: 'The requester cannot use this native account.', effectAttempted: false,
  }));
  const run = vi.fn<ExecService['run']>();
  const resolve = vi.fn().mockResolvedValue({ executable: { kind: 'systemTool', id: 'kilo-cli' } });
  const resolveSelection = vi.fn<NonNullable<ConnectedAccountsService['resolveSelection']>>()
    .mockResolvedValue({ credentialSource: 'machineLogin' });
  const materialize = vi.fn<ConnectedAccountsService['materialize']>();
  const getBinding = vi.fn<ConnectedAccountsService['getBinding']>();
  const warn = vi.fn();
  const context = {
    signal, services: { exec: { spawn, run, systemTools: { resolve } }, connectedAccounts: { resolveSelection, materialize, getBinding }, logger: { warn } },
    session: { services: {} },
  } as unknown as AgentSessionRuntimeContext;
  const runtime = await registration.factory({ plugin: { id: 'happier.agent.kilo', version: '0.0.0' }, agent: { id: 'kilo' }, signal });
  assert.ok(runtime.sessions, 'Expected the registered Kilo Session provider');
  const selectCloudKey = () => {
    resolveSelection.mockResolvedValue({ credentialSource: 'connectedAccount', binding: {
      purpose: 'kilo-cloud', service: cloudService, account: cloudAccount, target: { kind: 'account', displayName: 'Kilo QA' },
    } });
    materialize.mockResolvedValue({ kind: 'httpHeaders', headers: { authorization: `Bearer ${cloudKey}` } });
  };
  return { activation, registration, sessions: runtime.sessions, context, spawn, resolve, run, resolveSelection, materialize, getBinding, selectCloudKey, warn };
}

function cliOutput(value: unknown, exitCode = 0): PluginProcessResult {
  return {
    stdout: new TextEncoder().encode(JSON.stringify(value)), stderr: new Uint8Array(),
    stdoutTruncated: false, stderrTruncated: false,
    termination: { observed: { kind: 'exit', exitCode }, requestedBy: { kind: 'none' } },
  };
}

describe('Kilo hosted Session through the registered runtime factory', () => {
  it('reports the native Cloud balance refusal without a reset or ambiguous submission', async () => {
    const { activation, sessions, context, run } = await fixture();
    const runtimeDescriptorV1 = sessions.resolveCloudSourceDescriptor?.({ kind: 'resume', providerSessionId: taskId });
    assert.ok(runtimeDescriptorV1);
    run.mockResolvedValueOnce({ ...cliOutput({}, 1),
      stderr: new TextEncoder().encode('Error: Cloud Agent requires additional balance\n') });
    const session = await sessions.open({ ...request, kind: 'resume', providerSessionId: taskId, runtimeDescriptorV1 }, context);
    try {
      await expect(session.send(input)).resolves.toMatchObject({ status: 'rejected', diagnostic: {
        code: 'insufficient_balance', message: 'Cloud Agent requires additional balance',
        details: { usageLimit: { limitCategory: 'plan_invalid', quotaScope: 'unknown', resetAtMs: null, retryAfterMs: null } },
      } });
    } finally {
      await session.dispose();
      await activation.dispose();
    }
  });

  it.each([
    ['Sign in to Kilo to use hosted sessions', 'provider_endpoint_auth_required', 'Sign in to Kilo to use hosted sessions'],
    ['Cloud Agent denied the request (HTTP 403): vendor detail', 'agent_forbidden', 'Cloud Agent denied the request (HTTP 403)'],
    ['Cloud Agent session or message was not found (HTTP 404): vendor detail', 'AGENT_RESUME_PROVIDER_STATE_MISSING', undefined],
  ])('refuses the message with the reason Kilo 7.11 prints: %s', async (printed, code, message) => {
    const { activation, sessions, context, run } = await fixture();
    const runtimeDescriptorV1 = sessions.resolveCloudSourceDescriptor?.({ kind: 'resume', providerSessionId: taskId });
    assert.ok(runtimeDescriptorV1);
    run.mockResolvedValueOnce({ ...cliOutput({}, 1), stderr: new TextEncoder().encode(`Error: ${printed}\n`) });
    const session = await sessions.open({ ...request, kind: 'resume', providerSessionId: taskId, runtimeDescriptorV1 }, context);
    try {
      await expect(session.send(input)).resolves.toMatchObject({ status: 'rejected', diagnostic: { code, ...(message === undefined ? {} : { message }) } });
    } finally {
      await session.dispose();
      await activation.dispose();
    }
  });

  it('uses the current member of the pool for the next turn of an open task', async () => {
    const { activation, sessions, context, run, resolveSelection, materialize, getBinding } = await fixture();
    const otherAccount = { ...cloudAccount, accountId: 'another-member' };
    let account = cloudAccount;
    const currentBinding = () => ({
      purpose: 'kilo-cloud', service: cloudService, account, target: { kind: 'group', displayName: 'Kilo keys' } as const,
    });
    resolveSelection.mockImplementation(async () => ({ credentialSource: 'connectedAccount', binding: currentBinding() }));
    getBinding.mockImplementation(async () => currentBinding());
    materialize.mockImplementation(async (_purpose, _request, options) => ({
      kind: 'httpHeaders', headers: { authorization: `Bearer ${options?.expectedAccount?.accountId}` },
    }));
    run.mockResolvedValueOnce(cliOutput({ cloudAgentSessionId: taskId, messageId, status: 'started' }))
      .mockResolvedValueOnce(cliOutput({ cloudAgentSessionId: taskId, messageId, status: 'completed' }))
      .mockResolvedValueOnce(cliOutput({ cloudAgentSessionId: taskId, messageId: assistantId, status: 'started' }));
    const runtimeDescriptorV1 = sessions.resolveCloudSourceDescriptor?.({ kind: 'resume', providerSessionId: taskId });
    assert.ok(runtimeDescriptorV1);
    const session = await sessions.open({ ...request, kind: 'resume', providerSessionId: taskId, runtimeDescriptorV1 }, context);
    try {
      await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
      await expect(session.readCloudTranscript!({ after: null, signal: context.signal })).resolves.toMatchObject({ status: 'replay' });
      account = otherAccount;
      await expect(session.send({ ...input, inputIds: ['next'], delivery: { kind: 'newTurn', turnId: 'next' } }))
        .resolves.toEqual({ status: 'admitted' });
      expect(run.mock.calls.map(([spec]) => spec.env?.KILO_API_KEY))
        .toEqual([cloudAccount.accountId, cloudAccount.accountId, otherAccount.accountId]);
    } finally {
      await session.dispose();
      await activation.dispose();
    }
  });

  it('uses the admitted Kilo Cloud key for a retained task instead of the native profile', async () => {
    const { activation, sessions, context, run, materialize, selectCloudKey } = await fixture();
    selectCloudKey();
    run.mockResolvedValueOnce(cliOutput({ cloudAgentSessionId: taskId, messageId, status: 'started' }));
    const runtimeDescriptorV1 = sessions.resolveCloudSourceDescriptor?.({ kind: 'resume', providerSessionId: taskId });
    assert.ok(runtimeDescriptorV1);
    try {
      const session = await sessions.open({ ...request, kind: 'resume', providerSessionId: taskId, runtimeDescriptorV1,
        launchEnvironment: { values: {
          KILO_AUTH_CONTENT: '{"kilo":{"type":"oauth"}}', KILO_ORG_ID: 'native-team',
          KILO_WEB_APP_URL: 'https://other.example.test', KILO_AI_GATEWAY_URL: 'https://other.example.test',
        }, unset: [] },
      }, context);
      try {
        const events: AgentSessionRuntimeEvent[] = [];
        session.watch(event => events.push(event));
        await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
        expect(run.mock.calls[0]?.[0]).toMatchObject({
          args: ['--pure', 'cloud', 'send', '--session-id', taskId, '--prompt-stdin'],
          env: { KILO_API_KEY: cloudKey, KILO_AUTH_CONTENT: '{}', KILO_ORG_ID: '',
            KILO_WEB_APP_URL: 'https://kilo.ai', KILO_AI_GATEWAY_URL: 'https://ai-gateway.kilo.ai/api/v1',
          },
        });
        expect(materialize).toHaveBeenCalledWith('kilo-cloud', {
          kind: 'httpHeaders', origin: 'https://kilo.ai', headerNames: ['authorization'],
        }, expect.objectContaining({ expectedAccount: cloudAccount }));
        expect(JSON.stringify(events)).not.toContain(cloudKey);
      } finally { await session.dispose(); }
    } finally { await activation.dispose(); }
  });

  it('keeps the Cloud issuer refusal and starts no second process with native credentials', async () => {
    const { activation, sessions, context, run, spawn, selectCloudKey, warn } = await fixture();
    selectCloudKey();
    run.mockResolvedValueOnce({ ...cliOutput({}, 1), stderr: new TextEncoder().encode(
      `private vendor output ${cloudKey}\nError: Kilo Cloud denied the control token request\n`,
    ) });
    const runtimeDescriptorV1 = sessions.resolveCloudSourceDescriptor?.({ kind: 'resume', providerSessionId: taskId });
    assert.ok(runtimeDescriptorV1);
    try {
      const session = await sessions.open({ ...request, kind: 'resume', providerSessionId: taskId, runtimeDescriptorV1 }, context);
      try {
        const events: AgentSessionRuntimeEvent[] = [];
        session.watch(event => events.push(event));
        const result = await session.send(input);
        expect(result).toMatchObject({ status: 'rejected', diagnostic: { code: 'control_token_unauthorized' } });
        expect(run).toHaveBeenCalledTimes(1);
        expect(run.mock.calls[0]?.[0].env).toMatchObject({ KILO_API_KEY: cloudKey, KILO_AUTH_CONTENT: '{}' });
        expect(spawn).not.toHaveBeenCalled();
        expect(JSON.stringify([run.mock.calls[0]?.[0].args, events, warn.mock.calls, result])).not.toContain(cloudKey);
      } finally { await session.dispose(); }
    } finally { await activation.dispose(); }
  });

  it('keeps the typed selected-account refusal before any Kilo CLI launch', async () => {
    const { activation, sessions, context, spawn, run, resolveSelection } = await fixture();
    const refusal = new PluginError({ code: 'connected_account_binding_unavailable', effectAttempted: false });
    resolveSelection.mockRejectedValue(refusal);
    try {
      await expect(sessions.open(request, context)).rejects.toBe(refusal);
      expect(spawn).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    } finally { await activation.dispose(); }
  });

  it('refuses a selected key that can override the native vendor origin', async () => {
    const { activation, sessions, context, spawn, run, materialize, selectCloudKey } = await fixture();
    selectCloudKey();
    materialize.mockResolvedValue({ kind: 'httpHeaders', headers: { authorization: 'Bearer https://other.example.test:fixture' } });
    try {
      const session = await sessions.open(request, context);
      try {
        await expect(session.send(input)).resolves.toMatchObject({
          status: 'rejected', diagnostic: { code: 'kilo_cloud_key_origin_unsupported' },
        });
        expect(run).not.toHaveBeenCalled();
        expect(spawn).not.toHaveBeenCalled();
      } finally { await session.dispose(); }
    } finally { await activation.dispose(); }
  });

  it('refuses a configured workspace write restriction before resolving or launching Kilo', async () => {
    const { activation, sessions, context, spawn, resolve } = await fixture();
    await expect(sessions.open({ ...request, configuration: {
      mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
      permissionIntent: { value: 'yolo', updatedAtMs: 0 }, workspaceWrites: 'deny', options: {},
    } }, context)).rejects.toMatchObject({ code: 'cloud_permission_policy_unsupported', data: { effectAttempted: false } });
    expect(resolve).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    await activation.dispose();
  });

  it('preserves the native vendor credential scope refusal without accepting the input', async () => {
    const { activation, sessions, context } = await fixture();
    const repository = request.runtimeDescriptorV1.agent.repository;
    const runtimeDescriptorV1 = sessions.resolveCloudSourceDescriptor?.({
      kind: 'environment', selection: { repository },
    });
    assert.ok(runtimeDescriptorV1, 'Expected a Kilo Cloud repository descriptor');
    expect(runtimeDescriptorV1).toEqual(request.runtimeDescriptorV1);
    const session = await sessions.open({ ...request, runtimeDescriptorV1 }, context);
    const observe = vi.fn();
    session.watch(observe);
    await expect(session.send({ inputIds: ['input'], input: { text: 'Read README.md' },
      delivery: { kind: 'newTurn', turnId: 'turn' },
    })).resolves.toMatchObject({ status: 'rejected', diagnostic: { code: 'credential_scope_denied' } });
    expect(observe.mock.calls.flat()).not.toContainEqual(expect.objectContaining({ kind: 'provider-session-id' }));
    await session.dispose();
    await activation.dispose();
  });

  it.each(['release+hotfix', 'release@2026'])('forwards the selected branch %s unchanged to Cloud start', async branch => {
    const { activation, sessions, context, spawn } = await fixture();
    try {
      const repository = { ...request.runtimeDescriptorV1.agent.repository, branch };
      const runtimeDescriptorV1 = sessions.resolveCloudSourceDescriptor?.({ kind: 'environment', selection: { repository } });
      assert.ok(runtimeDescriptorV1, 'Expected the selected branch to resolve to a Cloud descriptor');
      const session = await sessions.open({ ...request, runtimeDescriptorV1 }, context);
      try {
        await session.send(input);
        expect(spawn.mock.calls[0]?.[0].args).toEqual([
          '--pure', 'cloud', 'start', '--repo', repository.repo, '--repo-type', 'github',
          '--branch', branch, '--prompt-stdin', '--stream',
        ]);
      } finally { await session.dispose(); }
    } finally { await activation.dispose(); }
  });

  it('rejects invalid repository names and branch lengths, padding and segments before Cloud start', async () => {
    const { activation, sessions } = await fixture();
    try {
      const resolve = (repo: string, branch: string) =>
        sessions.resolveCloudSourceDescriptor?.({ kind: 'environment', selection: { repository: { repo, branch } } });
      expect(resolve('owner/..', 'main')).toBeNull();
      for (const branch of [' main ', 'feature/.hidden', 'feature.lock/topic', 'a'.repeat(256)]) {
        expect(resolve('owner/repo', branch)).toBeNull();
      }
      expect(resolve('owner/repo', 'a'.repeat(255))).toBeTruthy();
    } finally { await activation.dispose(); }
  });

  it('streams only the submitted prompt’s assistant output before committing the exact result', async () => {
    const { activation, sessions, context, run, spawn } = await fixture();
    const subscription = Promise.withResolvers<(output: PluginProcessOutput) => void>();
    const exit = Promise.withResolvers<PluginProcessResult>();
    const child = {
      async write() {}, async closeStdin() {}, async dispose() {},
      wait: () => exit.promise,
      waitForExit: () => exit.promise.then(result => result.termination),
      onOutput(listener) { subscription.resolve(listener); return { dispose() {} }; },
    } satisfies PluginProcessHandle;
    spawn.mockResolvedValueOnce(child);
    const receipt = { cloudAgentSessionId: taskId, messageId };
    run.mockResolvedValueOnce(cliOutput({ ...receipt, status: 'completed', assistant: { messageId: assistantId, text: 'Confirmed' } }));
    const session = await sessions.open(request, context);
    const observe = vi.fn();
    session.watch(observe);
    const turn = session.send({ inputIds: ['input'], input: { text: 'Read README.md' }, delivery: { kind: 'newTurn', turnId: 'turn' } });
    const receive = await subscription.promise;
    let sequence = 0;
    const sendFrame = (data: unknown) => receive({ sequence: ++sequence, stream: 'stdout',
      data: new TextEncoder().encode(`${JSON.stringify(data)}\n`) });
    const event = (type: string, properties: unknown) => sendFrame({ streamEventType: 'kilocode', data: { type, properties } });
    sendFrame({ ...receipt, kiloSessionId: 'root-native-session' });
    event('message.updated', { info: { id: assistantId, parentID: messageId, sessionID: 'root-native-session', role: 'assistant' } });
    event('message.part.updated', { part: { id: 'part-one', messageID: assistantId, sessionID: 'different-session', type: 'text', text: 'Unrelated' } });
    event('message.part.updated', { part: { id: 'part-one', messageID: assistantId, sessionID: 'root-native-session', type: 'text', text: 'Confirmed' } });
    expect(observe.mock.calls.flat().filter(entry => entry.kind === 'message-delta')).toEqual([
      expect.objectContaining({ messageId: assistantId, turnId: 'turn', text: 'Confirmed' }),
    ]);
    expect(run).not.toHaveBeenCalled();
    sendFrame({ streamEventType: 'complete', data: { exitCode: 0, messageIds: [messageId] } });
    exit.resolve(cliOutput({}));
    await expect(turn).resolves.toEqual({ status: 'admitted' });
    const events = observe.mock.calls.flat();
    cloudProviderConformance.unsupportedStop(session);
    cloudProviderConformance.providerThread(events, taskId);
    cloudProviderConformance.admittedPrompt(events, spawn.mock.calls.map(([call]) => submittedText(call)), 'input', input.input.text);
    cloudProviderConformance.noPromptEcho(events, input.input.text);
    cloudProviderConformance.terminal(events, 'turn', 'turn-complete');
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'transcript-message-committed', messageId: assistantId, text: 'Confirmed' }),
      expect.objectContaining({ kind: 'turn-complete', agentTurnId: messageId }),
    ]));
    await session.dispose();
    await activation.dispose();
  });

  it('replaces a sign-in refusal when the next retained transcript read gets a vendor error', async () => {
    const { activation, sessions, context, run } = await fixture();
    const runtimeDescriptorV1 = sessions.resolveCloudSourceDescriptor?.({ kind: 'resume', providerSessionId: taskId });
    assert.ok(runtimeDescriptorV1);
    const session = await sessions.open({ ...request, kind: 'resume', providerSessionId: taskId, runtimeDescriptorV1 }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    const failedResult = (message: string) => ({
      ...cliOutput({}, 1), stderr: new TextEncoder().encode(`Error: ${message}\n`),
    });
    try {
      run.mockResolvedValueOnce(cliOutput({ cloudAgentSessionId: taskId, messageId, status: 'started' }))
        .mockResolvedValueOnce(failedResult('Sign in to Kilo to use hosted sessions'))
        .mockResolvedValueOnce(failedResult('Cloud Agent is temporarily unavailable (HTTP 503): service unavailable'));
      await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
      const read = () => session.readCloudTranscript!({ after: null, signal: context.signal });
      await expect(read()).resolves.toMatchObject({ status: 'unavailable', diagnostic: { code: 'provider_endpoint_auth_required' } });
      expect(events.at(-1)).toMatchObject({ kind: 'turn-progress', retry: { reason: 'authentication_required' } });
      await expect(read()).resolves.toMatchObject({ status: 'unavailable' });
      expect(events.at(-1)).toMatchObject({ kind: 'turn-progress', retry: { reason: 'server_error' } });
    } finally {
      await session.dispose();
      await activation.dispose();
    }
  });

  it('continues a retained task and ends its turn with the exact result while nobody looks', async () => {
    const { activation, sessions, context, run, spawn } = await fixture();
    const receipt = { cloudAgentSessionId: taskId, messageId };
    run.mockResolvedValueOnce(cliOutput({ ...receipt, status: 'started' }))
      .mockResolvedValueOnce(cliOutput({ ...receipt, status: 'running' }, 2))
      .mockResolvedValueOnce(cliOutput({ ...receipt, status: 'completed', assistant: { messageId: assistantId, text: 'Confirmed' } }));
    const runtimeDescriptorV1 = sessions.resolveCloudSourceDescriptor?.({
      kind: 'resume', providerSessionId: taskId,
    });
    assert.ok(runtimeDescriptorV1, 'Expected a retained Kilo Cloud task descriptor');
    expect(runtimeDescriptorV1).toEqual({ v: 1, agentId: 'kilo', agent: { source: 'cloud', providerSessionId: taskId } });
    const session = await sessions.open({ ...request, kind: 'resume', providerSessionId: taskId, runtimeDescriptorV1 }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    // The host reads by itself only when the runtime names its interval.
    expect(session.cloudTranscriptReadingIntervalMs).toBeGreaterThan(0);
    await expect(session.send({ inputIds: ['input'], input: { text: 'Read README.md' },
      delivery: { kind: 'newTurn', turnId: 'turn' },
    })).resolves.toEqual({ status: 'admitted' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0].args).toEqual(['--pure', 'cloud', 'send', '--session-id', taskId, '--prompt-stdin']);
    expect(spawn).not.toHaveBeenCalled();
    await expect(session.readCloudTranscript!({ after: null, signal: context.signal })).resolves.toEqual({
      status: 'replay', events: [], nextCursor: null,
    });
    expect(events.map(event => event.kind)).toEqual(['input-accepted', 'turn-start']);
    await session.readCloudTranscript!({ after: null, signal: context.signal });
    expect(events.slice(2)).toMatchObject([
      { kind: 'transcript-message-committed', messageId: assistantId, text: 'Confirmed', turnId: 'turn' },
      { kind: 'turn-complete', turnId: 'turn', agentTurnId: messageId },
    ]);
    const first = await session.readCloudTranscript!({ after: null, signal: context.signal });
    expect(first).toMatchObject({
      status: 'replay', events: [{ kind: 'transcript-message-committed', messageId: assistantId, text: 'Confirmed' }],
      terminalTurn: { kind: 'turn-complete', turnId: 'turn', agentTurnId: messageId },
    });
    expect(run.mock.calls[1]?.[0].args).toEqual(['--pure', 'cloud', 'result', '--session-id', taskId, '--message-id', messageId]);
    const replay = await session.readCloudTranscript!({ after: null, signal: context.signal });
    if (first.status !== 'replay' || replay.status !== 'replay') throw new Error('Expected the retained Kilo result');
    cloudProviderConformance.stableReplay(first.events, replay.events, assistantId);
    await expect(session.readCloudTranscript!({ after: replay.nextCursor, signal: context.signal })).resolves.toMatchObject({ events: [], nextCursor: messageId });
    expect(run).toHaveBeenCalledTimes(3);
    await session.dispose();
    await activation.dispose();
  });

  it('goes on with a turn that was open when Home restarted', async () => {
    const { activation, sessions, context, run } = await fixture();
    const receipt = { cloudAgentSessionId: taskId, messageId };
    run.mockResolvedValueOnce(cliOutput({ ...receipt, status: 'running' }, 2))
      .mockResolvedValueOnce(cliOutput({ ...receipt, status: 'failed', failure: { retryable: false, code: 'agent_failed', message: 'The model became unavailable' } }, 3));
    const runtimeDescriptorV1 = sessions.resolveCloudSourceDescriptor?.({ kind: 'resume', providerSessionId: taskId });
    assert.ok(runtimeDescriptorV1);
    const session = await sessions.open({ ...request, kind: 'resume', providerSessionId: taskId, runtimeDescriptorV1 }, context);
    try {
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch(event => events.push(event));
      session.takeUpCloudTurn!({ turnId: 'turn', agentTurnId: messageId });
      await session.readCloudTranscript!({ after: null, signal: context.signal });
      expect(events).toMatchObject([{ kind: 'turn-start', startedBy: 'provider', turnId: 'turn', agentTurnId: messageId }]);
      expect(run.mock.calls[0]?.[0].args).toEqual(['--pure', 'cloud', 'result', '--session-id', taskId, '--message-id', messageId]);
      await session.readCloudTranscript!({ after: null, signal: context.signal });
      cloudProviderConformance.terminal(events, 'turn', 'turn-failed');
      expect(events.at(-1)).toMatchObject({ diagnostic: { code: 'agent_failed', message: 'The model became unavailable' } });
      expect(events).toContainEqual(expect.objectContaining({ kind: 'transcript-message-committed', turnId: 'turn',
        role: 'assistant', text: 'The model became unavailable' }));
    } finally {
      await session.dispose();
      await activation.dispose();
    }
  });

  it.each([
    ['Cloud Agent session or message was not found (HTTP 404): Message not found', 'cloud_task_gone'],
    ['Cloud Agent denied the request', 'cloud_task_not_allowed'],
  ])('ends the turn when Kilo reports %s', async (stderr, code) => {
    const { activation, sessions, context, run } = await fixture();
    const receipt = { cloudAgentSessionId: taskId, messageId };
    run.mockResolvedValueOnce(cliOutput({ ...receipt, status: 'started' }))
      .mockResolvedValueOnce(cliOutput({ ...receipt, status: 'running' }, 2))
      .mockResolvedValueOnce({ ...cliOutput({}, 1), stdout: new Uint8Array(), stderr: new TextEncoder().encode(stderr + '\n') })
      .mockResolvedValueOnce(cliOutput({ ...receipt, status: 'started' }));
    const runtimeDescriptorV1 = sessions.resolveCloudSourceDescriptor?.({ kind: 'resume', providerSessionId: taskId });
    assert.ok(runtimeDescriptorV1);
    const session = await sessions.open({ ...request, kind: 'resume', providerSessionId: taskId, runtimeDescriptorV1 }, context);
    try {
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch(event => events.push(event));
      await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
      await expect(session.readCloudTranscript!({ after: null, signal: context.signal })).resolves.toMatchObject({ status: 'replay' });
      await expect(session.readCloudTranscript!({ after: null, signal: context.signal })).resolves.toMatchObject({
        status: 'unavailable', diagnostic: { code },
      });
      cloudProviderConformance.terminal(events, 'turn', 'turn-failed');
      expect(events.at(-1)).toMatchObject({ agentTurnId: messageId, diagnostic: { code } });
      await expect(session.send({ ...input, inputIds: ['next'], delivery: { kind: 'newTurn', turnId: 'next' } }))
        .resolves.toEqual({ status: 'admitted' });
    } finally {
      await session.dispose();
      await activation.dispose();
    }
  });

  it.each(['create', 'resume'] as const)('reports the scope of a lost %s receipt before a new send', async (kind) => {
    const { activation, sessions, context, run, spawn } = await fixture();
    const runtimeDescriptorV1 = kind === 'create' ? request.runtimeDescriptorV1
      : sessions.resolveCloudSourceDescriptor?.({ kind: 'resume', providerSessionId: taskId });
    assert.ok(runtimeDescriptorV1);
    const session = await sessions.open({
      ...request, kind, runtimeDescriptorV1, ...(kind === 'resume' ? { providerSessionId: taskId } : {}),
    }, context);
    expect(KILO_CLOUD_UI).toHaveProperty('cloudResumeById', true);
    const events: AgentSessionRuntimeEvent[] = [];
    session.watch(event => events.push(event));
    const launch = kind === 'create' ? spawn : run;
    if (kind === 'create') {
      spawn.mockResolvedValue({
        async write() {}, async closeStdin() {}, async dispose() {},
        async wait() { return cliOutput({}); },
        async waitForExit() { return cliOutput({}).termination; },
        onOutput() { return { dispose() {} }; },
      });
    } else {
      run.mockRejectedValueOnce(new Error('Lost the process result after sending stdin'))
        .mockResolvedValueOnce(cliOutput({ cloudAgentSessionId: taskId, messageId }));
    }
    try {
      await expect(session.send(input)).resolves.toEqual({ status: 'admitted' });
      await session.readCloudTranscript!({ after: null, signal: context.signal });
      cloudProviderConformance.ambiguousSubmit(events, launch.mock.calls.map(([call]) => submittedText(call)), 'input', input.input.text);
      const uncertain = events.find(event => event.kind === 'input-custody-unknown');
      expect(uncertain?.issue.message?.includes('second conversation')).toBe(kind === 'create');
      if (kind === 'create') expect(uncertain?.issue.details).toMatchObject({ firstConversationMayStillBeRunning: true });

      await expect(session.send({ inputIds: ['second'], input: { text: 'Different message' },
        delivery: { kind: 'newTurn', turnId: 'second-turn' } })).resolves.toEqual({ status: 'admitted' });
      expect(launch.mock.calls.map(([call]) => submittedText(call))).toEqual([input.input.text, 'Different message']);
      expect(launch.mock.calls.map(([call]) => call.args.slice(0, 3))).toEqual(kind === 'create'
        ? [['--pure', 'cloud', 'start'], ['--pure', 'cloud', 'start']]
        : [['--pure', 'cloud', 'send'], ['--pure', 'cloud', 'send']]);
    } finally {
      await session.dispose();
      await activation.dispose();
    }
  });

  it.each([
    [null, 'personal', 'stderr'],
    ['b2c0f838-68cf-4e31-b89c-38ad469e8201', 'organization', 'stdout'],
  ])(
    'reports only payer scope from the selected controller profile (%s)', async (organizationId, cloudPayerScope, helpStream) => {
      const { activation, registration } = await fixture();
      expect(PLUGIN_MANIFEST.contributes.agents).toContainEqual(expect.objectContaining({
        id: 'kilo', runtime: expect.objectContaining({ cloud: true }),
      }));
      expect(await registration.cliAuth?.detectAuthStatus({ sessionSource: 'cloud',
        runDeclaredSystemToolCommand: async ({ args }) => {
          const help = 'Options:\n  --repo\n  --branch\n  --prompt-stdin\n  --stream';
          return {
            ok: true,
            exitCode: 0,
            stdout: args.includes('profile')
              ? JSON.stringify({ organizationId, email: 'private@example.test', balance: 19 })
              : helpStream === 'stdout' ? help : '',
            stderr: !args.includes('profile') && helpStream === 'stderr' ? help : '',
          };
        },
      })).toEqual({ state: 'logged_in', method: 'oauth_cli', source: 'command', cloudSupport: 'supported', cloudPayerScope });
      await activation.dispose();
    },
  );

  it.each(['Not authenticated with Kilo Gateway', 'Error: Not signed in to Kilo. Run `kilo account login` to sign in.'])(
    'asks a signed-out controller to sign in, whatever its Kilo version calls it (%s)', async stderr => {
      const { activation, registration } = await fixture();
      expect(await registration.cliAuth?.detectAuthStatus({ sessionSource: 'cloud',
        runDeclaredSystemToolCommand: async ({ args }) => args.includes('profile')
          ? { ok: false, exitCode: 1, stdout: '', stderr }
          : { ok: true, exitCode: 0, stdout: '--repo --branch --prompt-stdin --stream', stderr: '' },
      })).toEqual({ state: 'logged_out', reason: 'missing_credentials', source: 'command', cloudSupport: 'supported' });
      await activation.dispose();
    },
  );
});
