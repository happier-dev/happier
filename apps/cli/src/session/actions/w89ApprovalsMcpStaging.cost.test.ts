import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCliApprovalActionDeps } from './approvals/cliActionDeps';
import { detectProviderMcpServers } from '@/mcp/providerDetection/detectProviderMcpServers';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';

const mocks = vi.hoisted(() => ({
  stageExternalSessionHistoricalImportItem: vi.fn(),
  canonicalizePathSync: vi.fn((p: string) => p),
  MockRequiredItemError: class extends Error {
    readonly category: 'record' | 'media' | 'conversion';
    constructor(category: 'record' | 'media' | 'conversion') {
      super('required item error');
      this.category = category;
    }
  },
}));

vi.mock('@happier-dev/plugin-sdk/fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/plugin-sdk/fs')>();
  return {
    ...actual,
    canonicalizePathSync: (p: string) => mocks.canonicalizePathSync(p),
  };
});

vi.mock('@/api/session/external/import/importExternalSessionTranscript', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/session/external/import/importExternalSessionTranscript')>();
  return {
    ...actual,
    ExternalSessionHistoricalImportRequiredItemError: mocks.MockRequiredItemError,
    stageExternalSessionHistoricalImportItem: (...args: unknown[]) => mocks.stageExternalSessionHistoricalImportItem(...args),
  };
});

afterEach(() => {
  mocks.stageExternalSessionHistoricalImportItem.mockReset();
  mocks.canonicalizePathSync.mockReset().mockImplementation((p: string) => p);
});

describe('W89 Approvals, MCP & External Session Staging cost contracts', () => {
  it('W3: plugins.install approval preview overlaps resolvePluginInstallWorkspaceRoot and resolvePluginInstallRegistry', async () => {
    let inFlight = 0;
    let peakInFlight = 0;

    const deps = createCliApprovalActionDeps({}, {
      approvalsStore: null,
      managedMachineReferences: async () => { throw new Error('unexpected'); },
      normalizeStringValue: (v) => (typeof v === 'string' ? v : null),
      pluginInstallApprovalChangeServices: {},
      readRecord: (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}),
      resolvePluginInstallWorkspaceRoot: async () => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 25));
        inFlight -= 1;
        return '/workspace';
      },
      resolvePluginInstallRegistry: async () => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 25));
        inFlight -= 1;
        return { ok: false, errorCode: 'registry_unavailable', error: 'registry_unavailable' };
      },
    });

    const input = { source: { kind: 'marketplace', pluginId: 'acme.demo' } };
    const result = await deps.buildApprovalPreview!({
      actionId: 'plugins.install',
      input,
      context: { surface: 'cli', authority: 'present_user' },
      defaultPreview: { actionId: 'plugins.install', actionArgs: input, summary: 'Install plugin' },
    });

    expect(result).toEqual({ ok: false, errorCode: 'registry_unavailable', error: 'registry_unavailable' });
    // Unmodified sequential awaits yield peakInFlight === 1.
    expect(peakInFlight).toBe(2);
  });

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

  it('W11: stageRequiredHistoricalItems stages transcript items concurrently while preserving exact order and error diagnostics', async () => {
    const mod = await import('./externalSessions/materializeDefault');
    const stageRequiredHistoricalItems = (mod as unknown as {
      stageRequiredHistoricalItems?: (input: Readonly<{
        transcriptItems: readonly unknown[];
        workingDirectory: string | null;
        sourceReadRoots: readonly string[];
        sourceGeneration: string;
        sourcePageIndex: number;
      }>) => Promise<Readonly<{
        items: readonly unknown[];
        requiredItemFailures: Readonly<{
          total: number;
          record: number;
          media: number;
          conversion: number;
          diagnosticsTruncated: boolean;
          diagnostics: readonly Readonly<{ sourceItemIndex: number; category: string }>[];
        }>;
      }>>;
    }).stageRequiredHistoricalItems;

    expect(typeof stageRequiredHistoricalItems).toBe('function');

    let inFlight = 0;
    let peakInFlight = 0;

    mocks.stageExternalSessionHistoricalImportItem.mockImplementation(async (args: { item: { idx: number; fail?: boolean } }) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;
      if (args.item.fail) {
        throw new mocks.MockRequiredItemError('media');
      }
      return { stagedIdx: args.item.idx };
    });

    const transcriptItems = Array.from({ length: 16 }, (_, idx) => ({
      idx,
      fail: idx === 3 || idx === 11,
    }));

    const out = await stageRequiredHistoricalItems!({
      transcriptItems,
      workingDirectory: '/repo',
      sourceReadRoots: ['/repo'],
      sourceGeneration: 'gen-1',
      sourcePageIndex: 0,
    });

    expect(peakInFlight).toBeGreaterThanOrEqual(4);
    expect(out.items).toEqual(
      transcriptItems.filter((item) => !item.fail).map((item) => ({ stagedIdx: item.idx })),
    );
    expect(out.requiredItemFailures.total).toBe(2);
    expect(out.requiredItemFailures.media).toBe(2);
    expect(out.requiredItemFailures.diagnostics.map((d) => d.sourceItemIndex)).toEqual([3, 11]);
  });
});
