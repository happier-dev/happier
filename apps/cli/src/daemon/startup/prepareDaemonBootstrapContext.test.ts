import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import fastify from 'fastify';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configuration } from '@/configuration';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { artifactKindListResponse } from '@/testkit/http/artifactHome';
import { prepareDaemonBootstrapContext } from './prepareDaemonBootstrapContext';

const mocks = vi.hoisted(() => ({
  authAndPrepareDaemonMachineIfNeeded: vi.fn(),
  createApiClient: vi.fn(),
  getPreferredHostName: vi.fn(),
  readOrCreateDeviceLocalSecretStorage: vi.fn(),
  readStoredCredentials: vi.fn(),
  loggerDebug: vi.fn(),
}));

vi.mock('@/ui/auth', () => ({
  authAndPrepareDaemonMachineIfNeeded: mocks.authAndPrepareDaemonMachineIfNeeded,
}));

vi.mock('@/api/api', () => ({
  ApiClient: {
    create: mocks.createApiClient,
  },
}));

vi.mock('@/persistence', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/persistence')>()),
  readStoredCredentials: mocks.readStoredCredentials,
}));

import { CliReloginRequiredError } from '@/persistence';

vi.mock('@/ui/logger', () => ({
  logger: {
    debug: mocks.loggerDebug,
    // The background approval passes report on the default info/warn file paths.
    infoFile: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('../machine/metadata', () => ({
  getPreferredHostName: mocks.getPreferredHostName,
}));

vi.mock('../deviceLocalSecretStorage', () => ({
  readOrCreateDeviceLocalSecretStorage: mocks.readOrCreateDeviceLocalSecretStorage,
}));

describe('prepareDaemonBootstrapContext', () => {
  let lockHandle: Awaited<ReturnType<typeof open>>;

  beforeEach(async () => {
    vi.clearAllMocks();
    const tempDir = await mkdtemp(join(tmpdir(), 'happier-daemon-bootstrap-'));
    try {
      lockHandle = await open(join(tempDir, 'daemon.lock'), 'wx');
    } catch (error) {
      await rm(tempDir, { recursive: true, force: true });
      throw error;
    }
    onTestFinished(async () => {
      await lockHandle.close();
      await rm(tempDir, { recursive: true, force: true });
    });
    // Recovery's real Artifact owner sees an empty remote queue. Only HTTP is
    // substituted; these startup tests must never contact an ambient Home.
    const app = fastify();
    app.get('/v1/artifacts', async () => artifactKindListResponse([]));
    await app.ready();
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: new URL(configuration.apiServerUrl).origin });
    onTestFinished(async () => { restoreHttp(); await app.close(); });
    mocks.authAndPrepareDaemonMachineIfNeeded.mockResolvedValue({
      credentials: { token: 'token', encryption: { key: 'enc' } },
      machineId: 'machine-1',
    });
    mocks.readStoredCredentials.mockResolvedValue({
      token: 'persisted-token',
      encryption: { key: 'persisted-enc' },
    });
    mocks.createApiClient.mockResolvedValue({ api: true, setLocalMachineId: vi.fn() });
    mocks.getPreferredHostName.mockResolvedValue('host.local');
    mocks.readOrCreateDeviceLocalSecretStorage.mockResolvedValue({
      sealJson: vi.fn(),
      openJson: vi.fn(),
    });
  });

  it('binds the recovered local machine identity to the API while retaining the startup lock', async () => {
    const result = await prepareDaemonBootstrapContext({
      daemonLockHandle: lockHandle,
      initialMachineMetadata: { platform: 'darwin' } as never,
    });
    expect(result.daemonLockHandle).toBe(lockHandle);
    expect(result.machineId).toBe('machine-1');
    expect(result.api.setLocalMachineId).toHaveBeenCalledWith('machine-1');
    await result.approvalRecovery;
  });

  it('prepares a persisted trusted Home transport before fresh daemon authentication and API construction', async () => {
    const order: string[] = [];
    mocks.authAndPrepareDaemonMachineIfNeeded.mockImplementation(async () => {
      order.push('auth');
      return {
        credentials: { token: 'token', encryption: { key: 'enc' } },
        machineId: 'machine-1',
      };
    });
    mocks.createApiClient.mockImplementation(async () => {
      order.push('api');
      return { api: true, setLocalMachineId: vi.fn() };
    });

    await prepareDaemonBootstrapContext({
      daemonLockHandle: lockHandle,
      initialMachineMetadata: { platform: 'darwin' } as never,
      prepareServerTransport: async ({ persistedCredentials }) => {
        expect(persistedCredentials?.token).toBe('persisted-token');
        order.push('transport');
      },
    });

    expect(order).toEqual(['transport', 'auth', 'api']);
  });

  it('looks up the preferred host while the verified Home API client is being created', async () => {
    let releaseApi!: () => void;
    const apiPending = new Promise<void>(resolve => { releaseApi = resolve; });
    mocks.createApiClient.mockImplementation(async () => {
      await apiPending;
      return { setLocalMachineId: vi.fn() };
    });

    const bootstrap = prepareDaemonBootstrapContext({
      daemonLockHandle: lockHandle,
      initialMachineMetadata: { platform: 'darwin' } as never,
    });
    try {
      await vi.waitFor(() => expect(mocks.createApiClient).toHaveBeenCalled());
      expect(mocks.getPreferredHostName).toHaveBeenCalled();
    } finally {
      releaseApi();
      await (await bootstrap).approvalRecovery;
    }
  });

  it.each([
    ['missing', null],
    ['obsolete', new CliReloginRequiredError()],
  ] as const)('prepares trusted transport and authenticates when credentials are %s', async (_state, refusal) => {
    if (refusal) mocks.readStoredCredentials.mockRejectedValueOnce(refusal);
    else mocks.readStoredCredentials.mockResolvedValue(null);
    const order: string[] = [];
    mocks.authAndPrepareDaemonMachineIfNeeded.mockImplementation(async () => {
      order.push('auth');
      return {
        credentials: { token: 'fresh-token', encryption: { key: 'enc' } },
        machineId: 'machine-1',
      };
    });
    mocks.createApiClient.mockImplementation(async () => {
      order.push('api');
      return { api: true, setLocalMachineId: vi.fn() };
    });

    await prepareDaemonBootstrapContext({
      daemonLockHandle: lockHandle,
      initialMachineMetadata: { platform: 'darwin' } as never,
      prepareServerTransport: async ({ persistedCredentials }) => {
        expect(persistedCredentials).toBeNull();
        order.push('transport');
      },
      verifyServerTransport: async ({ credentials }) => {
        expect(credentials.token).toBe('fresh-token');
        order.push('verify');
      },
    });

    expect(order).toEqual(['transport', 'auth', 'verify', 'api']);
  });
});
