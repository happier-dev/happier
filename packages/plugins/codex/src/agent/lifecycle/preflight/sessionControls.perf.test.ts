import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentPreflightSessionControlsProbeContextV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { CODEX_PREFLIGHT_SESSION_CONTROLS } from './sessionControls.js';
import { createCodexNativeAppServerClient } from '../../runtime/appServer/client.js';

describe('W20-L perf contract: Codex preflight probeConfigOptions & JSON-RPC value cloning', () => {
  it('returns empty configOptions for appServer mode without spawning a codex app-server subprocess', async () => {
    const withDeclaredJsonRpcClient = vi.fn(async () => {
      throw new Error('Must not spawn app-server subprocess just to read hardcoded empty configOptions');
    });
    const controller = new AbortController();
    const context: AgentPreflightSessionControlsProbeContextV1 = {
      cwd: process.cwd(),
      accountSettings: null,
      environment: Object.freeze({}),
      signal: controller.signal,
      runDeclaredSystemToolCommand: async () => ({ ok: false, stdout: '', stderr: '', exitCode: null }),
      probeDeclaredAcpCatalogs: async () => ({ commands: null, skills: null }),
      resolveDeclaredSystemTool: async () => { throw new Error('unused'); },
      withDeclaredManagedService: async () => { throw new Error('unused'); },
      withDeclaredJsonRpcClient,
    };

    const result = await CODEX_PREFLIGHT_SESSION_CONTROLS.probeConfigOptions(context);
    expect(result).toEqual([]);
    // Cost contract: 0 subprocess spawns (old code spawned full app-server + ran collaborationMode/list + model/list).
    expect(withDeclaredJsonRpcClient).toHaveBeenCalledTimes(0);
  });

  it('sanitizes outbound JSON-RPC payloads without JSON.stringify+JSON.parse round-trips and preserves shared DAG references', async () => {
    const receivedParams: JsonValue[] = [];
    const client = await createCodexNativeAppServerClient({
      exec: {
        systemTools: { resolve: async () => { throw new Error('unused'); } },
        run: async () => { throw new Error('unused'); },
        spawn: () => { throw new Error('unused'); },
        clients: {
          spawn: async () => { throw new Error('unused'); },
          connectJsonRpc: async () => ({
            client: {
              onNotification: () => ({ dispose() {} }),
              onNotificationReceived: () => ({ dispose() {} }),
              onRequest: () => ({ dispose() {} }),
              request: async (method: string, params?: JsonValue) => {
                if (method === 'initialize') return { userAgent: 'codex/0.163.0' };
                receivedParams.push(params ?? null);
                return { ok: true };
              },
              notify: async () => undefined,
            },
            closed: new Promise<void>(() => {}),
            dispose: async () => undefined,
          }) as never,
        },
      } as never,
      transport: {
        kind: 'unixWebSocket',
        socketPath: '/tmp/fake-codex.sock',
        realtimeConversationAdvertised: false,
      },
    });

    const parseSpy = vi.spyOn(JSON, 'parse');
    const stringifySpy = vi.spyOn(JSON, 'stringify');

    // Shared DAG reference (non-circular) must NOT be corrupted to '[Circular]'.
    const sharedLeaf = { role: 'user', text: 'hello' };
    await client.request('turn/start', { first: sharedLeaf, second: sharedLeaf });
    expect(receivedParams[0]).toEqual({ first: { role: 'user', text: 'hello' }, second: { role: 'user', text: 'hello' } });

    // True cycle MUST still be broken as '[Circular]'.
    const cyclic: Record<string, unknown> = { name: 'root' };
    cyclic.self = cyclic;
    await client.request('turn/start', cyclic);
    expect(receivedParams[1]).toEqual({ name: 'root', self: '[Circular]' });

    // Benchmark 300 large (~64KB) outbound requests (simulating base64 image / large prompt / tool reply traffic).
    const largePayload = {
      threadId: 'thread-1',
      items: Array.from({ length: 64 }, (_, i) => ({
        type: 'text',
        id: `chunk-${i}`,
        text: 'A'.repeat(1_024),
        meta: { index: i, nested: { ok: true, count: i } },
      })),
    };
    const t0 = performance.now();
    for (let i = 0; i < 300; i += 1) {
      await client.request('turn/start', largePayload);
    }
    const elapsedMs = performance.now() - t0;

    const parseCalls = parseSpy.mock.calls.length;
    const stringifyCalls = stringifySpy.mock.calls.length;
    parseSpy.mockRestore();
    stringifySpy.mockRestore();
    await client.dispose();

    // eslint-disable-next-line no-console
    console.log(
      `[W20-L-BENCH] codex client JSON-RPC 300x 64KB payloads: ${elapsedMs.toFixed(2)}ms (JSON.parse=${parseCalls}, JSON.stringify=${stringifyCalls})`,
    );

    // Cost contract: zero JSON.stringify + JSON.parse round-trips in client wrapper.
    expect(parseCalls).toBe(0);
    expect(stringifyCalls).toBe(0);
  });
});
