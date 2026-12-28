import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import type { AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import type { SessionUpdate } from '@/agent/acp/updates/types';
import type { ACPMessageData } from '@/api/session/sessionMessageTypes';
import droidApproval from '@/testkit/engines/recordings/droid-approval.conversation.json';
import droidStop from '@/testkit/engines/recordings/droid-stop.conversation.json';

import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { withTempDir } from '@/testkit/fs/tempDir';
import { PLUGIN_MANIFEST } from '../../../../../../../packages/plugins/droid/src/manifest';
import { createDroidAgentRuntime } from '../../../../../../../packages/plugins/droid/src/agent/runtime/factory';
import { createPublicAcpSession } from './createPublicAcpSession';

const parentId = 'c150fe65-70d8-4efb-8499-375125987422';
const childId = '19e03830-db16-42c1-8f25-69ad48ae3864';

function nativeDroidFixture(cwd: string, version: string, toolUpdates: readonly object[] = []) {
  const script = writeAcpTestAgentScript({ dir: cwd, fileName: 'droid-acp.mjs', source: String.raw`
    import { createInterface } from 'node:readline';
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const cwd = ${JSON.stringify(cwd)};
    const parentId = ${JSON.stringify(parentId)};
    const childId = ${JSON.stringify(childId)};
    const file = sessionId => join(cwd, sessionId + '.json');
    const read = sessionId => JSON.parse(readFileSync(file(sessionId), 'utf8'));
    const write = (sessionId, turns) => writeFileSync(file(sessionId), JSON.stringify(turns));
    const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    const update = (sessionId, sessionUpdate, text, messageId) => send({
      method: 'session/update', params: { sessionId, update: { sessionUpdate, messageId, content: { type: 'text', text } } },
    });
    const modes = { currentModeId: 'auto-medium', availableModes: [{ id: 'normal', name: 'Normal' }, { id: 'auto-medium', name: 'Auto (Medium)' }] };
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) continue;
      let result;
      if (method === 'initialize') {
        result = { protocolVersion: 1, agentInfo: { name: 'droid', version: ${JSON.stringify(version)} },
          agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {} } } };
      } else if (method === 'session/new') {
        write(parentId, []);
        result = { sessionId: parentId, modes };
      } else if (method === 'session/prompt') {
        const turns = read(params.sessionId);
        const prompt = params.prompt[0].text;
        const idBase = params.sessionId + ':' + turns.length;
        const replies = [
          { id: idBase + ':aside', text: 'answering ' + prompt },
          { id: idBase + ':final', text: 'reply to ' + prompt },
        ];
        write(params.sessionId, [...turns, { prompt, replies }]);
        for (const reply of replies) update(params.sessionId, 'agent_message_chunk', reply.text, reply.id);
        result = { stopReason: 'end_turn' };
      } else if (method === 'session/fork') {
        const target = params._meta?.jetbrains?.air?.fork;
        if (target && target.version !== 1) throw new Error('Droid fixture expects the JetBrains Air fork v1 request');
        if (!existsSync(file(params.sessionId))) {
          send({ id, error: { code: -32602, message: 'Session not found', data: { sessionId: params.sessionId } } });
          continue;
        }
        const turns = read(params.sessionId);
        const cutoff = target ? turns.findIndex(turn => turn.replies.some(reply => reply.id === target.messageId)) : turns.length - 1;
        if (cutoff === -1) {
          send({ id, error: { code: -32602, message: 'Fork point message was not found in the session', data: { messageId: target.messageId } } });
          continue;
        }
        write(childId, turns.slice(0, cutoff + 1));
        result = { sessionId: childId, modes };
      } else if (method === 'session/load') {
        for (const { prompt, replies } of read(params.sessionId)) {
          update(params.sessionId, 'user_message_chunk', prompt);
          for (const reply of replies) update(params.sessionId, 'agent_message_chunk', reply.text, reply.id);
        }
        for (const update of ${JSON.stringify(toolUpdates)}) {
          send({ method: 'session/update', params: { sessionId: params.sessionId, update } });
        }
        result = { modes };
      } else if (method === 'session/set_mode') {
        result = {};
      } else {
        send({ id, error: { code: -32601, message: method } });
        continue;
      }
      send({ id, result });
    }
  ` });
  const agent = PluginAgentContributionV2Schema.parse(PLUGIN_MANIFEST.contributes.agents?.[0]);
  const plugin = { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version };
  return async (request: AgentSessionOpenRequest) => {
    const importedPrompts: string[] = [];
    const importedTools: ACPMessageData[] = [];
    const signal = new AbortController().signal;
    const factory = await createDroidAgentRuntime({ plugin, agent, signal });
    const services = createUnavailablePluginServices();
    const host = createAcpSessionRuntimeContextFixture({
      agent, pluginId: plugin.id, pluginVersion: plugin.version, sessionId: request.sessionId, directory: cwd, signal,
      services: { ...services, connectedAccounts: { ...services.connectedAccounts, async getBinding() { return null; } } },
      protocols: { acp: {
        open: (openRequest, options) => createPublicAcpSession(openRequest, options, {
          pluginId: plugin.id, agentId: agent.id, signal, isCurrent: () => true,
          systemTools: { resolve: async () => ({ toolId: 'droid-cli', launch: {
            kind: 'binary', executablePath: process.execPath, args: [script],
          } }) },
          interactions: host.context.session.services.interactions,
          media: host.context.session.services.media,
          models: host.context.session.services.models,
          modes: host.context.session.services.modes,
          ...(request.kind === 'resume' ? { resumeHistorySession: {
            fetchRecentTranscriptTextItemsForAcpImport: async () => [],
            enqueueUserTextMessageCommitted: async (text) => {
              importedPrompts.push(text);
              return { persisted: true, delivered: false };
            },
            enqueueAgentMessageCommitted: async (_provider, message) => {
              if (message.type === 'message') importedPrompts.push(message.message);
              else importedTools.push(message);
              return { persisted: true, delivered: false };
            },
            updateMetadata: async () => undefined,
          } } : {}),
        }),
        async openExecutionRunConversationV1() { throw new Error('Unexpected finite Run'); },
      } },
    });
    try {
      const runtime = await factory.sessions!.open(request, host.context);
      const events: AgentSessionRuntimeEvent[] = [];
      const subscription = runtime.watch(event => events.push(event));
      return { runtime, events, importedPrompts, importedTools, async dispose() {
        subscription.dispose();
        try { await runtime.dispose(); } finally { await host.dispose(); }
      } };
    } catch (error) {
      await host.dispose();
      throw error;
    }
  };
}

async function send(runtime: AgentSessionRuntime, events: AgentSessionRuntimeEvent[], turnId: string, text: string) {
  await runtime.send({ inputIds: [turnId], input: { text }, delivery: { kind: 'newTurn', turnId } });
  await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === turnId)).toBe(true);
}

