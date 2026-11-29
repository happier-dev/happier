import { describe, expect, it, vi } from 'vitest';
import { detectProviderMcpServers } from './detectProviderMcpServers';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';

describe('detectProviderMcpServers cost contracts (CM2-B4)', () => {
    it('discovers all K=4 provider sources concurrently and checks assertCurrent twice (1 -> 4 concurrent, 2K+2 -> 2 assertCurrent)', async () => {
        const providers = ['claude', 'codex', 'opencode', 'gemini'] as const;
        let inFlight = 0;
        let maxInFlight = 0;
        let arrived = 0;
        let releaseBarrier!: () => void;
        const barrier = new Promise<void>((resolve) => {
            releaseBarrier = resolve;
        });

        const assertCurrent = vi.fn(async () => undefined);
        const runtimeRegistry = {
            contributes: {
                mcpDiscoverySources: providers.map((agentId) => ({
                    pluginId: `plugin.${agentId}`,
                    definition: {
                        id: `${agentId}.config`,
                        loadedInHappierSessions: true,
                        metadata: { agentId },
                    },
                })),
            },
            discoverMcpServersForDetection: vi.fn(async ({ pluginId }: { pluginId: string }) => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                arrived += 1;
                if (arrived === providers.length) {
                    releaseBarrier();
                }
                await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 200))]);
                inFlight -= 1;
                return {
                    endpoints: [{
                        id: `ep-${pluginId}`,
                        name: `srv-${pluginId}`,
                        kind: 'http' as const,
                        url: `https://example.com/${pluginId}`,
                    }],
                    warnings: [],
                };
            }),
        } as unknown as ResolvedExecutablePluginRuntimeRegistry;

        const result = await detectProviderMcpServers({
            directory: '/workspace',
            providers: [...providers],
            runtimeRegistry,
            assertCurrent,
        });

        expect(maxInFlight).toBe(4);
        expect(assertCurrent).toHaveBeenCalledTimes(2);
        expect(result.servers.map((s) => s.provider)).toEqual([...providers]);
        expect(result.warnings).toEqual([]);
    });
});
