import { vi } from 'vitest';

type MockTab = { id: number; url: string; title: string; groupId: number; windowId: number; openerTabId?: number };

export function createMockChrome() {
  const storageSession = new Map<string, unknown>();
  const alarmListeners: Array<(alarm: { name: string }) => void> = [];
  const storageLocal = new Map<string, unknown>();
  const tabs = new Map<number, MockTab>();
  const groups = new Map<number, { id: number; title: string; color: string }>();
  const alarms = new Map<string, { periodInMinutes?: number; delayInMinutes?: number }>();
  let nextTabId = 10;
  let nextGroupId = 100;

  const groupUpdatedListeners: Array<(group: { id: number; title: string; color: string }) => void> = [];
  const connectListeners: Array<(port: unknown) => void> = [];
  const debuggerDetachListeners: Array<(source: { tabId?: number }, reason: string) => void> = [];
  const debuggerEventListeners: Array<(source: { tabId?: number }, method: string, params?: unknown) => void> = [];
  const tabCreatedListeners: Array<(tab: MockTab) => void> = [];
  const tabUpdatedListeners: Array<(tabId: number, changeInfo: Record<string, unknown>, tab: Record<string, unknown>) => void> = [];
  const tabRemovedListeners: Array<(tabId: number) => void> = [];
  const nativePortMessageListeners: Array<(msg: unknown) => void> = [];
  const nativePortDisconnectListeners: Array<() => void> = [];
  const postedNativeMessages: unknown[] = [];

  function emitTabCreated(tab: MockTab): void {
    tabs.set(tab.id, tab);
    tabCreatedListeners.forEach(fn => fn(tab));
  }

  const nativePort = {
    postMessage: vi.fn((msg: unknown) => {
      postedNativeMessages.push(msg);
      if (
        msg &&
        typeof msg === 'object' &&
        (msg as Record<string, unknown>).kind === 'capture_submit' &&
        typeof (msg as Record<string, unknown>).requestId === 'string'
      ) {
        const requestId = (msg as Record<string, unknown>).requestId as string;
        queueMicrotask(() => {
          for (const listener of [...nativePortMessageListeners]) {
            listener({ kind: 'capture_ack', requestId, ok: true });
          }
        });
      }
      if (
        msg &&
        typeof msg === 'object' &&
        (msg as Record<string, unknown>).kind === 'drag_in_authorize' &&
        typeof (msg as Record<string, unknown>).requestId === 'string'
      ) {
        const requestId = (msg as Record<string, unknown>).requestId as string;
        queueMicrotask(() => {
          for (const listener of [...nativePortMessageListeners]) {
            listener({ kind: 'drag_in_ack', requestId, allowed: true, policy: 'allow' });
          }
        });
      }
    }),
    disconnect: vi.fn(),
    onMessage: {
      addListener: (fn: (msg: unknown) => void) => nativePortMessageListeners.push(fn),
    },
    onDisconnect: {
      addListener: (fn: () => void) => nativePortDisconnectListeners.push(fn),
    },
  };

  // The toolbar button's badge, as Chrome would draw it: an empty text draws nothing.
  const badge = { text: '', color: '' };

  const chrome = {
    action: {
      setBadgeText: vi.fn(async ({ text }: { text: string }) => { badge.text = text; }),
      setBadgeBackgroundColor: vi.fn(async ({ color }: { color: string }) => { badge.color = color; }),
    },
    runtime: {
      getManifest: () => ({ version: '0.1.0' }),
      connectNative: vi.fn((_name: string) => nativePort),
      onMessage: { addListener: vi.fn() },
      onStartup: { addListener: vi.fn() },
      onConnect: { addListener: (fn: (port: unknown) => void) => connectListeners.push(fn) },
      lastError: null as null | { message: string },
    },
    tabs: {
      create: vi.fn(async ({ url }: { url: string; active?: boolean }) => {
        const id = nextTabId++;
        const tab = { id, url, title: 'New Tab', groupId: -1, windowId: 1 };
        emitTabCreated(tab);
        return tab;
      }),
      get: vi.fn(async (tabId: number) => {
        const tab = tabs.get(tabId);
        if (!tab) throw new Error(`Tab ${tabId} not found`);
        return tab;
      }),
      group: vi.fn(async ({ tabIds, groupId }: { tabIds: number | number[]; groupId?: number }) => {
        const gid = groupId ?? nextGroupId++;
        if (!groups.has(gid)) {
          groups.set(gid, { id: gid, title: '', color: 'blue' });
        }
        const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
        for (const id of ids) {
          const t = tabs.get(id);
          if (t) t.groupId = gid;
        }
        return gid;
      }),
      ungroup: vi.fn(async (tabIds: number | number[]) => {
        const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
        for (const id of ids) {
          const t = tabs.get(id);
          if (t) t.groupId = -1;
        }
      }),
      remove: vi.fn(async (tabId: number) => {
        tabs.delete(tabId);
      }),
      query: vi.fn(async (query: { groupId?: number } = {}) => [...tabs.values()]
        .filter(tab => query.groupId === undefined || tab.groupId === query.groupId)),
      onCreated: {
        addListener: (fn: (tab: MockTab) => void) => tabCreatedListeners.push(fn),
      },
      onUpdated: {
        addListener: (fn: (tabId: number, changeInfo: Record<string, unknown>, tab: Record<string, unknown>) => void) =>
          tabUpdatedListeners.push(fn),
      },
      onRemoved: {
        addListener: (fn: (tabId: number) => void) => tabRemovedListeners.push(fn),
      },
    },
    tabGroups: {
      update: vi.fn(async (groupId: number, props: { title?: string; color?: string }) => {
        const g = groups.get(groupId) ?? { id: groupId, title: '', color: 'blue' };
        if (props.title !== undefined) g.title = props.title;
        if (props.color !== undefined) g.color = props.color;
        groups.set(groupId, g);
        return g;
      }),
      get: vi.fn(async (groupId: number) => {
        const g = groups.get(groupId);
        if (!g) throw new Error(`Group ${groupId} not found`);
        return g;
      }),
      onUpdated: {
        addListener: (fn: (group: { id: number; title: string; color: string }) => void) => groupUpdatedListeners.push(fn),
      },
    },
    debugger: {
      attach: vi.fn(async (_target: { tabId: number }, _requiredVersion: string) => {}),
      detach: vi.fn(async (_target: { tabId: number }) => {}),
      sendCommand: vi.fn(async (_target: { tabId: number }, method: string, _params?: Record<string, unknown>): Promise<Record<string, unknown>> => {
        if (method === 'Emulation.setFocusEmulationEnabled') return {};
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-frame' } } };
        if (method === 'Page.createIsolatedWorld') {
          debuggerEventListeners.forEach(fn => fn(_target, 'Runtime.executionContextCreated', {
            context: { id: 71, uniqueId: 'pointer-world-71', name: 'happier-agent-pointer' },
          }));
          return { executionContextId: 71 };
        }
        if (method === 'Runtime.evaluate') return { result: { type: 'string', value: 'ok' } };
        return {};
      }),
      onDetach: {
        addListener: (fn: (source: { tabId?: number }, reason: string) => void) =>
          debuggerDetachListeners.push(fn),
        removeListener: (fn: (source: { tabId?: number }, reason: string) => void) => {
          const index = debuggerDetachListeners.indexOf(fn);
          if (index >= 0) debuggerDetachListeners.splice(index, 1);
        },
      },
      onEvent: {
        addListener: (fn: (source: { tabId?: number }, method: string, params?: unknown) => void) =>
          debuggerEventListeners.push(fn),
      },
    },
    alarms: {
      create: vi.fn((name: string, info: { periodInMinutes?: number; delayInMinutes?: number }) => {
        alarms.set(name, info);
      }),
      clear: vi.fn(async (name: string) => alarms.delete(name)),
      onAlarm: { addListener: (fn: (alarm: { name: string }) => void) => alarmListeners.push(fn) },
    },
    storage: {
      session: {
        get: vi.fn(async (key: string | null) => key === null ? Object.fromEntries(storageSession) : { [key]: storageSession.get(key) }),
        remove: vi.fn(async (key: string) => { storageSession.delete(key); }),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(obj)) storageSession.set(k, v);
        }),
      },
      local: {
        get: vi.fn(async (key: string) => ({ [key]: storageLocal.get(key) })),
        set: vi.fn(async (obj: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(obj)) storageLocal.set(k, v);
        }),
      },
    },
    scripting: {
      executeScript: vi.fn(async (): Promise<Array<{ result: Record<string, unknown> }>> => [{ result: { ok: true } }]),
    },
  };

  return {
    chrome,
    /** What the toolbar button shows now: no dot, or the dot's colour. */
    toolbarDot: () => (badge.text ? badge.color : null),
    nativePort,
    tabs,
    groups,
    alarms,
    postedNativeMessages,
    sendPopupMessage: (msg: unknown) =>
      new Promise<unknown>((resolve) => {
        const [listener] = chrome.runtime.onMessage.addListener.mock.calls[0] ?? [];
        if (typeof listener !== 'function') throw new Error('Extension runtime listener was not registered');
        if (!listener(msg, {}, resolve)) resolve(undefined);
      }),
    emitNativeMessage: (msg: unknown) => nativePortMessageListeners.forEach((fn) => fn(msg)),
    /** Chrome fires a one-shot alarm and forgets it. */
    fireAlarm: (name: string) => {
      const alarm = alarms.get(name);
      if (!alarm) throw new Error(`No alarm ${name}`);
      if (!alarm.periodInMinutes) alarms.delete(name);
      alarmListeners.forEach((fn) => fn({ name }));
    },
    emitNativeDisconnect: () => nativePortDisconnectListeners.forEach((fn) => fn()),
    emitDebuggerDetach: (tabId: number, reason: string) =>
      debuggerDetachListeners.forEach((fn) => fn({ tabId }, reason)),
    emitDebuggerEvent: (tabId: number, method: string, params?: unknown) =>
      debuggerEventListeners.forEach((fn) => fn({ tabId }, method, params)),
    recolorGroup: (groupId: number, color: string) => {
      const group = { ...groups.get(groupId)!, color };
      groups.set(groupId, group);
      groupUpdatedListeners.forEach((fn) => fn(group));
    },
    /** Opens the toolbar popup's live port; returns the popup's close. */
    openPopup: (onMessage: (message: unknown) => void) => {
      let close = () => {};
      const port = { name: 'happier-popup', postMessage: onMessage,
        onDisconnect: { addListener: (fn: () => void) => { close = fn; } } };
      connectListeners.forEach((fn) => fn(port));
      return () => close();
    },
    /** Chrome stops the idle extension worker: its listeners go, while tabs, session storage and the badge stay. */
    stopWorker: () => {
      for (const listeners of [groupUpdatedListeners, connectListeners, debuggerDetachListeners, debuggerEventListeners,
        tabCreatedListeners, tabUpdatedListeners, tabRemovedListeners, alarmListeners, nativePortMessageListeners, nativePortDisconnectListeners]) listeners.length = 0;
      chrome.runtime.onMessage.addListener.mockClear();
    },
    emitTabCreated,
    emitTabRemoved: (tabId: number) => { tabs.delete(tabId); tabRemovedListeners.forEach((fn) => fn(tabId)); },
    emitTabUpdated: (tabId: number, changeInfo: Record<string, unknown>) => {
      const tab = tabs.get(tabId) ?? { id: tabId, url: 'https://example.com', groupId: -1 };
      tabUpdatedListeners.forEach((fn) => fn(tabId, changeInfo, tab));
    },
  };
}
