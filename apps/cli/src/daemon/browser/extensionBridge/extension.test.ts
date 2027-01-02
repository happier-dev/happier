import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBrowserCaptureComposerAttachment } from '@happier-dev/protocol/browser/context/composerAttachment';
import { captureBrowserContext } from './captureBrowserContext';
import { describe, expect, it, vi } from 'vitest';

import { createMockChrome } from './extension.testkit';
import { createExtensionBridgeActionHandler } from './extensionBridgeActionHandler';
import { createExtensionCdpControlTransport } from './extensionCdpControlTransport';
import { createExtensionBridgeControlAdapter, redactExtensionBridgeCapturePayload } from './extensionBridgeBrokerAdapter';
import { createBrowserDaemonControlBroker } from '../control/broker';
import { createBrowserDaemonControlRoutes } from '../control/routes';
import { createBrowserDaemonRuntimeActionExecutor } from '../actions/runtimeActionExecutor';
import { createBrowserAutomationOwnerRegistry } from '../automation/owners';
import { createBrowserAutomationDaemonService } from '../automation/service';
import { createBrowserAutomationCdpAdapter } from '../automation/adapters/cdp';
import { createControlAdapterAutomationTransport } from '../automation/adapters/controlBridge';
import { createSnapshotCaptureTestRoutes, createSnapshotMaskingFixture } from '../context/cdp/snapshotMasking.testkit';

const __dirname = dirname(fileURLToPath(import.meta.url));
const EXTENSION_DIR = join(__dirname, '../../../../../browser-extension');

