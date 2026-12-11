import { describe, expect, it, vi } from 'vitest';
import {
  buildOpenCodeSessionMcpProjection,
  registerOpenCodeMcpServers,
} from './mcpRegistration.js';
import type { OpenCodeRuntimeContext } from './runtimeContext.js';
import type { OpenCodeServerClient } from './openCodeServerClient.js';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('OpenCode MCP server registration concurrency cost contract (W88-P6 W1)', () => {
  it('registers multiple MCP servers concurrently while preserving deterministic output order', async () => {
    const mcpServers: Record<string, { command: string }> = {
      happier: { command: '/bin/happier-mcp' },
    };
    for (let i = 0; i < 6; i += 1) {
      mcpServers[`tool_${i}`] = { command: `/bin/tool-${i}` };
    }
    const projection = buildOpenCodeSessionMcpProjection('session-w88-w1', mcpServers);
    const expectedOrder = projection.registrations.map((r) => r.projectedName);

    let inFlight = 0;
    let maxInFlight = 0;
    const mcpAdd = vi.fn<OpenCodeServerClient['mcpAdd']>(async ({ name }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // Reverse completion delays to verify deterministic input-order preservation.
      const idx = expectedOrder.indexOf(name);
      await delay(12 + (expectedOrder.length - idx) * 2);
      inFlight -= 1;
      return { status: 'connected' };
    });

    const ctx = {
      logger: { debug: vi.fn(), warn: vi.fn() },
    } as unknown as OpenCodeRuntimeContext;

    const result = await registerOpenCodeMcpServers({
      ctx,
      client: { mcpAdd } as unknown as OpenCodeServerClient,
      directory: '/tmp/ws',
      mcpProjection: projection,
    });

    expect(mcpAdd).toHaveBeenCalledTimes(7);
    expect(result.requiredHappier).toEqual({ status: 'ready' });
    expect(result.registeredServers.map((s) => s.name)).toEqual(expectedOrder);
    expect(maxInFlight).toBeGreaterThanOrEqual(5);
  });
});
