import { describe, expect, it, vi } from 'vitest';
import { buildKiloAcpToolNameResolver } from './callbacks.js';

describe('Kilo ACP tool name resolver cost contract (W31-I)', () => {
  it('indexes sanitized server prefixes by head token in O(1) instead of O(M) per tool call', () => {
    const mcpServers: Record<string, { command: string }> = {
      'docs.team': { command: '/fixture' },
      happier: { command: '/fixture' },
    };
    for (let i = 0; i < 80; i++) {
      mcpServers[`server-${i}.prod`] = { command: '/fixture' };
    }
    const resolver = buildKiloAcpToolNameResolver({ mcpServers });

    const startsWithSpy = vi.spyOn(String.prototype, 'startsWith');
    try {
      for (let i = 0; i < 200; i++) {
        expect(resolver({
          toolName: `server-${i % 80}_prod_run`,
          toolCallId: `c-${i}`,
          context: { toolCallCountSincePrompt: i + 1 },
          input: {},
        })).toBe(`mcp__server-${i % 80}.prod__run`);
      }
      for (let i = 0; i < 200; i++) {
        expect(resolver({
          toolName: 'read_file',
          toolCallId: `n-${i}`,
          context: { toolCallCountSincePrompt: i + 1 },
          input: {},
        })).toBe('read_file');
      }
      // Indexed lookup executes O(1) prefix checks (<= 1,000 total across 400 calls)
      // instead of O(M) scanning all 82 servers per call (~49,000+ calls).
      expect(startsWithSpy.mock.calls.length).toBeLessThanOrEqual(1_000);
    } finally {
      startsWithSpy.mockRestore();
    }

    // Preserve exact ambiguity, lossy suffix, and happier bypass contracts.
    expect(resolver({
      toolName: 'other',
      toolCallId: 'h1',
      context: { toolCallCountSincePrompt: 1 },
      input: { _acp: { title: 'happier_session_start' } },
    })).toBe('happier_session_start');

    const ambiguous = buildKiloAcpToolNameResolver({
      mcpServers: { docs: { command: '/a' }, 'docs.team': { command: '/b' } },
    });
    expect(() => ambiguous({
      toolName: 'docs_team_echo',
      toolCallId: 'a1',
      context: { toolCallCountSincePrompt: 1 },
      input: {},
    })).toThrow('Kilo MCP server identity is ambiguous');

    const leadingSpecial = buildKiloAcpToolNameResolver({
      mcpServers: { '.hidden': { command: '/a' } },
    });
    expect(leadingSpecial({
      toolName: '_hidden_ping',
      toolCallId: 's1',
      context: { toolCallCountSincePrompt: 1 },
      input: {},
    })).toBe('mcp__.hidden__ping');
  });
});
