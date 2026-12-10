import { describe, expect, it, vi } from 'vitest';
import {
  disconnectOpenCodeMcpServers,
  type OpenCodeMcpRegistrationResult,
} from './mcpRegistration.js';

describe('OpenCode MCP server teardown concurrency cost contract (W73)', () => {
  it('disconnects multiple registered MCP servers concurrently via Promise.all', async () => {
    const registeredServers = Array.from({ length: 6 }, (_, i) => ({
      directory: '/tmp/ws',
      name: `tool_${i}`,
    }));
    const registration: OpenCodeMcpRegistrationResult = {
      requiredHappier: { status: 'ready' },
      registeredServers,
    };

    let inFlightRemove = 0;
    let maxInFlightRemove = 0;
    const client = {
      mcpRemove: vi.fn(async () => {
        inFlightRemove += 1;
        maxInFlightRemove = Math.max(maxInFlightRemove, inFlightRemove);
        await new Promise((r) => setTimeout(r, 15));
        inFlightRemove -= 1;
      }),
    };
    const ctx = {
      logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
    };

    await disconnectOpenCodeMcpServers({
      ctx: ctx as never,
      client: client as never,
      registration: Promise.resolve(registration),
    });

    expect(client.mcpRemove).toHaveBeenCalledTimes(6);
    expect(maxInFlightRemove).toBeGreaterThanOrEqual(4);
  });
});
