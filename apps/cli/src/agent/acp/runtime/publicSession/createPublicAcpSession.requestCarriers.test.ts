import { createFiniteAcpRunFixture } from '../../testkit/createFiniteAcpRunFixture';
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentAcpRuntimeOptions } from '@happier-dev/plugin-sdk/agents/runtime';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createPublicAcpSession, type PublicAcpComposerDependencies } from './createPublicAcpSession';

it.each([
  { scope: 'session', withSkills: false },
  { scope: 'session', withSkills: true },
  { scope: 'execution_run', withSkills: false },
] as const)('delivers MCP bindings and scopes transcript preparation for $scope (skills=$withSkills)', async ({ scope, withSkills }) => {
  await withTempDir('happier-acp-request-carriers-', async (dir) => {
    const capture = join(dir, 'new-session.json');
    const script = writeAcpTestAgentScript({ dir, fileName: 'agent.mjs', source: `
      import { createInterface } from 'node:readline';
      import { writeFileSync } from 'node:fs';
      const lines = createInterface({ input: process.stdin });
      for await (const line of lines) {
        const r = JSON.parse(line);
        if (r.id === undefined) continue;
        let result = {};
        if (r.method === 'initialize') result = { protocolVersion: 1, agentCapabilities: {} };
        if (r.method === 'session/new') {
          writeFileSync(process.env.CAPTURE, JSON.stringify(r.params));
          result = { sessionId: 'native-session' };
        }
        if (r.method === 'session/prompt') result = { stopReason: 'end_turn' };
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: r.id, result }) + '\\n');
      }
    ` });
    const dependencies: PublicAcpComposerDependencies = {
      pluginId: 'fixture', agentId: 'fixture', signal: new AbortController().signal, isCurrent: () => true,
      systemTools: { resolve: async () => ({ toolId: 'fixture', launch: {
        kind: 'binary', executablePath: process.execPath, args: [script], env: { CAPTURE: capture },
      } }) },
      interactions: { async request() { throw new Error('Unexpected interaction'); } },
      media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    };
    const transcriptSource = { kind: 'grokHome', agentHostHome: dir } as const;
    const options: AgentAcpRuntimeOptions = {
      transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'fixture' } },
      definition: { mcp: { policy: 'pass_through' } },
      prepareExternalTranscriptSource({ environment }) {
        if (environment.FIXTURE_RETAIN_TRANSCRIPT !== '1') throw new Error('This launch has no retained transcript');
        return () => transcriptSource;
      },
    };
    const mcpServers = { guide: { command: 'guide-mcp', args: ['serve'], env: { GUIDE: 'yes' } } };
    const skills = { pluginRoot: join(dir, 'skill-plugin'), skillsRoot: join(dir, 'skill-plugin', 'skills'),
      items: [{ skillId: 'review', name: 'review', digest: 'sha256:review', directory: join(dir, 'skill-plugin', 'skills', 'review') }], nativeDisables: [] };
    const session = scope === 'session'
      ? await createPublicAcpSession({ kind: 'create', sessionId: 'session', cwd: dir, mcpServers,
        launchEnvironment: { values: { FIXTURE_RETAIN_TRANSCRIPT: '1' }, unset: [] },
        ...(withSkills ? { skills } : {}) }, options, dependencies) : null;
    const runtime = session ?? await createFiniteAcpRunFixture({ kind: 'create', runId: 'run', cwd: dir, mcpServers,
          launchEnvironment: { values: {}, unset: ['FIXTURE_RETAIN_TRANSCRIPT'] },
          profile: { pluginId: 'fixture', localId: 'default' }, input: { text: 'Use guide' } }, options, dependencies);
    try {
      expect(JSON.parse(readFileSync(capture, 'utf8'))).toMatchObject({
        mcpServers: [{ name: 'guide', command: 'guide-mcp', args: ['serve'], env: [{ name: 'GUIDE', value: 'yes' }] }],
      });
      if (session) {
        expect(session.describeExternalTranscriptSource?.({ providerSessionId: 'native-session', nativeSessionLogPath: null }))
          .toEqual(transcriptSource);
        if (withSkills) {
          expect(session.skillsDelivered).toBe(false);
          expect(await session.refreshSkills?.({ skills })).toEqual({ kind: 'restart_required', reason: 'launch_path_unsupported' });
        } else {
          expect(session.skillsDelivered).toBeUndefined();
          expect(session.refreshSkills).toBeUndefined();
        }
      }
    } finally {
      await runtime.dispose();
    }
  });
});
