import { describe, expect, it, vi } from 'vitest';

const runNativeHostMock = vi.hoisted(() => vi.fn());

vi.mock('@/daemon/browser/extensionBridge/nativeHost', () => ({
  runNativeMessagingHostFromDaemonState: runNativeHostMock,
}));

import { handleBrowserCliCommand } from './browser';

describe('happier browser native-host CLI command', () => {
  it('dispatches happier browser native-host to runNativeMessagingHostFromDaemonState and awaits session close', async () => {
    let resolveClosed!: () => void;
    const closed = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    runNativeHostMock.mockResolvedValueOnce({
      closed,
      close: () => resolveClosed(),
    });

    let settled = false;
    const cmdPromise = handleBrowserCliCommand({
      args: ['browser', 'native-host', 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/'],
      rawArgv: ['happier', 'browser', 'native-host', 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/'],
      terminalRuntime: null,
    }).then(() => {
      settled = true;
    });

    await new Promise((r) => setTimeout(r, 10));
    expect(runNativeHostMock).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    resolveClosed();
    await cmdPromise;
    expect(settled).toBe(true);
  });
});
