import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const CLI_DIR = resolve(process.cwd());

function probeLoadedModules(targetRelativePath: string): Readonly<{
  wsCount: number;
  wsClientCount: number;
  agentsRootCount: number;
}> {
  const script = `
    import { registerHooks } from "node:module";
    const urls = new Set();
    registerHooks({
      resolve(specifier, context, nextResolve) {
        const res = nextResolve(specifier, context);
        if (res.url) urls.add(res.url);
        return res;
      },
    });
    await import(process.argv[1]);
    const list = [...urls];
    console.log(JSON.stringify({
      wsCount: list.filter((u) => u.includes("/node_modules/ws/")).length,
      wsClientCount: list.filter((u) => u.includes("ws-client")).length,
      agentsRootCount: list.filter((u) => u.endsWith("packages/agents/src/index.ts") || u.endsWith("packages/agents/dist/index.js")).length,
    }));
  `;
  const raw = execFileSync(
    process.execPath,
    ['--conditions=happier-source', '--import', 'tsx', '-e', script, targetRelativePath],
    {
      cwd: CLI_DIR,
      encoding: 'utf8',
      env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: '1', HAPPIER_DISABLE_COMPILE_CACHE: '1' },
      timeout: 90_000,
    },
  );
  const lastLine = raw.trim().split('\n').at(-1) ?? '{}';
  return JSON.parse(lastLine);
}

describe('W75 CLI cold session & ACP birth cost contracts', () => {
  it('importing createAcpNetworkStream loads zero ws or ws-client modules until webSocket transport is used', () => {
    const counts = probeLoadedModules('./src/agent/acp/connection/createAcpNetworkStream.ts');
    expect(counts.wsCount).toBe(0);
    expect(counts.wsClientCount).toBe(0);
  }, 120_000);

  it('importing prompt slash-command helpers loads zero @happier-dev/agents root barrel', () => {
    const promptCounts = probeLoadedModules('./src/agent/runtime/prompt/happierAuthoredPromptText.ts');
    expect(promptCounts.agentsRootCount).toBe(0);

    const slashCounts = probeLoadedModules('./src/agent/runtime/providerAccountSlashCommands.ts');
    expect(slashCounts.agentsRootCount).toBe(0);

  }, 180_000);

  it('createAcpNetworkStream supports tcp and lazy webSocket message exchange and write observation', async () => {
    const { createAcpNetworkStream } = await import('./createAcpNetworkStream');
    const server = createServer((socket) => {
      socket.on('data', (chunk) => socket.write(chunk));
    });
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected tcp address');
    const written: unknown[] = [];
    const tcpStream = createAcpNetworkStream(
      { kind: 'tcp', host: '127.0.0.1', port: address.port },
      { onMessageWritten: (msg) => written.push(msg) },
    );
    const writer = tcpStream.writable.getWriter();
    const reader = tcpStream.readable.getReader();
    const msg = { jsonrpc: '2.0', id: 1, method: 'ping' } as const;
    await writer.write(msg);
    const echoed = await reader.read();
    expect(written).toHaveLength(1);
    expect(echoed.value).toEqual(msg);
    reader.releaseLock();
    writer.releaseLock();
    tcpStream.closeTransport();
    await new Promise<void>((res) => server.close(() => res()));

    const { WebSocketServer } = await import('ws');
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((res) => wss.once('listening', () => res()));
    wss.on('connection', (ws) => {
      ws.on('message', (data) => ws.send(data.toString()));
    });
    const wsAddr = wss.address();
    if (!wsAddr || typeof wsAddr === 'string') throw new Error('Expected ws address');
    const wsWritten: unknown[] = [];
    const wsStream = createAcpNetworkStream(
      { kind: 'webSocket', url: `ws://127.0.0.1:${wsAddr.port}` },
      { onMessageWritten: (m) => wsWritten.push(m) },
    );
    const wsWriter = wsStream.writable.getWriter();
    const wsReader = wsStream.readable.getReader();
    await wsWriter.write(msg);
    const wsEchoed = await wsReader.read();
    expect(wsWritten).toHaveLength(1);
    expect(wsEchoed.value).toEqual(msg);
    await wsReader.cancel();
    await wsWriter.close();
    wsStream.closeTransport();
    await new Promise<void>((res) => wss.close(() => res()));
  }, 60_000);
});