describe('apps/browser-extension manifests & zero-host-permission contract', () => {
  it('ships the daemon’s shared capture and CDP rules', () => {
    execFileSync(process.execPath, [join(EXTENSION_DIR, 'generateBrowserRules.mjs'), '--check']);
  });

  it('Chromium manifest.json has exact required permissions and strictly zero host_permissions', () => {
    const manifest = JSON.parse(readFileSync(join(EXTENSION_DIR, 'manifest.json'), 'utf8')) as Record<string, unknown>;
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.content_scripts).toBeUndefined();
    expect(new Set(manifest.permissions as string[])).toEqual(
      new Set(['debugger', 'tabGroups', 'nativeMessaging', 'storage', 'alarms', 'activeTab', 'scripting', 'tabs']),
    );
  });

  it('Firefox manifest.firefox.json is capture-only with strictly zero host_permissions', () => {
    const manifest = JSON.parse(
      readFileSync(join(EXTENSION_DIR, 'manifest.firefox.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.content_scripts).toBeUndefined();
    expect(new Set(manifest.permissions as string[])).toEqual(
      new Set(['nativeMessaging', 'storage', 'activeTab', 'scripting']),
    );
  });
});

describe('apps/browser-extension background.js sandbox, attachTab, mine cleanup & alarms', () => {
  it('releases the native connection of a capture-only browser when the last popup closes', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const { debugger: _debugger, tabGroups: _tabGroups, ...captureOnly } = mock.chrome;
    const controller = createExtensionController(captureOnly);
    await controller.init();

    const closeFirst = mock.openPopup(() => {});
    const closeSecond = mock.openPopup(() => {});
    expect(mock.chrome.runtime.connectNative).toHaveBeenCalledTimes(1);
    closeFirst();
    expect(mock.nativePort.disconnect).toHaveBeenCalledTimes(0);
    closeSecond();
    expect(mock.nativePort.disconnect).toHaveBeenCalledTimes(1);
    expect(mock.alarms.size).toBe(0);
  });

  it('lets an Agent open a tab after the person connected and closed the popup', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    const closePopup = mock.openPopup(() => {});
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    closePopup();
    expect(controller.isConnected()).toBe(true);
    expect(mock.alarms.size).toBe(0);

    mock.emitNativeMessage({ kind: 'open_tab', requestId: 'agent-open', url: 'https://example.com', sessionId: 's1' });
    await vi.waitFor(() => expect(controller.getAttachedTabs().size).toBe(1));
  });

  it('leaves a replaced browser disconnected until its person reconnects', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    const closePopup = mock.openPopup(() => {});
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    expect(controller.isConnected()).toBe(true);
    mock.emitNativeMessage({ kind: 'bridge_error', code: 'browser_replaced' });
    expect(controller.isConnected()).toBe(false);
    expect(mock.alarms.size).toBe(0);
    closePopup();
    const reopen = mock.openPopup(() => {});
    expect(mock.chrome.runtime.connectNative).toHaveBeenCalledTimes(1);
    reopen();
  });

  it('connects again after the daemon restarts, once, and after the browser restarts', async () => {
    const mock = createMockChrome();
    const { createExtensionController, RECONNECT_ALARM_NAME } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    const connections = () => mock.chrome.runtime.connectNative.mock.calls.length;

    mock.openPopup(() => {})();
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    mock.emitNativeDisconnect();
    expect(controller.isConnected()).toBe(false);
    mock.fireAlarm(RECONNECT_ALARM_NAME);
    expect(connections()).toBe(2);
    // The daemon is still away: nothing keeps starting native processes.
    mock.emitNativeMessage({ kind: 'bridge_error', code: 'daemon_unavailable' });
    expect(mock.alarms.size).toBe(0);

    mock.stopWorker();
    const afterRestart = createExtensionController(mock.chrome);
    await afterRestart.init();
    expect(connections()).toBe(3);
  });

  it('leaves no planned reconnect behind once the person has reconnected', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    mock.openPopup(() => {})();
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    expect(mock.alarms.size).toBe(0);
    mock.emitNativeDisconnect();
    expect(mock.alarms.size).toBe(1);
    mock.openPopup(() => {})();
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    expect(controller.isConnected()).toBe(true);
    expect(mock.alarms.size).toBe(0);
  });

  it('stays disconnected after the person presses Disconnect, also after a browser restart', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    mock.openPopup(() => {})();
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    await mock.sendPopupMessage({ kind: 'popup_disconnect' });
    expect(controller.isConnected()).toBe(false);
    expect(mock.alarms.size).toBe(0);

    mock.stopWorker();
    await createExtensionController(mock.chrome).init();
    expect(mock.chrome.runtime.connectNative).toHaveBeenCalledTimes(1);
  });

  it('completes element delivery after the passive popup closes and then disconnects', async () => {
    const mock = createMockChrome();
    mock.tabs.set(77, { id: 77, url: 'https://example.test', title: 'Example', groupId: -1, windowId: 1 });
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const { debugger: _debugger, tabGroups: _tabGroups, ...captureOnly } = mock.chrome;
    const controller = createExtensionController({
      ...captureOnly,
      tabs: { ...mock.chrome.tabs, sendMessage: async () => {} },
    });
    let finishPicker!: (payload: Array<{ result: { ok: boolean } }>) => void;
    mock.chrome.scripting.executeScript.mockImplementationOnce(() => new Promise(resolve => { finishPicker = resolve; }));
    await controller.init();

    const closePopup = mock.openPopup(() => {});
    const outcome = mock.sendPopupMessage({ kind: 'popup_capture', mode: 'element' });
    await vi.waitFor(() => expect(mock.chrome.scripting.executeScript).toHaveBeenCalledTimes(1));
    closePopup();
    expect(mock.nativePort.disconnect).toHaveBeenCalledTimes(0);
    finishPicker([{ result: { ok: true } }]);
    await expect(outcome).resolves.toMatchObject({ ok: true });
    expect(mock.nativePort.disconnect).toHaveBeenCalledTimes(1);
  });

  it('attaches the handed-off tab after the toolbar closes, with access limited to its custodian', async () => {
    const accountId = 'browser-owner';
    const sessionId = 'selected-session';
    const mock = createMockChrome();
    mock.tabs.set(77, { id: 77, url: 'https://example.test/', title: 'Signed-in tab', groupId: -1, windowId: 1 });
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: accountId });
    const actions = createExtensionBridgeActionHandler({ bridge, custodianAccountId: accountId, featureGate: { isEnabled: () => true } });
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    const detached = bridge.attachBridgeWriter(mock.emitNativeMessage, { id: 'native-browser', close: () => {} });
    mock.nativePort.disconnect.mockImplementation(detached);
    const app = vi.fn<Parameters<typeof bridge.setTabHandoff>[0]>().mockResolvedValue({ ok: true });
    const removeHandoff = bridge.setTabHandoff(app);
    // Chrome Native Messaging is the machine boundary. Keep the actual daemon
    // admission, bridge connection identity and delayed attach Action below it.
    mock.nativePort.postMessage.mockImplementation(message => {
      if (typeof message !== 'object' || message === null || !('kind' in message)) return;
      if (message.kind !== 'tab_handoff') {
        bridge.handleIncomingBridgeMessage(message);
        return;
      }
      if (!('requestId' in message) || typeof message.requestId !== 'string') return;
      const requestId = message.requestId;
      void bridge.handleTabHandoff({ ...message }).then(result => {
        mock.emitNativeMessage({ kind: 'tab_handoff_ack', requestId, ...result });
      });
    });
    const attach = (requester: string) => actions.execute('browser.bridge.attachTab', {
      browserSessionId: sessionId, tabId: 77, connectionId: 'native-browser',
    }, { authenticatedLocalRootCustody: {
      accountId: requester, machineId: 'browser-machine', installationId: 'browser-installation', serverIdentityId: 'browser-home',
    } });
    try {
      await controller.init();
      const closePopup = mock.openPopup(() => {});
      mock.emitNativeMessage({ kind: 'bridge_ready' });
      expect(controller.isConnected()).toBe(true);
      await expect(mock.sendPopupMessage({ kind: 'popup_new_group' })).resolves.toEqual({ ok: true });
      expect(app).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'native-browser', tabId: 77 }));
      closePopup();
      expect(mock.alarms.size).toBe(0);
      await expect(attach('different-account')).resolves.toMatchObject({ status: 'failed', errorCode: 'permission_denied' });
      expect(mock.tabs.get(77)?.groupId).toBe(-1);
      await expect(attach(accountId)).resolves.toMatchObject({ status: 'attached', mine: false });
      expect(bridge.readAttachedTabCount()).toBe(1);
      expect(mock.tabs.get(77)?.groupId).toBeGreaterThanOrEqual(100);
    } finally { removeHandoff(); controller.disconnect(); detached(); actions.dispose(); bridge.dispose(); }
  });

  it('pushes popup status only when its debugger error count changes', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    await controller.handleNativeMessage({
      kind: 'open_tab', requestId: 'popup-event-tab', url: 'https://example.test', sessionLabel: 'Browser',
    });
    const tabId = [...mock.tabs.keys()][0]!;
    const push = vi.fn();
    const closePopup = mock.openPopup(push);
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'popup_status_changed', status: expect.objectContaining({ consoleErrorCount: 0 }) }),
    ));
    push.mockClear();

    for (let i = 0; i < 10; i += 1) mock.emitDebuggerEvent(tabId, 'Page.lifecycleEvent', { name: 'networkIdle' });
    expect(push).toHaveBeenCalledTimes(0);
    expect(mock.postedNativeMessages.filter(message =>
      (message as { kind?: string; method?: string }).kind === 'cdp_event'
      && (message as { method?: string }).method === 'Page.lifecycleEvent',
    )).toHaveLength(10);

    mock.emitDebuggerEvent(tabId, 'Runtime.consoleAPICalled', { type: 'error', args: [{ value: 'Fixture error' }] });
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: expect.objectContaining({ consoleErrorCount: 1 }) }),
    );

    mock.emitTabUpdated(tabId, { status: 'loading' });
    mock.emitDebuggerEvent(tabId, 'Page.frameNavigated', { frame: { id: 'main-frame' } });
    expect(push).toHaveBeenCalledTimes(2);
    expect(push).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: expect.objectContaining({ consoleErrorCount: 0 }) }),
    );
    closePopup();
    controller.disconnect();
  });

  it.each([
    { capabilities: undefined, available: false },
    { capabilities: { cdpAutomation: 'true' }, available: false },
    { capabilities: { cdpAutomation: true }, available: true },
  ])('uses the explicit hello capability for automation: $available', ({ capabilities, available }) => {
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'browser-owner' });
    const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: 'browser-owner' });
    const disconnect = bridge.attachBridgeWriter(() => {});
    try {
      bridge.handleIncomingBridgeMessage({ kind: 'hello', browser: 'firefox', capabilities });
      expect(bridge.isConnected()).toBe(true);
      expect(adapter.supportsOpenView({ kind: 'openView', commandId: 'hello-open',
        browserSessionId: 'hello-session', viewId: 'hello-view', platform: 'web', focus: true, engineOverride: 'userBrowser',
        target: { kind: 'externalUrl', targetId: 'hello-target', url: 'https://example.test/' },
      })).toBe(available);
    } finally { disconnect(); adapter.dispose(); bridge.dispose(); }
  });

  it('keeps the real Firefox capture-only hello out of Browser automation selection', async () => {
    const mock = createMockChrome();
    // Firefox exposes no debugger or tabGroups APIs; these are the browser platform boundary.
    const { debugger: _debugger, tabGroups: _tabGroups, ...firefox } = mock.chrome;
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'browser-owner' });
    const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: 'browser-owner' });
    const broker = createBrowserDaemonControlBroker();
    const unregister = broker.registerAdapter(adapter);
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(firefox);
    mock.nativePort.postMessage.mockImplementation(bridge.handleIncomingBridgeMessage);
    const outbound: Array<Record<string, unknown>> = [];
    const disconnect = bridge.attachBridgeWriter(frame => { outbound.push(frame); mock.emitNativeMessage(frame); });
    try {
      await controller.init();
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      expect(bridge.isConnected()).toBe(true);
      const actions = createExtensionBridgeActionHandler({ bridge, custodianAccountId: 'browser-owner' });
      try {
        expect(await actions.execute('browser.bridge.status', {}, { authenticatedLocalRootCustody: {
          accountId: 'browser-owner', machineId: 'browser-machine', installationId: 'browser-installation', serverIdentityId: 'browser-home',
        } })).toMatchObject({ status: 'connected', browserName: 'Firefox', supportsCdpAutomation: false });
      } finally { actions.dispose(); }
      const command = { kind: 'openView', commandId: 'firefox-open',
        browserSessionId: 'firefox-session', viewId: 'firefox-view', platform: 'web', focus: true, engineOverride: 'userBrowser',
        target: { kind: 'externalUrl', targetId: 'firefox-target', url: 'https://example.test/' },
      } as const;
      expect(adapter.supportsOpenView(command)).toBe(false);
      const result = await broker.dispatchCommand(command,
        { requester: { actorAccountId: 'browser-owner', custodianAccountId: 'browser-owner' } });
      expect(result).toMatchObject({ status: 'failed', error: { code: 'adapter_unavailable' } });
      expect(outbound).not.toContainEqual(expect.objectContaining({ kind: 'open_tab' }));
      expect(mock.nativePort.postMessage.mock.calls.some(([frame]) =>
        typeof frame === 'object' && frame !== null && 'kind' in frame && frame.kind === 'hello'
        && 'capabilities' in frame && typeof frame.capabilities === 'object' && frame.capabilities !== null
        && 'cdpAutomation' in frame.capabilities && frame.capabilities.cdpAutomation === false)).toBe(true);
    } finally {
      controller.disconnect(); disconnect(); unregister(); adapter.dispose(); bridge.dispose();
    }
  });

  it.each(['closed', 'left open'] as const)('sets phone emulation before navigation and recovers a failed Open (%s)', async cleanup => {
    const accountId = 'browser-owner';
    const mock = createMockChrome();
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: accountId });
    const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: accountId });
    const broker = createBrowserDaemonControlBroker();
    const unregister = broker.registerAdapter(adapter);
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    const steps: string[] = [];
    let failAt: 'viewport' | 'navigation' | undefined;
    const createTab = mock.chrome.tabs.create.getMockImplementation()!;
    mock.chrome.tabs.create.mockImplementation(async options => {
      steps.push('create:' + options.url);
      return createTab(options);
    });
    mock.chrome.debugger.attach.mockImplementation(async () => { steps.push('attach'); });
    const originalSend = mock.chrome.debugger.sendCommand.getMockImplementation()!;
    mock.chrome.debugger.sendCommand.mockImplementation(async (target, method, params) => {
      if (method.startsWith('Emulation.')) steps.push(method);
      if (method === 'Page.navigate') {
        steps.push('navigate:' + params?.url);
        if (failAt === 'navigation') return { errorText: 'net::ERR_NAME_NOT_RESOLVED' };
      }
      if (failAt === 'viewport' && method === 'Emulation.setDeviceMetricsOverride') {
        throw new Error('Chrome refused device metrics');
      }
      if (method === 'Runtime.evaluate') return { result: { value: 'Mozilla/5.0 Chrome/130.0.0.0' } };
      return originalSend(target, method, params);
    });
    mock.nativePort.postMessage.mockImplementation(bridge.handleIncomingBridgeMessage);
    const disconnect = bridge.attachBridgeWriter(mock.emitNativeMessage);
    const requester = { actorAccountId: accountId, custodianAccountId: accountId };
    const url = 'https://example.test/';
    const open = (viewId: string, phone: boolean) => broker.dispatchCommand({
      kind: 'openView', commandId: viewId, browserSessionId: 'browser-session',
      viewId, platform: 'web', focus: true, engineOverride: 'userBrowser',
      target: { kind: 'externalUrl', targetId: viewId, url },
      ...(phone ? { emulation: { kind: 'preset', presetId: 'phone' } } as const : {}),
    }, { requester });
    try {
      await controller.init();
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      await expect(open('plain', false)).resolves.toMatchObject({ status: 'dispatched' });
      expect(steps.filter(step => step.startsWith('create:') || step.startsWith('navigate:'))).toEqual(['create:' + url]);
      steps.length = 0;
      await expect(open('phone', true)).resolves.toMatchObject({ status: 'dispatched' });
      expect(steps.filter(step => step !== 'Emulation.setFocusEmulationEnabled')).toEqual([
        'create:about:blank', 'attach', 'Emulation.setUserAgentOverride', 'Emulation.setTouchEmulationEnabled',
        'Emulation.setDeviceMetricsOverride', 'navigate:' + url,
      ]);
      expect(broker.listViews('browser-session', { requester })).toMatchObject([
        { viewId: 'plain' }, { viewId: 'phone' },
      ]);
      const currentTabs = Array.from(mock.tabs.keys());
      failAt = 'viewport';
      steps.length = 0;
      await expect(open('viewport-rejected', true)).resolves.toMatchObject({ status: 'failed' });
      expect(steps.some(step => step.startsWith('navigate:'))).toBe(false);
      expect(Array.from(mock.tabs.keys())).toEqual(currentTabs);
      failAt = 'navigation';
      steps.length = 0;
      if (cleanup === 'left open') mock.chrome.tabs.remove.mockRejectedValueOnce(new Error('Chrome refused to close the tab'));
      const execute = createBrowserDaemonRuntimeActionExecutor({
        control: createBrowserDaemonControlRoutes({ broker }),
        featureGate: { isEnabled: () => true, refresh: async () => {} },
      });
      const output = await execute({
        actionId: 'browser.view.open',
        input: { kind: 'openView', commandId: 'unreachable', browserSessionId: 'browser-session',
          viewId: 'unreachable', platform: 'web', focus: true, engineOverride: 'userBrowser',
          target: { kind: 'externalUrl', targetId: 'unreachable', url }, emulation: { kind: 'preset', presetId: 'phone' } },
        context: { authenticatedLocalRootCustody: {
          accountId, machineId: 'browser-machine', installationId: 'browser-installation', serverIdentityId: 'browser-home',
        } },
      });
      const { BrowserCommandDispatchResultV1Schema } = await import('@happier-dev/protocol/browser/control/v1');
      const result = BrowserCommandDispatchResultV1Schema.parse(output);
      expect(result).toMatchObject({ status: 'failed', commandId: 'unreachable',
        error: { code: 'bridge_command_failed', message: expect.stringContaining('net::ERR_NAME_NOT_RESOLVED') } });
      expect(steps.filter(step => step.startsWith('navigate:'))).toEqual(['navigate:' + url]);
      if (cleanup === 'left open') {
        expect(Array.from(mock.tabs.keys())).toHaveLength(currentTabs.length + 1);
        const survivor = broker.listViews('browser-session', { requester }).find(view => !['plain', 'phone'].includes(view.viewId));
        expect(survivor).toBeDefined();
        expect(result).toMatchObject({ cleanupFailure: { viewId: survivor!.viewId, error: { code: 'tab_still_open' } } });
        await expect(broker.dispatchCommand({ kind: 'closeView', commandId: 'close-survivor',
          browserSessionId: 'browser-session', viewId: survivor!.viewId }, { requester })).resolves.toMatchObject({ status: 'dispatched' });
      } else {
        expect(result.cleanupFailure).toBeUndefined();
      }
      expect(Array.from(mock.tabs.keys())).toEqual(currentTabs);
      expect(broker.listViews('browser-session', { requester })).toMatchObject([
        { viewId: 'plain' }, { viewId: 'phone' },
      ]);
    } finally {
      controller.disconnect(); disconnect(); unregister(); adapter.dispose(); bridge.dispose();
    }
  });

  it('removes a newly created phone tab when Open is aborted during stalled navigation', async () => {
    const accountId = 'browser-owner';
    const mock = createMockChrome();
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: accountId });
    const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: accountId });
    const broker = createBrowserDaemonControlBroker();
    const unregister = broker.registerAdapter(adapter);
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    const abort = new AbortController();
    const requester = { actorAccountId: accountId, custodianAccountId: accountId };
    let navigationStarted!: () => void;
    const navigating = new Promise<void>(resolve => { navigationStarted = resolve; });
    let finishNavigation!: () => void;
    const navigation = new Promise<void>(resolve => { finishNavigation = resolve; });
    let navigationPending = false;
    const send = mock.chrome.debugger.sendCommand.getMockImplementation()!;
    mock.chrome.debugger.sendCommand.mockImplementation(async (target, method, params) => {
      if (target.tabId === 11 && method === 'Page.navigate') {
        navigationPending = true;
        navigationStarted();
        await navigation;
        navigationPending = false;
        return { errorText: 'net::ERR_ABORTED' };
      }
      // Chromium queues Page.enable behind this navigation, while tabs.remove can still close it.
      if (target.tabId === 11 && method === 'Page.enable' && navigationPending) await navigation;
      if (method === 'Runtime.evaluate') return { result: { value: 'Mozilla/5.0 Chrome/130.0.0.0' } };
      return send(target, method, params);
    });
    mock.nativePort.postMessage.mockImplementation(bridge.handleIncomingBridgeMessage);
    const disconnect = bridge.attachBridgeWriter(mock.emitNativeMessage);
    const open = (viewId: string, phone: boolean, signal?: AbortSignal) => broker.dispatchCommand({
      kind: 'openView', commandId: viewId, browserSessionId: 'browser-session',
      viewId, platform: 'web', focus: true, engineOverride: 'userBrowser',
      target: { kind: 'externalUrl', targetId: viewId, url: 'https://example.test/' },
      ...(phone ? { emulation: { kind: 'preset', presetId: 'phone' } } as const : {}),
    }, { requester, signal });
    let opening: ReturnType<typeof open> | undefined;
    try {
      await controller.init();
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      await expect(open('unaffected', false)).resolves.toMatchObject({ status: 'dispatched' });
      opening = open('stalled', true, abort.signal);
      await navigating;
      abort.abort();
      await vi.waitFor(() => expect([...mock.tabs.keys()]).toEqual([10]));
      await expect(opening).resolves.toMatchObject({ status: 'failed' });
      expect(broker.listViews('browser-session', { requester })).toMatchObject([{ viewId: 'unaffected' }]);
    } finally {
      finishNavigation();
      await opening;
      controller.disconnect(); disconnect(); unregister(); adapter.dispose(); bridge.dispose();
    }
  });

  it.each(['cancel', 'abort'] as const)('settles an interrupted open during debugger setup (%s)', async (interruption) => {
    const accountId = 'browser-owner';
    const mock = createMockChrome();
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: accountId });
    const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: accountId });
    const broker = createBrowserDaemonControlBroker();
    const unregister = broker.registerAdapter(adapter);
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    let finishSetup!: () => void;
    const setup = new Promise<void>(resolve => { finishSetup = resolve; });
    const originalSend = mock.chrome.debugger.sendCommand.getMockImplementation()!;
    mock.chrome.debugger.sendCommand.mockImplementation(async (target, method) => {
      if (target.tabId === 11 && method === 'Runtime.enable') await setup;
      return originalSend(target, method);
    });
    mock.nativePort.postMessage.mockImplementation(bridge.handleIncomingBridgeMessage);
    const disconnect = bridge.attachBridgeWriter(mock.emitNativeMessage);
    const abort = new AbortController();
    const requester = { actorAccountId: accountId, custodianAccountId: accountId };
    const open = (viewId: string, signal?: AbortSignal) => broker.dispatchCommand({
      kind: 'openView', commandId: viewId, browserSessionId: 'browser-session',
      viewId, platform: 'web', focus: true, engineOverride: 'userBrowser',
      target: { kind: 'externalUrl', targetId: viewId, url: 'https://example.test/' },
    }, { requester, signal });
    try {
      await controller.init();
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      await expect(open('unaffected')).resolves.toMatchObject({ status: 'dispatched' });
      const opening = open('interrupted', abort.signal);
      await vi.waitFor(() => expect(mock.chrome.debugger.sendCommand).toHaveBeenCalledWith(
        { tabId: 11 }, 'Runtime.enable', {},
      ));
      if (interruption === 'abort') {
        abort.abort();
        await expect(opening).resolves.toMatchObject({ status: 'failed' });
      } else {
        mock.emitDebuggerDetach(11, 'canceled_by_user');
      }
      finishSetup();
      await expect(opening).resolves.toMatchObject(interruption === 'cancel'
        ? { status: 'failed', error: { code: 'user_revoked' } }
        : { status: 'failed', error: { code: 'request_aborted' } });
      if (interruption === 'abort') expect(await opening).not.toHaveProperty('completion');
      await vi.waitFor(() => {
        expect([...controller.getAttachedTabs().keys()]).toEqual([10]);
        expect(mock.tabs.has(11)).toBe(interruption === 'cancel');
      });
      expect(bridge.readAttachedTabCount()).toBe(1);
      expect(broker.listViews('browser-session', { requester })).toMatchObject([{ viewId: 'unaffected' }]);
    } finally {
      finishSetup();
      controller.disconnect(); disconnect(); unregister(); adapter.dispose(); bridge.dispose();
    }
  });

  it.each([
    ['target_closed', 'debugger_detached'],
    ['canceled_by_user', 'user_revoked'],
  ] as const)('preserves %s during Attach as a typed public Action result', async (reason, errorCode) => {
    const { BrowserBridgeAttachTabResultV1Schema } = await import('@happier-dev/protocol/actions/browserBridgeActions');
    const accountId = 'browser-owner';
    const mock = createMockChrome();
    for (const id of [77, 78]) mock.tabs.set(id, { id, url: 'https://example.test/', title: 'Page', groupId: -1, windowId: 1 });
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: accountId });
    const actions = createExtensionBridgeActionHandler({ bridge, custodianAccountId: accountId, featureGate: { isEnabled: () => true } });
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    const context = { authenticatedLocalRootCustody: {
      accountId, machineId: 'browser-machine', installationId: 'browser-installation', serverIdentityId: 'browser-home',
    } };
    let finishSetup!: () => void;
    const setup = new Promise<void>(resolve => { finishSetup = resolve; });
    const originalSend = mock.chrome.debugger.sendCommand.getMockImplementation()!;
    mock.chrome.debugger.sendCommand.mockImplementation(async (target, method) => {
      if (target.tabId === 77 && method === 'Runtime.enable') await setup;
      return originalSend(target, method);
    });
    mock.nativePort.postMessage.mockImplementation(bridge.handleIncomingBridgeMessage);
    const disconnect = bridge.attachBridgeWriter(mock.emitNativeMessage);
    const attach = (tabId: number) => actions.execute('browser.bridge.attachTab', { browserSessionId: 'browser-session', tabId }, context);
    try {
      await controller.init();
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      const opening = attach(77);
      await vi.waitFor(() => expect(mock.chrome.debugger.sendCommand).toHaveBeenCalledWith(
        { tabId: 77 }, 'Runtime.enable', {},
      ));
      mock.emitDebuggerDetach(77, reason);
      finishSetup();
      const result = await opening;
      await expect(attach(78)).resolves.toMatchObject({ status: 'attached' });
      expect(BrowserBridgeAttachTabResultV1Schema.parse(result)).toMatchObject({ status: 'failed', errorCode });
    } finally {
      finishSetup();
      controller.disconnect(); disconnect(); actions.dispose(); bridge.dispose();
    }
  });

  it('keeps both attached tabs reachable after reconnect when they request the same view', async () => {
    const accountId = 'browser-owner';
    const mock = createMockChrome();
    for (const id of [77, 78]) mock.tabs.set(id, { id, url: 'https://example.test/', title: 'Page', groupId: -1, windowId: 1 });
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: accountId });
    const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: accountId });
    const broker = createBrowserDaemonControlBroker();
    const unregister = broker.registerAdapter(adapter);
    const actions = createExtensionBridgeActionHandler({ bridge, adapter, custodianAccountId: accountId, featureGate: { isEnabled: () => true } });
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    const browserSessionId = 'browser-session';
    const viewId = 'shared-view';
    const requester = { actorAccountId: accountId, custodianAccountId: accountId };
    const context = { authenticatedLocalRootCustody: {
      accountId, machineId: 'browser-machine', installationId: 'browser-installation', serverIdentityId: 'browser-home',
    } };
    const connect = (id: string) => {
      mock.nativePort.postMessage.mockImplementation(frame => bridge.handleIncomingBridgeMessage(frame, id));
      return bridge.attachBridgeWriter(mock.emitNativeMessage, { id, close: mock.emitNativeDisconnect });
    };
    let disconnect = connect('first');
    const close = (id: string) => broker.dispatchCommand({
      kind: 'closeView', commandId: id, browserSessionId, viewId: id,
    }, { requester });
    try {
      await controller.init();
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      await expect(actions.execute('browser.bridge.attachTab', { browserSessionId, tabId: 77, viewId }, context))
        .resolves.toMatchObject({ status: 'attached' });
      expect(broker.listViews(browserSessionId, { requester }).map(view => view.viewId)).toEqual([viewId]);
      await expect(actions.execute('browser.bridge.attachTab', { browserSessionId, tabId: 78, viewId }, context))
        .resolves.toMatchObject({ status: 'attached' });
      const views = broker.listViews(browserSessionId, { requester });
      expect(views).toHaveLength(2);
      const secondViewId = views.find(view => view.viewId !== viewId)!.viewId;
      disconnect();
      disconnect = connect('second');
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      await expect(close(viewId)).resolves.toMatchObject({ status: 'dispatched' });
      expect([...controller.getAttachedTabs().keys()]).toEqual([78]);
      expect(broker.ownsView({ browserSessionId, viewId: secondViewId })).toBe(true);
      disconnect();
      disconnect = connect('third');
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      expect(broker.ownsView({ browserSessionId, viewId: secondViewId })).toBe(true);
      await expect(close(secondViewId)).resolves.toMatchObject({ status: 'dispatched' });
      expect([...mock.tabs.keys()]).toEqual([77, 78]);
      expect(controller.getAttachedTabs().size).toBe(0);
      expect(bridge.readAttachedTabCount()).toBe(0);
    } finally {
      controller.disconnect(); disconnect(); actions.dispose(); unregister(); adapter.dispose(); bridge.dispose();
    }
  });

  it.each([[77, 78], [78, 77]])('gives two tabs of the same name back their own addresses at Hand back, Cancel heard for %i first', async (...cancelled) => {
    const accountId = 'browser-owner';
    const mock = createMockChrome();
    for (const id of [77, 78]) mock.tabs.set(id, { id, url: 'https://example.test/', title: 'Page', groupId: -1, windowId: 1 });
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: accountId });
    const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: accountId,
      featureGate: { isEnabled: () => true },
      readSessionBrowserPolicy: async sessionId => ({ sessionId, userBrowserExtension: 'allow' }) });
    const broker = createBrowserDaemonControlBroker();
    const unregister = broker.registerAdapter(adapter);
    const actions = createExtensionBridgeActionHandler({ bridge, adapter, custodianAccountId: accountId, featureGate: { isEnabled: () => true } });
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    const browserSessionId = 'browser-session';
    const viewId = 'shared-view';
    const requester = { actorAccountId: accountId, custodianAccountId: accountId };
    const context = { authenticatedLocalRootCustody: {
      accountId, machineId: 'browser-machine', installationId: 'browser-installation', serverIdentityId: 'browser-home',
    } };
    const send = mock.nativePort.postMessage.getMockImplementation()!;
    mock.nativePort.postMessage.mockImplementation(frame => { bridge.handleIncomingBridgeMessage(frame); send(frame); });
    const disconnect = bridge.attachBridgeWriter(mock.emitNativeMessage, { id: 'native-browser', close: () => {} });
    try {
      await controller.init();
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      for (const tabId of [77, 78]) {
        await expect(actions.execute('browser.bridge.attachTab', { browserSessionId, tabId, viewId }, context))
          .resolves.toMatchObject({ status: 'attached' });
      }
      const views = broker.listViews(browserSessionId, { requester }).map(view => view.viewId);
      expect(views).toHaveLength(2);
      for (const tabId of cancelled) mock.emitDebuggerDetach(tabId, 'canceled_by_user');
      await vi.waitFor(() => expect(views.some(id => broker.ownsView({ browserSessionId, viewId: id }))).toBe(false));
      await expect(mock.sendPopupMessage({ kind: 'popup_handback', groupKey: browserSessionId })).resolves.toMatchObject({ ok: true });
      const navigated = () => (mock.chrome.debugger.sendCommand.mock.calls as readonly (readonly unknown[])[])
        .filter(([, method]) => method === 'Page.navigate').at(-1);
      for (const [index, id] of [viewId, views.find(id => id !== viewId)!].entries()) {
        const url = `https://example.test/${index}`;
        await expect(broker.dispatchCommand({ kind: 'navigate', commandId: id, browserSessionId, viewId: id, url }, { requester }))
          .resolves.toMatchObject({ status: 'dispatched' });
        expect(navigated()).toEqual([{ tabId: 77 + index }, 'Page.navigate', expect.objectContaining({ url })]);
      }
    } finally {
      controller.disconnect(); disconnect(); actions.dispose(); unregister(); adapter.dispose(); bridge.dispose();
    }
  });

  it('keeps a filled Chrome tab and its new child tabs confidential through rebinding', async () => {
    const accountId = 'browser-owner';
    const browserSessionId = 'browser-session';
    const requester = { actorAccountId: accountId, custodianAccountId: accountId };
    const context = { authenticatedLocalRootCustody: {
      accountId, machineId: 'browser-machine', installationId: 'browser-installation', serverIdentityId: 'browser-home',
    } };
    const mock = createMockChrome();
    const origin = 'https://example.test';
    const secret = 'fixture-saved-secret';
    for (const id of [77, 78]) mock.tabs.set(id, { id, url: origin + '/', title: 'Page', groupId: -1, windowId: 1 });
    const sendCommand = mock.chrome.debugger.sendCommand.getMockImplementation()!;
    const inserted: unknown[] = [];
    let markerAtDelivery: Record<string, unknown> = {};
    let captureCount = 0;
    let fieldIsCurrent = true;
    mock.chrome.debugger.sendCommand.mockImplementation(async (target, method, params) => {
      switch (method) {
        case 'Page.getFrameTree':
          return { frameTree: { frame: { id: 'main-frame', loaderId: 'document', securityOrigin: origin, url: mock.tabs.get(target.tabId)?.url ?? origin + '/' } } };
        case 'Runtime.evaluate':
          return { result: params?.returnByValue === false ? { objectId: 'field' } : { value: false } };
        case 'DOM.describeNode':
          return { node: { backendNodeId: 41 } };
        case 'Runtime.callFunctionOn':
          return { result: { value: String(params?.functionDeclaration).includes('this.ownerDocument') ? fieldIsCurrent : '#login' } };
        case 'DOMSnapshot.captureSnapshot':
          captureCount++;
          return createSnapshotMaskingFixture();
        case 'Input.insertText':
          markerAtDelivery = await mock.chrome.storage.session.get(null);
          inserted.push(params?.text);
          return { echoed: params?.text }; // The confidential acknowledgement must carry no CDP payload.
        default:
          return sendCommand(target, method, params);
      }
    });
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    let controller = createExtensionController(mock.chrome);
    let nativeConnection = 0;
    let requestId = 0;
    const framesCarryingText: unknown[] = [];
    const send = mock.nativePort.postMessage.getMockImplementation()!;
    function newDaemon() {
      const owners = createBrowserAutomationOwnerRegistry();
      const bridge = createExtensionCdpControlTransport({ custodianAccountId: accountId });
      const adapter = createExtensionBridgeControlAdapter({
        bridge, custodianAccountId: accountId, resolveInputControl: owners.getInputControl,
        restoreConfidentiality: owners.restoreConfidentiality,
        featureGate: { isEnabled: () => true },
        readSessionBrowserPolicy: async sessionId => ({ sessionId, userBrowserExtension: 'allow' }),
      });
      const broker = createBrowserDaemonControlBroker();
      const unregister = broker.registerAdapter(adapter);
      const actions = createExtensionBridgeActionHandler({ bridge, adapter, custodianAccountId: accountId, featureGate: { isEnabled: () => true } });
      const transport = createControlAdapterAutomationTransport({
        adapter, contextCapture: adapter.contextCapture, browserContext: createSnapshotCaptureTestRoutes(adapter.contextCapture),
      });
      const automation = createBrowserAutomationDaemonService({
        adapter: createBrowserAutomationCdpAdapter({ transport }), owners, subscribeViewLifecycle: adapter.subscribeViewLifecycle,
      });
      const execute = createBrowserDaemonRuntimeActionExecutor({
        control: createBrowserDaemonControlRoutes({ broker }),
        featureGate: { isEnabled: () => true, refresh: async () => {} },
      });
      return {
        broker, actions, automation, transport,
        listViews: () => execute({
          actionId: 'browser.view.list', input: { browserSessionId, machineId: 'browser-machine' }, context,
        }),
        connect() {
          const id = `native-${++nativeConnection}`;
          mock.nativePort.postMessage.mockImplementation(frame => { bridge.handleIncomingBridgeMessage(frame, id); send(frame); });
          return bridge.attachBridgeWriter(frame => {
            if (JSON.stringify(frame).includes(secret)) framesCarryingText.push([frame.kind, frame.method]);
            mock.emitNativeMessage(frame);
          }, { id, close: mock.emitNativeDisconnect });
        },
        dispose() { automation.dispose(); actions.dispose(); unregister(); adapter.dispose(); bridge.dispose(); },
      };
    }
    const filledView = { browserSessionId, viewId: 'held-tab' };
    const siblingView = { browserSessionId, viewId: 'ordinary-tab' };
    let daemon = newDaemon();
    let disconnect = daemon.connect();
    const popupConnect = () => mock.sendPopupMessage({ kind: 'popup_connect' });
    const attach = (tabId: number, viewId: string) =>
      daemon.actions.execute('browser.bridge.attachTab', { browserSessionId, tabId, viewId }, context);
    const snapshot = (view: typeof filledView) => daemon.automation.execute({
      v: 1, ...view, automationRequestId: `snapshot-${++requestId}`, requestedBy: 'agent',
      requesterRef: { kind: 'agent', id: 'agent' }, actionKind: 'snapshot', payload: {},
      navigationGeneration: daemon.transport.getNavigationGeneration?.(view) ?? 0, timeoutMs: 10_000,
    });
    async function expectHeld(stage: string, view = filledView) {
      expect(daemon.broker.ownsView(view), stage).toBe(true);
      const before = captureCount;
      await expect.soft(snapshot(view), stage).resolves.toMatchObject({ status: 'failed', errorCode: 'policy_denied' });
      expect.soft(captureCount, stage).toBe(before);
    }
    async function expectAddressHidden(stage: string, view = filledView) {
      const listing = await daemon.listViews();
      expect(listing, stage).toMatchObject({ views: expect.arrayContaining([expect.objectContaining(view)]) });
      expect.soft(JSON.stringify(listing), stage).not.toContain(secret);
    }
    function openFromTab(id: number, openerTabId: number, groupId: number, url = origin + '/popup', title = 'Popup') {
      mock.emitTabCreated({ id, openerTabId, groupId, url, title, windowId: 1 });
      if (groupId >= 0) mock.emitTabUpdated(id, { groupId });
    }
    async function joinedView(tabId: number) {
      const view = await vi.waitFor(() => {
        const viewId = (controller.getAttachedTabs().get(tabId) as { viewId?: string } | undefined)?.viewId;
        if (!viewId || !daemon.broker.ownsView({ browserSessionId, viewId })) throw new Error('Expected attached Chrome tab');
        return { browserSessionId, viewId };
      });
      return view;
    }
    try {
      await controller.init();
      await popupConnect();
      await expect(attach(77, filledView.viewId)).resolves.toMatchObject({ status: 'attached' });
      await expect(attach(78, siblingView.viewId)).resolves.toMatchObject({ status: 'attached' });
      await expect(snapshot(filledView)).resolves.toMatchObject({ status: 'succeeded' });
      const field = await daemon.transport.readFocusedCredentialTarget?.(filledView);
      if (!field) throw new Error('Expected the installed Chrome field to be offered');
      const fill = await daemon.automation.prepareConfidentialFill({
        ...field, serverId: 'browser-home', sessionId: 'session', machineId: 'browser-machine', purpose: 'Sign in',
      });
      if ('status' in fill) throw new Error('Expected the reviewed field to be fillable');
      mock.chrome.storage.session.set.mockRejectedValueOnce(new Error('Chrome session storage unavailable'));
      expect(await fill.fill(new TextEncoder().encode(secret))).not.toMatchObject({ status: 'filled' });
      await fill.finish();
      expect(inserted).toEqual([]);
      expect(framesCarryingText.splice(0)).toEqual([['cdp_command', 'Input.insertText']]);
      await expectHeld('after the marker write failed');

      mock.emitDebuggerDetach(77, 'canceled_by_user');
      await vi.waitFor(() => expect(daemon.broker.ownsView(filledView)).toBe(false));
      await expect(mock.sendPopupMessage({ kind: 'popup_handback', groupKey: browserSessionId })).resolves.toMatchObject({ ok: true });
      const restoredField = await daemon.transport.readFocusedCredentialTarget?.(filledView);
      if (!restoredField) throw new Error('Expected the field after explicit Hand back');
      const retryFill = await daemon.automation.prepareConfidentialFill({
        ...restoredField, serverId: 'browser-home', sessionId: 'session', machineId: 'browser-machine', purpose: 'Sign in',
      });
      if ('status' in retryFill) throw new Error('Expected to review the field again');
      await expect(retryFill.fill(new TextEncoder().encode(secret))).resolves.toEqual({ status: 'filled', code: 'filled' });
      await retryFill.finish();
      expect(inserted).toEqual([secret]);
      const mark = Object.keys(markerAtDelivery).find(key => markerAtDelivery[key] === true);
      expect.soft(mark, 'a flag already persisted when CDP received the text').toBeDefined();
      await expectHeld('after fill');
      const extensionRecords = {
        messages: mock.postedNativeMessages, sessionWrites: mock.chrome.storage.session.set.mock.calls,
        localWrites: mock.chrome.storage.local.set.mock.calls,
      };
      expect(framesCarryingText).toEqual([['cdp_command', 'Input.insertText']]);
      expect.soft(JSON.stringify(extensionRecords).includes(secret), 'extension messages and stored records exclude the text').toBe(false);

      disconnect();
      disconnect = daemon.connect();
      await popupConnect();
      await expectHeld('native reconnect');

      disconnect();
      daemon.dispose();
      daemon = newDaemon();
      disconnect = daemon.connect();
      await popupConnect();
      await expectHeld('new daemon with the same extension');

      disconnect();
      mock.stopWorker();
      controller = createExtensionController(mock.chrome);
      disconnect = daemon.connect();
      await controller.init();
      await popupConnect();
      await expectHeld('resumed extension worker');
      const reboundField = await daemon.transport.readFocusedCredentialTarget?.(filledView);
      if (!reboundField) throw new Error('Expected the same field on the rebound view');
      const retry = await daemon.automation.prepareConfidentialFill({
        ...reboundField, serverId: 'browser-home',
        sessionId: 'session', machineId: 'browser-machine', purpose: 'Sign in',
      });
      if ('status' in retry) throw new Error('Expected the held view to admit a reviewed fill');
      fieldIsCurrent = false;
      await expect(retry.fill(new TextEncoder().encode(secret))).resolves.toEqual({ status: 'refused', code: 'target_changed' });
      await retry.finish();
      fieldIsCurrent = true;
      expect(inserted).toEqual([secret]);
      await expectHeld('failed second fill cannot clear the restored hold');

      const submittedAddress = origin + '/login?password=' + secret;
      mock.tabs.get(77)!.url = submittedAddress;
      mock.emitDebuggerEvent(77, 'Page.frameNavigated', {
        frame: { id: 'main-frame', loaderId: 'get-result', securityOrigin: origin, url: submittedAddress },
      });
      await expectAddressHidden('address from a GET submit on an already bound view');
      mock.emitDebuggerDetach(77, 'canceled_by_user');
      await vi.waitFor(() => expect(daemon.broker.ownsView(filledView)).toBe(false));
      await expect(mock.sendPopupMessage({ kind: 'popup_handback', groupKey: browserSessionId })).resolves.toMatchObject({ ok: true });
      await expectHeld('Chrome Cancel and Hand back');
      await expectAddressHidden('GET result after Chrome Cancel and Hand back');
      mock.tabs.get(77)!.url = origin + '/';
      await expect(daemon.broker.dispatchCommand({ kind: 'focusView', commandId: 'person-focus', ...filledView }, { requester }))
        .resolves.toMatchObject({ status: 'dispatched' });
      expect(mock.chrome.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 77 }, 'Page.bringToFront', {});

      await expect(daemon.broker.dispatchCommand({ kind: 'closeView', commandId: 'close-held', ...filledView }, { requester }))
        .resolves.toMatchObject({ status: 'dispatched' });
      expect(mock.tabs.has(77)).toBe(true);
      await expect(attach(77, filledView.viewId)).resolves.toMatchObject({ status: 'attached' });
      await expectHeld('Close borrowed view and attach');

      await expect(daemon.actions.execute('browser.bridge.detachAll', {}, context)).resolves.toMatchObject({ status: 'detached' });
      await expect(attach(77, filledView.viewId)).resolves.toMatchObject({ status: 'attached' });
      await expectHeld('Detach all and attach');
      await expect(attach(78, siblingView.viewId)).resolves.toMatchObject({ status: 'attached' });
      await expect(snapshot(siblingView)).resolves.toMatchObject({ status: 'succeeded' });

      const groupId = mock.tabs.get(77)!.groupId;
      openFromTab(79, 77, groupId, submittedAddress);
      const groupPopup = await joinedView(79);
      await expectHeld('held opener and group attachment', groupPopup);
      await expectAddressHidden('held group popup address', groupPopup);

      openFromTab(80, 77, -1, submittedAddress);
      const directPopup = { browserSessionId, viewId: 'explicit-popup' };
      await expect(attach(80, directPopup.viewId)).resolves.toMatchObject({ status: 'attached' });
      await expectHeld('held opener and explicit attachment', directPopup);
      await expectAddressHidden('held explicitly attached popup address', directPopup);

      // Chrome names a page without a title after its address.
      mock.chrome.storage.session.set.mockRejectedValueOnce(new Error('Chrome session storage unavailable'));
      openFromTab(82, 77, groupId, submittedAddress, submittedAddress);
      const skippedHeldTab = await vi.waitFor(async () => {
        const status = await daemon.actions.execute('browser.bridge.status', {}, context);
        expect(status).toMatchObject({ groups: expect.arrayContaining([
          expect.objectContaining({ skippedTabs: expect.arrayContaining([expect.objectContaining({ tabId: 82 })]) }),
        ]) });
        return JSON.stringify(status);
      });
      expect.soft(skippedHeldTab, 'title of a held tab that could not join').not.toContain(secret);
      expect(mock.chrome.debugger.attach).not.toHaveBeenCalledWith({ tabId: 82 }, '1.3');
      const recoveredChild = { browserSessionId, viewId: 'explicit-child-retry' };
      await expect(attach(82, recoveredChild.viewId)).resolves.toMatchObject({ status: 'attached' });
      await expectHeld('held child after explicit attachment retry', recoveredChild);

      openFromTab(81, 78, groupId);
      await expect(snapshot(await joinedView(81))).resolves.toMatchObject({ status: 'succeeded' });

      const agentView = { browserSessionId, viewId: 'agent-opened' };
      await expect(daemon.broker.dispatchCommand({
        kind: 'openView', commandId: 'agent-opened', ...agentView, platform: 'desktop',
        focus: false, engineOverride: 'userBrowser',
        target: { kind: 'externalUrl', targetId: 'agent-opened', url: origin + '/agent' },
      }, { requester })).resolves.toMatchObject({ status: 'dispatched' });
      await expect(snapshot(agentView)).resolves.toMatchObject({ status: 'succeeded' });

      mock.emitTabRemoved(77);
      await vi.waitFor(async () => {
        const records = await mock.chrome.storage.session.get(null);
        if (mark) expect(records[mark]).toBeUndefined();
      });
    } finally {
      controller.disconnect(); disconnect(); daemon.dispose();
    }
  });

  it('keeps the identity of unnamed attached tabs through new Native Messaging connections', async () => {
    const accountId = 'browser-owner';
    const browserSessionId = 'browser-session';
    const mock = createMockChrome();
    for (const id of [77, 78]) mock.tabs.set(id, { id, url: `https://example.test/${id}`, title: 'Page', groupId: -1, windowId: 1 });
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: accountId });
    const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: accountId });
    const broker = createBrowserDaemonControlBroker();
    const unregister = broker.registerAdapter(adapter);
    const actions = createExtensionBridgeActionHandler({ bridge, adapter, custodianAccountId: accountId, featureGate: { isEnabled: () => true } });
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    const requester = { actorAccountId: accountId, custodianAccountId: accountId };
    const context = { authenticatedLocalRootCustody: {
      accountId, machineId: 'browser-machine', installationId: 'browser-installation', serverIdentityId: 'browser-home',
    } };
    const connect = (id: string) => {
      mock.nativePort.postMessage.mockImplementation(frame => bridge.handleIncomingBridgeMessage(frame, id));
      return bridge.attachBridgeWriter(mock.emitNativeMessage, { id, close: mock.emitNativeDisconnect });
    };
    let disconnect = connect('first');
    const viewIds = () => broker.listViews(browserSessionId, { requester }).map(view => view.viewId).sort();
    try {
      await controller.init();
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      for (const tabId of [77, 78]) {
        await expect(actions.execute('browser.bridge.attachTab', { browserSessionId, tabId }, context))
          .resolves.toMatchObject({ status: 'attached' });
      }
      const original = viewIds();
      expect(original).toHaveLength(2);
      for (const id of ['second', 'third']) {
        disconnect();
        disconnect = connect(id);
        await mock.sendPopupMessage({ kind: 'popup_connect' });
        expect(viewIds()).toEqual(original);
        expect(original.every(viewId => broker.ownsView({ browserSessionId, viewId }))).toBe(true);
      }
    } finally {
      controller.disconnect(); disconnect(); actions.dispose(); unregister(); adapter.dispose(); bridge.dispose();
    }
  });

  it('reports the live tab group to Browser status and restores it on native reconnect', async () => {
    const accountId = 'browser-owner';
    const sessionId = 'design-session';
    const mock = createMockChrome();
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: accountId });
    const actions = createExtensionBridgeActionHandler({ bridge, custodianAccountId: accountId, featureGate: { isEnabled: () => true } });
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    const status = () => actions.execute('browser.bridge.status', {}, {
      authenticatedLocalRootCustody: {
        accountId, machineId: 'browser-machine', installationId: 'browser-installation', serverIdentityId: 'browser-home',
      },
    });
    mock.nativePort.postMessage.mockImplementation(bridge.handleIncomingBridgeMessage);
    await controller.init();
    let disconnect = bridge.attachBridgeWriter(mock.emitNativeMessage);
    try {
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      const handle = await bridge.openPage({
        url: 'https://example.test',
        focus: false,
        browserSessionId: 'browser-surface-1',
        sessionLabel: 'Design Review',
        sessionBrowserPolicy: { sessionId },
        requester: { actorAccountId: accountId },
      });
      const tab = [...mock.tabs.values()][0]!;
      const summary = {
        attachedTabCount: 1,
        groups: [{ groupId: tab.groupId, title: 'happier · Design Review', sessionId, tabCount: 1 }],
      };
      expect(mock.groups.get(tab.groupId)?.title).toBe('happier · Design Review');
      await expect(status()).resolves.toMatchObject(summary);

      controller.disconnect();
      disconnect();
      await expect(status()).resolves.toMatchObject({ attachedTabCount: 0 });
      disconnect = bridge.attachBridgeWriter(mock.emitNativeMessage);
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      await expect(status()).resolves.toMatchObject(summary);

      await bridge.closeTab({ targetId: handle.targetId, requester: { actorAccountId: accountId } });
      await expect(status()).resolves.toMatchObject({ attachedTabCount: 0 });
      expect(await status()).not.toHaveProperty('groups');
    } finally {
      controller.disconnect();
      disconnect();
      actions.dispose();
      bridge.dispose();
    }
  });

  it('refuses a disallowed existing tab before grouping it and preserves the refusal in the attach Action', async () => {
    const accountId = 'browser-owner';
    const mock = createMockChrome();
    mock.tabs.set(77, { id: 77, url: 'file:///browser-fixture.html', title: 'Local fixture', groupId: -1, windowId: 1 });
    mock.tabs.set(78, { id: 78, url: 'https://example.test/', title: 'Ordinary page', groupId: -1, windowId: 1 });
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: accountId });
    const actions = createExtensionBridgeActionHandler({ bridge, custodianAccountId: accountId, featureGate: { isEnabled: () => true } });
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const { BrowserBridgeAttachTabResultV1Schema } = await import('@happier-dev/protocol/actions/browserBridgeActions');
    const controller = createExtensionController(mock.chrome);
    const attach = (tabId: number) => actions.execute('browser.bridge.attachTab', {
      browserSessionId: 'browser-session',
      tabId,
    }, {
      authenticatedLocalRootCustody: {
        accountId, machineId: 'browser-machine', installationId: 'browser-installation', serverIdentityId: 'browser-home',
      },
    });
    mock.nativePort.postMessage.mockImplementation(bridge.handleIncomingBridgeMessage);
    await controller.init();
    const disconnect = bridge.attachBridgeWriter(mock.emitNativeMessage);
    try {
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      const refused = BrowserBridgeAttachTabResultV1Schema.parse(await attach(77));
      expect(refused).toMatchObject({ status: 'failed', errorCode: 'url_scheme_blocked' });
      expect(mock.tabs.get(77)?.groupId).toBe(-1);
      expect(mock.chrome.tabs.group).not.toHaveBeenCalled();
      expect(mock.chrome.debugger.attach).not.toHaveBeenCalled();

      const attached = BrowserBridgeAttachTabResultV1Schema.parse(await attach(78));
      expect(attached).toMatchObject({ status: 'attached', mine: false });
      expect(mock.tabs.get(78)?.groupId).toBeGreaterThanOrEqual(100);
      expect(mock.chrome.debugger.attach).toHaveBeenCalledWith({ tabId: 78 }, '1.3');
    } finally {
      controller.disconnect();
      disconnect();
      actions.dispose();
      bridge.dispose();
    }
  });

  it('opens mine=true tab in happier · <session>, enables focus emulation, manages alarms only while attached, and closes mine=true tab', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    // Zero alarms while idle (0 attached tabs)
    expect(mock.alarms.size).toBe(0);

    // Open tab via native message
    await controller.handleNativeMessage({
      kind: 'open_tab',
      requestId: 'req-1',
      url: 'https://example.com',
      focus: false,
      sessionLabel: 'main',
    });

    expect(mock.chrome.tabs.create).toHaveBeenCalledWith({ url: 'https://example.com', active: false });
    expect(mock.chrome.tabGroups.update).toHaveBeenCalledWith(
      expect.any(Number),
      expect.objectContaining({ title: 'happier · main' }),
    );
    expect(mock.chrome.debugger.attach).toHaveBeenCalledWith({ tabId: 10 }, '1.3');
    expect(mock.chrome.debugger.sendCommand).toHaveBeenCalledWith(
      { tabId: 10 },
      'Emulation.setFocusEmulationEnabled',
      { enabled: true },
    );
    // The attached browser uses the single one-minute keepalive cadence.
    expect([...mock.alarms.values()]).toEqual([{ periodInMinutes: 1 }]);

    // Close mine=true tab -> removes tab and clears alarm
    await controller.handleNativeMessage({
      kind: 'close_tab',
      requestId: 'req-2',
      targetId: 'tab-10',
    });

    expect(mock.chrome.debugger.detach).toHaveBeenCalledWith({ tabId: 10 });
    expect(mock.chrome.tabs.remove).toHaveBeenCalledWith(10);
    expect(mock.alarms.size).toBe(0);
  });

  it('attachTab moves existing user tab into happier · <session> with mine=false and close_tab never closes user tab', async () => {
    const mock = createMockChrome();
    mock.tabs.set(77, { id: 77, url: 'https://bank.example.com', title: 'Account', groupId: -1, windowId: 1 });

    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    await controller.handleNativeMessage({
      kind: 'attach_tab',
      requestId: 'req-attach',
      tabId: 77,
      sessionLabel: 'review',
    });

    expect(mock.tabs.get(77)?.groupId).toBeGreaterThanOrEqual(100);
    expect(mock.chrome.debugger.attach).toHaveBeenCalledWith({ tabId: 77 }, '1.3');
    expect(mock.alarms.size).toBe(1);

    const attachReply = mock.postedNativeMessages.find(
      (m) => (m as Record<string, unknown>).requestId === 'req-attach',
    ) as Record<string, unknown>;
    expect(attachReply.ok).toBe(true);
    expect((attachReply.result as Record<string, unknown>).mine).toBe(false);

    // Closing view on mine=false tab MUST ungroup & detach, NEVER chrome.tabs.remove
    await controller.handleNativeMessage({
      kind: 'close_tab',
      requestId: 'req-close-user-tab',
      targetId: 'tab-77',
    });

    expect(mock.chrome.debugger.detach).toHaveBeenCalledWith({ tabId: 77 });
    expect(mock.chrome.tabs.ungroup).toHaveBeenCalledWith(77);
    expect(mock.chrome.tabs.remove).not.toHaveBeenCalled();
    expect(mock.tabs.has(77)).toBe(true);
    expect(mock.alarms.size).toBe(0);
  });

  it('instant revocation on chrome.debugger.onDetach (Cancel infobar) notifies daemon with user_revoked and clears alarm', async () => {
    const mock = createMockChrome();
    mock.tabs.set(88, { id: 88, url: 'https://app.example.com', title: 'App', groupId: -1, windowId: 1 });

    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    await controller.handleNativeMessage({
      kind: 'attach_tab',
      requestId: 'req-88',
      tabId: 88,
      sessionLabel: 'debug',
    });
    expect(mock.alarms.size).toBe(1);

    // User clicks Chrome's native Cancel infobar
    mock.emitDebuggerDetach(88, 'canceled_by_user');
    await new Promise((r) => setTimeout(r, 10));

    expect(mock.postedNativeMessages).toContainEqual(
      expect.objectContaining({
        kind: 'tab_lifecycle',
        event: 'detached',
        targetId: 'tab-88',
        reason: 'user_revoked',
      }),
    );
    expect(mock.alarms.size).toBe(0);
  });

  it('publishes an empty native inventory when Detach all withdraws a paused-only group', async () => {
    const mock = createMockChrome();
    const tabId = 88;
    mock.tabs.set(tabId, { id: tabId, url: 'https://app.example.test', title: 'App', groupId: -1, windowId: 1 });
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    const closePopup = mock.openPopup(() => {});
    await controller.handleNativeMessage({
      kind: 'attach_tab', requestId: 'attach', tabId, sessionLabel: 'Personal tab',
    });
    mock.emitDebuggerDetach(tabId, 'canceled_by_user');
    const inventories = () => mock.postedNativeMessages.filter(message =>
      (message as { kind?: string }).kind === 'tab_groups');
    expect(inventories().at(-1)).toMatchObject({ groups: [{ tabCount: 1, pausedTabCount: 1 }] });
    expect(controller.getAttachedTabs().size).toBe(0);
    mock.postedNativeMessages.length = 0;

    await controller.handleNativeMessage({ kind: 'detach_all', requestId: 'withdraw' });

    expect(mock.postedNativeMessages).toEqual([
      expect.objectContaining({ kind: 'tab_lifecycle', event: 'detached', targetId: 'tab-88', reason: 'group_exit' }),
      { kind: 'tab_groups', groups: [] },
      { kind: 'bridge_reply', requestId: 'withdraw', ok: true, result: { detached: true } },
    ]);
    expect(mock.tabs.has(tabId)).toBe(true);
    // Repeating the operation on the still-connected browser emits no unchanged inventory.
    mock.postedNativeMessages.length = 0;
    await controller.handleNativeMessage({ kind: 'detach_all', requestId: 'repeat' });
    expect(inventories()).toEqual([]);
    closePopup();
  });

  it('publishes the cancelled target before storage cleanup and leaves another target attached', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    await controller.handleNativeMessage({ kind: 'open_tab', requestId: 'first', url: 'https://example.com/a' });
    await controller.handleNativeMessage({ kind: 'open_tab', requestId: 'second', url: 'https://example.com/b' });

    let finishStorage!: () => void;
    mock.chrome.storage.session.set.mockImplementationOnce(() => new Promise<void>(resolve => {
      finishStorage = resolve;
    }));
    try {
      mock.emitDebuggerDetach(10, 'canceled_by_user');
      expect(mock.postedNativeMessages.filter(msg => (msg as { event?: string }).event === 'detached')).toEqual([
        expect.objectContaining({ targetId: 'tab-10', reason: 'user_revoked' }),
      ]);
      expect([...controller.getAttachedTabs().keys()]).toEqual([11]);
      expect(mock.tabs.has(10)).toBe(true);
      expect(mock.alarms.size).toBe(1);
    } finally {
      finishStorage();
    }
  });

  it('settles a daemon command with user_revoked when Chrome rejects the pending command before emitting Cancel', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'owner' });
    const requester = { actorAccountId: 'owner', custodianAccountId: 'owner' };
    let handling = Promise.resolve();
    bridge.attachBridgeWriter(frame => {
      handling = controller.handleNativeMessage(frame);
    }, { id: 'test-extension', close() {} });
    mock.nativePort.postMessage.mockImplementation(message => bridge.handleIncomingBridgeMessage(message));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const first = await bridge.openPage({ requester, url: 'https://example.com/a', focus: false });
      const second = await bridge.openPage({ requester, url: 'https://example.com/b', focus: false });
      // Chromium rejects the pending API call before it emits onDetach with the reason.
      mock.chrome.debugger.sendCommand.mockRejectedValueOnce(new Error('Detached while handling command.'));
      const result = bridge.dispatchPageCommand({ ...first, requester, method: 'Page.captureScreenshot' }).catch(error => error);
      await handling;
      mock.chrome.storage.session.set.mockRejectedValueOnce(new Error('Session storage unavailable'));
      mock.emitDebuggerDetach(10, 'canceled_by_user');
      await expect(result).resolves.toMatchObject({ code: 'user_revoked' });
      await expect(bridge.dispatchPageCommand({ ...second, requester, method: 'Page.reload' })).resolves.toEqual({});
      expect(mock.tabs.has(10)).toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('attachment inventory'));
    } finally {
      warn.mockRestore();
      bridge.dispose();
    }
  });

  it('hands a cancelled tab back only when the person selects its group', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    await controller.handleNativeMessage({
      kind: 'open_tab',
      requestId: 'open',
      browserSessionId: 'browser-session',
      viewId: 'browser-view',
      sessionLabel: 'Auth refactor',
      url: 'https://example.com/a',
    });

    expect(mock.postedNativeMessages).toContainEqual(expect.objectContaining({ kind: 'hello' }));
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    mock.emitDebuggerDetach(10, 'canceled_by_user');
    await expect(mock.sendPopupMessage({ kind: 'popup_status' })).resolves.toMatchObject({
      attachedCount: 0,
      groups: [{ browserSessionId: 'browser-session', pausedTabCount: 1 }],
    });
    expect(controller.getAttachedTabs().size).toBe(0);
    await expect(mock.sendPopupMessage({ kind: 'popup_handback', groupKey: 'another-session' })).resolves.toMatchObject({
      ok: false, errorCode: 'debugger_detached',
    });
    await expect(mock.sendPopupMessage({ kind: 'popup_handback', groupKey: 'browser-session' })).resolves.toEqual({ ok: true });
    expect(mock.postedNativeMessages).toContainEqual(expect.objectContaining({
      kind: 'tab_lifecycle',
      event: 'attached',
      targetId: 'tab-10',
      browserSessionId: 'browser-session',
      viewId: 'browser-view',
      mine: true,
    }));
    expect(controller.getAttachedTabs().get(10)).toMatchObject({ mine: true, ownerSessionId: 'browser-session' });
    const status = await mock.sendPopupMessage({ kind: 'popup_status' });
    expect(status).toMatchObject({ attachedCount: 1 });
    expect((status as { groups: unknown[] }).groups[0]).not.toHaveProperty('pausedTabCount');
  });

  it('opens Happier Desktop directly from the popup through its registered protocol', () => {
    const html = readFileSync(join(EXTENSION_DIR, 'popup.html'), 'utf8');
    expect(html).toMatch(/<a\b[^>]*\bid="openHappierBtn"[^>]*\bhref="happier:\/\/\/"[^>]*>/);
  });

  it('shows the connected Machine in the popup and clears its label on disconnect', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const { derivePopupViewModel } = await import('../../../../../browser-extension/popup.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    await mock.sendPopupMessage({ kind: 'popup_connect' });
    await controller.handleNativeMessage({ kind: 'bridge_ready', machineLabel: 'Studio Mac' });
    const view = derivePopupViewModel(await mock.sendPopupMessage({ kind: 'popup_status' }), {});
    expect(view.connectionText).toContain('Studio Mac');
    await mock.sendPopupMessage({ kind: 'popup_disconnect' });
    expect(await mock.sendPopupMessage({ kind: 'popup_status' })).not.toHaveProperty('machineLabel');
  });

  it('chunks outbound native messages by UTF-8 byte length rather than UTF-16 char length', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    // 350,000 '€' chars => 350,000 UTF-16 code units (< 900 KiB), but 1,050,000 UTF-8 bytes (> 900 KiB)
    const multiByteValue = '€'.repeat(350_000);
    mock.chrome.debugger.sendCommand.mockImplementationOnce(async () => ({})); // Emulation
    mock.chrome.debugger.sendCommand.mockImplementationOnce(async () => ({})); // Runtime.enable (if called)
    mock.chrome.debugger.sendCommand.mockImplementation(async (_target: { tabId: number }, method: string) => {
      if (method === 'Runtime.evaluate') return { result: { type: 'string', value: multiByteValue } };
      return {};
    });

    await controller.handleNativeMessage({
      kind: 'open_tab',
      requestId: 'req-utf8-open',
      url: 'https://example.com',
      focus: false,
      sessionLabel: 'utf8',
    });

    mock.postedNativeMessages.length = 0;
    await controller.handleNativeMessage({
      kind: 'cdp_command',
      requestId: 'req-utf8-eval',
      targetId: 'tab-10',
      method: 'Runtime.evaluate',
      params: { expression: '1' },
    });

    const chunkFrames = mock.postedNativeMessages.filter(
      (m) => (m as Record<string, unknown>).__happierChunk === true,
    );
    expect(chunkFrames.length).toBeGreaterThan(1);
  });

  it('does not send capture_submit and returns { ok: false, cancelled: true } when element picker is cancelled', async () => {
    const mock = createMockChrome();
    mock.tabs.set(20, { id: 20, url: 'https://example.com', title: 'Example', groupId: -1, windowId: 1 });
    mock.chrome.tabs.query.mockResolvedValue([mock.tabs.get(20)!]);
    mock.chrome.scripting.executeScript.mockResolvedValueOnce([{ result: { kind: 'element', cancelled: true } }]);

    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    mock.postedNativeMessages.length = 0;

    const outcome = await controller.triggerActiveTabCapture({
      mode: 'element',
      destination: 'active_session',
    });

    expect(outcome).toEqual({ ok: false, cancelled: true });
    expect(
      mock.postedNativeMessages.filter((m) => (m as Record<string, unknown>).kind === 'capture_submit'),
    ).toHaveLength(0);
  });

  it('collects Runtime.consoleAPICalled (error) and Runtime.exceptionThrown per attached tab (capped at 50, cleared on nav/detach) for console_errors capture', async () => {
    const mock = createMockChrome();
    const tab = { id: 30, url: 'https://app.example.com', title: 'App', groupId: -1, windowId: 1 };
    mock.tabs.set(tab.id, tab);
    mock.chrome.tabs.query.mockResolvedValue([tab]);
    const emitPageEvent = (method: string, params: unknown) => {
      // Chrome delivers Page events only after enabling the domain on this debugger target.
      if (mock.chrome.debugger.sendCommand.mock.calls.some(([target, command]) =>
        target.tabId === tab.id && command === 'Page.enable')) {
        mock.emitDebuggerEvent(tab.id, method, params);
      }
    };
    mock.chrome.scripting.executeScript
      .mockResolvedValue([{ result: { kind: 'console', errors: [] } }]);

    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    await controller.handleNativeMessage({
      kind: 'attach_tab',
      requestId: 'req-console-attach',
      tabId: 30,
      sessionLabel: 'dbg',
    });

    // Emit 55 console errors + 1 exception + 1 non-error log (should be ignored)
    mock.emitDebuggerEvent(30, 'Runtime.consoleAPICalled', {
      type: 'log',
      args: [{ type: 'string', value: 'ignored info log' }],
    });
    for (let i = 0; i < 55; i += 1) {
      mock.emitDebuggerEvent(30, 'Runtime.consoleAPICalled', {
        type: 'error',
        args: [{ type: 'string', value: `err-${i}` }],
        timestamp: 1000 + i,
      });
    }
    mock.emitDebuggerEvent(30, 'Runtime.exceptionThrown', {
      timestamp: 2000,
      exceptionDetails: {
        text: 'Uncaught ReferenceError: boom is not defined',
        url: 'https://app.example.com/main.js',
        lineNumber: 42,
      },
    });

    tab.url = 'https://app.example.com#details';
    // Chrome reports loading even though the document and its console are still live.
    mock.emitTabUpdated(tab.id, { status: 'loading', url: tab.url });
    emitPageEvent('Page.navigatedWithinDocument', { frameId: 'root', url: tab.url });
    mock.emitTabUpdated(tab.id, { status: 'complete' });
    emitPageEvent('Page.frameNavigated', { frame: { id: 'child', parentId: 'root' } });
    mock.postedNativeMessages.length = 0;
    const res = await controller.triggerActiveTabCapture({
      mode: 'console_errors',
      destination: 'active_session',
    });
    expect(res).toEqual({ ok: true });

    const submit = mock.postedNativeMessages.find(
      (m) => (m as Record<string, unknown>).kind === 'capture_submit',
    ) as Record<string, unknown>;
    expect(submit).toBeDefined();
    const payload = submit.payload as { errors: Array<{ text: string }> };
    expect(payload.errors).toHaveLength(50);
    expect(payload.errors[0]?.text).toContain('ReferenceError: boom');
    expect(payload.errors.some((e) => e.text.includes('ignored info log'))).toBe(false);

    // Reloading the same address commits a new document before Chrome reports loading and complete.
    emitPageEvent('Page.frameNavigated', { frame: { id: 'root', url: 'https://app.example.com' } });
    mock.emitTabUpdated(30, { status: 'loading' });
    mock.emitTabUpdated(30, { status: 'complete' });
    mock.postedNativeMessages.length = 0;
    await controller.triggerActiveTabCapture({
      mode: 'console_errors',
      destination: 'active_session',
    });
    const afterNav = mock.postedNativeMessages.find(
      (m) => (m as Record<string, unknown>).kind === 'capture_submit',
    ) as Record<string, unknown>;
    expect((afterNav.payload as { errors: unknown[] }).errors).toHaveLength(0);

    const bridge = createExtensionCdpControlTransport();
    try {
      bridge.subscribeCaptures(capture => { captureBrowserContext(redactExtensionBridgeCapturePayload(capture)); });
      await expect(bridge.handleCaptureSubmit(afterNav)).resolves.toMatchObject({
        captured: false,
        errorCode: 'capture_console_empty',
      });

      mock.chrome.scripting.executeScript.mockResolvedValueOnce([{
        result: { kind: 'console', errors: [{ source: 'resource', text: 'HTTP 500 /data' }] },
      }]);
      mock.postedNativeMessages.length = 0;
      await controller.triggerActiveTabCapture({ mode: 'console_errors', destination: 'active_session' });
      const failedRequest = mock.postedNativeMessages.find(
        (m) => (m as Record<string, unknown>).kind === 'capture_submit',
      );
      await expect(bridge.handleCaptureSubmit(failedRequest)).resolves.toEqual({ captured: true });
    } finally {
      bridge.dispose();
      controller.disconnect();
    }
  });

  it.each([
    { newDocument: true, allowed: true },
    { newDocument: true, allowed: false },
    { newDocument: false, allowed: true },
  ])('keeps only current-document console errors during a direct group move ($newDocument, $allowed)', async ({ newDocument, allowed }) => {
    const mock = createMockChrome();
    const tab = { id: 30, url: 'https://example.com/first', title: 'Page', groupId: -1, windowId: 1 };
    mock.tabs.set(tab.id, tab);
    mock.tabs.set(31, { ...tab, id: 31 });
    mock.chrome.tabs.query.mockResolvedValue([tab]);
    mock.chrome.scripting.executeScript.mockResolvedValue([{ result: { kind: 'console', errors: [] } }]);
    let requestId: string | undefined;
    const send = mock.nativePort.postMessage.getMockImplementation()!;
    mock.nativePort.postMessage.mockImplementation(message => {
      if (message && typeof message === 'object' && 'kind' in message && message.kind === 'drag_in_authorize'
        && 'requestId' in message && typeof message.requestId === 'string') {
        requestId = message.requestId;
      } else {
        send(message);
      }
    });
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    const emitError = (value: string) => mock.emitDebuggerEvent(tab.id, 'Runtime.consoleAPICalled', {
      type: 'error', args: [{ type: 'string', value }],
    });

    try {
      await controller.init();
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      mock.emitNativeMessage({ kind: 'bridge_ready' });
      for (const [tabId, browserSessionId] of [[tab.id, 'source'], [31, 'destination']] as const) {
        await controller.handleNativeMessage({ kind: 'attach_tab', requestId: browserSessionId, tabId, browserSessionId });
      }
      const source = controller.getAttachedTabs().get(tab.id)!;
      const destination = controller.getAttachedTabs().get(31)!;
      expect(destination.groupId).not.toBe(source.groupId);
      expect(mock.chrome.debugger.sendCommand).toHaveBeenCalledWith({ tabId: tab.id }, 'Page.enable', {});
      emitError('First document error');
      mock.postedNativeMessages.length = 0;
      tab.groupId = destination.groupId;
      mock.emitTabUpdated(tab.id, { groupId: tab.groupId });
      await vi.waitFor(() => expect(requestId).toBeDefined());
      expect(source.suspended).toBe('move');

      if (newDocument) {
        tab.url = 'https://example.com/second';
        mock.emitDebuggerEvent(tab.id, 'Runtime.executionContextsCleared');
        mock.emitDebuggerEvent(tab.id, 'Page.frameNavigated', { frame: { id: 'root', url: tab.url } });
      } else {
        tab.url += '#details';
        mock.emitDebuggerEvent(tab.id, 'Page.navigatedWithinDocument', { frameId: 'root', url: tab.url });
      }
      mock.emitTabUpdated(tab.id, { status: 'loading', url: tab.url });
      emitError('Error during move');
      expect(mock.postedNativeMessages).not.toContainEqual(expect.objectContaining({ kind: 'cdp_event' }));
      mock.emitNativeMessage({ kind: 'drag_in_ack', requestId, allowed, policy: allowed ? 'allow' : 'deny' });
      await vi.waitFor(() => {
        const attached = controller.getAttachedTabs().get(tab.id);
        expect(attached?.groupId).toBe(allowed ? destination.groupId : source.groupId);
        expect(attached?.suspended).toBeUndefined();
      });
      await expect(controller.triggerActiveTabCapture({ mode: 'console_errors', destination: 'active_session' }))
        .resolves.toEqual({ ok: true });
      expect(mock.postedNativeMessages).toContainEqual(expect.objectContaining({
        kind: 'capture_submit', payload: expect.objectContaining({
          errors: (newDocument ? ['Error during move'] : ['Error during move', 'First document error'])
            .map(text => expect.objectContaining({ text })),
        }),
      }));
    } finally { controller.disconnect(); }
  });

  it('captures only the new document when Chrome replays its error during group readmission', async () => {
    const mock = createMockChrome();
    const tab = { id: 30, url: 'https://example.com/first', title: 'Page', groupId: -1, windowId: 1 };
    mock.tabs.set(tab.id, tab);
    mock.tabs.set(31, { ...tab, id: 31 });
    mock.chrome.tabs.query.mockResolvedValue([tab]);
    mock.chrome.scripting.executeScript.mockResolvedValue([{ result: { kind: 'console', errors: [] } }]);
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    const emitError = (value: string) => mock.emitDebuggerEvent(tab.id, 'Runtime.consoleAPICalled', {
      type: 'error', args: [{ type: 'string', value }],
    });

    try {
      await controller.init();
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      mock.emitNativeMessage({ kind: 'bridge_ready' });
      for (const [tabId, browserSessionId] of [[tab.id, 'source'], [31, 'destination']] as const) {
        await controller.handleNativeMessage({ kind: 'attach_tab', requestId: browserSessionId, tabId, browserSessionId });
      }
      const destination = controller.getAttachedTabs().get(31)!;
      emitError('First document error');
      mock.postedNativeMessages.length = 0;

      tab.groupId = -1;
      mock.emitTabUpdated(tab.id, { groupId: -1 });
      tab.url = 'https://example.com/second';
      mock.emitDebuggerEvent(tab.id, 'Page.frameNavigated', { frame: { id: 'root', url: tab.url } });
      emitError('Error from the new document');
      await vi.waitFor(() => expect(controller.getAttachedTabs().has(tab.id)).toBe(false));

      const sendCommand = mock.chrome.debugger.sendCommand.getMockImplementation()!;
      mock.chrome.debugger.sendCommand.mockImplementation(async (target, method, params) => {
        if (target.tabId === tab.id && method === 'Runtime.enable') emitError('Error from the new document');
        return sendCommand(target, method, params);
      });
      tab.groupId = destination.groupId;
      mock.emitTabUpdated(tab.id, { groupId: tab.groupId });
      await vi.waitFor(() => expect(controller.getAttachedTabs().get(tab.id)?.suspended).toBeUndefined());
      await vi.waitFor(() => expect(controller.getAttachedTabs().get(tab.id)?.groupId).toBe(destination.groupId));
      expect(mock.postedNativeMessages).not.toContainEqual(expect.objectContaining({ kind: 'cdp_event' }));

      await controller.triggerActiveTabCapture({ mode: 'console_errors', destination: 'active_session' });
      expect(mock.postedNativeMessages).toContainEqual(expect.objectContaining({
        kind: 'capture_submit', payload: expect.objectContaining({
          errors: [expect.objectContaining({ text: 'Error from the new document' })],
        }),
      }));
    } finally { controller.disconnect(); }
  });

  it('catches drag-in attachDebuggerToTab rejection without throwing unhandled rejection', async () => {
    const mock = createMockChrome();
    mock.tabs.set(40, { id: 40, url: 'https://example.com', title: 'Ex', groupId: -1, windowId: 1 });
    mock.tabs.set(41, { id: 41, url: 'chrome://settings', title: 'Settings', groupId: -1, windowId: 1 });

    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    await controller.handleNativeMessage({
      kind: 'attach_tab',
      requestId: 'req-40',
      tabId: 40,
      sessionLabel: 'drag',
    });
    const groupId = mock.tabs.get(40)!.groupId;

    // Make debugger.attach reject for restricted tab 41
    mock.chrome.debugger.attach.mockRejectedValueOnce(new Error('Cannot attach to chrome:// URL'));

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      mock.emitTabUpdated(41, { groupId });
      await new Promise((r) => setTimeout(r, 20));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    expect(unhandled).toHaveLength(0);
  });

  it('enforces strict integer bounds in reassembleChunk and rejects malformed CDP methods with dots/whitespace', async () => {
    const { isAllowedCdpCommand, createExtensionController } = await import(
      '../../../../../browser-extension/background.js'
    );

    expect(isAllowedCdpCommand('Page.navigate', { url: 'https://example.com' }).allowed).toBe(true);
    expect(isAllowedCdpCommand('.navigate', {}).allowed).toBe(false);
    expect(isAllowedCdpCommand('Page.', {}).allowed).toBe(false);
    expect(isAllowedCdpCommand(' Page.navigate', { url: 'https://example.com' }).allowed).toBe(false);
    expect(isAllowedCdpCommand('Page.navigate ', { url: 'https://example.com' }).allowed).toBe(false);
    expect(isAllowedCdpCommand('Page. navigate', { url: 'https://example.com' }).allowed).toBe(false);

    const mock = createMockChrome();
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    mock.postedNativeMessages.length = 0;

    // Malformed chunks with invalid total/index bounds must be silently ignored, never throw RangeError
    expect(() => {
      mock.emitNativeMessage({ __happierChunk: true, chunkId: 'bad-1', index: 0, total: -1, data: 'e30=' });
      mock.emitNativeMessage({ __happierChunk: true, chunkId: 'bad-2', index: 0, total: 0, data: 'e30=' });
      mock.emitNativeMessage({ __happierChunk: true, chunkId: 'bad-3', index: 1.5, total: 2, data: 'e30=' });
      mock.emitNativeMessage({ __happierChunk: true, chunkId: 'bad-4', index: -1, total: 2, data: 'e30=' });
      mock.emitNativeMessage({ __happierChunk: true, chunkId: 'bad-5', index: 2, total: 2, data: 'e30=' });
    }).not.toThrow();
  });

  it.each([
    { failures: 49, olderErrors: 0, latestConsole: true, truncated: false },
    { failures: 50, olderErrors: 0, latestConsole: true, truncated: true },
    { failures: 51, olderErrors: 0, latestConsole: false, truncated: true },
    { failures: 0, olderErrors: 50, latestConsole: true, truncated: true },
    { failures: 1, olderErrors: 20, latestConsole: true, truncated: true },
    { failures: 2, olderErrors: 1, latestConsole: true, truncated: true, oversized: true },
  ])('keeps the latest console and HTTP failures ($failures requests, $olderErrors older errors, oversized=$oversized)', async ({ failures, olderErrors, latestConsole, truncated, oversized }) => {
    const vm = await import('node:vm');
    const mock = createMockChrome();
    const tab = { id: 30, url: 'https://example.com/broken', title: 'Broken page', groupId: -1, windowId: 1 };
    mock.tabs.set(tab.id, tab);
    mock.chrome.scripting.executeScript.mockImplementation(async (...call: unknown[]) => {
      const { func, args } = call[0] as { func: (...args: unknown[]) => unknown; args: unknown[] };
      const result = vm.runInNewContext(`(${func.toString()})(...${JSON.stringify(args)})`, {
        window: {}, document: { title: tab.title, body: {}, querySelectorAll: () => [] },
        location: { href: tab.url },
        performance: { getEntriesByType: () => Array.from({ length: failures }, (_, i) => ({
          name: `https://example.com/failure-${i}`, initiatorType: 'fetch', responseStatus: 500,
        })) },
      });
      return [{ result }];
    });
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    try {
      await controller.handleNativeMessage({ kind: 'attach_tab', requestId: 'attach-console', tabId: tab.id });
      for (let i = 0; i < olderErrors; i += 1) {
        mock.emitDebuggerEvent(tab.id, 'Runtime.consoleAPICalled', {
          type: 'error', args: [{ type: 'string', value: `Older failure ${i} ${'x'.repeat(failures === 1 ? 980 : 1)}` }],
        });
      }
      const latestError = oversized ? 'Latest failure ' + 'x'.repeat(18_000) : 'Latest failure';
      if (latestConsole) mock.emitDebuggerEvent(tab.id, 'Runtime.consoleAPICalled', {
        type: 'error', args: [{ type: 'string', value: latestError }],
      });
      await expect(controller.triggerActiveTabCapture({ mode: 'console_errors', destination: 'active_session' }))
        .resolves.toEqual({ ok: true });
      const submitted = mock.postedNativeMessages.find((message): message is { kind: string; payload: { errors: { text: string; source: string }[] } } =>
        !!message && typeof message === 'object' && 'kind' in message && message.kind === 'capture_submit');
      expect(submitted?.payload.errors).toHaveLength(Math.min(50, failures + olderErrors + Number(latestConsole)));
      if (latestConsole) expect(submitted?.payload.errors).toContainEqual(expect.objectContaining({ source: 'console', text: latestError }));
      if (failures) expect(submitted?.payload.errors).toContainEqual(expect.objectContaining({ source: 'resource', text: expect.stringContaining(`failure-${failures - 1}`) }));
      const bridge = createExtensionCdpControlTransport();
      try {
        const captured = Promise.withResolvers<ReturnType<typeof captureBrowserContext>>();
        bridge.subscribeCaptures(capture => {
          captured.resolve(captureBrowserContext(redactExtensionBridgeCapturePayload(capture)));
        });
        await expect(bridge.handleCaptureSubmit(submitted)).resolves.toEqual({ captured: true });
        const context = await captured.promise;
        const portable = buildBrowserCaptureComposerAttachment(context, 'console-test', 'Browser capture');
        expect(portable.value).toEqual(context);
        const summary = context.contexts.find(item => item.kind === 'browserConsoleSummary');
        if (summary?.kind !== 'browserConsoleSummary') throw new Error('Expected captured console summary');
        expect(summary.truncated).toBe(truncated);
        if (latestConsole) expect(summary.summary).toContain('Latest failure');
        if (failures) expect(summary.summary).toContain(`failure-${failures - 1}`);
        if (oversized) {
          expect(summary.summary).not.toContain('Older failure');
          expect(summary.summary).not.toContain('failure-0');
        }
      } finally { bridge.dispose(); }
    } finally { controller.disconnect(); }
  });

  it('capture.js collects recent performance resource failures (HTTP >= 400) for console_errors when unattached', async () => {
    const vm = await import('node:vm');
    const { runActiveTabCapture } = await import('../../../../../browser-extension/capture.js');
    const win: Record<string, unknown> = {
      getSelection: () => '',
      addEventListener: () => {},
    };
    const sandbox = {
      window: win,
      document: { title: 'Broken Page', body: { innerText: 'hello' }, addEventListener: () => {} },
      location: { href: 'https://example.com/broken' },
      performance: {
        getEntriesByType: (type: string) =>
          type === 'resource'
            ? [
                { name: 'https://example.com/ok.js', initiatorType: 'script', responseStatus: 200 },
                { name: 'https://example.com/missing.js', initiatorType: 'script', responseStatus: 404 },
                { name: 'https://example.com/api/fail', initiatorType: 'fetch', responseStatus: 500 },
              ]
            : [],
      },
      Date,
      Array,
      String,
    };
    const runCapture = vm.runInNewContext(`(${runActiveTabCapture.toString()})`, sandbox) as (mode: string) => {
      kind: string;
      errors: Array<{ text: string; status?: number }>;
    };
    const result = runCapture('console_errors');
    expect(result.kind).toBe('console');
    expect(result.errors).toHaveLength(2);
    expect(result.errors[0]?.text).toContain('404');
    expect(result.errors[1]?.text).toContain('500');
  });

  it('masks the rendered whitespace form of a secret before clipping the excerpt', async () => {
    const vm = await import('node:vm');
    const { runActiveTabCapture } = await import('../../../../../browser-extension/capture.js');
    class PasswordField {
      tagName = 'INPUT';
      value = 'PRIVATE_FIXTURE  UNIQUE_VALUE';
      getAttribute(name: string) { return name === 'type' ? 'password' : null; }
      hasAttribute(name: string) { return this.getAttribute(name) !== null; }
    }
    const runCapture = vm.runInNewContext(`(${runActiveTabCapture.toString()})`, {
      Element: PasswordField,
      HTMLElement: PasswordField,
      window: {},
      document: {
        body: { innerText: 'a'.repeat(23_973) + ' PRIVATE_FIXTURE UNIQUE_VALUE' },
        querySelectorAll: () => [new PasswordField()],
      },
      location: { href: 'https://example.test/' },
    }) as (mode: string) => { textExcerpt: string };

    const { textExcerpt } = runCapture('tab');
    expect(textExcerpt).toContain('[REDACTED]');
    expect(textExcerpt).not.toContain('PRIVATE_FIXTURE');
  });

  it('masks displayed option labels and the values of fields inside private containers', async () => {
    const vm = await import('node:vm');
    const { runActiveTabCapture } = await import('../../../../../browser-extension/capture.js');
    class FixtureElement {
      constructor(
        readonly tagName: string,
        readonly attributes: Record<string, string>,
        readonly value = '',
        readonly textContent = '',
        readonly parentElement: FixtureElement | null = null,
      ) {}

      readonly childNodes: readonly never[] = [];
      getAttribute(name: string) { return this.attributes[name] ?? null; }
      hasAttribute(name: string) { return this.getAttribute(name) !== null; }
    }
    const label = 'SELECT_LABEL_FIXTURE';
    const privateValue = 'PRIVATE_CONTAINER_FIXTURE';
    const select = new FixtureElement('SELECT', { autocomplete: 'one-time-code' }, 'distinct-option-value', label);
    const container = new FixtureElement('DIV', { 'data-private': '' });
    const nested = new FixtureElement('INPUT', {}, privateValue, '', container);
    const runCapture = vm.runInNewContext(`(${runActiveTabCapture.toString()})`, {
      Element: FixtureElement,
      HTMLElement: FixtureElement,
      window: {},
      document: {
        body: { innerText: `Ordinary heading ${label} ${'x'.repeat(23_930)} ${privateValue}` },
        querySelectorAll: () => [select, container, nested],
      },
      location: { href: 'https://example.test/' },
    }) as (mode: string) => { textExcerpt: string };

    const { textExcerpt } = runCapture('tab');
    expect(textExcerpt).toContain('Ordinary heading [REDACTED]');
    expect(textExcerpt).not.toContain('PRIVATE_CONTAINER');
    expect(textExcerpt.match(/\[REDACTED\]/g)).toHaveLength(2);
  });

  it('redacts open and nested shadow password values from the captured page text', async () => {
    const vm = await import('node:vm');
    const { runActiveTabCapture } = await import('../../../../../browser-extension/capture.js');
    class FixtureElement {
      constructor(
        readonly tagName: string,
        readonly value = '',
        readonly shadowRoot?: { querySelectorAll: () => FixtureElement[] },
      ) {}

      getAttribute(name: string) {
        return name === 'type' && this.tagName === 'INPUT' ? 'password' : null;
      }

      hasAttribute(name: string) {
        return this.getAttribute(name) !== null;
      }
    }
    const host = new FixtureElement('DIV', '', {
      querySelectorAll: () => [
        new FixtureElement('INPUT', 'outer fixture value'),
        new FixtureElement('DIV', '', {
          querySelectorAll: () => [new FixtureElement('INPUT', 'nested fixture value')],
        }),
      ],
    });
    const runCapture = vm.runInNewContext(`(${runActiveTabCapture.toString()})`, {
      Element: FixtureElement,
      HTMLElement: FixtureElement,
      window: {},
      document: {
        body: { innerText: 'Visible text: outer fixture value; nested fixture value' },
        querySelectorAll: () => [host],
      },
      location: { href: 'https://example.test/' },
    }) as (mode: string) => { textExcerpt: string };

    expect(runCapture('tab').textExcerpt).toBe('Visible text: [REDACTED]; [REDACTED]');
  });

  it('captures on the first click and subsequent clicks with one script execution each', async () => {
    const mock = createMockChrome();
    mock.tabs.set(25, { id: 25, url: 'https://example.com', title: 'Ex', groupId: -1, windowId: 1 });
    mock.chrome.tabs.query.mockResolvedValue([mock.tabs.get(25)!]);

    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    const vm = await import('node:vm');
    const page = vm.createContext({
      window: { getSelection: () => 'selected text' },
      document: { title: 'Capture fixture', body: { innerText: 'page text' } },
      location: { href: 'https://example.com/' },
    });
    mock.chrome.scripting.executeScript.mockImplementation(async (...[injection]: unknown[]) => {
      const { func, args = [], files } = injection as {
        func?: (...args: unknown[]) => unknown;
        args?: unknown[];
        files?: string[];
      };
      if (files) {
        for (const file of files) vm.runInContext(readFileSync(join(EXTENSION_DIR, file), 'utf8'), page);
        return [];
      }
      return [{ result: await vm.runInContext(`(${String(func)})(...${JSON.stringify(args)})`, page) }];
    });

    expect(mock.chrome.scripting.executeScript).not.toHaveBeenCalled();
    for (let click = 1; click <= 2; click += 1) {
      await expect(controller.triggerActiveTabCapture({ mode: 'tab', destination: 'active_session' }))
        .resolves.toEqual({ ok: true });
      expect(mock.postedNativeMessages.filter(
        (message) => (message as { kind?: string }).kind === 'capture_submit',
      )).toHaveLength(click);
      expect(mock.postedNativeMessages).toContainEqual(expect.objectContaining({
        kind: 'capture_submit',
        payload: expect.objectContaining({ textExcerpt: 'page text', selection: 'selected text' }),
      }));
      expect(mock.chrome.scripting.executeScript).toHaveBeenCalledTimes(click);
    }
  });

  it('refuses a capture when the browser returns no main-frame result', async () => {
    const mock = createMockChrome();
    mock.chrome.tabs.query.mockResolvedValue([{ id: 25, url: 'https://example.com', title: 'Ex', groupId: -1, windowId: 1 }]);
    mock.chrome.scripting.executeScript.mockResolvedValueOnce([]);
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    await expect(controller.triggerActiveTabCapture({ mode: 'tab', destination: 'active_session' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'capture_page_unavailable' });
    expect(mock.postedNativeMessages).not.toContainEqual(expect.objectContaining({ kind: 'capture_submit' }));
  });

  it('settles a capture click when the browser withdraws activeTab access', async () => {
    const mock = createMockChrome();
    mock.chrome.tabs.query.mockResolvedValue([{ id: 25, url: 'https://example.com', title: 'Ex', groupId: -1, windowId: 1 }]);
    mock.chrome.scripting.executeScript.mockRejectedValueOnce(new Error('Cannot access the page'));
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    await expect(controller.triggerActiveTabCapture({ mode: 'tab', destination: 'active_session' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'capture_page_unavailable' });
    expect(mock.postedNativeMessages).not.toContainEqual(expect.objectContaining({ kind: 'capture_submit' }));
  });

  it('parallelizes post-attach calls and detaches all tabs in parallel with single alarm/storage sync', async () => {
    const mock = createMockChrome();
    mock.tabs.set(51, { id: 51, url: 'https://a.example.com', title: 'A', groupId: -1, windowId: 1 });
    mock.tabs.set(52, { id: 52, url: 'https://b.example.com', title: 'B', groupId: -1, windowId: 1 });

    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    // Verify post-attach calls (Emulation.setFocusEmulationEnabled, Runtime.enable, storage.session.set) run in parallel.
    let resolveFocus!: () => void;
    let resolveRuntime!: () => void;
    let resolvePersist!: () => void;
    const focusPromise = new Promise<Record<string, unknown>>((r) => {
      resolveFocus = () => r({});
    });
    const runtimePromise = new Promise<Record<string, unknown>>((r) => {
      resolveRuntime = () => r({});
    });
    const persistPromise = new Promise<void>((r) => {
      resolvePersist = r;
    });

    mock.chrome.debugger.sendCommand.mockImplementation((_target: { tabId: number }, method: string) => {
      if (method === 'Emulation.setFocusEmulationEnabled') return focusPromise;
      if (method === 'Runtime.enable') return runtimePromise;
      return Promise.resolve({});
    });
    mock.chrome.storage.session.set.mockImplementationOnce(() => persistPromise);

    const attachPromise = controller.handleNativeMessage({
      kind: 'attach_tab',
      requestId: 'req-parallel-attach',
      tabId: 51,
      sessionLabel: 'par',
    });

    // Wait a tick for debugger.attach to resolve and post-attach calls to start.
    await new Promise((r) => setTimeout(r, 10));
    expect(mock.chrome.debugger.sendCommand).toHaveBeenCalledWith(
      { tabId: 51 },
      'Emulation.setFocusEmulationEnabled',
      { enabled: true },
    );
    expect(mock.chrome.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 51 }, 'Runtime.enable', {});
    expect(mock.chrome.storage.session.set).toHaveBeenCalledTimes(1);

    resolveFocus();
    resolveRuntime();
    resolvePersist();
    await attachPromise;

    // Attach second tab normally.
    mock.chrome.debugger.sendCommand.mockImplementation(async () => ({}));
    await controller.handleNativeMessage({
      kind: 'attach_tab',
      requestId: 'req-parallel-attach-2',
      tabId: 52,
      sessionLabel: 'par',
    });

    // Verify detach_all runs per-tab detach in parallel and publishes one final inventory.
    mock.postedNativeMessages.length = 0;
    mock.chrome.storage.session.set.mockClear();
    mock.chrome.alarms.clear.mockClear();
    mock.chrome.debugger.detach.mockClear();

    const detachResolvers: Array<() => void> = [];
    mock.chrome.debugger.detach.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          detachResolvers.push(resolve);
        }),
    );

    const detachAllPromise = controller.handleNativeMessage({
      kind: 'detach_all',
      requestId: 'req-detach-all',
    });

    await new Promise((r) => setTimeout(r, 10));
    expect(mock.chrome.debugger.detach).toHaveBeenCalledTimes(2);

    for (const resolve of detachResolvers) resolve();
    await detachAllPromise;

    expect(mock.chrome.storage.session.set).toHaveBeenCalledTimes(1);
    expect(mock.chrome.alarms.clear).toHaveBeenCalledTimes(1);
    expect(mock.postedNativeMessages.filter(message => (message as { kind?: string }).kind === 'tab_groups'))
      .toEqual([{ kind: 'tab_groups', groups: [] }]);
    expect(mock.postedNativeMessages.filter(message => (message as { kind?: string }).kind === 'tab_lifecycle'))
      .toEqual([51, 52].map(tabId => expect.objectContaining({ event: 'detached', targetId: `tab-${tabId}`, reason: 'group_exit' })));
  });

  it('keys Chrome tab groups by stable sessionId so two independent unlabeled sessions create distinct groups', async () => {
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const mock = createMockChrome();
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    await controller.handleNativeMessage({
      kind: 'open_tab',
      requestId: 'req-s1-t1',
      url: 'https://session-one.example.test/',
      sessionId: 'sess-alpha',
    });
    await controller.handleNativeMessage({
      kind: 'open_tab',
      requestId: 'req-s2-t1',
      url: 'https://session-two.example.test/',
      sessionId: 'sess-beta',
    });
    await controller.handleNativeMessage({
      kind: 'open_tab',
      requestId: 'req-s1-t2',
      url: 'https://session-one.example.test/page-2',
      sessionId: 'sess-alpha',
    });

    const tabs = [...mock.tabs.values()];
    expect(tabs).toHaveLength(3);
    const [tabAlpha1, tabBeta1, tabAlpha2] = tabs;
    expect(tabAlpha1!.groupId).not.toBe(tabBeta1!.groupId);
    expect(tabAlpha2!.groupId).toBe(tabAlpha1!.groupId);
    expect(mock.groups.get(tabAlpha1!.groupId)?.title).toBe('happier · session');
    expect(mock.groups.get(tabBeta1!.groupId)?.title).toBe('happier · session');

    // Even two completely unlabeled, un-sessioned opens must never collapse into a shared 'session' group
    await controller.handleNativeMessage({
      kind: 'open_tab',
      requestId: 'req-anon-1',
      url: 'https://anon-one.example.test/',
    });
    await controller.handleNativeMessage({
      kind: 'open_tab',
      requestId: 'req-anon-2',
      url: 'https://anon-two.example.test/',
    });
    const allTabs = [...mock.tabs.values()];
    expect(allTabs[3]!.groupId).not.toBe(allTabs[4]!.groupId);
  });

  it('shows the popup as connected only after pairing with the daemon and recovers after disconnect', async () => {
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const mock = createMockChrome();
    type PopupPort = {
      name: string;
      postMessage: (message: unknown) => void;
      onDisconnect: { addListener: (fn: () => void) => void };
    };
    const onConnectListeners: Array<(port: PopupPort) => void> = [];
    const onMessageListeners: Array<(msg: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean> = [];
    (mock.chrome.runtime as Record<string, unknown>).onConnect = {
      addListener: (fn: (port: PopupPort) => void) => {
        onConnectListeners.push(fn);
      },
    };
    (mock.chrome.runtime as Record<string, unknown>).onMessage = {
      addListener: (fn: (msg: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean) => {
        onMessageListeners.push(fn);
      },
    };
    mock.tabs.set(91, { id: 91, url: 'https://example.com', title: 'Ex', groupId: -1, windowId: 1 });

    const controller = createExtensionController(mock.chrome);
    await controller.init();

    // At 0 attached tabs on startup before user connects, MV3 service worker does NOT eagerly hold a native port open.
    expect(mock.chrome.runtime.connectNative).not.toHaveBeenCalled();
    expect(controller.isConnected()).toBe(false);

    // Opening popup explicitly connects the companion extension.
    const popupDisconnectListeners: Array<() => void> = [];
    const notifyPopup = vi.fn();
    const readStatus = () => new Promise<unknown>((resolve) => {
      onMessageListeners[0]!({ kind: 'popup_status' }, {}, resolve);
    });
    onConnectListeners.forEach((fn) =>
      fn({
        name: 'happier-popup',
        postMessage: notifyPopup,
        onDisconnect: {
          addListener: (cb) => popupDisconnectListeners.push(cb),
        },
      }),
    );
    expect(mock.chrome.runtime.connectNative).toHaveBeenCalledTimes(1);
    await expect(readStatus()).resolves.toMatchObject({ connected: false });
    mock.emitNativeDisconnect();
    expect(notifyPopup).toHaveBeenCalledWith({
      kind: 'popup_status_changed',
      status: expect.objectContaining({ connected: false, errorCode: 'daemon_unavailable' }),
    });
    await expect(readStatus()).resolves.toMatchObject({ connected: false, errorCode: 'daemon_unavailable' });
    await new Promise<unknown>((resolve) => {
      onMessageListeners[0]!({ kind: 'popup_connect' }, {}, resolve);
    });
    await expect(readStatus()).resolves.toMatchObject({ connected: false });
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    expect(notifyPopup).toHaveBeenCalledWith({
      kind: 'popup_status_changed',
      status: expect.objectContaining({ connected: true }),
    });
    await expect(readStatus()).resolves.toMatchObject({ connected: true });

    // Closing the popup at 0 tabs MUST keep the native port open so the first agent open_tab works immediately, with zero keepalive alarms.
    popupDisconnectListeners.forEach((cb) => cb());
    expect(controller.isConnected()).toBe(true);
    expect(mock.alarms.size).toBe(0);

    // Last-tab close also keeps the connected native port open with zero keepalive alarms.
    await controller.handleNativeMessage({
      kind: 'attach_tab',
      requestId: 'req-zero-tab-1',
      tabId: 91,
      sessionLabel: 'idle-check',
    });
    await controller.handleNativeMessage({
      kind: 'close_tab',
      requestId: 'req-zero-tab-close',
      targetId: 'tab-91',
    });
    expect(controller.isConnected()).toBe(true);
    expect(mock.alarms.size).toBe(0);

    // Explicit disconnect cleanly closes the native port and returns to zero native processes.
    const nativePort = mock.chrome.runtime.connectNative.mock.results[0]!.value as { disconnect: ReturnType<typeof vi.fn> };
    const disconnectResp = await new Promise<unknown>((resolve) => {
      onMessageListeners[0]!({ kind: 'popup_disconnect' }, {}, resolve);
    });
    expect(disconnectResp).toMatchObject({ ok: true });
    expect(nativePort.disconnect).toHaveBeenCalledTimes(1);
    expect(controller.isConnected()).toBe(false);
    await expect(readStatus()).resolves.toMatchObject({ connected: false });
    await expect(readStatus()).resolves.toMatchObject({ connected: false });
    expect(mock.chrome.runtime.connectNative).toHaveBeenCalledTimes(2);
    const reconnect = await new Promise<unknown>((resolve) => {
      onMessageListeners[0]!({ kind: 'popup_connect' }, {}, resolve);
    });
    expect(reconnect).toMatchObject({ ok: true });
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    await expect(readStatus()).resolves.toMatchObject({ connected: true });
    expect(mock.chrome.runtime.connectNative).toHaveBeenCalledTimes(3);
  });

  it('awaits correlated capture_ack from native host and propagates typed failure instead of returning ok:true (BR-C1 / BR-R2)', async () => {
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const mock = createMockChrome();
    mock.tabs.set(55, { id: 55, url: 'https://app.example.com', title: 'App', groupId: -1, windowId: 1 });
    (mock.chrome.tabs as Record<string, unknown>).query = vi.fn(async () => [
      { id: 55, url: 'https://app.example.com', title: 'App', active: true },
    ]);
    (mock.chrome.scripting as Record<string, unknown>).executeScript = vi.fn(async () => [
      { result: { kind: 'tab', url: 'https://app.example.com', title: 'App', textExcerpt: 'Hello' } },
    ]);

    const controller = createExtensionController(mock.chrome);
    await controller.init();

    // Intercept outbound capture_submit and reply with a correlated capture_ack failure
    const originalConnectNative = mock.chrome.runtime.connectNative;
    let onMessageCallback: ((msg: unknown) => void) | null = null;
    (mock.chrome.runtime as Record<string, unknown>).connectNative = vi.fn((name: string) => {
      const port = originalConnectNative(name);
      port.onMessage.addListener = vi.fn((cb: (msg: unknown) => void) => {
        onMessageCallback = cb;
        return 0;
      });
      port.postMessage = vi.fn((msg: unknown) => {
        mock.postedNativeMessages.push(msg);
        if (msg && typeof msg === 'object' && 'kind' in msg && msg.kind === 'capture_submit'
            && 'requestId' in msg && typeof msg.requestId === 'string') {
          queueMicrotask(() => {
            onMessageCallback?.({
              kind: 'capture_ack',
              requestId: msg.requestId,
              ok: false,
              errorCode: 'capture_target_unavailable',
              error: 'No active session is available.',
            });
          });
        }
      });
      return port;
    });

    const result = await controller.triggerActiveTabCapture({
      mode: 'tab',
      destination: 'active_session',
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'capture_target_unavailable',
      error: 'No active session is available.',
    });
  });

  it('capture.js masks sensitive text and URLs BEFORE truncation at the 24k tab and 4k element boundaries (browser-r2)', async () => {
    const vm = await import('node:vm');
    const { runActiveTabCapture } = await import('../../../../../browser-extension/capture.js');

    class FakeElement {
      tagName: string;
      attrs: Map<string, string>;
      value = '';
      textContent = '';
      children: FakeElement[] = [];
      id = '';
      className = '';
      style: Record<string, string> = {};
      constructor(tagName: string, attrs: Record<string, string> = {}, textContent = '') {
        this.tagName = tagName.toUpperCase();
        this.attrs = new Map(Object.entries(attrs));
        this.textContent = textContent;
      }
      getAttribute(name: string) {
        return this.attrs.has(name) ? this.attrs.get(name)! : null;
      }
      setAttribute(name: string, val: string) {
        this.attrs.set(name, String(val));
      }
      hasAttribute(name: string) {
        return this.attrs.has(name);
      }
      get outerHTML(): string {
        const attrStr = [...this.attrs.entries()].map(([k, v]) => ` ${k}="${v}"`).join('');
        const tag = this.tagName.toLowerCase();
        if (tag === 'input') return `<input${attrStr}>`;
        const inner = this.children.length > 0 ? this.children.map((c) => c.outerHTML).join('') : this.textContent;
        return `<${tag}${attrStr}>${inner}</${tag}>`;
      }
      cloneNode(deep?: boolean): FakeElement {
        const copy = new FakeElement(this.tagName, Object.fromEntries(this.attrs.entries()), this.textContent);
        copy.value = this.value;
        if (deep) {
          copy.children = this.children.map((c) => c.cloneNode(true));
        }
        return copy;
      }
      appendChild(child: FakeElement) {
        this.children.push(child);
        return child;
      }
      addEventListener() {}
      attachShadow() {
        return {
          adoptedStyleSheets: [] as unknown[],
          appendChild: () => {},
        };
      }
      remove() {}
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 10, height: 10 };
      }
    }

    const tabSecret = 'BOUNDARY_TAB_SECRET_XYZ987654321';
    const elemSecret = 'BOUNDARY_ELEM_SECRET_ABC123456789';
    const urlSecret = 'URL_BOUNDARY_TOKEN_QWERTY999';

    const secretInput = new FakeElement('input', { type: 'password', value: tabSecret });
    secretInput.value = tabSecret;
    const maskedSpan = new FakeElement('span', { 'data-sensitive': '1' }, elemSecret);

    // Place tabSecret directly across the 24,000-character MAX_TEXT_LENGTH truncation boundary
    // so naive pre-redaction `.slice(0, 24000)` leaves the prefix "BOUNDARY_TAB_" intact.
    const tabPadding = 'A'.repeat(23_988);
    const tabInnerText = `${tabPadding}${tabSecret} tail https://app.example.com/reset?token=${urlSecret}`;

    // Place elemSecret directly across the 4,000-character element text truncation boundary.
    const elemPadding = 'B'.repeat(3_990);
    const pickedContainer = new FakeElement('div', {}, `${elemPadding}${elemSecret} trailing`);
    pickedContainer.children = [new FakeElement('span', {}, elemPadding), maskedSpan];

    const listeners = new Map<string, Array<(e: unknown) => void>>();
    const win: Record<string, unknown> = {
      getSelection: () => `Selected ${tabSecret}`,
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
      addEventListener: () => {},
    };
    const doc = {
      title: `Page ${tabSecret}`,
      body: {
        innerText: tabInnerText,
        appendChild: () => {},
      },
      documentElement: {
        appendChild: () => {},
      },
      querySelectorAll: () => [secretInput, maskedSpan],
      createElement: (tag: string) => new FakeElement(tag),
      addEventListener: (event: string, fn: (e: unknown) => void) => {
        const list = listeners.get(event) ?? [];
        list.push(fn);
        listeners.set(event, list);
      },
      removeEventListener: () => {},
    };

    class FakeCSSStyleSheet {
      replaceSync() {}
    }

    const sandbox = {
      Element: FakeElement,
      HTMLElement: FakeElement,
      CSSStyleSheet: FakeCSSStyleSheet,
      URLSearchParams,
      encodeURIComponent,
      window: win,
      document: doc,
      location: { href: `https://example.com/page?token=${urlSecret}` },
      performance: { getEntriesByType: () => [] },
      Date,
      Array,
      Set,
      String,
    };

    const runCapture = vm.runInNewContext(`(${runActiveTabCapture.toString()})`, sandbox) as (mode: string) => unknown;

    // 1. Tab capture: secret spanning 24,000 boundary MUST be masked before truncation -> zero prefix survives.
    const tabCapture = runCapture('tab') as {
      textExcerpt: string;
      selection?: string;
      title: string;
      url: string;
    };
    expect(tabCapture.textExcerpt).not.toContain('BOUNDARY_TAB');
    expect(tabCapture.textExcerpt).toContain('[REDACTED]');
    expect(tabCapture.selection).not.toContain('BOUNDARY_TAB');
    expect(tabCapture.title).not.toContain('BOUNDARY_TAB');
    expect(tabCapture.url).not.toContain(urlSecret);

    // 2. Element picker capture: secret spanning 4,000 boundary MUST be masked before truncation -> zero prefix survives.
    const elementPromise = runCapture('element') as Promise<{
      text: string;
      outerHTML: string;
      title: string;
      url: string;
    }>;
    const eventTarget = { target: pickedContainer, composedPath: () => [pickedContainer] };
    listeners.get('mousemove')![0]!(eventTarget);
    const clickHandlers = listeners.get('click') ?? [];
    expect(clickHandlers.length).toBeGreaterThan(0);
    clickHandlers[0]!({
      ...eventTarget,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
    const elemCapture = await elementPromise;
    expect(elemCapture.text).not.toContain('BOUNDARY_ELEM');
    expect(elemCapture.text).toContain('[REDACTED]');
    expect(elemCapture.outerHTML).not.toContain('BOUNDARY_ELEM');
    expect(elemCapture.url).not.toContain(urlSecret);
  });

  it('refuses drag-in BEFORE attaching debugger when daemon effective policy forbids attach (capture_only / deny) (browser-r4-policy)', async () => {
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const mock = createMockChrome();
    mock.tabs.set(60, { id: 60, url: 'https://example.com', title: 'Ex', groupId: -1, windowId: 1 });
    mock.tabs.set(61, { id: 61, url: 'https://private.example.com', title: 'Private', groupId: -1, windowId: 1 });

    // Intercept native port to reply with drag_in_ack { allowed: false, policy: 'capture_only' }
    const originalConnectNative = mock.chrome.runtime.connectNative;
    let onMessageCallback: ((msg: unknown) => void) | null = null;
    (mock.chrome.runtime as Record<string, unknown>).connectNative = vi.fn((name: string) => {
      const port = originalConnectNative(name);
      port.onMessage.addListener = vi.fn((cb: (msg: unknown) => void) => {
        onMessageCallback = cb;
        return 0;
      });
      port.postMessage = vi.fn((msg: unknown) => {
        mock.postedNativeMessages.push(msg);
        if (msg && typeof msg === 'object' && 'kind' in msg && msg.kind === 'hello') {
          queueMicrotask(() => onMessageCallback?.({ kind: 'bridge_ready' }));
        }
        if (msg && typeof msg === 'object' && 'kind' in msg && msg.kind === 'drag_in_authorize'
            && 'requestId' in msg && typeof msg.requestId === 'string') {
          queueMicrotask(() => {
            onMessageCallback?.({
              kind: 'drag_in_ack',
              requestId: msg.requestId,
              allowed: false,
              policy: 'capture_only',
            });
          });
        }
      });
      return port;
    });

    const controller = createExtensionController(mock.chrome);
    await controller.init();

    // Establish a tracked happier · session group via initial attach_tab on tab 60
    await controller.handleNativeMessage({
      kind: 'attach_tab',
      requestId: 'req-60',
      tabId: 60,
      sessionId: 'sess-drag-policy',
      sessionLabel: 'policy',
    });
    const groupId = mock.tabs.get(60)!.groupId;
    mock.chrome.debugger.attach.mockClear();
    mock.postedNativeMessages.length = 0;

    // User drags tab 61 into the tracked group while policy is capture_only
    mock.emitTabUpdated(61, { groupId });
    await new Promise((r) => setTimeout(r, 25));

    // Must have checked daemon authorization and MUST NOT have attached the debugger!
    expect(mock.postedNativeMessages).toContainEqual(
      expect.objectContaining({
        kind: 'drag_in_authorize',
        tabId: 61,
        browserSessionId: 'sess-drag-policy',
      }),
    );
    expect(mock.chrome.debugger.attach).not.toHaveBeenCalled();
    expect(controller.getAttachedTabs().has(61)).toBe(false);
  });

  it('capture.js masks HTML-entity-containing secrets in DOM text nodes and attributes BEFORE outerHTML serialization (AUDIT-W6A)', async () => {
    const vm = await import('node:vm');
    const { runActiveTabCapture } = await import('../../../../../browser-extension/capture.js');

    const escapeHtmlText = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const escapeHtmlAttr = (s: string) =>
      escapeHtmlText(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');

    class FakeTextNode {
      nodeType = 3;
      nodeValue: string;
      constructor(value: string) {
        this.nodeValue = value;
      }
      cloneNode(): FakeTextNode {
        return new FakeTextNode(this.nodeValue);
      }
    }

    class FakeElement {
      nodeType = 1;
      tagName: string;
      attrs: Map<string, string>;
      value = '';
      childNodes: Array<FakeElement | FakeTextNode> = [];
      id = '';
      className = '';
      style: Record<string, string> = {};
      constructor(tagName: string, attrs: Record<string, string> = {}, text?: string) {
        this.tagName = tagName.toUpperCase();
        this.attrs = new Map(Object.entries(attrs));
        if (text !== undefined && text.length > 0) {
          this.childNodes.push(new FakeTextNode(text));
        }
      }
      get children(): FakeElement[] {
        return this.childNodes.filter((n): n is FakeElement => n instanceof FakeElement);
      }
      get attributes(): Array<{ name: string; value: string }> {
        return [...this.attrs.entries()].map(([name, value]) => ({ name, value }));
      }
      get textContent(): string {
        return this.childNodes
          .map((n) => (n instanceof FakeTextNode ? n.nodeValue : n.textContent))
          .join('');
      }
      set textContent(val: string) {
        this.childNodes = val ? [new FakeTextNode(val)] : [];
      }
      getAttribute(name: string) {
        return this.attrs.has(name) ? this.attrs.get(name)! : null;
      }
      setAttribute(name: string, val: string) {
        this.attrs.set(name, String(val));
      }
      hasAttribute(name: string) {
        return this.attrs.has(name);
      }
      get outerHTML(): string {
        const attrStr = [...this.attrs.entries()]
          .map(([k, v]) => ` ${k}="${escapeHtmlAttr(v)}"`)
          .join('');
        const tag = this.tagName.toLowerCase();
        if (tag === 'input') return `<input${attrStr}>`;
        const inner = this.childNodes
          .map((n) => (n instanceof FakeTextNode ? escapeHtmlText(n.nodeValue) : n.outerHTML))
          .join('');
        return `<${tag}${attrStr}>${inner}</${tag}>`;
      }
      cloneNode(deep?: boolean): FakeElement {
        const copy = new FakeElement(this.tagName, Object.fromEntries(this.attrs.entries()));
        copy.value = this.value;
        if (deep) {
          copy.childNodes = this.childNodes.map((n) => n.cloneNode(true));
        }
        return copy;
      }
      appendChild(child: FakeElement | FakeTextNode) {
        this.childNodes.push(child);
        return child;
      }
      addEventListener() {}
      attachShadow() {
        return { adoptedStyleSheets: [] as unknown[], appendChild: () => {} };
      }
      remove() {}
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 10, height: 10 };
      }
    }

    const htmlSecret = `secret&token<1>"'end`;
    const secretInput = new FakeElement('input', { type: 'password', value: htmlSecret });
    secretInput.value = htmlSecret;

    // Non-sensitive markup echoing the secret in both a text node and an attribute.
    // Real browsers HTML-escape &, <, >, ", ' when serializing outerHTML.
    const echoParagraph = new FakeElement(
      'p',
      { 'data-echo': `prefix ${htmlSecret} suffix`, title: htmlSecret },
      `Visible copy: ${htmlSecret} done`,
    );
    const container = new FakeElement('div', { 'data-wrapper': htmlSecret });
    container.appendChild(echoParagraph);

    const listeners = new Map<string, Array<(e: unknown) => void>>();
    const win: Record<string, unknown> = {
      getSelection: () => '',
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
      addEventListener: () => {},
    };
    const doc = {
      title: 'Entity Test',
      body: { innerText: '', appendChild: () => {} },
      documentElement: { appendChild: () => {} },
      querySelectorAll: () => [secretInput],
      createElement: (tag: string) => new FakeElement(tag),
      addEventListener: (event: string, fn: (e: unknown) => void) => {
        const list = listeners.get(event) ?? [];
        list.push(fn);
        listeners.set(event, list);
      },
      removeEventListener: () => {},
    };

    class FakeCSSStyleSheet {
      replaceSync() {}
    }

    const runCapture = vm.runInNewContext(`(${runActiveTabCapture.toString()})`, {
      Element: FakeElement,
      HTMLElement: FakeElement,
      CSSStyleSheet: FakeCSSStyleSheet,
      URLSearchParams,
      encodeURIComponent,
      window: win,
      document: doc,
      location: { href: 'https://example.com/entities' },
      performance: { getEntriesByType: () => [] },
      Date,
      Array,
      Set,
      String,
    }) as (mode: string) => Promise<{
      text: string;
      outerHTML: string;
    }>;
    const elemPromise = runCapture('element');
    const eventTarget = { target: container, composedPath: () => [container] };
    listeners.get('mousemove')![0]!(eventTarget);
    const clickHandlers = listeners.get('click') ?? [];
    clickHandlers[0]!({
      ...eventTarget,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
    const elemCapture = await elemPromise;

    expect(elemCapture.outerHTML).not.toContain('secret&token');
    expect(elemCapture.outerHTML).not.toContain('secret&amp;token');
    expect(elemCapture.outerHTML).not.toContain('&lt;1&gt;');
    expect(elemCapture.outerHTML).not.toContain('&quot;');
    expect(elemCapture.outerHTML).not.toContain('&#39;');
    expect(elemCapture.outerHTML).toContain('[REDACTED]');
    expect(elemCapture.text).not.toContain('secret&token');
    expect(elemCapture.text).toContain('[REDACTED]');
  });

  it.each([false, true])('readmits a returned tab when the departure lookup is pending: %s', async pendingDeparture => {
    const mock = createMockChrome();
    const getTab = mock.chrome.tabs.get.getMockImplementation()!;
    mock.chrome.tabs.get.mockImplementation(async id => ({ ...await getTab(id) }));
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    for (const requestId of ['returning', 'anchor']) {
      await controller.handleNativeMessage({
        kind: 'open_tab', requestId, url: 'https://example.com', sessionId: 'return-test',
      });
    }
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    const tabId = [...controller.getAttachedTabs().keys()][0]!;
    const tab = mock.tabs.get(tabId)!;
    const groupId = tab.groupId;
    const original = controller.getAttachedTabs().get(tabId)!;
    mock.postedNativeMessages.length = 0;
    const departure = Promise.withResolvers<typeof tab>();
    if (pendingDeparture) mock.chrome.tabs.get.mockReturnValueOnce(departure.promise);
    tab.groupId = -1;
    mock.emitTabUpdated(tabId, { groupId: -1 });
    if (!pendingDeparture) await vi.waitFor(() => expect(controller.getAttachedTabs().has(tabId)).toBe(false));
    tab.groupId = groupId;
    mock.emitTabUpdated(tabId, { groupId });
    departure.resolve({ ...tab });

    await vi.waitFor(() => expect(controller.getAttachedTabs().get(tabId)).toMatchObject({ mine: false, groupId }));
    expect(controller.getAttachedTabs().get(tabId)).not.toBe(original);
    expect(mock.postedNativeMessages.filter(msg => (msg as { kind?: string }).kind === 'tab_lifecycle')).toEqual([
      expect.objectContaining({ event: 'detached', targetId: original.targetId, reason: 'group_exit' }),
      expect.objectContaining({ event: 'attached', targetId: original.targetId, mine: false }),
    ]);
    mock.stopWorker();
    const restarted = createExtensionController(mock.chrome);
    await restarted.init();
    expect(restarted.getAttachedTabs().get(tabId)).toMatchObject({ mine: false, groupId });
  });

  it.each([true, false])('waits for the old debugger before readmitting a returned tab: %s', async staysInGroup => {
    const mock = createMockChrome();
    const getTab = mock.chrome.tabs.get.getMockImplementation()!;
    mock.chrome.tabs.get.mockImplementation(async id => ({ ...await getTab(id) }));
    const debugging = new Set<number>();
    mock.chrome.debugger.attach.mockImplementation(async ({ tabId }) => {
      if (debugging.has(tabId)) throw new Error('Already attached');
      debugging.add(tabId);
    });
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    for (const requestId of ['returning', 'anchor']) {
      await controller.handleNativeMessage({
        kind: 'open_tab', requestId, url: 'https://example.com', sessionId: 'return-test',
      });
    }
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    const original = [...controller.getAttachedTabs().values()][0]!;
    const tab = mock.tabs.get(original.tabId)!;
    const { groupId } = tab;
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    mock.chrome.debugger.detach.mockImplementationOnce(async ({ tabId }) => {
      started.resolve();
      await finish.promise;
      debugging.delete(tabId);
    });
    const admissions = () => mock.postedNativeMessages.filter(msg =>
      (msg as { kind?: string }).kind === 'drag_in_authorize');
    const move = (groupId: number) => {
      tab.groupId = groupId;
      mock.emitTabUpdated(tab.id, { groupId });
    };

    try {
      move(-1);
      expect(mock.postedNativeMessages).toContainEqual(expect.objectContaining({
        kind: 'tab_commands_withdrawn', attachmentId: original.attachmentId,
      }));
      await started.promise;
      move(groupId);
      await new Promise<void>(resolve => setImmediate(resolve));
      if (!staysInGroup) move(-1);
      const admissionsDuringDetach = admissions().length;
      finish.resolve();

      if (staysInGroup) {
        await vi.waitFor(() => expect(controller.getAttachedTabs().get(tab.id)).toMatchObject({ mine: false, groupId }));
        expect(controller.getAttachedTabs().get(tab.id)?.attachmentId).not.toBe(original.attachmentId);
      } else {
        await vi.waitFor(() => expect(controller.getAttachedTabs().has(tab.id)).toBe(false));
        expect(tab.groupId).toBe(-1);
      }
      expect(admissionsDuringDetach).toBe(0);
      expect(admissions()).toHaveLength(staysInGroup ? 1 : 0);
    } finally { finish.resolve(); controller.disconnect(); }
  });

  it('readmits the only attached tab when Chrome moves it out and back into a group with an unregistered member', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    const tabId = 70;
    const url = 'https://example.com/returning';
    const tab = { id: tabId, url, title: 'Returning', groupId: -1, windowId: 1 };
    mock.tabs.set(tabId, tab);
    mock.tabs.set(72, { id: 72, url, title: 'Another Session', groupId: -1, windowId: 2 });
    for (const [id, sessionId] of [[tabId, 'return-test'], [72, 'other-session']] as const) {
      await controller.handleNativeMessage({
        kind: 'attach_tab', requestId: sessionId, tabId: id, sessionId, sessionLabel: 'session',
      });
    }
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    const original = controller.getAttachedTabs().get(tabId)!;
    const groupId = original.groupId;

    // Chrome's Duplicate creates an already-grouped tab. It emits URL/loading then complete, with no groupId change.
    mock.emitTabCreated({ ...tab, id: 71 });
    mock.emitTabUpdated(71, { status: 'loading', url });
    mock.emitTabUpdated(71, { status: 'complete' });
    expect(controller.getAttachedTabs().has(71)).toBe(false);

    mock.postedNativeMessages.length = 0;
    // Move tab to new window: Chrome reports ungrouping before its detach/attach window notifications.
    tab.groupId = -1;
    mock.emitTabUpdated(tabId, { groupId: -1 });
    tab.windowId = 2;
    await vi.waitFor(() => expect(mock.postedNativeMessages).toContainEqual(
      expect.objectContaining({ kind: 'tab_lifecycle', event: 'detached', attachmentId: original.attachmentId, reason: 'group_exit' }),
    ));
    const insertText = (attachmentId: string | undefined, requestId: string) => controller.handleNativeMessage({
      kind: 'cdp_command', method: 'Input.insertText', params: { text: 'returned' },
      requestId, targetId: original.targetId, attachmentId,
    });
    await insertText(original.attachmentId, 'while-out');
    expect(mock.postedNativeMessages).toContainEqual(expect.objectContaining({
      kind: 'bridge_reply', requestId: 'while-out', ok: false,
    }));
    expect(mock.postedNativeMessages).not.toContainEqual(expect.objectContaining({ kind: 'drag_in_authorize' }));

    // Add tab to group: Chrome moves windows first, then reports the original group ID.
    tab.windowId = 1;
    tab.groupId = groupId;
    mock.emitTabUpdated(tabId, { groupId });
    await vi.waitFor(() => expect(mock.postedNativeMessages).toContainEqual(
      expect.objectContaining({ kind: 'tab_lifecycle', event: 'attached', browserSessionId: 'return-test', targetId: original.targetId }),
    ));
    expect(mock.postedNativeMessages.filter(msg => (msg as { kind?: string }).kind === 'drag_in_authorize')).toEqual([
      expect.objectContaining({ tabId, browserSessionId: 'return-test' }),
    ]);
    const returned = controller.getAttachedTabs().get(tabId)!;
    expect(returned.viewId).not.toBe(original.viewId);
    await insertText(original.attachmentId, 'old');
    await insertText(returned.attachmentId, 'returned');
    expect(mock.postedNativeMessages).toContainEqual(expect.objectContaining({ requestId: 'old', ok: false }));
    expect(mock.postedNativeMessages).toContainEqual(expect.objectContaining({ requestId: 'returned', ok: true }));
  });

  it('aborts drag-in attach cleanly if tab is dragged back out while drag_in_authorize is pending (AUDIT-W6A)', async () => {
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const mock = createMockChrome();
    mock.tabs.set(70, { id: 70, url: 'https://example.com', title: 'Ex', groupId: -1, windowId: 1 });
    mock.tabs.set(71, { id: 71, url: 'https://bank.example.com', title: 'Bank', groupId: -1, windowId: 1 });

    // Defer drag_in_ack so we can simulate the user dragging tab 71 back out before the reply arrives.
    const originalConnectNative = mock.chrome.runtime.connectNative;
    const extensionPort: { deliver?: (msg: unknown) => void } = {};
    let pendingDragInRequestId: string | null = null;
    (mock.chrome.runtime as Record<string, unknown>).connectNative = vi.fn((name: string) => {
      const port = originalConnectNative(name);
      port.onMessage.addListener = vi.fn((cb: (msg: unknown) => void) => {
        extensionPort.deliver = cb;
        return 0;
      });
      port.postMessage = vi.fn((msg: unknown) => {
        mock.postedNativeMessages.push(msg);
        if (msg && typeof msg === 'object' && 'kind' in msg && msg.kind === 'hello') {
          queueMicrotask(() => extensionPort.deliver?.({ kind: 'bridge_ready' }));
        }
        if (msg && typeof msg === 'object' && 'kind' in msg && msg.kind === 'drag_in_authorize'
            && 'requestId' in msg && typeof msg.requestId === 'string') {
          pendingDragInRequestId = msg.requestId;
        }
      });
      return port;
    });

    const controller = createExtensionController(mock.chrome);
    await controller.init();

    // Create a tracked happier · session group via attach_tab on tab 70
    await controller.handleNativeMessage({
      kind: 'attach_tab',
      requestId: 'req-70',
      tabId: 70,
      sessionId: 'sess-drag-race',
      sessionLabel: 'race',
    });
    const groupId = mock.tabs.get(70)!.groupId;
    mock.chrome.debugger.attach.mockClear();

    // User drags tab 71 into the group
    mock.tabs.get(71)!.groupId = groupId;
    mock.emitTabUpdated(71, { groupId });
    await new Promise((r) => setTimeout(r, 10));
    expect(pendingDragInRequestId).toEqual(expect.any(String));

    // Before drag_in_ack resolves, user drags tab 71 back OUT of the group
    mock.tabs.get(71)!.groupId = -1;
    mock.emitTabUpdated(71, { groupId: -1 });

    // Late allow arrives from daemon
    extensionPort.deliver?.({
      kind: 'drag_in_ack',
      requestId: pendingDragInRequestId,
      allowed: true,
      policy: 'allow',
    });
    await new Promise((r) => setTimeout(r, 25));

    // Must NOT attach debugger to tab 71 since it left the group during authorization
    expect(mock.chrome.debugger.attach).not.toHaveBeenCalled();
    expect(controller.getAttachedTabs().has(71)).toBe(false);
  });

  it('AUDIT-W7A: masks already-HTML-escaped sensitive text in clone before serialization so it cannot survive double-escaping into outerHTML', async () => {
    const vm = await import('node:vm');
    const { runActiveTabCapture } = await import('../../../../../browser-extension/capture.js');

    const escapeHtml = (value: string) =>
      value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    class FakeTextNode {
      nodeType = 3;
      nodeValue: string;
      constructor(text: string) {
        this.nodeValue = text;
      }
      cloneNode() {
        return new FakeTextNode(this.nodeValue);
      }
    }

    class FakeElement {
      tagName: string;
      id = '';
      className = '';
      value = '';
      attrs = new Map<string, string>();
      children: FakeElement[] = [];
      childNodes: Array<FakeElement | FakeTextNode> = [];
      style: Record<string, string> = {};
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      get attributes() {
        return [...this.attrs.entries()].map(([name, value]) => ({ name, value }));
      }
      get textContent(): string {
        return this.childNodes.map((n) => (n instanceof FakeTextNode ? n.nodeValue : n.textContent)).join('');
      }
      set textContent(val: string) {
        this.children = [];
        this.childNodes = val ? [new FakeTextNode(val)] : [];
      }
      get innerText(): string {
        return this.textContent;
      }
      getAttribute(name: string) {
        return this.attrs.get(name) ?? null;
      }
      hasAttribute(name: string) {
        return this.attrs.has(name);
      }
      setAttribute(name: string, val: string) {
        this.attrs.set(name, String(val));
      }
      appendChild(child: FakeElement | FakeTextNode) {
        this.childNodes.push(child);
        if (child instanceof FakeElement) this.children.push(child);
      }
      cloneNode(deep?: boolean): FakeElement {
        const clone = new FakeElement(this.tagName.toLowerCase());
        clone.id = this.id;
        clone.className = this.className;
        clone.value = this.value;
        for (const [k, v] of this.attrs.entries()) clone.attrs.set(k, v);
        if (deep) {
          for (const node of this.childNodes) {
            clone.appendChild(node.cloneNode(true));
          }
        }
        return clone;
      }
      get outerHTML(): string {
        const attrStr = [...this.attrs.entries()]
          .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
          .join('');
        const inner = this.childNodes
          .map((n) => (n instanceof FakeTextNode ? escapeHtml(n.nodeValue) : n.outerHTML))
          .join('');
        const tag = this.tagName.toLowerCase();
        return `<${tag}${attrStr}>${inner}</${tag}>`;
      }
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 100, height: 40 };
      }
      addEventListener() {}
      attachShadow() {
        return { adoptedStyleSheets: [] as unknown[], appendChild: () => {} };
      }
      remove() {}
    }

    const secretInput = new FakeElement('input');
    secretInput.setAttribute('type', 'password');
    secretInput.value = 'tok&<1>"\'end';

    // Page text node already contains the single-HTML-escaped form of the secret.
    const container = new FakeElement('div');
    const pre = new FakeElement('pre');
    pre.appendChild(new FakeTextNode('escaped=tok&amp;&lt;1&gt;&quot;&#39;end'));
    container.appendChild(pre);

    const listeners = new Map<string, Array<(e: unknown) => void>>();
    const win: Record<string, unknown> = {
      getSelection: () => '',
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
      addEventListener: () => {},
    };
    const doc = {
      title: 'Double Escape Test',
      body: { innerText: '', appendChild: () => {} },
      documentElement: { appendChild: () => {} },
      querySelectorAll: () => [secretInput],
      createElement: (tag: string) => new FakeElement(tag),
      addEventListener: (event: string, fn: (e: unknown) => void) => {
        const list = listeners.get(event) ?? [];
        list.push(fn);
        listeners.set(event, list);
      },
      removeEventListener: () => {},
    };
    class FakeCSSStyleSheet {
      replaceSync() {}
    }

    const runCapture = vm.runInNewContext(`(${runActiveTabCapture.toString()})`, {
      Element: FakeElement,
      HTMLElement: FakeElement,
      CSSStyleSheet: FakeCSSStyleSheet,
      URLSearchParams,
      encodeURIComponent,
      window: win,
      document: doc,
      location: { href: 'https://example.com/double-escape' },
      performance: { getEntriesByType: () => [] },
      Date,
      Array,
      Set,
      String,
    }) as (mode: string) => Promise<{
      text: string;
      outerHTML: string;
    }>;
    const elemPromise = runCapture('element');
    const eventTarget = { target: container, composedPath: () => [container] };
    listeners.get('mousemove')![0]!(eventTarget);
    (listeners.get('click') ?? [])[0]!({
      ...eventTarget,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
    const elemCapture = await elemPromise;

    expect(elemCapture.outerHTML).not.toContain('tok&amp;amp;');
    expect(elemCapture.outerHTML).not.toContain('tok&amp;');
    expect(elemCapture.outerHTML).toContain('[REDACTED]');
  });

  it('AUDIT-W7A: immediately detaches debugger and refuses recording if tab leaves its group while debugger.attach is in flight', async () => {
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const mock = createMockChrome();
    mock.tabs.set(80, { id: 80, url: 'https://example.com', title: 'Ex', groupId: -1, windowId: 1 });
    mock.tabs.set(81, { id: 81, url: 'https://bank.example.com', title: 'Bank', groupId: -1, windowId: 1 });

    const originalConnectNative = mock.chrome.runtime.connectNative;
    let onMessageCallback: ((msg: unknown) => void) | null = null;
    (mock.chrome.runtime as Record<string, unknown>).connectNative = vi.fn((name: string) => {
      const port = originalConnectNative(name);
      port.onMessage.addListener = vi.fn((cb: (msg: unknown) => void) => {
        onMessageCallback = cb;
        return 0;
      });
      port.postMessage = vi.fn((msg: unknown) => {
        mock.postedNativeMessages.push(msg);
        if (msg && typeof msg === 'object' && 'kind' in msg && msg.kind === 'hello') {
          queueMicrotask(() => onMessageCallback?.({ kind: 'bridge_ready' }));
        }
        if (msg && typeof msg === 'object' && 'kind' in msg && msg.kind === 'drag_in_authorize'
            && 'requestId' in msg && typeof msg.requestId === 'string') {
          queueMicrotask(() => {
            onMessageCallback?.({
              kind: 'drag_in_ack',
              requestId: msg.requestId,
              allowed: true,
              policy: 'allow',
            });
          });
        }
      });
      return port;
    });

    const controller = createExtensionController(mock.chrome);
    await controller.init();

    await controller.handleNativeMessage({
      kind: 'attach_tab',
      requestId: 'req-80',
      tabId: 80,
      sessionId: 'sess-attach-race',
      sessionLabel: 'race',
    });
    const groupId = mock.tabs.get(80)!.groupId;
    mock.chrome.debugger.attach.mockClear();
    mock.chrome.debugger.detach.mockClear();

    // Defer debugger.attach for tab 81 so the user can drag tab 81 out while attach is in flight.
    let resolveAttach!: () => void;
    mock.chrome.debugger.attach.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveAttach = resolve; }),
    );

    mock.tabs.get(81)!.groupId = groupId;
    mock.emitTabUpdated(81, { groupId });
    await new Promise((r) => setTimeout(r, 15));
    expect(mock.chrome.debugger.attach).toHaveBeenCalledWith({ tabId: 81 }, '1.3');

    // User drags tab 81 OUT of the group BEFORE debugger.attach resolves!
    mock.tabs.get(81)!.groupId = -1;
    mock.emitTabUpdated(81, { groupId: -1 });

    // Now debugger.attach finishes.
    resolveAttach();
    await new Promise((r) => setTimeout(r, 25));

    // Must immediately call debugger.detach and NEVER record tab 81 as attached!
    expect(mock.chrome.debugger.detach).toHaveBeenCalledWith({ tabId: 81 });
    expect(controller.getAttachedTabs().has(81)).toBe(false);
    expect(mock.postedNativeMessages).not.toContainEqual(
      expect.objectContaining({ kind: 'tab_lifecycle', event: 'attached', targetId: 'tab-81' }),
    );
  });
});

