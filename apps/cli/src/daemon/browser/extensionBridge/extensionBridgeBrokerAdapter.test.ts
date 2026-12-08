import { describe, expect, it, vi } from 'vitest';

import { createBrowserDaemonControlBroker } from '../control/broker';
import { createBrowserDaemonControlRoutes } from '../control/routes';
import { createBrowserRawRequestAdmission } from '@/rpc/handlers/daemonBrowserRequestAdmission';
import { createExtensionCdpControlTransport } from './extensionCdpControlTransport';
import {
  captureMaskedExtensionBridgePage,
  createExtensionBridgeControlAdapter,
  redactExtensionBridgeCapturePayload,
} from './extensionBridgeBrokerAdapter';

function buildPasswordAndOtpDomSnapshot(secretPassword: string, otpCode: string) {
  const strings = [
    '',
    '#document',
    'INPUT',
    'type',
    'password',
    'value',
    secretPassword,
    'autocomplete',
    'one-time-code',
    otpCode,
    'none',
  ];
  return {
    strings,
    documents: [
      {
        nodes: {
          parentIndex: [-1, 0, 0],
          backendNodeId: [1, 2, 3],
          nodeName: [1, 2, 2],
          nodeValue: [0, 0, 0],
          attributes: [
            [],
            [3, 4, 5, 6],
            [7, 8, 5, 9],
          ],
        },
        layout: {
          nodeIndex: [0, 1, 2],
          styles: [[], [10], [10]],
        },
      },
    ],
  };
}

describe('extensionBridgeBrokerAdapter masking, redaction, broker, and custody', () => {
  it('registers userBrowserExtension in broker, opens/lists views, and refuses cross-person guest via daemonBrowserRequestAdmission', async () => {
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'acct-alice' });
    const sentFrames: Array<Record<string, unknown>> = [];
    const detach = bridge.attachBridgeWriter((frame) => {
      sentFrames.push(frame);
      if (frame.kind === 'open_tab') {
        bridge.handleIncomingBridgeMessage({
          kind: 'bridge_reply',
          requestId: frame.requestId,
          ok: true,
          result: { targetId: 'tab-42', sessionId: 'ext-tab-42', mine: true },
        });
      }
    });

    const broker = createBrowserDaemonControlBroker();
    const adapter = createExtensionBridgeControlAdapter({
      bridge,
      custodianAccountId: 'acct-alice',
    });
    const unregister = broker.registerAdapter(adapter);
    const routes = createBrowserDaemonControlRoutes({ broker });

    const openCmd = {
      kind: 'openView' as const,
      commandId: 'cmd-open-1',
      browserSessionId: 'sess-1',
      viewId: 'view-1',
      platform: 'desktop' as const,
      engineOverride: 'userBrowser' as const,
      target: {
        kind: 'externalUrl' as const,
        targetId: 'ext-1',
        url: 'https://mail.example.com/inbox',
      },
      focus: true,
    };

    // Custodian Alice succeeds
    const aliceScope = {
      requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
    };
    const openResult = await broker.dispatchCommand(openCmd, aliceScope);
    expect(openResult.status).toBe('dispatched');
    if (openResult.status === 'dispatched') {
      expect(openResult.adapterKind).toBe('userBrowserExtension');
    }
    expect(broker.listViews('sess-1', aliceScope)).toHaveLength(1);
    expect(broker.ownsView({ browserSessionId: 'sess-1', viewId: 'view-1' })).toBe(true);

    // Cross-person guest Bob is refused at broker custody check AND daemonBrowserRequestAdmission
    const bobScope = {
      requester: { actorAccountId: 'acct-bob-guest', custodianAccountId: 'acct-alice' },
    };
    const brokerFailure = broker.getCommandAccessFailure(openCmd, bobScope);
    expect(brokerFailure).toMatchObject({
      status: 'failed',
      adapterKind: 'userBrowserExtension',
      error: { code: 'permission_denied' },
    });

    const admission = createBrowserRawRequestAdmission(() => routes, {
      authorization: {
        kind: 'session.browser',
        actorAccountId: 'acct-bob-guest',
        custodianAccountId: 'acct-alice',
      },
    } as never);
    expect(admission.allowsTarget({ browserSessionId: 'sess-1' })).toBe(false);
    expect(() => admission.requireTarget({ browserSessionId: 'sess-1' })).toThrow(/custodian/i);

    unregister();
    detach();
    bridge.dispose();
  });

  it('masks password and one-time-code fields via snapshotMasking.ts and strips auth headers/query secrets via redaction.ts', async () => {
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'acct-alice' });
    const detach = bridge.attachBridgeWriter((frame) => {
      if (frame.kind === 'cdp_command' && frame.method === 'DOMSnapshot.captureSnapshot') {
        bridge.handleIncomingBridgeMessage({
          kind: 'bridge_reply',
          requestId: frame.requestId,
          ok: true,
          result: buildPasswordAndOtpDomSnapshot('SuperSecretPass!99', '482910'),
        });
      }
    });

    const masked = await captureMaskedExtensionBridgePage({
      bridge,
      targetId: 'tab-7',
      sessionId: 'ext-tab-7',
      rawText: 'Password is SuperSecretPass!99 and OTP is 482910 on this page.',
      url: 'https://bank.example.com/login?token=secret-jwt&tab=security',
      headers: {
        authorization: 'Bearer ultra-secret-token',
        cookie: 'sid=top-secret-cookie',
        'sec-websocket-protocol': 'secret-proto',
        'content-type': 'text/html',
      },
      scope: {
        requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
      },
    });

    expect(masked.hasSensitiveFields).toBe(true);
    expect(masked.text).not.toContain('SuperSecretPass!99');
    expect(masked.text).not.toContain('482910');
    expect(masked.url).toBe('https://bank.example.com/login?tab');
    expect(masked.url).not.toContain('secret-jwt');
    expect(masked.url).not.toContain('token');
    expect(masked.headers).not.toHaveProperty('authorization');
    expect(masked.headers).not.toHaveProperty('cookie');
    expect(masked.headers).not.toHaveProperty('sec-websocket-protocol');
    expect(masked.headers['content-type']).toBe('text/html');

    const redactedCapture = redactExtensionBridgeCapturePayload({
      mode: 'console',
      destination: 'side_chat',
      url: 'https://app.example.com/settings?api_key=leak-123&view=billing',
      title: 'Billing',
      payload: {
        headers: {
          authorization: 'Bearer leak-bearer',
          'content-type': 'application/json',
        },
        sensitiveValues: ['SuperSecretPass!99'],
        text: 'Failed login with SuperSecretPass!99',
      },
    });

    expect(redactedCapture.url).toBe('https://app.example.com/settings?view');
    expect(redactedCapture.url).not.toContain('leak-123');
    expect(redactedCapture.url).not.toContain('api_key');
    expect(redactedCapture.redacted).toBe(true);
    expect(JSON.stringify(redactedCapture.payload)).not.toContain('leak-bearer');
    expect(JSON.stringify(redactedCapture.payload)).not.toContain('SuperSecretPass!99');

    detach();
    bridge.dispose();
  });
});
