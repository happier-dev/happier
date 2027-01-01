import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import { describe, expect, it, vi } from 'vitest';

import { createControlAdapterAutomationTransport } from '../automation/adapters/controlBridge';
import { createBrowserAutomationOwnerRegistry } from '../automation/owners';
import { createBrowserDaemonControlBroker } from '../control/broker';
import { createBrowserDaemonControlRoutes } from '../control/routes';
import { createBrowserDiagnosticsRoutes } from '../diagnostics/routes';
import { createBrowserDiagnosticsDaemonStore } from '../diagnostics/store';
import { createSidecarCdpDiagnosticsRuntime } from '../sidecar/diagnostics/runtime';
import { createBrowserRawRequestAdmission } from '@/rpc/handlers/daemonBrowserRequestAdmission';
import { createExtensionCdpControlTransport } from './extensionCdpControlTransport';
import {
  createExtensionBridgeControlAdapter,
  redactExtensionBridgeCapturePayload,
} from './extensionBridgeBrokerAdapter';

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
    bridge.handleIncomingBridgeMessage({ kind: 'hello', capabilities: { cdpAutomation: true } });
    const openResult = await broker.dispatchCommand(openCmd, aliceScope);
    expect(openResult.status).toBe('dispatched');
    if (openResult.status === 'dispatched') {
      expect(openResult.adapterKind).toBe('userBrowserExtension');
    }
    expect(broker.listViews('sess-1', aliceScope)).toMatchObject([{
      events: expect.arrayContaining([expect.objectContaining({
        kind: 'viewOpened',
        adapterCapabilities: expect.objectContaining({
          contextKinds: expect.arrayContaining(['browserPageReference', 'browserSelectedElement']),
        }),
      })]),
    }]);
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

  it('removes secrets from the address, headers and text of an extension capture', () => {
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
  });

  it('binds attachTab and drag-in attached lifecycle events into broker views (BR-C2 / BR-R1)', async () => {
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'acct-alice' });
    const detach = bridge.attachBridgeWriter((frame) => {
      if (frame.kind === 'attach_tab') {
        bridge.handleIncomingBridgeMessage({
          kind: 'bridge_reply',
          requestId: frame.requestId,
          ok: true,
          result: { targetId: 'tab-77', sessionId: 'ext-tab-77', mine: false },
        });
      }
    });

    const broker = createBrowserDaemonControlBroker();
    const adapter = createExtensionBridgeControlAdapter({
      bridge,
      custodianAccountId: 'acct-alice',
    });
    const unregister = broker.registerAdapter(adapter);
    const aliceScope = {
      requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
    };

    const { createExtensionBridgeActionHandler } = await import('./extensionBridgeActionHandler');
    const handler = createExtensionBridgeActionHandler({
      bridge,
      custodianAccountId: 'acct-alice',
      featureGate: { isEnabled: () => true },
      adapter,
    });

    bridge.handleIncomingBridgeMessage({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true } });
    const attached = await handler.execute(
      'browser.bridge.attachTab',
      { browserSessionId: 'sess-adopt', viewId: 'view-adopted-77', tabId: 77 },
      {
        authorization: {
          kind: 'session.browser',
          sessionId: 'sess-adopt', machineId: 'machine', installationId: 'installation',
          effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
          actorAccountId: 'acct-alice',
          custodianAccountId: 'acct-alice',
        },
      },
    );
    expect(attached).toMatchObject({ status: 'attached', targetId: 'tab-77', mine: false });
    expect(adapter.contextCapture.getNavigationState?.({ browserSessionId: 'sess-adopt', viewId: 'view-adopted-77' }))
      .toMatchObject({ navigationGeneration: 0, loadingState: 'idle', canGoBack: false, canGoForward: false });
    expect(broker.listViews('sess-adopt', aliceScope)).toHaveLength(1);
    expect(broker.ownsView({ browserSessionId: 'sess-adopt', viewId: 'view-adopted-77' })).toBe(true);
    expect(adapter.contextCapture.resolvePageHandle({ browserSessionId: 'sess-adopt', viewId: 'view-adopted-77' })).toEqual({
      targetId: 'tab-77',
      sessionId: 'ext-tab-77',
    });

    // Drag-in lifecycle event also binds a broker view for its owning session
    bridge.handleIncomingBridgeMessage({
      kind: 'tab_lifecycle',
      event: 'attached',
      targetId: 'tab-88',
      sessionId: 'ext-tab-88',
      browserSessionId: 'sess-adopt',
      mine: false,
      url: 'https://docs.example.com/guide',
    });

    const viewsAfterDragIn = broker.listViews('sess-adopt', aliceScope);
    expect(viewsAfterDragIn).toHaveLength(2);
    expect(viewsAfterDragIn.find((view) => view.viewId === 'ext-view-tab-88')).toMatchObject({
      sourceId: browserViewKey({ browserSessionId: 'sess-adopt', viewId: 'ext-view-tab-88' }),
    });

    handler.dispose();
    unregister();
    adapter.dispose();
    detach();
    bridge.dispose();
  });

  it.each([
    ['navigate', 'event first'],
    ['navigate', 'reply first'],
    ['reload', 'event first'],
    ['reload', 'reply first'],
  ] as const)('publishes the new %s document once when the %s', async (kind, order) => {
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'owner' });
    const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: 'owner' });
    const broker = createBrowserDaemonControlBroker();
    const unregister = broker.registerAdapter(adapter);
    const store = createBrowserDiagnosticsDaemonStore({ machineId: 'machine' });
    const routes = createBrowserDiagnosticsRoutes({ store });
    const capture = adapter.contextCapture;
    const runtime = createSidecarCdpDiagnosticsRuntime({ ownerAccountId: 'owner', store, isEnabled: () => true,
      contextCapture: { ...capture, getNavigationState: capture.getNavigationState!,
        subscribeCdpEvents: capture.subscribeCdpEvents!, subscribeViewLifecycle: capture.subscribeViewLifecycle! } });
    const scope = { requester: { actorAccountId: 'owner', custodianAccountId: 'owner' } };
    const view = { browserSessionId: 'session', viewId: 'view' };
    const url = 'https://docs.example.com/page';
    const targetId = 'tab-42';
    const sessionId = 'ext-tab-42';
    const commandSent = Promise.withResolvers<string>();
    const frameEvent = () => bridge.handleIncomingBridgeMessage({ kind: 'cdp_event', sessionId, method: 'Page.frameNavigated',
      params: { frame: { id: 'main', url } } });
    const detach = bridge.attachBridgeWriter(frame => {
      if (frame.kind === 'open_tab') {
        bridge.handleIncomingBridgeMessage({ kind: 'bridge_reply', requestId: frame.requestId, ok: true,
          result: { targetId, sessionId, mine: true } });
      } else if (frame.kind === 'cdp_command') {
        if (frame.method === 'Page.navigate' || frame.method === 'Page.reload') commandSent.resolve(String(frame.requestId));
        else bridge.handleIncomingBridgeMessage({ kind: 'bridge_reply', requestId: frame.requestId, ok: true, result: {} });
      }
    });
    try {
      bridge.handleIncomingBridgeMessage({ kind: 'hello', capabilities: { cdpAutomation: true } });
      expect(await broker.dispatchCommand({ ...view, kind: 'openView', commandId: 'open', platform: 'desktop',
        engineOverride: 'userBrowser', target: { kind: 'externalUrl', targetId, url }, focus: true }, scope))
        .toMatchObject({ status: 'dispatched' });
      const before = capture.getNavigationState?.(view)?.navigationGeneration ?? 0;
      const published: number[] = [];
      const unsubscribe = capture.subscribeBrowserEvents?.(event => {
        if (event.kind === 'navigationStateChanged' && event.navigationGeneration !== undefined) published.push(event.navigationGeneration);
      });
      try {
        const dispatched = broker.dispatchCommand(kind === 'navigate'
          ? { ...view, kind, commandId: 'next', url }
          : { ...view, kind, commandId: 'next' }, scope);
        const requestId = await commandSent.promise;
        if (order === 'event first') frameEvent();
        bridge.handleIncomingBridgeMessage({ kind: 'bridge_reply', requestId, ok: true, result: {} });
        expect(await dispatched).toMatchObject({ status: 'dispatched' });
        if (order === 'reply first') frameEvent();
        bridge.handleIncomingBridgeMessage({ kind: 'cdp_event', sessionId, method: 'Runtime.consoleAPICalled',
          params: { type: 'log', args: [{ type: 'string', value: 'New document' }] } });
        const generation = published.at(-1)!;
        const { snapshot } = await routes.readViewSnapshot({ ...view, navigationGeneration: generation });
        expect(published).toEqual([before + 1]);
        expect(snapshot.events.filter(event => event.kind === 'console.entry')).toEqual([
          expect.objectContaining({ navigationGeneration: before + 1 }),
        ]);
      } finally { unsubscribe?.(); }
    } finally {
      runtime.dispose();
      unregister();
      await adapter.dispose();
      detach();
      bridge.dispose();
    }
  });

  it('names the page an attached tab shows and follows it, except while a person types something private', async () => {
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'acct-alice' });
    const frameTreeRead = Promise.withResolvers<void>();
    const detach = bridge.attachBridgeWriter((frame) => {
      if (frame.kind !== 'cdp_command') return;
      bridge.handleIncomingBridgeMessage({
        kind: 'bridge_reply',
        requestId: frame.requestId,
        ok: true,
        result: frame.method === 'Page.getFrameTree'
          ? { frameTree: { frame: { id: 'main', url: 'https://docs.example.com/guide' } } }
          : {},
      });
      if (frame.method === 'Page.getFrameTree') frameTreeRead.resolve();
    });
    const owners = createBrowserAutomationOwnerRegistry();
    const adapter = createExtensionBridgeControlAdapter({
      bridge,
      custodianAccountId: 'acct-alice',
      resolveInputControl: (view) => owners.getInputControl(view),
    });
    const scope = { requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' } };
    const view = { browserSessionId: 'sess-address', viewId: 'ext-view-tab-5' };
    const published: unknown[] = [];
    adapter.contextCapture.subscribeBrowserEvents?.((event) => {
      if (event.kind === 'navigationStateChanged') published.push(event.currentUrl);
    });
    const listedUrl = () => adapter.listViews('sess-address', scope)[0]?.events
      .flatMap((event) => event.kind === 'navigationStateChanged' ? [event.currentUrl] : []);
    const pageEvent = (method: string, params: Record<string, unknown>) =>
      bridge.handleIncomingBridgeMessage({ kind: 'cdp_event', sessionId: 'ext-tab-5', method, params });

    // Chrome returns with a tab it kept: its inventory has no address.
    bridge.handleIncomingBridgeMessage({
      kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true },
      attachedTabs: [{ targetId: 'tab-5', sessionId: 'ext-tab-5', browserSessionId: 'sess-address', mine: false }],
    });
    await frameTreeRead.promise;
    await vi.waitFor(() => expect(listedUrl()).toEqual(['https://docs.example.com/guide']));

    pageEvent('Page.frameNavigated', { frame: { id: 'main', url: 'https://docs.example.com/next' } });
    pageEvent('Page.frameNavigated', { frame: { id: 'ad', parentId: 'main', url: 'https://ads.example.com/' } });
    pageEvent('Page.navigatedWithinDocument', { frameId: 'ad', url: 'https://ads.example.com/2' });
    pageEvent('Page.navigatedWithinDocument', { frameId: 'main', url: 'https://docs.example.com/next/part' });
    expect(listedUrl()).toEqual(['https://docs.example.com/next/part']);
    expect(published).toEqual([
      'https://docs.example.com/guide', 'https://docs.example.com/next', 'https://docs.example.com/next/part',
    ]);

    await owners.getInputControl(view).beginConfidentialityHold();
    pageEvent('Page.navigatedWithinDocument', { frameId: 'main', url: 'https://docs.example.com/?q=typed-in-private' });
    expect(listedUrl()).toEqual([undefined]);
    expect(JSON.stringify(published)).not.toContain('typed-in-private');
    expect(adapter.contextCapture.getNavigationState?.(view)?.currentUrl).toBe('https://docs.example.com/?q=typed-in-private');

    await adapter.dispose();
    detach();
    bridge.dispose();
  });

  it('refuses to press in the tab document that replaces a hovered selector', async () => {
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'acct-alice' });
    const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: 'acct-alice' });
    const view = { browserSessionId: 'sess-hover', viewId: 'ext-view-tab-5' };
    const presses: unknown[] = [];
    let replaceOnMove = false;
    const detach = bridge.attachBridgeWriter(frame => {
      if (frame.kind !== 'cdp_command') return;
      if (frame.method === 'Input.dispatchMouseEvent') {
        const eventType = frame.params && typeof frame.params === 'object' && 'type' in frame.params
          ? frame.params.type : undefined;
        if (eventType === 'mousePressed') presses.push(frame.params);
        if (eventType === 'mouseMoved' && replaceOnMove) {
          bridge.handleIncomingBridgeMessage({ kind: 'cdp_event', sessionId: 'ext-tab-5', method: 'Page.frameNavigated',
            params: { frame: { id: 'main', url: 'https://docs.example.com/next' } } });
        }
      }
      bridge.handleIncomingBridgeMessage({
        kind: 'bridge_reply', requestId: frame.requestId, ok: true,
        result: frame.method === 'Runtime.evaluate' ? { result: { value: { x: 20, y: 30 } } } : {},
      });
    });
    try {
      bridge.handleIncomingBridgeMessage({
        kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true },
        attachedTabs: [{ targetId: 'tab-5', sessionId: 'ext-tab-5', browserSessionId: 'sess-hover', mine: false }],
      });
      const transport = createControlAdapterAutomationTransport({ adapter, contextCapture: adapter.contextCapture });
      const click = () => transport.dispatchInputCommand!({
        ...view, actionKind: 'click', payload: { selector: '#same' },
        navigationGeneration: adapter.contextCapture.getNavigationState?.(view)?.navigationGeneration ?? 0,
        requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
      });
      expect(await click()).toMatchObject({ ok: true });
      expect(presses).toHaveLength(1);
      replaceOnMove = true;
      expect.soft(await click()).toMatchObject({ ok: false, errorCode: 'stale_navigation' });
      expect(presses).toHaveLength(1);
    } finally {
      await adapter.dispose();
      detach();
      bridge.dispose();
    }
  });

  it('redacts nested URLs, inline query secrets, and password markup even without sensitiveValues (BR-R3)', () => {
    const redacted = redactExtensionBridgeCapturePayload({
      mode: 'element',
      destination: 'active_session',
      url: 'https://app.example.com/checkout?session_secret=topsecret&step=2',
      title: 'Checkout',
      payload: {
        kind: 'element',
        url: 'https://app.example.com/checkout?api_key=nested-secret&tab=pay',
        text: 'Redirecting to https://auth.example.com/cb?code=oauth-secret-code&state=ok',
        outerHTML:
          '<form action="https://api.example.com/login?token=html-secret"><input type="password" value="Hunter2Secret!"><a href="https://cdn.example.com/doc?sig=href-secret">Doc</a></form>',
        errors: [
          {
            source: 'resource',
            url: 'https://api.example.com/v1/me?access_token=console-secret&v=1',
            text: 'HTTP 401 loading https://api.example.com/v1/me?access_token=console-secret&v=1',
          },
        ],
      },
    });

    const serialized = JSON.stringify(redacted);
    expect(redacted.redacted).toBe(true);
    expect(serialized).not.toContain('topsecret');
    expect(serialized).not.toContain('nested-secret');
    expect(serialized).not.toContain('oauth-secret-code');
    expect(serialized).not.toContain('html-secret');
    expect(serialized).not.toContain('Hunter2Secret!');
    expect(serialized).not.toContain('href-secret');
    expect(serialized).not.toContain('console-secret');
  });

  it('redacts relative URL query values in markup and URL fields, plus censused text and URLs in title', () => {
    const redacted = redactExtensionBridgeCapturePayload({
      mode: 'element',
      destination: 'active_session',
      url: 'https://app.example.com/reset?token=url-secret',
      title: 'Reset for CENSUSED-SECRET-42 (/verify?otp=title-otp-99)',
      payload: {
        kind: 'element',
        href: '/invite?code=rel-field-secret&step=1',
        outerHTML:
          '<form action="/login?otp=rel-form-secret"><a href="/reset?token=rel-href-secret&next=/home#frag">Reset</a><a href="/encoded&#63;token=entity-secret&amp;step=2">Enc</a><img src=\'/api/avatar?api_key=rel-src-secret\'><a href="?direct=rel-query-secret">Q</a></form>',
        text: 'Check ./confirm?token=rel-inline-secret and CENSUSED-SECRET-42',
        sensitiveValues: ['CENSUSED-SECRET-42'],
      },
    });

    const serialized = JSON.stringify(redacted);
    expect(redacted.redacted).toBe(true);
    expect(serialized).not.toContain('url-secret');
    expect(serialized).not.toContain('CENSUSED-SECRET-42');
    expect(serialized).not.toContain('title-otp-99');
    expect(serialized).not.toContain('rel-field-secret');
    expect(serialized).not.toContain('rel-form-secret');
    expect(serialized).not.toContain('rel-href-secret');
    expect(serialized).not.toContain('entity-secret');
    expect(serialized).not.toContain('rel-src-secret');
    expect(serialized).not.toContain('rel-query-secret');
    expect(serialized).not.toContain('rel-inline-secret');
    expect(redacted.title).toContain('[REDACTED]');
    expect(redacted.title).toContain('/verify?otp');
  });

  it('enforces userBrowserExtensionPolicy on broker openView and drag-in tab attach', async () => {
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'acct-alice' });
    const adapter = createExtensionBridgeControlAdapter({
      bridge,
      custodianAccountId: 'acct-alice',
      featureGate: { isEnabled: () => true },
      readSessionBrowserPolicy: async (sessionId) => ({ sessionId, userBrowserExtension: 'capture_only' }),
    });

    const openResult = await adapter.dispatchCommand(
      {
        kind: 'openView',
        commandId: 'cmd-policy-open',
        browserSessionId: 'sess-policy-1',
        viewId: 'view-policy-1',
        platform: 'desktop',
        engineOverride: 'userBrowser',
        target: { kind: 'externalUrl', targetId: 'ext-1', url: 'https://example.com' },
        focus: false,
      },
      { requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
        sessionBrowserPolicy: { sessionId: 'sess-policy-1', userBrowserExtension: 'capture_only' } },
    );
    expect(openResult).toMatchObject({ status: 'failed', error: { code: 'permission_denied' } });

    // Pre-attach drag-in authorization check MUST return allowed: false under capture_only
    expect(await bridge.handleDragInAuthorize({ kind: 'drag_in_authorize', tabId: 42, browserSessionId: 'sess-policy-1' })).toEqual({
      allowed: false,
      policy: 'capture_only',
    });

    adapter.dispose();
    bridge.dispose();
  });

  it('preserves typed user_revoked, debugger_detached, cdp_method_blocked, and url_scheme_blocked causes (BR-R4)', async () => {
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'acct-alice' });
    let replyMode: 'user_revoked' | 'debugger_detached' | 'cdp_method_blocked' = 'user_revoked';
    const detach = bridge.attachBridgeWriter((frame) => {
      if (frame.kind === 'open_tab') {
        bridge.handleIncomingBridgeMessage({
          kind: 'bridge_reply',
          requestId: frame.requestId,
          ok: true,
          result: { targetId: 'tab-99', sessionId: 'ext-tab-99', mine: true },
        });
        return;
      }
      if (frame.kind === 'cdp_command') {
        bridge.handleIncomingBridgeMessage({
          kind: 'bridge_reply',
          requestId: frame.requestId,
          ok: false,
          errorCode: replyMode,
          error: `Typed error: ${replyMode}`,
        });
      }
    });

    const adapter = createExtensionBridgeControlAdapter({
      bridge,
      custodianAccountId: 'acct-alice',
    });
    const aliceScope = {
      requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
    };

    await adapter.dispatchCommand(
      {
        kind: 'openView',
        commandId: 'cmd-open-99',
        browserSessionId: 'sess-err',
        viewId: 'view-99',
        platform: 'desktop',
        engineOverride: 'userBrowser',
        target: { kind: 'externalUrl', targetId: 'ext-99', url: 'https://example.com' },
        focus: false,
      },
      aliceScope,
    );

    // url_scheme_blocked via navigate
    const blockedScheme = await adapter.dispatchCommand(
      {
        kind: 'navigate',
        commandId: 'cmd-nav-bad',
        browserSessionId: 'sess-err',
        viewId: 'view-99',
        url: 'file:///etc/passwd',
      },
      aliceScope,
    );
    expect(blockedScheme).toMatchObject({ status: 'failed', error: { code: 'url_scheme_blocked' } });

    // user_revoked via reload
    replyMode = 'user_revoked';
    const revoked = await adapter.dispatchCommand(
      { kind: 'reload', commandId: 'cmd-rel-1', browserSessionId: 'sess-err', viewId: 'view-99' },
      aliceScope,
    );
    expect(revoked).toMatchObject({ status: 'failed', error: { code: 'user_revoked' } });

    // debugger_detached via reload
    replyMode = 'debugger_detached';
    const detachedErr = await adapter.dispatchCommand(
      { kind: 'reload', commandId: 'cmd-rel-2', browserSessionId: 'sess-err', viewId: 'view-99' },
      aliceScope,
    );
    expect(detachedErr).toMatchObject({ status: 'failed', error: { code: 'debugger_detached' } });

    // cdp_method_blocked via reload
    replyMode = 'cdp_method_blocked';
    const methodBlocked = await adapter.dispatchCommand(
      { kind: 'reload', commandId: 'cmd-rel-3', browserSessionId: 'sess-err', viewId: 'view-99' },
      aliceScope,
    );
    expect(methodBlocked).toMatchObject({ status: 'failed', error: { code: 'cdp_method_blocked' } });

    adapter.dispose();
    detach();
    bridge.dispose();
  });

  it('cleans up stale broker views on transport EOF and reconciles inventory on reconnect hello (BR-R8)', async () => {
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'acct-alice' });
    const detach = bridge.attachBridgeWriter((frame) => {
      if (frame.kind === 'open_tab') {
        bridge.handleIncomingBridgeMessage({
          kind: 'bridge_reply',
          requestId: frame.requestId,
          ok: true,
          result: { targetId: 'tab-eof-1', sessionId: 'ext-eof-1', mine: true },
        });
      }
    });

    const adapter = createExtensionBridgeControlAdapter({
      bridge,
      custodianAccountId: 'acct-alice',
    });
    const lifecycleEvents: Array<{ type: string; viewId: string }> = [];
    adapter.subscribeViewLifecycle((ev) => lifecycleEvents.push({ type: ev.type, viewId: ev.viewId }));

    const aliceScope = {
      requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' },
    };

    bridge.handleIncomingBridgeMessage({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true } });
    await adapter.dispatchCommand(
      {
        kind: 'openView',
        commandId: 'cmd-open-eof',
        browserSessionId: 'sess-eof',
        viewId: 'view-eof-1',
        platform: 'desktop',
        engineOverride: 'userBrowser',
        target: { kind: 'externalUrl', targetId: 'ext-eof', url: 'https://example.com' },
        focus: false,
      },
      aliceScope,
    );

    expect(adapter.listViews('sess-eof', aliceScope)).toHaveLength(1);
    expect(adapter.ownsView({ browserSessionId: 'sess-eof', viewId: 'view-eof-1' })).toBe(true);

    // Transport EOF immediately retires stale owned views and notifies lifecycle subscribers
    detach();
    expect(adapter.listViews('sess-eof', aliceScope)).toHaveLength(0);
    expect(adapter.ownsView({ browserSessionId: 'sess-eof', viewId: 'view-eof-1' })).toBe(false);
    expect(lifecycleEvents.some((e) => e.type === 'unbound' && e.viewId === 'view-eof-1')).toBe(true);

    // Reconnect hello with attachedTabs reconciles live inventory
    const detach2 = bridge.attachBridgeWriter(() => {});
    bridge.handleIncomingBridgeMessage({
      kind: 'hello',
      browser: 'chromium',
      capabilities: { cdpAutomation: true },
      attachedTabs: [
        {
          targetId: 'tab-restored-2',
          sessionId: 'ext-restored-2',
          browserSessionId: 'sess-eof',
          viewId: 'view-restored-2',
          mine: false,
          url: 'https://restored.example.com',
        },
      ],
    });

    expect(adapter.listViews('sess-eof', aliceScope)).toHaveLength(1);
    expect(adapter.ownsView({ browserSessionId: 'sess-eof', viewId: 'view-restored-2' })).toBe(true);

    adapter.dispose();
    detach2();
    bridge.dispose();
  });
});
