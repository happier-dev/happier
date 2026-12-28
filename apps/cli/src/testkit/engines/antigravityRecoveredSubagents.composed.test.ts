import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { expect, it } from 'vitest';
import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { createAntigravityAgentRuntime } from '../../../../../packages/plugins/antigravity/src/agent/runtime/factory';
import { PLUGIN_MANIFEST } from '../../../../../packages/plugins/antigravity/src/manifest';
import { createPublicAcpSession, type PublicAcpSessionRuntime } from '@/agent/acp/runtime/publicSession/createPublicAcpSession';
import { TestInteractions } from '@/agent/acp/testkit/interactionsFixture';
import { writeProviderTurnAgent } from '@/agent/acp/testkit/providerTurnAgent';
import { withTempDir } from '@/testkit/fs/tempDir';

it('restores a recorded Antigravity subagent on the first foreground turn without claiming idle output', async () => {
  await withTempDir('recovered-antigravity-subagent-', async cwd => {
    const profile = join(cwd, 'profile');
    const parentId = 'owned';
    const childId = 'c3424f60-c173-4a2b-9011-5df2e911e44f';
    const callId = 'recorded-launch';
    const writeRecord = async (conversationId: string, dir: string, name: string, record: object) => {
      const file = join(profile, 'antigravity-cli', 'brain', conversationId, '.system_generated', dir, name);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(record));
    };
    await writeRecord(parentId, 'subagents', `${childId}.json`, {
      conversationId: childId,
      state: 'SUBAGENT_STATE_ALIVE',
      subagentDescriptor: { role: 'Runner', typeName: 'self' },
    });
    await writeRecord(childId, 'messages', 'launch.json', {
      id: 'launch', sender: parentId, recipient: childId, content: 'Task.',
      timestamp: new Date(Date.now() - 60_000).toISOString(),
      sourceMetadata: { conversationId: parentId, tool: { conversationId: parentId,
        toolCall: { id: callId, name: 'invoke_subagent', argumentsJson: '{"Role":"Runner"}' },
      } },
    });

    const signal = new AbortController().signal;
    const script = writeProviderTurnAgent(cwd);
    let publicSession: PublicAcpSessionRuntime | undefined;
    const context = {
      services: { exec: {}, logger: { warn() {} } },
      session: { services: { transcripts: {} } },
      protocols: { acp: { open: async (...[request, options]: Parameters<typeof createPublicAcpSession>) => {
        publicSession = await createPublicAcpSession(request, options, {
          pluginId: PLUGIN_MANIFEST.id, agentId: 'antigravity', signal, isCurrent: () => true,
          systemTools: { resolve: async () => ({ toolId: 'antigravity-cli', launch: {
            kind: 'binary', executablePath: process.execPath, args: [script],
          } }) },
          interactions: new TestInteractions(async () => { throw new Error('Unexpected interaction'); }),
          media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
          models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
        });
        return publicSession;
      } } },
    } as unknown as AgentSessionRuntimeContext;
    const runtime = createAntigravityAgentRuntime({ plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
      agent: { id: 'antigravity' }, signal });
    const session = await runtime.sessions!.open({
      kind: 'resume', sessionId: 'recovered-foreground', providerSessionId: parentId, cwd,
      launchEnvironment: { values: { GEMINI_HOME: profile }, unset: [] },
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    const subscription = session.watch(event => { events.push(event); });
    try {
      if (!publicSession) throw new Error('Missing ACP session');
      await publicSession.requestExtension('test/status', {});
      await publicSession.requestExtension('test/late', {});
      await publicSession.drainPendingPublications();
      expect(events).not.toContainEqual(expect.objectContaining({ kind: 'turn-start' }));

      await session.send({ inputIds: ['first-input'], input: { text: 'HOLD_TURN' },
        delivery: { kind: 'newTurn', turnId: 'first' } });
      await expect.poll(() => events.filter(event => event.kind === 'message-delta')).toEqual([
        expect.objectContaining({ turnId: 'first', text: 'FOREGROUND' }),
      ]);
      await expect.poll(() => events.find(event => event.kind === 'tool-call' && event.toolCallId === callId))
        .toMatchObject({ turnId: 'first' });

      await publicSession.requestExtension('test/end-turn', {});
      await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === 'first')).toBe(true);
      await publicSession.requestExtension('test/late', {});
      await publicSession.drainPendingPublications();
      expect(events).not.toContainEqual(expect.objectContaining({ kind: 'provider-continuation-registered', continuationId: callId }));
      expect(events).not.toContainEqual(expect.objectContaining({ kind: 'turn-start', startedBy: 'provider' }));
      expect(events).not.toContainEqual(expect.objectContaining({ kind: 'tool-result', toolCallId: callId }));

      await writeRecord(parentId, 'messages', 'report.json', { sender: childId, content: 'Done.', timestamp: new Date().toISOString() });
      await publicSession.requestExtension('test/update', { update: { sessionUpdate: 'usage_update', used: 10, size: 100 } });
      await publicSession.drainPendingPublications();
      expect(events).not.toContainEqual(expect.objectContaining({ kind: 'turn-start', startedBy: 'provider' }));

      await session.send({ inputIds: ['second-input'], input: { text: 'Next prompt' },
        delivery: { kind: 'newTurn', turnId: 'second' } });
      await expect.poll(() => events.some(event => event.kind === 'turn-complete' && event.turnId === 'second')).toBe(true);
      expect(events.filter(event => event.kind === 'tool-result' && event.toolCallId === callId)).toEqual([
        expect.objectContaining({ output: expect.objectContaining({ content: 'Done.' }) }),
      ]);
      expect(events.filter(event => event.kind === 'message-delta')).toEqual([
        expect.objectContaining({ turnId: 'first', text: 'FOREGROUND' }),
        expect.objectContaining({ turnId: 'second', text: 'FOREGROUND' }),
      ]);
    } finally {
      subscription.dispose();
      await session.dispose();
    }
  });
});
