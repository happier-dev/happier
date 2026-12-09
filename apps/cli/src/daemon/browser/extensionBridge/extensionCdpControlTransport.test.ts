import { PassThrough } from 'node:stream';
import fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

import { createDaemonControlAuthGuard } from '../../controlAuth';
import { CdpPolicyViolationError } from './cdpPolicy';
import {
  checkExtensionBridgeCustodyAccess,
  createExtensionCdpControlTransport,
  ExtensionBridgeTransportError,
  registerExtensionBridgeControlRoutes,
} from './extensionCdpControlTransport';
import {
  connectNativeMessagingHostToDaemon,
  createNativeMessageFrameDecoder,
  encodeNativeMessageFrame,
} from './nativeHost';

describe('extensionBridge composed transport + controlServer auth + custody', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function startControlServer(controlToken = 'secret-daemon-token-123') {
    const app = fastify({ logger: false });
    const bridge = createExtensionCdpControlTransport({
      custodianAccountId: 'acct-alice',
    });
    registerExtensionBridgeControlRoutes(app, {
      requireAuth: createDaemonControlAuthGuard(controlToken),
      bridge,
    });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const port = Number(new URL(address).port);
    cleanups.push(async () => {
      bridge.dispose();
      await app.close();
    });
    return { app, port, controlToken, bridge };
  }

  it('rejects unauthenticated or wrong-token bridge connections with 401', async () => {
    const { port } = await startControlServer('correct-token');

    const resNoHeader = await fetch(`http://127.0.0.1:${port}/browser/extension-bridge/events`);
    expect(resNoHeader.status).toBe(401);

    const resWrong = await fetch(`http://127.0.0.1:${port}/browser/extension-bridge/reply`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-happier-daemon-token': 'wrong-token',
      },
      body: JSON.stringify({ kind: 'hello' }),
    });
    expect(resWrong.status).toBe(401);
  });

  it('connects native host over authenticated controlServer, runs openPage/attachTab/CDP, blocks forbidden methods, and settles on user_revoked', async () => {
    const { port, controlToken, bridge } = await startControlServer();

    const stdin = new PassThrough();
    const stdout = new PassThrough();

    // Simulate Chrome extension on the other end of stdio
    const receivedFromDaemon: Array<Record<string, unknown>> = [];
    const extDecoder = createNativeMessageFrameDecoder((msg) => {
      const record = msg as Record<string, unknown>;
      receivedFromDaemon.push(record);

      if (record.kind === 'open_tab') {
        stdin.write(
          encodeNativeMessageFrame({
            kind: 'bridge_reply',
            requestId: record.requestId,
            ok: true,
            result: { targetId: 'tab-101', sessionId: 'ext-tab-101', mine: true },
          }),
        );
      } else if (record.kind === 'attach_tab') {
        stdin.write(
          encodeNativeMessageFrame({
            kind: 'bridge_reply',
            requestId: record.requestId,
            ok: true,
            result: { targetId: `tab-${record.tabId}`, sessionId: `ext-tab-${record.tabId}`, mine: false },
          }),
        );
      } else if (record.kind === 'cdp_command' && record.method === 'Runtime.evaluate') {
        stdin.write(
          encodeNativeMessageFrame({
            kind: 'bridge_reply',
            requestId: record.requestId,
            ok: true,
            result: { result: { type: 'number', value: 42 } },
          }),
        );
      } else if (record.kind === 'cdp_command' && record.method === 'Page.captureScreenshot') {
        // Leave in-flight so we can simulate Chrome Cancel infobar mid-command!
        stdin.write(
          encodeNativeMessageFrame({
            kind: 'tab_lifecycle',
            event: 'detached',
            targetId: record.targetId,
            reason: 'user_revoked',
          }),
        );
      } else if (record.kind === 'close_tab') {
        stdin.write(
          encodeNativeMessageFrame({
            kind: 'bridge_reply',
            requestId: record.requestId,
            ok: true,
            result: { closed: record.targetId === 'tab-101' },
          }),
        );
      }
    });
    stdout.on('data', (chunk: Buffer) => extDecoder.push(chunk));

    const hostSession = await connectNativeMessagingHostToDaemon({
      daemonPort: port,
      controlToken,
      stdin,
      stdout,
    });
    cleanups.push(() => hostSession.close());

    // Extension sends hello
    stdin.write(
      encodeNativeMessageFrame({
        kind: 'hello',
        browser: 'chrome',
        extensionVersion: '0.1.0',
      }),
    );

    // Wait briefly for connected status
    await bridge.waitForConnection(2000);
    expect(bridge.isConnected()).toBe(true);

    // 1. Open sandbox tab (mine = true)
    const handle = await bridge.openPage({
      url: 'https://example.com',
      focus: false,
      requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
    });
    expect(handle).toEqual({ targetId: 'tab-101', sessionId: 'ext-tab-101' });

    // 2. Dispatch allowed CDP command
    const evalResult = await bridge.dispatchPageCommand({
      targetId: handle.targetId,
      sessionId: handle.sessionId,
      method: 'Runtime.evaluate',
      params: { expression: '21 * 2' },
      requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
    });
    expect(evalResult).toEqual({ result: { type: 'number', value: 42 } });

    // 3. Block forbidden CDP methods & URL schemes BEFORE hitting wire
    const countBeforeBlocked = receivedFromDaemon.length;
    await expect(
      bridge.dispatchBrowserCommand({
        method: 'Browser.close',
        requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
      }),
    ).rejects.toMatchObject({ code: 'cdp_method_blocked' });

    await expect(
      bridge.dispatchPageCommand({
        targetId: handle.targetId,
        method: 'Network.getAllCookies',
        requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
      }),
    ).rejects.toBeInstanceOf(CdpPolicyViolationError);

    await expect(
      bridge.openPage({
        url: 'file:///etc/passwd',
        focus: false,
        requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
      }),
    ).rejects.toMatchObject({ code: 'url_scheme_blocked' });
    expect(receivedFromDaemon.length).toBe(countBeforeBlocked);

    // 4. attachTab moves existing user tab with mine = false
    const attached = await bridge.attachTab({
      tabId: 55,
      sessionLabel: 'auth-fix',
      requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
    });
    expect(attached).toEqual({ targetId: 'tab-55', sessionId: 'ext-tab-55', mine: false });

    // 5. Mid-command Chrome Cancel infobar immediately settles pending promise with typed user_revoked
    await expect(
      bridge.dispatchPageCommand({
        targetId: 'tab-55',
        sessionId: 'ext-tab-55',
        method: 'Page.captureScreenshot',
        requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ExtensionBridgeTransportError && err.code === 'user_revoked',
    );

    // 6. Stdio EOF cleanly disconnects bridge
    stdin.end();
    await hostSession.closed;
    await new Promise((r) => setTimeout(r, 30));
    expect(bridge.isConnected()).toBe(false);
  });

  it('enforces strict actorAccountId === custodianAccountId cross-person refusal even for attachTab', async () => {
    const { bridge } = await startControlServer();

    const denied = checkExtensionBridgeCustodyAccess({
      custodianAccountId: 'acct-alice',
      scope: { requester: { actorAccountId: 'acct-bob', custodianAccountId: 'acct-alice' } },
    });
    expect(denied).toEqual({
      allowed: false,
      code: 'permission_denied',
      message: expect.stringMatching(/custodian/i),
    });

    // Missing actorAccountId also fails closed when custodianAccountId is configured
    const missingActor = checkExtensionBridgeCustodyAccess({
      custodianAccountId: 'acct-alice',
      scope: { requester: { custodianAccountId: 'acct-alice' } },
    });
    expect(missingActor.allowed).toBe(false);

    // Same account is allowed
    const allowed = checkExtensionBridgeCustodyAccess({
      custodianAccountId: 'acct-alice',
      scope: { requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' } },
    });
    expect(allowed).toEqual({ allowed: true });

    // Direct attachTab & openPage calls refuse cross-person requester with permission_denied
    await expect(
      bridge.attachTab({
        tabId: 12,
        requester: { actorAccountId: 'acct-bob', custodianAccountId: 'acct-alice' },
      }),
    ).rejects.toMatchObject({ code: 'permission_denied' });

    await expect(
      bridge.openPage({
        url: 'https://example.com',
        focus: false,
        requester: { actorAccountId: 'acct-bob', custodianAccountId: 'acct-alice' },
      }),
    ).rejects.toMatchObject({ code: 'permission_denied' });
  });

  it('fails closed with permission_denied whenever custodianAccountId is absent, empty, or whitespace', async () => {
    for (const badCustodian of [undefined, '', '   ']) {
      const decision = checkExtensionBridgeCustodyAccess({
        custodianAccountId: badCustodian,
        scope: { requester: { actorAccountId: 'acct-alice', custodianAccountId: badCustodian } },
      });
      expect(decision).toEqual({
        allowed: false,
        code: 'permission_denied',
        message: expect.stringMatching(/custodian/i),
      });
    }

    const unconfiguredBridge = createExtensionCdpControlTransport();
    cleanups.push(() => unconfiguredBridge.dispose());

    await expect(
      unconfiguredBridge.attachTab({
        tabId: 12,
        requester: { actorAccountId: 'acct-alice' },
      }),
    ).rejects.toMatchObject({ code: 'permission_denied' });

    await expect(
      unconfiguredBridge.openPage({
        url: 'https://example.com',
        focus: false,
        requester: { actorAccountId: 'acct-alice' },
      }),
    ).rejects.toMatchObject({ code: 'permission_denied' });
  });

  it('forwards browserSessionId as sessionId on open_tab and attach_tab frames', async () => {
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'acct-alice' });
    cleanups.push(() => bridge.dispose());

    const sentFrames: Array<Record<string, unknown>> = [];
    const detach = bridge.attachBridgeWriter((frame) => {
      sentFrames.push(frame);
      if (typeof frame.requestId === 'string') {
        bridge.handleIncomingBridgeMessage({
          kind: 'bridge_reply',
          requestId: frame.requestId,
          ok: true,
          result: { targetId: 'tab-10', sessionId: 'ext-tab-10' },
        });
      }
    });
    cleanups.push(detach);

    const requester = { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' };
    await bridge.openPage({
      url: 'https://example.test/',
      focus: true,
      browserSessionId: 'sess-stable-1',
      requester,
    });
    await bridge.attachTab({
      tabId: 10,
      browserSessionId: 'sess-stable-2',
      sessionLabel: 'Docs',
      requester,
    });

    expect(sentFrames[0]).toMatchObject({
      kind: 'open_tab',
      url: 'https://example.test/',
      sessionId: 'sess-stable-1',
    });
    expect(sentFrames[1]).toMatchObject({
      kind: 'attach_tab',
      tabId: 10,
      sessionId: 'sess-stable-2',
      sessionLabel: 'Docs',
    });
  });
});
