import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

import { BrowserBridgeStatusResultV1Schema, type BrowserBridgeStatusResultV1 } from '@happier-dev/protocol/actions/browserBridgeActions';

import { logger } from '@/ui/logger';
import { createControlAdapterAutomationTransport } from '../automation/adapters/controlBridge';
import { createBrowserCdpScreencastProducer } from '../capture/cdpScreencast';
import { createMockChrome } from './extension.testkit';
import { createBrowserDaemonControlBroker } from '../control/broker';
import { createBrowserDaemonControlRoutes } from '../control/routes';
import { createBrowserSidecarCdpControlAdapter } from '../sidecar/controlAdapter';
import { browserCommandScope } from '../control/types';
import { createExtensionBridgeActionHandler } from './extensionBridgeActionHandler';
import { createExtensionBridgeControlAdapter } from './extensionBridgeBrokerAdapter';
import { createExtensionCdpControlTransport } from './extensionCdpControlTransport';

const ACCOUNT = 'browser-owner';
type Group = Readonly<{
  groupId: number; key: string; title: string; sessionLabel: string; sessionId?: string; tabCount: number; color?: string;
  pausedTabCount?: number; skippedTabs?: readonly Readonly<{ tabId: number; title: string; reason: string }>[];
  lastStep?: Readonly<{ kind: string; target?: string; at: number }>;
}>;

/** The real extension controller, popup model, daemon bridge and status Action over a stubbed `chrome`. */
async function connectExtension(
  sessionNames: Readonly<Record<string, string>> = {},
  intercept?: (frame: Record<string, unknown>, deliver: () => void) => void,
) {
  const mock = createMockChrome();
  const bridge = createExtensionCdpControlTransport({ custodianAccountId: ACCOUNT, readSessionLabel: sessionId => sessionNames[sessionId] });
  const broker = createBrowserDaemonControlBroker();
  const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: ACCOUNT, ownsView: broker.ownsView });
  const unregister = broker.registerAdapter(adapter);
  const routes = createBrowserDaemonControlRoutes({ broker });
  const actions = createExtensionBridgeActionHandler({ bridge, adapter, custodianAccountId: ACCOUNT, featureGate: { isEnabled: () => true } });
  const { createExtensionController } = await import('../../../../../browser-extension/background.js');
  const { derivePopupViewModel } = await import('../../../../../browser-extension/popup.js');
  const controller = createExtensionController(mock.chrome);
  const send = mock.nativePort.postMessage.getMockImplementation()!;
  mock.nativePort.postMessage.mockImplementation(message => { bridge.handleIncomingBridgeMessage(message); send(message); });
  await controller.init();
  const bindWriter = (stream?: string) => bridge.attachBridgeWriter(frame => {
    const deliver = () => mock.emitNativeMessage(frame);
    if (intercept) intercept(frame, deliver);
    else deliver();
  }, stream ? { id: stream, close: () => {} } : undefined);
  let detachWriter = bindWriter();
  await mock.sendPopupMessage({ kind: 'popup_connect' });
  mock.emitNativeMessage({ kind: 'bridge_ready', machineLabel: 'MacBook Pro' });
  const requester = { actorAccountId: ACCOUNT };
  const context = { authenticatedLocalRootCustody: { accountId: ACCOUNT, machineId: 'm', installationId: 'i', serverIdentityId: 'h' } };
  return {
    mock, bridge, controller, requester, broker, adapter, routes, context,
    reconnectWriter: (stream: string) => { detachWriter(); detachWriter = bindWriter(stream); },
    readStatus: async () => BrowserBridgeStatusResultV1Schema.parse(await actions.execute('browser.bridge.status', {}, context)),
    watchStatus: (known: BrowserBridgeStatusResultV1) => actions.watchStatus({ known }, context),
    popup: async (now?: number) => derivePopupViewModel(
      await mock.sendPopupMessage({ kind: 'popup_status' }), { destination: 'active_session', now }),
    daemonGroups: async () => ((await actions.execute('browser.bridge.status', {}, {
      authenticatedLocalRootCustody: { accountId: ACCOUNT, machineId: 'm', installationId: 'i', serverIdentityId: 'h' },
    })) as { groups?: readonly Group[] }).groups,
    attachTab: (tabId: number, signal?: AbortSignal, viewId?: string, browserSessionId = 'surface-sess-auth') =>
      actions.execute('browser.bridge.attachTab', { tabId, browserSessionId, viewId }, { ...context, signal }),
    detachAll: (input: unknown) => actions.execute('browser.bridge.detachAll', input, {
      authenticatedLocalRootCustody: { accountId: ACCOUNT, machineId: 'm', installationId: 'i', serverIdentityId: 'h' },
    }),
    open: (url = 'https://example.test/login', label = 'Auth refactor', sessionId = 'sess-auth') => bridge.openPage({
      url, focus: false, browserSessionId: `surface-${sessionId}`, viewId: 'view-1', sessionLabel: label,
      sessionBrowserPolicy: { sessionId }, requester,
    }),
    dragIn: async (tabId: number, groupId: number) => {
      const countTabs = async () => (await mock.sendPopupMessage({ kind: 'popup_status' }) as { groups: readonly Group[] })
        .groups[0]?.tabCount ?? 0;
      const before = await countTabs();
      mock.tabs.get(tabId)!.groupId = groupId;
      mock.emitTabUpdated(tabId, { groupId });
      await vi.waitFor(async () => expect(await countTabs()).toBe(before + 1));
    },
    dispose: () => { controller.disconnect(); detachWriter(); actions.dispose?.(); unregister(); void adapter.dispose(); bridge.dispose(); },
  };
}

