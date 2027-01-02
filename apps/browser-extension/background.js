import { createAgentPointerRenderer } from './agentPointer.js';
import { runActiveTabCapture } from './capture.js';
import { readBrowserTabGroupStatus } from './tabGroupStatus.js';

export const NATIVE_HOST_NAME = 'dev.happier.browser';
export const KEEPALIVE_ALARM_NAME = 'happier-debugger-keepalive';
export const RECONNECT_ALARM_NAME = 'happier-reconnect';
const TAB_GROUP_RECENT_STEP_MS = 60_000;
const STORAGE_SESSION_KEY = 'happierAttachedTabsV1';
// A tab ID is unique within this browser session. Its flag outlives debugger attachments.
const CONFIDENTIAL_TAB_KEY_PREFIX = 'happierConfidentialTab:';
const confidentialTabKey = (tabId) => CONFIDENTIAL_TAB_KEY_PREFIX + tabId;
const AGENT_POINTER_STORAGE_KEY = 'happierShowAgentPointer';
/** `true` from a connection until the person presses Disconnect, then `false` until they press Reconnect. */
const STAY_CONNECTED_STORAGE_KEY = 'happierStayConnected';
const CHUNK_THRESHOLD_BYTES = 900 * 1024;
const CHUNK_DATA_CHARS = 600 * 1024;
const MAX_CONSOLE_ERRORS_PER_TAB = 50;
const CDP_COMMAND_INTERRUPTED_BY_DETACH = 'Detached while handling command.';

const BLOCKED_NAVIGATION_URL_MESSAGE = 'Only http:, https:, and about:blank URLs are allowed.';
// BEGIN GENERATED browser CDP policy
const BLOCKED_CDP_DOMAIN_PREFIXES                    = [
  'Browser.',
  'Target.',
  'SystemInfo.',
];

const BLOCKED_CDP_EXACT_METHODS = new Set        ([
  'Network.getCookies',
  'Network.getAllCookies',
  'Storage.getCookies',
]);

const ALLOWED_NAVIGATION_SCHEMES = new Set        (['http:', 'https:']);

