import { BrowserCommandDispatchResultV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { FeaturesResponseSchema, type BrowserEventV1 } from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';
import { createBrowserAutomationOwnerRegistry } from '../automation/owners';
import { createBrowserAutomationDaemonService } from '../automation/service';
import { createBrowserAutomationCdpAdapter } from '../automation/adapters/cdp';
import { createControlAdapterAutomationTransport } from '../automation/adapters/controlBridge';
import { createBrowserSidecarCdpControlAdapter, type BrowserSidecarCdpEventSubscriber } from '../sidecar/controlAdapter';
import { createBrowserDaemonRuntimeActionExecutor } from '../actions/runtimeActionExecutor';
import { createBrowserDaemonFeatureGate } from '../featureGate';
import { createBrowserDaemonControlBroker } from './broker';
import { createBrowserDaemonControlRoutes } from './routes';
import { createExtensionBridgeControlAdapter } from '../extensionBridge/extensionBridgeBrokerAdapter';
import { createExtensionCdpControlTransport } from '../extensionBridge/extensionCdpControlTransport';

describe('browser daemon control routes', () => {
  it('validates the external adapter result once across broker and route', async () => {
    const broker = createBrowserDaemonControlBroker();
    broker.registerAdapter({ adapterKind: 'chromiumSidecar', ownsView: () => true,
      supportsOpenView: () => true,
      dispatchCommand: command => ({ v: 1, commandId: command.commandId,
        status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] }) });
    const parse = vi.spyOn(BrowserCommandDispatchResultV1Schema, 'safeParse');
    try {
      expect(await createBrowserDaemonControlRoutes({ broker }).dispatchCommand({ kind: 'focusView',
        commandId: 'focus', browserSessionId: 'session', viewId: 'view' })).toMatchObject({ status: 'dispatched' });
      expect(parse).toHaveBeenCalledTimes(1);
    } finally { parse.mockRestore(); }
  });
  it('contains held page metadata through CDP events, inventories and the actual Agent focus Action while preserving private human state', async () => {
    const view = { browserSessionId: 'browser_session_1', viewId: 'view_1' };
    const owners = createBrowserAutomationOwnerRegistry();
    const control = owners.getInputControl(view);
    let notify!: BrowserSidecarCdpEventSubscriber;
    let activated = false;
    // Chromium's network boundary supplies arbitrary page-derived metadata; all owners below are real.
    const transport = {
      openPage: async () => ({ targetId: 'target', sessionId: 'cdp_session' }),
      dispatchPageCommand: async ({ method }: { method: string }) => method === 'Page.getFrameTree'
        ? { frameTree: { frame: { id: 'frame', loaderId: 'document', url: 'https://example.test/' } } }
        : {},
      dispatchBrowserCommand: async ({ method }: { method: string }) => {
        if (method === 'Target.activateTarget') activated = true;
        return { success: true };
      },
      subscribeCdpEvents: (listener: BrowserSidecarCdpEventSubscriber) => { notify = listener; return () => {}; },
    };
    const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: view.browserSessionId,
      sidecarId: 'sidecar', transport, resolveInputControl: owners.getInputControl });
    const automation = createBrowserAutomationDaemonService({ owners,
      adapter: createBrowserAutomationCdpAdapter({ transport: createControlAdapterAutomationTransport({ adapter,
        contextCapture: { transport, resolvePageHandle: adapter.resolvePageHandle, getNavigationState: adapter.getNavigationState },
      }) }), subscribeViewLifecycle: adapter.subscribeViewLifecycle });
    const broker = createBrowserDaemonControlBroker();
    broker.registerAdapter(adapter);
    const routes = createBrowserDaemonControlRoutes({ broker, automation: () => automation });
    const gate = createBrowserDaemonFeatureGate({ env: { NODE_ENV: 'test' }, resolveServerFeaturesSnapshot: () => ({ status: 'ready',
      features: FeaturesResponseSchema.parse({ features: { browser: { enabled: true,
        viewTargets: { enabled: true }, internal: { enabled: true }, sidecar: { enabled: true } } } }),
    }) });
    await gate.refresh();
    expect(gate.isEnabled('browser.sidecar')).toBe(true);
    const execute = createBrowserDaemonRuntimeActionExecutor({ control: routes, featureGate: gate });
    const events: BrowserEventV1[] = [];
    adapter.subscribeBrowserEvents(event => events.push(event));
    try {
      expect(await routes.dispatchCommand({ kind: 'openView', commandId: 'open', ...view, platform: 'web',
        target: { kind: 'externalUrl', targetId: 'external', url: 'https://example.test/' } }, { authority: 'present_user' }))
        .toMatchObject({ status: 'dispatched' });
      await control.beginConfidentialityHold();
      events.length = 0;
      const material = 'D26-METADATA-CREDENTIAL-UNIQUE';
      notify({ method: 'Target.targetInfoChanged', params: { targetInfo: { targetId: 'target', title: material } } });
      notify({ method: 'Page.frameNavigated', sessionId: 'cdp_session', params: {
        frame: { id: 'frame', loaderId: 'submitted_document', url: `https://example.test/submitted?credential=${material}` },
      } });
      const focused = await execute({ actionId: 'browser.view.focus',
        input: { kind: 'focusView', commandId: 'agent-focus', ...view }, context: { defaultSessionId: view.browserSessionId } });
      expect.soft(JSON.stringify(events)).not.toContain(material);
      expect.soft(JSON.stringify(broker.listViews(view.browserSessionId))).not.toContain(material);
      expect.soft(JSON.stringify(routes.listViews(view.browserSessionId))).not.toContain(material);
      expect.soft(JSON.stringify(focused)).not.toContain(material);
      expect.soft(focused).toMatchObject({ status: 'failed', error: { code: 'permission_denied' } });
      expect.soft(activated).toBe(false);
      expect(adapter.getNavigationState(view)).toMatchObject({ title: material,
        currentUrl: `https://example.test/submitted?credential=${material}`, navigationGeneration: 1 });
      expect(await routes.dispatchCommand({ kind: 'focusView', commandId: 'human-focus', ...view }, { authority: 'present_user' }))
        .toMatchObject({ status: 'dispatched' });
      expect(activated).toBe(true);
      expect(control.isObservationHeld()).toBe(true);
    } finally { automation.dispose(); adapter.dispose(); }
  });

  it('lets an approved Agent close a view that holds a confidential entry without exposing its page', async () => {
    const view = { browserSessionId: 'browser_session_1', viewId: 'view_1' };
    const owners = createBrowserAutomationOwnerRegistry();
    let notify!: BrowserSidecarCdpEventSubscriber;
    const browserMethods: string[] = [];
    // Chromium's CDP boundary only; the input, automation, control and Action owners are real.
    const transport = {
      openPage: async () => ({ targetId: 'target', sessionId: 'cdp_session' }),
      dispatchPageCommand: async ({ method }: { method: string }) => method === 'Page.getFrameTree'
        ? { frameTree: { frame: { id: 'frame', loaderId: 'document', url: 'https://example.test/' } } }
        : {},
      dispatchBrowserCommand: async ({ method }: { method: string }) => { browserMethods.push(method); return { success: true }; },
      subscribeCdpEvents: (listener: BrowserSidecarCdpEventSubscriber) => { notify = listener; return () => {}; },
    };
    const adapter = createBrowserSidecarCdpControlAdapter({ browserSessionId: view.browserSessionId,
      sidecarId: 'sidecar', transport, resolveInputControl: owners.getInputControl });
    const automation = createBrowserAutomationDaemonService({ owners,
      adapter: createBrowserAutomationCdpAdapter({ transport: createControlAdapterAutomationTransport({ adapter,
        contextCapture: { transport, resolvePageHandle: adapter.resolvePageHandle, getNavigationState: adapter.getNavigationState },
      }) }), subscribeViewLifecycle: adapter.subscribeViewLifecycle });
    const broker = createBrowserDaemonControlBroker();
    broker.registerAdapter(adapter);
    const routes = createBrowserDaemonControlRoutes({ broker, automation: () => automation });
    const gate = createBrowserDaemonFeatureGate({ env: { NODE_ENV: 'test' }, resolveServerFeaturesSnapshot: () => ({ status: 'ready',
      features: FeaturesResponseSchema.parse({ features: { browser: { enabled: true,
        viewTargets: { enabled: true }, internal: { enabled: true }, sidecar: { enabled: true } } } }),
    }) });
    await gate.refresh();
    const execute = createBrowserDaemonRuntimeActionExecutor({ control: routes, featureGate: gate });
    try {
      expect(await routes.dispatchCommand({ kind: 'openView', commandId: 'open', ...view, platform: 'web',
        target: { kind: 'externalUrl', targetId: 'external', url: 'https://example.test/' } }, { authority: 'present_user' }))
        .toMatchObject({ status: 'dispatched' });
      await owners.getInputControl(view).beginConfidentialityHold();
      const material = 'C22-CLOSE-PAGE-CREDENTIAL-UNIQUE';
      notify({ method: 'Target.targetInfoChanged', params: { targetInfo: { targetId: 'target', title: material } } });
      const agent = { defaultSessionId: view.browserSessionId } as const;
      // Observation stays withheld from the Agent while the hold lasts.
      expect(await execute({ actionId: 'browser.view.focus', input: { kind: 'focusView', commandId: 'agent-focus', ...view },
        context: agent })).toMatchObject({ status: 'failed', error: { code: 'permission_denied' } });
      browserMethods.length = 0;
      // Closing reads nothing from the page and is the only end of a delivered entry's hold.
      const closed = await execute({ actionId: 'browser.view.close', input: { kind: 'closeView', commandId: 'agent-close', ...view },
        context: agent });
      expect(closed).toMatchObject({ status: 'dispatched', events: [{ kind: 'viewClosed', viewId: view.viewId }] });
      expect(JSON.stringify(closed)).not.toContain(material);
      expect(browserMethods).toEqual(['Target.closeTarget']);
      // The destroyed page ends the hold; nothing of it stays observable or held.
      expect(owners.isObservationHeld(view)).toBe(false);
    } finally { automation.dispose(); adapter.dispose(); }
  });

  it.each([
    ['command_bad', 'command_bad'],
    ['x'.repeat(300), 'x'.repeat(300)],
  ])('returns a strict-schema failure for malformed input with command id %s', async (commandId, expectedId) => {
    const routes = createBrowserDaemonControlRoutes({ broker: createBrowserDaemonControlBroker() });
    const result = await routes.dispatchCommand({ kind: 'navigate', commandId, url: 'https://browser.example.test/' });
    expect(BrowserCommandDispatchResultV1Schema.parse(result)).toMatchObject({
      v: 1, commandId: expectedId, status: 'failed', error: { code: 'command_malformed' },
    });
  });

  it('allows custodian takeControl, handBack, and coordinated navigation on userBrowserExtension views while refusing non-custodians', async () => {
    const custodianAccountId = 'acct-custodian-routes';
    const guestAccountId = 'acct-guest-routes';
    const view = { browserSessionId: 'browser_session_ext', viewId: 'view_ext' };
    const bridge = createExtensionCdpControlTransport({ custodianAccountId });
    const detachWriter = bridge.attachBridgeWriter((frame) => {
      if (typeof frame.requestId !== 'string') return;
      if (frame.kind === 'open_tab') {
        bridge.handleIncomingBridgeMessage({
          kind: 'bridge_reply',
          requestId: frame.requestId,
          ok: true,
          result: { targetId: 'ext-tab-1', sessionId: 'ext-cdp-1' },
        });
      } else if (frame.kind === 'cdp_command') {
        bridge.handleIncomingBridgeMessage({
          kind: 'bridge_reply',
          requestId: frame.requestId,
          ok: true,
          result: {},
        });
      }
    });
    bridge.handleIncomingBridgeMessage({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true }, attachedTabs: [] });
    const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId });
    const owners = createBrowserAutomationOwnerRegistry();
    const automation = createBrowserAutomationDaemonService({
      owners,
      adapter: createBrowserAutomationCdpAdapter({
        transport: createControlAdapterAutomationTransport({
          adapter,
          contextCapture: adapter.contextCapture,
        }),
      }),
      subscribeViewLifecycle: adapter.subscribeViewLifecycle,
    });
    const broker = createBrowserDaemonControlBroker();
    broker.registerAdapter(adapter);
    const routes = createBrowserDaemonControlRoutes({ broker, automation: () => automation });

    const sessionBrowser = { kind: 'session.browser' as const, sessionId: view.browserSessionId, custodianAccountId,
      machineId: 'machine', installationId: 'installation' };
    const custodianContext = {
      authority: 'present_user' as const,
      authorization: {
        ...sessionBrowser,
        actorAccountId: custodianAccountId,
        effectiveAccess: { v: 1 as const, level: 'owner' as const, sources: [{ kind: 'owner' as const }],
          capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
      },
    };
    const guestContext = {
      authority: 'present_user' as const,
      authorization: {
        ...sessionBrowser,
        actorAccountId: guestAccountId,
        effectiveAccess: { v: 1 as const, level: 'view' as const, sources: [{ kind: 'direct' as const, shareId: 'guest-share' }],
          capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [{ accessLevel: 'view', canApprovePermissions: false }] }) },
      },
    };

    try {
      expect(
        await routes.dispatchCommand(
          {
            kind: 'openView',
            commandId: 'open-ext-routes',
            ...view,
            platform: 'web',
            engineOverride: 'userBrowser',
            target: { kind: 'externalUrl', targetId: 'ext-url', url: 'https://example.test/' },
          },
          custodianContext,
        ),
      ).toMatchObject({ status: 'dispatched', adapterKind: 'userBrowserExtension' });

      expect(
        await routes.dispatchCommand({ kind: 'takeControl', commandId: 'take-1', ...view }, custodianContext),
      ).toMatchObject({ status: 'dispatched', adapterKind: 'userBrowserExtension' });

      expect(
        await routes.dispatchCommand(
          { kind: 'navigate', commandId: 'nav-1', ...view, url: 'https://example.test/next' },
          custodianContext,
        ),
      ).toMatchObject({ status: 'dispatched', adapterKind: 'userBrowserExtension' });

      expect(
        await routes.dispatchCommand({ kind: 'handBack', commandId: 'hand-1', ...view }, custodianContext),
      ).toMatchObject({ status: 'dispatched', adapterKind: 'userBrowserExtension' });

      expect(
        await routes.dispatchCommand({ kind: 'takeControl', commandId: 'take-guest', ...view }, guestContext),
      ).toMatchObject({ status: 'failed', error: { code: 'permission_denied' } });

      expect(
        await routes.dispatchCommand({ kind: 'handBack', commandId: 'hand-guest', ...view }, guestContext),
      ).toMatchObject({ status: 'failed', error: { code: 'permission_denied' } });
    } finally {
      detachWriter();
      automation.dispose();
      adapter.dispose();
      bridge.dispose();
    }
  });
});
