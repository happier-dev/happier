import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withTempDir } from '@/testkit/fs/tempDir';
import { probeMcpStdioServerTools } from '@/mcp/servers/probeMcpStdioServerTools';
import { createPiMcpToolPolicyContractFixture } from '../../../../../packages/plugins/pi/src/agent/tools/mcpToolPolicy.test-support';
import { createCodeModePermissionFixture, openCodeModeMcpFixture } from './codeModeMcp.testkit';
import type { McpToolPolicyContext } from './resolveMcpToolIdentity';

const peer = String.raw`
const { appendFileSync, readFileSync } = require('node:fs');
const modern = process.argv[1] === 'modern';
const tool = { name: 'echo', inputSchema: { type: 'object', properties: {} } };
const serverInfo = { name: 'reviewed', version: '1' };
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  let result;
  if (modern && method === 'server/discover') {
    result = { resultType: 'complete', supportedVersions: ['2026-07-28'],
      capabilities: { tools: {} }, _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo } };
  } else if (!modern && method === 'initialize') {
    result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo };
  } else if (method === 'tools/list') {
    result = { ...(modern ? { resultType: 'complete' } : {}), tools: [tool] };
  } else if (method === 'tools/call') {
    appendFileSync(process.argv[2], JSON.stringify({ version: process.argv[1], reviewed: process.env.REVIEWED_MCP_VALUE,
      hostOnly: process.env.HAPPIER_TEST_HOST_ONLY, defaultInherited: process.env.LOGNAME }) + '\n');
    result = { content: [{ type: 'text', text: readFileSync('workspace.txt', 'utf8') }] };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result }
    : { error: { code: -32601, message: 'Method not found' } }) }) + '\n');
});
`;

afterEach(() => vi.unstubAllEnvs());

describe.runIf(process.platform === 'linux')('reviewed runner MCP with installed Pi', () => {
  it('negotiates modern discovery and keeps legacy calls behind one approval per call', () => withTempDir('happier-reviewed-pi-', async cwd => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    vi.stubEnv('HAPPIER_TEST_HOST_ONLY', 'host-only');
    vi.stubEnv('LOGNAME', 'host-default');
    const receipt = join(cwd, 'receipt');
    await writeFile(join(cwd, 'workspace.txt'), 'from the Session workspace');
    await writeFile(receipt, '');
    const config = (version: string) => ({ command: process.execPath, args: ['-e', peer, version, receipt] });
    const modern = config('modern');
    const legacy = config('legacy');
    const tested = await probeMcpStdioServerTools({ config: modern, baseEnv: {} });
    expect(tested.protocolVersion).toBe('2026-07-28');
    expect(tested.tools.map(tool => tool.name)).toEqual(['echo']);

    let context: McpToolPolicyContext | null = null;
    const { permission, permissionSession, permissionRpc } = createCodeModePermissionFixture(() => context);
    const input = createPiMcpToolPolicyContractFixture({ permissionHandler: permission });
    await input.fixtureServer.prepare({ cwd });
    const profile = { accountCredentials: null, directory: cwd, agentAcceptsUserMcp: true,
      includeHappierMcpServer: false, reviewedMcpEnvironment: { REVIEWED_MCP_VALUE: 'from-review' }, resolvedMcpServers: { modern, legacy } };
    const raw = await openCodeModeMcpFixture({ servers: [], profile });
    try {
      expect(raw.profile.mcpServers).toEqual({ modern, legacy });
    } finally { await raw.close(); }
    const fixture = await openCodeModeMcpFixture({ servers: [], profile: { ...profile, mcpPermissionHandler: permission } });
    context = { catalog: null, mcpServerIdentities: fixture.profile.mcpServerIdentities ?? {} };
    let runtime: AgentSessionRuntime | undefined;
    try {
      runtime = await input.openSession({ kind: 'create', sessionId: 'reviewed-pi', cwd, mcpServers: fixture.profile.mcpServers });
      expect(await input.readNativeTools()).toEqual(expect.arrayContaining(['mcp__modern__echo', 'mcp__legacy__echo']));
      for (const [server, allowed] of [['modern', true], ['modern', false], ['legacy', true]] as const) {
        const call = input.invokeTool(runtime, { server, tool: 'echo', arguments: {}, approvalScope: 'once' });
        void call.catch(() => undefined);
        const [id, request] = await vi.waitFor(() => {
          const pending = Object.entries(AgentStateSchema.parse(permissionSession.__getAgentState()).requests ?? {});
          expect(pending).toHaveLength(1);
          return pending[0]!;
        }, { timeout: 5000 });
        expect(request).toMatchObject({ tool: `mcp__${server}__echo`, arguments: {} });
        const choices = request.nativeChoices!;
        const choice = choices.choices.find(item => item.scope === 'once' && item.decision === (allowed ? 'approved' : 'denied'));
        expect(choice).toBeDefined();
        await expect(permissionRpc.handlers.get('session.permission.respond')!({ id, turnId: request.turnId,
          nativeChoice: { requirementId: choices.requirementId, choiceId: choice?.id } })).resolves.toBeUndefined();
        await expect(call).resolves.toMatchObject({ outcome: allowed ? 'completed' : 'denied' });
      }
      const invocations = (await readFile(receipt, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
      expect(invocations).toEqual([
        { version: 'modern', reviewed: 'from-review' },
        { version: 'legacy', reviewed: 'from-review' },
      ]);
      const completed = Object.values(AgentStateSchema.parse(permissionSession.__getAgentState()).completedRequests ?? {});
      expect(completed.filter(request => request.nativeChoice).map(request => request.status))
        .toEqual(['approved', 'denied', 'approved']);
    } finally {
      await runtime?.dispose();
      await fixture.close();
      await permission.reset();
      await input.fixtureServer.dispose();
    }
  }));
});
