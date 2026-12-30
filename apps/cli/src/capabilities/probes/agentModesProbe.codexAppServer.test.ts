import { beforeEach, describe, expect, it, vi } from 'vitest';
import { preflightCatalogEntryFixture } from './preflightSessionControlsProbeAdapter.testkit';

const {
  probeModesRawMock,
} = vi.hoisted(() => ({
  probeModesRawMock: vi.fn(),
}));

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

import { probeAgentModesBestEffort as probeModes } from './agentModesProbe';

let failureCacheStrategy: 'retry' | 'cooldown' = 'retry';
function probeAgentModesBestEffort(params: Parameters<typeof probeModes>[0]) {
  return probeModes({ ...params, catalogEntry: preflightCatalogEntryFixture('codex', {
    failureCacheStrategy, probeModesRaw: probeModesRawMock,
  }) });
}

describe('probeAgentModesBestEffort (codex app-server)', () => {
  beforeEach(() => {
    probeModesRawMock.mockReset();
    failureCacheStrategy = 'retry';
  });

  it('retries a transient Codex app-server preflight failure within the same probe so the first result is rich', async () => {
    probeModesRawMock
      .mockRejectedValueOnce(new Error('temporary codex app-server failure'))
      .mockResolvedValueOnce([
        { id: 'default', name: 'Default' },
        { id: 'plan', name: 'Plan', description: 'Reasoning effort: medium' },
      ]);

    const result = await probeAgentModesBestEffort({
      agentId: 'codex',
      cwd: '/repo-transient',
      accountSettings: { codexBackendMode: 'appServer' },
    });

    expect(result).toEqual({
      agentId: 'codex',
      availableModes: [
        { id: 'default', name: 'Default' },
        { id: 'plan', name: 'Plan', description: 'Reasoning effort: medium' },
      ],
      source: 'dynamic',
    });
    expect(probeModesRawMock).toHaveBeenCalledTimes(2);
    expect(probeModesRawMock).toHaveBeenNthCalledWith(1, expect.objectContaining({
      cwd: '/repo-transient',
      probeKind: 'modes',
      accountSettings: { codexBackendMode: 'appServer' },
    }));
  });

  it('surfaces repeated Codex app-server preflight failures as unavailable instead of static fallback modes', async () => {
    probeModesRawMock
      .mockRejectedValueOnce(new Error('codex app-server unavailable'))
      .mockRejectedValueOnce(new Error('codex app-server still unavailable'));

    const result = await probeAgentModesBestEffort({
      agentId: 'codex',
      cwd: '/repo-retryable-failure',
      accountSettings: { codexBackendMode: 'appServer' },
    });

    expect(result).toEqual({
      agentId: 'codex',
      availableModes: [],
      source: 'unavailable',
    });
    expect(probeModesRawMock).toHaveBeenCalledTimes(2);
  });

  it('uses Codex app-server collaboration modes when account settings select appServer', async () => {
    probeModesRawMock.mockResolvedValueOnce([
      { id: 'default', name: 'Default' },
      { id: 'plan', name: 'Plan', description: 'Reasoning effort: medium' },
    ]);

    const result = await probeAgentModesBestEffort({
      agentId: 'codex',
      cwd: '/repo',
      accountSettings: { codexBackendMode: 'appServer' },
    });

    expect(result).toEqual({
      agentId: 'codex',
      availableModes: [
        { id: 'default', name: 'Default' },
        { id: 'plan', name: 'Plan', description: 'Reasoning effort: medium' },
      ],
      source: 'dynamic',
    });
    expect(probeModesRawMock).toHaveBeenCalledTimes(1);
    expect(probeModesRawMock).toHaveBeenCalledWith(expect.objectContaining({
      cwd: '/repo',
      probeKind: 'modes',
      accountSettings: { codexBackendMode: 'appServer' },
    }));
  });

  it('uses Codex app-server collaboration modes when the shared runtime defaults to appServer', async () => {
    probeModesRawMock.mockResolvedValueOnce([
      { id: 'default', name: 'Default' },
      { id: 'plan', name: 'Plan' },
    ]);

    const result = await probeAgentModesBestEffort({
      agentId: 'codex',
      cwd: '/repo-default',
    });

    expect(result).toEqual({
      agentId: 'codex',
      availableModes: [
        { id: 'default', name: 'Default' },
        { id: 'plan', name: 'Plan' },
      ],
      source: 'dynamic',
    });
    expect(probeModesRawMock).toHaveBeenCalledTimes(1);
    expect(probeModesRawMock).toHaveBeenCalledWith(expect.objectContaining({
      cwd: '/repo-default',
      probeKind: 'modes',
      accountSettings: null,
    }));
  });

  it('evicts cached modes on an empty refresh and shares the next lookup', async () => {
    failureCacheStrategy = 'cooldown';
    const params = { agentId: 'codex', cwd: '/repo-empty-refresh' } as const;
    const availableModes = [{ id: 'plan', name: 'Plan' }];
    probeModesRawMock.mockResolvedValueOnce(availableModes).mockResolvedValueOnce([])
      .mockResolvedValueOnce(availableModes);

    const dynamic = { agentId: 'codex', source: 'dynamic', availableModes };
    await expect(probeAgentModesBestEffort(params)).resolves.toEqual(dynamic);
    await expect(probeAgentModesBestEffort({ ...params, bypassCache: true })).resolves.toEqual({
      agentId: 'codex',
      availableModes: [],
      source: 'unavailable',
    });
    await expect(Promise.all([probeAgentModesBestEffort(params), probeAgentModesBestEffort(params)]))
      .resolves.toEqual([dynamic, dynamic]);
    expect(probeModesRawMock).toHaveBeenCalledTimes(3);
  });

  it('surfaces provider-owned mode probe unavailability instead of a static fallback', async () => {
    failureCacheStrategy = 'cooldown';
    probeModesRawMock.mockResolvedValueOnce(null);

    const result = await probeAgentModesBestEffort({
      agentId: 'codex',
      cwd: '/repo-unavailable',
      accountSettings: { codexBackendMode: 'appServer' },
    });

    expect(result).toEqual({
      agentId: 'codex',
      availableModes: [],
      source: 'unavailable',
    });
  });
});
