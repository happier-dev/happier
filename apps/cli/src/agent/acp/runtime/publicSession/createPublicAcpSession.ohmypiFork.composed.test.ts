import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import type { AgentSessionOpenRequest, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createOhMyPiAgentRuntime } from '../../../../../../../packages/plugins/ohmypi/src/agent/runtime/engine';
import { PLUGIN_MANIFEST } from '../../../../../../../packages/plugins/ohmypi/src/manifest';
import { createPublicAcpSession } from './createPublicAcpSession';

it.each([true, false])('keeps Oh My Pi’s negotiated fork capability and reopened child history (fork=%s)', async supportsFork => {
  await withTempDir('happier-ohmypi-fork-', async cwd => {
    // Only the external Agent process is substituted. Its store survives process
    // exit, so a new Session must load the child rather than replay the parent.
    const script = writeAcpTestAgentScript({ dir: cwd, fileName: 'ohmypi.mjs', source: String.raw`
      import { createInterface } from 'node:readline';
      import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      const store = join(${JSON.stringify(cwd)}, 'sessions.json');
      const requests = join(${JSON.stringify(cwd)}, 'requests.jsonl');
      const read = () => existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')) : {};
      const write = value => writeFileSync(store, JSON.stringify(value));
      const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
      let active;
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) continue;
        appendFileSync(requests, JSON.stringify({ method, sessionId: params?.sessionId }) + '\n');
        let result;
        const sessions = read();
        if (method === 'initialize') {
          result = { protocolVersion: 1, agentInfo: { name: 'oh-my-pi', version: '0.0.0-fixture' },
            agentCapabilities: { loadSession: true, promptCapabilities: { image: true },
              sessionCapabilities: ${supportsFork ? '{ fork: {}, list: {} }' : '{}'} } };
        } else if (method === 'session/new') {
          active = 'omp-parent'; sessions[active] = []; write(sessions);
          result = { sessionId: active };
        } else if (method === 'session/fork' && ${supportsFork} && sessions[params.sessionId]) {
          active = 'omp-child'; sessions[active] = [...sessions[params.sessionId]]; write(sessions);
          result = { sessionId: active };
        } else if (method === 'session/load' && sessions[params.sessionId]) {
          active = params.sessionId;
          result = {};
        } else if (method === 'session/list' && ${supportsFork}) {
          result = { sessions: Object.keys(sessions).map(sessionId => ({ sessionId, cwd: ${JSON.stringify(cwd)} })) };
        } else if (method === 'session/prompt' && params.sessionId === active) {
          sessions[active].push(params.prompt[0].text); write(sessions);
          send({ method: 'session/update', params: { sessionId: active, update: {
            sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: sessions[active].join(' | ') },
          } } });
          result = { stopReason: 'end_turn' };
        } else {
          send({ id, error: { code: -32601, message: 'Unsupported operation: ' + method } });
          continue;
        }
        send({ id, result });
      }
    ` });
    const agent = PluginAgentContributionV2Schema.parse(PLUGIN_MANIFEST.contributes.agents?.find(value => value.id === 'ohmypi'));
    const open = async (request: AgentSessionOpenRequest) => {
      const signal = new AbortController().signal;
      const unavailable = createUnavailablePluginServices();
      const opened: { native?: Awaited<ReturnType<typeof createPublicAcpSession>> } = {};
      const host = createAcpSessionRuntimeContextFixture({
        agent, pluginId: PLUGIN_MANIFEST.id, sessionId: request.sessionId, directory: cwd, signal,
        services: { ...unavailable, connectedAccounts: {
          ...unavailable.connectedAccounts,
          async getBinding() { return null; },
          watch(_purpose, listener) {
            queueMicrotask(() => { void listener({ kind: 'resync', authorityChanged: false }); });
            return { dispose() {} };
          },
        } },
        protocols: { acp: {
          open: async (prepared, options) => {
            opened.native = await createPublicAcpSession(prepared, options, {
              pluginId: PLUGIN_MANIFEST.id, agentId: agent.id, signal, isCurrent: () => true,
              systemTools: { resolve: async () => ({ toolId: 'ohmypi-cli', launch: {
                kind: 'binary', executablePath: process.execPath, args: [script],
              } }) },
              interactions: host.context.session.services.interactions,
              media: host.context.session.services.media,
              models: host.context.session.services.models,
              modes: host.context.session.services.modes,
            });
            return opened.native;
          },
          async openExecutionRunConversationV1() { throw new Error('Unexpected detached Run'); },
        } },
      });
      try {
        const factory = await createOhMyPiAgentRuntime({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
          agent: { id: agent.id }, signal });
        const runtime = await factory.sessions.open(request, host.context);
        const native = opened.native;
        if (!native) throw new Error('Oh My Pi did not open its ACP process');
        const events: AgentSessionRuntimeEvent[] = [];
        let onEvent: ((event: AgentSessionRuntimeEvent) => void) | undefined;
        const subscription = runtime.watch(event => { events.push(event); onEvent?.(event); });
        return {
          runtime,
          native,
          async send(turnId: string, text: string) {
            const terminal = Promise.withResolvers<void>();
            onEvent = event => {
              if (event.kind === 'runtime-ended') terminal.reject(new Error('Agent process ended before its turn'));
              if ((event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled') && event.turnId === turnId) {
                if (event.kind === 'turn-complete') terminal.resolve();
                else terminal.reject(new Error('Turn did not complete: ' + event.kind));
              }
            };
            try {
              await expect(runtime.send({ inputIds: [turnId], input: { text }, delivery: { kind: 'newTurn', turnId } }))
                .resolves.toMatchObject({ status: 'admitted' });
              await terminal.promise;
              return events.filter(event => event.kind === 'message-delta' && event.turnId === turnId)
                .map(event => event.kind === 'message-delta' ? event.text : '').join('');
            } finally { onEvent = undefined; }
          },
          async dispose() {
            subscription.dispose();
            try { await runtime.dispose(); } finally { await host.dispose(); }
          },
        };
      } catch (error) { await host.dispose(); throw error; }
    };
    const parent = await open({ kind: 'create', sessionId: 'parent', cwd });
    try {
      // The control proves this peer and real engine can complete a turn before
      // testing a refusal or the child's persisted state.
      expect(await parent.send('parent-first', 'retained parent')).toBe('retained parent');
      const source = { sessionId: 'parent', providerSessionId: 'omp-parent', cwd };
      expect(parent.runtime.runtimeCapabilities).toMatchObject({
        backend: { session: { media: { acceptsImageInput: { supported: true } } } },
        rollbackModes: [],
        sessionCapabilities: { sessionListing: supportsFork ? 'supported' : 'unsupported',
          sessionFork: { conversation: supportsFork ? 'supported' : 'unsupported', fromMessage: 'unsupported', protocol: 'acp' },
          sessionRollback: { conversation: 'unsupported' } },
      });
      if (!supportsFork) {
        await expect(open({ kind: 'fork', sessionId: 'child', cwd, source })).rejects.toMatchObject({
          code: 'agent_session_fork_unavailable', data: { effectAttempted: false },
        });
        const requests: { method: string }[] = readFileSync(join(cwd, 'requests.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        expect(requests.some(request => request.method === 'session/fork')).toBe(false);
        return;
      }
      await expect(parent.native.listSessions({ cwd })).resolves.toMatchObject({ sessions: [{ sessionId: 'omp-parent', cwd }] });
      const child = await open({ kind: 'fork', sessionId: 'child', cwd, source });
      try {
        expect(child.native.getProviderSessionId()).toBe('omp-child');
        expect(await child.send('child-first', 'first child')).toBe('retained parent | first child');
      } finally { await child.dispose(); }
      expect(await parent.send('parent-next', 'parent only')).toBe('retained parent | parent only');
      const reopen = () => open({ kind: 'resume', sessionId: 'child', providerSessionId: 'omp-child', cwd });
      const resumed = await reopen();
      try {
        expect(resumed.native.getProviderSessionId()).toBe('omp-child');
        expect(await resumed.send('child-next', 'after reopen')).toBe('retained parent | first child | after reopen');
      } finally { await resumed.dispose(); }
      const again = await reopen();
      try {
        expect(await again.send('child-again', 'second reopen')).toBe('retained parent | first child | after reopen | second reopen');
      } finally { await again.dispose(); }
      const requests: { method: string; sessionId?: string }[] = readFileSync(join(cwd, 'requests.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(requests.filter(request => request.method === 'session/new')).toHaveLength(1);
      expect(requests.filter(request => request.method === 'session/fork')).toEqual([{ method: 'session/fork', sessionId: 'omp-parent' }]);
      expect(requests.filter(request => request.method === 'session/load')).toEqual([
        { method: 'session/load', sessionId: 'omp-child' }, { method: 'session/load', sessionId: 'omp-child' },
      ]);
    } finally { await parent.dispose(); }
  });
});