function isAllowedExtensionNavigationUrl(rawUrl         )          {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.toLowerCase() === 'about:blank') return true;
  try {
    const parsed = new URL(trimmed);
    return ALLOWED_NAVIGATION_SCHEMES.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

function isValidCdpMethodShape(method         )                   {
  if (typeof method !== 'string') return false;
  if (/\s/.test(method)) return false;
  const dotIndex = method.indexOf('.');
  if (dotIndex <= 0 || dotIndex === method.length - 1) return false;
  return true;
}

function evaluateExtensionCdpPolicy(input


  )                             {
  const { method, params } = input;

  if (!isValidCdpMethodShape(method)) {
    return {
      allowed: false,
      code: 'cdp_method_blocked',
      reason: 'CDP method name is empty or malformed.',
    };
  }

  if (BLOCKED_CDP_EXACT_METHODS.has(method) || BLOCKED_CDP_DOMAIN_PREFIXES.some(prefix => method.startsWith(prefix))) {
    return {
      allowed: false,
      code: 'cdp_method_blocked',
      reason: `CDP method "${method}" is unconditionally blocked on the user-browser extension bridge.`,
    };
  }

  if (method === 'Page.navigate') {
    const rawUrl = params && typeof params === 'object' && 'url' in params ? params.url : undefined;
    if (!isAllowedExtensionNavigationUrl(rawUrl)) {
      return {
        allowed: false,
        code: 'url_scheme_blocked',
        reason: 'Page.navigate URL must use http:, https:, or about:blank.',
      };
    }
  }

  return { allowed: true };
}
// END GENERATED browser CDP policy

export const isAllowedNavigationUrl = isAllowedExtensionNavigationUrl;

export function isAllowedCdpCommand(method, params) {
  return evaluateExtensionCdpPolicy({ method, params });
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
  const pointer = createAgentPointerRenderer(chromeApi);
  const clearPointerOverlay = pointer.clear;
  const showPointerOverlay = pointer.show;
  // The persisted ownerSessionId is a Browser group key. sessionId belongs to CDP.
  /** @type {Map<number, { tabId: number, targetId: string, sessionId: string, ownerSessionId: string, attachmentId?: string, viewId: string, captureSessionId?: string, groupId: number, mine: boolean, suspended?: 'setup' | 'move' | 'departure' }>} */
  const attachedTabs = new Map();
  /** @type {Map<number, Promise<void> | null>} A write to settle before attaching, or a flag restored from storage. */
  const confidentialTabs = new Map();
  /** Attach requests per tab, oldest first. A pending creation has a key until Chrome assigns its tab ID. */
  const tabsBeingAttached = new Map();
  const pausedTabs = new Map();
  /**
   * Everything the popup and the app show about a group is decided here, next to Chrome's own events.
   * @type {Map<string, { groupId?: number, sessionLabel: string, captureSessionId?: string, captureSessionServerId?: string, color?: string,
   *   skippedTabs: Map<number, { tabId: number, title: string, reason: 'browser_page' | 'policy' | 'daemon_unavailable' }>,
   *   lastStepTabId?: number,
   *   lastStep?: { kind: 'click' | 'type' | 'scroll' | 'open', target?: string, at: number } }>}
   */
  let sessionGroups = new Map();
  /** @type {Map<string, { total: number, parts: Array<string | undefined>, received: number }>} */
  const inboundChunks = new Map();
  /** @type {Map<number, { entries: Array<Record<string, unknown>>, truncated: boolean }>} */
  const tabConsoleErrors = new Map();
  /** @type {Map<string, (ack: Record<string, unknown>) => void>} */
  const pendingPopupAcks = new Map();
  /** @type {Map<string, (ack: { allowed: boolean } | null) => void>} */
  const pendingDragInAcks = new Map();
  let unscopedSessionSeq = 0;
  let popupRequestSeq = 0;
  let dragInSeq = 0;

  function tabTargetId(tabId) {
    return `tab-${tabId}`;
  }

  function resolveOwnerSessionId(sessionId) {
    if (typeof sessionId === 'string' && sessionId.trim()) {
      return sessionId.trim();
    }
    unscopedSessionSeq += 1;
    return `unscoped-session-${unscopedSessionSeq}`;
  }

  function recordTabConsoleError(tabId, entry) {
    let errors = tabConsoleErrors.get(tabId);
    if (!errors) {
      errors = { entries: [], truncated: false };
      tabConsoleErrors.set(tabId, errors);
    }
    const { entries } = errors;
    const previousCount = entries.length;
    entries.push(entry);
    if (entries.length > MAX_CONSOLE_ERRORS_PER_TAB) {
      entries.shift();
      errors.truncated = true;
    }
    if (tabId === popupTabId && entries.length !== previousCount) publishPopupStatus();
  }

  function clearNavigationConsoleErrors(tabId) {
    if (tabConsoleErrors.delete(tabId) && tabId === popupTabId) publishPopupStatus();
  }

  let nativePort = null;
  let stayConnected;
  let connected = false;
  let connectionErrorCode;
  let machineLabel;
  let popupOperations = 0;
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
    const paused = [...pausedTabs.values()]
      .filter(({ tabId }) => !attachedTabs.has(tabId))
      .map(({ sessionId, targetId, ...groupMember }) => groupMember);
    // The group's name and Session, not the ones a single tab was opened with: a tab opened without them must not
    // take them away after a restart.
    const skipped = [...sessionGroups].flatMap(([ownerSessionId, group]) =>
      [...group.skippedTabs.values()]
        .filter(({ tabId }) => !attachedTabs.has(tabId))
        .map(({ tabId, reason }) => ({ tabId, ownerSessionId, groupId: group.groupId, skipReason: reason })),
    );
    const attached = [...attachedTabs.values()].map(record => {
      const attachment = tabsBeingAttached.get(record.tabId)?.[0];
      // Another tab can save while this transfer is waiting for its own storage reply.
      return attachment?.signal.aborted ? record : attachment?.replacement ?? record;
    });
    const entries = [...attached, ...paused, ...skipped].map(({ suspended, ...entry }) => {
      const group = sessionGroups.get(entry.ownerSessionId);
      return { ...entry, sessionLabel: group?.sessionLabel, captureSessionId: group?.captureSessionId,
        captureSessionServerId: group?.captureSessionServerId };
    });
    await chromeApi.storage.session.set({ [STORAGE_SESSION_KEY]: entries });
  }

  async function persistDetachedTabs() {
    try {
      await persistAttachedTabs();
    } catch {
      console.warn('Happier could not update the browser session attachment inventory.');
    }
  }

  function markConfidentialTab(tabId) {
    const existing = confidentialTabs.get(tabId);
    if (existing !== undefined) return existing;
    const persisted = chromeApi.storage.session.set({ [confidentialTabKey(tabId)]: true }).catch(error => {
      // Keep the in-memory hold while letting the next explicit attempt persist it.
      if (confidentialTabs.get(tabId) === persisted) confidentialTabs.set(tabId, undefined);
      throw error;
    });
    confidentialTabs.set(tabId, persisted);
    return persisted;
  }

  async function restoreAttachedTabs() {
    if (!chromeApi.storage?.session) return;
    const data = await chromeApi.storage.session.get(null);
    for (const [key, value] of Object.entries(data)) {
      if (value === true && key.startsWith(CONFIDENTIAL_TAB_KEY_PREFIX)) {
        confidentialTabs.set(Number(key.slice(CONFIDENTIAL_TAB_KEY_PREFIX.length)), null);
      }
    }
    const entries = Array.isArray(data?.[STORAGE_SESSION_KEY]) ? data[STORAGE_SESSION_KEY] : [];
    const skipped = new Map();
    attachedTabs.clear();
    pausedTabs.clear();
    sessionGroups.clear();
    for (const entry of entries) {
      if (entry && typeof entry.tabId === 'number') {
        if (entry.skipReason) {
          skipped.set(entry.tabId, entry);
        } else {
          // A paused member has its group and view, but no live debugger session.
          if (entry.sessionId) attachedTabs.set(entry.tabId, entry);
          else pausedTabs.set(entry.tabId, { ...entry, targetId: entry.targetId ?? tabTargetId(entry.tabId) });
        }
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
            captureSessionServerId: entry.captureSessionServerId,
            skippedTabs: new Map(),
            lastStepTabId: undefined,
          });
        }
      }
    }
    const storedCount = attachedTabs.size + pausedTabs.size;
    const liveGroups = await Promise.all([...sessionGroups].map(async ([ownerSessionId, group]) => ({
      ownerSessionId, group, members: await chromeApi.tabs.query({ groupId: group.groupId }),
    })));
    await readGroupColors();
    const actualGroupByTab = new Map(liveGroups.flatMap(({ group, members }) => members
      .filter(tab => tab.groupId === group.groupId).map(tab => [tab.id, tab.groupId])));
    for (const inventory of [attachedTabs, pausedTabs]) {
      for (const [tabId, record] of inventory) {
        if (actualGroupByTab.get(tabId) !== record.groupId) inventory.delete(tabId);
      }
    }
    // A native group survives Cancel and Detach all, even if saving the new inventory failed.
    // Ask Chrome for a reply on this extension's debugger session before restoring live ownership.
    await Promise.all([...attachedTabs.keys()].map(async (tabId) => {
      const confirmed = await chromeApi.debugger?.sendCommand({ tabId }, 'Target.getTargetInfo', {})
        .then(() => true, () => false);
      if (!confirmed) attachedTabs.delete(tabId);
    }));
    for (const { ownerSessionId, group, members } of liveGroups) {
      for (const tab of members) {
        if (tab.groupId !== group.groupId || attachedTabs.has(tab.id) || pausedTabs.has(tab.id)) continue;
        const entry = skipped.get(tab.id);
        if (entry?.ownerSessionId === ownerSessionId && entry.groupId === tab.groupId) {
          skipTab(group, tab, entry.skipReason);
          skipped.delete(tab.id);
        } else if (!isAllowedNavigationUrl(tab.url)) {
          skipTab(group, tab, 'browser_page');
        }
      }
    }
    if (attachedTabs.size + pausedTabs.size !== storedCount || skipped.size > 0) await persistDetachedTabs();
    syncKeepaliveAlarm();
  }

  function syncKeepaliveAlarm() {
    if (!chromeApi.alarms) return;
    if (attachedTabs.size > 0) {
      chromeApi.alarms.create(KEEPALIVE_ALARM_NAME, { periodInMinutes: 1 });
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
    connected = nextConnected;
    connectionErrorCode = errorCode;
    machineLabel = nextMachineLabel;
    publishPopupStatus();
  }

  function publishPopupStatus() {
    publishToolbarDot();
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

  // The governing lab's toolbar dot colours. Chrome draws a badge with a blank text as a small dot.
  const TOOLBAR_DOT_COLORS = { live: '#34C759', offline: '#747775', paused: '#E37400', skipped: '#D93025' };
  // Unknown until the first write: Chrome keeps the badge when it stops the worker, so an earlier dot may still show.
  let toolbarDot;

  function publishToolbarDot() {
    const groups = describeTabGroups();
    // None without a group: the worker drops its idle connection, so being disconnected says nothing on its own.
    let next = null;
    if (groups.length > 0) {
      next = connected ? 'live' : 'offline';
      if (connected) {
        const now = Date.now();
        for (const group of groups) {
          const status = readBrowserTabGroupStatus(group, now);
          if (status === 'paused') {
            next = status;
            break;
          }
          if (status === 'skipped') next = status;
        }
      }
    }
    if (next === toolbarDot || !chromeApi.action?.setBadgeText) return;
    toolbarDot = next;
    if (next) void Promise.resolve(chromeApi.action.setBadgeBackgroundColor?.({ color: TOOLBAR_DOT_COLORS[next] })).catch(() => {});
    void Promise.resolve(chromeApi.action.setBadgeText({ text: next ? ' ' : '' })).catch(() => {});
  }

  function skipTab(group, tab, reason) {
    // Chrome names a page without a title after its address, which may hold the filled text.
    const title = (!confidentialTabs.has(tab.id) && typeof tab.title === 'string' && tab.title.trim()) || 'new';
    group.skippedTabs.set(tab.id, { tabId: tab.id, title, reason });
  }

  function unskipTab(tabId) {
    let removed = false;
    for (const group of sessionGroups.values()) removed = group.skippedTabs.delete(tabId) || removed;
    return removed;
  }

  function findSessionGroupById(groupId) {
    for (const [browserSessionId, group] of sessionGroups) {
      if (group.groupId === groupId) return { browserSessionId, group };
    }
  }

  /** Only groups with registered members appear in the popup or native status. */
  function listOpenGroups() {
    return [...sessionGroups].flatMap(([browserSessionId, group]) => {
      const inGroup = (record) => record.ownerSessionId === browserSessionId && record.groupId === group.groupId;
      const pausedTabCount = [...pausedTabs.values()].filter(inGroup).length;
      const tabCount = [...attachedTabs.values()].filter(inGroup).length + pausedTabCount + group.skippedTabs.size;
      return tabCount > 0 ? [{ browserSessionId, group, pausedTabCount, tabCount }] : [];
    });
  }

  function describeTabGroups(includeSessionHome = false) {
    const groups = [];
    for (const { browserSessionId, group, pausedTabCount, tabCount } of listOpenGroups()) {
      groups.push({
        browserSessionId,
        groupId: group.groupId,
        title: formatGroupTitle(group.sessionLabel),
        ...(group.captureSessionId ? { sessionId: group.captureSessionId } : {}),
        ...(includeSessionHome && group.captureSessionServerId ? { sessionServerId: group.captureSessionServerId } : {}),
        tabCount,
        ...(group.color ? { color: group.color } : {}),
        ...(pausedTabCount ? { pausedTabCount } : {}),
        ...(group.skippedTabs.size ? { skippedTabs: [...group.skippedTabs.values()] } : {}),
        ...(group.lastStep ? { lastStep: group.lastStep } : {}),
      });
    }
    return groups;
  }

  /** Chrome 145 can change a colour without `tabGroups.onUpdated`. Reconcile the groups being viewed or used. */
  async function readGroupColors(groups = listOpenGroups().map(({ group }) => group)) {
    let changed = false;
    await Promise.all([...groups].map(async (group) => {
      // The group may have closed meanwhile; its tabs then report their own removal.
      const color = (await chromeApi.tabGroups?.get(group.groupId).catch(() => null))?.color;
      if (!color || color === group.color) return;
      group.color = color;
      changed = true;
    }));
    return changed;
  }

  function followGroupColors(groups) {
    void readGroupColors(groups).then((changed) => { if (changed) publishTabGroups(); });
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
    if (!group || group.groupId !== record.groupId) return;
    // Typing in another tab starts a new step even when this group was already typing.
    if (kind === 'type' && group.lastStepTabId === record.tabId
      && group.lastStep?.kind === kind && group.lastStep.target === target
      && Date.now() - group.lastStep.at < TAB_GROUP_RECENT_STEP_MS) return;
    group.lastStepTabId = record.tabId;
    group.lastStep = { kind, ...(target ? { target } : {}), at: Date.now() };
    followGroupColors([group]);
    publishTabGroups();
  }

  async function rememberStayConnected(stay) {
    stayConnected = stay;
    try {
      await chromeApi.storage?.local?.set({ [STAY_CONNECTED_STORAGE_KEY]: stay });
      return true;
    } catch {
      console.warn('Happier could not save the browser connection choice.');
      return false;
    }
  }

  async function saveStartupConnection() {
    const port = nativePort;
    const saved = await rememberStayConnected(true);
    if (nativePort === port && connected) {
      const errorCode = saved ? undefined : 'connection_save_failed';
      if (connectionErrorCode !== errorCode) {
        connectionErrorCode = errorCode;
        publishPopupStatus();
      }
    }
    return saved;
  }

  function disconnectNativePort(errorCode) {
    // A lost connection is usually a daemon restart: try once more, never in a loop.
    if (connected && errorCode && supportsCdpAutomation) {
      chromeApi.alarms?.create(RECONNECT_ALARM_NAME, { delayInMinutes: 1 });
    }
    const port = nativePort;
    nativePort = null;
    setConnectionStatus(false, errorCode);
    inboundChunks.clear();
    withdrawPendingTabAttachments();
    settleAllPendingPopupAcks('daemon_unavailable', 'Happier daemon is unavailable.');
    settleAllPendingDragInAcks();
    try {
      port?.disconnect?.();
    } catch {
      // Already disconnected.
    }
  }

  function stopConnecting() {
    const saved = rememberStayConnected(false);
    void chromeApi.alarms?.clear(RECONNECT_ALARM_NAME);
    disconnectNativePort();
    return saved;
  }

  /** An Agent can only reach a connected browser, so only a capture-only one lets go when its popup closes. */
  function releaseIdleNativeConnection() {
    if (supportsCdpAutomation || popupPorts.size > 0 || popupOperations > 0 || !nativePort) return;
    disconnectNativePort();
  }

  async function runPopupOperation(operation) {
    // The element picker intentionally closes the popup before the native delivery starts.
    popupOperations += 1;
    try {
      return await operation();
    } finally {
      popupOperations -= 1;
      releaseIdleNativeConnection();
    }
  }

  function ensureNativeConnection() {
    if (nativePort) return nativePort;
    // After Disconnect, only Reconnect connects again.
    if (stayConnected === false || !chromeApi.runtime?.connectNative) return null;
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
        confidentialText: supportsCdpAutomation && Boolean(chromeApi.storage?.session),
        activeTabCapture: true,
      },
      // Reconnect keeps the original address during a move. The worker refuses its commands until rollback.
      attachedTabs: [...attachedTabs.values()]
        .filter(record => !record.suspended || record.suspended === 'move').map(describeAttachedTab),
      pausedAttachmentIds: [...pausedTabs.values()].flatMap(({ attachmentId }) => attachmentId ? [attachmentId] : []),
      tabGroups: describeTabGroups(),
      extensionVersion: chromeApi.runtime.getManifest?.().version ?? '0.1.0',
    });

    return port;
  }

  const daemonUnavailable = { ok: false, errorCode: 'daemon_unavailable', error: 'Happier daemon is unavailable.' };

  function connect() {
    let port;
    try {
      port = ensureNativeConnection();
    } catch {
      disconnectNativePort('daemon_unavailable');
    }
    return port
      ? { ok: true }
      : daemonUnavailable;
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

  function assertSessionTabGroupLifecycle(groups) {
    if (groups !== sessionGroups) throw new EndedTabAttachment('user_revoked');
  }

  function hasPendingTabAttachment(ownerSessionId) {
    return [...tabsBeingAttached.values()].some(queue => queue.some(operation =>
      operation.groups === sessionGroups
      && (ownerSessionId === undefined || operation.ownerSessionId === ownerSessionId)));
  }

  function beginTabAttachment(key, requestId, groups, ownerSessionId) {
    const queue = tabsBeingAttached.get(key) ?? [];
    const previous = queue.at(-1)?.done;
    let finish;
    const done = new Promise((resolve) => { finish = resolve; });
    const controller = new AbortController();
    const operation = {
      requestId, controller, signal: controller.signal, done, groups, ownerSessionId, previous,
      groupId: undefined, editingGroup: false,
      bindCreatedTab(tabId) {
        if (tabsBeingAttached.has(tabId) || attachedTabs.has(tabId) || pausedTabs.has(tabId)) {
          throw new EndedTabAttachment('group_exit');
        }
        tabsBeingAttached.delete(key);
        key = tabId;
        tabsBeingAttached.set(key, queue);
      },
      finish() {
        queue.splice(queue.indexOf(operation), 1);
        if (!queue.length) tabsBeingAttached.delete(key);
        if (groups === sessionGroups) {
          finishSessionGroupSetup(ownerSessionId);
          if (!hasPendingTabAttachment()) publishPopupStatus();
        }
        finish();
      },
    };
    const wasPending = hasPendingTabAttachment();
    queue.push(operation);
    tabsBeingAttached.set(key, queue);
    if (!wasPending && groups === sessionGroups) publishPopupStatus();
    return operation;
  }

  function withdrawPendingTabAttachments() {
    for (const queue of tabsBeingAttached.values()) {
      for (const operation of queue) operation.controller.abort(new EndedTabAttachment('user_revoked'));
    }
  }

  function matchesCreatedTabSnapshot(created, current) {
    const url = created.pendingUrl || created.url;
    return current.groupId === -1 && current.pinned === false
      && current.active === created.active && current.highlighted === (created.highlighted ?? false)
      && typeof created.lastAccessed === 'number' && current.lastAccessed === created.lastAccessed
      && current.windowId === created.windowId && current.index === created.index
      && Boolean(url) && (current.pendingUrl || current.url) === url;
  }

  async function closeUntouchedCreatedTab(created, attachment) {
    const { id } = created;
    // A group change observed while Chrome was editing can have been suppressed.
    const current = await chromeApi.tabs.get(id).catch(() => null);
    if (attachment) {
      assertSessionTabGroupLifecycle(attachment.groups);
      if (attachment.signal.reason instanceof EndedTabAttachment) throw attachment.signal.reason;
      if (pausedTabs.has(id)) throw new EndedTabAttachment('user_revoked');
      if (!current) return;
      const stillOwned = attachment.groupId === undefined
        ? matchesCreatedTabSnapshot(created, current)
        : current.groupId === attachment.groupId;
      if (!stillOwned) throw new EndedTabAttachment('group_exit');
    } else {
      // A withdrawn create was never bound. Leave it if it could have been used or claimed.
      if (!current || tabsBeingAttached.has(id) || attachedTabs.has(id) || pausedTabs.has(id)
        || created.active !== false || current.highlighted !== false
        || !matchesCreatedTabSnapshot(created, current)) return;
    }
    await chromeApi.tabs.remove(id).catch(() => {
      // Cleanup never replaces the original open failure.
    });
  }

  async function editAttachmentGroup(attachment, edit) {
    attachment.editingGroup = true;
    try {
      return await edit();
    } finally {
      attachment.editingGroup = false;
    }
  }

  async function joinExistingNativeGroup(groupTab, groupId) {
    try {
      return await groupTab(groupId);
    } catch (error) {
      // Chrome removes a native group when it loses its last tab. Only that case permits replacement.
      const members = await chromeApi.tabs.query({ groupId });
      if (members.length > 0) throw error;
      return undefined;
    }
  }

  async function ensureSessionTabGroup(tabId, ownerSessionId, { sessionLabel, captureSessionId, captureSessionServerId }, attachment, onGrouped) {
    const { groups } = attachment;
    const groupTab = (groupId) => editAttachmentGroup(attachment, () =>
      chromeApi.tabs.group({ tabIds: [tabId], ...(groupId !== undefined ? { groupId } : {}) }));
    const grouped = (id) => {
      attachment.groupId = id;
      onGrouped?.(id);
    };
    assertSessionTabGroupLifecycle(groups);
    const existing = groups.get(ownerSessionId);
    const existingGroupId = existing?.groupId;
    let groupId;
    if (typeof existingGroupId === 'number') {
      groupId = await joinExistingNativeGroup(groupTab, existingGroupId);
      if (typeof groupId === 'number') grouped(groupId);
      assertSessionTabGroupLifecycle(groups);
    }
    if (typeof groupId !== 'number') {
      groupId = await groupTab();
      grouped(groupId);
      // Another first page of this Session may have opened its group meanwhile; they share that one.
      assertSessionTabGroupLifecycle(groups);
      const opened = groups.get(ownerSessionId)?.groupId;
      if (typeof opened === 'number' && opened !== existingGroupId) {
        groupId = await groupTab(opened);
        grouped(groupId);
      }
    }
    assertSessionTabGroupLifecycle(groups);
    const current = groups.get(ownerSessionId);
    if (groupId === existingGroupId && current?.groupId !== existingGroupId) throw new EndedTabAttachment('user_revoked');
    // A page without a name keeps the name of the group it actually joined.
    const label = (typeof sessionLabel === 'string' && sessionLabel.trim()) || current?.sessionLabel || 'session';
    const previousServerId = !captureSessionId || captureSessionId === current?.captureSessionId
      ? current?.captureSessionServerId : undefined;
    const group = {
      ...(current ?? { skippedTabs: new Map(), provisional: true }), groupId, sessionLabel: label,
      ...(current?.groupId === groupId ? {} : { lastStep: undefined, lastStepTabId: undefined }),
      captureSessionId: captureSessionId || current?.captureSessionId,
      captureSessionServerId: (typeof captureSessionServerId === 'string' && captureSessionServerId.trim()) || previousServerId,
    };
    groups.set(ownerSessionId, group);
    // Chrome picks the colour of a new group and the person may change it; Happier only names the group.
    const native = await chromeApi.tabGroups?.update(groupId, { title: formatGroupTitle(label) });
    assertSessionTabGroupLifecycle(groups);
    group.color = native?.color;
    return groupId;
  }


  async function restoreAttachmentGroup(tabId, previousGroupId, source, attachment) {
    const { groups } = attachment;
    if (previousGroupId < 0) {
      await editAttachmentGroup(attachment, () => chromeApi.tabs.ungroup(tabId));
      return;
    }
    const groupTab = (groupId) => editAttachmentGroup(attachment, () => chromeApi.tabs.group({ tabIds: [tabId], groupId }));
    if (groups !== sessionGroups) {
      const restored = await joinExistingNativeGroup(groupTab, previousGroupId);
      if (restored === undefined && await readTabInGroup(tabId, attachment.groupId)) {
        await editAttachmentGroup(attachment, () => chromeApi.tabs.ungroup(tabId));
      }
      return;
    }
    const original = source && groups.get(source.ownerSessionId);
    if (attachedTabs.get(tabId) !== source || original?.groupId !== previousGroupId) {
      await groupTab(previousGroupId);
      return;
    }
    // A transfer can have taken the last tab from Alpha. Reuse its Session group and attachment address.
    await ensureSessionTabGroup(tabId, source.ownerSessionId, original, attachment, groupId => {
      if (attachedTabs.get(tabId) === source) source.groupId = groupId;
    });
    publishTabGroups();
    await persistAttachedTabs();
  }

  async function rollBackNativeAttachmentGroup(tabId, assignedGroupId, previousGroupId, source, attachment) {
    let current = await chromeApi.tabs.get(tabId).catch(() => null);
    if (current && current.groupId === assignedGroupId && current.groupId !== previousGroupId) {
      try {
        await restoreAttachmentGroup(tabId, previousGroupId, source, attachment);
      } catch {
        // Chrome may refuse rollback. Reconcile what is actually attached below.
      }
      current = await chromeApi.tabs.get(tabId).catch(() => null);
    }
    return current;
  }

  async function reconcileAttachmentGroup(tabId, assignedGroupId, previousGroupId, source, attachment) {
    if (attachment.groups !== sessionGroups) return;
    const current = await rollBackNativeAttachmentGroup(tabId, assignedGroupId, previousGroupId, source, attachment);
    const paused = pausedTabs.get(tabId);
    if (paused && current?.groupId !== paused.groupId) {
      departPausedTab(paused, current ? 'group_exit' : 'tab_closed');
    }
    if (!source || attachedTabs.get(tabId) !== source) return;
    if (current?.groupId === source.groupId) {
      delete source.suspended;
    } else {
      await detachTabRecord(tabId, { reason: current ? 'group_exit' : 'tab_closed' });
    }
  }

  async function readTabInGroup(tabId, groupId) {
    const tab = await chromeApi.tabs.get(tabId).catch(() => null);
    return tab?.groupId === groupId ? tab : null;
  }

  async function assertAttachmentMembership(tabId, groupId, attachment) {
    attachment.signal.throwIfAborted();
    assertSessionTabGroupLifecycle(attachment.groups);
    const current = await readTabInGroup(tabId, groupId);
    attachment.signal.throwIfAborted();
    if (!current) throw new EndedTabAttachment('group_exit');
    return current;
  }

  async function transferAttachedTab(source, { ownerSessionId, groupId, viewId, captureSessionId }, attachment) {
    // The debugger stays attached to the same tab. An Attach in its existing group keeps its address.
    const sameGroup = source.ownerSessionId === ownerSessionId && source.groupId === groupId;
    const attachmentId = sameGroup ? source.attachmentId : crypto.randomUUID();
    const record = {
      tabId: source.tabId, targetId: source.targetId, sessionId: source.sessionId, attachmentId,
      ownerSessionId, groupId, mine: false,
      viewId: sameGroup ? source.viewId : (typeof viewId === 'string' && viewId.trim()) || `ext-view-${attachmentId}`,
      ...(captureSessionId ? { captureSessionId } : {}),
    };
    attachment.signal.throwIfAborted();
    if (attachedTabs.get(source.tabId) !== source) throw new EndedTabAttachment('debugger_detached');
    attachment.replacement = record;
    try {
      await persistAttachedTabs();
      await assertAttachmentMembership(source.tabId, groupId, attachment);
      if (attachedTabs.get(source.tabId) !== source) throw new EndedTabAttachment('debugger_detached');
    } catch (error) {
      delete attachment.replacement;
      await persistDetachedTabs();
      throw error;
    }
    delete attachment.replacement;
    attachedTabs.set(source.tabId, record);
    if (!sameGroup) publishDetachedTab(source, 'group_exit');
    publishTabGroups();
    return record;
  }

  async function setAgentPointerVisible(visible) {
    await chromeApi.storage.local.set({ [AGENT_POINTER_STORAGE_KEY]: visible });
    agentPointerVisible = visible;
    if (!visible) await Promise.all([...attachedTabs.keys()].map(clearPointerOverlay));
    publishPopupStatus();
  }


  class EndedTabAttachment extends Error {
    constructor(code) {
      super(code === 'group_exit' ? 'Tab left its Happier session group.' : code === 'user_revoked'
        ? 'Browser debugger access was cancelled.'
        : 'Browser debugger is no longer attached.');
      this.code = code;
    }
  }

  async function attachDebuggerToTab({
    tabId, ownerSessionId, viewId, captureSessionId, groupId, mine, attachmentId = crypto.randomUUID(), attachment,
    retryConfidentialMark,
  }) {
    const { signal, groups } = attachment;
    if (confidentialTabs.has(tabId)) {
      const persisted = retryConfidentialMark ? markConfidentialTab(tabId) : confidentialTabs.get(tabId);
      if (persisted === undefined) throw new Error('The browser could not persist the confidential tab marker.');
      await persisted;
    }
    signal.throwIfAborted();
    assertSessionTabGroupLifecycle(groups);
    await chromeApi.debugger.attach({ tabId }, '1.3');
    // Recorded before anything else is awaited: from here on Chrome can report Cancel or a move for this tab.
    const targetId = tabTargetId(tabId);
    const sessionId = `ext-tab-${tabId}`;
    const record = {
      tabId,
      targetId,
      attachmentId,
      sessionId,
      ownerSessionId,
      viewId: (typeof viewId === 'string' && viewId.trim()) || `ext-view-${attachmentId}`,
      ...(captureSessionId ? { captureSessionId } : {}),
      groupId,
      mine: Boolean(mine),
      suspended: 'setup',
    };
    attachedTabs.set(tabId, record);
    syncKeepaliveAlarm();
    try {
      await assertAttachmentMembership(tabId, groupId, attachment);
      if (attachedTabs.get(tabId) === record) await Promise.all([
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
        // Track document commits on all attached tabs. For owned tabs, also arm beforeunload before Close needs it.
        chromeApi.debugger.sendCommand({ tabId }, 'Page.enable', {}).catch(() => {
          // Non-fatal if the Page domain is unavailable.
        }),
        persistAttachedTabs(),
      ]);
      await assertAttachmentMembership(tabId, groupId, attachment);
    } catch (error) {
      if (attachedTabs.get(tabId) === record) {
        attachedTabs.delete(tabId);
        clearNavigationConsoleErrors(tabId);
        syncKeepaliveAlarm();
        await Promise.resolve()
          .then(() => chromeApi.debugger.detach({ tabId }))
          .catch(() => {
            // Already detached.
          });
        await persistDetachedTabs();
      }
      throw error;
    }
    if (attachedTabs.get(tabId) !== record) {
      if (pausedTabs.get(tabId) === record) {
        throw new EndedTabAttachment('user_revoked');
      }
      throw new EndedTabAttachment('debugger_detached');
    }
    delete record.suspended;
    const paused = pausedTabs.get(tabId);
    pausedTabs.delete(tabId);
    if (paused && paused.attachmentId !== record.attachmentId) publishDetachedTab(paused, 'group_exit');
    unskipTab(tabId);
    publishTabGroups();
    return record;
  }

  function finishSessionGroupSetup(ownerSessionId) {
    const group = sessionGroups.get(ownerSessionId);
    if (!group?.provisional) return;
    const inGroup = member => member.ownerSessionId === ownerSessionId && member.groupId === group.groupId;
    // A setup awaiting Chrome can still fail. A live, paused, or skipped member establishes the group.
    const hasMembers = group.skippedTabs.size > 0 || [...pausedTabs.values()].some(inGroup)
      || [...attachedTabs.values()].some(member => member.suspended !== 'setup' && inGroup(member));
    if (hasMembers) delete group.provisional;
    else if (!hasPendingTabAttachment(ownerSessionId)) sessionGroups.delete(ownerSessionId);
  }

  function describeAttachedTab(record) {
    return {
      targetId: record.targetId,
      sessionId: record.sessionId,
      browserSessionId: record.ownerSessionId,
      ...(record.attachmentId ? { attachmentId: record.attachmentId } : {}),
      ...(record.viewId ? { viewId: record.viewId } : {}),
      mine: record.mine,
      ...(confidentialTabs.has(record.tabId) ? { confidentialityHeld: true } : {}),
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

  function departPausedTab(record, reason) {
    pausedTabs.delete(record.tabId);
    void Promise.resolve(reason).then(detachReason => {
      publishDetachedTab(record, detachReason);
      releaseIdleNativeConnection();
    });
    void persistDetachedTabs();
    publishTabGroups();
  }

  function publishDetachedTab(record, reason) {
    try {
      postToNativeHost({ ...describeAttachedTab(record), kind: 'tab_lifecycle', event: 'detached', reason });
    } catch {
      console.warn('Happier could not publish the browser tab detachment to the native host.');
    }
  }

  async function detachTabDebugger(tabId) {
    await clearPointerOverlay(tabId);
    await Promise.resolve()
      .then(() => chromeApi.debugger.detach({ tabId }))
      .catch(() => {
        // Already detached.
      });
  }

  async function detachTabRecord(tabId, { reason, debuggerEnded = false, skipSync = false, skipRelease = false }) {
    const record = attachedTabs.get(tabId);
    if (!record) return;

    attachedTabs.delete(tabId);
    tabConsoleErrors.delete(tabId);
    if (reason === 'user_revoked' && debuggerEnded) pausedTabs.set(tabId, record);
    if (reason) publishDetachedTab(record, reason);
    if (reason === 'debugger_detached') {
      // An ordinary tab that opened one of Chrome's own pages stays in the group, out of reach.
      const tab = await chromeApi.tabs.get(tabId).catch(() => null);
      const group = sessionGroups.get(record.ownerSessionId);
      if (tab && group && tab.groupId === group.groupId && !isAllowedNavigationUrl(tab.url)) skipTab(group, tab, 'browser_page');
    }
    if (!skipSync) {
      publishTabGroups();
      syncKeepaliveAlarm();
    }
    if (!debuggerEnded && record.suspended !== 'departure') await detachTabDebugger(tabId);

    pointer.forget(tabId);

    if (!skipSync) {
      if (!skipRelease) releaseIdleNativeConnection();
      await persistDetachedTabs();
    }
  }

  async function finishTabDeparture(record) {
    const { tabId } = record;
    await detachTabDebugger(tabId);
    const current = await chromeApi.tabs.get(tabId).catch(() => null);
    if (attachedTabs.get(tabId) !== record) return;

    const detachment = detachTabRecord(tabId, { reason: current ? 'group_exit' : 'tab_closed', debuggerEnded: true });
    const returned = current?.groupId >= 0 ? findSessionGroupById(current.groupId) : undefined;
    if (returned && !attachedTabs.has(tabId) && !tabsBeingAttached.has(tabId)) joinDraggedTab(tabId, returned, current);
    await detachment;
  }

  function findTabRecordByTargetId(targetId) {
    for (const record of attachedTabs.values()) {
      if (record.targetId === targetId) return record;
    }
    return null;
  }

  function assertCommandAttachment(record) {
    if (record.suspended || attachedTabs.get(record.tabId) !== record) throw new EndedTabAttachment('group_exit');
  }

  function isPendingDebuggerDetach(record, error) {
    // Chromium rejects pending commands before delivering onDetach. Leave the daemon
    // request pending for that lifecycle event, which carries the actual reason.
    return error === CDP_COMMAND_INTERRUPTED_BY_DETACH && attachedTabs.get(record.tabId) === record;
  }

  function debuggerDetachCause(reason) {
    return reason === 'canceled_by_user' ? 'user_revoked' : 'debugger_detached';
  }

  async function closeOwnedTab(record) {
    const { tabId } = record;
    const { onEvent: events, onDetach: detachEvents } = chromeApi.debugger;
    if (!events) return chromeApi.tabs.remove(tabId);
    let onDetach;
    const detached = new Promise(resolve => {
      onDetach = (source, reason) => {
        if (source?.tabId === tabId) resolve(debuggerDetachCause(reason));
      };
    });
    detachEvents.addListener(onDetach);
    try {
      // This browser-side query stays responsive while the page is waiting for a document.
      const preparation = chromeApi.debugger.sendCommand({ tabId }, 'Target.getTargetInfo', {}).then(
        () => undefined,
        error => isPendingDebuggerDetach(record, error instanceof Error ? error.message : String(error)) ? detached : undefined,
      );
      const cause = await Promise.race([detached, preparation]);
      if (cause) throw new EndedTabAttachment(cause);
    } finally {
      detachEvents.removeListener(onDetach);
    }
    // The person can take the tab or hand it over during that call. It is no longer ours to remove then.
    assertCommandAttachment(record);
    let beforeUnload = false;
    let onEvent;
    const dismissed = new Promise((_, reject) => {
      onEvent = (source, method, params) => {
        if (source?.tabId !== tabId) return;
        if (method === 'Page.javascriptDialogOpening') beforeUnload = params?.type === 'beforeunload';
        if (method === 'Page.javascriptDialogClosed') {
          if (beforeUnload && params?.result === false) reject(new Error('The person cancelled closing the tab.'));
          beforeUnload = false;
        }
      };
    });
    // Chromium can leave tabs.remove pending after the person cancels beforeunload.
    events.addListener(onEvent);
    try {
      await Promise.race([chromeApi.tabs.remove(tabId), dismissed]);
    } finally {
      events.removeListener(onEvent);
    }
  }

  async function handleNativeMessage(message, replyToPopup) {
    if (!message || typeof message !== 'object') return;
    if (message.kind === 'bridge_ready') {
      setConnectionStatus(true, undefined, typeof message.machineLabel === 'string' ? message.machineLabel : undefined);
      void chromeApi.alarms?.clear(RECONNECT_ALARM_NAME);
      if (supportsCdpAutomation) await saveStartupConnection();
      return;
    }
    if (message.kind === 'bridge_error') {
      if (message.code === 'browser_replaced') {
        void stopConnecting();
      } else {
        disconnectNativePort(message.code || 'daemon_unavailable');
      }
      return;
    }
    if (message.kind === 'cancel_attach_tab') {
      if (typeof message.requestId !== 'string') return;
      for (const queue of tabsBeingAttached.values()) {
        const operation = queue.find(candidate => candidate.requestId === message.requestId);
        if (operation) {
          operation.controller.abort();
          break;
        }
      }
      return;
    }
    if (message.kind === 'drag_in_ack' && typeof message.requestId === 'string') {
      const resolveAck = pendingDragInAcks.get(message.requestId);
      if (resolveAck) {
        pendingDragInAcks.delete(message.requestId);
        resolveAck(typeof message.allowed === 'boolean' ? {
          allowed: message.allowed,
          ...(typeof message.errorCode === 'string' && typeof message.error === 'string'
            ? { errorCode: message.errorCode, error: message.error }
            : {}),
        } : null);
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
                ...(message.kind === 'capture_ack' && message.details ? { details: message.details } : {}),
              },
        );
      }
      return;
    }
    connect();
    const { kind, requestId } = message;
    const origin = nativePort;

    const replyOk = (result) => {
      if (requestId && nativePort === origin) {
        postToNativeHost({ kind: 'bridge_reply', requestId, ok: true, result });
      }
      replyToPopup?.({ ok: true });
    };
    const replyError = (errorCode, error) => {
      const outcome = { ok: false, errorCode, error };
      if (requestId && nativePort === origin) {
        postToNativeHost({ kind: 'bridge_reply', requestId, ...outcome });
      }
      replyToPopup?.(outcome);
    };

    let cdpTarget;
    const confidentialText = kind === 'cdp_command' && message.method === 'Input.insertText' && message.confidential === true;
    try {
      if (kind === 'open_tab') {
        if (!supportsCdpAutomation) {
          replyError('adapter_unavailable', 'Tab-group CDP automation requires a Chromium-based browser.');
          return;
        }
        if (!isAllowedNavigationUrl(message.url)) {
          replyError('url_scheme_blocked', BLOCKED_NAVIGATION_URL_MESSAGE);
          return;
        }
        const groups = sessionGroups;
        // A legacy frame's sessionId identified the Browser group only.
        const ownerSessionId = resolveOwnerSessionId(message.browserSessionId ?? message.sessionId);
        const attachment = beginTabAttachment(Symbol(), requestId, groups, ownerSessionId);
        const captureSessionId = typeof message.captureSessionId === 'string' ? message.captureSessionId.trim() : undefined;
        let tab;
        try {
          tab = await chromeApi.tabs.create({ url: message.url, active: Boolean(message.focus) });
          if (attachment.signal.aborted || origin !== nativePort) {
            await closeUntouchedCreatedTab(tab);
            throw new EndedTabAttachment('user_revoked');
          }
          attachment.bindCreatedTab(tab.id);
          const groupId = await ensureSessionTabGroup(tab.id, ownerSessionId, {
            sessionLabel: message.sessionLabel, captureSessionId, captureSessionServerId: message.captureSessionServerId,
          }, attachment);
          const record = await attachDebuggerToTab({
            tabId: tab.id,
            ownerSessionId,
            viewId: message.viewId,
            captureSessionId,
            groupId,
            attachment,
            mine: true,
          });
          replyOk(describeAttachedTab(record));
        } catch (error) {
          assertSessionTabGroupLifecycle(groups);
          if (error instanceof EndedTabAttachment || !tab) throw error;
          await closeUntouchedCreatedTab(tab, attachment);
          throw error;
        } finally {
          attachment.finish();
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
        const groups = sessionGroups;
        const ownerSessionId = resolveOwnerSessionId(message.browserSessionId ?? message.sessionId);
        const attachment = beginTabAttachment(tabId, requestId, groups, ownerSessionId);
        const { signal } = attachment;
        const captureSessionId = typeof message.captureSessionId === 'string' ? message.captureSessionId.trim() : undefined;
        let previousGroupId = -1;
        let source;
        try {
          // A retry can arrive while the previous request is undoing its Chrome debugger attach.
          if (attachment.previous) await attachment.previous;
          signal.throwIfAborted();
          assertSessionTabGroupLifecycle(groups);
          const existingTab = await chromeApi.tabs.get(tabId).catch(() => null);
          signal.throwIfAborted();
          assertSessionTabGroupLifecycle(groups);
          if (!existingTab) {
            replyError('tab_not_found', 'That tab is no longer open.');
            return;
          }
          if (!isAllowedNavigationUrl(existingTab.url)) {
            replyError('url_scheme_blocked', BLOCKED_NAVIGATION_URL_MESSAGE);
            return;
          }
          const attached = attachedTabs.get(tabId);
          if (attached?.suspended === 'departure') throw new EndedTabAttachment('group_exit');
          source = attached;
          previousGroupId = typeof existingTab.groupId === 'number' ? existingTab.groupId : -1;
          if (source?.ownerSessionId === ownerSessionId && source.groupId === previousGroupId) {
            if (!source.mine) {
              replyOk(describeAttachedTab(source));
              return;
            }
            source.suspended = 'move';
            attachment.groupId = source.groupId;
            const record = await transferAttachedTab(source, {
              ownerSessionId, groupId: source.groupId, captureSessionId: source.captureSessionId,
            }, attachment);
            replyOk(describeAttachedTab(record));
            return;
          }
          if (source) source.suspended = 'move';
          const groupId = await ensureSessionTabGroup(tabId, ownerSessionId, {
            sessionLabel: message.sessionLabel, captureSessionId, captureSessionServerId: message.captureSessionServerId,
          }, attachment, () => signal.throwIfAborted());
          if (source) {
            const record = await transferAttachedTab(source, { ownerSessionId, groupId, viewId: message.viewId, captureSessionId }, attachment);
            replyOk(describeAttachedTab(record));
            return;
          }
          const record = await attachDebuggerToTab({
            tabId,
            ownerSessionId,
            viewId: message.viewId,
            captureSessionId,
            groupId,
            attachment,
            mine: false,
            retryConfidentialMark: true,
          });
          replyOk(describeAttachedTab(record));
        } catch (error) {
          const { groupId } = attachment;
          if (groups !== sessionGroups && groupId !== undefined) {
            // A Chrome edit can finish after Detach all. Undo the move without restoring the attachment.
            await rollBackNativeAttachmentGroup(tabId, groupId, previousGroupId, undefined, attachment);
          }
          assertSessionTabGroupLifecycle(groups);
          if (source || (groupId !== undefined
            && (pausedTabs.has(tabId) || !(error instanceof EndedTabAttachment)))) {
            await reconcileAttachmentGroup(tabId, groupId, previousGroupId, source, attachment);
          }
          throw error;
        } finally {
          attachment.finish();
        }
        return;
      }

      if (kind === 'close_tab') {
        const record = findTabRecordByTargetId(message.targetId);
        if (!record || (message.attachmentId !== undefined && record.attachmentId !== message.attachmentId)) {
          replyOk({ closed: false });
          releaseIdleNativeConnection();
          return;
        }
        if (record.suspended) throw new EndedTabAttachment('group_exit');
        // A personal tab can only be ungrouped. Keep its attachment until Chrome accepts the edit.
        let closed = false;
        try {
          if (record.mine) {
            await closeOwnedTab(record);
            closed = true;
          } else {
            await chromeApi.tabs.ungroup(record.tabId);
          }
        } catch (error) {
          if (error instanceof EndedTabAttachment) throw error;
          const tab = await chromeApi.tabs.get(record.tabId).catch(() => null);
          if (tab && (record.mine || tab.groupId === record.groupId)) {
            replyError('tab_still_open', 'Chrome refused to close or ungroup the attached tab.');
            return;
          }
        }
        if (attachedTabs.get(record.tabId) === record) {
          await detachTabRecord(record.tabId, { reason: null, skipRelease: true });
        }
        replyOk({ closed, released: describeAttachedTab(record) });
        releaseIdleNativeConnection();
        return;
      }

      if (kind === 'detach_all') {
        // Pending group opens hold the withdrawn registry. New opens keep the group's durable metadata.
        let groupsChanged = attachedTabs.size > 0 || pausedTabs.size > 0 || hasPendingTabAttachment();
        sessionGroups = new Map(sessionGroups);
        withdrawPendingTabAttachments();
        settleAllPendingDragInAcks();
        for (const paused of pausedTabs.values()) publishDetachedTab(paused, 'group_exit');
        pausedTabs.clear();
        for (const group of sessionGroups.values()) {
          // Keep the Session's name and capture destination. Its former tabs stay in their native group.
          group.groupId = undefined;
          group.color = undefined;
          group.lastStepTabId = undefined;
          group.lastStep = undefined;
          if (group.skippedTabs.size > 0) {
            group.skippedTabs.clear();
            groupsChanged = true;
          }
        }
        const detachments = [...attachedTabs.keys()].map((tabId) =>
          detachTabRecord(tabId, { reason: 'group_exit', skipSync: true }),
        );
        if (groupsChanged) publishTabGroups();
        await Promise.all(detachments);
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
        if (cdpTarget.suspended || (message.attachmentId !== undefined && cdpTarget.attachmentId !== message.attachmentId)) {
          throw new EndedTabAttachment('group_exit');
        }
        const mouse = message.method === 'Input.dispatchMouseEvent' ? message.params : undefined;
        const point = mouse ?? (message.method === 'Input.insertText' ? message.agentPointer : undefined);
        let clickTarget;
        if (Number.isFinite(point?.x) && Number.isFinite(point?.y)) {
          const pressed = mouse?.type === 'mousePressed';
          const overlayResult = agentPointerVisible
            ? await showPointerOverlay(cdpTarget.tabId, point.x, point.y, pressed)
            : { ok: true };
          clickTarget = overlayResult.target;
          if (!overlayResult.ok) {
            if (isPendingDebuggerDetach(cdpTarget, overlayResult.error)) return;
            postToNativeHost({
              kind: 'overlay_diagnostic',
              event: 'overlay_skipped',
              targetId: cdpTarget.targetId,
              sessionId: cdpTarget.sessionId,
              errorCode: 'overlay_skipped',
            });
          }
        }
        assertCommandAttachment(cdpTarget);
        if (confidentialText) {
          if (!chromeApi.storage?.session) {
            replyError('adapter_unavailable', 'Browser session storage is unavailable.');
            return;
          }
          await markConfidentialTab(cdpTarget.tabId);
          assertCommandAttachment(cdpTarget);
        }
        const result = await chromeApi.debugger.sendCommand(
          { tabId: cdpTarget.tabId },
          message.method,
          message.params || {},
        );
        if (cdpTarget.suspended || attachedTabs.get(cdpTarget.tabId) !== cdpTarget) {
          throw new EndedTabAttachment('debugger_detached');
        }
        if (message.method === 'Page.navigate') {
          if (result?.errorText) {
            replyError('bridge_command_failed', result.errorText);
            return;
          }
          recordStep(cdpTarget, 'open', new URL(message.params.url).host);
        } else if (mouse?.type === 'mousePressed') recordStep(cdpTarget, 'click', clickTarget);
        else if (mouse?.type === 'mouseWheel') recordStep(cdpTarget, 'scroll');
        else if (message.method === 'Input.insertText'
          || (message.method === 'Input.dispatchKeyEvent' && message.params?.type !== 'keyUp')) recordStep(cdpTarget, 'type');
        replyOk(confidentialText ? {} : result ?? {});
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
      replyError(error instanceof EndedTabAttachment ? error.code : 'bridge_command_failed',
        confidentialText ? 'Confidential browser input could not be completed.' : message);
    }
  }

  async function readActiveTab() {
    const [tab] = await chromeApi.tabs.query({ active: true, currentWindow: true });
    return typeof tab?.id === 'number' ? tab : undefined;
  }

  function triggerActiveTabCapture(options) {
    return runPopupOperation(() => captureActiveTab(options));
  }

  async function captureActiveTab({ mode, destination, sessionId, newSideChat }) {
    const connection = connect();
    if (!connection.ok) return connection;
    const originPort = nativePort;
    const activeTab = await readActiveTab().catch(() => undefined);
    if (!activeTab) {
      return { ok: false, errorCode: 'no_active_tab', error: 'No active tab available.' };
    }
    if (!chromeApi.scripting?.executeScript) {
      return { ok: false, errorCode: 'scripting_unavailable', error: 'Scripting API unavailable.' };
    }
    const captureMode = mode || 'tab';
    const requestId = nextPopupRequestId('capture_submit');
    const pageUnavailable = { ok: false, errorCode: 'capture_page_unavailable', error: 'Happier cannot capture this page.' };
    async function captureAndSubmit() {
      let payload;
      try {
        const result = await chromeApi.scripting.executeScript({
          target: { tabId: activeTab.id },
          func: runActiveTabCapture,
          args: [captureMode, requestId],
        });
        payload = result?.[0]?.result;
      } catch {
        return pageUnavailable;
      }

      if (!payload || typeof payload !== 'object') return pageUnavailable;
      if (captureMode === 'element' && payload.pending === true) {
        return { ok: false, errorCode: 'capture_pending', error: payload.error };
      }
      if (payload.cancelled === true) {
        return { ok: false, cancelled: true };
      }

      const isConsoleCapture = mode === 'console' || mode === 'console_errors';
      if (isConsoleCapture) {
        const recorded = tabConsoleErrors.get(activeTab.id);
        const cdpErrors = recorded?.entries ?? [];
        const pageErrors = Array.isArray(payload.errors) ? payload.errors : [];
        // Leave room for both sources when present, within the existing attachment budget.
        const httpBudget = MAX_CONSOLE_ERRORS_PER_TAB - (cdpErrors.length > 0 ? 1 : 0);
        const recentHttpErrors = pageErrors.slice(-httpBudget).reverse();
        const consoleBudget = MAX_CONSOLE_ERRORS_PER_TAB - recentHttpErrors.length;
        const recentConsoleErrors = cdpErrors.slice(-consoleBudget).reverse();
        // Keep the newest signal from each source ahead of the history that may be cut to fit.
        const combinedErrors = [
          ...recentConsoleErrors.slice(0, 1), ...recentHttpErrors.slice(0, 1),
          ...recentConsoleErrors.slice(1), ...recentHttpErrors.slice(1),
        ];
        payload = {
          ...payload,
          kind: 'console',
          errors: combinedErrors,
          errorsTruncated: recorded?.truncated === true || payload.errorsTruncated === true
            || combinedErrors.length < cdpErrors.length + pageErrors.length,
          capturedAt: Date.now(),
        };
      }

      const resolvedDestination = destination || 'active_session';
      const resolvedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
      return await submitPopupRequest(originPort, {
        kind: 'capture_submit',
        mode: isConsoleCapture ? 'console' : mode || 'tab',
        destination: resolvedDestination,
        ...(resolvedDestination === 'side_chat' && newSideChat === true ? { newSideChat: true } : {}),
        ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
        url: payload.url ?? activeTab.url,
        title: payload.title ?? activeTab.title,
        payload,
      }, requestId);
    }

    const outcome = await captureAndSubmit();
    if (captureMode === 'element' && outcome.errorCode !== 'capture_pending') {
      try {
        await chromeApi.tabs.sendMessage(activeTab.id, { kind: 'capture_result', requestId, result: outcome });
      } catch {
        // Navigation can remove the picker. It cannot change the daemon's capture result.
      }
    }
    return outcome;
  }

  function nextPopupRequestId(kind) {
    popupRequestSeq += 1;
    return `${kind}-${Date.now()}-${popupRequestSeq}`;
  }

  async function submitPopupRequest(originPort, message, requestId = nextPopupRequestId(message.kind)) {
    if (!originPort || nativePort !== originPort) return daemonUnavailable;
    const ackPromise = new Promise((resolve) => pendingPopupAcks.set(requestId, resolve));
    try {
      postToNativeHost({ ...message, requestId });
    } catch {
      pendingPopupAcks.delete(requestId);
      return daemonUnavailable;
    }
    return ackPromise;
  }

  async function handOffActiveTab(sessionId) {
    if (!supportsCdpAutomation || !connected) {
      return { ok: false, errorCode: 'adapter_unavailable', error: 'Connect a Chromium browser to Happier.' };
    }
    const originPort = nativePort;
    const activeTab = await readActiveTab();
    if (!activeTab) {
      return { ok: false, errorCode: 'no_active_tab', error: 'No active tab available.' };
    }
    return submitPopupRequest(originPort, {
      kind: 'tab_handoff', tabId: activeTab.id, title: activeTab.title, url: activeTab.url,
      ...(typeof sessionId === 'string' && sessionId.trim() ? { sessionId: sessionId.trim() } : {}),
    });
  }

  async function authorizeDragInWithDaemon({ tabId, ownerSessionId, url, signal }) {
    signal.throwIfAborted();
    if (!connected) return null;
    dragInSeq += 1;
    const requestId = `drag-in-${Date.now()}-${dragInSeq}`;
    const withdraw = () => {
      const settle = pendingDragInAcks.get(requestId);
      pendingDragInAcks.delete(requestId);
      settle?.(null);
    };
    const ackPromise = new Promise((resolve) => {
      pendingDragInAcks.set(requestId, resolve);
    });
    signal.addEventListener('abort', withdraw, { once: true });
    try {
      postToNativeHost({
        kind: 'drag_in_authorize',
        requestId,
        tabId,
        browserSessionId: ownerSessionId,
        ...(typeof url === 'string' ? { url } : {}),
      });
    } catch {
      withdraw();
    }
    try {
      return await ackPromise;
    } finally {
      signal.removeEventListener('abort', withdraw);
    }
  }

  // Cancel stops Happier in the whole browser, so one Hand back returns every paused tab of a group.
  async function handBackGroup(groupKey) {
    const paused = [...pausedTabs.values()].filter((record) => record.ownerSessionId === groupKey);
    const outcomes = [];
    for (const record of paused) {
      const outcome = await handBackTab(record);
      if (!outcome.ok && outcome.errorCode === 'user_revoked') return outcome;
      outcomes.push(outcome);
    }
    return outcomes.find((outcome) => !outcome.ok) ?? outcomes[0]
      ?? { ok: false, errorCode: 'debugger_detached', error: 'That group is no longer paused.' };
  }

  async function handBackTab(paused) {
    const tabUnavailable = { ok: false, errorCode: 'debugger_detached', error: 'That tab is no longer paused in a Happier group.' };
    if (tabsBeingAttached.has(paused.tabId)) return tabUnavailable;
    const attachment = beginTabAttachment(paused.tabId, undefined, sessionGroups, paused.ownerSessionId);
    attachment.groupId = paused.groupId;
    try {
      const tab = await assertAttachmentMembership(paused.tabId, paused.groupId, attachment);
      if (!isAllowedNavigationUrl(tab.url) || pausedTabs.get(paused.tabId) !== paused) return tabUnavailable;
      const admission = await authorizeDragInWithDaemon({
        tabId: paused.tabId,
        ownerSessionId: paused.ownerSessionId,
        url: tab.url,
        signal: attachment.signal,
      });
      attachment.signal.throwIfAborted();
      if (!admission) {
        return { ok: false, errorCode: 'daemon_unavailable', error: 'Happier daemon is unavailable.' };
      }
      if (!admission.allowed) {
        if (admission.errorCode) return { ok: false, errorCode: admission.errorCode, error: admission.error };
        return { ok: false, errorCode: 'permission_denied', error: 'Browser policy prevents Happier from taking control of this tab.' };
      }
      if (pausedTabs.get(paused.tabId) !== paused) return tabUnavailable;
      // The same attachment as before Cancel, so the tab keeps its address.
      const record = await attachDebuggerToTab({ ...paused, attachment, retryConfidentialMark: true });
      publishAttachedTab(record, tab.url);
      return { ok: true };
    } catch (error) {
      if (error instanceof EndedTabAttachment) {
        return { ok: false, errorCode: error.code, error: error.message };
      }
      return { ok: false, errorCode: 'bridge_command_failed', error: 'The browser could not return control of this tab to Happier.' };
    } finally {
      attachment.finish();
    }
  }

  /** Drag-in: the person dragged a tab into a tracked `happier · <session>` group. */
  function joinDraggedTab(tabId, { browserSessionId: ownerSessionId, group: groupInfo }, tab, source) {
    const newGroupId = groupInfo.groupId;
    const allowedUrl = isAllowedNavigationUrl(tab?.url);
    if (!source && !allowedUrl) {
      skipTab(groupInfo, tab, 'browser_page');
      publishTabGroups();
      void persistDetachedTabs();
      return;
    }
    if (source) source.suspended = 'move';
    const connection = connect();
    const attachment = beginTabAttachment(tabId, undefined, sessionGroups, ownerSessionId);
    attachment.groupId = newGroupId;
    const { groups, signal } = attachment;
    void (async () => {
      try {
        const admission = allowedUrl && connection.ok
          ? await authorizeDragInWithDaemon({ tabId, ownerSessionId, url: tab?.url, signal })
          : null;
        const currentTab = await assertAttachmentMembership(tabId, newGroupId, attachment);
        const activeGroup = groups.get(ownerSessionId);
        if (attachedTabs.get(tabId) !== source || activeGroup?.groupId !== newGroupId) return;
        if (source) {
          if (admission?.allowed) {
            const record = await transferAttachedTab(source, {
              ownerSessionId, groupId: newGroupId, captureSessionId: activeGroup.captureSessionId,
            }, attachment);
            if (attachedTabs.get(tabId) === record) publishAttachedTab(record, currentTab.url);
          } else {
            await reconcileAttachmentGroup(tabId, newGroupId, source.groupId, source, attachment);
          }
          return;
        }
        if (!admission?.allowed) {
          skipTab(activeGroup, currentTab, admission ? 'policy' : 'daemon_unavailable');
          publishTabGroups();
          await persistDetachedTabs();
          return;
        }
        const record = await attachDebuggerToTab({
          tabId,
          ownerSessionId,
          captureSessionId: activeGroup.captureSessionId,
          groupId: newGroupId,
          mine: false,
          attachment,
        });
        publishAttachedTab(record, currentTab.url ?? tab?.url);
      } catch (error) {
        if (source) {
          await reconcileAttachmentGroup(tabId, newGroupId, source.groupId, source, attachment);
          return;
        }
        if (error instanceof EndedTabAttachment || signal.aborted) return;
        // Chrome refuses some ordinary-looking pages too (its Web Store), or the tab closed meanwhile.
        const current = await chromeApi.tabs.get(tabId).catch(() => null);
        const activeGroup = groups.get(ownerSessionId);
        if (groups !== sessionGroups || signal.aborted || current?.groupId !== newGroupId || activeGroup?.groupId !== newGroupId) return;
        skipTab(activeGroup, current, 'browser_page');
        publishTabGroups();
        await persistDetachedTabs();
      } finally {
        attachment.finish();
      }
    })();
  }

  async function init() {
    if (initialized) return;
    initialized = true;
    let restored = false;
    let restoring;
    function restore() {
      restoring ??= (async () => {
        stayConnected = (await chromeApi.storage?.local?.get(STAY_CONNECTED_STORAGE_KEY))?.[STAY_CONNECTED_STORAGE_KEY];
        agentPointerVisible = (await chromeApi.storage?.local?.get(AGENT_POINTER_STORAGE_KEY))?.[AGENT_POINTER_STORAGE_KEY] !== false;
        await restoreAttachedTabs();
        restored = true;
        // Connecting settles the dot. Otherwise clear what an earlier worker left.
        if (stayConnected !== false && (attachedTabs.size > 0 || stayConnected)) connect();
        else publishToolbarDot();
        return true;
      })().catch(() => {
        restoring = undefined;
        return false;
      });
      return restoring;
    }
    const starting = restore();
    // Chrome drops the event that woke the worker unless its listener is added in the script's first turn, so every
    // listener is added now and answers once the stored tabs are back. `true` keeps a message's reply open meanwhile.
    const onceRestored = (listener, unavailable) => (...args) => {
      if (restored) return listener(...args);
      if (!restoring) return unavailable?.(...args);
      void restoring.then(ok => ok ? listener(...args) : unavailable?.(...args));
      return true;
    };

    if (chromeApi.debugger?.onDetach) {
      chromeApi.debugger.onDetach.addListener(onceRestored((source, reason) => {
        if (typeof source?.tabId !== 'number') return;
        const end = (detachReason) => detachTabRecord(source.tabId, { reason: detachReason, debuggerEnded: true });
        const cause = debuggerDetachCause(reason);
        if (cause === 'user_revoked') void end(cause);
        // Chrome says the target closed both for a closed tab and for one that moved to a page it protects.
        else void readTabEnd(source.tabId, cause).then(end);
      }));
    }

    if (chromeApi.debugger?.onEvent) {
      chromeApi.debugger.onEvent.addListener(onceRestored((source, method, params) => {
        if (typeof source?.tabId !== 'number') return;
        const record = attachedTabs.get(source.tabId);
        if (!record || record.suspended === 'departure') return;

        // Runtime.enable can replay current-document errors during setup. Pointer events still require a live or moving attachment.
        if (record.suspended !== 'setup') {
          if (method === 'Runtime.executionContextsCleared') pointer.forget(source.tabId);
          if (method === 'Runtime.executionContextCreated') pointer.created(source.tabId, params?.context);
        }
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
          clearNavigationConsoleErrors(source.tabId);
        }

        // Keep document-local facts current without publishing until the attachment is active.
        if (record.suspended) return;
        postToNativeHost({
          kind: 'cdp_event',
          sessionId: record.sessionId,
          method,
          params,
        });
      }));
    }

    if (chromeApi.tabs?.onCreated) {
      chromeApi.tabs.onCreated.addListener(onceRestored((tab) => {
        if (typeof tab.id !== 'number' || !confidentialTabs.has(tab.openerTabId)) return;
        // Remember the opener now. Group changes and explicit attachment can arrive while storage is settling.
        void markConfidentialTab(tab.id)?.catch(() => {
          // Attachment also waits for this write and will refuse if it failed.
        });
      }));
    }

    if (chromeApi.tabs?.onUpdated) {
      chromeApi.tabs.onUpdated.addListener(onceRestored((tabId, changeInfo, tab) => {
        if (!('url' in changeInfo) && !('groupId' in changeInfo)) return;
        const newGroupId = 'groupId' in changeInfo ? changeInfo.groupId : tab?.groupId;
        const attachment = tabsBeingAttached.get(tabId)?.[0];
        if (attachment?.editingGroup) return;
        if (attachment && 'groupId' in changeInfo && attachment.groupId !== undefined && newGroupId !== attachment.groupId) {
          attachment.controller.abort(new EndedTabAttachment('group_exit'));
        }
        const existing = attachedTabs.get(tabId);
        // Keep Chrome's group changes with the departure until the old debugger is gone.
        if (existing?.suspended === 'departure') return;
        // Chrome may keep the group open with tabs that Happier has never attached.
        const target = newGroupId >= 0 && !attachment
          ? findSessionGroupById(newGroupId)
          : undefined;
        if (!('groupId' in changeInfo) && target?.group.skippedTabs.get(tabId)?.reason === 'daemon_unavailable') return;
        const wasSkipped = unskipTab(tabId);
        if (wasSkipped) {
          publishTabGroups();
          void persistDetachedTabs();
        }
        // A skipped tab that now shows an ordinary page joins its group like one dragged in.
        if (!('groupId' in changeInfo) && !wasSkipped) return;
        const paused = pausedTabs.get(tabId);
        if (paused && newGroupId === paused.groupId) return;
        if (paused) departPausedTab(paused, readTabEnd(tabId, 'group_exit'));

        // Drag-out: user dragged attached tab out of its happier · <session> group. A closing tab leaves its group first too.
        if (existing && newGroupId !== existing.groupId && !attachment) {
          if (target) {
            joinDraggedTab(tabId, target, tab, existing);
          } else {
            existing.suspended = 'departure';
            // End command waits while Chrome determines whether the tab moved or closed.
            try {
              postToNativeHost({
                kind: 'tab_commands_withdrawn', targetId: existing.targetId, attachmentId: existing.attachmentId,
              });
            } catch {
              console.warn('Happier could not publish the browser tab command withdrawal to the native host.');
            }
            void finishTabDeparture(existing);
          }
          return;
        }

        if (!existing && target) joinDraggedTab(tabId, target, tab);
      }));
    }

    if (chromeApi.tabs?.onRemoved) {
      chromeApi.tabs.onRemoved.addListener(onceRestored((tabId) => {
        tabConsoleErrors.delete(tabId);
        if (confidentialTabs.delete(tabId)) {
          void chromeApi.storage.session.remove(confidentialTabKey(tabId)).catch(() => {
            console.warn('Happier could not remove a closed tab’s confidential flag.');
          });
        }
        if (unskipTab(tabId)) {
          publishTabGroups();
          void persistDetachedTabs();
        }
        const paused = pausedTabs.get(tabId);
        if (paused) {
          pausedTabs.delete(tabId);
          publishDetachedTab(paused, 'tab_closed');
          void persistDetachedTabs();
          publishTabGroups();
          releaseIdleNativeConnection();
        }
        if (attachedTabs.has(tabId)) {
          void detachTabRecord(tabId, { reason: 'tab_closed', debuggerEnded: true });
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
        }
        if (alarm?.name === RECONNECT_ALARM_NAME) connect();
      }));
    }

    // Starts this script with the browser; connecting below does the rest.
    chromeApi.runtime?.onStartup?.addListener(() => {});

    if (chromeApi.runtime?.onConnect) {
      chromeApi.runtime.onConnect.addListener((port) => {
        if (port?.name !== 'happier-popup') return;
        popupPorts.add(port);
        port.onDisconnect?.addListener(() => {
          popupPorts.delete(port);
          if (popupPorts.size === 0) popupTabId = undefined;
          releaseIdleNativeConnection();
        });
        const connectPopup = () => {
          connect();
          followGroupColors();
        };
        if (restored) connectPopup();
        else void restore().then(ok => {
          if (ok && popupPorts.has(port)) connectPopup();
        });
        void readActiveTab().catch(() => undefined).then((tab) => {
          if (!popupPorts.has(port)) return;
          popupTabId = tab?.id;
          if (restored) publishPopupStatus();
        });
      });
    }

    if (chromeApi.runtime?.onMessage) {
      const handlePopupMessage = onceRestored((msg, _sender, sendResponse) => {
        if (!msg || typeof msg !== 'object') return false;
        if (msg.kind === 'capture_picker_ready') {
          for (const port of popupPorts) {
            try { port.postMessage({ kind: 'popup_capture_ready' }); } catch { popupPorts.delete(port); }
          }
          sendResponse({ ok: true });
          return false;
        }
        if (msg.kind === 'popup_status') {
          sendResponse(readPopupStatus());
          return false;
        }
        if (msg.kind === 'popup_connect') {
          if (connected && connectionErrorCode === 'connection_save_failed') {
            void saveStartupConnection().then(ok => sendResponse({ ok }));
            return true;
          }
          if (stayConnected === false) void rememberStayConnected(null);
          sendResponse(connect());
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
          void stopConnecting().then(ok => sendResponse({ ok }));
          return true;
        }
        if (msg.kind === 'popup_detach_all') {
          void handleNativeMessage({ kind: 'detach_all' }, sendResponse);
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
          void runPopupOperation(() => handOffActiveTab(msg.sessionId)).then(sendResponse, () =>
            sendResponse({ ok: false, errorCode: 'no_active_tab', error: 'Could not read the active tab.' }));
          return true;
        }
        return false;
      }, (msg, _sender, sendResponse) => {
        if (msg?.kind === 'popup_status') sendResponse({ supportsCdpAutomation, errorCode: daemonUnavailable.errorCode });
        else if (typeof msg?.kind === 'string' && msg.kind.startsWith('popup_')) sendResponse(daemonUnavailable);
        return false;
      });
      chromeApi.runtime.onMessage.addListener((msg, sender, sendResponse) => {
        if (!restored && (msg?.kind === 'popup_connect' || msg?.kind === 'popup_detach_all')) void restore();
        return handlePopupMessage(msg, sender, sendResponse);
      });
    }

    await starting;
  }

  function readPopupStatus() {
    return {
      connected,
      connecting: nativePort !== null && !connected,
      ...(machineLabel ? { machineLabel } : {}),
      ...(connectionErrorCode ? { errorCode: connectionErrorCode } : {}),
      supportsCdpAutomation,
      attachedCount: attachedTabs.size,
      pendingAttachment: hasPendingTabAttachment(),
      groups: describeTabGroups(true),
      consoleErrorCount: tabConsoleErrors.get(popupTabId)?.entries.length ?? 0,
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
