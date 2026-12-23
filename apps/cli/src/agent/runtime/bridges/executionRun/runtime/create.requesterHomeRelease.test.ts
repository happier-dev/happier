import { beforeEach, expect, it, vi } from 'vitest';

// The daemon's control route is another process; it prepares and releases the home.
const daemon = vi.hoisted(() => ({
  prepare: vi.fn<typeof import('@/daemon/controlClient')['requestExecutionRunConnectedServicesMaterialization']>(),
  release: vi.fn<typeof import('@/daemon/controlClient')['releaseExecutionRunConnectedServices']>(),
}));
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: daemon.prepare,
  releaseExecutionRunConnectedServices: daemon.release,
}));

import type { ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { createExecutionRunRuntime } from './create';

beforeEach(() => {
  daemon.prepare.mockReset().mockResolvedValue({ ok: true, result: { activationId: 'home-activation', env: {} } } as never);
  daemon.release.mockReset();
});

it.each([
  { scenario: 'releases', release: async () => ({ ok: true, released: true }) },
  { scenario: 'cannot release', release: async () => { throw new Error('Release failed'); } },
])('keeps the preparation failure when it $scenario the prepared Agent home', async ({ release }) => {
  daemon.release.mockImplementation(release as never);
  const refused = new Error('The Agent account launch was refused');
  const createExecutionRunBackend = vi.fn();
  const resolution = { backendId: 'codex', agentId: 'codex', provenance: 'first_party', backend: { id: 'codex', agentId: 'codex' },
    agent: { id: 'codex', provenance: 'first_party',
      catalogEntry: { prepareConnectedAccountLaunchEnvironment: () => { throw refused; } } },
    engineAdapter: { runtimeCore: { createExecutionRunBackend } }, executionSurfaces: {}, diagnostics: [] };
  const runtime = createExecutionRunRuntime({ cwd: '/repo', scope: 'session_owned', runId: 'run-with-home', backendId: 'codex',
    runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, requesterHome: true,
    permissionMode: 'default', connectedServices: null, start: { intent: 'delegate', retentionPolicy: 'resumable' },
    engineRegistry: { resolveForBackendId: async () => resolution, resolveForAgentTarget: async () => resolution,
      contributions: { agentDefinitionsById: new Map(), providersByContributionKey: new Map() } } as unknown as ResolvedCliEngineRegistry });

  await expect(runtime.provisionRuntime()).rejects.toBe(refused);

  expect(createExecutionRunBackend).not.toHaveBeenCalled();
  expect(daemon.release).toHaveBeenCalledTimes(1);
  expect(daemon.release).toHaveBeenCalledWith(expect.objectContaining({ runId: 'run-with-home', activationId: 'home-activation' }));
});
