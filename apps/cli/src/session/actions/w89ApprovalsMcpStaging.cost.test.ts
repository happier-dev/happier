import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { detectProviderMcpServers } from '@/mcp/providerDetection/detectProviderMcpServers';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';

const mocks = vi.hoisted(() => ({ canonicalizePathSync: vi.fn((p: string) => p) }));

vi.mock('@happier-dev/plugin-sdk/fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/plugin-sdk/fs')>();
  return {
    ...actual,
    canonicalizePathSync: (p: string) => mocks.canonicalizePathSync(p),
  };
});

describe('MCP provider detection cost contract', () => {
  it('W7: detectProviderMcpServers canonicalizes workspace directory once per call instead of per endpoint', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-w89-mcp-detect-'));
    try {
      const endpoints = Array.from({ length: 40 }, (_, i) => ({
        id: `ep-${i}`,
        name: `Endpoint ${i}`,
        kind: 'http' as const,
        url: `https://mcp-${i}.example.test`,
      }));
      const runtimeRegistry = {
        contributes: {
          mcpDiscoverySources: [{
            pluginId: 'plug.mcp',
            definition: {
              id: 'src-1',
              loadedInHappierSessions: true,
              metadata: { agentId: 'claude' },
            },
          }],
        },
        discoverMcpServersForDetection: async () => ({ endpoints, warnings: [] }),
      } as unknown as ResolvedExecutablePluginRuntimeRegistry;

      mocks.canonicalizePathSync.mockClear();
      const result = await detectProviderMcpServers({
        directory: dir,
        providers: ['claude'],
        runtimeRegistry,
      });

      expect(result.servers).toHaveLength(40);
      // Unmodified code calls canonicalizePathSync once per endpoint (40 calls).
      expect(mocks.canonicalizePathSync).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
