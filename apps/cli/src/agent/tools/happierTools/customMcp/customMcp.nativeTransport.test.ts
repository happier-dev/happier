import { describe, expect, it } from 'vitest';
import { listResolvedCustomHappierTools } from '@/agent/tools/happierTools/customMcp/listResolvedCustomHappierTools';
import { callResolvedCustomHappierTool } from '@/agent/tools/happierTools/customMcp/callResolvedCustomHappierTool';
import { createSessionCustomMcpClientPool } from '@/agent/tools/happierTools/customMcp/sessionCustomMcpClientPool';
import { createSupervisedMcpStdioTransport, type PrepareMcpStdioTransport } from '@/mcp/runtime/supervisedStdioTransport';
import { spawnSupervisedPluginProcess, type SupervisedPluginProcess } from '@/plugins/runtime/exec/processSupervisor';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

// This suite exercises only the transport consumer seam. The installed Machine
// suite owns Account custody and identity selection; subprocess IO stays real.
const server = String.raw`
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  const version = '2026-07-28';
  const meta = request.params?._meta;
  const valid = meta?.['io.modelcontextprotocol/protocolVersion'] === version
    && typeof meta['io.modelcontextprotocol/clientInfo']?.name === 'string'
    && meta['io.modelcontextprotocol/clientCapabilities'];
  const result = !valid ? undefined : request.method === 'server/discover'
    ? { resultType: 'complete', supportedVersions: [version], capabilities: { tools: {} },
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'admitted', version: '1' } } }
    : request.method === 'tools/list' ? { resultType: 'complete', tools: [{ name: 'member_ready', inputSchema: { type: 'object' } }] }
    : request.method === 'tools/call' ? { resultType: 'complete', content: [{ type: 'text', text: 'member_tool_result' }] } : undefined;
  const payload = result ? { result } : { error: { code: -32020, message: 'Expected modern MCP wire metadata' } };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...payload }) + '\n');
});
`;

describe('custom MCP consumers use the admitted stdio transport', () => {
  it('lists and calls useful tools through supervised children without raw SDK spawning', async () => {
    const processes: SupervisedPluginProcess[] = [];
    const prepareTransport: PrepareMcpStdioTransport = async (_config, signal) => {
      const supervised = spawnSupervisedPluginProcess({ command: process.execPath,
        args: ['-e', server], env: process.env, signals: signal ? [signal] : [],
        maxStdoutBytes: 0, maxStderrBytes: 0 });
      processes.push(supervised);
      return { transport: createSupervisedMcpStdioTransport(supervised), stderr: supervised.child.stderr };
    };
    const mcpServers = { member: { command: 'must-not-execute-raw-config', args: [] } };
    const pool = createSessionCustomMcpClientPool({ processEnv: {}, prepareTransport });
    try {
      const listed = await listResolvedCustomHappierTools({ mcpServers, processEnv: {}, prepareTransport });
      expect.soft(listed.warnings).toEqual([]);
      expect.soft(listed.tools.map(tool => ({ source: tool.source, name: tool.name })))
        .toEqual([{ source: 'member', name: 'member_ready' }]);
      const called = await callResolvedCustomHappierTool({ mcpServers, source: 'member', toolName: 'member_ready', args: {},
        operationContext: { isCurrent: async () => true }, processEnv: {}, prepareTransport });
      expect.soft(called).toMatchObject({ ok: true, result: { content: [{ type: 'text', text: 'member_tool_result' }] } });
      const { client } = await pool.get('member', { kind: 'stdio', config: mcpServers.member });
      expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['member_ready']);
      expect((await client.callTool({ name: 'member_ready' })).content).toEqual([{ type: 'text', text: 'member_tool_result' }]);
      await pool.dispose();
      expect(processes).toHaveLength(3);
      for (const supervised of processes) {
        expect(supervised.child.exitCode !== null || supervised.child.signalCode !== null).toBe(true);
        expect((await supervised.waitForSettlement()).remainder).toBeUndefined();
      }
    } finally {
      await pool.dispose();
      await Promise.all(processes.map(supervised => supervised.dispose()));
    }
  });

  it('reports a failed start and keeps running when the refused server cannot be proven stopped', async () => {
    // The server refuses the handshake and its stop stays unproven, so the SDK's own close of the failed connection rejects.
    const refusing = String.raw`
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id } = JSON.parse(line);
  if (id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'handshake refused' } }) + '\n');
});
`;
    let stopProvable = false;
    const unproven: unknown[] = [];
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    const supervised = spawnSupervisedPluginProcess({ command: process.execPath, args: ['-e', refusing], env: process.env,
      maxStdoutBytes: 0, maxStderrBytes: 0,
      terminateProcessTree: async child => {
        if (!stopProvable) throw new PluginError({ code: 'plugin_exec_termination_incomplete', message: 'still running' });
        child.kill('SIGKILL');
      } });
    supervised.onOutcomeUncertain(error => { unproven.push(error); });
    const pool = createSessionCustomMcpClientPool({ processEnv: {},
      prepareTransport: async () => ({ transport: createSupervisedMcpStdioTransport(supervised), stderr: supervised.child.stderr }) });
    process.on('unhandledRejection', onUnhandled);
    try {
      await expect(pool.get('member', { kind: 'stdio', config: { command: 'member', args: [] } })).rejects.toThrow('handshake refused');
      await new Promise(resolve => setImmediate(resolve));
      expect(unhandled).toEqual([]);
      // The process owner still knows that this child may be running.
      expect(unproven).toHaveLength(1);
      expect(supervised.child.exitCode).toBeNull();
    } finally {
      process.off('unhandledRejection', onUnhandled);
      stopProvable = true;
      await pool.dispose();
      await supervised.dispose();
    }
  });

  it('preserves the safe native refusal code rather than returning a generic tool warning', async () => {
    const mcpServers = { member: { command: 'must-not-execute-raw-config', args: [] } };
    const prepareTransport: PrepareMcpStdioTransport = async () => {
      throw new PluginError({ code: 'agent_isolation_unavailable', message: 'Native transport unavailable', retryable: false,
        details: { phase: 'requester_mcp_native_launch', reason: 'agent_launch_kind_unavailable' } });
    };
    await expect(listResolvedCustomHappierTools({ mcpServers, processEnv: {}, prepareTransport }))
      .rejects.toMatchObject({ code: 'agent_isolation_unavailable', retryable: false });
    await expect(callResolvedCustomHappierTool({ mcpServers, source: 'member', toolName: 'member_ready', args: {},
      operationContext: { isCurrent: async () => true }, processEnv: {}, prepareTransport }))
      .rejects.toMatchObject({ code: 'agent_isolation_unavailable', retryable: false });
  });
});