describe('apps/browser-extension popup visual craft & state contracts (VISUAL-LAB-EXTENSION-POPUP-1210)', () => {
  it('popup.html and popup.css match the 360px Design Lab structure and controls', () => {
    const html = readFileSync(join(EXTENSION_DIR, 'popup.html'), 'utf8');
    const css = readFileSync(join(EXTENSION_DIR, 'popup.css'), 'utf8');

    expect(css).toContain('width: 360px;');

    expect(html).toContain('id="groupsSection"');
    expect(html).toContain('id="connectSection"');
    expect(html).toContain('id="captureSection"');
    expect(html).toContain('id="destSessionBtn"');
    expect(html).toContain('id="destSideChatBtn"');
    expect(html).toContain('id="captureTabBtn"');
    expect(html).toContain('id="pickElementBtn"');
    expect(html).toContain('id="captureConsoleBtn"');
    expect(html).toContain('id="privacyFooterText"');
    expect(html).toContain('id="openHappierBtn"');
  });

  it('keeps Browser groups distinct when they share a capture Session', async () => {
    const { presentTabGroups } = await import('../../../../../browser-extension/popup.js');
    const now = 1_000_000_000;

    const groups = presentTabGroups([
      { browserSessionId: 'browser-auth', groupId: 1, sessionId: 'sess-1', title: 'happier · Auth refactor', tabCount: 2, color: 'blue', lastStep: { kind: 'click', target: 'Sign in', at: now - 2_000 } },
      { browserSessionId: 'browser-billing', groupId: 2, sessionId: 'sess-1', title: 'happier · Billing QA', tabCount: 1, color: 'orange', lastStep: { kind: 'scroll', at: now - 8 * 60_000 } },
    ], now);

    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({
      label: 'Auth refactor',
      key: 'browser-auth',
      sessionId: 'sess-1',
      count: 2,
      color: 'blue',
      status: 'working',
      activity: 'clicked “Sign in”',
      skippedCount: 0,
    });
    expect(groups[1]).toMatchObject({
      label: 'Billing QA',
      key: 'browser-billing',
      sessionId: 'sess-1',
      count: 1,
      color: 'orange',
      status: 'idle',
      activity: 'last step 8 min ago',
      skippedCount: 0,
    });
  });

  it('derivePopupViewModel distinguishes connected populated, empty, offline, policy-denied, and Firefox capture-only states', async () => {
    const { derivePopupViewModel } = await import('../../../../../browser-extension/popup.js');

    const offline = derivePopupViewModel({ connected: false, supportsCdpAutomation: true }, { destination: 'active_session' });
    expect(offline.mode).toBe('offline');
    expect(offline.connectionText).toBe('Not connected');
    expect(offline.captureDisabled).toBe(true);
    expect(offline.privacyText).toContain('stay in Chrome');

    const empty = derivePopupViewModel({ connected: true, supportsCdpAutomation: true, machineLabel: 'MacBook Pro', groups: [] }, { destination: 'active_session' });
    expect(empty.mode).toBe('empty');
    expect(empty.connectionText).toBe('Connected · MacBook Pro');
    expect(empty.captureDisabled).toBe(false);

    const errored = derivePopupViewModel(
      {
        connected: true,
        supportsCdpAutomation: true,
        machineLabel: 'MacBook Pro',
        groups: [{ browserSessionId: 'browser-auth', groupId: 1, title: 'happier · Auth refactor', tabCount: 2,
          skippedTabs: [{ tabId: 4, title: 'Settings', reason: 'browser_page' }] }],
      },
      { destination: 'side_chat' },
    );
    expect(errored.mode).toBe('groups');
    expect(errored.notices[0]).toMatchObject({ tone: 'error', title: expect.stringContaining('Settings') });

    const firefox = derivePopupViewModel({ connected: true, supportsCdpAutomation: false }, { destination: 'active_session' });
    expect(firefox.mode).toBe('capture_only');
    expect(firefox.connectionText).toContain('Capture only');
    expect(firefox.captureDisabled).toBe(false);
    const offlineFirefox = derivePopupViewModel({ connected: false, supportsCdpAutomation: false }, { destination: 'active_session' });
    expect(offlineFirefox.privacyText).toBe('Happier sees nothing until you connect and send it.');
  });

  it('routes global and named Browser groups separately after an extension worker restart', async () => {
    const mock = createMockChrome();
    mock.tabs.set(71, { id: 71, url: 'https://example.com/a', title: 'A', groupId: -1, windowId: 1 });
    mock.tabs.set(72, { id: 72, url: 'https://example.com/b', title: 'B', groupId: -1, windowId: 1 });

    let runtimeMessageListener: ((msg: Record<string, unknown>, sender: unknown, sendResponse: (res: unknown) => void) => unknown) | null = null;
    (mock.chrome.runtime as Record<string, unknown>).onMessage = {
      addListener: (fn: (msg: Record<string, unknown>, sender: unknown, sendResponse: (res: unknown) => void) => unknown) => {
        runtimeMessageListener = fn;
      },
    };

    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    // Both groups share a label. Only the second has an admitted capture Session.
    await controller.handleNativeMessage({
      kind: 'attach_tab',
      requestId: 'req-id-1',
      tabId: 71,
      sessionId: 'browser_surface:details:browser_launchpad',
      sessionLabel: 'Design Review',
    });
    await controller.handleNativeMessage({
      kind: 'attach_tab',
      requestId: 'req-id-2',
      tabId: 72,
      browserSessionId: 'browser_surface:session:design_review',
      captureSessionId: 'sess-canonical-beta',
      sessionLabel: 'Design Review',
    });

    controller.disconnect();
    const restartedController = createExtensionController(mock.chrome);
    await restartedController.init();
    await restartedController.handleNativeMessage({ kind: 'bridge_ready' });

    let popupStatus: Record<string, unknown> | null = null;
    runtimeMessageListener!({ kind: 'popup_status' }, {}, (res) => {
      popupStatus = res as Record<string, unknown>;
    });

    expect(popupStatus).not.toBeNull();
    const { groups } = popupStatus as unknown as { groups: Array<Record<string, unknown>> };
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({
      browserSessionId: 'browser_surface:details:browser_launchpad',
      title: 'happier · Design Review',
      tabCount: 1,
    });
    expect(groups[0]).not.toHaveProperty('sessionId');
    expect(groups[1]).toMatchObject({
      browserSessionId: 'browser_surface:session:design_review',
      sessionId: 'sess-canonical-beta',
      title: 'happier · Design Review',
      tabCount: 1,
    });

    const { derivePopupViewModel, resolveDestinationOptions } = await import('../../../../../browser-extension/popup.js');

    const vm = derivePopupViewModel(popupStatus!, { destination: 'active_session' });
    // Identical display labels do not collapse independent browser groups.
    expect(vm.groups).toHaveLength(2);

    const options = resolveDestinationOptions(vm);
    expect(options).toEqual([
      { value: '', sessionId: '', label: 'Active Session' },
      { value: 'browser_surface:session:design_review', sessionId: 'sess-canonical-beta', label: 'Design Review' },
    ]);

    mock.chrome.scripting.executeScript.mockResolvedValue([{ result: { kind: 'tab', text: 'page' } }]);
    mock.chrome.tabs.query.mockResolvedValue([mock.tabs.get(72)!]);
    for (const option of options) {
      expect(await restartedController.triggerActiveTabCapture({
        mode: 'tab', destination: 'active_session', sessionId: option.sessionId,
      })).toEqual({ ok: true });
    }
    const captures = mock.postedNativeMessages.filter(
      (message) => (message as Record<string, unknown>).kind === 'capture_submit',
    );
    expect(captures).toHaveLength(2);
    expect(captures[0]).not.toHaveProperty('sessionId');
    expect(captures[1]).toMatchObject({ sessionId: 'sess-canonical-beta' });

    // Unscoped tab (no sessionId) NEVER reuses sessionLabel as sessionId
    const unscopedVm = derivePopupViewModel(
      {
        connected: true,
        supportsCdpAutomation: true,
        groups: [{ browserSessionId: 'unscoped-session-1', groupId: 9, title: 'happier · Custom Label', tabCount: 1 }],
      },
      { destination: 'active_session' },
    );
    const unscopedOptions = resolveDestinationOptions(unscopedVm);
    expect(unscopedOptions).toEqual([{ value: '', sessionId: '', label: 'Active Session' }]);
  });

  it('routes pointer overlay show/clear through attached CDP Runtime.evaluate (zero chrome.scripting) and emits typed error on restricted pages', async () => {
    const mock = createMockChrome();
    mock.chrome.scripting.executeScript.mockRejectedValue(
      new Error('Cannot access contents of the page. Extension manifest must request permission to access the respective host.'),
    );

    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    await controller.handleNativeMessage({
      kind: 'open_tab',
      requestId: 'req-ptr-open',
      url: 'https://example.com/app',
      focus: false,
      sessionId: 'sess-ptr-1',
      sessionLabel: 'Pointer Test',
    });

    const openReply = mock.postedNativeMessages.find(
      (m) => (m as Record<string, unknown>).requestId === 'req-ptr-open',
    ) as { result: { targetId: string } };
    const targetId = openReply.result.targetId;

    mock.chrome.debugger.sendCommand.mockClear();
    mock.chrome.scripting.executeScript.mockClear();

    // Mouse event must render pointer via CDP Runtime.evaluate, never chrome.scripting.executeScript
    await controller.handleNativeMessage({
      kind: 'cdp_command',
      requestId: 'req-ptr-click',
      targetId,
      method: 'Input.dispatchMouseEvent',
      params: { type: 'mousePressed', x: 120, y: 240, button: 'left', clickCount: 1 },
    });

    expect(mock.chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(mock.chrome.debugger.sendCommand).toHaveBeenCalledWith(
      expect.objectContaining({ tabId: expect.any(Number) }),
      'Runtime.evaluate',
      expect.objectContaining({
        expression: expect.stringContaining('data-happier-agent-pointer'),
        returnByValue: true,
      }),
    );

    // Restricted page / Runtime.evaluate failure emits typed overlay_skipped diagnostic instead of silent catch
    mock.postedNativeMessages.length = 0;
    mock.chrome.debugger.sendCommand.mockImplementationOnce(async () => {
      throw new Error('Cannot access a chrome:// URL');
    });
    await controller.handleNativeMessage({
      kind: 'cdp_command',
      requestId: 'req-ptr-restricted',
      targetId,
      method: 'Input.dispatchMouseEvent',
      params: { type: 'mouseMoved', x: 10, y: 20 },
    });
    expect(mock.chrome.scripting.executeScript).not.toHaveBeenCalled();
    const skippedDiagnostic = mock.postedNativeMessages.find(
      (m) => (m as Record<string, unknown>).kind === 'overlay_diagnostic',
    ) as Record<string, unknown> | undefined;
    expect(skippedDiagnostic).toMatchObject({
      kind: 'overlay_diagnostic',
      event: 'overlay_skipped',
      targetId,
      errorCode: 'overlay_skipped',
    });
    expect(skippedDiagnostic).not.toHaveProperty('error');

    // Closing tab removes pointer via Runtime.evaluate BEFORE debugger.detach, never chrome.scripting
    const callOrder: string[] = [];
    mock.chrome.debugger.sendCommand.mockImplementation(async (_target, method) => {
      callOrder.push(`sendCommand:${String(method)}`);
      return { result: { value: { ok: true } } };
    });
    mock.chrome.debugger.detach.mockImplementation(async () => {
      callOrder.push('debugger.detach');
    });

    await controller.handleNativeMessage({
      kind: 'close_tab',
      requestId: 'req-ptr-close',
      targetId,
    });
    expect(mock.chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(callOrder.indexOf('sendCommand:Runtime.evaluate')).toBeGreaterThanOrEqual(0);
    expect(callOrder.indexOf('debugger.detach')).toBeGreaterThan(callOrder.indexOf('sendCommand:Runtime.evaluate'));
  });

  it('cleans up newly created tab/group on failed open_tab and ungroups (never closes) user tab on failed attach_tab', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();

    // 1. Failed open_tab: debugger.attach rejects -> newly created mine tab is removed, zero attached records
    mock.chrome.debugger.attach.mockRejectedValueOnce(new Error('Enterprise policy forbids debugger attachment'));
    await controller.handleNativeMessage({
      kind: 'open_tab',
      requestId: 'req-fail-open',
      url: 'https://example.com/blocked',
      focus: false,
      sessionId: 'sess-fail-open',
      sessionLabel: 'Fail Open',
    });

    expect(mock.chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(mock.chrome.tabs.remove).toHaveBeenCalledTimes(1);
    expect(controller.getAttachedTabs().size).toBe(0);
    const openFailReply = mock.postedNativeMessages.find(
      (m) => (m as Record<string, unknown>).requestId === 'req-fail-open',
    ) as Record<string, unknown>;
    expect(openFailReply).toMatchObject({
      kind: 'bridge_reply',
      requestId: 'req-fail-open',
      ok: false,
      errorCode: 'bridge_command_failed',
      error: expect.stringContaining('Enterprise policy'),
    });

    // 2. Failed attach_tab on existing user tab: NEVER removes user tab, ungroups it out of newly created group
    mock.chrome.tabs.remove.mockClear();
    mock.chrome.tabs.ungroup.mockClear();
    mock.tabs.set(88, { id: 88, url: 'https://user.example.com', title: 'User Tab', groupId: -1, windowId: 1 });
    mock.chrome.debugger.attach.mockRejectedValueOnce(new Error('User cancelled attach'));

    await controller.handleNativeMessage({
      kind: 'attach_tab',
      requestId: 'req-fail-attach',
      tabId: 88,
      sessionId: 'sess-fail-attach',
      sessionLabel: 'Fail Attach',
    });

    expect(mock.chrome.tabs.remove).not.toHaveBeenCalled();
    expect(mock.chrome.tabs.ungroup).toHaveBeenCalledWith(88);
    expect(mock.tabs.get(88)?.groupId).toBe(-1);
    expect(controller.getAttachedTabs().size).toBe(0);
    const attachFailReply = mock.postedNativeMessages.find(
      (m) => (m as Record<string, unknown>).requestId === 'req-fail-attach',
    ) as Record<string, unknown>;
    expect(attachFailReply).toMatchObject({
      kind: 'bridge_reply',
      requestId: 'req-fail-attach',
      ok: false,
      errorCode: 'bridge_command_failed',
      error: expect.stringContaining('User cancelled attach'),
    });
  });
});
