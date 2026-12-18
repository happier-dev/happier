import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import type { AgentSessionOpenRequest, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createPluginInvocationSecretRedactor } from '@/plugins/runtime/invocation/services/logger';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createKiloAgentRuntime } from '../../../../../../../packages/plugins/kilo/src/agent/runtime/factory';
import { KILO_PLUGIN } from '../../../../../../../packages/plugins/kilo/src/manifest';
import { createPublicAcpSession } from './createPublicAcpSession';

const parentId = 'ses_kilo_parent';
const childId = 'ses_kilo_child';
const config = {
  mode: { value: null, updatedAtMs: 0 },
  model: { value: null, updatedAtMs: 0 },
  permissionIntent: { value: 'default' as const, updatedAtMs: 0 },
  options: {},
};

function writeKiloForkFixture(cwd: string): string {
  return writeAcpTestAgentScript({ dir: cwd, fileName: 'kilo-fork.mjs', source: String.raw`
    import { createInterface } from 'node:readline';
    import { createServer } from 'node:http';
    import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const cwd = ${JSON.stringify(cwd)};
    const parentId = ${JSON.stringify(parentId)};
    const childId = ${JSON.stringify(childId)};
    const store = process.env.KILO_DB || join(cwd, 'unselected-store');
    mkdirSync(store, { recursive: true });
    const file = sessionId => join(store, sessionId + '.json');
    const read = sessionId => JSON.parse(readFileSync(file(sessionId), 'utf8'));
    const write = (sessionId, records) => writeFileSync(file(sessionId), JSON.stringify(records));
    function record(sessionID, role, number, text, parentID) {
      return {
        info: { id: 'msg_' + sessionID + '_' + number, role, sessionID, time: { created: number },
          ...(parentID ? { parentID } : {}) },
        parts: [{ type: 'text', text }],
      };
    }
    const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    const update = (sessionId, value) => send({
      method: 'session/update', params: { sessionId, update: {
        sessionUpdate: value.info.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk',
        messageId: value.info.id, content: value.parts[0],
      } },
    });
    let active;
    if (process.argv[2] === 'serve') {
      const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
      createServer(async (req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        const json = (body, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        const authorization = 'Basic ' + Buffer.from(process.env.KILO_SERVER_USERNAME + ':' + process.env.KILO_SERVER_PASSWORD).toString('base64');
        if (!process.env.KILO_SERVER_PASSWORD || req.headers.authorization !== authorization) return json({}, 401);
        if (url.pathname === '/global/health') return json({ healthy: true, version: '7.8.40' });
        const [, root, source, resource, messageId] = url.pathname.split('/').map(decodeURIComponent);
        if (root !== 'session' || !existsSync(file(source))) return json({ name: 'NotFoundError' }, 404);
        const records = read(source);
        if (resource === 'message') {
          if (!messageId) return json(records);
          const found = records.find(message => message.info.id === messageId);
          return found ? json(found) : json({ name: 'NotFoundError' }, 404);
        }
        if (source !== parentId || resource !== 'fork' || req.method !== 'POST') return json({}, 400);
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const { messageID } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const exclusive = records.findIndex(message => message.info.id === messageID);
        // Current Kilo falls back to copying all messages even when the supplied ID is unknown.
        const prefix = exclusive === -1 ? records : records.slice(0, exclusive);
        writeFileSync(join(cwd, 'native-fork-request.json'), JSON.stringify({ messageID, directory: url.searchParams.get('directory') }));
        let copiedUserId;
        write(childId, prefix.map(message => {
          const clone = record(childId, message.info.role, message.info.time.created, message.parts[0].text, copiedUserId);
          if (message.info.role === 'user') copiedUserId = clone.info.id;
          return clone;
        }));
        return json({ id: childId });
      }).listen(port, '127.0.0.1');
    } else {
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) continue;
        let result;
        if (method === 'initialize') {
          result = { protocolVersion: 1, agentInfo: { name: 'Kilo', version: '7.8.40' },
            agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {} } } };
        } else if (method === 'session/new') {
          active = parentId;
          write(parentId, []);
          result = { sessionId: parentId };
        } else if (method === 'session/prompt' && params.sessionId === active) {
          const records = read(active);
          const prompt = params.prompt[0].text;
          const user = record(active, 'user', records.length + 1, prompt);
          const answer = record(active, 'assistant', records.length + 2, 'reply to ' + prompt, user.info.id);
          write(active, [...records, user, answer]);
          update(active, answer);
          result = { stopReason: 'end_turn' };
        } else if (method === 'session/load') {
          active = params.sessionId;
          for (const message of read(active)) update(active, message);
          result = {};
        } else if (method === 'session/fork' && params.sessionId === parentId) {
          active = childId;
          write(active, read(parentId));
          result = { sessionId: active };
        } else {
          send({ id, error: { code: -32601, message: method } });
          continue;
        }
        send({ id, result });
      }
    }
  ` });
}

