import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StandardAcpProviderConfig } from '@/agent/runtime/runStandardAcpProvider';
import type { Credentials } from '@/persistence';

const { runStandardAcpProviderMock } = vi.hoisted(() => ({ runStandardAcpProviderMock: vi.fn() }));

vi.mock('@/daemon/startDaemon', () => ({
  initialMachineMetadata: {
    host: 'host',
    platform: 'darwin',
    happyCliVersion: '1.0.0',
    homeDir: '/tmp',
    happyHomeDir: '/tmp/.happy',
    happyLibDir: '/tmp/lib',
  },
}));

vi.mock('@/agent/runtime/runStandardAcpProvider', () => ({
  runStandardAcpProvider: runStandardAcpProviderMock,
}));

vi.mock('@/backends/cursor/ui/CursorTerminalDisplay', () => ({
  CursorTerminalDisplay: vi.fn(),
}));

describe('runCursor', () => {
  const credentials: Credentials = {
    token: 'test-token',
    encryption: { type: 'legacy', secret: new Uint8Array([1]) },
  };

  let runCursor: typeof import('./runCursor').runCursor;

  beforeAll(async () => {
    ({ runCursor } = await import('./runCursor'));
  }, 60_000);

  beforeEach(() => {
    runStandardAcpProviderMock.mockReset();
    runStandardAcpProviderMock.mockResolvedValue(undefined);
  });

  it('configures Cursor resume failures to fail closed instead of silently starting fresh', async () => {
    await runCursor({ credentials });

    const config = runStandardAcpProviderMock.mock.calls[0]?.[1] as StandardAcpProviderConfig | undefined;
    expect(config?.declaredSessionLoadSupport).toBe(true);
  });
});
