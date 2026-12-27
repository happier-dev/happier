import { beforeEach, describe, expect, it, vi } from 'vitest';

const { geminiHandlerSpy, passthroughSpy } = vi.hoisted(() => ({
  geminiHandlerSpy: vi.fn(async () => {}),
  passthroughSpy: vi.fn(() => false),
}));

vi.mock('@/cli/commandRegistry', () => ({
  commandRegistry: {
    gemini: geminiHandlerSpy,
  },
}));

vi.mock('@/cli/providerCliPassthrough', () => ({
  maybePassthroughProviderCliInfoRequest: passthroughSpy,
}));

vi.mock('@/backends/catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/backends/catalog')>();
  return {
    ...actual,
    requireCatalogEntry: vi.fn(() => ({
      getCliCommandHandler: async () => geminiHandlerSpy,
    })),
  };
});

import { withHerdrCoreApi } from '@/integrations/herdrCore/herdrCoreApi.testkit';

import { dispatchCli } from './dispatch';

describe('dispatchCli provider info passthrough', () => {
  beforeEach(() => {
    geminiHandlerSpy.mockClear();
    passthroughSpy.mockReset();
    passthroughSpy.mockReturnValue(false);
  });

  it('lets provider command handlers render combined provider help', async () => {
    passthroughSpy.mockReturnValue(true);

    await dispatchCli({
      args: ['gemini', '--help'],
      rawArgv: ['happier', 'gemini', '--help'],
      terminalRuntime: null,
    });

    expect(passthroughSpy).not.toHaveBeenCalled();
    expect(geminiHandlerSpy).toHaveBeenCalledWith({
      args: ['gemini', '--help'],
      rawArgv: ['happier', 'gemini', '--help'],
      terminalRuntime: null,
    });
  });

  it.skipIf(process.platform === 'win32').each(['--help', '--version'])(
    'answers %s inside a herdr-core terminal without contacting its core',
    async (flag) => {
      await withHerdrCoreApi(async (api) => {
        vi.stubEnv('HC_TERMINAL_ID', 't7');
        vi.stubEnv('HC_TERMINAL_SOCKET', api.socketPath);
        const stdinTTY = process.stdin.isTTY;
        const stdoutTTY = process.stdout.isTTY;
        process.stdin.isTTY = true;
        process.stdout.isTTY = true;
        try {
          await dispatchCli({ args: ['gemini', flag], rawArgv: ['happier', 'gemini', flag], terminalRuntime: null });
        } finally {
          process.stdin.isTTY = stdinTTY;
          process.stdout.isTTY = stdoutTTY;
          vi.unstubAllEnvs();
        }
        expect(api.requests).toEqual([]);
        expect(geminiHandlerSpy).toHaveBeenCalledWith(expect.objectContaining({ terminalRuntime: null }));
      });
    },
  );

  it.runIf(process.platform !== 'win32')('does not contact Herdr Core for a non-Claude session', async () => {
    await withHerdrCoreApi(async (api) => {
      vi.stubEnv('HC_TERMINAL_ID', 't7');
      vi.stubEnv('HC_TERMINAL_SOCKET', api.socketPath);
      const stdinTTY = process.stdin.isTTY;
      const stdoutTTY = process.stdout.isTTY;
      process.stdin.isTTY = true;
      process.stdout.isTTY = true;
      try {
        await dispatchCli({ args: ['gemini'], rawArgv: ['happier', 'gemini'], terminalRuntime: null });
      } finally {
        process.stdin.isTTY = stdinTTY;
        process.stdout.isTTY = stdoutTTY;
        vi.unstubAllEnvs();
      }
      expect(api.requests).toEqual([]);
    });
  });
});