describe('browser extension tab groups', () => {

  const identity = { browserSessionId: 'surface-sess-auth', viewId: 'contested' };
  const page = (engineOverride: 'managed' | 'userBrowser', commandId: string = engineOverride) => ({
    ...identity, kind: 'openView' as const, commandId, platform: 'desktop' as const, focus: false, engineOverride,
    target: { kind: 'externalUrl' as const, targetId: commandId, url: 'https://example.test/' },
  });
  const close = { ...identity, kind: 'closeView' as const, commandId: 'close' };
  const reload = { ...identity, kind: 'reload' as const, commandId: 'reload' };
  const borrowed = (id: number) => ({ id, url: 'https://other.test/', title: 'Other', groupId: -1, windowId: 1 });

  it.each(['before', 'after'] as const)('keeps the viewer when the main frame commits %s the debugger refusal', async order => {
    const ext = await connectExtension();
    const producer = createBrowserCdpScreencastProducer({ contextCapture: ext.adapter.contextCapture });
    const restartEntered = Promise.withResolvers<void>();
    const refusedRestart = Promise.withResolvers<Record<string, unknown>>();
    const sendCommand = ext.mock.chrome.debugger.sendCommand;
    const send = sendCommand.getMockImplementation()!;
    const frames: string[] = [];
    const errors: unknown[] = [];
    const wireError = JSON.stringify({ code: -32000, message: 'Not attached to an active page' });
    let starts = 0;
    sendCommand.mockImplementation((target, method, params) => {
      if (method === 'Page.startScreencast' && ++starts === 2) {
        restartEntered.resolve();
        return refusedRestart.promise;
      }
      return send(target, method, params);
    });

    try {
      await expect(ext.routes.dispatchCommand(page('userBrowser'), ext.context)).resolves.toMatchObject({ status: 'dispatched' });
      const [tab] = ext.mock.tabs.values();
      const viewer = await producer.start({
        view: identity, purpose: 'humanViewer',
        onFrame: frame => frames.push(frame.dataBase64),
        onError: error => errors.push(error),
      });
      expect(viewer).not.toBeNull();

      const paint = (data: string) => ext.mock.emitDebuggerEvent(tab.id, 'Page.screencastFrame', { sessionId: 1, data });
      const frame = { id: 'main-frame', loaderId: 'form-post', url: 'https://example.test/posted' };
      const commit = async () => {
        ext.mock.emitDebuggerEvent(tab.id, 'Page.frameNavigated', { frame });
        await vi.waitFor(() => expect(ext.mock.postedNativeMessages).toContainEqual(expect.objectContaining({
          kind: 'cdp_event', method: 'Page.frameNavigated', params: { frame },
        })));
      };

      paint('b2xk');
      await vi.waitFor(() => expect(frames).toEqual(['b2xk']));
      await ext.adapter.contextCapture.resolveViewportOwner!(identity)!.setViewport(
        identity, { width: 800, height: 600, deviceScaleFactor: 1 },
      );
      await restartEntered.promise;

      if (order === 'before') await commit();
      refusedRestart.reject(new Error(wireError));
      await vi.waitFor(() => expect(ext.mock.postedNativeMessages).toContainEqual(expect.objectContaining({
        kind: 'bridge_reply', ok: false, errorCode: 'bridge_command_failed', error: wireError,
      })));
      if (order === 'after') {
        expect(starts).toBe(2);
        await commit();
      }

      await vi.waitFor(() => expect(starts === 3 || errors.length > 0).toBe(true));
      expect(errors).toEqual([]);
      expect(starts).toBe(3);
      paint('bmV3');
      await vi.waitFor(() => expect(frames).toEqual(['b2xk', 'bmV3']));
      await viewer?.stop();
    } finally {
      refusedRestart.resolve({});
      try { await producer.dispose(); } finally { ext.dispose(); }
    }
  });

  it.each(['managed', 'userBrowser'] as const)('leaves one owner after overlapping %s-first opens', async firstEngine => {
    const ext = await connectExtension();
    const boundary = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const secondEngine = firstEngine === 'managed' ? 'userBrowser' : 'managed';
    const create = ext.mock.chrome.tabs.create.getMockImplementation()!;
    ext.mock.chrome.tabs.create.mockImplementation(async options => {
      if (firstEngine === 'userBrowser') { started.resolve(); await boundary.promise; }
      return create(options);
    });
    const managedPages = new Set<string>();
    const managed = createBrowserSidecarCdpControlAdapter({
      browserSessionId: identity.browserSessionId, sidecarId: 'managed',
      transport: {
        openPage: async () => {
          if (firstEngine === 'managed') { started.resolve(); await boundary.promise; }
          managedPages.add('managed-page');
          return { targetId: 'managed-page', sessionId: 'cdp-managed' };
        },
        dispatchPageCommand: async () => ({}),
        dispatchBrowserCommand: async ({ method, params }) => ({
          success: method === 'Target.closeTarget' && managedPages.delete(String(params?.targetId)),
        }),
      },
    });
    const unregister = ext.broker.registerAdapter(managed);
    try {
      const first = ext.routes.dispatchCommand(page(firstEngine), ext.context);
      await started.promise;
      const second = ext.routes.dispatchCommand(page(secondEngine), ext.context);
      await new Promise<void>(resolve => setImmediate(resolve));
      boundary.resolve();
      expect(await Promise.all([first, second])).toMatchObject([{ status: 'dispatched' }, { status: 'dispatched' }]);
      expect([ext.adapter.ownsView(identity), managed.ownsView(identity)].filter(Boolean)).toHaveLength(1);
      const views = ext.routes.listViews(identity.browserSessionId, ext.context);
      expect(views).toHaveLength(managedPages.size + ext.mock.tabs.size);
      for (const { viewId } of views) {
        await expect(ext.routes.dispatchCommand({ ...close, viewId }, ext.context)).resolves.toMatchObject({ status: 'dispatched' });
      }
      expect(views.some(view => ext.broker.ownsView(view))).toBe(false);
      expect(managedPages.size + ext.mock.tabs.size).toBe(0);
    } finally { boundary.resolve(); unregister(); await managed.dispose(); ext.dispose(); }
  });

  it('only publishes the current Open when replacement cleanup overlaps another Open', async () => {
    const ext = await connectExtension();
    const detaching = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const first = { ...page('userBrowser', 'first'), target: { kind: 'externalUrl' as const, targetId: 'first', url: 'https://first.test/' } };
    const second = { ...page('userBrowser', 'second'), target: { kind: 'externalUrl' as const, targetId: 'second', url: 'https://second.test/' } };
    ext.mock.tabs.set(77, borrowed(77));
    try {
      await expect(ext.attachTab(77, undefined, identity.viewId)).resolves.toMatchObject({ status: 'attached' });
      ext.mock.chrome.debugger.detach.mockImplementationOnce(async () => { detaching.resolve(); await release.promise; });
      const opening = ext.routes.dispatchCommand(first, ext.context);
      await detaching.promise;
      await expect(ext.routes.dispatchCommand(second, ext.context)).resolves.toMatchObject({
        status: 'dispatched', events: [{ kind: 'viewOpened', currentUrl: second.target.url }],
      });
      release.resolve();
      const firstResult = await opening;
      expect([...ext.mock.tabs.values()].map(tab => tab.url)).toEqual([borrowed(77).url, second.target.url]);
      expect(ext.routes.listViews(identity.browserSessionId, ext.context)).toMatchObject([{ target: second.target }]);
      await expect(ext.routes.dispatchCommand(reload, ext.context)).resolves.toMatchObject({ status: 'dispatched' });
      expect(firstResult).toMatchObject({ status: 'dispatched', events: [] });
    } finally { release.resolve(); ext.dispose(); }
  });

  it.each(['personal replacement', 'managed replacement', 'cancelled'] as const)('settles the actual old tab after Close (%s)', async mode => {
    const ext = await connectExtension();
    const detaching = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const abort = new AbortController();
    const managed = createBrowserSidecarCdpControlAdapter({
      browserSessionId: identity.browserSessionId, sidecarId: 'managed',
      transport: {
        openPage: async () => ({ targetId: 'managed-page', sessionId: 'cdp-managed' }),
        dispatchPageCommand: async () => ({}),
        dispatchBrowserCommand: async () => ({ success: true }),
      },
    });
    const unregister = ext.broker.registerAdapter(managed);
    ext.mock.tabs.set(77, borrowed(77));
    ext.mock.chrome.debugger.detach.mockImplementationOnce(async () => { detaching.resolve(); await release.promise; });
    try {
      await expect(ext.attachTab(77, undefined, identity.viewId)).resolves.toMatchObject({ status: 'attached' });
      const closing = ext.routes.dispatchCommand(close, { ...ext.context, signal: abort.signal });
      await detaching.promise;
      if (mode === 'cancelled') {
        abort.abort();
        await expect(closing).resolves.toMatchObject({ status: 'failed' });
      } else {
        const engine = mode === 'managed replacement' ? 'managed' : 'userBrowser';
        await expect(ext.routes.dispatchCommand(page(engine), ext.context)).resolves.toMatchObject({ status: 'dispatched' });
      }
      release.resolve();
      const result = await closing;
      await vi.waitFor(() => {
        expect(ext.bridge.readAttachedTabCount()).toBe(mode === 'personal replacement' ? 1 : 0);
        expect(ext.routes.listViews(identity.browserSessionId, ext.context)).toMatchObject(mode === 'cancelled' ? [] : [identity]);
        expect(ext.routes.listViews(identity.browserSessionId, ext.context)).toHaveLength(mode === 'cancelled' ? 0 : 1);
      });
      if (mode !== 'cancelled') {
        expect(result).toMatchObject({ status: 'dispatched', events: [] });
        await expect(ext.routes.dispatchCommand(reload, ext.context)).resolves.toMatchObject({ status: 'dispatched' });
      }
      expect(ext.mock.tabs.get(77)?.groupId).toBe(-1);
      expect(ext.mock.chrome.tabs.remove).not.toHaveBeenCalledWith(77);
    } finally { release.resolve(); unregister(); await managed.dispose(); ext.dispose(); }
  });

  it.each(['lookup', 'setup and reattach', 'withdraw and reattach'] as const)('keeps an interrupted explicit Attach from surviving (%s)', async phase => {
    const ext = await connectExtension();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const abort = new AbortController();
    ext.mock.tabs.set(77, borrowed(77));
    try {
      await expect(ext.routes.dispatchCommand({ ...page('userBrowser'), viewId: 'view-1' }, ext.context))
        .resolves.toMatchObject({ status: 'dispatched' });
      const finish = async () => { entered.resolve(); await release.promise; };
      if (phase === 'lookup') {
        const get = ext.mock.chrome.tabs.get.getMockImplementation()!;
        ext.mock.chrome.tabs.get.mockImplementationOnce(async id => { await finish(); return get(id); });
      } else {
        if (phase === 'setup and reattach') {
          const send = ext.mock.chrome.debugger.sendCommand.getMockImplementation()!;
          let firstSetup = true;
          ext.mock.chrome.debugger.sendCommand.mockImplementation(async (target, method) => {
            if (target.tabId === 77 && method === 'Runtime.enable' && firstSetup) { firstSetup = false; await finish(); }
            return send(target, method);
          });
        }
        // Chrome refuses a retry while it is still granting or holding the withdrawn debugger attachment.
        let attached = false;
        let firstAttach = true;
        ext.mock.chrome.debugger.attach.mockImplementation(async ({ tabId }) => {
          if (tabId !== 77) return;
          if (attached) throw new Error('Another debugger is already attached');
          attached = true;
          if (firstAttach && phase === 'withdraw and reattach') {
            firstAttach = false;
            await finish();
          }
        });
        ext.mock.chrome.debugger.detach.mockImplementation(async ({ tabId }) => { if (tabId === 77) attached = false; });
      }
      const interrupted = ext.attachTab(77, abort.signal, 'old');
      await entered.promise;
      if (phase === 'withdraw and reattach') {
        await ext.detachAll({});
      } else {
        abort.abort();
        await expect(interrupted).resolves.toMatchObject({ ok: false, errorCode: 'request_aborted' });
      }
      const reattach = phase === 'lookup' ? undefined : ext.attachTab(77, undefined, 'new');
      await new Promise<void>(resolve => setImmediate(resolve));
      release.resolve();
      await expect(interrupted).resolves.toMatchObject(phase === 'withdraw and reattach'
        ? { status: 'failed' }
        : { ok: false, errorCode: 'request_aborted' });
      if (reattach) await expect(reattach).resolves.toMatchObject({ status: 'attached' });
      // Flush the old native command before checking the real extension and daemon inventories.
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(ext.controller.getAttachedTabs().has(77)).toBe(Boolean(reattach));
      expect(ext.mock.tabs.has(77)).toBe(true);
      const live = ext.routes.listViews(identity.browserSessionId, ext.context).filter(view => ext.broker.ownsView(view));
      expect(live.map(view => view.viewId)).toEqual(
        phase === 'withdraw and reattach' ? ['new'] : reattach ? ['view-1', 'new'] : ['view-1'],
      );
      if (reattach) await expect(ext.routes.dispatchCommand({ ...reload, viewId: 'new' }, ext.context)).resolves.toMatchObject({ status: 'dispatched' });
    } finally { release.resolve(); ext.dispose(); }
  });

  it.each([false, true])('releases a late Attach reply by attachment identity (reattached: %s)', async reattach => {
    const ext = await connectExtension();
    const held = Promise.withResolvers<unknown>();
    const abort = new AbortController();
    ext.mock.tabs.set(77, borrowed(77));
    const send = ext.mock.nativePort.postMessage.getMockImplementation()!;
    let holdAttach = true;
    ext.mock.nativePort.postMessage.mockImplementation(message => {
      if (holdAttach && message && typeof message === 'object' && 'kind' in message && message.kind === 'bridge_reply') {
        holdAttach = false;
        held.resolve(message);
      } else {
        send(message);
      }
    });
    try {
      const attaching = ext.attachTab(77, abort.signal, 'abandoned');
      const reply = await held.promise;
      abort.abort();
      await expect(attaching).resolves.toMatchObject({ ok: false, errorCode: 'request_aborted' });
      if (reattach) {
        await ext.detachAll({});
        await expect(ext.attachTab(77, undefined, 'replacement')).resolves.toMatchObject({ status: 'attached' });
      }
      send(reply);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(ext.controller.getAttachedTabs().has(77)).toBe(reattach);
      expect(ext.bridge.readAttachedTabCount()).toBe(reattach ? 1 : 0);
      expect(ext.routes.listViews(identity.browserSessionId, ext.context).map(view => view.viewId))
        .toEqual(reattach ? ['replacement'] : []);
      expect(ext.mock.tabs.has(77)).toBe(true);
      expect(ext.mock.chrome.tabs.remove).not.toHaveBeenCalled();
    } finally { ext.dispose(); }
  });

  it('keeps a newer attachment in status when Detach all finishes', async () => {
    const ext = await connectExtension();
    const detaching = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    ext.mock.tabs.set(77, borrowed(77));
    try {
      await ext.open();
      ext.mock.chrome.debugger.detach.mockImplementationOnce(async () => { detaching.resolve(); await release.promise; });
      const withdrawing = ext.detachAll({});
      await detaching.promise;
      await expect(ext.attachTab(77)).resolves.toMatchObject({ status: 'attached' });
      const newer = await ext.readStatus();
      expect(newer.attachedTabCount).toBe(1);
      release.resolve();
      await withdrawing;
      expect((await ext.readStatus()).attachedTabCount).toBe(1);
      expect((await ext.popup()).groups).toHaveLength(1);
    } finally { release.resolve(); ext.dispose(); }
  });

  it.each(['detach all', 'paused tab closed', 'paused tab moved'] as const)('reports final Chrome withdrawal (%s)', async mode => {
    const ext = await connectExtension();
    ext.mock.tabs.set(77, borrowed(77));
    try {
      await expect(ext.attachTab(77, undefined, identity.viewId)).resolves.toMatchObject({ status: 'attached' });
      if (mode !== 'detach all') {
        ext.mock.emitDebuggerDetach(77, 'canceled_by_user');
        expect(ext.broker.listViews(identity.browserSessionId, { requester: ext.requester })[0]?.events)
          .toMatchObject([{ kind: 'adapterUnavailable', reasonCode: 'user_revoked' }]);
      }
      if (mode === 'paused tab closed') ext.mock.emitTabRemoved(77);
      else if (mode === 'paused tab moved') {
        ext.mock.tabs.get(77)!.groupId = -1;
        ext.mock.emitTabUpdated(77, { groupId: -1 });
      } else await ext.detachAll({});
      await vi.waitFor(() => expect(ext.broker.listViews(identity.browserSessionId, { requester: ext.requester })[0]?.events)
        .toMatchObject([{ kind: 'adapterUnavailable', reasonCode: mode === 'paused tab closed' ? 'tab_closed' : 'group_exit' }]));
      expect((await ext.popup()).groups).toHaveLength(0);
    } finally { ext.dispose(); }
  });

  it('needs explicit Attach after the only skipped tab leaves its group after reconnect', async () => {
    const ext = await connectExtension();
    try {
      const original = await ext.open();
      const groupId = ext.mock.tabs.get(10)!.groupId;
      await ext.mock.sendPopupMessage({ kind: 'popup_disconnect' });
      ext.mock.tabs.set(77, { ...borrowed(77), groupId });
      ext.mock.emitTabUpdated(77, { groupId });
      await vi.waitFor(async () => expect((await ext.daemonGroups())?.[0]?.skippedTabs
        ?? (await ext.mock.sendPopupMessage({ kind: 'popup_status' }) as { groups: Group[] }).groups[0]?.skippedTabs)
        .toMatchObject([{ tabId: 77, reason: 'daemon_unavailable' }]));
      await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
      ext.mock.emitNativeMessage({ kind: 'bridge_ready' });
      await ext.bridge.closeTab({ ...original, requester: ext.requester });
      expect((await ext.daemonGroups())![0]).toMatchObject({ tabCount: 1, skippedTabs: [{ tabId: 77 }] });
      let admissions = 0;
      ext.bridge.setDragInAuthorizer(async () => { admissions += 1; return { allowed: true }; });
      ext.mock.tabs.get(77)!.groupId = -1;
      ext.mock.groups.delete(groupId); // Chrome removes a native group when its last member leaves.
      ext.mock.emitTabUpdated(77, { groupId: -1 });
      await vi.waitFor(async () => expect((await ext.popup()).groups).toHaveLength(0));
      expect(admissions).toBe(0);
      expect(ext.controller.getAttachedTabs().has(77)).toBe(false);
      await expect(ext.attachTab(77)).resolves.toMatchObject({ status: 'attached' });
      expect(ext.controller.getAttachedTabs().has(77)).toBe(true);
    } finally { ext.dispose(); }
  });

  it('shares the only skipped tab of a group once another page is open there, as its notice says', async () => {
    const ext = await connectExtension();
    try {
      const original = await ext.open();
      const groupId = ext.mock.tabs.get(10)!.groupId;
      await ext.mock.sendPopupMessage({ kind: 'popup_disconnect' });
      ext.mock.tabs.set(77, { ...borrowed(77), groupId });
      ext.mock.emitTabUpdated(77, { groupId });
      await vi.waitFor(async () => expect(await ext.mock.sendPopupMessage({ kind: 'popup_status' }))
        .toMatchObject({ groups: [{ skippedTabs: [{ tabId: 77, reason: 'daemon_unavailable' }] }] }));
      await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
      ext.mock.emitNativeMessage({ kind: 'bridge_ready' });
      const besideAnother = (await ext.popup()).notices[0]!.body;
      await ext.bridge.closeTab({ ...original, requester: ext.requester });
      const alone = (await ext.popup()).notices[0]!.body;
      expect(alone).toContain('open another page');
      expect(alone).not.toBe(besideAnother);

      ext.bridge.setDragInAuthorizer(async () => ({ allowed: true }));
      ext.mock.tabs.set(78, borrowed(78));
      await ext.dragIn(78, groupId);
      expect((await ext.popup()).notices[0]!.body).toBe(besideAnother);
      ext.mock.tabs.get(77)!.groupId = -1;
      ext.mock.emitTabUpdated(77, { groupId: -1 });
      await ext.dragIn(77, groupId);
      expect(ext.controller.getAttachedTabs().has(77)).toBe(true);
      expect((await ext.popup()).notices).toEqual([]);
    } finally { ext.dispose(); }
  });

  it.each(['owned', 'borrowed'])('can retry a refused Close on a %s tab', async ownership => {
    const ext = await connectExtension();
    const owned = ownership === 'owned';
    const tabId = owned ? 10 : 77;
    try {
      if (owned) {
        await expect(ext.routes.dispatchCommand(page('userBrowser'), ext.context)).resolves.toMatchObject({ status: 'dispatched' });
      } else {
        ext.mock.tabs.set(tabId, borrowed(tabId));
        await expect(ext.attachTab(tabId, undefined, identity.viewId)).resolves.toMatchObject({ status: 'attached' });
      }
      const edit = owned ? ext.mock.chrome.tabs.remove : ext.mock.chrome.tabs.ungroup;
      edit.mockRejectedValueOnce(new Error('Chrome refused the edit'));
      if (owned) {
        ext.mock.chrome.tabs.remove.mockImplementationOnce(async () => ext.mock.emitTabRemoved(tabId));
      } else {
        ext.mock.chrome.tabs.ungroup.mockImplementationOnce(async () => {
          ext.mock.tabs.get(tabId)!.groupId = -1;
          ext.mock.emitTabUpdated(tabId, { groupId: -1 });
        });
      }
      await expect(ext.routes.dispatchCommand(close, ext.context)).resolves.toMatchObject({
        status: 'failed', completion: 'known', error: { code: 'tab_still_open' },
      });
      expect(ext.routes.listViews(identity.browserSessionId, ext.context)).toMatchObject([{ viewId: identity.viewId }]);
      expect(ext.bridge.readAttachedTabCount()).toBe(1);

      await expect(ext.routes.dispatchCommand(close, ext.context)).resolves.toMatchObject({
        status: 'dispatched', events: [{ kind: 'viewClosed' }],
      });
      expect(ext.mock.tabs.get(tabId)?.groupId).toBe(owned ? undefined : -1);
      expect(ext.routes.listViews(identity.browserSessionId, ext.context)).toEqual([]);
    } finally { ext.dispose(); }
  });

  it('can retry Close after Chromium cancels beforeunload without settling tabs.remove', async () => {
    const ext = await connectExtension();
    const nativeRemove = Promise.withResolvers<void>();
    const send = ext.mock.chrome.debugger.sendCommand.getMockImplementation()!;
    let dialogsEnabled = false;
    ext.mock.chrome.debugger.sendCommand.mockImplementation(async (target, method, params) => {
      const result = await send(target, method, params);
      if (target.tabId === 10 && method === 'Page.enable') dialogsEnabled = true;
      return result;
    });
    try {
      await ext.routes.dispatchCommand(page('userBrowser'), ext.context);
      ext.mock.chrome.tabs.remove.mockImplementationOnce(async tabId => {
        if (dialogsEnabled) {
          ext.mock.emitDebuggerEvent(tabId, 'Page.javascriptDialogOpening', { type: 'beforeunload' });
          ext.mock.emitDebuggerEvent(tabId, 'Page.javascriptDialogClosed', { result: false });
        }
        await nativeRemove.promise;
      });
      let outcome: Awaited<ReturnType<typeof ext.routes.dispatchCommand>> | undefined;
      const closing = ext.routes.dispatchCommand(close, ext.context).then(result => { outcome = result; });
      await vi.waitFor(() => expect(ext.mock.chrome.tabs.remove).toHaveBeenCalledWith(10));

      await vi.waitFor(() => expect(outcome).toMatchObject({
        status: 'failed', completion: 'known', error: { code: 'tab_still_open' },
      }));
      await closing;
      expect(ext.bridge.readAttachedTabCount()).toBe(1);
      expect(ext.mock.tabs.has(10)).toBe(true);

      ext.mock.chrome.tabs.remove.mockImplementationOnce(async () => ext.mock.emitTabRemoved(10));
      await expect(ext.routes.dispatchCommand(close, ext.context)).resolves.toMatchObject({
        status: 'dispatched', events: [{ kind: 'viewClosed' }],
      });
      expect(ext.mock.tabs.has(10)).toBe(false);
    } finally {
      nativeRemove.resolve();
      ext.dispose();
    }
  });

  it.each(['is dragged out', 'is handed to another view'])('never removes a page that %s while Close is still preparing', async change => {
    const ext = await connectExtension();
    const preparing = Promise.withResolvers<void>();
    try {
      await ext.routes.dispatchCommand(page('userBrowser'), ext.context);
      const sendCommand = ext.mock.chrome.debugger.sendCommand;
      const send = sendCommand.getMockImplementation()!;
      sendCommand.mockImplementation(async (target, method) => {
        if (method === 'Target.getTargetInfo') await preparing.promise;
        return send(target, method);
      });
      const calls = sendCommand.mock.calls.length;
      const closing = ext.routes.dispatchCommand(close, ext.context);
      await vi.waitFor(() => expect(sendCommand.mock.calls.slice(calls).map(call => call[1])).toContain('Target.getTargetInfo'));
      sendCommand.mockImplementation(send);
      if (change === 'is dragged out') {
        ext.mock.tabs.get(10)!.groupId = -1;
        ext.mock.emitTabUpdated(10, { groupId: -1 });
      } else {
        await expect(ext.attachTab(10, undefined, 'destination')).resolves.toMatchObject({ status: 'attached', mine: false });
      }
      preparing.resolve();
      await closing;
      expect(ext.mock.chrome.tabs.remove).not.toHaveBeenCalled();
      expect(ext.mock.tabs.has(10)).toBe(true);
    } finally {
      preparing.resolve();
      ext.dispose();
    }
  });

  it.each([false, true])('reports native Cancel when Chrome interrupts Close preparation (during move: %s)', async moving => {
    const ext = await connectExtension();
    const preparing = Promise.withResolvers<Record<string, unknown>>();
    try {
      await expect(ext.routes.dispatchCommand(page('userBrowser'), ext.context))
        .resolves.toMatchObject({ status: 'dispatched' });
      if (moving) await ext.open('https://example.test/beta', 'Beta', 'sess-beta');
      const [tab, beta] = [...ext.mock.tabs.values()];
      const command = ext.mock.chrome.debugger.sendCommand;
      command.mockClear();
      command.mockReturnValueOnce(preparing.promise);
      const closing = ext.routes.dispatchCommand(close, ext.context);
      await vi.waitFor(() => expect(command).toHaveBeenCalledWith({ tabId: tab!.id }, 'Target.getTargetInfo', {}));

      if (moving) {
        const send = ext.mock.nativePort.postMessage.getMockImplementation()!;
        ext.mock.nativePort.postMessage.mockImplementation(message => {
          if ((message as { kind?: string }).kind !== 'drag_in_authorize') send(message);
        });
        tab!.groupId = beta!.groupId;
        ext.mock.emitTabUpdated(tab!.id, { groupId: beta!.groupId });
        expect(ext.controller.getAttachedTabs().get(tab!.id)?.suspended).toBe('move');
      }

      preparing.reject(new Error('Detached while handling command.'));
      const beforeCancel = await Promise.race([closing, new Promise(resolve => setImmediate(() => resolve('pending')))]);
      ext.mock.emitDebuggerDetach(tab!.id, 'canceled_by_user');
      await expect(closing).resolves.toMatchObject({
        status: 'failed', completion: 'known', error: { code: 'user_revoked' },
      });
      expect(beforeCancel).toBe('pending');
      expect(ext.mock.chrome.tabs.remove).not.toHaveBeenCalled();
      expect(ext.mock.tabs.has(tab!.id)).toBe(true);
      if (moving) return;
      expect((await ext.popup()).notices).toContainEqual(
        expect.objectContaining({ actionLabel: 'Hand back', groupKey: identity.browserSessionId }),
      );
      await expect(ext.mock.sendPopupMessage({ kind: 'popup_handback', groupKey: identity.browserSessionId }))
        .resolves.toEqual({ ok: true });
      await expect(ext.routes.dispatchCommand(reload, ext.context)).resolves.toMatchObject({ status: 'dispatched' });
      await expect(ext.routes.dispatchCommand(close, ext.context)).resolves.toMatchObject({
        status: 'dispatched', events: [{ kind: 'viewClosed' }],
      });
      expect(ext.mock.chrome.tabs.remove).toHaveBeenCalledExactlyOnceWith(10);
      expect(ext.mock.tabs.has(10)).toBe(false);
    } finally { preparing.resolve({}); ext.dispose(); }
  });

  it.each(['gone', 'outside the group'])('completes Close when Chrome refuses because the tab is already %s', async state => {
    const ext = await connectExtension();
    try {
      if (state === 'gone') {
        await ext.routes.dispatchCommand(page('userBrowser'), ext.context);
        ext.mock.tabs.delete(10);
        ext.mock.chrome.tabs.remove.mockRejectedValueOnce(new Error('No tab with that ID'));
      } else {
        ext.mock.tabs.set(77, borrowed(77));
        await ext.attachTab(77, undefined, identity.viewId);
        ext.mock.tabs.get(77)!.groupId = -1;
        ext.mock.chrome.tabs.ungroup.mockRejectedValueOnce(new Error('Tab is already ungrouped'));
      }
      await expect(ext.routes.dispatchCommand(close, ext.context)).resolves.toMatchObject({
        status: 'dispatched', events: [{ kind: 'viewClosed' }],
      });
      expect(ext.routes.listViews(identity.browserSessionId, ext.context)).toEqual([]);
    } finally { ext.dispose(); }
  });

  it('keeps a replaced tab addressable when Chrome refuses to close it', async () => {
    const ext = await connectExtension();
    try {
      await ext.routes.dispatchCommand(page('userBrowser'), ext.context);
      ext.mock.chrome.tabs.remove.mockRejectedValueOnce(new Error('Chrome refused the edit'));
      const result = await ext.routes.dispatchCommand(page('userBrowser', 'replacement'), ext.context);
      const old = ext.routes.listViews(identity.browserSessionId, ext.context).find(view => view.viewId !== identity.viewId);
      expect(result).toMatchObject({
        status: 'dispatched', cleanupFailure: { error: { code: 'tab_still_open' }, viewId: old?.viewId },
      });
      expect(old).toBeDefined();
      await expect(ext.routes.dispatchCommand({ ...close, viewId: old!.viewId }, ext.context))
        .resolves.toMatchObject({ status: 'dispatched' });
      expect([...ext.mock.tabs.keys()]).toEqual([11]);
    } finally { ext.dispose(); }
  });

  it.each(['still exists', 'is gone'])('handles a refused join when the original group %s', async state => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const oldGroupId = ext.mock.tabs.get(10)!.groupId;
      if (state === 'is gone') {
        ext.mock.tabs.delete(10);
        ext.mock.groups.delete(oldGroupId);
      }
      const { create } = ext.mock.chrome.tabs;
      const createTab = create.getMockImplementation()!;
      create.mockImplementationOnce(async options => {
        const tab = await createTab(options);
        Object.assign(tab, { index: 1, active: false, highlighted: false, pinned: false, lastAccessed: 100 });
        return { ...tab };
      });
      ext.mock.chrome.tabs.group.mockRejectedValueOnce(new Error('Chrome refused to join the group'));
      const next = ext.open('https://example.test/next');
      if (state === 'still exists') {
        await expect(next).rejects.toMatchObject({ code: 'bridge_command_failed' });
        expect([...ext.mock.tabs.keys()]).toEqual([10]);
        expect(ext.mock.tabs.get(10)?.groupId).toBe(oldGroupId);
        expect([...ext.mock.groups.keys()]).toEqual([oldGroupId]);
      } else {
        await next;
        expect(ext.mock.tabs.get(11)?.groupId).not.toBe(oldGroupId);
      }
    } finally { ext.dispose(); }
  });

  it.each([-1, 41])('returns a borrowed tab to its prior group %s after naming fails', async previousGroupId => {
    const ext = await connectExtension();
    ext.mock.tabs.set(77, { ...borrowed(77), groupId: previousGroupId });
    if (previousGroupId >= 0) {
      ext.mock.tabs.set(78, { ...borrowed(78), groupId: previousGroupId });
      ext.mock.groups.set(previousGroupId, { id: previousGroupId, title: 'Personal', color: 'red' });
    }
    try {
      ext.mock.chrome.tabGroups.update.mockRejectedValueOnce(new Error('Chrome refused to name the group'));
      await expect(ext.attachTab(77)).resolves.toMatchObject({ ok: false, errorCode: 'bridge_command_failed', error: 'Chrome refused to name the group' });
      expect(ext.mock.tabs.get(77)?.groupId).toBe(previousGroupId);
      expect(ext.mock.chrome.tabs.remove).not.toHaveBeenCalled();
      expect(ext.controller.getAttachedTabs().size).toBe(0);
    } finally { ext.dispose(); }
  });

  it.each([true, false])('keeps Alpha controllable when Beta refuses the move (other Alpha tab: %s)', async otherAlphaTab => {
    const ext = await connectExtension();
    ext.mock.tabs.set(77, borrowed(77));
    try {
      if (otherAlphaTab) await ext.open();
      const betaTab = await ext.open('https://example.test/beta', 'Beta', 'sess-beta');
      await expect(ext.attachTab(77, undefined, identity.viewId)).resolves.toMatchObject({ status: 'attached' });
      const alpha = ext.mock.tabs.get(77)!.groupId;
      const beta = ext.mock.tabs.get(Number(betaTab.targetId.slice('tab-'.length)))!.groupId;
      const group = ext.mock.chrome.tabs.group.getMockImplementation()!;
      ext.mock.chrome.tabs.group.mockImplementation(async options => {
        if (options.groupId !== undefined && !ext.mock.groups.has(options.groupId)) throw new Error('No such group');
        const prior = ext.mock.tabs.get(77)!.groupId;
        const id = await group(options);
        if (prior !== id && ![...ext.mock.tabs.values()].some(tab => tab.groupId === prior)) ext.mock.groups.delete(prior);
        ext.mock.emitTabUpdated(77, { groupId: id });
        return id;
      });
      ext.mock.chrome.tabGroups.update.mockImplementationOnce(async id => {
        expect(id).toBe(beta);
        throw new Error('Chrome refused to name Beta');
      });
      await expect(ext.attachTab(77, undefined, 'beta-view', 'surface-sess-beta'))
        .resolves.toMatchObject({ ok: false, errorCode: 'bridge_command_failed', error: 'Chrome refused to name Beta' });
      const restored = ext.mock.tabs.get(77)!.groupId;
      expect(restored).not.toBe(beta);
      if (otherAlphaTab) expect(restored).toBe(alpha);
      expect((await ext.popup()).groups.find(group => group.key === identity.browserSessionId)?.count).toBe(otherAlphaTab ? 2 : 1);
      await expect(ext.routes.dispatchCommand(reload, ext.context)).resolves.toMatchObject({ status: 'dispatched' });
      const repeated = await ext.attachTab(77, undefined, 'ignored-repeat');
      expect(repeated).toMatchObject({ status: 'attached', targetId: 'tab-77' });
      expect(ext.routes.listViews(identity.browserSessionId, ext.context)).toEqual(
        expect.arrayContaining([expect.objectContaining({ viewId: identity.viewId })]),
      );
      expect(ext.mock.chrome.debugger.attach).toHaveBeenCalledTimes(otherAlphaTab ? 3 : 2);

      await expect(ext.attachTab(77, undefined, 'beta-view', 'surface-sess-beta')).resolves.toMatchObject({ status: 'attached' });
      expect(ext.mock.tabs.get(77)?.groupId).toBe(beta);
      await expect(ext.routes.dispatchCommand({ ...reload, browserSessionId: 'surface-sess-beta', viewId: 'beta-view' }, ext.context))
        .resolves.toMatchObject({ status: 'dispatched' });
      await expect(ext.routes.dispatchCommand(reload, ext.context)).resolves.toMatchObject({ status: 'failed' });
      expect(ext.routes.listViews(identity.browserSessionId, ext.context)).toMatchObject([{
        viewId: identity.viewId, events: [{ kind: 'adapterUnavailable', reasonCode: 'group_exit' }],
      }]);
      expect(ext.mock.chrome.debugger.attach).toHaveBeenCalledTimes(otherAlphaTab ? 3 : 2);
    } finally { ext.dispose(); }
  });

  it('does not carry recent activity into a replacement native group', async () => {
    const ext = await connectExtension();
    ext.mock.tabs.set(77, borrowed(77));
    ext.mock.tabs.set(78, borrowed(78));
    try {
      const first = await ext.open();
      const oldGroupId = ext.mock.tabs.get(10)!.groupId;
      await ext.bridge.dispatchPageCommand({ ...first, method: 'Page.navigate',
        params: { url: 'https://previous.test/' }, requester: ext.requester });
      expect((await ext.popup()).groups[0]?.activity).toBe('opened previous.test');
      await expect(ext.attachTab(77)).resolves.toMatchObject({ status: 'attached' });
      expect((await ext.popup()).groups[0]?.activity).toBe('opened previous.test');
      await ext.bridge.closeTab({ ...first, requester: ext.requester });
      await ext.bridge.closeTab({ targetId: 'tab-77', requester: ext.requester });
      ext.mock.groups.delete(oldGroupId);
      const group = ext.mock.chrome.tabs.group.getMockImplementation()!;
      ext.mock.chrome.tabs.group.mockImplementation(async options => {
        if (options.groupId !== undefined && !ext.mock.groups.has(options.groupId)) {
          throw new Error('No group with that ID');
        }
        return group(options);
      });
      await expect(ext.attachTab(78)).resolves.toMatchObject({ status: 'attached' });
      expect(ext.mock.tabs.get(78)?.groupId).not.toBe(oldGroupId);
      expect((await ext.daemonGroups())![0]).not.toHaveProperty('lastStep');
    } finally { ext.dispose(); }
  });

  it('keeps the previous activity when Chrome refuses a navigation', async () => {
    const ext = await connectExtension();
    try {
      const handle = await ext.open();
      const navigate = (url: string) => ext.bridge.dispatchPageCommand({
        ...handle, method: 'Page.navigate', params: { url }, requester: ext.requester,
      });
      await navigate('https://first.test/');
      const lastStep = (await ext.daemonGroups())![0]!.lastStep;
      ext.mock.chrome.debugger.sendCommand.mockRejectedValueOnce(new Error('Navigation refused'));
      await expect(navigate('https://refused.test/')).rejects.toMatchObject({ code: 'bridge_command_failed' });
      expect((await ext.daemonGroups())![0]!.lastStep).toEqual(lastStep);
      expect((await ext.popup()).groups[0]!.activity).toBe('opened first.test');
      ext.mock.chrome.debugger.sendCommand.mockResolvedValueOnce({ errorText: 'net::ERR_ABORTED' });
      await expect(navigate('https://aborted.test/')).rejects.toMatchObject({ code: 'bridge_command_failed' });
      expect((await ext.daemonGroups())![0]!.lastStep).toEqual(lastStep);
      await navigate('https://third.test/');
      expect((await ext.popup()).groups[0]!.activity).toBe('opened third.test');
    } finally { ext.dispose(); }
  });

  it.each(['open', 'close'] as const)('publishes the attachment count after a delayed %s reply', async (operation) => {
    const ext = await connectExtension();
    try {
      const closing = operation === 'close' ? await ext.open() : null;
      const before = await ext.readStatus();
      const send = ext.mock.nativePort.postMessage.getMockImplementation()!;
      let releaseReply: (() => void) | undefined;
      ext.mock.nativePort.postMessage.mockImplementation(message => {
        if (message && typeof message === 'object' && 'kind' in message && message.kind === 'bridge_reply') {
          releaseReply = () => send(message);
        } else {
          send(message);
        }
      });

      const firstWatch = ext.watchStatus(before);
      const pending = closing ? ext.bridge.closeTab({ ...closing, requester: ext.requester }) : ext.open();
      const groupUpdate = BrowserBridgeStatusResultV1Schema.parse(await firstWatch);
      expect(groupUpdate.groups?.[0]?.tabCount ?? 0).toBe(closing ? 0 : 1);
      expect(groupUpdate.attachedTabCount).toBe(closing ? 1 : 0);

      let count: number | undefined;
      void ext.watchStatus(groupUpdate).then(result => {
        count = BrowserBridgeStatusResultV1Schema.parse(result).attachedTabCount;
      }, () => {});
      await new Promise<void>(resolve => setImmediate(resolve));
      await vi.waitFor(() => expect(releaseReply).toBeTypeOf('function'));
      releaseReply!();
      await pending;
      expect((await ext.readStatus()).attachedTabCount).toBe(closing ? 0 : 1);
      await vi.waitFor(() => expect(count).toBe(closing ? 0 : 1));
    } finally { ext.dispose(); }
  });

  it('BR1 typing publication recovers colour once per published transition', async () => {
    const ext = await connectExtension();
    const clock = vi.spyOn(Date, 'now');
    try {
      const handle = await ext.open();
      const second = await ext.open('https://example.test/other');
      const startedAt = Date.now();
      clock.mockReturnValue(startedAt);
      ext.mock.postedNativeMessages.length = 0;
      ext.mock.chrome.tabGroups.get.mockClear();
      const publications = () => ext.mock.postedNativeMessages.filter(message =>
        message !== null && typeof message === 'object' && 'kind' in message && message.kind === 'tab_groups');
      for (let index = 0; index < 100; index++) {
        await ext.bridge.dispatchPageCommand({ ...handle, method: 'Input.dispatchKeyEvent',
          params: { type: index % 2 ? 'char' : 'keyDown', key: 'a' }, requester: ext.requester });
      }
      expect(publications()).toHaveLength(1);
      expect(ext.mock.chrome.tabGroups.get).toHaveBeenCalledTimes(1);
      expect((await ext.daemonGroups())![0]!.lastStep).toMatchObject({ kind: 'type' });
      clock.mockReturnValue(startedAt + 59_999);
      await ext.bridge.dispatchPageCommand({ ...handle, method: 'Input.insertText',
        params: { text: 'still typing' }, requester: ext.requester });
      expect(publications()).toHaveLength(1);
      clock.mockReturnValue(startedAt + 60_000);
      await ext.bridge.dispatchPageCommand({ ...handle, method: 'Input.insertText',
        params: { text: 'typing in the next minute' }, requester: ext.requester });
      expect(publications()).toHaveLength(2);
      expect((await ext.daemonGroups())![0]!.lastStep).toMatchObject({ kind: 'type', at: startedAt + 60_000 });
      expect((await ext.popup(startedAt + 60_000)).groups[0]).toMatchObject({ status: 'working', activity: 'typed' });
      expect(ext.mock.chrome.tabGroups.get).toHaveBeenCalledTimes(2);
      await ext.bridge.dispatchPageCommand({ ...second, method: 'Input.insertText',
        params: { text: 'another tab' }, requester: ext.requester });
      await ext.bridge.dispatchPageCommand({ ...handle, method: 'Input.insertText',
        params: { text: 'back to the first tab' }, requester: ext.requester });
      expect(publications()).toHaveLength(4);
      await ext.bridge.dispatchPageCommand({ ...handle, method: 'Page.navigate',
        params: { url: 'https://example.test/next' }, requester: ext.requester });
      await ext.bridge.dispatchPageCommand({ ...handle, method: 'Input.insertText',
        params: { text: 'next' }, requester: ext.requester });
      expect(publications()).toHaveLength(6);
      await ext.bridge.closeTab({ targetId: handle.targetId, requester: ext.requester });
      expect((await ext.daemonGroups())![0]!.tabCount).toBe(1);
      await ext.bridge.closeTab({ targetId: second.targetId, requester: ext.requester });
      expect(await ext.daemonGroups()).toBeUndefined();
    } finally { clock.mockRestore(); ext.dispose(); }
  });

  it('shows the colour Chrome gives the group, and follows the person recolouring it', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const groupId = [...ext.mock.tabs.values()][0]!.groupId;
      expect((await ext.popup()).groups[0]?.color).toBe('blue');
      ext.mock.recolorGroup(groupId, 'purple');
      expect((await ext.popup()).groups[0]?.color).toBe('purple');
      expect((await ext.daemonGroups())?.[0]?.color).toBe('purple');
      // Opening the next page in the group leaves the person's colour alone.
      await ext.open('https://example.test/next');
      expect(ext.mock.groups.get(groupId)?.color).toBe('purple');
      expect((await ext.daemonGroups())?.[0]).toMatchObject({ color: 'purple', tabCount: 2 });
    } finally { ext.dispose(); }
  });

  it('BR1 silent recolour recovers on popup, typing admission and minute refresh', async () => {
    const ext = await connectExtension();
    try {
      const handle = await ext.open();
      const clock = vi.spyOn(Date, 'now');
      const startedAt = Date.now();
      clock.mockReturnValue(startedAt);
      const groupId = [...ext.mock.tabs.values()][0]!.groupId;
      const recolorSilently = (color: string) => ext.mock.groups.set(groupId, { ...ext.mock.groups.get(groupId)!, color });
      recolorSilently('orange');
      const close = ext.mock.openPopup(() => {});
      await vi.waitFor(async () => expect((await ext.daemonGroups())?.[0]?.color).toBe('orange'));
      close();
      recolorSilently('pink');
      await ext.bridge.dispatchPageCommand({ ...handle, method: 'Input.insertText',
        params: { text: 'first typing' }, requester: ext.requester });
      await vi.waitFor(async () => expect((await ext.daemonGroups())?.[0]?.color).toBe('pink'));
      recolorSilently('purple');
      clock.mockReturnValue(startedAt + 60_000);
      await ext.bridge.dispatchPageCommand({ ...handle, method: 'Input.insertText',
        params: { text: 'next minute' }, requester: ext.requester });
      await vi.waitFor(async () => expect((await ext.daemonGroups())?.[0]?.color).toBe('purple'));
      clock.mockRestore();
    } finally { vi.restoreAllMocks(); ext.dispose(); }
  });

  it('reconciles scroll colour in the active group and reconciles every group when the popup opens', async () => {
    const ext = await connectExtension();
    try {
      const handle = await ext.open();
      await ext.open('https://example.test/other', 'Other session', 'sess-other');
      const [activeGroup, otherGroup] = (await ext.daemonGroups())!;
      ext.mock.groups.get(activeGroup!.groupId)!.color = 'purple';
      ext.mock.groups.get(otherGroup!.groupId)!.color = 'orange';
      ext.mock.chrome.tabGroups.get.mockClear();

      for (let index = 0; index < 3; index++) {
        await ext.bridge.dispatchPageCommand({ ...handle, method: 'Input.dispatchMouseEvent',
          params: { type: 'mouseWheel', x: 10, y: 20, deltaX: 0, deltaY: 10 }, requester: ext.requester });
      }
      expect(ext.mock.chrome.tabGroups.get.mock.calls).toEqual(Array.from({ length: 3 }, () => [activeGroup!.groupId]));
      expect(await ext.daemonGroups()).toMatchObject([
        { color: 'purple', lastStep: { kind: 'scroll' } }, { color: 'blue' },
      ]);

      const close = ext.mock.openPopup(() => {});
      try {
        await vi.waitFor(async () => expect(await ext.daemonGroups()).toMatchObject([
          { color: 'purple' }, { color: 'orange' },
        ]));
      } finally { close(); }
    } finally { ext.dispose(); }
  });

  it('connects for the popup that woke a sleeping worker, before its stored tabs were read', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    // Chrome hands a waking worker its event as soon as the script's first turn ends.
    const started = controller.init();
    const close = mock.openPopup(() => {});
    const status = mock.sendPopupMessage({ kind: 'popup_status' });
    await started;
    await vi.waitFor(() => expect(mock.chrome.runtime.connectNative).toHaveBeenCalledTimes(1));
    expect(await status).toMatchObject({ connected: false, groups: [] });
    close();
    controller.disconnect();
  });

  it.each([['closed', 'tab_closed'], ['dragged out', 'group_exit']])('says a tab was %s, though Chrome first reports both as leaving the group', async (how, reason) => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const tabId = [...ext.mock.tabs.keys()][0]!;
      if (how === 'closed') ext.mock.tabs.delete(tabId); else ext.mock.tabs.get(tabId)!.groupId = -1;
      ext.mock.emitTabUpdated(tabId, { groupId: -1 });
      await vi.waitFor(() => expect(ext.mock.postedNativeMessages).toContainEqual(
        expect.objectContaining({ kind: 'tab_lifecycle', event: 'detached', reason })));
    } finally { ext.dispose(); }
  });

  it('does not send waiting input to Chrome after the person drags a tab out', async () => {
    const ext = await connectExtension();
    const finishDrawing = Promise.withResolvers<void>();
    const finishClearing = Promise.withResolvers<void>();
    try {
      const first = await ext.open();
      const neighbor = await ext.open('https://example.test/neighbor');
      const tabId = [...ext.mock.tabs.keys()][0]!;
      const neighborId = [...ext.mock.tabs.keys()][1]!;
      const drawing = Promise.withResolvers<void>();
      const clearing = Promise.withResolvers<void>();
      const send = ext.mock.chrome.debugger.sendCommand.getMockImplementation()!;
      ext.mock.chrome.debugger.sendCommand.mockImplementation(async (...[target, method, params]: [{ tabId: number }, string, { expression?: string }?]) => {
        if (target.tabId === tabId && method === 'Runtime.evaluate') {
          if (params?.expression?.includes('renderHappierAgentPointerInPage')) {
            drawing.resolve();
            await finishDrawing.promise;
          } else if (params?.expression?.includes('removeHappierAgentPointerInPage')) {
            clearing.resolve();
            await finishClearing.promise;
          }
        }
        return send(target, method);
      });
      const params = { type: 'mousePressed', x: 10, y: 20 };
      const dragOutcome = ext.bridge.dispatchPageCommand({
        ...first, method: 'Input.dispatchMouseEvent', params, requester: ext.requester,
      });
      const settled = expect(dragOutcome).rejects.toMatchObject({ code: 'debugger_detached' });
      await drawing.promise;
      ext.mock.tabs.get(tabId)!.groupId = -1;
      ext.mock.emitTabUpdated(tabId, { groupId: -1 });
      await clearing.promise;
      await settled;
      const replies = () => ext.mock.postedNativeMessages.filter(message =>
        message !== null && typeof message === 'object' && 'kind' in message && message.kind === 'bridge_reply').length;
      const previous = replies();
      finishDrawing.resolve();
      await vi.waitFor(() => expect(replies()).toBe(previous + 1));
      await ext.bridge.dispatchPageCommand({ ...neighbor, method: 'Input.dispatchMouseEvent', params, requester: ext.requester });
      expect(ext.mock.chrome.debugger.sendCommand.mock.calls.filter(call => call[1] === 'Input.dispatchMouseEvent'))
        .toEqual([[{ tabId: neighborId }, 'Input.dispatchMouseEvent', params]]);
      expect(ext.mock.tabs.has(tabId)).toBe(true);
    } finally {
      finishDrawing.resolve();
      finishClearing.resolve();
      ext.dispose();
    }
  });

  it('shows the last step as recent activity, then shows its age', async () => {
    const ext = await connectExtension();
    try {
      const handle = await ext.open();
      const send = ext.mock.chrome.debugger.sendCommand.getMockImplementation()!;
      ext.mock.chrome.debugger.sendCommand.mockImplementation(async (target, method) =>
        method === 'Runtime.evaluate' ? { result: { type: 'object', value: { ok: true, target: 'Sign in' } } } : send(target, method));
      const press = { method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: 10, y: 20 } };
      await ext.bridge.dispatchPageCommand({ ...handle, ...press, requester: ext.requester });
      const step = (await ext.daemonGroups())![0]!.lastStep!;
      expect(step).toMatchObject({ kind: 'click', target: 'Sign in' });
      expect((await ext.popup(step.at)).groups[0]).toMatchObject({ status: 'working', activity: 'clicked “Sign in”' });
      expect((await ext.popup(step.at + 8 * 60_000)).groups[0]).toMatchObject({ status: 'idle', activity: 'last step 8 min ago' });

      await ext.bridge.dispatchPageCommand({ ...handle, method: 'Input.insertText', params: { text: 'hunter2' }, requester: ext.requester });
      const typed = await ext.daemonGroups();
      expect(typed![0]!.lastStep).toMatchObject({ kind: 'type' });
      expect(JSON.stringify(typed)).not.toContain('hunter2');
    } finally { ext.dispose(); }
  });

  it('explains a protected tab dragged into the group and counts it, without attaching to it', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const groupId = [...ext.mock.tabs.values()][0]!.groupId;
      ext.mock.tabs.set(77, { id: 77, url: 'chrome://settings/', title: 'Settings', groupId: -1, windowId: 1 });
      await ext.dragIn(77, groupId);
      const vm = await ext.popup();
      expect(vm.groups[0]).toMatchObject({ count: 2, status: 'skipped', activity: 'skipped Settings', skippedCount: 1 });
      expect(vm.notices[0]).toMatchObject({ tone: 'error', title: 'Can’t control the Settings tab', actionLabel: 'Show tab', tabId: 77 });
      expect(ext.mock.chrome.debugger.attach).toHaveBeenCalledTimes(1);
      expect((await ext.daemonGroups())![0]).toMatchObject({ tabCount: 2, skippedTabs: [{ tabId: 77, title: 'Settings', reason: 'browser_page' }] });

      // The same tab becomes usable as soon as it shows an ordinary page.
      ext.mock.tabs.get(77)!.url = 'https://example.test/docs';
      ext.mock.emitTabUpdated(77, { url: 'https://example.test/docs' });
      await vi.waitFor(() => expect(ext.controller.getAttachedTabs().has(77)).toBe(true));
      expect((await ext.daemonGroups())![0]).not.toHaveProperty('skippedTabs');
    } finally { ext.dispose(); }
  });

  it('explains a tab the browser refuses to attach instead of losing it', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const groupId = [...ext.mock.tabs.values()][0]!.groupId;
      ext.mock.tabs.set(78, { id: 78, url: 'https://chromewebstore.google.com/', title: 'Chrome Web Store', groupId: -1, windowId: 1 });
      ext.mock.chrome.debugger.attach.mockRejectedValueOnce(new Error('The extensions gallery cannot be scripted.'));
      await ext.dragIn(78, groupId);
      expect((await ext.popup()).groups[0]).toMatchObject({ count: 2, skippedCount: 1, activity: 'skipped Chrome Web Store' });
    } finally { ext.dispose(); }
  });

  it("names an Agent's own group after its Session, though the Agent sends no name", async () => {
    const ext = await connectExtension({ 'sess-auth': 'Fix the login form' });
    try {
      // What an Agent's Action carries on its own computer: its Session, without a policy signed by the Home.
      const opened = await createExtensionBridgeControlAdapter({ bridge: ext.bridge, custodianAccountId: ACCOUNT }).dispatchCommand({
        kind: 'openView', commandId: 'open-1', browserSessionId: 'sess-auth', viewId: 'view-1', platform: 'web', focus: false,
        target: { kind: 'externalUrl', targetId: 'target-1', url: 'https://example.test/login' },
      }, browserCommandScope({ defaultSessionId: 'sess-auth', authenticatedLocalRootCustody: {
        accountId: ACCOUNT, machineId: 'm', installationId: 'i', serverIdentityId: 'h' } }));
      expect(opened).toMatchObject({ status: 'dispatched' });
      const [group] = (await ext.daemonGroups())!;
      expect(group).toMatchObject({ title: expect.stringContaining('Fix the login form'), sessionId: 'sess-auth' });
    } finally { ext.dispose(); }
  });

  it('carries the local CLI owner into extension custody without treating cli-global as a Session', async () => {
    const ext = await connectExtension({ 'cli-global': 'Sentinel must not name a group' });
    try {
      const opened = await createExtensionBridgeControlAdapter({ bridge: ext.bridge, custodianAccountId: ACCOUNT }).dispatchCommand({
        kind: 'openView', commandId: 'open-cli-global', browserSessionId: 'browser-session', viewId: 'view-cli-global', platform: 'web', focus: false,
        target: { kind: 'externalUrl', targetId: 'target-cli-global', url: 'https://example.test/login' },
      }, browserCommandScope({ defaultSessionId: 'cli-global', authenticatedLocalRootCustody: {
        accountId: ACCOUNT, machineId: 'm', installationId: 'i', serverIdentityId: 'h' } }));

      expect(opened).toMatchObject({ status: 'dispatched' });
      const [group] = (await ext.daemonGroups())!;
      expect(group).not.toHaveProperty('sessionId');
      expect(group.title).not.toContain('Sentinel must not name a group');
    } finally { ext.dispose(); }
  });

  it('keeps the name of a group when a later page opens in it without one', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const named = (await ext.daemonGroups())!.map(group => group.title);
      expect(named[0]).toContain('Auth refactor');
      await ext.bridge.openPage({ url: 'https://example.test/next', focus: false, browserSessionId: 'surface-sess-auth',
        viewId: 'view-2', requester: ext.requester });
      expect((await ext.daemonGroups())!.map(group => group.title)).toEqual(named);

      ext.mock.stopWorker();
      const { createExtensionController } = await import('../../../../../browser-extension/background.js');
      const restarted = createExtensionController(ext.mock.chrome);
      await restarted.init();
      ext.mock.emitNativeMessage({ kind: 'bridge_ready' });
      const { groups } = await ext.mock.sendPopupMessage({ kind: 'popup_status' }) as { groups: readonly Group[] };
      expect(groups.map(group => group.title)).toEqual(named);
      restarted.disconnect();
    } finally { ext.dispose(); }
  });

  it('keeps the Session of a group when a later page opens in it without one, also after a restart', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const scoped = [...ext.mock.tabs.keys()][0]!;
      await ext.bridge.openPage({ url: 'https://example.test/next', focus: false, browserSessionId: 'surface-sess-auth',
        viewId: 'view-2', requester: ext.requester });
      expect(await ext.daemonGroups()).toMatchObject([{ sessionId: 'sess-auth', tabCount: 2 }]);

      ext.mock.emitTabRemoved(scoped);
      await vi.waitFor(async () => expect(await ext.daemonGroups()).toMatchObject([{ sessionId: 'sess-auth', tabCount: 1 }]));
      ext.mock.stopWorker();
      const { createExtensionController } = await import('../../../../../browser-extension/background.js');
      await createExtensionController(ext.mock.chrome).init();
      expect(await ext.mock.sendPopupMessage({ kind: 'popup_status' })).toMatchObject({ groups: [{ sessionId: 'sess-auth' }] });
    } finally { ext.dispose(); }
  });

  it('names the group of an attached tab after its Session, unless a name was given', async () => {
    const ext = await connectExtension({ 'sess-auth': 'Fix the login form', 'sess-other': 'Other work' });
    try {
      for (const [id, sessionId, sessionLabel] of [[70, 'sess-auth', undefined], [71, 'sess-other', 'My name']] as const) {
        ext.mock.tabs.set(id, { id, url: 'https://example.test/', title: 'Example', groupId: -1, windowId: 1 });
        await ext.bridge.attachTab({ tabId: id, browserSessionId: sessionId, callerSessionId: sessionId, sessionLabel, requester: ext.requester });
      }
      expect((await ext.daemonGroups())!.map(group => group.title)).toEqual([
        expect.stringContaining('Fix the login form'), expect.stringContaining('My name')]);
    } finally { ext.dispose(); }
  });

  it('returns a physically dragged tab to Alpha when Beta refuses admission', async () => {
    const ext = await connectExtension();
    ext.mock.tabs.set(77, borrowed(77));
    try {
      await ext.open();
      const betaTab = await ext.open('https://example.test/beta', 'Beta', 'sess-beta');
      await expect(ext.attachTab(77, undefined, identity.viewId)).resolves.toMatchObject({ status: 'attached' });
      const tab = ext.mock.tabs.get(77)!;
      const alpha = tab.groupId;
      const beta = ext.mock.tabs.get(Number(betaTab.targetId.slice('tab-'.length)))!.groupId;
      const send = ext.mock.nativePort.postMessage.getMockImplementation()!;
      ext.mock.nativePort.postMessage.mockImplementation(message => {
        const request = message as { kind?: string; requestId?: string };
        if (request.kind !== 'drag_in_authorize') return send(message);
        ext.mock.emitNativeMessage({ kind: 'drag_in_ack', requestId: request.requestId, allowed: false, policy: 'deny' });
      });

      tab.groupId = beta;
      ext.mock.emitTabUpdated(tab.id, { groupId: beta });
      await vi.waitFor(() => expect(tab.groupId).toBe(alpha));
      await expect(ext.routes.dispatchCommand(reload, ext.context)).resolves.toMatchObject({ status: 'dispatched' });
      expect(ext.mock.chrome.tabs.remove).not.toHaveBeenCalled();
    } finally { ext.dispose(); }
  });

  it('reader: suspends Alpha until Chrome restores the denied drag', async () => {
    const ext = await connectExtension();
    const rollback = Promise.withResolvers<void>();
    const restoring = Promise.withResolvers<void>();
    let deny = () => {};
    ext.mock.tabs.set(77, borrowed(77));
    try {
      await ext.open();
      const betaTab = await ext.open('https://example.test/beta', 'Beta', 'sess-beta');
      await ext.attachTab(77, undefined, identity.viewId);
      const tab = ext.mock.tabs.get(77)!;
      const alpha = tab.groupId;
      const beta = ext.mock.tabs.get(Number(betaTab.targetId.slice(4)))!.groupId;
      const send = ext.mock.nativePort.postMessage.getMockImplementation()!;
      ext.mock.nativePort.postMessage.mockImplementation(message => {
        const request = message as { kind?: string; requestId?: string };
        if (request.kind !== 'drag_in_authorize') return send(message);
        deny = () => ext.mock.emitNativeMessage({ kind: 'drag_in_ack', requestId: request.requestId, allowed: false });
      });
      const group = ext.mock.chrome.tabs.group.getMockImplementation()!;
      ext.mock.chrome.tabs.group.mockImplementationOnce(async input => {
        restoring.resolve();
        await rollback.promise;
        return group(input);
      });
      tab.groupId = beta;
      ext.mock.emitTabUpdated(tab.id, { groupId: beta });
      const pendingRefusal = await ext.routes.dispatchCommand(reload, ext.context);
      deny();
      await restoring.promise;
      const rollbackRefusal = await ext.routes.dispatchCommand(reload, ext.context);
      rollback.resolve();
      await vi.waitFor(() => expect(tab.groupId).toBe(alpha));
      await expect(ext.routes.dispatchCommand(reload, ext.context)).resolves.toMatchObject({ status: 'dispatched' });
      for (const refusal of [pendingRefusal, rollbackRefusal]) {
        expect(refusal).toMatchObject({ status: 'failed', completion: 'known', error: { code: 'debugger_detached' } });
      }
    } finally { deny(); rollback.resolve(); ext.dispose(); }
  });

  it('u65: does not restore a departed tab after its inventory write fails', async () => {
    const ext = await connectExtension();
    ext.mock.tabs.set(77, borrowed(77));
    ext.mock.tabs.set(78, borrowed(78));
    try {
      await ext.attachTab(77, undefined, identity.viewId);
      await ext.attachTab(78, undefined, 'retained');
      ext.mock.chrome.storage.session.set.mockRejectedValueOnce(new Error('Inventory write failed'));
      ext.mock.tabs.get(77)!.groupId = -1;
      ext.mock.emitTabUpdated(77, { groupId: -1 });
      await vi.waitFor(() => expect(ext.bridge.readAttachedTabCount()).toBe(1));
      await new Promise<void>(resolve => setImmediate(resolve));
      ext.controller.disconnect();
      ext.mock.stopWorker();
      ext.reconnectWriter('restarted');
      const { createExtensionController } = await import('../../../../../browser-extension/background.js');
      const restarted = createExtensionController(ext.mock.chrome);
      try {
        await restarted.init();
        await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
        await expect(ext.routes.dispatchCommand(close, ext.context)).resolves.toMatchObject({ status: 'dispatched' });
        expect(ext.mock.tabs.get(77)?.groupId).toBe(-1);
        expect(ext.mock.chrome.tabs.ungroup).not.toHaveBeenCalledWith(77);
        expect(ext.mock.chrome.tabs.remove).not.toHaveBeenCalledWith(77);
        expect([...restarted.getAttachedTabs().keys()]).toEqual([78]);
      } finally { restarted.disconnect(); }
    } finally { ext.dispose(); }
  });

  it.each(['Cancel', 'Detach all'] as const)('u68: Close cannot remove an own tab after %s and a failed inventory write', async withdrawal => {
    const ext = await connectExtension();
    const detached = new Set<number>();
    const { debugger: cdp, storage } = ext.mock.chrome;
    const send = cdp.sendCommand.getMockImplementation()!;
    cdp.sendCommand.mockImplementation(async (target, method) => {
      if (detached.has(target.tabId)) throw new Error('Debugger is not attached to the tab.');
      return send(target, method);
    });
    cdp.detach.mockImplementation(async ({ tabId }) => { detached.add(tabId); });
    let restarted: typeof ext.controller | undefined;
    try {
      await ext.open();
      await ext.bridge.openPage({
        url: 'https://example.test/neighbor', focus: false, browserSessionId: 'surface-sess-auth',
        viewId: 'neighbor-view', sessionBrowserPolicy: { sessionId: 'sess-auth' }, requester: ext.requester,
      });
      const [tab, other] = [...ext.mock.tabs.values()];
      expect(tab!.groupId).toBe(other!.groupId);
      const rejectedWrite = Promise.withResolvers<void>();
      storage.session.set.mockImplementationOnce(async () => {
        rejectedWrite.resolve();
        throw new Error('Inventory write failed');
      });
      if (withdrawal === 'Cancel') {
        detached.add(tab!.id);
        ext.mock.emitDebuggerDetach(tab!.id, 'canceled_by_user');
      } else {
        await ext.mock.sendPopupMessage({ kind: 'popup_detach_all' });
      }
      await rejectedWrite.promise;

      ext.controller.disconnect();
      ext.mock.stopWorker();
      ext.reconnectWriter('restarted-u68');
      const { createExtensionController } = await import('../../../../../browser-extension/background.js');
      restarted = createExtensionController(ext.mock.chrome);
      await restarted.init();
      await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
      expect(tab!.groupId).toBe(other!.groupId);
      await expect(ext.bridge.closeTab({ targetId: `restarted-u68:tab-${tab!.id}`, requester: ext.requester })).resolves.toEqual({ closed: false });
      expect(ext.mock.tabs.has(tab!.id)).toBe(true);
      expect(ext.mock.tabs.has(other!.id)).toBe(true);
      expect([...restarted.getAttachedTabs().keys()]).toEqual(withdrawal === 'Cancel' ? [other!.id] : []);
      if (withdrawal === 'Cancel') {
        expect(ext.bridge.readAttachedTabCount()).toBe(1);
        expect(restarted.getAttachedTabs().get(other!.id)).toMatchObject({ mine: true, viewId: 'neighbor-view' });
      }
    } finally { restarted?.disconnect(); ext.dispose(); }
  });

  it.each(['same group', 'new group', 'drag'] as const)('u65: keeps a tab selected for Attach open after Close (%s)', async mode => {
    const ext = await connectExtension();
    try {
      await ext.routes.dispatchCommand(page('userBrowser'), ext.context);
      const [tab] = [...ext.mock.tabs.values()];
      const destination = mode === 'same group' ? identity : { browserSessionId: 'surface-sess-beta', viewId: 'destination' };
      if (mode === 'drag') {
        await ext.open('https://example.test/beta', 'Beta', 'sess-beta');
        tab!.groupId = [...ext.mock.tabs.values()][1]!.groupId;
        ext.mock.emitTabUpdated(tab!.id, { groupId: tab!.groupId });
        await vi.waitFor(() => expect(ext.bridge.readTabGroups().find(group =>
          group.browserSessionId === destination.browserSessionId)?.tabCount).toBe(2));
        destination.viewId = ext.routes.listViews(destination.browserSessionId, ext.context)
          .find(view => view.viewId !== 'view-1')!.viewId;
      } else {
        await expect(ext.attachTab(tab!.id, undefined, destination.viewId, destination.browserSessionId))
          .resolves.toMatchObject({ status: 'attached', mine: false });
      }
      ext.controller.disconnect();
      ext.mock.stopWorker();
      ext.reconnectWriter('restarted');
      const { createExtensionController } = await import('../../../../../browser-extension/background.js');
      const restarted = createExtensionController(ext.mock.chrome);
      try {
        await restarted.init();
        await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
        await expect(ext.routes.dispatchCommand({ ...close, ...destination }, ext.context)).resolves.toMatchObject({ status: 'dispatched' });
        expect(ext.mock.tabs.get(tab!.id)?.groupId).toBe(-1);
        expect(ext.mock.chrome.tabs.remove).not.toHaveBeenCalledWith(tab!.id);
      } finally { restarted.disconnect(); }
    } finally { ext.dispose(); }
  });

  it('u65: rejects commands once Chrome reports a tab left, even while classifying its departure', async () => {
    const ext = await connectExtension();
    const lookup = Promise.withResolvers<void>();
    try {
      await ext.routes.dispatchCommand(page('userBrowser'), ext.context);
      const [tab] = [...ext.mock.tabs.values()];
      const get = ext.mock.chrome.tabs.get.getMockImplementation()!;
      ext.mock.chrome.tabs.get.mockImplementationOnce(async id => { await lookup.promise; return get(id); });
      tab!.groupId = -1;
      ext.mock.emitTabUpdated(tab!.id, { groupId: -1 });
      const reloadResult = await ext.routes.dispatchCommand(reload, ext.context);
      await ext.routes.dispatchCommand(close, ext.context);
      expect(ext.mock.chrome.debugger.sendCommand).not.toHaveBeenCalledWith({ tabId: tab!.id }, 'Page.reload', {});
      expect(ext.mock.tabs.get(tab!.id)?.groupId).toBe(-1);
      expect(reloadResult).toMatchObject({ status: 'failed' });
    } finally { lookup.resolve(); await new Promise<void>(resolve => setImmediate(resolve)); ext.dispose(); }
  });

  it.each(['drag-out', 'native Cancel'] as const)('settles an outstanding command on %s while Chrome still holds its reply', async gesture => {
    const ext = await connectExtension();
    const lookup = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const siblingStarted = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const finishSibling = Promise.withResolvers<void>();
    try {
      await expect(ext.routes.dispatchCommand(page('userBrowser'), ext.context)).resolves.toMatchObject({ status: 'dispatched' });
      const sibling = { ...reload, viewId: 'sibling', commandId: 'sibling-reload' };
      await expect(ext.routes.dispatchCommand({ ...page('userBrowser', 'sibling-open'), viewId: sibling.viewId }, ext.context))
        .resolves.toMatchObject({ status: 'dispatched' });
      const [tab, siblingTab] = [...ext.mock.tabs.values()];
      const send = ext.mock.chrome.debugger.sendCommand.getMockImplementation()!;
      ext.mock.chrome.debugger.sendCommand.mockImplementation(async (target, method) => {
        if (method === 'Page.reload' && target.tabId === tab!.id) {
          started.resolve();
          await finish.promise;
        }
        if (method === 'Page.reload' && target.tabId === siblingTab!.id) {
          siblingStarted.resolve();
          await finishSibling.promise;
        }
        return send(target, method);
      });

      const reloading = ext.routes.dispatchCommand(reload, ext.context);
      const reloadingSibling = ext.routes.dispatchCommand(sibling, ext.context);
      await Promise.all([started.promise, siblingStarted.promise]);
      if (gesture === 'drag-out') {
        const get = ext.mock.chrome.tabs.get.getMockImplementation()!;
        ext.mock.chrome.tabs.get.mockImplementationOnce(async id => { await lookup.promise; return get(id); });
        tab!.groupId = -1;
        ext.mock.emitTabUpdated(tab!.id, { groupId: -1 });
      } else {
        ext.mock.emitDebuggerDetach(tab!.id, 'canceled_by_user');
      }

      const byNextTurn = new Promise<'still waiting'>(resolve => setImmediate(() => resolve('still waiting')));
      await expect(Promise.race([reloading, byNextTurn])).resolves.toMatchObject({
        status: 'failed',
        error: { code: gesture === 'drag-out' ? 'debugger_detached' : 'user_revoked' },
      });
      finishSibling.resolve();
      await expect(reloadingSibling).resolves.toMatchObject({ status: 'dispatched' });
      lookup.resolve();
      await vi.waitFor(() => {
        const view = ext.routes.listViews(identity.browserSessionId, ext.context).find(view => view.viewId === identity.viewId);
        expect(view?.events).toMatchObject([{ reasonCode: gesture === 'drag-out' ? 'group_exit' : 'user_revoked' }]);
      });
      expect(ext.mock.tabs.has(tab!.id)).toBe(true);
    } finally {
      lookup.resolve();
      finish.resolve();
      finishSibling.resolve();
      await new Promise<void>(resolve => setImmediate(resolve));
      ext.dispose();
    }
  });

  it.each(['before', 'after'] as const)('u65: retires a paused view whose tab leaves %s reconnect', async when => {
    const ext = await connectExtension();
    ext.mock.tabs.set(77, borrowed(77));
    try {
      await ext.mock.sendPopupMessage({ kind: 'popup_disconnect' });
      ext.reconnectWriter('previous');
      await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
      await ext.attachTab(77, undefined, identity.viewId);
      ext.mock.emitDebuggerDetach(77, 'canceled_by_user');
      const readView = () => ext.routes.listViews(identity.browserSessionId, ext.context)[0];
      expect(readView()?.events).toMatchObject([{ reasonCode: 'user_revoked' }]);
      await ext.mock.sendPopupMessage({ kind: 'popup_disconnect' });
      const leaveGroup = () => {
        ext.mock.tabs.get(77)!.groupId = -1;
        ext.mock.emitTabUpdated(77, { groupId: -1 });
      };
      if (when === 'before') {
        leaveGroup();
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      ext.reconnectWriter('current');
      await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
      if (when === 'after') {
        expect(readView()?.events).toMatchObject([{ reasonCode: 'user_revoked' }]);
        leaveGroup();
      }
      await vi.waitFor(() => expect(readView()?.events).toMatchObject([{ reasonCode: 'group_exit' }]));
      expect((await ext.popup()).groups).toHaveLength(0);
    } finally { ext.dispose(); }
  });

  it.each([false, true])('restores a paused view cancelled while disconnected (worker restarted: %s)', async restart => {
    const ext = await connectExtension();
    ext.mock.tabs.set(77, borrowed(77));
    ext.mock.tabs.set(78, borrowed(78));
    let restarted: typeof ext.controller | undefined;
    try {
      await ext.mock.sendPopupMessage({ kind: 'popup_disconnect' });
      ext.reconnectWriter('previous');
      await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
      await expect(ext.attachTab(77, undefined, identity.viewId)).resolves.toMatchObject({ status: 'attached' });
      await expect(ext.attachTab(78, undefined, 'departed')).resolves.toMatchObject({ status: 'attached' });
      const events = (viewId: string) => ext.routes.listViews(identity.browserSessionId, ext.context)
        .find(view => view.viewId === viewId)?.events;
      await ext.mock.sendPopupMessage({ kind: 'popup_disconnect' });
      ext.reconnectWriter('current');
      expect(events(identity.viewId)).toMatchObject([{ reasonCode: 'extension_disconnected' }]);
      ext.mock.emitDebuggerDetach(77, 'canceled_by_user');
      ext.mock.tabs.get(78)!.groupId = -1;
      ext.mock.emitTabUpdated(78, { groupId: -1 });
      await new Promise<void>(resolve => setImmediate(resolve));
      if (restart) {
        ext.mock.stopWorker();
        const { createExtensionController } = await import('../../../../../browser-extension/background.js');
        restarted = createExtensionController(ext.mock.chrome);
        await restarted.init();
      }
      await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
      expect((await ext.popup()).notices).toEqual([
        expect.objectContaining({ actionLabel: 'Hand back', groupKey: identity.browserSessionId }),
      ]);
      expect(events('departed')).toMatchObject([{ reasonCode: 'debugger_detached' }]);
      const paused = events(identity.viewId);
      await expect(ext.mock.sendPopupMessage({ kind: 'popup_handback', groupKey: identity.browserSessionId }))
        .resolves.toMatchObject({ ok: true });
      await expect(ext.routes.dispatchCommand(reload, ext.context)).resolves.toMatchObject({ status: 'dispatched' });
      expect(paused).toMatchObject([{ reasonCode: 'user_revoked' }]);
    } finally { restarted?.disconnect(); ext.dispose(); }
  });

  it.each(['same view', 'same Session', 'another Session'] as const)(
    'settles a paused view when Attach selects %s', async mode => {
      const ext = await connectExtension();
      ext.mock.tabs.set(77, borrowed(77));
      const destination = mode === 'same view' ? identity : {
        browserSessionId: mode === 'same Session' ? identity.browserSessionId : 'surface-sess-beta',
        viewId: 'destination',
      };
      try {
        await ext.open();
        await expect(ext.attachTab(77, undefined, identity.viewId)).resolves.toMatchObject({ status: 'attached' });
        ext.mock.emitDebuggerDetach(77, 'canceled_by_user');
        const oldEvents = () => ext.routes.listViews(identity.browserSessionId, ext.context)
          .find(view => view.viewId === identity.viewId)?.events;
        expect(oldEvents()).toMatchObject([{ kind: 'adapterUnavailable', reasonCode: 'user_revoked' }]);
        if (mode === 'another Session') {
          ext.mock.chrome.debugger.attach.mockRejectedValueOnce(new Error('Chrome refused to attach'));
          await expect(ext.attachTab(77, undefined, destination.viewId, destination.browserSessionId))
            .resolves.toMatchObject({ ok: false, errorCode: 'bridge_command_failed', error: 'Chrome refused to attach' });
          expect(oldEvents()).toMatchObject([{ reasonCode: 'user_revoked' }]);
          expect((await ext.popup()).notices).toContainEqual(
            expect.objectContaining({ actionLabel: 'Hand back', groupKey: identity.browserSessionId }),
          );
        }
        await expect(ext.attachTab(77, undefined, destination.viewId, destination.browserSessionId))
          .resolves.toMatchObject({ status: 'attached', mine: false });
        const oldAfterAttach = oldEvents();
        expect((await ext.popup()).notices).toEqual([]);
        await expect(ext.routes.dispatchCommand({ ...reload, ...destination }, ext.context)).resolves.toMatchObject({ status: 'dispatched' });
        await expect(ext.routes.dispatchCommand({ ...close, ...destination }, ext.context)).resolves.toMatchObject({ status: 'dispatched' });
        expect(ext.mock.tabs.get(77)?.groupId).toBe(-1);
        if (mode === 'same view') {
          expect(oldEvents()).toBeUndefined();
        } else {
          expect(oldAfterAttach).toMatchObject([{ kind: 'adapterUnavailable', reasonCode: 'group_exit' }]);
          expect(oldEvents()).toMatchObject([{ reasonCode: 'group_exit' }]);
        }
      } finally { ext.dispose(); }
    },
  );

  it.each([false, true])('reconciles a paused tab after a failed transfer (original group survives: %s)', async survives => {
    const ext = await connectExtension();
    const { group } = ext.mock.chrome.tabs;
    const groupTab = group.getMockImplementation()!;
    const destination = 'surface-sess-beta';
    try {
      if (survives) await ext.open();
      ext.mock.tabs.set(77, borrowed(77));
      await expect(ext.attachTab(77, undefined, identity.viewId)).resolves.toMatchObject({ status: 'attached' });
      const oldGroup = ext.mock.tabs.get(77)!.groupId;
      ext.mock.emitDebuggerDetach(77, 'canceled_by_user');
      group.mockImplementation(async options => {
        if (options.groupId !== undefined && ![...ext.mock.tabs.values()].some(tab => tab.groupId === options.groupId)) {
          throw new Error('No group with that ID');
        }
        const id = await groupTab(options);
        ext.mock.emitTabUpdated(77, { groupId: id });
        return id;
      });
      ext.mock.chrome.debugger.attach.mockRejectedValueOnce(new Error('Chrome refused to attach'));
      await expect(ext.attachTab(77, undefined, 'destination', destination))
        .resolves.toMatchObject({ ok: false, errorCode: 'bridge_command_failed', error: 'Chrome refused to attach' });
      const oldView = () => ext.routes.listViews(identity.browserSessionId, ext.context)
        .find(view => view.viewId === identity.viewId);
      expect(ext.mock.tabs.get(77)?.groupId === oldGroup).toBe(survives);
      if (survives) {
        expect((await ext.popup()).notices).toContainEqual(
          expect.objectContaining({ actionLabel: 'Hand back', groupKey: identity.browserSessionId }),
        );
        await expect(ext.mock.sendPopupMessage({ kind: 'popup_handback', groupKey: identity.browserSessionId }))
          .resolves.toEqual({ ok: true });
        await expect(ext.routes.dispatchCommand(reload, ext.context)).resolves.toMatchObject({ status: 'dispatched' });
      } else {
        expect((await ext.popup()).notices).toEqual([]);
        expect(oldView()?.events).toMatchObject([{ kind: 'adapterUnavailable', reasonCode: 'group_exit' }]);
        await expect(ext.attachTab(77, undefined, 'destination', destination)).resolves.toMatchObject({ status: 'attached' });
      }
    } finally { ext.dispose(); }
  });

  it('reader: rejects an Alpha command delivered after Beta takes the same target', async () => {
    const held = Promise.withResolvers<() => void>();
    const ext = await connectExtension({}, (frame, deliver) => {
      if (frame.kind === 'cdp_command' && frame.method === 'Page.reload') held.resolve(deliver);
      else deliver();
    });
    ext.mock.tabs.set(77, borrowed(77));
    try {
      await ext.open();
      const betaTab = await ext.open('https://example.test/beta', 'Beta', 'sess-beta');
      await ext.attachTab(77, undefined, identity.viewId);
      const delayed = ext.routes.dispatchCommand(reload, ext.context);
      const deliver = await held.promise;
      const tab = ext.mock.tabs.get(77)!;
      tab.groupId = ext.mock.tabs.get(Number(betaTab.targetId.slice(4)))!.groupId;
      ext.mock.emitTabUpdated(tab.id, { groupId: tab.groupId });
      await expect(delayed).resolves.toMatchObject({ status: 'failed' });
      await vi.waitFor(() => expect(ext.mock.postedNativeMessages).toContainEqual(expect.objectContaining({
        kind: 'tab_lifecycle', event: 'attached', targetId: 'tab-77',
      })));
      ext.mock.chrome.debugger.sendCommand.mockClear();
      deliver();
      expect(ext.mock.chrome.debugger.sendCommand).not.toHaveBeenCalledWith({ tabId: 77 }, 'Page.reload', {});
    } finally { ext.dispose(); }
  });

  it.each([
    ['group naming', 'group_exit'],
    ['debugger attachment', 'group_exit'],
    ['inventory save', 'user_revoked'],
  ] as const)('keeps a tab taken back during failed Open (%s)', async (step, reason) => {
    const ext = await connectExtension();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const failSetup = async () => {
      started.resolve();
      await finish.promise;
      throw new Error('Chrome refused setup');
    };
    if (step === 'group naming') ext.mock.chrome.tabGroups.update.mockImplementationOnce(failSetup);
    if (step === 'debugger attachment') ext.mock.chrome.debugger.attach.mockImplementationOnce(failSetup);
    if (step === 'inventory save') ext.mock.chrome.storage.session.set.mockImplementationOnce(failSetup);

    try {
      const opening = Promise.allSettled([ext.open()]);
      await started.promise;
      const [tab] = ext.mock.tabs.values();
      if (reason === 'user_revoked') {
        ext.mock.emitDebuggerDetach(tab!.id, 'canceled_by_user');
      } else {
        tab!.groupId = -1;
        ext.mock.emitTabUpdated(tab!.id, { groupId: -1 });
      }
      finish.resolve();

      const result = await opening;
      expect(ext.mock.tabs.has(tab!.id)).toBe(true);
      expect(ext.controller.getAttachedTabs().has(tab!.id)).toBe(false);
      expect(result).toMatchObject([{ status: 'rejected', reason: { code: reason } }]);
      if (reason === 'user_revoked') {
        await expect(ext.mock.sendPopupMessage({ kind: 'popup_handback', groupKey: identity.browserSessionId }))
          .resolves.toEqual({ ok: true });
        expect([...ext.controller.getAttachedTabs().keys()]).toEqual([tab!.id]);
      }
    } finally { finish.resolve(); ext.dispose(); }
  });

  it.each(['untouched', 'personal group', 'dragged out'] as const)(
    'only cleans up its own tab after grouping fails during Open (%s)', async mode => {
      const ext = await connectExtension();
      const started = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const { create, group } = ext.mock.chrome.tabs;
      const createTab = create.getMockImplementation()!;
      const groupTab = group.getMockImplementation()!;
      create.mockImplementationOnce(async options => {
        const tab = await createTab(options);
        const snapshot = { ...tab, index: 1, active: false, highlighted: false, pinned: false, lastAccessed: 100 };
        Object.assign(tab, snapshot);
        return snapshot;
      });
      group.mockImplementationOnce(async input => {
        const id = mode === 'dragged out' ? await groupTab(input) : undefined;
        started.resolve();
        await finish.promise;
        if (id === undefined) throw new Error('Chrome refused grouping');
        return id;
      });
      if (mode === 'dragged out') {
        ext.mock.chrome.tabGroups.update.mockRejectedValueOnce(new Error('No group with that ID'));
      }
      try {
        const opening = Promise.allSettled([ext.open()]);
        await started.promise;
        const expectedGroup = mode === 'personal group' ? await groupTab({ tabIds: 10 }) : -1;
        if (mode !== 'untouched') {
          Object.assign(ext.mock.tabs.get(10)!, {
            groupId: expectedGroup, active: true, highlighted: true, lastAccessed: 200,
          });
          ext.mock.emitTabUpdated(10, { groupId: expectedGroup });
        }
        ext.mock.chrome.tabs.get.mockClear();
        finish.resolve();

        expect(await opening).toMatchObject([{ status: 'rejected', reason: {
          code: mode === 'untouched' ? 'bridge_command_failed' : 'group_exit',
        } }]);
        expect(ext.mock.chrome.tabs.get).toHaveBeenCalledExactlyOnceWith(10);
        expect(ext.mock.chrome.debugger.attach).not.toHaveBeenCalled();
        if (mode === 'untouched') {
          expect(ext.mock.chrome.tabs.remove).toHaveBeenCalledExactlyOnceWith(10);
          expect(ext.mock.tabs.has(10)).toBe(false);
        } else {
          expect(ext.mock.chrome.tabs.remove).not.toHaveBeenCalled();
          expect(ext.mock.tabs.get(10)?.groupId).toBe(expectedGroup);
        }
      } finally { finish.resolve(); ext.dispose(); }
    },
  );

  it('reader: ends Attach with group_exit when Chrome moves the tab during debugger setup', async () => {
    const ext = await connectExtension();
    const setup = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    ext.mock.tabs.set(77, borrowed(77));
    const send = ext.mock.chrome.debugger.sendCommand.getMockImplementation()!;
    ext.mock.chrome.debugger.sendCommand.mockImplementation(async (target, method) => {
      if (target.tabId === 77 && method === 'Runtime.enable') { setup.resolve(); await finish.promise; }
      return send(target, method);
    });
    try {
      const attaching = Promise.allSettled([ext.bridge.attachTab({
        tabId: 77, requester: ext.requester, browserSessionId: identity.browserSessionId, viewId: identity.viewId,
      })]);
      await setup.promise;
      const tab = ext.mock.tabs.get(77)!;
      tab.groupId = -1;
      ext.mock.emitTabUpdated(tab.id, { groupId: -1 });
      finish.resolve();
      expect(await attaching).toMatchObject([{ status: 'rejected', reason: { code: 'group_exit' } }]);
      expect(ext.controller.getAttachedTabs().has(77)).toBe(false);
      expect(tab.groupId).toBe(-1);
    } finally { finish.resolve(); ext.dispose(); }
  });

  it.each(['Attach', 'Hand back', 'drag'] as const)('reader: Disconnect withdraws %s after admission', async gesture => {
    const ext = await connectExtension();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    ext.mock.tabs.set(77, borrowed(77));
    try {
      const kept = await ext.open();
      if (gesture === 'Hand back') {
        ext.mock.tabs.set(78, borrowed(78));
        await ext.attachTab(77, undefined, identity.viewId);
        await ext.attachTab(78, undefined, 'also-paused');
        ext.mock.emitDebuggerDetach(77, 'canceled_by_user');
        ext.mock.emitDebuggerDetach(78, 'canceled_by_user');
        await vi.waitFor(async () => expect(await ext.mock.sendPopupMessage({ kind: 'popup_status' })).toMatchObject({
          groups: [expect.objectContaining({ pausedTabCount: 2 })],
        }));
      }
      ext.mock.chrome.debugger.attach.mockImplementationOnce(async () => { started.resolve(); await release.promise; });
      let handBack;
      if (gesture === 'Attach') {
        ext.mock.emitNativeMessage({ kind: 'attach_tab', requestId: 'disconnect-attach', tabId: 77, ...identity });
      } else if (gesture === 'Hand back') {
        handBack = ext.mock.sendPopupMessage({ kind: 'popup_handback', groupKey: identity.browserSessionId });
      } else {
        const tab = ext.mock.tabs.get(77)!;
        tab.groupId = ext.mock.tabs.get(Number(kept.targetId.slice(4)))!.groupId;
        ext.mock.emitTabUpdated(tab.id, { groupId: tab.groupId });
      }
      await started.promise;
      await ext.mock.sendPopupMessage({ kind: 'popup_disconnect' });
      if (handBack) {
        await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
        ext.mock.emitNativeMessage({ kind: 'bridge_ready' });
      }
      release.resolve();
      if (handBack) await handBack;
      await vi.waitFor(() => expect(ext.mock.chrome.debugger.detach).toHaveBeenCalledWith({ tabId: 77 }));
      expect(ext.controller.getAttachedTabs().has(77)).toBe(false);
      if (handBack) expect(ext.controller.getAttachedTabs().has(78)).toBe(false);
      await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
      const hello = ext.mock.postedNativeMessages.filter(msg => (msg as { kind?: string }).kind === 'hello').at(-1);
      expect(hello).toMatchObject({ attachedTabs: [expect.objectContaining({ targetId: kept.targetId })] });
      expect(ext.mock.tabs.has(77)).toBe(true);
    } finally { release.resolve(); ext.dispose(); }
  });

  it.each(['withdrawn', 'save refused'] as const)('reader: settles a transfer whose save is %s', async mode => {
    const ext = await connectExtension();
    const saving = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    ext.mock.tabs.set(77, borrowed(77));
    try {
      await ext.open();
      await ext.open('https://example.test/beta', 'Beta', 'sess-beta');
      await ext.attachTab(77, undefined, identity.viewId);
      const alpha = ext.mock.tabs.get(77)!.groupId;
      const save = ext.mock.chrome.storage.session.set.getMockImplementation()!;
      ext.mock.chrome.storage.session.set.mockImplementationOnce(async entry => {
        if (mode === 'save refused') throw new Error('Chrome refused to save');
        saving.resolve();
        await release.promise;
        return save(entry);
      });
      const moving = ext.attachTab(77, undefined, 'moved', 'surface-sess-beta');
      if (mode === 'withdrawn') {
        await saving.promise;
        await ext.mock.sendPopupMessage({ kind: 'popup_detach_all' });
        release.resolve();
      }
      await expect(moving).resolves.toMatchObject(mode === 'save refused'
        ? { ok: false, errorCode: 'bridge_command_failed', error: 'Chrome refused to save' }
        : { status: 'failed' });
      expect(ext.routes.listViews('surface-sess-beta', ext.context).some(view => view.viewId === 'moved')).toBe(false);
      if (mode === 'save refused') {
        expect(ext.mock.tabs.get(77)?.groupId).toBe(alpha);
        await expect(ext.routes.dispatchCommand(reload, ext.context)).resolves.toMatchObject({ status: 'dispatched' });
      } else {
        expect(ext.controller.getAttachedTabs().size).toBe(0);
        await ext.mock.sendPopupMessage({ kind: 'popup_disconnect' });
        await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
        const hello = ext.mock.postedNativeMessages.filter(msg => (msg as { kind?: string }).kind === 'hello').at(-1);
        expect(hello).toMatchObject({ attachedTabs: [] });
      }
    } finally { release.resolve(); ext.dispose(); }
  });

  it('reader: preserves the saved transfer when a different tab opens before the save reply', async () => {
    const ext = await connectExtension();
    const saving = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    ext.mock.tabs.set(77, borrowed(77));
    try {
      await ext.open();
      await ext.open('https://example.test/beta', 'Beta', 'sess-beta');
      await ext.attachTab(77, undefined, identity.viewId);
      const save = ext.mock.chrome.storage.session.set.getMockImplementation()!;
      ext.mock.chrome.storage.session.set.mockImplementationOnce(async entry => {
        await save(entry);
        saving.resolve();
        await release.promise;
      });
      const moving = ext.attachTab(77, undefined, 'moved', 'surface-sess-beta');
      await saving.promise;
      const opened = await ext.open('https://example.test/other');
      release.resolve();
      await expect(moving).resolves.toMatchObject({ status: 'attached' });
      const [lastSaved] = ext.mock.chrome.storage.session.set.mock.calls.at(-1)!;
      const attached = Object.values(lastSaved).flat();
      expect(attached).toEqual(expect.arrayContaining([
        expect.objectContaining({ tabId: 77, viewId: 'moved', ownerSessionId: 'surface-sess-beta' }),
        expect.objectContaining({ targetId: opened.targetId }),
      ]));
    } finally { release.resolve(); ext.dispose(); }
  });

  it('reader: keeps Alpha addressable when Reconnect sees a drag being withdrawn', async () => {
    const ext = await connectExtension();
    const saving = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    ext.mock.tabs.set(77, borrowed(77));
    try {
      await ext.open();
      const betaTab = await ext.open('https://example.test/beta', 'Beta', 'sess-beta');
      await ext.attachTab(77, undefined, identity.viewId);
      const tab = ext.mock.tabs.get(77)!;
      const alpha = tab.groupId;
      const save = ext.mock.chrome.storage.session.set.getMockImplementation()!;
      ext.mock.chrome.storage.session.set.mockImplementationOnce(async entry => {
        await save(entry);
        saving.resolve();
        await release.promise;
      });
      tab.groupId = ext.mock.tabs.get(Number(betaTab.targetId.slice(4)))!.groupId;
      ext.mock.emitTabUpdated(77, { groupId: tab.groupId });
      await saving.promise;
      await ext.mock.sendPopupMessage({ kind: 'popup_disconnect' });
      await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
      const hello = ext.mock.postedNativeMessages.filter(msg => (msg as { kind?: string }).kind === 'hello').at(-1);
      expect(hello).toMatchObject({ attachedTabs: expect.arrayContaining([
        expect.objectContaining({ targetId: 'tab-77', browserSessionId: identity.browserSessionId, viewId: identity.viewId }),
      ]) });
      release.resolve();
      await vi.waitFor(() => expect(tab.groupId).toBe(alpha));
      await vi.waitFor(async () => expect(await ext.routes.dispatchCommand(reload, ext.context))
        .toMatchObject({ status: 'dispatched' }));
    } finally { release.resolve(); ext.dispose(); }
  });

  it.each(['accepts', 'refuses'] as const)('ends an outstanding Alpha command before Beta %s a direct move', async decision => {
    const ext = await connectExtension();
    const oldReload = { started: Promise.withResolvers<void>(), finish: Promise.withResolvers<void>() };
    const newReload = { started: Promise.withResolvers<void>(), finish: Promise.withResolvers<void>() };
    const authorization = Promise.withResolvers<string>();
    const byNextTurn = () => new Promise<'still waiting'>(resolve => setImmediate(() => resolve('still waiting')));
    try {
      await expect(ext.routes.dispatchCommand(page('userBrowser'), ext.context)).resolves.toMatchObject({ status: 'dispatched' });
      await expect(ext.routes.dispatchCommand({ ...page('userBrowser', 'sibling-open'), viewId: 'sibling' }, ext.context))
        .resolves.toMatchObject({ status: 'dispatched' });
      const betaPage = await ext.open('https://example.test/beta', 'Beta', 'sess-beta');
      const [tab, sibling] = [...ext.mock.tabs.values()];
      const alpha = tab!.groupId;
      const beta = ext.mock.tabs.get(Number(betaPage.targetId.slice('tab-'.length)))!.groupId;
      expect(sibling!.groupId).toBe(alpha);
      expect(beta).not.toBe(alpha);
      const attachmentId = ext.controller.getAttachedTabs().get(tab!.id)?.attachmentId;
      expect(attachmentId).toEqual(expect.any(String));

      const nativeSend = ext.mock.nativePort.postMessage.getMockImplementation()!;
      ext.mock.nativePort.postMessage.mockImplementation(message => {
        const request = message as { kind?: string; requestId?: string };
        if (request.kind === 'drag_in_authorize' && request.requestId) authorization.resolve(request.requestId);
        else nativeSend(message);
      });
      const cdp = ext.mock.chrome.debugger.sendCommand;
      const send = cdp.getMockImplementation()!;
      const heldReloads = [oldReload, newReload];
      cdp.mockImplementation(async (target, method, params) => {
        if (target.tabId === tab!.id && method === 'Page.reload') {
          const held = heldReloads.shift()!;
          held.started.resolve();
          await held.finish.promise;
        }
        return send(target, method, params);
      });

      const oldCommand = ext.routes.dispatchCommand(reload, ext.context);
      await oldReload.started.promise;
      tab!.groupId = beta;
      ext.mock.emitTabUpdated(tab!.id, { groupId: beta });
      const requestId = await authorization.promise;
      const ended = { status: 'failed', error: { code: 'debugger_detached' } };
      expect.soft(await Promise.race([oldCommand, byNextTurn()])).toMatchObject(ended);
      await expect(ext.routes.dispatchCommand({ ...reload, commandId: 'sibling-reload', viewId: 'sibling' }, ext.context))
        .resolves.toMatchObject({ status: 'dispatched' });

      const allowed = decision === 'accepts';
      ext.mock.emitNativeMessage({ kind: 'drag_in_ack', requestId, allowed, policy: allowed ? 'allow' : 'deny' });
      if (allowed) {
        await vi.waitFor(async () => expect(await ext.daemonGroups()).toEqual(expect.arrayContaining([
          expect.objectContaining({ sessionId: 'sess-beta', tabCount: 2 }),
        ])));
      } else {
        await vi.waitFor(() => {
          expect(tab!.groupId).toBe(alpha);
          expect(ext.controller.getAttachedTabs().get(tab!.id)).toMatchObject({ attachmentId });
          expect(ext.controller.getAttachedTabs().get(tab!.id)?.suspended).toBeUndefined();
        });
        const freshCommand = ext.routes.dispatchCommand({ ...reload, commandId: 'reload-after-return' }, ext.context);
        await newReload.started.promise;
        oldReload.finish.resolve();
        expect.soft(await oldCommand).toMatchObject(ended);
        await expect(Promise.race([freshCommand, byNextTurn()])).resolves.toBe('still waiting');
        newReload.finish.resolve();
        await expect(freshCommand).resolves.toMatchObject({ status: 'dispatched' });
      }
    } finally {
      oldReload.finish.resolve();
      newReload.finish.resolve();
      await byNextTurn();
      ext.dispose();
    }
  });

  it('takes a tab moved straight from one group into another into the second one', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      await ext.open('https://example.test/b', 'Second', 'sess-b');
      const [first, second] = [...ext.mock.tabs.values()];
      first!.groupId = second!.groupId;
      ext.mock.emitTabUpdated(first!.id, { groupId: second!.groupId });
      await vi.waitFor(async () => expect(await ext.daemonGroups()).toMatchObject([{ sessionId: 'sess-b', tabCount: 2 }]));
    } finally { ext.dispose(); }
  });

  it('keeps the name of a group while a concurrent unnamed page joins it', async () => {
    const ext = await connectExtension();
    try {
      const { group } = ext.mock.chrome.tabs;
      const groupTab = group.getMockImplementation()!;
      let finishFirst!: () => void;
      const first = new Promise<void>(resolve => { finishFirst = resolve; });
      group.mockImplementationOnce(async input => { const groupId = await groupTab(input); await first; return groupId; });
      const openingUnnamedPage = ext.open('https://example.test/unnamed', '');
      await vi.waitFor(() => expect(group).toHaveBeenCalledTimes(1));
      await ext.open('https://example.test/named').finally(finishFirst);
      await openingUnnamedPage;
      expect(new Set([...ext.mock.tabs.values()].map(tab => tab.groupId)).size).toBe(1);
      expect(ext.controller.getAttachedTabs().size).toBe(2);
      expect(await ext.daemonGroups()).toMatchObject([{ title: expect.stringContaining('Auth refactor'), tabCount: 2 }]);
    } finally { ext.dispose(); }
  });

  it.each([
    [2, 'cancelled', 'failure first'],
    [2, 'cancelled', 'success first'],
    [2, 'refused', 'failure first'],
    [2, 'refused', 'success first'],
    [3, 'cancelled', 'failure first'],
    [3, 'cancelled', 'success first'],
    [3, 'refused', 'failure first'],
    [3, 'refused', 'success first'],
  ] as const)('keeps one Session group with %i overlapping Opens (%s, %s)', async (count, failure, order) => {
    const ext = await connectExtension();
    const firstStarted = Promise.withResolvers<void>();
    const secondStarted = Promise.withResolvers<void>();
    const thirdStarted = Promise.withResolvers<void>();
    const finishFirst = Promise.withResolvers<void>();
    const finishSecond = Promise.withResolvers<void>();
    const finishThird = Promise.withResolvers<void>();
    const cancelFirst = new AbortController();
    const { attach } = ext.mock.chrome.debugger;
    attach.mockImplementationOnce(async () => {
      firstStarted.resolve();
      await finishFirst.promise;
      if (failure === 'refused') throw new Error('Chrome refused to attach');
    }).mockImplementationOnce(async () => {
      secondStarted.resolve();
      await finishSecond.promise;
    });
    const createTab = ext.mock.chrome.tabs.create.getMockImplementation()!;
    const thirdUrl = 'https://example.test/third';
    ext.mock.chrome.tabs.create.mockImplementation(async options => {
      if (options.url === thirdUrl) {
        thirdStarted.resolve();
        await finishThird.promise;
      }
      return createTab(options);
    });
    try {
      const first = Promise.allSettled([ext.bridge.openPage({
        url: 'https://example.test/first', focus: false, browserSessionId: identity.browserSessionId, viewId: 'first',
        requester: ext.requester, signal: cancelFirst.signal,
      })]);
      await firstStarted.promise;
      const second = ext.open('https://example.test/second');
      await secondStarted.promise;
      const third = count === 3 ? ext.open(thirdUrl) : undefined;
      if (third) await thirdStarted.promise;
      const groupId = ext.mock.tabs.get(11)!.groupId;
      expect(ext.mock.tabs.get(10)?.groupId).toBe(groupId);

      if (order === 'success first') {
        finishSecond.resolve();
        await second;
      }
      if (failure === 'cancelled') cancelFirst.abort();
      finishFirst.resolve();
      expect(await first).toMatchObject([{ status: 'rejected', reason: {
        code: failure === 'cancelled' ? 'request_aborted' : 'bridge_command_failed',
      } }]);
      await vi.waitFor(() => expect(ext.mock.tabs.has(10)).toBe(false));

      if (order === 'failure first') {
        finishSecond.resolve();
        await second;
      }
      finishThird.resolve();
      if (third) await third;

      expect([...ext.mock.tabs.values()].map(tab => tab.groupId)).toEqual(Array(count - 1).fill(groupId));
      expect((await ext.popup()).groups).toMatchObject([{ key: identity.browserSessionId, count: count - 1 }]);
      expect(await ext.daemonGroups()).toMatchObject([{ groupId, tabCount: count - 1 }]);
    } finally {
      finishFirst.resolve();
      finishSecond.resolve();
      finishThird.resolve();
      ext.dispose();
    }
  });

  it('discards the Session group when its last pending Open also fails', async () => {
    const ext = await connectExtension();
    const firstStarted = Promise.withResolvers<void>();
    const finishFirst = Promise.withResolvers<void>();
    const secondStarted = Promise.withResolvers<void>();
    const finishSecond = Promise.withResolvers<void>();
    try {
      ext.mock.chrome.debugger.attach.mockImplementationOnce(async () => {
        firstStarted.resolve();
        await finishFirst.promise;
        throw new Error('Chrome refused the first page');
      }).mockImplementationOnce(async () => {
        secondStarted.resolve();
        await finishSecond.promise;
        throw new Error('Chrome refused the other page');
      });
      const first = Promise.allSettled([ext.open('https://example.test/first')]);
      await firstStarted.promise;
      const second = Promise.allSettled([ext.open('https://example.test/second')]);
      await secondStarted.promise;
      finishFirst.resolve();
      expect(await first).toMatchObject([{ status: 'rejected', reason: { code: 'bridge_command_failed' } }]);
      finishSecond.resolve();
      expect(await second).toMatchObject([{ status: 'rejected', reason: { code: 'bridge_command_failed' } }]);
      expect(ext.mock.tabs.size).toBe(0);
      expect((await ext.popup()).groups).toEqual([]);

      ext.mock.chrome.tabs.group.mockClear();
      await ext.open();
      expect(ext.mock.chrome.tabs.group).toHaveBeenCalledExactlyOnceWith({ tabIds: [12] });
      expect(await ext.daemonGroups()).toMatchObject([{ tabCount: 1 }]);
    } finally { finishFirst.resolve(); finishSecond.resolve(); ext.dispose(); }
  });

  it.each(['attach_tab', 'open_tab'])('joins a live group through %s while the person drags a different tab', async (command) => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const [seed] = [...ext.mock.tabs.values()];
      const groupId = seed!.groupId;
      const borrowed = await ext.mock.chrome.tabs.create({ url: 'https://example.test/borrowed' });
      const dragged = await ext.mock.chrome.tabs.create({ url: 'https://example.test/dragged' });

      const debugging = new Set([seed!.id]);
      const attempts: number[] = [];
      ext.mock.chrome.debugger.attach.mockImplementation(async (...[target]: unknown[]) => {
        const { tabId } = target as { tabId: number };
        attempts.push(tabId);
        if (debugging.has(tabId)) throw new Error('Another debugger is already attached to the tab.');
        debugging.add(tabId);
      });
      ext.mock.chrome.debugger.detach.mockImplementation(async (...[target]: unknown[]) => {
        debugging.delete((target as { tabId: number }).tabId);
      });

      const moved = Promise.withResolvers<number>();
      const finishMove = Promise.withResolvers<void>();
      const { group } = ext.mock.chrome.tabs;
      const groupTab = group.getMockImplementation()!;
      group.mockImplementationOnce(async input => {
        const assignedGroupId = await groupTab(input);
        const tabId = Array.isArray(input.tabIds) ? input.tabIds[0]! : input.tabIds;
        // Chrome delivers the tab update before resolving tabs.group().
        ext.mock.emitTabUpdated(tabId, { groupId: assignedGroupId });
        moved.resolve(tabId);
        await finishMove.promise;
        return assignedGroupId;
      });
      const operation: Promise<unknown> = command === 'attach_tab'
        ? ext.attachTab(borrowed.id)
        : ext.open('https://example.test/second');
      const settled = Promise.allSettled([operation]);
      const tabId = await moved.promise;
      try {
        dragged.groupId = groupId;
        ext.mock.emitTabUpdated(dragged.id, { groupId });
        await vi.waitFor(() => expect(ext.controller.getAttachedTabs().has(dragged.id)).toBe(true));
      } finally { finishMove.resolve(); }

      const [outcome] = await settled;
      expect(outcome).toMatchObject({
        status: 'fulfilled',
        value: command === 'attach_tab' ? { status: 'attached' } : { targetId: `tab-${tabId}` },
      });
      expect(attempts.filter(id => id === tabId)).toHaveLength(1);
      expect(ext.mock.tabs.get(tabId)?.groupId).toBe(groupId);

      await ext.mock.chrome.tabs.ungroup(tabId);
      ext.mock.emitTabUpdated(tabId, { groupId: -1 });
      await vi.waitFor(() => expect(ext.controller.getAttachedTabs().has(tabId)).toBe(false));
      await ext.dragIn(tabId, groupId);
      expect(ext.controller.getAttachedTabs().get(tabId)).toMatchObject({ mine: false, groupId });
      expect(attempts.filter(id => id === tabId)).toHaveLength(2);
    } finally { ext.dispose(); }
  });

  it.each(['toolbar', 'daemon'])('does not attach a late drag after Detach all from the %s', async (entry) => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const groupId = [...ext.mock.tabs.values()][0]!.groupId;
      const send = ext.mock.nativePort.postMessage.getMockImplementation()!;
      let arrival: unknown;
      ext.mock.nativePort.postMessage.mockImplementation(message => {
        if (message && typeof message === 'object' && 'kind' in message && message.kind === 'drag_in_authorize') {
          arrival = message;
        } else send(message);
      });
      const incoming = { id: 80, url: 'https://example.test/dragged', title: 'Dragged', groupId, windowId: 1 };
      ext.mock.tabs.set(incoming.id, incoming);
      ext.mock.emitTabUpdated(incoming.id, { groupId });
      expect(arrival).toMatchObject({ kind: 'drag_in_authorize', tabId: incoming.id });

      const detach = () => entry === 'toolbar'
        ? ext.mock.sendPopupMessage({ kind: 'popup_detach_all' })
        : ext.detachAll({});
      await detach();
      await ext.open('https://example.test/fresh', '');
      const requestId = (arrival as { requestId: string }).requestId;
      await ext.controller.handleNativeMessage({ kind: 'drag_in_ack', requestId, allowed: true, policy: 'allow' });
      await new Promise<void>(resolve => setImmediate(resolve));

      expect([...ext.controller.getAttachedTabs().keys()]).toEqual([
        [...ext.mock.tabs.values()].find(tab => tab.url === 'https://example.test/fresh')!.id,
      ]);
      expect(ext.mock.chrome.debugger.attach).not.toHaveBeenCalledWith({ tabId: incoming.id }, '1.3');
      expect(await ext.daemonGroups()).toMatchObject([{ tabCount: 1 }]);
    } finally { ext.dispose(); }
  });

  it('is done with a group once its last tab is let go', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const groupId = [...ext.mock.tabs.values()][0]!.groupId;
      await ext.detachAll({});
      ext.mock.tabs.set(80, { id: 80, url: 'https://example.test/new', title: 'New', groupId, windowId: 1 });
      ext.mock.chrome.tabGroups.get.mockClear();
      ext.mock.emitTabUpdated(80, { groupId });
      ext.mock.openPopup(() => {});
      await vi.waitFor(() => expect(ext.mock.chrome.tabs.query).toHaveBeenCalled());
      expect(ext.mock.chrome.tabGroups.get).not.toHaveBeenCalled();
      expect(ext.mock.postedNativeMessages).not.toContainEqual(expect.objectContaining({ kind: 'drag_in_authorize' }));

      // The next page keeps the Session's name while withdrawn pages remain in the old native group.
      await ext.open('https://example.test/again', '');
      const [old, , reopened] = [...ext.mock.tabs.values()];
      expect(old!.groupId).toBe(groupId);
      expect(reopened!.groupId).not.toBe(groupId);
      expect(await ext.daemonGroups()).toMatchObject([
        { groupId: reopened!.groupId, title: expect.stringContaining('Auth refactor'), tabCount: 1 },
      ]);
    } finally { ext.dispose(); }
  });

  it('does not read the colour of a group withdrawn during a click', async () => {
    const ext = await connectExtension();
    try {
      const handle = await ext.open();
      const drawing = Promise.withResolvers<void>();
      const finishDrawing = Promise.withResolvers<void>();
      const send = ext.mock.chrome.debugger.sendCommand.getMockImplementation()!;
      ext.mock.chrome.debugger.sendCommand.mockImplementation(async (...[target, method, params]: unknown[]) => {
        if (method === 'Runtime.evaluate'
          && (params as { expression: string }).expression.includes('renderHappierAgentPointerInPage')) {
          drawing.resolve();
          await finishDrawing.promise;
        }
        return send(target as { tabId: number }, method as string);
      });
      ext.mock.emitNativeMessage({
        kind: 'cdp_command', method: 'Input.dispatchMouseEvent', targetId: handle.targetId, requestId: 'click',
        params: { type: 'mousePressed', x: 10, y: 20 },
      });
      await drawing.promise;
      try {
        await ext.detachAll({});
        ext.mock.chrome.tabGroups.get.mockClear();
      } finally { finishDrawing.resolve(); }
      await vi.waitFor(() => expect(ext.mock.postedNativeMessages).toContainEqual(
        expect.objectContaining({ kind: 'bridge_reply', requestId: 'click' })));
      expect(ext.mock.chrome.tabGroups.get).not.toHaveBeenCalled();
    } finally { ext.dispose(); }
  });

  it.each([
    ['Detach all', 'untouched'], ['Detach all', 'handed over'], ['Detach all', 'unknown'],
    ['caller cancellation', 'untouched'], ['caller cancellation', 'handed over'],
  ] as const)(
    '%s during the first Chrome create preserves a tab only when needed (%s)', async (entry, state) => {
      const ext = await connectExtension();
      const abort = new AbortController();
      const created = Promise.withResolvers<number>();
      const release = Promise.withResolvers<void>();
      const create = ext.mock.chrome.tabs.create.getMockImplementation()!;
      ext.mock.chrome.tabs.create.mockImplementationOnce(async options => {
        const tab = await create(options);
        const snapshot = { ...tab, index: 1, active: false, highlighted: false, pinned: false, lastAccessed: 100 };
        Object.assign(tab, snapshot);
        created.resolve(tab.id);
        await release.promise;
        return snapshot;
      });
      try {
        const opening = Promise.allSettled([entry === 'Detach all' ? ext.open() : ext.bridge.openPage({
          ...identity, url: 'https://example.test/first', focus: false, requester: ext.requester, signal: abort.signal,
        })]);
        const id = await created.promise;
        expect((await ext.popup()).canDetachAll).toBe(true);
        if (entry === 'Detach all') {
          await ext.mock.sendPopupMessage({ kind: 'popup_detach_all' });
        } else {
          abort.abort();
          expect(await opening).toMatchObject([{ status: 'rejected', reason: { code: 'request_aborted' } }]);
        }
        if (state === 'handed over') Object.assign(ext.mock.tabs.get(id)!, { lastAccessed: 200 });
        if (state === 'unknown') ext.mock.chrome.tabs.get.mockRejectedValueOnce(new Error('Tab inspection unavailable'));
        release.resolve();
        if (entry === 'Detach all') {
          expect(await opening).toMatchObject([{ status: 'rejected', reason: { code: 'user_revoked' } }]);
        }
        await vi.waitFor(async () => expect((await ext.popup()).canDetachAll).toBe(false));
        expect(ext.mock.chrome.tabs.group).not.toHaveBeenCalled();
        expect(ext.mock.chrome.debugger.attach).not.toHaveBeenCalled();
        expect(ext.mock.tabs.has(id)).toBe(state !== 'untouched');
        expect(ext.controller.getAttachedTabs().size).toBe(0);
        expect((await ext.popup()).groups).toEqual([]);

        await ext.open('https://example.test/fresh');
        expect(ext.controller.getAttachedTabs().size).toBe(1);
      } finally { release.resolve(); ext.dispose(); }
    },
  );

  it.each([
    ['open', 'groups the tab'], ['attach', 'groups the tab'],
    ['open', 'rejects the request'], ['attach', 'rejects the request'],
  ])('withdraws the first %s if Chrome %s after Detach all', async (mode, outcome) => {
    const ext = await connectExtension();
    try {
      if (mode === 'attach') ext.mock.tabs.set(77, {
        id: 77, url: 'https://example.test/own', title: 'My tab', groupId: -1, windowId: 1,
      });
      const grouped = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const { group } = ext.mock.chrome.tabs;
      const groupTab = group.getMockImplementation()!;
      group.mockImplementationOnce(async input => {
        const id = outcome === 'groups the tab' ? await groupTab(input) : undefined;
        grouped.resolve();
        await finish.promise;
        if (id === undefined) throw new Error('Chrome could not group the tab.');
        return id;
      });
      const opening = Promise.allSettled([mode === 'open' ? ext.open() : ext.attachTab(77)]);
      await grouped.promise;
      try {
        expect(await ext.popup()).toMatchObject({ canDetachAll: true });
        await ext.mock.sendPopupMessage({ kind: 'popup_detach_all' });
      } finally { finish.resolve(); }

      expect(await opening).toMatchObject(mode === 'open'
        ? [{ status: 'rejected', reason: { code: 'user_revoked' } }]
        : [{ status: 'fulfilled', value: { status: 'failed', errorCode: 'user_revoked' } }]);
      expect(ext.mock.chrome.debugger.attach).not.toHaveBeenCalled();
      expect(ext.controller.getAttachedTabs().size).toBe(0);
      expect((await ext.popup()).groups).toEqual([]);
      if (mode === 'attach') expect(ext.mock.tabs.get(77)?.title).toBe('My tab');

      await ext.open('https://example.test/fresh');
      expect(ext.controller.getAttachedTabs().size).toBe(1);
    } finally { ext.dispose(); }
  });

  it.each(['vanished', 'surviving', 'ungrouped', 'person moved again'] as const)(
    'undoes a late borrowed Attach after Detach all (original group: %s)', async origin => {
      const ext = await connectExtension();
      const moved = Promise.withResolvers<void>();
      const finishMove = Promise.withResolvers<void>();
      const { group } = ext.mock.chrome.tabs;
      const groupTab = group.getMockImplementation()!;
      try {
        await ext.open();
        const original = origin === 'ungrouped' ? -1 : 41;
        ext.mock.tabs.set(77, { ...borrowed(77), groupId: original });
        if (origin === 'surviving') ext.mock.tabs.set(78, { ...borrowed(78), groupId: original });
        group.mockImplementation(async options => {
          if (options.groupId !== undefined && ![...ext.mock.tabs.values()].some(tab => tab.groupId === options.groupId)) {
            if (origin === 'person moved again') {
              ext.mock.tabs.get(77)!.groupId = 42;
              ext.mock.emitTabUpdated(77, { groupId: 42 });
            }
            throw new Error('No group with that ID');
          }
          return groupTab(options);
        });
        group.mockImplementationOnce(async options => {
          const id = await groupTab(options);
          ext.mock.emitTabUpdated(77, { groupId: id });
          moved.resolve();
          await finishMove.promise;
          return id;
        });
        const attaching = ext.attachTab(77);
        await moved.promise;
        await expect(ext.mock.sendPopupMessage({ kind: 'popup_detach_all' })).resolves.toEqual({ ok: true });
        finishMove.resolve();

        await expect(attaching).resolves.toMatchObject({ status: 'failed', errorCode: 'user_revoked' });
        expect(ext.mock.tabs.get(77)?.groupId).toBe(origin === 'surviving' ? 41 : origin === 'person moved again' ? 42 : -1);
        expect(ext.mock.chrome.tabs.remove).not.toHaveBeenCalled();
        expect(ext.controller.getAttachedTabs().size).toBe(0);
        expect((await ext.popup()).groups).toEqual([]);
      } finally { finishMove.resolve(); ext.dispose(); }
    },
  );

  it('does not reinstate a group withdrawn while an Agent page was joining it', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const oldGroupId = [...ext.mock.tabs.values()][0]!.groupId;
      const moved = Promise.withResolvers<void>();
      const finishMove = Promise.withResolvers<void>();
      const { group } = ext.mock.chrome.tabs;
      const groupTab = group.getMockImplementation()!;
      group.mockImplementationOnce(async input => {
        const groupId = await groupTab(input);
        moved.resolve();
        await finishMove.promise;
        return groupId;
      });
      const opening = Promise.allSettled([ext.open('https://example.test/late')]);
      await moved.promise;
      try { await ext.detachAll({}); }
      finally { finishMove.resolve(); }

      expect(await opening).toMatchObject([{ status: 'rejected', reason: { code: 'user_revoked' } }]);
      const next = await ext.open('https://example.test/fresh');
      const attached = ext.controller.getAttachedTabs() as ReadonlyMap<number, Readonly<{ targetId: string; groupId: number }>>;
      const fresh = [...attached.values()].find(tab => tab.targetId === next.targetId);
      expect(fresh?.groupId).not.toBe(oldGroupId);
      expect([...ext.mock.tabs.values()].map(tab => tab.groupId)).toEqual([oldGroupId, oldGroupId, fresh?.groupId]);
    } finally { ext.dispose(); }
  });

  it('takes back a skipped tab that is the only one of its group once it shows an ordinary page', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const [tab] = [...ext.mock.tabs.values()];
      tab!.url = 'chrome://settings/';
      ext.mock.emitDebuggerDetach(tab!.id, 'target_closed');
      await vi.waitFor(async () => expect((await ext.popup()).groups[0]).toMatchObject({ skippedCount: 1 }));
      await vi.waitFor(() => expect(ext.mock.chrome.storage.session.set).toHaveBeenCalledTimes(2));
      await ext.mock.sendPopupMessage({ kind: 'popup_disconnect' });
      ext.mock.stopWorker();
      const { createExtensionController } = await import('../../../../../browser-extension/background.js');
      const restarted = createExtensionController(ext.mock.chrome);
      try {
        await restarted.init();
        expect(restarted.getAttachedTabs().size).toBe(0);
        await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
        ext.mock.emitNativeMessage({ kind: 'bridge_ready' });
        await vi.waitFor(async () => expect((await ext.popup()).groups).toMatchObject([{ skippedCount: 1, label: 'Auth refactor' }]));
        tab!.url = 'https://example.test/back';
        ext.mock.emitTabUpdated(tab!.id, { url: tab!.url });
        await vi.waitFor(() => expect(restarted.getAttachedTabs().has(tab!.id)).toBe(true));
      } finally { restarted.disconnect(); }
    } finally { ext.dispose(); }
  });

  it('says whether it is connecting, and leaves the next try to the person after a first one failed', async () => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const { derivePopupViewModel } = await import('../../../../../browser-extension/popup.js');
    await createExtensionController(mock.chrome).init();
    const shown: Array<ReturnType<typeof derivePopupViewModel>> = [];
    mock.openPopup(message => shown.push(derivePopupViewModel((message as { status: unknown }).status)));
    await vi.waitFor(() => expect(shown.at(-1)).toMatchObject({ connected: false, connecting: true }));
    for (const attempt of [2, 3]) {
      mock.emitNativeDisconnect();
      expect(shown.at(-1)).toMatchObject({ connected: false, connecting: false });
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      expect(mock.chrome.runtime.connectNative).toHaveBeenCalledTimes(attempt);
      expect(derivePopupViewModel(await mock.sendPopupMessage({ kind: 'popup_status' }))).toMatchObject({ connecting: true });
    }
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    expect(shown.at(-1)).toMatchObject({ connected: true, connecting: false });
  });

  it('hears Cancel while a new tab is still being checked, and offers Hand back for it', async () => {
    const ext = await connectExtension();
    try {
      const { get } = ext.mock.chrome.tabs;
      let answerLookup!: () => void;
      const lookup = new Promise<void>(resolve => { answerLookup = resolve; });
      const readTab = get.getMockImplementation()!;
      get.mockImplementationOnce(async tabId => { await lookup; return readTab(tabId); });
      const opening = expect(ext.open()).rejects.toMatchObject({ code: 'user_revoked' });
      await vi.waitFor(() => expect(get).toHaveBeenCalled());
      const [tabId] = ext.mock.tabs.keys();
      ext.mock.emitDebuggerDetach(tabId!, 'canceled_by_user');
      answerLookup();
      await opening;
      expect(ext.controller.getAttachedTabs().size).toBe(0);
      expect(ext.mock.tabs.has(tabId!)).toBe(true);
      expect((await ext.popup()).notices[0]).toMatchObject({ actionLabel: 'Hand back', groupKey: 'surface-sess-auth' });
      await expect(ext.mock.sendPopupMessage({ kind: 'popup_handback', groupKey: 'surface-sess-auth' })).resolves.toEqual({ ok: true });
      expect([...ext.controller.getAttachedTabs().keys()]).toEqual([tabId]);
    } finally { ext.dispose(); }
  });

  it.each([
    ['open', 55], ['open', -1], ['attach', 55], ['attach', -1],
  ] as const)('leaves a tab where the person moved it while it was being set up (%s, group %i)', async (kind, movedTo) => {
    const ext = await connectExtension();
    try {
      const { mock } = ext;
      if (kind === 'attach') mock.tabs.set(7, { id: 7, url: 'https://example.test/', title: 'Mine', groupId: 3, windowId: 1 });
      mock.chrome.debugger.attach.mockImplementationOnce(async () => {
        const [tabId] = mock.tabs.keys();
        mock.tabs.get(tabId!)!.groupId = movedTo;
        mock.emitTabUpdated(tabId!, { groupId: movedTo });
      });
      mock.emitNativeMessage(kind === 'open'
        ? { kind: 'open_tab', requestId: 'setup', url: 'https://example.test/', sessionId: 's1' }
        : { kind: 'attach_tab', requestId: 'setup', tabId: 7, sessionId: 's1' });
      await vi.waitFor(() => expect(mock.postedNativeMessages).toContainEqual(
        expect.objectContaining({ kind: 'bridge_reply', requestId: 'setup', ok: false, errorCode: 'group_exit' })));
      expect([...mock.tabs.values()].map(tab => tab.groupId)).toEqual([movedTo]);
      expect(mock.chrome.debugger.detach).toHaveBeenCalledTimes(1);
      expect(ext.controller.getAttachedTabs().size).toBe(0);
      expect((await ext.popup()).groups).toEqual([]);
    } finally { ext.dispose(); }
  });

  it('keeps a group listed while Cancel holds it paused, and hands back every tab of it', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      await ext.open('https://example.test/next');
      const tabs = [...ext.mock.tabs.keys()];
      for (const tabId of tabs) ext.mock.emitDebuggerDetach(tabId, 'canceled_by_user');
      const paused = await ext.popup();
      expect(paused.groups[0]).toMatchObject({ count: 2, status: 'paused', activity: 'waiting for you' });
      expect(paused.notices[0]).toMatchObject({ tone: 'amber', actionLabel: 'Hand back', groupKey: 'surface-sess-auth' });
      expect((await ext.daemonGroups())![0]).toMatchObject({ tabCount: 2, pausedTabCount: 2 });
      expect(paused.canDetachAll).toBe(true);
      await expect(ext.mock.sendPopupMessage({ kind: 'popup_handback', groupKey: 'surface-sess-auth' })).resolves.toEqual({ ok: true });
      expect([...ext.controller.getAttachedTabs().keys()]).toEqual(tabs);
      expect((await ext.popup()).notices).toEqual([]);
    } finally { ext.dispose(); }
  });

  it.each([false, true])('offers Hand back for Billing while Auth stays paused (Auth refused: %s)', async refuseAuth => {
    const ext = await connectExtension();
    try {
      await ext.open();
      await ext.open('https://example.test/billing', 'Billing', 'sess-billing');
      const [auth, billing] = [...ext.mock.tabs.keys()];
      ext.mock.emitDebuggerDetach(auth!, 'canceled_by_user');
      ext.mock.emitDebuggerDetach(billing!, 'canceled_by_user');
      if (refuseAuth) {
        ext.mock.chrome.debugger.attach.mockRejectedValueOnce(new Error('Chrome refused Auth'));
        await expect(ext.mock.sendPopupMessage({ kind: 'popup_handback', groupKey: 'surface-sess-auth' }))
          .resolves.toMatchObject({ ok: false, errorCode: 'bridge_command_failed' });
      }

      const notices = (await ext.popup()).notices;
      expect(notices.map(({ actionLabel, groupKey }) => [actionLabel, groupKey])).toEqual([
        ['Hand back', 'surface-sess-auth'], ['Hand back', 'surface-sess-billing'],
      ]);
      await expect(ext.mock.sendPopupMessage({ kind: 'popup_handback', groupKey: notices[1]!.groupKey }))
        .resolves.toEqual({ ok: true });
      expect([...ext.controller.getAttachedTabs().keys()]).toEqual([billing]);
      expect((await ext.popup()).notices.map(notice => notice.groupKey)).toEqual(['surface-sess-auth']);
    } finally { ext.dispose(); }
  });

  it('only offers Hand back for a cancelled tab still in its group after the worker restarts', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      await ext.open('https://example.test/other', 'Other task', 'sess-other');
      const [retained, moved] = [...ext.mock.tabs.values()];
      const storageWrites = ext.mock.chrome.storage.session.set.mock.calls.length;
      ext.mock.emitDebuggerDetach(retained!.id, 'canceled_by_user');
      ext.mock.emitDebuggerDetach(moved!.id, 'canceled_by_user');
      await vi.waitFor(() => expect(ext.mock.chrome.storage.session.set.mock.calls).toHaveLength(storageWrites + 2));
      await ext.mock.sendPopupMessage({ kind: 'popup_disconnect' });
      ext.mock.stopWorker();
      moved!.groupId = -1;
      const { createExtensionController } = await import('../../../../../browser-extension/background.js');
      const restarted = createExtensionController(ext.mock.chrome);
      const debuggerAttaches = ext.mock.chrome.debugger.attach.mock.calls.length;
      try {
        await restarted.init();
        expect(ext.mock.chrome.debugger.attach).toHaveBeenCalledTimes(debuggerAttaches);
        expect(await ext.mock.sendPopupMessage({ kind: 'popup_status' })).toMatchObject({
          groups: [expect.objectContaining({ browserSessionId: 'surface-sess-auth', pausedTabCount: 1 })],
        });

        await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
        ext.mock.emitNativeMessage({ kind: 'bridge_ready' });
        expect((await ext.popup()).notices).toEqual([
          expect.objectContaining({ actionLabel: 'Hand back', groupKey: 'surface-sess-auth' }),
        ]);
        await expect(ext.mock.sendPopupMessage({ kind: 'popup_handback', groupKey: 'surface-sess-auth' })).resolves.toEqual({ ok: true });
        expect([...restarted.getAttachedTabs().keys()]).toEqual([retained!.id]);
        expect(ext.mock.chrome.debugger.attach).toHaveBeenCalledTimes(debuggerAttaches + 1);
      } finally { restarted.disconnect(); }
    } finally { ext.dispose(); }
  });

  // Lab Scene 1: the toolbar button carries an at-a-glance dot. None while nothing is shared, green while a group is
  // in use, amber while a group waits for the person, rose for a tab the agent skipped, grey while its groups are
  // disconnected. The badge is written only when that state changes.
  it('shows the toolbar dot for the state the popup would show, without the popup open', async () => {
    const ext = await connectExtension();
    try {
      expect(ext.mock.toolbarDot()).toBeNull();
      await ext.open();
      expect(ext.mock.toolbarDot()).toBe('#34C759');
      const writes = ext.mock.chrome.action.setBadgeText.mock.calls.length;
      await ext.open('https://example.test/next');
      expect(ext.mock.chrome.action.setBadgeText.mock.calls.length).toBe(writes);
      const groupId = [...ext.mock.tabs.values()][0]!.groupId;
      ext.mock.tabs.set(77, { id: 77, url: 'chrome://settings/', title: 'Settings', groupId: -1, windowId: 1 });
      await ext.dragIn(77, groupId);
      expect(ext.mock.toolbarDot()).toBe('#D93025');
      for (const tabId of [...ext.controller.getAttachedTabs().keys()]) ext.mock.emitDebuggerDetach(tabId, 'canceled_by_user');
      await vi.waitFor(async () => expect((await ext.popup()).groups[0]).toMatchObject({ status: 'paused' }));
      expect(ext.mock.toolbarDot()).toBe('#E37400');
      ext.mock.emitNativeDisconnect();
      await vi.waitFor(() => expect(ext.mock.toolbarDot()).toBe('#747775'));
    } finally { ext.dispose(); }
  });

  it('reports an offline drag after reconnect and lets a fresh drag share the tab', async () => {
    const ext = await connectExtension();
    try {
      const original = await ext.open();
      const groupId = [...ext.mock.tabs.values()][0]!.groupId;
      await ext.mock.sendPopupMessage({ kind: 'popup_disconnect' });
      ext.mock.tabs.set(77, { id: 77, url: 'https://other.test/', title: 'Other', groupId, windowId: 1 });
      ext.mock.emitTabUpdated(77, { groupId });
      await vi.waitFor(async () => {
        const status = await ext.mock.sendPopupMessage({ kind: 'popup_status' });
        expect(status).toMatchObject({ attachedCount: 1, groups: [{ tabCount: 2,
          skippedTabs: [{ tabId: 77, title: 'Other', reason: 'daemon_unavailable' }] }] });
      });
      ext.mock.stopWorker();
      const { createExtensionController } = await import('../../../../../browser-extension/background.js');
      const restarted = createExtensionController(ext.mock.chrome);
      await restarted.init();
      try {
        ext.bridge.setDragInAuthorizer(async () => ({ allowed: true }));
        await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
        ext.mock.emitNativeMessage({ kind: 'bridge_ready' });
        expect((await ext.daemonGroups())![0]).toMatchObject({ tabCount: 2,
          skippedTabs: [{ tabId: 77, reason: 'daemon_unavailable' }] });
        expect((await ext.popup()).notices[0]?.body).toContain('drag');
        ext.mock.tabs.get(77)!.url = 'https://other.test/next';
        ext.mock.emitTabUpdated(77, { url: 'https://other.test/next' });
        await vi.waitFor(async () => {
          expect((await ext.daemonGroups())![0]!.skippedTabs).toMatchObject([{ tabId: 77, reason: 'daemon_unavailable' }]);
        });
        expect(restarted.getAttachedTabs().has(77)).toBe(false);
        await expect(ext.bridge.dispatchPageCommand({
          ...original, method: 'Runtime.evaluate', params: { expression: 'document.title' }, requester: ext.requester,
        })).resolves.toBeDefined();
        ext.mock.tabs.get(77)!.groupId = -1;
        ext.mock.emitTabUpdated(77, { groupId: -1 });
        await ext.dragIn(77, groupId);
        expect(restarted.getAttachedTabs().has(77)).toBe(true);
        expect((await ext.daemonGroups())![0]).not.toHaveProperty('skippedTabs');
      } finally { restarted.disconnect(); }
    } finally { ext.dispose(); }
  });

  it('shows how to recover a skipped tab in a second group when the first is a protected page', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      await ext.open('https://example.test/other', 'Other task', 'sess-other');
      const [first, second] = [...ext.mock.tabs.values()];
      ext.mock.tabs.set(77, { id: 77, url: 'chrome://settings/', title: 'Settings', groupId: first!.groupId, windowId: 1 });
      ext.mock.emitTabUpdated(77, { groupId: first!.groupId });
      await ext.mock.sendPopupMessage({ kind: 'popup_disconnect' });
      ext.mock.tabs.set(78, { id: 78, url: 'https://other.test/', title: 'Other', groupId: second!.groupId, windowId: 1 });
      ext.mock.emitTabUpdated(78, { groupId: second!.groupId });
      const status = () => ext.mock.sendPopupMessage({ kind: 'popup_status' });
      await vi.waitFor(async () => expect(await status()).toMatchObject({ groups: [
        { skippedTabs: [{ tabId: 77, reason: 'browser_page' }] },
        { skippedTabs: [{ tabId: 78, reason: 'daemon_unavailable' }] },
      ] }));
      await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
      ext.mock.emitNativeMessage({ kind: 'bridge_ready' });
      const { notices } = await ext.popup();
      expect(notices.map(({ tabId }) => tabId)).toEqual([77, 78]);
      expect(notices.find(({ tabId }) => tabId === 78)?.body).toContain('drag');
      ext.bridge.setDragInAuthorizer(async () => ({ allowed: true }));
      ext.mock.tabs.get(78)!.groupId = -1;
      ext.mock.emitTabUpdated(78, { groupId: -1 });
      ext.mock.tabs.get(78)!.groupId = second!.groupId;
      ext.mock.emitTabUpdated(78, { groupId: second!.groupId });
      await vi.waitFor(() => expect(ext.controller.getAttachedTabs().has(78)).toBe(true));
      expect((await ext.popup()).notices.map(({ tabId }) => tabId)).toEqual([77]);
    } finally { ext.dispose(); }
  });

  it('explains a drag when the native port closes before reconnect hello', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const groupId = [...ext.mock.tabs.values()][0]!.groupId;
      ext.mock.emitNativeDisconnect();
      ext.mock.nativePort.postMessage.mockImplementationOnce(() => {
        throw new Error('Attempting to use a disconnected port object');
      });
      ext.mock.tabs.set(77, { id: 77, url: 'https://other.test/', title: 'Other', groupId, windowId: 1 });
      ext.mock.emitTabUpdated(77, { groupId });

      await vi.waitFor(async () => {
        const status = await ext.mock.sendPopupMessage({ kind: 'popup_status' });
        expect(status).toMatchObject({ attachedCount: 1, groups: [{ tabCount: 2,
          skippedTabs: [{ tabId: 77, reason: 'daemon_unavailable' }] }] });
      });
      expect(ext.controller.getAttachedTabs().has(77)).toBe(false);
    } finally { ext.dispose(); }
  });

  it('settles capture when the native port closes before reconnect hello', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      ext.mock.emitNativeDisconnect();
      ext.mock.nativePort.postMessage.mockImplementationOnce(() => {
        throw new Error('Attempting to use a disconnected port object');
      });
      await expect(ext.controller.triggerActiveTabCapture({ mode: 'tab', destination: 'side_chat' }))
        .resolves.toMatchObject({ ok: false, errorCode: 'daemon_unavailable' });
    } finally { ext.dispose(); }
  });

  it('stays disconnected with its tab groups kept until the person presses Reconnect', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const [tab] = [...ext.mock.tabs.values()];
      const connections = () => ext.mock.chrome.runtime.connectNative.mock.calls.length;
      const before = connections();
      await ext.mock.sendPopupMessage({ kind: 'popup_disconnect' });
      ext.mock.openPopup(() => {})();
      ext.mock.tabs.set(77, { id: 77, url: 'https://example.test/other', title: 'Other', groupId: tab!.groupId, windowId: 1 });
      ext.mock.emitTabUpdated(77, { groupId: tab!.groupId });

      ext.mock.stopWorker();
      const { createExtensionController } = await import('../../../../../browser-extension/background.js');
      const restarted = createExtensionController(ext.mock.chrome);
      await restarted.init();
      ext.mock.openPopup(() => {});
      expect(connections()).toBe(before);
      expect([...restarted.getAttachedTabs().keys()]).toEqual([tab!.id]);
      expect((await ext.mock.sendPopupMessage({ kind: 'popup_status' }) as { groups: readonly Group[] }).groups).toHaveLength(1);

      await ext.mock.sendPopupMessage({ kind: 'popup_connect' });
      expect(connections()).toBe(before + 1);
      // From now on the menu connects by itself again.
      ext.mock.emitNativeDisconnect();
      ext.mock.openPopup(() => {});
      expect(connections()).toBe(before + 2);
      restarted.disconnect();
    } finally { ext.dispose(); }
  });

  it.each(['disconnect', 'browser_replaced'])('can detach every tab from the reopened popup after %s', async (cause) => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const tabIds = [...ext.mock.tabs.keys()];
      const connections = ext.mock.chrome.runtime.connectNative.mock.calls.length;
      if (cause === 'disconnect') await ext.mock.sendPopupMessage({ kind: 'popup_disconnect' });
      else ext.mock.emitNativeMessage({ kind: 'bridge_error', code: 'browser_replaced' });
      const closePopup = ext.mock.openPopup(() => {});
      try {
        expect(await ext.popup()).toMatchObject({ connected: false, canDetachAll: true });
        await ext.mock.sendPopupMessage({ kind: 'popup_detach_all' });
        expect(ext.controller.getAttachedTabs().size).toBe(0);
        expect(ext.mock.alarms.size).toBe(0);
        expect([...ext.mock.tabs.keys()]).toEqual(tabIds);
        expect(await ext.popup()).toMatchObject({ connected: false, canDetachAll: false });
        expect(ext.mock.chrome.runtime.connectNative.mock.calls).toHaveLength(connections);
      } finally { closePopup(); }
    } finally { ext.dispose(); }
  });

  it('reports a closed tab and a gone bridge as distinct Attach tab outcomes', async () => {
    const ext = await connectExtension();
    try {
      const live = await ext.mock.chrome.tabs.create({ url: 'https://example.test/live' });
      const closed = await ext.mock.chrome.tabs.create({ url: 'https://example.test/closed' });
      ext.mock.emitTabRemoved(closed.id);
      await expect(ext.attachTab(closed.id)).resolves.toMatchObject({ status: 'failed', errorCode: 'tab_not_found' });
      await expect(ext.attachTab(live.id)).resolves.toMatchObject({ status: 'attached' });
      ext.controller.disconnect();
      ext.bridge.dispose();
      await expect(ext.attachTab(live.id)).resolves.toMatchObject({ status: 'failed', errorCode: 'adapter_unavailable' });
    } finally { ext.dispose(); }
  });

  it('refuses a scoped detach-all Action and accepts an unscoped one', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      await expect(ext.detachAll({ browserSessionId: 'surface-sess-auth' })).rejects.toMatchObject({
        issues: [expect.objectContaining({ code: 'unrecognized_keys', keys: ['browserSessionId'] })],
      });
      expect(ext.controller.getAttachedTabs().size).toBe(1);
      await expect(ext.detachAll({})).resolves.toMatchObject({ status: 'detached', detachedCount: 1 });
      expect(ext.controller.getAttachedTabs().size).toBe(0);
      expect(ext.mock.tabs.size).toBe(1);
    } finally { ext.dispose(); }
  });

  it('clears the toolbar dot an earlier worker left once its last tab is closed', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      expect(ext.mock.toolbarDot()).toBe('#34C759');
      ext.mock.stopWorker();
      const { createExtensionController } = await import('../../../../../browser-extension/background.js');
      const restarted = createExtensionController(ext.mock.chrome);
      await restarted.init();
      for (const tabId of [...ext.mock.tabs.keys()]) ext.mock.emitTabRemoved(tabId);
      await vi.waitFor(() => expect(ext.mock.toolbarDot()).toBeNull());
      restarted.disconnect();
    } finally { ext.dispose(); }
  });

  it('counts the console errors of the page the popup opened over', async () => {
    const ext = await connectExtension();
    try {
      await ext.open();
      const [tab] = [...ext.mock.tabs.values()];
      ext.mock.chrome.tabs.query.mockResolvedValue([tab!]);
      const updates: Array<{ status: { consoleErrorCount: number } }> = [];
      ext.mock.openPopup(message => updates.push(message as never));
      for (const text of ['one', 'two']) {
        ext.mock.emitDebuggerEvent(tab!.id, 'Runtime.consoleAPICalled', { type: 'error', args: [{ value: text }] });
      }
      await vi.waitFor(() => expect(updates.at(-1)?.status.consoleErrorCount).toBe(2));
      expect((await ext.popup()).consoleErrorCount).toBe(2);
    } finally { ext.dispose(); }
  });

  it.each([false, true])('uses the focused typing point without a mouse event (overlay failure: %s)', async (overlayFails) => {
    const ext = await connectExtension();
    const log = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    const adapter = createExtensionBridgeControlAdapter({ bridge: ext.bridge, custodianAccountId: ACCOUNT });
    try {
      const view = { browserSessionId: 'sess-auth', viewId: 'view-1' };
      const opened = await adapter.dispatchCommand({
        ...view, kind: 'openView', commandId: 'open-1', platform: 'web', focus: false,
        target: { kind: 'externalUrl', targetId: 'target-1', url: 'https://example.test/login' },
      }, browserCommandScope({ defaultSessionId: 'sess-auth', authenticatedLocalRootCustody: {
        accountId: ACCOUNT, machineId: 'm', installationId: 'i', serverIdentityId: 'h' } }));
      expect(opened).toMatchObject({ status: 'dispatched' });
      const automation = createControlAdapterAutomationTransport({ adapter, contextCapture: adapter.contextCapture });
      const points = [{ x: 23, y: 54 }, { x: 81, y: 30 }];
      const pointerCalls: string[] = [];
      ext.mock.chrome.debugger.sendCommand.mockImplementation(async (...[, method, params]: unknown[]) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-frame' } } };
        if (method === 'Page.createIsolatedWorld') {
          ext.mock.emitDebuggerEvent(10, 'Runtime.executionContextCreated', {
            context: { id: 71, uniqueId: 'pointer-world-71', name: 'happier-agent-pointer' },
          });
          return { executionContextId: 71 };
        }
        if (method === 'Runtime.callFunctionOn') return { result: { value: true } };
        if (method === 'Runtime.evaluate') {
          const { expression, uniqueContextId, returnByValue } = params as { expression: string; uniqueContextId?: string; returnByValue?: boolean };
          if (!uniqueContextId) return returnByValue === false
            ? { result: { objectId: 'type-target' } } : { result: { value: points.shift() } };
          if (expression.includes('renderHappierAgentPointerInPage')) {
            pointerCalls.push(expression);
            if (overlayFails) return { exceptionDetails: { text: 'page-controlled diagnostic text' } };
          }
        }
        return {};
      });
      const type = (selector: string) => {
        const navigationGeneration = automation.getNavigationGeneration?.(view);
        if (navigationGeneration == null) throw new Error('Opened tab has no navigation generation');
        return automation.dispatchInputCommand!({
          ...view, actionKind: 'type', navigationGeneration, payload: { selector, text: 'hello' }, requester: ext.requester,
        });
      };
      await expect(type('#name')).resolves.toEqual({ ok: true });
      if (overlayFails) {
        expect(log.mock.calls).toContainEqual(['[browser-extension] Agent pointer overlay skipped']);
        expect(JSON.stringify(log.mock.calls)).not.toContain('page-controlled diagnostic text');
      }
      expect(pointerCalls).toEqual([expect.stringMatching(/\(23, 54, false\)$/)]);
      await ext.mock.sendPopupMessage({ kind: 'popup_set_agent_pointer', visible: false });
      await expect(type('#city')).resolves.toEqual({ ok: true });
      expect(pointerCalls).toHaveLength(1);
      const inputCalls = (ext.mock.chrome.debugger.sendCommand.mock.calls as unknown[][])
        .filter(([, method]) => String(method).startsWith('Input.'));
      expect(inputCalls.map(([, method, params]) => [method, params])).toEqual([
        ['Input.insertText', { text: 'hello' }],
        ['Input.insertText', { text: 'hello' }],
      ]);
    } finally { log.mockRestore(); adapter.dispose?.(); ext.dispose(); }
  });

  it('hides the agent pointer when the person turns it off, and keeps that on this device', async () => {
    const ext = await connectExtension();
    const evaluated = () => ext.mock.chrome.debugger.sendCommand.mock.calls.filter(call => call[1] === 'Runtime.evaluate')
      .map(call => (call as unknown as [unknown, string, { expression: string }])[2].expression);
    try {
      const handle = await ext.open();
      const move = { method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 10, y: 20 }, requester: ext.requester };
      await ext.bridge.dispatchPageCommand({ ...handle, ...move });
      expect(evaluated()).toHaveLength(1);
      await expect(ext.mock.sendPopupMessage({ kind: 'popup_set_agent_pointer', visible: false })).resolves.toMatchObject({ ok: true });
      // Turning it off takes the pointer out of the page at once.
      expect(evaluated().at(-1)).toContain('removeHappierAgentPointerInPage');
      const before = evaluated().length;
      await ext.bridge.dispatchPageCommand({ ...handle, ...move });
      expect(evaluated()).toHaveLength(before);
      expect((await ext.popup()).agentPointerVisible).toBe(false);

      const { createExtensionController } = await import('../../../../../browser-extension/background.js');
      const restarted = createExtensionController(ext.mock.chrome);
      await restarted.init();
      await restarted.handleNativeMessage({ kind: 'cdp_command', requestId: 'r', targetId: 'tab-10', method: move.method, params: move.params });
      expect(evaluated()).toHaveLength(before);
    } finally { ext.dispose(); }
  });

  it('keeps showing the agent pointer when turning it off could not be saved', async () => {
    const ext = await connectExtension();
    try {
      vi.spyOn(ext.mock.chrome.storage.local, 'set').mockRejectedValueOnce(new Error('disk full'));
      await expect(ext.mock.sendPopupMessage({ kind: 'popup_set_agent_pointer', visible: false })).resolves.toMatchObject({ ok: false });
      expect((await ext.popup()).agentPointerVisible).toBe(true);
    } finally { ext.dispose(); }
  });
});

