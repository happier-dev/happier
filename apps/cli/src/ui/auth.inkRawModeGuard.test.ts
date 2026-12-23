import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { setStdioTtyForTest } from '@/testkit/process/stdio';

let renderMode: 'select-web' | 'cancel' = 'select-web';
const renderMock = vi.fn((element: any) => {
  // If Ink render is invoked, immediately select a method so doAuth doesn't hang on the selector.
  const onSelect = element?.props?.onSelect as unknown;
  const onCancel = element?.props?.onCancel as unknown;
  if (renderMode === 'cancel' && typeof onCancel === 'function') {
    setTimeout(() => onCancel(), 0);
  } else if (typeof onSelect === 'function') {
    setTimeout(() => onSelect('web'), 0);
  }
  return { unmount: vi.fn() };
});

vi.mock('ink', () => {
  return { render: renderMock };
});

const axiosPostMock = vi.fn(async () => {
  throw new Error('stop-before-network');
});

vi.mock('axios', () => {
  return {
    default: { post: axiosPostMock },
  };
});

function setRawModeSupportForTest(supported: boolean): () => void {
  const desc = Object.getOwnPropertyDescriptor(process.stdin, 'setRawMode');
  Object.defineProperty(process.stdin, 'setRawMode', {
    value: supported ? (() => {}) : undefined,
    configurable: true,
    writable: true,
  });

  return () => {
    if (desc) Object.defineProperty(process.stdin, 'setRawMode', desc);
    else delete (process.stdin as { setRawMode?: unknown }).setRawMode;
  };
}

describe('doAuth (Ink raw mode guard)', () => {
  const env = createEnvKeyScope([
    'HAPPIER_AUTH_METHOD', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL',
    'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_TAILSCALE_AUTO_PUBLIC_URL',
  ]);
  const homeUrl = 'https://ink-cancellation.example.test';
  let restoreTty: (() => void) | null = null;
  let restoreRawMode: (() => void) | null = null;

  beforeEach(() => {
    vi.useRealTimers();
    env.patch({
      HAPPIER_AUTH_METHOD: undefined, HAPPIER_SERVER_URL: homeUrl, HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_TAILSCALE_AUTO_PUBLIC_URL: '0',
    });
    renderMock.mockClear();
    renderMode = 'select-web';
    axiosPostMock.mockClear();
    restoreTty = setStdioTtyForTest({ stdin: true, stdout: true });
    // Simulate a stdin that isTTY but cannot enter raw mode (Ink would crash).
    restoreRawMode = setRawModeSupportForTest(false);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'clear').mockImplementation(() => {});
  });

  afterEach(() => {
    env.restore();
    vi.unstubAllGlobals();
    restoreRawMode?.();
    restoreRawMode = null;
    restoreTty?.();
    restoreTty = null;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('does not render Ink auth selector when stdin raw mode is unsupported', async () => {
    vi.resetModules();
    const { doAuth } = await import('./auth');

    const result = await doAuth();

    expect(result).toBeNull();
    expect(renderMock).not.toHaveBeenCalled();
  });

  it('maps setup-owned selector cancellation to typed failure while preserving standalone exit zero', async () => {
    restoreRawMode?.();
    restoreRawMode = setRawModeSupportForTest(true);
    renderMode = 'cancel';
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async input => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname !== '/v1/features') return new Response(null, { status: 404 });
      return Response.json({
        features: {},
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_ink_cancel_test' }, server: { canonicalServerUrl: homeUrl } },
      });
    }));
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: string | number | null) => {
      throw new Error(`process.exit:${String(code ?? '')}`);
    }) as typeof process.exit);
    vi.resetModules();
    const { doAuth } = await import('./auth');

    await expect(doAuth({ callerIntent: 'setup-managed' })).rejects.toMatchObject({
      code: 'authentication_cancelled',
    });
    expect(exitSpy).not.toHaveBeenCalled();

    await expect(doAuth()).rejects.toThrow('process.exit:0');
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('does not render a selector cancelled while its renderer is loading', async () => {
    restoreRawMode?.();
    restoreRawMode = setRawModeSupportForTest(true);
    const { doAuth } = await import('./auth');
    const controller = new AbortController();

    const authentication = doAuth({ callerIntent: 'setup-managed', signal: controller.signal });
    controller.abort();

    await expect(authentication).rejects.toMatchObject({ code: 'authentication_cancelled' });
    expect(renderMock).not.toHaveBeenCalled();
  });
});
