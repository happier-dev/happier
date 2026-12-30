import { describe, expect, it } from 'vitest';

import { createBrowserDaemonControlBroker } from '../control/broker';
import { createBrowserSidecarCdpControlAdapter } from '../sidecar/controlAdapter';
import { createExtensionCdpControlTransport } from './extensionCdpControlTransport';
import { createExtensionBridgeControlAdapter } from './extensionBridgeBrokerAdapter';

const alice = { requester: { actorAccountId: 'acct-alice', custodianAccountId: 'acct-alice' } };
const bob = { requester: { actorAccountId: 'acct-bob', custodianAccountId: 'acct-alice' } };
const view = { browserSessionId: 'sess-1', viewId: 'view-1' };
const openCommand = {
  kind: 'openView' as const, commandId: 'open-1', ...view, platform: 'desktop' as const, focus: true,
  engineOverride: 'userBrowser' as const,
  target: { kind: 'externalUrl' as const, targetId: 'page', url: 'https://example.test/login' },
};

/** The real bridge, adapter and broker; only the extension's side of the port is played here. */
async function openTab(openView = true) {
  const bridge = createExtensionCdpControlTransport({ custodianAccountId: 'acct-alice' });
  let tabs = 0;
  const closed: unknown[] = [];
  let streams = 0;
  const connect = () => bridge.attachBridgeWriter((frame) => {
    if (frame.kind === 'open_tab') bridge.handleIncomingBridgeMessage({ kind: 'bridge_reply', requestId: frame.requestId, ok: true,
      result: { targetId: `tab-${++tabs}`, sessionId: `ext-tab-${tabs}`, attachmentId: `attachment-${tabs}`, mine: true } });
    if (frame.kind === 'close_tab') {
      closed.push(frame.targetId);
      bridge.handleIncomingBridgeMessage({ kind: 'bridge_reply', requestId: frame.requestId, ok: true, result: { closed: true } });
    }
    if (frame.kind === 'cdp_command') bridge.handleIncomingBridgeMessage({
      kind: 'bridge_reply', requestId: frame.requestId, ok: true, result: {},
    });
  }, { id: `stream-${++streams}`, close: () => {} });
  const announce = (attachedTabs: readonly unknown[]) =>
    bridge.handleIncomingBridgeMessage({ kind: 'hello', browser: 'chromium', capabilities: { cdpAutomation: true }, attachedTabs });
  let disconnect = connect();
  announce([]);
  const broker = createBrowserDaemonControlBroker();
  const adapter = createExtensionBridgeControlAdapter({ bridge, custodianAccountId: 'acct-alice', ownsView: broker.ownsView });
  broker.registerAdapter(adapter);
  if (openView) await broker.dispatchCommand(openCommand, alice);
  return {
    bridge, broker, adapter, closed,
    views: (scope: typeof alice | typeof bob = alice) => broker.listViews('sess-1', scope),
    detached: (reason: string) => bridge.handleIncomingBridgeMessage({ kind: 'tab_lifecycle', event: 'detached', targetId: `tab-${tabs}`, reason }),
    disconnect: () => disconnect(),
    announce,
    reconnect: (attachedTabs: readonly unknown[]) => {
      disconnect = connect();
      announce(attachedTabs);
    },
    dispose: () => { adapter.dispose(); bridge.dispose(); },
  };
}

