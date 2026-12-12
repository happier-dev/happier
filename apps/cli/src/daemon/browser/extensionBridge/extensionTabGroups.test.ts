import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

import { createMockChrome } from './extension.testkit';
import { createExtensionBridgeActionHandler } from './extensionBridgeActionHandler';
import { createExtensionCdpControlTransport } from './extensionCdpControlTransport';

const ACCOUNT = 'browser-owner';
type Group = Readonly<{
  groupId: number; key: string; title: string; sessionLabel: string; sessionId?: string; tabCount: number; color?: string;
  pausedTabCount?: number; skippedTabs?: readonly Readonly<{ tabId: number; title: string; reason: string }>[];
  lastStep?: Readonly<{ kind: string; target?: string; at: number }>;
}>;

/** The real extension controller, popup model, daemon bridge and status Action over a stubbed `chrome`. */
async function connectExtension() {
  const mock = createMockChrome();
  const bridge = createExtensionCdpControlTransport({ custodianAccountId: ACCOUNT });
  const actions = createExtensionBridgeActionHandler({ bridge, custodianAccountId: ACCOUNT });
  const { createExtensionController } = await import('../../../../../browser-extension/background.js');
  const { derivePopupViewModel } = await import('../../../../../browser-extension/popup.js');
  const controller = createExtensionController(mock.chrome);
  const send = mock.nativePort.postMessage.getMockImplementation()!;
  mock.nativePort.postMessage.mockImplementation(message => { bridge.handleIncomingBridgeMessage(message); send(message); });
  await controller.init();
  const detachWriter = bridge.attachBridgeWriter(mock.emitNativeMessage);
  await mock.sendPopupMessage({ kind: 'popup_connect' });
  mock.emitNativeMessage({ kind: 'bridge_ready', machineLabel: 'MacBook Pro' });
  const requester = { actorAccountId: ACCOUNT };
  return {
    mock, bridge, controller, requester,
    popup: async (now?: number) => derivePopupViewModel(
      await mock.sendPopupMessage({ kind: 'popup_status' }), { destination: 'active_session', now }),
    daemonGroups: async () => ((await actions.execute('browser.bridge.status', {}, {
      authenticatedLocalRootCustody: { accountId: ACCOUNT, machineId: 'm', installationId: 'i', serverIdentityId: 'h' },
    })) as { groups?: readonly Group[] }).groups,
    open: (url = 'https://example.test/login', label = 'Auth refactor', sessionId = 'sess-auth') => bridge.openPage({
      url, focus: false, browserSessionId: `surface-${sessionId}`, viewId: 'view-1', sessionLabel: label,
      sessionBrowserPolicy: { sessionId }, requester,
    }),
    dragIn: async (tabId: number, groupId: number) => {
      mock.tabs.get(tabId)!.groupId = groupId;
      mock.emitTabUpdated(tabId, { groupId });
      await vi.waitFor(async () => expect((await mock.sendPopupMessage({ kind: 'popup_status' }) as { groups: readonly Group[] })
        .groups[0]?.tabCount).toBe(2));
    },
    dispose: () => { controller.disconnect(); detachWriter(); actions.dispose?.(); bridge.dispose(); },
  };
}

describe('browser extension tab groups', () => {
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

  it('catches up with a colour Chrome never announced, when the popup opens and at the agent’s next step', async () => {
    const ext = await connectExtension();
    try {
      const handle = await ext.open();
      const groupId = [...ext.mock.tabs.values()][0]!.groupId;
      const recolorSilently = (color: string) => ext.mock.groups.set(groupId, { ...ext.mock.groups.get(groupId)!, color });
      recolorSilently('orange');
      const close = ext.mock.openPopup(() => {});
      await vi.waitFor(async () => expect((await ext.daemonGroups())?.[0]?.color).toBe('orange'));
      close();
      recolorSilently('pink');
      await ext.bridge.dispatchPageCommand({ ...handle, method: 'Input.dispatchMouseEvent',
        params: { type: 'mousePressed', x: 10, y: 20 }, requester: ext.requester });
      await vi.waitFor(async () => expect((await ext.daemonGroups())?.[0]?.color).toBe('pink'));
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

  it('names the agent’s current step and turns quiet once it stops acting', async () => {
    const ext = await connectExtension();
    try {
      const handle = await ext.open();
      ext.mock.chrome.debugger.sendCommand.mockImplementation(async (_target, method) =>
        method === 'Runtime.evaluate' ? { result: { type: 'object', value: { ok: true, target: 'Sign in' } } } : {});
      const press = { method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: 10, y: 20 } };
      await ext.bridge.dispatchPageCommand({ ...handle, ...press, requester: ext.requester });
      const step = (await ext.daemonGroups())![0]!.lastStep!;
      expect(step).toMatchObject({ kind: 'click', target: 'Sign in' });
      expect((await ext.popup(step.at)).groups[0]).toMatchObject({ status: 'working', activity: 'clicking “Sign in”' });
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
      await expect(ext.mock.sendPopupMessage({ kind: 'popup_handback', groupKey: 'surface-sess-auth' })).resolves.toEqual({ ok: true });
      expect([...ext.controller.getAttachedTabs().keys()]).toEqual(tabs);
      expect((await ext.popup()).notices).toEqual([]);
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
});

describe('agent pointer in the page', () => {
  async function draw(reducedMotion: boolean) {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    await controller.handleNativeMessage({ kind: 'open_tab', requestId: 'o', url: 'https://example.test', sessionLabel: 'Auth' });
    const expressions: string[] = [];
    mock.chrome.debugger.sendCommand.mockImplementation(async (...args: unknown[]) => {
      if (args[1] === 'Runtime.evaluate') expressions.push((args[2] as { expression: string }).expression);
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
    const result = JSON.parse(JSON.stringify(vm.runInNewContext(expressions[0]!, sandbox))) as unknown;
    return { nodes, result, window };
  }

  it('ripples once per click, draws no ripple under reduced motion, and names what was clicked either way', async () => {
    const full = await draw(false);
    expect(full.nodes.filter(node => node.className === 'ripple')).toHaveLength(1);
    expect(full.result).toEqual({ ok: true, target: 'Sign in' });
    const reduced = await draw(true);
    expect(reduced.nodes.filter(node => node.className === 'ripple')).toHaveLength(0);
    expect(reduced.result).toEqual({ ok: true, target: 'Sign in' });
  });

  it('takes itself out of the page once it rests, because Cancel leaves nobody able to remove it', async () => {
    const { nodes, window } = await draw(true);
    const pointer = nodes.find(node => node.className === 'pointer')!;
    pointer.listeners.animationend!();
    expect(nodes.filter(node => node.removed)).toHaveLength(1);
    expect(window).not.toHaveProperty('__happierAgentPointerState');
  });
});