it('forks exactly through a live Droid turn and reopens its continued transcript through ACP', async () => {
  await withTempDir('happier-droid-selected-fork-', async cwd => {
    const open = nativeDroidFixture(cwd, '1.33.0');
    const parent = await open({ kind: 'create', sessionId: 'parent', cwd });
    try {
      await send(parent.runtime, parent.events, 'first', 'keep first');
      await send(parent.runtime, parent.events, 'second', 'keep second');
      await send(parent.runtime, parent.events, 'third', 'exclude third');
      const selected = parent.events.find(event => event.kind === 'turn-rollback-boundary' && event.turnId === 'second');
      expect(parent.runtime.runtimeCapabilities?.sessionCapabilities.sessionFork).toMatchObject({
        conversation: 'supported', fromMessage: 'supported',
      });
      if (selected?.kind !== 'turn-rollback-boundary' || !selected.providerCheckpoint) {
        throw new Error('Droid did not publish the completed native turn checkpoint');
      }
      await expect(open({ kind: 'fork', sessionId: 'missing-child', cwd,
        source: { sessionId: 'parent', providerSessionId: parentId, cwd,
          target: { turnId: 'vanished', providerCheckpoint: { kind: 'droid_message_id', messageId: 'removed-message' } } } }))
        .rejects.toMatchObject({
          code: 'agent_session_fork_unavailable',
          data: { effectAttempted: false },
          diagnostic: { code: 'agent_session_fork_unavailable' },
        });
      expect(existsSync(join(cwd, childId + '.json'))).toBe(false);
      const child = await open({ kind: 'fork', sessionId: 'child', cwd,
        source: { sessionId: 'parent', providerSessionId: parentId, cwd,
          target: { turnId: 'second', providerCheckpoint: selected.providerCheckpoint } } });
      try {
        expect(child.runtime.getProviderSessionId()).toBe(childId);
      } finally { await child.dispose(); }
      const reopen = () => open({ kind: 'resume', sessionId: 'child', cwd, providerSessionId: childId });
      const forked = await reopen();
      const prefix = ['keep first', 'answering keep firstreply to keep first',
        'keep second', 'answering keep secondreply to keep second'];
      try {
        expect(forked.importedPrompts).toEqual(prefix);
        await send(forked.runtime, forked.events, 'continue', 'child continuation');
      } finally { await forked.dispose(); }
      const continued = await reopen();
      try {
        expect(continued.importedPrompts).toEqual([
          ...prefix, 'child continuation', 'answering child continuationreply to child continuation',
        ]);
      } finally { await continued.dispose(); }
    } finally { await parent.dispose(); }
  });
});