describe('agent pointer in the page', () => {
  async function draw(reducedMotion: boolean) {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    await controller.handleNativeMessage({ kind: 'open_tab', requestId: 'o', url: 'https://example.test', sessionLabel: 'Auth' });
    const expressions: Array<{ expression: string; uniqueContextId?: string }> = [];
    let nextContextId = 71;
    mock.chrome.debugger.sendCommand.mockImplementation(async (...args: unknown[]) => {
      if (args[1] === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-frame' } } };
      if (args[1] === 'Page.createIsolatedWorld') {
        const id = nextContextId++;
        mock.emitDebuggerEvent(10, 'Runtime.executionContextCreated', {
          context: { id, uniqueId: `pointer-world-${id}`, name: 'happier-agent-pointer' },
        });
        return { executionContextId: id };
      }
      if (args[1] === 'Runtime.evaluate') expressions.push(args[2] as { expression: string; uniqueContextId?: string });
      return { result: { value: { ok: true } } };
    });
    await controller.handleNativeMessage({ kind: 'cdp_command', requestId: 'c', targetId: 'tab-10',
      method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: 40, y: 50 } });
    type Node = { className: string; children: Node[]; listeners: Record<string, () => void>; removed: boolean } & Record<string, unknown>;
    const nodes: Node[] = [];
    const element = (): Node => {
      const node: Node = { className: '', children: [], listeners: {}, removed: false, style: {}, textContent: '',
        setAttribute() {}, append(...kids: Node[]) { node.children.push(...kids); }, appendChild(kid: Node) { node.children.push(kid); return kid; },
        addEventListener(type: string, fn: () => void) { node.listeners[type] = fn; }, remove() { node.removed = true; },
        attachShadow: () => element(), getAnimations: () => [] };
      nodes.push(node);
      return node;
    };
    const button = { closest: () => button, getAttribute: () => null, innerText: '  Sign\n in ', tagName: 'BUTTON' };
    const window: Record<string, unknown> = {};
    const sandbox = { window, CSSStyleSheet: class { replaceSync() {} }, requestAnimationFrame: (fn: () => void) => fn(),
      matchMedia: () => ({ matches: reducedMotion }), document: { querySelector: () => null, createElement: element,
        createElementNS: element, documentElement: element(), elementFromPoint: () => button } };
    window.matchMedia = sandbox.matchMedia;
    const pageWindow: Record<string, unknown> = { matchMedia: sandbox.matchMedia };
    const evaluate = (params: { expression: string; uniqueContextId?: string }) => vm.runInNewContext(params.expression,
      params.uniqueContextId === 'pointer-world-71' ? sandbox : { ...sandbox, window: pageWindow });
    const result = JSON.parse(JSON.stringify(evaluate(expressions[0]!))) as unknown;
    return { nodes, result, window, pageWindow, expressions, mock, controller, evaluate };
  }

  it('keeps pointer internals out of the page world and reuses only the current document world', async () => {
    const drawn = await draw(false);
    try {
      expect(drawn.result).toEqual({ ok: true, target: 'Sign in' });
      expect(drawn.pageWindow).not.toHaveProperty('__happierAgentPointerState');
      expect(drawn.window).toHaveProperty('__happierAgentPointerState');
      const move = { kind: 'cdp_command', requestId: 'move', targetId: 'tab-10',
        method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 80, y: 90 } };
      await drawn.controller.handleNativeMessage(move);
      expect(drawn.expressions.map(expression => expression.uniqueContextId)).toEqual(['pointer-world-71', 'pointer-world-71']);
      expect(drawn.mock.chrome.debugger.sendCommand.mock.calls.filter(call => call[1] === 'Page.createIsolatedWorld')).toHaveLength(1);
      // Chrome destroys this document's execution contexts on navigation. A later move must use the successor.
      drawn.mock.emitDebuggerEvent(10, 'Runtime.executionContextsCleared', {});
      await drawn.controller.handleNativeMessage(move);
      expect(drawn.expressions.at(-1)?.uniqueContextId).toBe('pointer-world-72');
      // Hiding must address that successor world too.
      await drawn.mock.sendPopupMessage({ kind: 'popup_set_agent_pointer', visible: false });
      expect(drawn.expressions.at(-1)?.uniqueContextId).toBe('pointer-world-72');
      expect(drawn.mock.chrome.scripting.executeScript).not.toHaveBeenCalled();
    } finally { drawn.controller.disconnect(); }
  });

  it('clears the pointer from the surviving document after a fragment change and group exit', async () => {
    const drawn = await draw(false);
    try {
      const tabId = 10;
      expect(drawn.window).toHaveProperty('__happierAgentPointerState');
      const tab = drawn.mock.tabs.get(tabId)!;
      tab.url = 'https://example.test/#details';
      drawn.mock.emitTabUpdated(tabId, { url: tab.url });
      tab.groupId = -1;
      drawn.mock.emitTabUpdated(tabId, { groupId: -1 });

      await vi.waitFor(() => expect(drawn.mock.chrome.debugger.detach).toHaveBeenCalledWith({ tabId }));
      expect(drawn.mock.postedNativeMessages).toContainEqual(expect.objectContaining({
        kind: 'tab_lifecycle', event: 'detached', reason: 'group_exit',
      }));
      expect(drawn.mock.tabs.has(tabId)).toBe(true);
      const cleanup = drawn.expressions.find(({ expression }) => expression.includes('removeHappierAgentPointerInPage'));
      expect(cleanup?.uniqueContextId, 'group exit clears the pointer in the same live document').toBe('pointer-world-71');
      drawn.evaluate(cleanup!);
      expect(drawn.window).not.toHaveProperty('__happierAgentPointerState');
    } finally { drawn.controller.disconnect(); }
  });

  it('ripples once per click, draws no ripple under reduced motion, and names what was clicked either way', async () => {
    const full = await draw(false);
    expect(full.nodes.filter(node => node.className === 'ripple')).toHaveLength(1);
    expect(full.result).toEqual({ ok: true, target: 'Sign in' });
    const reduced = await draw(true);
    expect(reduced.nodes.filter(node => node.className === 'ripple')).toHaveLength(0);
    expect(reduced.result).toEqual({ ok: true, target: 'Sign in' });
  });

  it('still dispatches input when Chrome cannot supply an isolated world, without evaluating in the page world', async () => {
    const drawn = await draw(false);
    try {
      drawn.mock.emitDebuggerEvent(10, 'Runtime.executionContextsCleared', {});
      const original = drawn.mock.chrome.debugger.sendCommand.getMockImplementation()!;
      drawn.mock.chrome.debugger.sendCommand.mockImplementation(async (...args: unknown[]) => {
        if (args[1] === 'Page.createIsolatedWorld') return {};
        return original(...args as Parameters<typeof original>);
      });
      drawn.mock.chrome.debugger.sendCommand.mockClear();
      await drawn.controller.handleNativeMessage({ kind: 'cdp_command', requestId: 'without-world', targetId: 'tab-10',
        method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 80, y: 90 } });
      expect(drawn.mock.chrome.debugger.sendCommand.mock.calls.some(call => call[1] === 'Input.dispatchMouseEvent')).toBe(true);
      expect(drawn.mock.chrome.debugger.sendCommand.mock.calls.some(call => call[1] === 'Runtime.evaluate')).toBe(false);
      expect(drawn.mock.postedNativeMessages).toContainEqual(expect.objectContaining({ requestId: 'without-world', ok: true }));
    } finally { drawn.controller.disconnect(); }
  });
});
