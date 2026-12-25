import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import type { AgentAcpRuntimeOptions, AgentSessionOpenRequest, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';

import { createPublicAcpExecutionRunConversation, createPublicAcpSession, type PublicAcpComposerDependencies } from '../../../../../../apps/cli/src/agent/acp/runtime/publicSession/createPublicAcpSession';
import { createNativeAgentSessionPublications } from '../../../../../../apps/cli/src/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { writeAcpTestAgentScript } from '../../../../../../apps/cli/src/agent/acp/testkit/subprocessHarness';
import { createAcpSessionRuntimeContextFixture } from '../../../../../../apps/cli/src/agent/acp/testkit/runtimeContextFixture';
import { withTempDir } from '../../../../../../apps/cli/src/testkit/fs/tempDir';

import { createFxAgentRuntime } from '../runtime/factory.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';

// Read from FX 0.0.21: `fx acp --permission-mode` holds for that process and saves nothing,
// while a `session/set_mode` call replaces the default the person keeps in FX.
const CASES = [
    [null, 'auto'],
    ['default', 'auto'],
    ['read-only', 'ask'],
    ['plan', 'ask'],
    ['safe-yolo', 'auto'],
    ['yolo', 'auto'],
] as const;

/** What an FX before 0.0.17 answers, whose `acp` doesn't know the option yet. */
const OLD_FX = "process.stderr.write('fx: unknown option --permission-mode\\n'); process.exit(2);";

describe('FX permission presets through host ACP configuration', () => {
  it.each([...CASES.flatMap(row => [['create', ...row] as const, ['resume', ...row] as const]), ['create', 'read-only', null] as const])(
    '%s: starts FX for %s in %s and saves nothing there', async (kind, permissionIntent, expectedMode) => {
    await withTempDir('happier-fx-permission-', async dir => {
      const startsPath = join(dir, 'starts.json');
      const scriptPath = writeAcpTestAgentScript({ dir, fileName: 'fx-permission-agent.mjs', source: expectedMode === null ? OLD_FX : `
        import { writeFileSync } from 'node:fs';
        const seen = { args: process.argv.slice(2), saved: [] };
        const save = () => writeFileSync(process.env.FX_TEST_STARTS, JSON.stringify(seen));
        save();
        let buffer = '';
        const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
        process.stdin.on('data', chunk => {
          buffer += chunk.toString();
          const lines = buffer.split('\\n'); buffer = lines.pop() || '';
          for (const line of lines) {
            if (!line.trim()) continue;
            const request = JSON.parse(line);
            if (request.method === 'initialize') reply(request.id, { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] });
            else if (request.method === 'session/new' || request.method === 'session/load') reply(request.id, { sessionId: 'native-fx',
              modes: { currentModeId: 'auto', availableModes: ['auto', 'ask', 'full-access'].map(id => ({ id, name: id })) } });
            else if (request.method === 'session/set_mode') {
              seen.saved.push(request.params.modeId); save();
              reply(request.id, null);
            } else if (request.id !== undefined) reply(request.id, {});
          }
        });
      ` });
      const signal = new AbortController().signal;
      const publications = createNativeAgentSessionPublications({
        agentId: 'fx', session: null, signal, isCurrent: () => true, supportsInFlightSteer: false,
      });
      const dependencies = {
        pluginId: 'happier.agent.fx', agentId: 'fx', signal, isCurrent: () => true,
        modes: publications.services.modes, models: publications.services.models,
        interactions: { async request() { throw new Error('Unexpected host approval'); } },
        media: { async registerSourceRoot() { throw new Error('Unexpected media registration'); } },
        systemTools: { async resolve() { return { toolId: 'fx-cli', launch: {
          kind: 'binary', executablePath: process.execPath, args: [scriptPath], env: { FX_TEST_STARTS: startsPath },
        } }; } },
      } satisfies PublicAcpComposerDependencies;
      const factory = await createFxAgentRuntime({
        plugin: { id: 'happier.agent.fx', version: '0.0.0' }, agent: { id: 'fx' }, signal,
      });
      if (!factory.sessions) throw new Error('Expected the FX Session factory');
      const contextFixture = createAcpSessionRuntimeContextFixture({
        agent: PluginAgentContributionV2Schema.parse(PLUGIN_MANIFEST.contributes.agents[0]),
        pluginId: 'happier.agent.fx', sessionId: 'host-fx', directory: dir, signal, publications,
        protocols: { acp: {
          open: (request: AgentSessionOpenRequest, options: AgentAcpRuntimeOptions) => (
            createPublicAcpSession(request, options, dependencies)
          ),
          openExecutionRunConversationV1: (request: Parameters<typeof createPublicAcpExecutionRunConversation>[0], options: AgentAcpRuntimeOptions) => (
            createPublicAcpExecutionRunConversation(request, options, dependencies)
          ),
        } },
      });
      const opening = Promise.resolve(factory.sessions.open({ ...(kind === 'resume' ? { kind, providerSessionId: 'native-fx' } : { kind }), sessionId: 'host-fx', cwd: dir,
        configuration: {
          mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
          permissionIntent: { value: permissionIntent, updatedAtMs: 1 }, options: {},
        },
      }, contextFixture.context));
      try {
        if (expectedMode === null) {
          const failure = await opening.then(() => null, (error: unknown) => error);
          expect(failure).toMatchObject({ failureCause: { providerErrorMessage: expect.stringContaining('unknown option --permission-mode') } });
          return;
        }
        const session = await opening;
        try {
          expect(JSON.parse(readFileSync(startsPath, 'utf8'))).toEqual({ args: ['acp', '--permission-mode', expectedMode], saved: [] });
        } finally { await session.dispose(); }
      } finally { await contextFixture.dispose(); }
    });
  });

  it.each([
    [['Read'], 'default', null],
    [['Read', 'WebFetch'], 'default', 'ask'],
    [['Read', 'WebFetch'], 'safe-yolo', null],
    [[], 'safe-yolo', 'auto'],
  ] as const)('opens under %s with %s in %s, or refuses the list', async (allowedTools, permissionIntent, expectedMode) => {
    const signal = new AbortController().signal;
    const factory = await createFxAgentRuntime({
      plugin: { id: 'happier.agent.fx', version: '0.0.0' }, agent: { id: 'fx' }, signal,
    });
    const opened = { send: async () => ({ status: 'admitted' }), watch: () => ({ dispose() {} }), dispose: async () => {} };
    // Only the host's ACP port is replaced; the refusal is decided before it.
    const context = { signal, protocols: { acp: { open: async (_request: AgentSessionOpenRequest, options: AgentAcpRuntimeOptions) => {
      expect(options.transport).toMatchObject({ args: ['acp', '--permission-mode', expectedMode] });
      return opened;
    } } } } as unknown as AgentSessionRuntimeContext;
    const opening = Promise.resolve(factory.sessions!.open({ kind: 'create', sessionId: 'host-fx', cwd: '/workspace',
      configuration: {
        mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
        permissionIntent: { value: permissionIntent, updatedAtMs: 1 }, options: {}, allowedTools: [...allowedTools], unlistedTools: 'deny',
      },
    }, context));
    if (expectedMode === null) await expect(opening).rejects.toMatchObject({ code: 'agent_tool_list_unsupported' });
    else await (await opening).dispose();
  });
});
