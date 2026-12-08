import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';

import { buildPiMcpExtensionSource } from './mcpExtensionSource.js';

describe('W20-L perf contract: Pi strict-mode MCP server discovery concurrency', () => {
  it('spawns and initializes all strict-mode MCP servers concurrently instead of serially', async () => {
    const source = buildPiMcpExtensionSource();
    let inFlight = 0;
    let peakInFlight = 0;
    const serverCount = 6;
    const perServerDelayMs = 60;

    const fakeSpawn = () => {
      const child = new EventEmitter() as EventEmitter & {
        stdin: PassThrough;
        stdout: PassThrough;
        exitCode: number | null;
        signalCode: string | null;
        kill: () => void;
      };
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.exitCode = null;
      child.signalCode = null;
      child.kill = () => {
        if (child.exitCode !== null) return;
        child.exitCode = 0;
        child.emit('close', 0);
      };

      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;

      setTimeout(() => {
        child.emit('spawn');
      }, 5);

      let buf = '';
      child.stdin.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        let nl = buf.indexOf('\n');
        while (nl !== -1) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          nl = buf.indexOf('\n');
          if (!line.trim()) continue;
          const msg = JSON.parse(line) as { id?: number; method?: string };
          if (msg.method === 'initialize') {
            setTimeout(() => {
              child.stdout.write(`${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 's', version: '1' } },
              })}\n`);
            }, perServerDelayMs);
          } else if (msg.method === 'tools/list') {
            inFlight -= 1;
            child.stdout.write(`${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { tools: [{ name: 'ping', description: 'ping', inputSchema: { type: 'object' } }] },
            })}\n`);
          }
        }
      });
      return child;
    };

    const { createInterface } = await import('node:readline');
    const { createHash } = await import('node:crypto');
    const factory = new Function(
      'spawn',
      'createInterface',
      'createHash',
      'fs',
      'assertToolParameters',
      'MCP_CAPABILITY_NOTICE_RECORD_TYPE',
      'MCP_APPROVAL_CALL_PREFIX',
      `${source}\nreturn { createMcpServers };`,
    ) as (...args: unknown[]) => {
      createMcpServers: (
        pi: { registerTool: (tool: unknown) => void },
        config: unknown,
        onRegistered: (names: string[], aliases: Record<string, string>) => void,
      ) => { start(): Promise<void>; close(): Promise<void> };
    };

    const { createMcpServers } = factory(
      fakeSpawn,
      createInterface,
      createHash,
      { writeSync: () => 0 },
      () => {},
      'mcp_notice',
      'mcp_approve:',
    );

    const registered: string[] = [];
    const mcpServers: Record<string, { command: string; args: string[] }> = {};
    for (let i = 0; i < serverCount; i += 1) {
      mcpServers[`srv_${i}`] = { command: 'fake', args: [] };
    }

    const manager = createMcpServers(
      { registerTool: () => {} },
      { directory: process.cwd(), mcpServers, mcpServersStrictMode: true },
      (names) => { registered.push(...names); },
    );

    const t0 = performance.now();
    await manager.start();
    const elapsedMs = performance.now() - t0;
    await manager.close();

    // eslint-disable-next-line no-console
    console.log(
      `[W20-L-BENCH] pi strict MCP ${serverCount} servers (${perServerDelayMs}ms each): ${elapsedMs.toFixed(2)}ms (peakInFlight=${peakInFlight})`,
    );

    expect(registered).toHaveLength(serverCount);
    // Cost contract: all 6 servers must initialize concurrently (peakInFlight === 6), not serially (peakInFlight === 1).
    expect(peakInFlight).toBe(serverCount);
  });
});
