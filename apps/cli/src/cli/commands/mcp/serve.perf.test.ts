import type { McpCommandDeps } from './deps';
import { describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import type { McpServer } from "@modelcontextprotocol/server";
import { runMcpServeCommand } from './serve';

describe('runMcpServeCommand cost contracts (CM2-B5)', () => {
    it('overlaps independent cold-start awaits in a single Promise.all wave (6 -> 1)', async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        let arrived = 0;
        let releaseBarrier!: () => void;
        const barrier = new Promise<void>((resolve) => {
            releaseBarrier = resolve;
        });

        const trackAsync = async <T>(result: T): Promise<T> => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            arrived += 1;
            if (arrived === 4) {
                releaseBarrier();
            }
            await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 200))]);
            inFlight -= 1;
            return result;
        };

        const connectMcpStdio = vi.fn(async (factory: Parameters<McpCommandDeps['connectMcpStdio']>[0]) => { await factory({ era: 'legacy' }); });
        const createExternalMcpServer = vi.fn(() => ({
            mcp: {} as McpServer,
            toolNames: [],
        }));

        await runMcpServeCommand([], {
            readStoredCredentials: async () => ({
                token: 'tok-serve-perf',
                encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
            }),
            ensureMachineIdForCredentials: () => trackAsync({ machineId: 'mach-perf' }),
            bootstrapAccountSettingsContext: () => trackAsync({
                source: 'none' as const,
                settings: accountSettingsParse({}),
                settingsVersion: 0,
                loadedAtMs: 0,
                settingsSecretsReadKeys: [],
                whenRefreshed: null,
            }),
            fetchServerFeaturesSnapshot: () => trackAsync({
                status: 'ready' as const,
                features: { features: {}, capabilities: {} },
            } as never),
            readDaemonPluginCatalog: () => trackAsync({
                kind: 'available' as const,
                plugins: [],
                tools: [],
                projection: { runtimeId: 'rt-1', contributionRegistryProjectionRevision: 1 },
            }),
            createExternalMcpServer,
            connectMcpStdio,
        });

        expect(maxInFlight).toBe(4);
        expect(createExternalMcpServer).toHaveBeenCalledTimes(1);
        expect(connectMcpStdio).toHaveBeenCalledTimes(1);
    });
});