describe('a Chrome tab that ended', () => {
  it.each(['tab_closed', 'user_revoked', 'group_exit', 'debugger_detached'])('keeps its view with the reason %s until it opens again', async (reason) => {
    const tab = await openTab();
    try {
      const known = tab.broker.watchViews({ browserSessionId: 'sess-1', knownViewIds: ['view-1'], scope: alice });
      tab.detached(reason);
      await known;
      expect(tab.views()).toEqual([expect.objectContaining({ ...view, adapterKind: 'userBrowserExtension',
        target: expect.objectContaining({ url: 'https://example.test/login' }),
        events: [expect.objectContaining({ kind: 'adapterUnavailable', reasonCode: reason })] })]);
      expect(tab.broker.ownsView(view)).toBe(false);
      expect(tab.views(bob)).toEqual([]);

      // Reopen in group is the same open again, under the same view.
      await expect(tab.broker.dispatchCommand({ ...openCommand, commandId: 'open-2' }, alice)).resolves.toMatchObject({ status: 'dispatched' });
      expect(tab.views()).toEqual([expect.objectContaining({ ...view, events: [
        expect.objectContaining({ kind: 'viewOpened' }),
        expect.objectContaining({ kind: 'navigationStateChanged', currentUrl: 'https://example.test/login' })] })]);
    } finally { tab.dispose(); }
  });

  it('lets go of its earlier tab when the same view opens another page', async () => {
    const tab = await openTab();
    try {
      const lifecycle: string[] = [];
      tab.adapter.subscribeViewLifecycle((event) => { lifecycle.push(event.type); });
      const next = { ...openCommand, commandId: 'open-2', target: { ...openCommand.target, url: 'https://example.test/next' } };
      await expect(tab.broker.dispatchCommand(next, alice)).resolves.toMatchObject({ status: 'dispatched' });
      expect(tab.closed).toEqual(['tab-1']);
      expect(lifecycle).toEqual(['unbound', 'bound']);
      expect(tab.views()).toMatchObject([{ ...view, target: { url: 'https://example.test/next' } }]);

      await tab.broker.dispatchCommand({ kind: 'closeView', commandId: 'close', ...view }, alice);
      expect(tab.closed).toEqual(['tab-1', 'tab-2']);
    } finally { tab.dispose(); }
  });

  it('waits with its view while Chrome is away and takes it up again when Chrome returns', async () => {
    const tab = await openTab();
    try {
      tab.disconnect();
      expect(tab.views()[0]?.events).toEqual([expect.objectContaining({ kind: 'adapterUnavailable', reasonCode: 'extension_disconnected' })]);
      tab.reconnect([{ targetId: 'tab-1', sessionId: 'ext-tab-1', ...view, url: 'https://example.test/login' }]);
      expect(tab.views()).toEqual([expect.objectContaining({ ...view, events: [
        expect.objectContaining({ kind: 'viewOpened' }),
        expect.objectContaining({ kind: 'navigationStateChanged', currentUrl: 'https://example.test/login' })] })]);

      tab.disconnect();
      tab.reconnect([]);
      expect(tab.views()[0]?.events).toEqual([expect.objectContaining({ kind: 'adapterUnavailable', reasonCode: 'debugger_detached' })]);
    } finally { tab.dispose(); }
  });

  it('leaves the view to the managed browser that took it over, and comes back beside it', async () => {
    const tab = await openTab();
    const managed = new Set<string>();
    tab.broker.registerAdapter({
      adapterKind: 'chromiumSidecar', ownsView: owned => managed.has(owned.viewId),
      listViews: () => [...managed].map(viewId => ({ browserSessionId: 'sess-1', viewId, sourceId: `managed:${viewId}`,
        target: openCommand.target, platform: 'desktop' as const, adapterKind: 'chromiumSidecar' as const, events: [] })),
      supportsOpenView: command => command.engineOverride === 'managed',
      dispatchCommand: command => {
        managed.add('viewId' in command ? command.viewId : '');
        return { v: 1, commandId: command.commandId, status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] };
      },
    });
    try {
      tab.disconnect();
      await tab.broker.dispatchCommand({ ...openCommand, commandId: 'fallback', engineOverride: 'managed' }, alice);
      expect(tab.views().map(listed => [listed.viewId, listed.adapterKind])).toEqual([['view-1', 'chromiumSidecar']]);

      tab.reconnect([{ targetId: 'tab-1', sessionId: 'ext-tab-1', attachmentId: 'attachment-1', ...view, url: 'https://example.test/login' }]);
      expect(tab.views().map(listed => [listed.viewId, listed.adapterKind])).toEqual([
        ['ext-view-attachment-1', 'userBrowserExtension'], ['view-1', 'chromiumSidecar'],
      ]);
    } finally { tab.dispose(); }
  });

  it('keeps the person’s Chrome tab when a live view moves to the managed browser', async () => {
    const tab = await openTab();
    try {
      tab.adapter.releaseView?.(view);
      const alias = { ...view, viewId: 'ext-view-attachment-1' };
      const replay = [{ targetId: 'tab-1', sessionId: 'ext-tab-1', attachmentId: 'attachment-1', ...view, url: 'https://example.test/login' }];
      expect(tab.broker.ownsView(view)).toBe(false);
      for (let reconnects = 0; reconnects < 2; reconnects++) {
        tab.disconnect();
        tab.reconnect(replay);
        expect(tab.views()).toMatchObject([{ ...alias, events: [{ kind: 'viewOpened' }, { kind: 'navigationStateChanged' }] }]);
      }
      await expect(tab.broker.dispatchCommand({ kind: 'closeView', commandId: 'close-live', ...alias }, alice))
        .resolves.toMatchObject({ status: 'dispatched' });
      expect(tab.closed).toEqual(['tab-1']);
      expect(tab.views()).toEqual([]);
    } finally { tab.dispose(); }
  });

  it.each(['with name', 'without name'])('keeps the same Chrome tab after two managed takeovers (%s)', async mode => {
    const tab = await openTab(false);
    const reported = {
      targetId: 'tab-1', sessionId: 'ext-tab-1', attachmentId: 'attachment-1', browserSessionId: view.browserSessionId,
      url: 'https://example.test/dragged', ...(mode === 'with name' ? { viewId: 'dragged' } : {}),
    };
    let nextManaged = 0;
    const managedCloseTargets: unknown[] = [];
    const managed = createBrowserSidecarCdpControlAdapter({
      browserSessionId: view.browserSessionId, sidecarId: 'managed',
      transport: {
        openPage: async () => ({ targetId: `managed-${++nextManaged}`, sessionId: `cdp-${nextManaged}` }),
        dispatchPageCommand: async () => ({}),
        dispatchBrowserCommand: async ({ method, params }) => {
          if (method === 'Target.closeTarget') managedCloseTargets.push(params?.targetId);
          return { success: true };
        },
      },
    });
    const unregister = tab.broker.registerAdapter(managed);
    try {
      tab.bridge.handleIncomingBridgeMessage({ kind: 'tab_lifecycle', event: 'attached', ...reported });
      const managedViews = [];
      for (let i = 0; i < 2; i++) {
        const chrome = tab.views().find(row => row.adapterKind === 'userBrowserExtension');
        if (!chrome) throw new Error('Expected the still attached Chrome tab');
        managedViews.push(chrome.viewId);
        await expect(tab.broker.dispatchCommand({ ...openCommand, viewId: chrome.viewId,
          commandId: `takeover-${i}`, engineOverride: 'managed' }, alice))
          .resolves.toMatchObject({ status: 'dispatched', adapterKind: 'chromiumSidecar' });
      }
      const chrome = tab.views().filter(row => row.adapterKind === 'userBrowserExtension');
      expect(chrome).toMatchObject([{ target: { url: reported.url } }]);
      const chromeViewId = chrome[0]!.viewId;
      expect(managedViews).not.toContain(chromeViewId);
      tab.disconnect();
      tab.reconnect([reported]);
      expect(tab.views().filter(row => row.adapterKind === 'userBrowserExtension')).toMatchObject([{ viewId: chromeViewId }]);

      await expect(tab.broker.dispatchCommand({ kind: 'closeView', commandId: 'close-chrome', ...view, viewId: chromeViewId }, alice))
        .resolves.toMatchObject({ status: 'dispatched', adapterKind: 'userBrowserExtension' });
      expect(tab.closed).toEqual(['tab-1']);
      expect(managedCloseTargets).toEqual([]);
      for (const [i, viewId] of managedViews.entries()) {
        await expect(tab.broker.dispatchCommand({ kind: 'closeView', commandId: `close-managed-${i}`, ...view, viewId }, alice))
          .resolves.toMatchObject({ status: 'dispatched', adapterKind: 'chromiumSidecar' });
      }
      expect(managedCloseTargets).toEqual(['managed-1', 'managed-2']);
    } finally {
      unregister();
      await managed.dispose();
      tab.dispose();
    }
  });

  it('keeps a dragged-in Chrome tab listed and closable when its view is released', async () => {
    const tab = await openTab(false);
    const dragged = { ...view, viewId: 'ext-view-attachment-1' };
    const alias = { ...view, viewId: 'ext-view-stream-1:tab-1' };
    try {
      tab.bridge.handleIncomingBridgeMessage({
        kind: 'tab_lifecycle', event: 'attached', targetId: 'tab-1', sessionId: 'ext-tab-1',
        attachmentId: 'attachment-1', browserSessionId: view.browserSessionId, url: 'https://example.test/dragged',
      });
      expect(tab.views()).toMatchObject([dragged]);
      tab.adapter.releaseView?.(dragged);
      expect(tab.views()).toMatchObject([alias]);
      await expect(tab.broker.dispatchCommand({ kind: 'closeView', commandId: 'close-dragged', ...alias }, alice))
        .resolves.toMatchObject({ status: 'dispatched' });
      expect(tab.closed).toEqual(['tab-1']);
      expect(tab.views()).toEqual([]);
    } finally { tab.dispose(); }
  });

  it.each([
    { delivery: 'Hand back', dismissPausedView: false },
    { delivery: 'reconnect with a paused view', dismissPausedView: false },
    { delivery: 'reconnect after dismissing the paused view', dismissPausedView: true },
  ])('keeps the managed page and the dragged-in tab separately closable after $delivery', async ({ delivery, dismissPausedView }) => {
    const tab = await openTab(false);
    const dragged = { ...view, viewId: 'ext-view-attachment-1' };
    const reported = {
      ...dragged, targetId: 'tab-1', sessionId: 'ext-tab-1', attachmentId: 'attachment-1',
      url: 'https://example.test/dragged', mine: false,
    };
    const publishAttached = () => tab.bridge.handleIncomingBridgeMessage({ kind: 'tab_lifecycle', event: 'attached', ...reported });
    const detached = () => tab.bridge.handleIncomingBridgeMessage({
      kind: 'tab_lifecycle', event: 'detached', targetId: reported.targetId, sessionId: reported.sessionId, reason: 'user_revoked',
    });
    const managedCloseTargets: unknown[] = [];
    const managed = createBrowserSidecarCdpControlAdapter({
      browserSessionId: dragged.browserSessionId, sidecarId: 'managed',
      transport: {
        openPage: async () => ({ targetId: 'managed-page', sessionId: 'managed-cdp' }),
        dispatchPageCommand: async () => ({}),
        dispatchBrowserCommand: async ({ method, params }) => {
          if (method === 'Target.closeTarget') managedCloseTargets.push(params?.targetId);
          return { success: true };
        },
      },
    });
    const unregister = tab.broker.registerAdapter(managed);
    try {
      publishAttached();
      expect(tab.views().map(({ viewId, adapterKind }) => [viewId, adapterKind])).toEqual([[dragged.viewId, 'userBrowserExtension']]);
      await expect(tab.broker.dispatchCommand({ ...openCommand, ...dragged, engineOverride: 'managed' }, alice))
        .resolves.toMatchObject({ status: 'dispatched', adapterKind: 'chromiumSidecar' });
      expect(tab.views().map(({ viewId, adapterKind }) => [viewId, adapterKind])).toEqual([
        ['ext-view-stream-1:tab-1', 'userBrowserExtension'], [dragged.viewId, 'chromiumSidecar'],
      ]);
      detached();

      const paused = { ...view, viewId: 'ext-view-stream-1:tab-1' };
      if (dismissPausedView) {
        await expect(tab.broker.dispatchCommand({ kind: 'closeView', commandId: 'dismiss-paused', ...paused }, alice))
          .resolves.toMatchObject({ status: 'dispatched', adapterKind: 'userBrowserExtension' });
        expect(tab.closed).toEqual([]);
      }
      const chrome = dismissPausedView ? { ...view, viewId: 'ext-view-stream-2:tab-1' } : paused;
      const both = [[chrome.viewId, 'userBrowserExtension'], [dragged.viewId, 'chromiumSidecar']];
      if (delivery === 'Hand back') {
        publishAttached();
        expect.soft(tab.views().map(({ viewId, adapterKind }) => [viewId, adapterKind])).toEqual(both);
      }
      tab.disconnect();
      tab.reconnect([reported]);
      expect.soft(tab.views().map(({ viewId, adapterKind }) => [viewId, adapterKind])).toEqual(both);

      await expect.soft(tab.broker.dispatchCommand({ kind: 'closeView', commandId: 'close-managed', ...dragged }, alice))
        .resolves.toMatchObject({ status: 'dispatched', adapterKind: 'chromiumSidecar' });
      expect.soft(managedCloseTargets).toEqual(['managed-page']);
      expect.soft(tab.closed).toEqual([]);

      // The managed page leaves a terminal row, so check live ownership after closing it.
      expect.soft(tab.broker.ownsView(dragged)).toBe(false);
      tab.disconnect();
      tab.reconnect([reported]);
      tab.announce([reported]);
      const liveRows = () => tab.views().filter(tab.broker.ownsView).map(({ viewId, adapterKind }) => [viewId, adapterKind]);
      expect.soft(liveRows()).toEqual([[chrome.viewId, 'userBrowserExtension']]);
      await expect.soft(tab.broker.dispatchCommand({ kind: 'closeView', commandId: 'close-chrome', ...chrome }, alice))
        .resolves.toMatchObject({ status: 'dispatched', adapterKind: 'userBrowserExtension' });
      expect.soft(tab.closed).toEqual(['tab-1']);
      expect.soft(liveRows()).toEqual([]);
    } finally {
      unregister();
      await managed.dispose();
      await tab.dispose();
    }
  });

  it.each([['live', false], ['ended', true]])('closes a %s view with the receipt that closes its tab in Happier', async (_name, ended) => {
    const tab = await openTab();
    try {
      if (ended) tab.detached('tab_closed');
      await expect(tab.broker.dispatchCommand({ kind: 'closeView', commandId: 'close-1', ...view }, alice)).resolves.toMatchObject({
        status: 'dispatched', events: [expect.objectContaining({ kind: 'viewClosed', ...view })],
      });
      expect(tab.views()).toEqual([]);
    } finally { tab.dispose(); }
  });
});