it('refuses a selected turn on an older ACP peer while keeping its negotiated latest fork', async () => {
  await withTempDir('happier-droid-legacy-fork-', async cwd => {
    const open = nativeDroidFixture(cwd, '1.32.0');
    const parent = await open({ kind: 'create', sessionId: 'parent', cwd });
    try {
      expect(parent.runtime.runtimeCapabilities?.sessionCapabilities.sessionFork).toMatchObject({
        conversation: 'supported', fromMessage: 'unsupported',
      });
      await send(parent.runtime, parent.events, 'only', 'latest only');
      const source = { sessionId: 'parent', providerSessionId: parentId, cwd };
      await expect(open({ kind: 'fork', sessionId: 'child', cwd, source: {
        ...source, target: { turnId: 'only', providerCheckpoint: {
          kind: 'droid_message_id', messageId: parentId + ':0:final',
        } },
      } })).rejects.toMatchObject({
        code: 'agent_session_fork_unavailable',
        data: { effectAttempted: false },
        diagnostic: { code: 'agent_session_fork_unavailable' },
      });
      expect(existsSync(join(cwd, childId + '.json'))).toBe(false);
      const child = await open({ kind: 'fork', sessionId: 'child', cwd, source });
      try { expect(child.runtime.getProviderSessionId()).toBe(childId); }
      finally { await child.dispose(); }
    } finally { await parent.dispose(); }
  });
});

it('stores initial and subsequent ACP tool results once when a Session resumes', async () => {
  const updateFrom = (recording: typeof droidApproval | typeof droidStop, status: string) => {
    for (const step of recording.steps) {
      for (const frame of step.frames) {
        if (!('params' in frame) || !frame.params || !('update' in frame.params)) continue;
        const update: SessionUpdate | undefined = frame.params.update;
        if (update?.status === status) return update;
      }
    }
    throw new Error(`Droid recording lacks a ${status} tool update`);
  };
  const call = updateFrom(droidApproval, 'pending');
  const completed = updateFrom(droidApproval, 'completed');
  const failure = updateFrom(droidStop, 'failed');
  const failedCall = updateFrom(droidStop, 'pending');
  // Combine recorded call and result fields to exercise the ACP initial-completion form.
  const completeOnCall = { ...completed, ...call, status: 'completed' };
  const toolUpdates = [
    { ...completeOnCall, toolCallId: 'immediate' },
    { ...call, toolCallId: 'normal' },
    { ...completed, toolCallId: 'normal' },
    { ...call, toolCallId: 'unfinished' },
    { ...failure, ...failedCall, toolCallId: 'failed', status: 'failed' },
    { ...completeOnCall, toolCallId: 'repeated' },
    { ...completed, toolCallId: 'repeated' },
    { ...completed, toolCallId: 'update-only', kind: 'execute', rawInput: call.rawInput },
  ];
  await withTempDir('happier-droid-tool-history-', async cwd => {
    const open = nativeDroidFixture(cwd, '1.33.0', toolUpdates);
    const parent = await open({ kind: 'create', sessionId: 'parent', cwd });
    await parent.dispose();
    const resumed = await open({ kind: 'resume', sessionId: 'parent', cwd, providerSessionId: parentId });
    try {
      const expectedCall = (callId: string, input: unknown = call.rawInput) =>
        expect.objectContaining({ type: 'tool-call', callId, input });
      const expectedResult = (callId: string, output: unknown = completed.rawOutput, isError = false) =>
        expect.objectContaining({ type: 'tool-result', callId, output, isError });
      expect(resumed.importedTools).toEqual([
        expectedCall('immediate'), expectedResult('immediate'),
        expectedCall('normal'), expectedResult('normal'),
        expectedCall('unfinished'),
        expectedCall('failed', failedCall.rawInput), expectedResult('failed', failure.rawOutput, true),
        expectedCall('repeated'), expectedResult('repeated'),
        expectedCall('update-only'), expectedResult('update-only'),
      ]);
    } finally { await resumed.dispose(); }
  });
});
