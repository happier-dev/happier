import { describe, expect, it } from 'vitest';
import { BrowserEventV1Schema } from '../index.js';
import { BrowserActiveTargetV1Schema } from './activeTarget.js';

describe('browser events protocol v1', () => {
  it('admits a short accessible target label, redacts URL secrets and stays strict', () => {
    const target = { x: 0.5, y: 0.4, width: 0.2, height: 0.1 };
    expect(BrowserActiveTargetV1Schema.safeParse({ ...target, label: 'Sign in' })).toMatchObject({
      success: true, data: { ...target, label: 'Sign in' },
    });
    const redacted = BrowserActiveTargetV1Schema.safeParse({ ...target, label: 'Open https://example.test/?token=private-value' });
    expect(redacted.success).toBe(true);
    expect(JSON.stringify(redacted)).not.toContain('private-value');
    expect(BrowserActiveTargetV1Schema.safeParse({ ...target, label: 'x'.repeat(513) }).success).toBe(false);
    expect(BrowserActiveTargetV1Schema.safeParse({ ...target, value: 'password-value' }).success).toBe(false);
    expect(BrowserActiveTargetV1Schema.safeParse(target).success).toBe(true);
  });
  it('accepts adapter-neutral navigation and view lifecycle events', () => {
    expect(BrowserEventV1Schema.safeParse({
      kind: 'viewOpened',
      eventId: 'event_1',
      browserSessionId: 'browser_session_1',
      viewId: 'view_1',
      target: {
        kind: 'localServicePreview',
        targetId: 'preview_1',
        sessionId: 'session_1',
        machineId: 'machine_1',
      },
	      platform: 'web',
	      currentUrl: 'https://preview.happier.test/app',
	      currentUrlExpiresAt: 1_700_000_000_000,
	      adapterKind: 'localPreview',
      engineKind: 'webIframe',
      adapterCapabilities: {
        adapterKind: 'localPreview',
        supportedTargetKinds: ['localServicePreview'],
        supportedRenderEngines: ['webIframe'],
        navigation: { canNavigate: true, canReload: true },
        diagnosticsFidelityByFamily: { network: 'previewProxy' },
      },
      occurredAt: 1_000,
    })).toMatchObject({ success: true, data: { adapterCapabilities: {
      adapterKind: 'localPreview',
      navigation: { canNavigate: true, canReload: true },
      diagnosticsFidelityByFamily: { network: 'previewProxy' },
    } } });

    expect(BrowserEventV1Schema.safeParse({
      kind: 'navigationStateChanged',
      eventId: 'event_2',
      browserSessionId: 'browser_session_1',
      viewId: 'view_1',
      currentUrl: 'https://preview.happier.test/',
      pendingUrl: 'https://preview.happier.test/app',
      title: 'Preview',
      loadingState: 'loading',
      loadingProgress: 0.5,
      canGoBack: false,
      canGoForward: true,
      securityOrigin: 'https://preview.happier.test/',
      occurredAt: 1_100,
    }).success).toBe(true);
  });

  it('rejects browser events with CDP-specific kinds in the public control stream', () => {
    const event = {
      kind: 'viewFocused',
      eventId: 'event_1',
      browserSessionId: 'browser_session_1',
      viewId: 'view_1',
      occurredAt: 1_000,
    };
    expect(BrowserEventV1Schema.safeParse(event).success).toBe(true);
    expect(BrowserEventV1Schema.safeParse({
      ...event,
      kind: 'Runtime.consoleAPICalled',
    }).success).toBe(false);
  });
});
