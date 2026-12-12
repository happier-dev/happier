import { runActiveTabCapture } from './capture.js';

export const NATIVE_HOST_NAME = 'dev.happier.browser';
export const KEEPALIVE_ALARM_NAME = 'happier-debugger-keepalive';
const STORAGE_SESSION_KEY = 'happierAttachedTabsV1';
const AGENT_POINTER_STORAGE_KEY = 'happierShowAgentPointer';
const CHUNK_THRESHOLD_BYTES = 900 * 1024;
const CHUNK_DATA_CHARS = 600 * 1024;
const MAX_CONSOLE_ERRORS_PER_TAB = 50;
const CDP_COMMAND_INTERRUPTED_BY_DETACH = 'Detached while handling command.';

const BLOCKED_CDP_PREFIXES = ['Browser.', 'Target.', 'SystemInfo.'];
const BLOCKED_CDP_EXACT = new Set([
  'Network.getCookies',
  'Network.getAllCookies',
  'Storage.getCookies',
]);

export function isAllowedNavigationUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.toLowerCase() === 'about:blank') return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isValidCdpMethodShape(method) {
  if (typeof method !== 'string') return false;
  const trimmed = method.trim();
  if (!trimmed || trimmed !== method || /\s/.test(method)) return false;
  const dotIndex = trimmed.indexOf('.');
  if (dotIndex <= 0 || dotIndex === trimmed.length - 1) return false;
  return true;
}

export function isAllowedCdpCommand(method, params) {
  if (!isValidCdpMethodShape(method)) {
    return { allowed: false, code: 'cdp_method_blocked', reason: 'Malformed CDP method.' };
  }
  for (const prefix of BLOCKED_CDP_PREFIXES) {
    if (method.startsWith(prefix)) {
      return { allowed: false, code: 'cdp_method_blocked', reason: `CDP method ${method} is blocked.` };
    }
  }
  if (BLOCKED_CDP_EXACT.has(method)) {
    return { allowed: false, code: 'cdp_method_blocked', reason: `CDP method ${method} is blocked.` };
  }
  if (method === 'Page.navigate') {
    const url = params && typeof params === 'object' ? params.url : undefined;
    if (!isAllowedNavigationUrl(url)) {
      return { allowed: false, code: 'url_scheme_blocked', reason: 'Only http:, https:, and about:blank URLs are allowed.' };
    }
  }
  return { allowed: true };
}

/**
 * In-page closed-ShadowRoot "Happier" agent pointer and click ripple (CSP-safe via adoptedStyleSheets).
 * Executed on demand, only on tabs Happier controls. Returns what a click landed on, so the popup and the
 * app can name the step. The pointer takes itself out of the page once the agent rests: after Chrome's own
 * Cancel the extension has no access left to remove it with.
 */