it.each([
  { selection: 'earlier turn', exactTurn: 'second', expectedCutoff: 'msg_ses_kilo_parent_5' },
  { selection: 'selected tip', exactTurn: 'third', expectedCutoff: undefined },
  { selection: 'Latest', exactTurn: null, expectedCutoff: undefined },
] as const)('opens Kilo’s $selection fork and continues the same reopened ACP child', async ({
  exactTurn, expectedCutoff,
}) => {
  await withTempDir('happier-kilo-selected-fork-', async cwd => {
    const script = writeKiloForkFixture(cwd);
    const selectedStore = join(cwd, 'selected-store');
    const unselectedStore = join(cwd, 'unselected-store');
    mkdirSync(unselectedStore);
    writeFileSync(join(unselectedStore, parentId + '.json'), '[]');
    const plugin = KILO_PLUGIN.manifest;
    const agent = PluginAgentContributionV2Schema.parse(plugin.contributes.agents?.find(value => value.id === 'kilo'));
    const unavailable = createUnavailablePluginServices();
    const redactor = createPluginInvocationSecretRedactor();
    const owner = createManagedServicesOwner({
      processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
      dependencies: unavailable.managedServices.dependencies,
      resolveScope: scope => scope,
      registerRawForRedaction: (scope, value) => redactor.registerRaw({ ...scope, correlationId: scope.operationId ?? 'kilo-fork-fixture' }, value),
    });
    const open = async (request: AgentSessionOpenRequest) => {
      const signal = new AbortController().signal;
      const exec = createStablePluginExecService({
        signal, isOccurrenceCurrent: () => true,
        inheritedEnvironment: { KILO_DB: unselectedStore },
        resolveExecutable: async () => ({ command: process.execPath, args: [script] }),
        resolveManagedExecutable: async () => ({ command: process.execPath, args: [script] }),
        resolvePath: async () => cwd,
      });
      const managedServices = owner.bindScope({ occurrenceId: 'kilo-fork-fixture', pluginId: plugin.id,
        contributionQualifiedId: plugin.id + '/agents/kilo', operationId: request.sessionId,
        sessionId: request.sessionId, signal, isOccurrenceCurrent: () => true,
      }, exec);
      const factory = await createKiloAgentRuntime({ plugin, agent, signal });
      if (!factory.sessions) throw new Error('Kilo Sessions unavailable');
      const imported: string[] = [];
      const host = createAcpSessionRuntimeContextFixture({
        agent, pluginId: plugin.id, pluginVersion: plugin.version, sessionId: request.sessionId, directory: cwd, signal,
        services: { ...unavailable, exec, managedServices },
        protocols: { acp: {
          open: (openRequest, options) => runInHostedSessionScope({ environment: { KILO_DB: selectedStore } },
            () => createPublicAcpSession(openRequest, options, {
            pluginId: plugin.id, agentId: agent.id, signal, isCurrent: () => true, exec,
            systemTools: { resolve: async () => ({ toolId: 'kilo-cli', launch: {
              kind: 'binary', executablePath: process.execPath, args: [script],
            } }) },
            interactions: host.context.session.services.interactions,
            media: host.context.session.services.media,
            models: host.context.session.services.models,
            modes: host.context.session.services.modes,
            ...(request.kind === 'resume' ? { resumeHistorySession: {
              fetchRecentTranscriptTextItemsForAcpImport: async () => [],
              enqueueUserTextMessageCommitted: async (text) => {
                imported.push(text);
                return { persisted: true, delivered: false };
              },
              enqueueAgentMessageCommitted: async (_provider, message) => {
                if (message.type !== 'message') throw new Error('Expected assistant text in the reopened transcript');
                imported.push(message.message);
                return { persisted: true, delivered: false };
              },
              updateMetadata: async () => undefined,
            } } : {}),
          })),
          async openExecutionRunConversationV1() { throw new Error('Unexpected finite Run'); },
        } },
      });
      try {
        const runtime = await factory.sessions.open({ ...request, configuration: config }, host.context);
        const events: AgentSessionRuntimeEvent[] = [];
        let onTurnEvent: ((event: AgentSessionRuntimeEvent) => void) | undefined;
        const watch = runtime.watch(event => {
          events.push(event);
          onTurnEvent?.(event);
        });
        return {
          runtime, events, imported,
          async send(turnId: string, text: string) {
            const terminal = Promise.withResolvers<AgentSessionRuntimeEvent>();
            onTurnEvent = event => {
              if (event.kind === 'runtime-ended' || (
                (event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled')
                && event.turnId === turnId
              )) terminal.resolve(event);
            };
            try {
              const result = await runtime.send({ inputIds: [turnId], input: { text }, delivery: { kind: 'newTurn', turnId } });
              expect(result).toMatchObject({ status: 'admitted' });
              expect(await terminal.promise).toMatchObject({ kind: 'turn-complete', turnId });
            } finally {
              onTurnEvent = undefined;
            }
          },
          async dispose() {
            watch.dispose();
            try { await runtime.dispose(); } finally { await host.dispose(); }
          },
        };
      } catch (error) {
        await host.dispose();
        throw error;
      }
    };
    try {
      const parent = await open({ kind: 'create', sessionId: 'parent', cwd });
      try {
        await parent.send('first', 'keep first');
        await parent.send('second', 'keep second');
        await parent.send('third', 'exclude third');
        expect(parent.runtime.runtimeCapabilities?.sessionCapabilities.sessionFork).toMatchObject({
          conversation: 'supported', ...(exactTurn ? { fromMessage: 'supported' } : {}),
        });
        const source = { sessionId: 'parent', providerSessionId: parentId, cwd };
        const selected = parent.events.find(event => event.kind === 'turn-rollback-boundary' && event.turnId === exactTurn);
        const forkRequest = join(cwd, 'native-fork-request.json');
        if (exactTurn === 'second') {
          await expect(open({ kind: 'fork', sessionId: 'child', cwd, source: { ...source, target: {
            turnId: 'vanished', providerCheckpoint: { kind: 'kilo_message_id', messageId: 'msg_missing' },
          } } })).rejects.toMatchObject({
            code: 'agent_session_fork_unavailable', data: { effectAttempted: false },
            diagnostic: { code: 'agent_session_fork_unavailable' },
          });
          await expect(open({ kind: 'fork', sessionId: 'child', cwd, source: {
            ...source, providerSessionId: 'ses_missing', target: {
              turnId: 'second', providerCheckpoint: { kind: 'kilo_message_id', messageId: 'msg_ses_kilo_parent_4' },
            },
          } })).rejects.toMatchObject({
            code: 'agent_session_fork_unavailable', data: { effectAttempted: false },
          });
          expect(existsSync(forkRequest)).toBe(false);
        }
        const checkpoint = selected?.kind === 'turn-rollback-boundary' ? selected.providerCheckpoint : undefined;
        if (exactTurn && checkpoint === undefined) throw new Error('Kilo did not publish the completed native turn checkpoint');
        const childOpen = open({ kind: 'fork', sessionId: 'child', cwd, source: {
          ...source, ...(exactTurn && checkpoint !== undefined ? { target: { turnId: exactTurn, providerCheckpoint: checkpoint } } : {}),
        } });
        await expect(childOpen).resolves.toHaveProperty('runtime');
        const child = await childOpen;
        try {
          expect(child.runtime.getProviderSessionId()).toBe(childId);
          expect(existsSync(join(selectedStore, childId + '.json'))).toBe(true);
          expect(existsSync(join(unselectedStore, childId + '.json'))).toBe(false);
          if (exactTurn) {
            expect(JSON.parse(readFileSync(forkRequest, 'utf8'))).toEqual({
              directory: cwd, ...(expectedCutoff ? { messageID: expectedCutoff } : {}),
            });
          } else {
            expect(existsSync(forkRequest)).toBe(false);
          }
        } finally { await child.dispose(); }
        const reopen = () => open({ kind: 'resume', sessionId: 'child', providerSessionId: childId, cwd });
        const prefix = ['keep first', 'reply to keep first', 'keep second', 'reply to keep second',
          ...(exactTurn === 'second' ? [] : ['exclude third', 'reply to exclude third'])];
        const forked = await reopen();
        try {
          expect(forked.imported).toEqual(prefix);
          await forked.send('continue', 'child continuation');
        } finally { await forked.dispose(); }
        const continued = await reopen();
        try { expect(continued.imported).toEqual([...prefix, 'child continuation', 'reply to child continuation']); }
        finally { await continued.dispose(); }
      } finally { await parent.dispose(); }
    } finally { await owner.dispose(); }
  });
});