function renderHappierAgentPointerInPage(x, y, click) {
  try {
    const HOST_ATTR = 'data-happier-agent-pointer';
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let state = window.__happierAgentPointerState;
    if (!state || !document.querySelector(`[${HOST_ATTR}]`)) {
      const host = document.createElement('div');
      host.setAttribute(HOST_ATTR, '1');
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
      const shadow = host.attachShadow({ mode: 'closed' });
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(`
        .pointer {
          position: fixed;
          top: 0;
          left: 0;
          transition: transform 140ms cubic-bezier(0.2, 0, 0, 1);
          animation: rest 240ms cubic-bezier(0.2, 0, 0, 1) 4s forwards;
        }
        .arrow { position: absolute; left: -5px; top: -3px; width: 24px; height: 24px; filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.3)); }
        .arrow path { fill: #1c1c1e; stroke: #fff; stroke-width: 1.5; stroke-linejoin: round; }
        .tag {
          position: absolute;
          left: 15px;
          top: 17px;
          height: 20px;
          padding: 0 8px;
          border-radius: 10px;
          background: #1c1c1e;
          color: #fff;
          font: 600 11px/20px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          white-space: nowrap;
          box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
        }
        .ripple {
          position: fixed;
          width: 28px;
          height: 28px;
          margin: -14px 0 0 -14px;
          border-radius: 50%;
          background: rgba(28, 28, 30, 0.16);
          box-shadow: 0 0 0 1.5px rgba(28, 28, 30, 0.35);
          animation: ripple 420ms cubic-bezier(0.2, 0, 0, 1) forwards;
        }
        @keyframes rest { to { opacity: 0; } }
        @keyframes ripple { from { transform: scale(0.3); } to { transform: scale(1.6); opacity: 0; } }
        @media (prefers-reduced-motion: reduce) {
          .pointer { transition: none; animation-duration: 1ms; }
        }
      `);
      shadow.adoptedStyleSheets = [sheet];
      const pointer = document.createElement('div');
      pointer.className = 'pointer';
      const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      arrow.setAttribute('class', 'arrow');
      arrow.setAttribute('viewBox', '0 0 24 24');
      const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      shape.setAttribute('d', 'M5 3 19 11.2l-6.4 1.6L9.4 19.6 5 3Z');
      arrow.appendChild(shape);
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = 'Happier';
      pointer.append(arrow, tag);
      shadow.appendChild(pointer);
      pointer.addEventListener('animationend', () => {
        host.remove();
        delete window.__happierAgentPointerState;
      });
      (document.documentElement || document.body).appendChild(host);
      state = { host, shadow, pointer };
      window.__happierAgentPointerState = state;
    }

    state.pointer.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
    for (const animation of state.pointer.getAnimations()) {
      if (animation.animationName === 'rest') animation.currentTime = 0;
    }

    if (!click) return { ok: true };
    if (!reducedMotion) {
      const ripple = document.createElement('div');
      ripple.className = 'ripple';
      ripple.style.left = `${Math.round(x)}px`;
      ripple.style.top = `${Math.round(y)}px`;
      ripple.addEventListener('animationend', () => ripple.remove());
      state.shadow.appendChild(ripple);
    }
    const control = document.elementFromPoint(x, y)
      ?.closest('a, button, label, summary, input, select, textarea, [role], [aria-label]');
    // A field is named by its label, never by what it holds.
    const isField = /^(INPUT|SELECT|TEXTAREA)$/.test(control?.tagName ?? '');
    const name = control?.getAttribute('aria-label') || control?.getAttribute('placeholder')
      || (isField ? control.labels?.[0]?.innerText : control?.innerText) || '';
    const target = name.replace(/\s+/g, ' ').trim().slice(0, 80);
    return { ok: true, ...(target ? { target } : {}) };
  } catch (err) {
    return {
      ok: false,
      errorCode: 'overlay_skipped',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function removeHappierAgentPointerInPage() {
  try {
    const state = window.__happierAgentPointerState;
    if (state && state.host) {
      state.host.remove();
    }
    delete window.__happierAgentPointerState;
    const leftover = document.querySelector('[data-happier-agent-pointer]');
    if (leftover) leftover.remove();
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      errorCode: 'overlay_skipped',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function utf8ToBase64(text) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(text, 'utf8').toString('base64');
  }
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUtf8(base64) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(base64, 'base64').toString('utf8');
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export function createExtensionController(chromeApi) {
  // The persisted ownerSessionId is a Browser group key. sessionId belongs to CDP.
  /** @type {Map<number, { tabId: number, targetId: string, sessionId: string, ownerSessionId: string, captureSessionId?: string, sessionLabel: string, groupId: number, mine: boolean }>} */
  const attachedTabs = new Map();
  const pausedTabs = new Map();
  /**
   * Everything the popup and the app show about a group is decided here, next to Chrome's own events.
   * @type {Map<string, { groupId: number, sessionLabel: string, captureSessionId?: string, color?: string,
   *   skippedTabs: Map<number, { tabId: number, title: string, reason: 'browser_page' | 'policy' }>,
   *   lastStep?: { kind: 'click' | 'type' | 'scroll' | 'open', target?: string, at: number } }>}
   */
  const sessionGroups = new Map();
  /** @type {Map<string, { total: number, parts: Array<string | undefined>, received: number }>} */
  const inboundChunks = new Map();
  /** @type {Map<number, Array<Record<string, unknown>>>} */
  const tabConsoleErrors = new Map();
  /** @type {Map<string, (ack: Record<string, unknown>) => void>} */
  const pendingPopupAcks = new Map();
  /** @type {Map<string, (ack: { allowed: boolean, policy?: string } | null) => void>} */
  const pendingDragInAcks = new Map();
  let unscopedSessionSeq = 0;
  let popupRequestSeq = 0;
  let dragInSeq = 0;

  function resolveOwnerSessionId(sessionId) {
    if (typeof sessionId === 'string' && sessionId.trim()) {
      return sessionId.trim();
    }
    unscopedSessionSeq += 1;
    return `unscoped-session-${unscopedSessionSeq}`;
  }

  function recordTabConsoleError(tabId, entry) {
    let list = tabConsoleErrors.get(tabId);
    if (!list) {
      list = [];
      tabConsoleErrors.set(tabId, list);
    }
    list.push(entry);
    if (list.length > MAX_CONSOLE_ERRORS_PER_TAB) {
      list.splice(0, list.length - MAX_CONSOLE_ERRORS_PER_TAB);
    }
  }

  let nativePort = null;
  let connected = false;
  let connectionErrorCode;
  let machineLabel;
  let explicitlyConnected = false;
  let initialized = false;
  let agentPointerVisible = true;
  /** The tab the open popup belongs to: its console errors are the ones the popup can send. */
  let popupTabId;
  const popupPorts = new Set();

  const supportsCdpAutomation = Boolean(chromeApi.debugger && chromeApi.tabGroups);

  function formatGroupTitle(sessionLabel) {
    const label = typeof sessionLabel === 'string' && sessionLabel.trim() ? sessionLabel.trim() : 'session';
    return `happier · ${label}`;
  }

  async function persistAttachedTabs() {
    if (!chromeApi.storage?.session) return;
    const entries = [...attachedTabs.values()];
    await chromeApi.storage.session.set({ [STORAGE_SESSION_KEY]: entries });
  }

  async function persistDetachedTabs() {
    try {
      await persistAttachedTabs();
    } catch {
      console.warn('Happier could not update the browser session attachment inventory.');
    }
  }

  async function restoreAttachedTabs() {
    if (!chromeApi.storage?.session) return;
    const data = await chromeApi.storage.session.get(STORAGE_SESSION_KEY);
    const entries = Array.isArray(data?.[STORAGE_SESSION_KEY]) ? data[STORAGE_SESSION_KEY] : [];
    for (const entry of entries) {
      if (entry && typeof entry.tabId === 'number') {
        attachedTabs.set(entry.tabId, entry);
        const ownerKey =
          (typeof entry.ownerSessionId === 'string' && entry.ownerSessionId.trim()) ||
          (typeof entry.sessionId === 'string' && entry.sessionId.trim());
        if (ownerKey && typeof entry.groupId === 'number') {
          const displayLabel =
            typeof entry.sessionLabel === 'string' && entry.sessionLabel.trim()
              ? entry.sessionLabel.trim()
              : 'session';
          sessionGroups.set(ownerKey, {
            groupId: entry.groupId,
            sessionLabel: displayLabel,
            captureSessionId: entry.captureSessionId,
            skippedTabs: new Map(),
          });
        }
      }
    }
    await readGroupColors();
    await Promise.all([...sessionGroups.values()].map(async (group) => {
      const members = await chromeApi.tabs.query({ groupId: group.groupId }).catch(() => []);
      for (const tab of members) {
        if (tab.groupId === group.groupId && !attachedTabs.has(tab.id) && !isAllowedNavigationUrl(tab.url)) {
          skipTab(group, tab, 'browser_page');
        }
      }
    }));
    syncKeepaliveAlarm();
  }

  function syncKeepaliveAlarm() {
    if (!chromeApi.alarms) return;
    if (attachedTabs.size > 0) {
      chromeApi.alarms.create(KEEPALIVE_ALARM_NAME, { periodInMinutes: 0.5 });
    } else {
      void chromeApi.alarms.clear(KEEPALIVE_ALARM_NAME);
    }
  }

  function postToNativeHost(payload) {
    if (!nativePort) return;
    const serialized = JSON.stringify(payload);
    if (new TextEncoder().encode(serialized).length <= CHUNK_THRESHOLD_BYTES) {
      nativePort.postMessage(payload);
      return;
    }
    const base64 = utf8ToBase64(serialized);
    const chunkId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const total = Math.ceil(base64.length / CHUNK_DATA_CHARS);
    for (let index = 0; index < total; index += 1) {
      const data = base64.slice(index * CHUNK_DATA_CHARS, (index + 1) * CHUNK_DATA_CHARS);
      nativePort.postMessage({
        __happierChunk: true,
        chunkId,
        index,
        total,
        data,
      });
    }
  }

  function settleAllPendingPopupAcks(errorCode, error) {
    for (const [requestId, resolve] of [...pendingPopupAcks.entries()]) {
      pendingPopupAcks.delete(requestId);
      resolve({ ok: false, errorCode, error });
    }
  }

  function settleAllPendingDragInAcks() {
    for (const [requestId, resolve] of [...pendingDragInAcks.entries()]) {
      pendingDragInAcks.delete(requestId);
      resolve(null);
    }
  }

  function setConnectionStatus(nextConnected, errorCode, nextMachineLabel) {
    if (connected === nextConnected && connectionErrorCode === errorCode && machineLabel === nextMachineLabel) return;
    connected = nextConnected;
    connectionErrorCode = errorCode;
    machineLabel = nextMachineLabel;
    publishPopupStatus();
  }

  function publishPopupStatus() {
    if (popupPorts.size === 0) return;
    const status = readPopupStatus();
    for (const port of popupPorts) {
      try {
        port.postMessage({ kind: 'popup_status_changed', status });
      } catch {
        // The popup closed before the browser delivered onDisconnect.
      }
    }
  }

  function skipTab(group, tab, reason) {
    const title = (typeof tab.title === 'string' && tab.title.trim()) || 'new';
    group.skippedTabs.set(tab.id, { tabId: tab.id, title, reason });
  }

  function unskipTab(tabId) {
    let removed = false;
    for (const group of sessionGroups.values()) removed = group.skippedTabs.delete(tabId) || removed;
    return removed;
  }

  function describeTabGroups() {
    const groups = [];
    for (const [browserSessionId, group] of sessionGroups) {
      const inGroup = (record) => record.ownerSessionId === browserSessionId && record.groupId === group.groupId;
      const attachedTabCount = [...attachedTabs.values()].filter(inGroup).length;
      const pausedTabCount = [...pausedTabs.values()].filter(inGroup).length;
      const tabCount = attachedTabCount + pausedTabCount + group.skippedTabs.size;
      if (tabCount === 0) continue;
      groups.push({
        browserSessionId,
        groupId: group.groupId,
        title: formatGroupTitle(group.sessionLabel),
        ...(group.captureSessionId ? { sessionId: group.captureSessionId } : {}),
        tabCount,
        ...(group.color ? { color: group.color } : {}),
        ...(pausedTabCount ? { pausedTabCount } : {}),
        ...(group.skippedTabs.size ? { skippedTabs: [...group.skippedTabs.values()] } : {}),
        ...(group.lastStep ? { lastStep: group.lastStep } : {}),
      });
    }
    return groups;
  }

  /** Chrome 145 changes a group's colour without sending `tabGroups.onUpdated`, so it is also read when the groups are looked at or used. */
  async function readGroupColors() {
    let changed = false;
    await Promise.all([...sessionGroups.values()].map(async (group) => {
      // The group may have closed meanwhile; its tabs then report their own removal.
      const color = (await chromeApi.tabGroups?.get(group.groupId).catch(() => null))?.color;
      if (!color || color === group.color) return;
      group.color = color;
      changed = true;
    }));
    return changed;
  }

  function followGroupColors() {
    void readGroupColors().then((changed) => { if (changed) publishTabGroups(); });
  }

  function publishTabGroups() {
    try {
      postToNativeHost({ kind: 'tab_groups', groups: describeTabGroups() });
    } catch {
      // The port closed under this update; the next hello carries the current groups.
    }
    publishPopupStatus();
  }

  function recordStep(record, kind, target) {
    const group = sessionGroups.get(record.ownerSessionId);
    if (!group) return;
    group.lastStep = { kind, ...(target ? { target } : {}), at: Date.now() };
    followGroupColors();
    publishTabGroups();
  }

  function disconnectNativePort(errorCode) {
    explicitlyConnected = false;
    const port = nativePort;
    nativePort = null;
    setConnectionStatus(false, errorCode);
    inboundChunks.clear();
    settleAllPendingPopupAcks('daemon_unavailable', 'Happier daemon is unavailable.');
    settleAllPendingDragInAcks();
    try {
      port?.disconnect?.();
    } catch {
      // Already disconnected.
    }
  }

  function releaseIdleNativeConnection() {
    if (explicitlyConnected || attachedTabs.size > 0 || pausedTabs.size > 0 || popupPorts.size > 0 || !nativePort) return;
    disconnectNativePort();
  }

  function ensureNativeConnection() {
    if (nativePort) return nativePort;
    if (!chromeApi.runtime?.connectNative) return null;
    const port = chromeApi.runtime.connectNative(NATIVE_HOST_NAME);
    nativePort = port;

    port.onMessage.addListener((rawMessage) => {
      if (nativePort !== port) return;
      const assembled = reassembleChunk(rawMessage);
      if (assembled !== undefined) {
        void handleNativeMessage(assembled);
      }
    });

    port.onDisconnect.addListener(() => {
      if (nativePort !== port) return;
      nativePort = null;
      disconnectNativePort('daemon_unavailable');
    });

    postToNativeHost({
      kind: 'hello',
      browser: supportsCdpAutomation ? 'chromium' : 'firefox',
      capabilities: {
        cdpAutomation: supportsCdpAutomation,
        activeTabCapture: true,
      },
      attachedTabs: [...attachedTabs.values()].map(describeAttachedTab),
      tabGroups: describeTabGroups(),
      extensionVersion: chromeApi.runtime.getManifest?.().version ?? '0.1.0',
    });

    return port;
  }

  function connectFromPopup() {
    try {
      explicitlyConnected = Boolean(ensureNativeConnection());
    } catch {
      disconnectNativePort('daemon_unavailable');
    }
    return explicitlyConnected
      ? { ok: true }
      : { ok: false, errorCode: 'daemon_unavailable', error: 'Happier daemon is unavailable.' };
  }

  function reassembleChunk(raw) {
    if (!raw || typeof raw !== 'object' || raw.__happierChunk !== true) {
      return raw;
    }
    const { chunkId, index, total, data } = raw;
    if (
      typeof chunkId !== 'string' ||
      !chunkId ||
      !Number.isInteger(index) ||
      !Number.isInteger(total) ||
      total <= 0 ||
      index < 0 ||
      index >= total ||
      typeof data !== 'string'
    ) {
      return undefined;
    }
    let bucket = inboundChunks.get(chunkId);
    if (!bucket) {
      bucket = { total, parts: new Array(total), received: 0 };
      inboundChunks.set(chunkId, bucket);
    } else if (bucket.total !== total) {
      return undefined;
    }
    if (bucket.parts[index] === undefined) {
      bucket.parts[index] = data;
      bucket.received += 1;
    }
    if (bucket.received === bucket.total) {
      inboundChunks.delete(chunkId);
      try {
        return JSON.parse(base64ToUtf8(bucket.parts.join('')));
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  async function ensureSessionTabGroup(tabId, ownerSessionId, sessionLabel, captureSessionId) {
    const label = typeof sessionLabel === 'string' && sessionLabel.trim() ? sessionLabel.trim() : 'session';
    const existing = sessionGroups.get(ownerSessionId);
    const existingGroupId = existing?.groupId;
    let groupId;
    if (typeof existingGroupId === 'number') {
      try {
        groupId = await chromeApi.tabs.group({ tabIds: [tabId], groupId: existingGroupId });
      } catch {
        groupId = await chromeApi.tabs.group({ tabIds: [tabId] });
      }
    } else {
      groupId = await chromeApi.tabs.group({ tabIds: [tabId] });
    }
    const group = { skippedTabs: new Map(), ...existing, groupId, sessionLabel: label, captureSessionId };
    sessionGroups.set(ownerSessionId, group);
    // Chrome picks the colour of a new group and the person may change it; Happier only names the group.
    const native = await chromeApi.tabGroups?.update(groupId, { title: formatGroupTitle(label) });
    group.color = native?.color;
    return groupId;
  }

  async function evaluatePointerInAttachedTab(tabId, expression) {
    if (!chromeApi.debugger?.sendCommand) {
      return { ok: false, errorCode: 'overlay_skipped', error: 'Debugger API unavailable.' };
    }
    try {
      const response = await chromeApi.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
        expression,
        returnByValue: true,
      });
      if (response?.exceptionDetails) {
        const message =
          (typeof response.exceptionDetails.exception?.description === 'string' &&
            response.exceptionDetails.exception.description) ||
          (typeof response.exceptionDetails.text === 'string' && response.exceptionDetails.text) ||
          'Pointer overlay evaluation failed.';
        return { ok: false, errorCode: 'overlay_skipped', error: message };
      }
      const value = response?.result?.value;
      if (value && typeof value === 'object' && value.ok === false) {
        return {
          ok: false,
          errorCode: typeof value.errorCode === 'string' ? value.errorCode : 'overlay_skipped',
          error: typeof value.error === 'string' ? value.error : 'Pointer overlay skipped.',
        };
      }
      return { ok: true, ...(typeof value?.target === 'string' ? { target: value.target } : {}) };
    } catch (error) {
      return {
        ok: false,
        errorCode: 'overlay_skipped',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async function setAgentPointerVisible(visible) {
    agentPointerVisible = visible;
    await chromeApi.storage.local.set({ [AGENT_POINTER_STORAGE_KEY]: visible });
    if (!visible) await Promise.all([...attachedTabs.keys()].map(clearPointerOverlay));
    publishPopupStatus();
  }

  async function clearPointerOverlay(tabId) {
    return await evaluatePointerInAttachedTab(
      tabId,
      `(${removeHappierAgentPointerInPage.toString()})()`,
    );
  }

  async function showPointerOverlay(tabId, x, y, click) {
    return await evaluatePointerInAttachedTab(
      tabId,
      `(${renderHappierAgentPointerInPage.toString()})(${JSON.stringify(x)}, ${JSON.stringify(y)}, ${JSON.stringify(Boolean(click))})`,
    );
  }

  async function attachDebuggerToTab({ tabId, ownerSessionId, viewId, captureSessionId, sessionLabel, groupId, mine }) {
    await chromeApi.debugger.attach({ tabId }, '1.3');
    if (typeof groupId === 'number' && groupId >= 0 && typeof chromeApi.tabs?.get === 'function') {
      let currentTab = null;
      try {
        currentTab = await chromeApi.tabs.get(tabId);
      } catch {
        currentTab = null;
      }
      const activeGroup = sessionGroups.get(ownerSessionId);
      if (
        !currentTab ||
        currentTab.groupId !== groupId ||
        (activeGroup && activeGroup.groupId !== groupId)
      ) {
        await Promise.resolve()
          .then(() => chromeApi.debugger.detach({ tabId }))
          .catch(() => {
            // Already detached.
          });
        throw new Error('Tab left its Happier session group during debugger attach.');
      }
    }
    const targetId = `tab-${tabId}`;
    const sessionId = `ext-tab-${tabId}`;
    const record = {
      tabId,
      targetId,
      sessionId,
      ownerSessionId,
      ...(typeof viewId === 'string' && viewId.trim() ? { viewId: viewId.trim() } : {}),
      ...(captureSessionId ? { captureSessionId } : {}),
      sessionLabel: sessionLabel || 'session',
      groupId,
      mine: Boolean(mine),
    };
    attachedTabs.set(tabId, record);
    syncKeepaliveAlarm();
    try {
      await Promise.all([
        Promise.resolve()
          .then(() => chromeApi.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: true }))
          .catch(() => {
            // Non-fatal if browser version does not support focus emulation.
          }),
        Promise.resolve()
          .then(() => chromeApi.debugger.sendCommand({ tabId }, 'Runtime.enable', {}))
          .catch(() => {
            // Non-fatal if browser version does not support Runtime.enable.
          }),
        persistAttachedTabs(),
      ]);
    } catch (error) {
      attachedTabs.delete(tabId);
      syncKeepaliveAlarm();
      await Promise.resolve()
        .then(() => chromeApi.debugger.detach({ tabId }))
        .catch(() => {
          // Already detached.
        });
      throw error;
    }
    if (attachedTabs.get(tabId) === record) {
      pausedTabs.delete(tabId);
      unskipTab(tabId);
      publishTabGroups();
    }
    return record;
  }

  function pruneEmptySessionGroup(ownerSessionId, hadExistingGroup) {
    if (hadExistingGroup) return;
    for (const attached of attachedTabs.values()) {
      if (attached.ownerSessionId === ownerSessionId) return;
    }
    sessionGroups.delete(ownerSessionId);
  }

  function describeAttachedTab(record) {
    return {
      targetId: record.targetId,
      sessionId: record.sessionId,
      browserSessionId: record.ownerSessionId,
      ...(record.viewId ? { viewId: record.viewId } : {}),
      mine: record.mine,
    };
  }

  function publishAttachedTab(record, url) {
    postToNativeHost({
      kind: 'tab_lifecycle',
      event: 'attached',
      ...describeAttachedTab(record),
      ...(typeof url === 'string' ? { url } : {}),
    });
  }

  function readTabEnd(tabId, whileOpen) {
    return chromeApi.tabs.get(tabId).then(() => whileOpen, () => 'tab_closed');
  }

  async function detachTabRecord(tabId, { reason, closeIfMine, debuggerEnded = false, skipSync = false, skipRelease = false }) {
    const record = attachedTabs.get(tabId);
    if (!record) return { closed: false };

    attachedTabs.delete(tabId);
    tabConsoleErrors.delete(tabId);
    if (reason === 'user_revoked' && debuggerEnded) pausedTabs.set(tabId, record);
    if (reason) {
      try {
        postToNativeHost({
          kind: 'tab_lifecycle',
          event: 'detached',
          targetId: record.targetId,
          sessionId: record.sessionId,
          mine: record.mine,
          reason,
        });
      } catch {
        console.warn('Happier could not publish the browser tab detachment to the native host.');
      }
    }
    if (reason === 'debugger_detached') {
      // An ordinary tab that opened one of Chrome's own pages stays in the group, out of reach.
      const tab = await chromeApi.tabs.get(tabId).catch(() => null);
      const group = sessionGroups.get(record.ownerSessionId);
      if (tab && group && tab.groupId === group.groupId && !isAllowedNavigationUrl(tab.url)) skipTab(group, tab, 'browser_page');
    }
    publishTabGroups();

    if (!skipSync) {
      syncKeepaliveAlarm();
    }
    if (!debuggerEnded) {
      await clearPointerOverlay(tabId);
      await Promise.resolve()
        .then(() => chromeApi.debugger.detach({ tabId }))
        .catch(() => {
          // Already detached.
        });
    }

    let closed = false;
    if (closeIfMine && record.mine) {
      try {
        await chromeApi.tabs.remove(tabId);
        closed = true;
      } catch {
        // Tab may already be closed.
      }
    } else if (closeIfMine && !record.mine) {
      // Never close a user-owned tab; only ungroup and detach.
      try {
        await chromeApi.tabs.ungroup(tabId);
      } catch {
        // Already ungrouped.
      }
    }

    if (!skipSync) {
      if (!skipRelease) releaseIdleNativeConnection();
      await persistDetachedTabs();
    }

    return { closed };
  }

  function findTabRecordByTargetId(targetId) {
    for (const record of attachedTabs.values()) {
      if (record.targetId === targetId) return record;
    }
    return null;
  }

  function isPendingDebuggerDetach(record, error) {
    // Chromium rejects pending commands before delivering onDetach. Leave the daemon
    // request pending for that lifecycle event, which carries the actual reason.
    return error === CDP_COMMAND_INTERRUPTED_BY_DETACH && attachedTabs.get(record.tabId) === record;
  }

  async function handleNativeMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (message.kind === 'bridge_ready') {
      setConnectionStatus(true, undefined, typeof message.machineLabel === 'string' ? message.machineLabel : undefined);
      return;
    }
    if (message.kind === 'bridge_error') {
      disconnectNativePort(message.code || 'daemon_unavailable');
      return;
    }
    if (message.kind === 'drag_in_ack' && typeof message.requestId === 'string') {
      const resolveAck = pendingDragInAcks.get(message.requestId);
      if (resolveAck) {
        pendingDragInAcks.delete(message.requestId);
        resolveAck({
          allowed: message.allowed === true,
          ...(typeof message.policy === 'string' ? { policy: message.policy } : {}),
        });
      }
      return;
    }
    if ((message.kind === 'capture_ack' || message.kind === 'tab_handoff_ack') && typeof message.requestId === 'string') {
      const resolveAck = pendingPopupAcks.get(message.requestId);
      if (resolveAck) {
        pendingPopupAcks.delete(message.requestId);
        resolveAck(
          message.ok === true
            ? { ok: true }
            : {
                ok: false,
                errorCode: typeof message.errorCode === 'string' ? message.errorCode : 'capture_target_unavailable',
                error: typeof message.error === 'string' ? message.error : 'Capture target is unavailable.',
              },
        );
      }
      return;
    }
    ensureNativeConnection();
    const { kind, requestId } = message;

    const replyOk = (result) => {
      if (requestId) {
        postToNativeHost({ kind: 'bridge_reply', requestId, ok: true, result });
      }
    };
    const replyError = (errorCode, error) => {
      if (requestId) {
        postToNativeHost({ kind: 'bridge_reply', requestId, ok: false, errorCode, error });
      }
    };

    let cdpTarget;
    try {
      if (kind === 'open_tab') {
        if (!supportsCdpAutomation) {
          replyError('adapter_unavailable', 'Tab-group CDP automation requires a Chromium-based browser.');
          return;
        }
        if (!isAllowedNavigationUrl(message.url)) {
          replyError('url_scheme_blocked', 'Only http:, https:, and about:blank URLs are allowed.');
          return;
        }
        const tab = await chromeApi.tabs.create({
          url: message.url,
          active: Boolean(message.focus),
        });
        // A legacy frame's sessionId identified the Browser group only.
        const ownerSessionId = resolveOwnerSessionId(message.browserSessionId ?? message.sessionId);
        const captureSessionId = typeof message.captureSessionId === 'string' ? message.captureSessionId.trim() : undefined;
        const hadExistingGroup = sessionGroups.has(ownerSessionId);
        try {
          const groupId = await ensureSessionTabGroup(tab.id, ownerSessionId, message.sessionLabel, captureSessionId);
          const record = await attachDebuggerToTab({
            tabId: tab.id,
            ownerSessionId,
            viewId: message.viewId,
            captureSessionId,
            sessionLabel: message.sessionLabel || 'session',
            groupId,
            mine: true,
          });
          replyOk(describeAttachedTab(record));
        } catch (error) {
          pruneEmptySessionGroup(ownerSessionId, hadExistingGroup);
          await Promise.resolve()
            .then(() => chromeApi.tabs.remove(tab.id))
            .catch(() => {
              // Cleanup never replaces the original attach/open failure.
            });
          throw error;
        }
        return;
      }

      if (kind === 'attach_tab') {
        if (!supportsCdpAutomation) {
          replyError('adapter_unavailable', 'Tab-group CDP automation requires a Chromium-based browser.');
          return;
        }
        const tabId = Number(message.tabId);
        if (!Number.isInteger(tabId)) {
          replyError('bridge_command_failed', 'attach_tab requires an integer tabId.');
          return;
        }
        const existingTab = await chromeApi.tabs.get(tabId);
        const previousGroupId = typeof existingTab?.groupId === 'number' ? existingTab.groupId : -1;
        const ownerSessionId = resolveOwnerSessionId(message.browserSessionId ?? message.sessionId);
        const captureSessionId = typeof message.captureSessionId === 'string' ? message.captureSessionId.trim() : undefined;
        const hadExistingGroup = sessionGroups.has(ownerSessionId);
        let assignedGroupId = null;
        try {
          const groupId = await ensureSessionTabGroup(tabId, ownerSessionId, message.sessionLabel, captureSessionId);
          assignedGroupId = groupId;
          const record = await attachDebuggerToTab({
            tabId,
            ownerSessionId,
            viewId: message.viewId,
            captureSessionId,
            sessionLabel: message.sessionLabel || 'session',
            groupId,
            mine: false,
          });
          publishAttachedTab(record);
          replyOk({ targetId: record.targetId, sessionId: record.sessionId, mine: false });
        } catch (error) {
          pruneEmptySessionGroup(ownerSessionId, hadExistingGroup);
          if (typeof assignedGroupId === 'number' && assignedGroupId !== previousGroupId) {
            await Promise.resolve()
              .then(() =>
                previousGroupId >= 0
                  ? chromeApi.tabs.group({ tabIds: [tabId], groupId: previousGroupId })
                  : chromeApi.tabs.ungroup(tabId),
              )
              .catch(() => {
                // Never close user-owned tab; cleanup failure never replaces the original error.
              });
          }
          throw error;
        }
        return;
      }

      if (kind === 'close_tab') {
        const record = findTabRecordByTargetId(message.targetId);
        if (!record) {
          replyOk({ closed: false });
          releaseIdleNativeConnection();
          return;
        }
        const outcome = await detachTabRecord(record.tabId, {
          reason: null,
          closeIfMine: true,
          skipRelease: true,
        });
        replyOk(outcome);
        releaseIdleNativeConnection();
        return;
      }

      if (kind === 'detach_all') {
        pausedTabs.clear();
        for (const group of sessionGroups.values()) group.skippedTabs.clear();
        const tabIds = [...attachedTabs.keys()];
        await Promise.all(
          tabIds.map((tabId) =>
            detachTabRecord(tabId, { reason: 'user_revoked', closeIfMine: false, skipSync: true }),
          ),
        );
        syncKeepaliveAlarm();
        await persistDetachedTabs();
        replyOk({ detached: true });
        releaseIdleNativeConnection();
        return;
      }

      if (kind === 'cdp_command') {
        if (!supportsCdpAutomation) {
          replyError('adapter_unavailable', 'CDP commands require a Chromium-based browser.');
          return;
        }
        const policy = isAllowedCdpCommand(message.method, message.params);
        if (!policy.allowed) {
          replyError(policy.code, policy.reason);
          return;
        }
        cdpTarget = findTabRecordByTargetId(message.targetId);
        if (!cdpTarget) {
          replyError('debugger_detached', 'Target tab is not attached.');
          return;
        }
        if (
          message.method === 'Input.dispatchMouseEvent' &&
          message.params &&
          typeof message.params.x === 'number' &&
          typeof message.params.y === 'number'
        ) {
          const pressed = message.params.type === 'mousePressed';
          const overlayResult = agentPointerVisible
            ? await showPointerOverlay(cdpTarget.tabId, message.params.x, message.params.y, pressed)
            : { ok: true };
          if (pressed) recordStep(cdpTarget, 'click', overlayResult.target);
          else if (message.params.type === 'mouseWheel') recordStep(cdpTarget, 'scroll');
          if (!overlayResult.ok) {
            if (isPendingDebuggerDetach(cdpTarget, overlayResult.error)) return;
            postToNativeHost({
              kind: 'overlay_diagnostic',
              event: 'overlay_skipped',
              targetId: cdpTarget.targetId,
              sessionId: cdpTarget.sessionId,
              errorCode: overlayResult.errorCode,
              error: overlayResult.error,
            });
          }
        }
        if (message.method === 'Input.insertText'
          || (message.method === 'Input.dispatchKeyEvent' && message.params?.type !== 'keyUp')) recordStep(cdpTarget, 'type');
        else if (message.method === 'Page.navigate') recordStep(cdpTarget, 'open', new URL(message.params.url).host);
        const result = await chromeApi.debugger.sendCommand(
          { tabId: cdpTarget.tabId },
          message.method,
          message.params || {},
        );
        replyOk(result ?? {});
        return;
      }

      if (kind === 'cdp_browser_command') {
        const policy = isAllowedCdpCommand(message.method, message.params);
        if (!policy.allowed) {
          replyError(policy.code, policy.reason);
          return;
        }
        replyError('cdp_method_blocked', 'Browser-scoped CDP commands are not permitted on the extension bridge.');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (cdpTarget && isPendingDebuggerDetach(cdpTarget, message)) return;
      replyError('bridge_command_failed', message);
    }
  }

  async function triggerActiveTabCapture({ mode, destination, sessionId, newSideChat }) {
    ensureNativeConnection();
    const tabs = await chromeApi.tabs.query({ active: true, currentWindow: true });
    const activeTab = tabs[0];
    if (!activeTab || typeof activeTab.id !== 'number') {
      return { ok: false, errorCode: 'no_active_tab', error: 'No active tab available.' };
    }
    if (!chromeApi.scripting?.executeScript) {
      return { ok: false, errorCode: 'scripting_unavailable', error: 'Scripting API unavailable.' };
    }
    const captureMode = mode || 'tab';
    const pageUnavailable = { ok: false, errorCode: 'capture_page_unavailable', error: 'Happier cannot capture this page.' };
    let payload;
    try {
      const result = await chromeApi.scripting.executeScript({
        target: { tabId: activeTab.id },
        func: runActiveTabCapture,
        args: [captureMode],
      });
      payload = result?.[0]?.result;
    } catch {
      return pageUnavailable;
    }

    if (!payload || typeof payload !== 'object') return pageUnavailable;
    if (payload && typeof payload === 'object' && payload.cancelled === true) {
      return { ok: false, cancelled: true };
    }

    const isConsoleCapture = mode === 'console' || mode === 'console_errors';
    if (isConsoleCapture) {
      const cdpErrors = tabConsoleErrors.get(activeTab.id) ?? [];
      const pageErrors =
        payload && typeof payload === 'object' && Array.isArray(payload.errors) ? payload.errors : [];
      const combinedErrors = [...cdpErrors, ...pageErrors].slice(-MAX_CONSOLE_ERRORS_PER_TAB);
      payload = {
        ...(payload && typeof payload === 'object' ? payload : {}),
        kind: 'console',
        url: activeTab.url,
        title: activeTab.title,
        errors: combinedErrors,
        capturedAt: Date.now(),
      };
    }

    const resolvedDestination = destination || 'active_session';
    const resolvedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    return await submitPopupRequest({
      kind: 'capture_submit',
      mode: isConsoleCapture ? 'console' : mode || 'tab',
      destination: resolvedDestination,
      ...(resolvedDestination === 'side_chat' && newSideChat === true ? { newSideChat: true } : {}),
      ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
      url: activeTab.url,
      title: activeTab.title,
      payload,
    });
  }

  async function submitPopupRequest(message) {
    const unavailable = { ok: false, errorCode: 'daemon_unavailable', error: 'Happier daemon is unavailable.' };
    if (!nativePort) return unavailable;
    popupRequestSeq += 1;
    const requestId = `${message.kind}-${Date.now()}-${popupRequestSeq}`;
    const ackPromise = new Promise((resolve) => pendingPopupAcks.set(requestId, resolve));
    try {
      postToNativeHost({ ...message, requestId });
    } catch {
      pendingPopupAcks.delete(requestId);
      return unavailable;
    }
    const ack = await ackPromise;
    releaseIdleNativeConnection();
    return ack;
  }

  async function handOffActiveTab(sessionId) {
    if (!supportsCdpAutomation || !connected) {
      return { ok: false, errorCode: 'adapter_unavailable', error: 'Connect a Chromium browser to Happier.' };
    }
    const [activeTab] = await chromeApi.tabs.query({ active: true, currentWindow: true });
    if (!activeTab || typeof activeTab.id !== 'number') {
      return { ok: false, errorCode: 'no_active_tab', error: 'No active tab available.' };
    }
    return await submitPopupRequest({
      kind: 'tab_handoff', tabId: activeTab.id, title: activeTab.title, url: activeTab.url,
      ...(typeof sessionId === 'string' && sessionId.trim() ? { sessionId: sessionId.trim() } : {}),
    });
  }

  async function authorizeDragInWithDaemon({ tabId, ownerSessionId, url }) {
    if (!nativePort) return null;
    dragInSeq += 1;
    const requestId = `drag-in-${Date.now()}-${dragInSeq}`;
    const ackPromise = new Promise((resolve) => {
      pendingDragInAcks.set(requestId, resolve);
    });
    try {
      postToNativeHost({
        kind: 'drag_in_authorize',
        requestId,
        tabId,
        browserSessionId: ownerSessionId,
        ...(typeof url === 'string' ? { url } : {}),
      });
    } catch {
      pendingDragInAcks.delete(requestId);
      return null;
    }
    return await ackPromise;
  }

  // Cancel stops Happier in the whole browser, so one Hand back returns every paused tab of a group.
  async function handBackGroup(groupKey) {
    const paused = [...pausedTabs.values()].filter((record) => record.ownerSessionId === groupKey);
    const outcomes = [];
    for (const record of paused) outcomes.push(await handBackTab(record));
    return outcomes.find((outcome) => !outcome.ok) ?? outcomes[0]
      ?? { ok: false, errorCode: 'debugger_detached', error: 'That group is no longer paused.' };
  }

  async function handBackTab(paused) {
    const tabUnavailable = { ok: false, errorCode: 'debugger_detached', error: 'That tab is no longer paused in a Happier group.' };
    const tab = await chromeApi.tabs.get(paused.tabId).catch(() => null);
    if (!tab || tab.groupId !== paused.groupId || !isAllowedNavigationUrl(tab.url)) return tabUnavailable;
    const admission = await authorizeDragInWithDaemon({
      tabId: paused.tabId,
      ownerSessionId: paused.ownerSessionId,
      url: tab.url,
    });
    if (!admission) {
      return { ok: false, errorCode: 'daemon_unavailable', error: 'Happier daemon is unavailable.' };
    }
    if (!admission.allowed) {
      return { ok: false, errorCode: 'permission_denied', error: 'Browser policy prevents Happier from taking control of this tab.' };
    }
    if (pausedTabs.get(paused.tabId) !== paused) return tabUnavailable;

    try {
      const record = await attachDebuggerToTab(paused);
      if (attachedTabs.get(record.tabId) !== record) {
        return { ok: false, errorCode: 'user_revoked', error: 'Browser debugger access was cancelled.' };
      }
      publishAttachedTab(record, tab.url);
      return { ok: true };
    } catch {
      return { ok: false, errorCode: 'bridge_command_failed', error: 'The browser could not return control of this tab to Happier.' };
    }
  }

  async function init() {
    if (initialized) return;
    initialized = true;
    let restored = false;
    const restoring = (async () => {
      agentPointerVisible = (await chromeApi.storage?.local?.get(AGENT_POINTER_STORAGE_KEY))?.[AGENT_POINTER_STORAGE_KEY] !== false;
      await restoreAttachedTabs();
      restored = true;
    })();
    // Chrome drops the event that woke the worker unless its listener is added in the script's first turn, so every
    // listener is added now and answers once the stored tabs are back. `true` keeps a message's reply open meanwhile.
    const onceRestored = (listener) => (...args) => {
      if (restored) return listener(...args);
      void restoring.then(() => listener(...args));
      return true;
    };

    if (chromeApi.debugger?.onDetach) {
      chromeApi.debugger.onDetach.addListener(onceRestored((source, reason) => {
        if (typeof source?.tabId !== 'number') return;
        const end = (detachReason) => detachTabRecord(source.tabId, { reason: detachReason, closeIfMine: false, debuggerEnded: true });
        if (reason === 'canceled_by_user') void end('user_revoked');
        // Chrome says the target closed both for a closed tab and for one that moved to a page it protects.
        else void readTabEnd(source.tabId, 'debugger_detached').then(end);
      }));
    }

    if (chromeApi.debugger?.onEvent) {
      chromeApi.debugger.onEvent.addListener(onceRestored((source, method, params) => {
        if (typeof source?.tabId !== 'number') return;
        const record = attachedTabs.get(source.tabId);
        if (!record) return;

        if (method === 'Runtime.consoleAPICalled' && params?.type === 'error') {
          const args = Array.isArray(params.args) ? params.args : [];
          const text = args
            .map((arg) => {
              if (!arg || typeof arg !== 'object') return String(arg ?? '');
              if (arg.value !== undefined) return String(arg.value);
              if (typeof arg.description === 'string') return arg.description;
              return typeof arg.type === 'string' ? `[${arg.type}]` : '';
            })
            .filter(Boolean)
            .join(' ');
          recordTabConsoleError(source.tabId, {
            source: 'console',
            level: 'error',
            text: text || 'Console error',
            timestamp: typeof params.timestamp === 'number' ? params.timestamp : Date.now(),
          });
        } else if (method === 'Runtime.exceptionThrown') {
          const details = params?.exceptionDetails;
          const text =
            (typeof details?.exception?.description === 'string' && details.exception.description) ||
            (typeof details?.text === 'string' && details.text) ||
            'Uncaught exception';
          recordTabConsoleError(source.tabId, {
            source: 'exception',
            level: 'error',
            text,
            ...(typeof details?.url === 'string' ? { url: details.url } : {}),
            ...(typeof details?.lineNumber === 'number' ? { lineNumber: details.lineNumber } : {}),
            timestamp: typeof params?.timestamp === 'number' ? params.timestamp : Date.now(),
          });
        } else if (method === 'Page.frameNavigated' && !params?.frame?.parentId) {
          tabConsoleErrors.delete(source.tabId);
        }
        if (source.tabId === popupTabId) publishPopupStatus();

        postToNativeHost({
          kind: 'cdp_event',
          sessionId: record.sessionId,
          method,
          params,
        });
      }));
    }

    if (chromeApi.tabs?.onUpdated) {
      chromeApi.tabs.onUpdated.addListener(onceRestored((tabId, changeInfo, tab) => {
        if (changeInfo.status === 'loading' || 'url' in changeInfo) {
          tabConsoleErrors.delete(tabId);
        }
        const wasSkipped = ('url' in changeInfo || 'groupId' in changeInfo) && unskipTab(tabId);
        if (wasSkipped) publishTabGroups();
        // A skipped tab that now shows an ordinary page joins its group like one dragged in.
        if (!('groupId' in changeInfo) && !wasSkipped) return;
        const newGroupId = 'groupId' in changeInfo ? changeInfo.groupId : tab?.groupId;
        const existing = attachedTabs.get(tabId);
        const paused = pausedTabs.get(tabId);
        if (paused && newGroupId === paused.groupId) return;
        if (paused) {
          pausedTabs.delete(tabId);
          publishTabGroups();
          releaseIdleNativeConnection();
        }

        // Drag-out: user dragged attached tab out of its happier · <session> group. A closing tab leaves its group first too.
        if (existing && newGroupId !== existing.groupId) {
          void readTabEnd(tabId, 'group_exit').then((reason) => detachTabRecord(tabId, { reason, closeIfMine: false }));
          return;
        }

        // Drag-in: user dragged an unattached tab into a tracked happier · <session> group
        if (!existing && typeof newGroupId === 'number' && newGroupId >= 0) {
          for (const [ownerSessionId, groupInfo] of sessionGroups.entries()) {
            if (groupInfo.groupId === newGroupId) {
              if (!isAllowedNavigationUrl(tab?.url)) {
                skipTab(groupInfo, tab, 'browser_page');
                publishTabGroups();
                break;
              }
              void (async () => {
                ensureNativeConnection();
                const admission = await authorizeDragInWithDaemon({
                  tabId,
                  ownerSessionId,
                  url: tab?.url,
                });
                if (attachedTabs.has(tabId)) return;
                if (!admission?.allowed) {
                  // Without a daemon answer nothing was decided, so nothing is said.
                  if (admission && tab?.groupId === newGroupId) {
                    skipTab(groupInfo, tab, 'policy');
                    publishTabGroups();
                  }
                  return;
                }
                const currentTab = await chromeApi.tabs.get(tabId);
                const activeGroup = sessionGroups.get(ownerSessionId);
                if (!currentTab || currentTab.groupId !== newGroupId || activeGroup?.groupId !== newGroupId) {
                  return;
                }
                const record = await attachDebuggerToTab({
                  tabId,
                  ownerSessionId,
                  captureSessionId: activeGroup.captureSessionId,
                  sessionLabel: groupInfo.sessionLabel,
                  groupId: newGroupId,
                  mine: false,
                });
                publishAttachedTab(record, currentTab.url ?? tab?.url);
              })().catch(async () => {
                // Chrome refuses some ordinary-looking pages too (its Web Store), or the tab closed meanwhile.
                const current = await chromeApi.tabs.get(tabId).catch(() => null);
                if (current?.groupId !== groupInfo.groupId) return;
                skipTab(groupInfo, current, 'browser_page');
                publishTabGroups();
              });
              break;
            }
          }
        }
      }));
    }

    if (chromeApi.tabs?.onRemoved) {
      chromeApi.tabs.onRemoved.addListener(onceRestored((tabId) => {
        tabConsoleErrors.delete(tabId);
        if (unskipTab(tabId)) publishTabGroups();
        if (pausedTabs.delete(tabId)) {
          publishTabGroups();
          releaseIdleNativeConnection();
        }
        if (attachedTabs.has(tabId)) {
          void detachTabRecord(tabId, { reason: 'tab_closed', closeIfMine: false, debuggerEnded: true });
        }
      }));
    }

    chromeApi.tabGroups?.onUpdated.addListener(onceRestored((native) => {
      for (const group of sessionGroups.values()) {
        if (group.groupId !== native.id || group.color === native.color) continue;
        group.color = native.color;
        publishTabGroups();
      }
    }));

    if (chromeApi.alarms?.onAlarm) {
      chromeApi.alarms.onAlarm.addListener(onceRestored((alarm) => {
        if (alarm?.name === KEEPALIVE_ALARM_NAME && attachedTabs.size === 0) {
          void chromeApi.alarms.clear(KEEPALIVE_ALARM_NAME);
          releaseIdleNativeConnection();
        }
      }));
    }

    if (chromeApi.runtime?.onConnect) {
      chromeApi.runtime.onConnect.addListener(onceRestored((port) => {
        if (port?.name !== 'happier-popup') return;
        popupPorts.add(port);
        connectFromPopup();
        followGroupColors();
        void chromeApi.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
          popupTabId = tab?.id;
          publishPopupStatus();
        });
        port.onDisconnect?.addListener(() => {
          popupPorts.delete(port);
          if (popupPorts.size === 0) popupTabId = undefined;
          releaseIdleNativeConnection();
        });
      }));
    }

    if (chromeApi.runtime?.onMessage) {
      chromeApi.runtime.onMessage.addListener(onceRestored((msg, _sender, sendResponse) => {
        if (!msg || typeof msg !== 'object') return false;
        if (msg.kind === 'popup_status') {
          sendResponse(readPopupStatus());
          return false;
        }
        if (msg.kind === 'popup_connect') {
          sendResponse(connectFromPopup());
          return false;
        }
        if (msg.kind === 'popup_handback') {
          void handBackGroup(msg.groupKey).then(sendResponse);
          return true;
        }
        if (msg.kind === 'popup_set_agent_pointer') {
          void setAgentPointerVisible(msg.visible === true).then(() => sendResponse({ ok: true }),
            () => sendResponse({ ok: false, error: 'Could not save that on this device.' }));
          return true;
        }
        if (msg.kind === 'popup_disconnect') {
          disconnectNativePort();
          sendResponse({ ok: true });
          return false;
        }
        if (msg.kind === 'popup_detach_all') {
          void handleNativeMessage({ kind: 'detach_all' }).then(() => sendResponse({ ok: true }));
          return true;
        }
        if (msg.kind === 'popup_capture') {
          void triggerActiveTabCapture({
            mode: msg.mode,
            destination: msg.destination,
            sessionId: msg.sessionId,
            newSideChat: msg.newSideChat === true,
          }).then((res) => sendResponse(res));
          return true;
        }
        if (msg.kind === 'popup_new_group') {
          void handOffActiveTab(msg.sessionId).then(sendResponse, () =>
            sendResponse({ ok: false, errorCode: 'no_active_tab', error: 'Could not read the active tab.' }));
          return true;
        }
        return false;
      }));
    }

    await restoring;
    if (attachedTabs.size > 0) ensureNativeConnection();
  }

  function readPopupStatus() {
    return {
      connected,
      ...(machineLabel ? { machineLabel } : {}),
      ...(connectionErrorCode ? { errorCode: connectionErrorCode } : {}),
      supportsCdpAutomation,
      attachedCount: attachedTabs.size,
      groups: describeTabGroups(),
      consoleErrorCount: tabConsoleErrors.get(popupTabId)?.length ?? 0,
      agentPointerVisible,
    };
  }

  return {
    init,
    handleNativeMessage,
    triggerActiveTabCapture,
    disconnect: disconnectNativePort,
    getAttachedTabs: () => new Map(attachedTabs),
    isConnected: () => connected,
  };
}

if (typeof globalThis.chrome !== 'undefined' && globalThis.chrome?.runtime?.id) {
  const controller = createExtensionController(globalThis.chrome);
  void controller.init();
}
