import { readBrowserTabGroupStatus } from './tabGroupStatus.js';

const DESTINATION_STORAGE_KEY = 'happierDefaultCaptureDestination';
const SAVE_FAILURE_MESSAGE = 'Could not save that.';
const CONNECTION_SAVE_FAILURE_MESSAGE = 'Could not save this connection. After a browser restart, you will have to connect again.';
function normalizeLabel(value, fallback = 'session') {
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  return fallback;
}

const MINUTE_MS = 60_000;

function formatMinutes(minutes) {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}

function describeStep({ kind, target }) {
  if (kind === 'click') return target ? `clicked “${target}”` : 'clicked';
  if (kind === 'open') return target ? `opened ${target}` : 'opened a page';
  return kind === 'type' ? 'typed' : 'scrolled';
}

/**
 * One row per tab group, from the facts the extension worker publishes. What needs the person leads, then a
 * skipped tab, then the last observed step or its age.
 */
export function presentTabGroups(groups, now = Date.now()) {
  return (Array.isArray(groups) ? groups : []).map((group) => {
    const skipped = group.skippedTabs ?? [];
    const status = readBrowserTabGroupStatus(group, now);
    let activity = '';
    if (status === 'paused') {
      activity = 'waiting for you';
    } else if (status === 'skipped') {
      activity = skipped.length === 1 ? `skipped ${skipped[0].title}` : `skipped ${skipped.length} tabs`;
    } else if (status === 'working') {
      activity = describeStep(group.lastStep);
    } else if (group.lastStep) {
      const minutes = Math.floor((now - group.lastStep.at) / MINUTE_MS);
      activity = `last step ${formatMinutes(minutes)} ago`;
    }
    return {
      key: group.browserSessionId,
      sessionId: group.sessionId ?? null,
      ...(group.sessionServerId ? { sessionServerId: group.sessionServerId } : {}),
      label: normalizeLabel(group.title?.replace(/^happier · /, '')),
      count: group.tabCount,
      color: group.color ?? 'grey',
      status,
      activity,
      skippedCount: skipped.length,
    };
  });
}

/** What needs the person, most urgent first: a paused group to hand back, then a tab the agent had to skip. */
function presentNotices(status, groups) {
  const notices = [];
  for (const paused of groups) {
    if (paused.status !== 'paused') continue;
    notices.push({
      tone: 'amber',
      title: 'You took back control',
      body: `The agent paused in ${paused.label} and waits for you.`,
      actionLabel: 'Hand back',
      actionAriaLabel: `Hand back ${paused.label}`,
      groupKey: paused.key,
    });
  }
  for (const { skipped, alone } of (status.groups ?? []).flatMap((group) => (
    (group.skippedTabs ?? []).map((tab) => ({ skipped: tab, alone: group.tabCount === 1 }))
  ))) {
    const ownPage = skipped.reason === 'browser_page';
    const unavailable = skipped.reason === 'daemon_unavailable';
    notices.push({
      tone: 'error',
      title: ownPage ? `Can’t control the ${skipped.title} tab` : `Happier left the ${skipped.title} tab alone`,
      body: ownPage
        ? 'Your browser keeps its own pages off-limits to extensions. The agent skipped it.'
        : unavailable
          // A group ends with its last tab, so a lone one has no group left to be dragged back into.
          ? alone
            ? 'To share this tab, open another page in its group first. Then drag this tab out of the group and back in.'
            : 'To share this tab, drag it out of the group and back in while connected.'
          : 'This session isn’t allowed to control your tabs. The agent skipped it.',
      actionLabel: 'Show tab',
      tabId: skipped.tabId,
    });
  }
  return notices;
}

/** The existing CLI verb, with this copy of the extension named so the helper accepts it. */
export function setupCommand(extensionId) {
  return `happier browser bridge install --extension-ids ${extensionId}`;
}

/**
 * Derive a pure view model for the popup across connected, empty, offline,
 * policy-denied/error, paused, and Firefox capture-only states.
 */
export function derivePopupViewModel(status, ui = {}) {
  const connected = status?.connected === true;
  const supportsCdpAutomation = status?.supportsCdpAutomation !== false;
  const machineLabel = typeof status?.machineLabel === 'string' && status.machineLabel.trim()
    ? status.machineLabel.trim()
    : '';
  const groups = connected && supportsCdpAutomation ? presentTabGroups(status?.groups, ui?.now) : [];
  const consoleErrorCount = Math.max(0, Number(status?.consoleErrorCount || 0));
  const destination = ui?.destination === 'side_chat' ? 'side_chat' : 'active_session';

  let mode = 'offline';
  if (!connected) {
    mode = 'offline';
  } else if (!supportsCdpAutomation) {
    mode = 'capture_only';
  } else if (groups.length === 0) {
    mode = 'empty';
  } else {
    mode = 'groups';
  }

  let connectionText = 'Not connected';
  if (connected) {
    if (!supportsCdpAutomation) {
      connectionText = machineLabel ? `Firefox · Capture only · ${machineLabel}` : 'Firefox · Capture only';
    } else {
      connectionText = machineLabel ? `Connected · ${machineLabel}` : 'Connected';
    }
  } else if (status?.errorCode) {
    connectionText = status.errorCode === 'daemon_unavailable'
      ? 'Happier daemon is unavailable.'
      : 'Could not connect to Happier.';
  }

  let privacyText = 'Happier sees grouped tabs and what you send.';
  if (!connected) {
    privacyText = supportsCdpAutomation
      ? 'Your tab groups stay in Chrome while it’s disconnected.'
      : 'Happier sees nothing until you connect and send it.';
  } else if (!supportsCdpAutomation) {
    privacyText = 'Capture only · Happier sees only what you send. Use a Chromium browser to let agents control tabs.';
  }

  const notices = connected ? presentNotices(status, groups) : [];

  const activeSessionLabel =
    (typeof status?.activeSessionLabel === 'string' && status.activeSessionLabel.trim()) ||
    'Active Session';

  return {
    mode,
    connected,
    connecting: status?.connecting === true,
    supportsCdpAutomation,
    connectionText,
    captureDisabled: !connected,
    privacyText,
    notices,
    groups,
    canDetachAll: supportsCdpAutomation && (status?.pendingAttachment === true || (status?.groups?.length ?? 0) > 0),
    consoleErrorCount,
    agentPointerVisible: status?.agentPointerVisible !== false,
    destination,
    activeSessionLabel,
  };
}

/**
 * Resolve destination `<select>` options from the popup view model.
 * Carries canonical `sessionId` (empty string when unscoped) and never reuses `label` as `sessionId`.
 */
export function resolveDestinationOptions(vm) {
  const options = [{ value: '', sessionId: '', label: vm?.activeSessionLabel || 'Active Session' }];
  for (const group of vm?.groups ?? []) {
    if (group.sessionId) {
      options.push({ value: group.key, sessionId: group.sessionId, label: group.label });
    }
  }
  return options;
}

function buildGroupRow(group) {
  // The row opens its Session in Happier. A group no Session owns has nowhere to go and is only a fact.
  const row = document.createElement(group.sessionId ? 'a' : 'div');
  if (group.sessionId) {
    const href = new URL(`happier:///session/${encodeURIComponent(group.sessionId)}`);
    if (group.sessionServerId) href.searchParams.set('serverId', group.sessionServerId);
    row.href = href.href;
    row.target = '_blank';
    row.rel = 'noopener';
  }
  row.className = 'xp-g';
  row.dataset.groupKey = group.key;

  const swatch = document.createElement('i');
  swatch.className = 'bx-gsw';
  swatch.style.setProperty('--g', `var(--g-${group.color})`);
  swatch.setAttribute('aria-hidden', 'true');

  const textWrap = document.createElement('div');
  textWrap.className = 't';

  const title = document.createElement('b');
  const prefix = document.createElement('small');
  prefix.textContent = 'happier · ';
  title.appendChild(prefix);
  title.appendChild(document.createTextNode(group.label));

  const meta = document.createElement('span');
  const countText = `${group.count} ${group.count === 1 ? 'tab' : 'tabs'}`;
  meta.textContent = group.activity ? `${countText} · ${group.activity}` : countText;

  textWrap.appendChild(title);
  textWrap.appendChild(meta);

  const badge = document.createElement('span');
  badge.className = 'xp-bd';
  if (group.status === 'skipped') {
    badge.classList.add('rose');
    const n = Math.max(1, group.skippedCount);
    badge.textContent = `${n} ${n === 1 ? 'tab' : 'tabs'} skipped`;
  } else if (group.status === 'paused') {
    badge.classList.add('amb');
    badge.textContent = 'Paused';
  } else if (group.status === 'working') {
    badge.textContent = 'Recent activity';
  } else {
    badge.classList.add('idle');
    badge.textContent = 'No recent activity';
  }

  row.appendChild(swatch);
  row.appendChild(textWrap);
  row.appendChild(badge);
  return row;
}

function buildNoticeStrip(notice, onAction) {
  const strip = document.createElement('div');
  strip.className = notice.tone === 'error' ? 'bx-strip rose' : 'bx-strip';

  const dot = document.createElement('i');
  dot.className = notice.tone === 'error' ? 'id-dot rose' : 'id-dot amb';
  dot.setAttribute('aria-hidden', 'true');

  const text = document.createElement('span');
  text.className = 't';

  const title = document.createElement('b');
  title.textContent = notice.title;
  text.appendChild(title);

  if (notice.body) {
    const body = document.createElement('span');
    body.textContent = notice.body;
    text.appendChild(body);
  }

  strip.appendChild(dot);
  strip.appendChild(text);

  if (notice.actionLabel) {
    const acts = document.createElement('span');
    acts.className = 'acts';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn secondary sm';
    btn.textContent = notice.actionLabel;
    if (notice.actionAriaLabel) btn.setAttribute('aria-label', notice.actionAriaLabel);
    btn.addEventListener('click', () => onAction(notice));
    acts.appendChild(btn);
    strip.appendChild(acts);
  }

  return strip;
}

async function initPopup() {
  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const moreMenuBtn = document.getElementById('moreMenuBtn');
  const moreMenu = document.getElementById('moreMenu');
  const detachAllBtn = document.getElementById('detachAllBtn');
  const disconnectBtn = document.getElementById('disconnectBtn');
  const agentPointerBtn = document.getElementById('agentPointerBtn');
  const refreshStatusBtn = document.getElementById('refreshStatusBtn');
  const connectionSaveWarning = document.getElementById('connectionSaveWarning');

  const connectSection = document.getElementById('connectSection');
  const groupsSection = document.getElementById('groupsSection');
  const groupsCount = document.getElementById('groupsCount');
  const noticeStripHost = document.getElementById('noticeStripHost');
  const groupsList = document.getElementById('groupsList');
  const dragHint = document.getElementById('dragHint');
  const groupsEmpty = document.getElementById('groupsEmpty');
  const newGroupBtn = document.getElementById('newGroupBtn');
  const copySetupBtn = document.getElementById('copySetupBtn');
  const connectBtn = document.getElementById('connectBtn');
  const setupHint = document.getElementById('setupHint');

  const captureSection = document.getElementById('captureSection');
  const captureDisabledHint = document.getElementById('captureDisabledHint');
  const destSessionBtn = document.getElementById('destSessionBtn');
  const destSideChatBtn = document.getElementById('destSideChatBtn');
  const destIconChat = document.getElementById('destIconChat');
  const destIconSideChat = document.getElementById('destIconSideChat');
  const destinationTargetLabel = document.getElementById('destinationTargetLabel');
  const destinationTargetSelect = document.getElementById('destinationTargetSelect');
  const captureTabBtn = document.getElementById('captureTabBtn');
  const pickElementBtn = document.getElementById('pickElementBtn');
  const captureConsoleBtn = document.getElementById('captureConsoleBtn');
  const consoleErrorBadge = document.getElementById('consoleErrorBadge');
  const groupLogsNote = document.getElementById('groupLogsNote');
  const destinationSaveWarning = document.getElementById('destinationSaveWarning');
  const feedbackText = document.getElementById('feedbackText');
  const privacyFooterText = document.getElementById('privacyFooterText');

  const uiState = {
    destination: 'active_session',
    selectedGroupKey: '',
    selectedSessionId: '',
    busyMode: null,
    menuOpen: false,
    lastStatus: null,
  };

  if (chrome.storage?.local) {
    try {
      const stored = await chrome.storage.local.get(DESTINATION_STORAGE_KEY);
      const saved = stored?.[DESTINATION_STORAGE_KEY];
      if (saved === 'active_session' || saved === 'side_chat') {
        uiState.destination = saved;
      }
    } catch {
      // Non-fatal if storage is unavailable.
    }
  }

  function setMenuOpen(open) {
    uiState.menuOpen = open;
    moreMenu.hidden = !open;
    moreMenuBtn.classList.toggle('on', open);
    moreMenuBtn.setAttribute('aria-expanded', String(open));
  }

  let feedbackCause;
  function setFeedback(text, isError = false, cause) {
    // Once connected, a failed Send stays failed, but Happier being unavailable is no longer the reason to show.
    if (cause === 'daemon_unavailable' && uiState.lastStatus?.connected) {
      text = 'Could not send to Happier.';
      cause = undefined;
    }
    feedbackCause = cause;
    if (!text) {
      feedbackText.textContent = '';
      feedbackText.hidden = true;
      feedbackText.classList.remove('error');
      return;
    }
    feedbackText.textContent = text;
    feedbackText.hidden = false;
    feedbackText.classList.toggle('error', isError);
  }

  function syncDestinationControls(vm) {
    const isSide = uiState.destination === 'side_chat';
    destSessionBtn.classList.toggle('on', !isSide);
    destSessionBtn.setAttribute('aria-checked', String(!isSide));
    destSideChatBtn.classList.toggle('on', isSide);
    destSideChatBtn.setAttribute('aria-checked', String(isSide));
    destIconChat.hidden = isSide;
    destIconSideChat.hidden = !isSide;

    const options = resolveDestinationOptions(vm);

    destinationTargetSelect.replaceChildren();
    for (const opt of options) {
      const el = document.createElement('option');
      el.value = opt.value;
      el.textContent = isSide && !opt.sessionId ? 'New Side Chat' : opt.label;
      destinationTargetSelect.appendChild(el);
    }

    const selected = options.find((option) => option.value === uiState.selectedGroupKey);
    const sameSession = !selected && uiState.selectedSessionId
      ? options.filter((option) => option.sessionId === uiState.selectedSessionId)
      : [];
    const matched = selected ?? (sameSession.length === 1 ? sameSession[0] : undefined);
    if (!matched) {
      destinationTargetSelect.selectedIndex = -1;
      destinationTargetLabel.textContent = 'Choose Session';
      return false;
    }

    destinationTargetSelect.value = matched.value;
    uiState.selectedGroupKey = matched.value;
    uiState.selectedSessionId = matched.sessionId;

    destinationTargetLabel.textContent = isSide
      ? (matched.sessionId ? `Side chat in ${matched.label}` : 'New Side Chat')
      : matched.label;
    return true;
  }

  function render(status) {
    uiState.lastStatus = status;
    const vm = derivePopupViewModel(status, uiState);
    if (vm.connected && feedbackCause === 'daemon_unavailable') setFeedback(feedbackText.textContent, true, feedbackCause);

    statusDot.classList.toggle('off', !vm.connected);
    statusText.textContent = vm.connectionText;

    detachAllBtn.hidden = !vm.canDetachAll;
    disconnectBtn.hidden = !vm.connected && feedbackCause !== 'disconnect_save_failed';
    agentPointerBtn.hidden = !vm.supportsCdpAutomation;
    groupLogsNote.hidden = !vm.supportsCdpAutomation;
    agentPointerBtn.setAttribute('aria-checked', String(vm.agentPointerVisible));
    connectBtn.disabled = vm.connecting;
    connectBtn.textContent = vm.connecting ? 'Connecting…' : 'Connect';
    const connectionSaveFailed = status?.errorCode === 'connection_save_failed';
    connectionSaveWarning.hidden = !connectionSaveFailed;
    connectionSaveWarning.textContent = connectionSaveFailed ? CONNECTION_SAVE_FAILURE_MESSAGE : '';
    refreshStatusBtn.textContent = vm.connected && !connectionSaveFailed ? 'Refresh status' : 'Reconnect';

    if (vm.mode === 'offline') {
      connectSection.hidden = false;
      groupsSection.hidden = true;
    } else if (vm.mode === 'capture_only') {
      connectSection.hidden = true;
      groupsSection.hidden = true;
    } else {
      connectSection.hidden = true;
      groupsSection.hidden = false;

      noticeStripHost.hidden = vm.notices.length === 0;
      noticeStripHost.replaceChildren(
        ...vm.notices.map((notice) =>
          buildNoticeStrip(notice, async (n) => {
            if (typeof n.tabId === 'number' && chrome.tabs?.update) {
              try {
                const tab = await chrome.tabs.update(n.tabId, { active: true });
                await chrome.windows.update(tab.windowId, { focused: true });
                setFeedback('Switched to tab.');
              } catch {
                setFeedback('Could not focus that tab.', true);
              }
            } else if (n.groupKey) {
              try {
                const outcome = await chrome.runtime.sendMessage({ kind: 'popup_handback', groupKey: n.groupKey });
                setFeedback(
                  outcome?.ok ? 'Handed back to Happier.'
                    : outcome?.error || 'Could not hand back control.',
                  !outcome?.ok,
                );
                await refreshStatus();
              } catch {
                setFeedback('Could not reach Happier.', true);
              }
            }
          }),
        ),
      );

      if (vm.mode === 'empty') {
        groupsCount.hidden = true;
        groupsList.hidden = true;
        groupsList.replaceChildren();
        dragHint.hidden = true;
        groupsEmpty.hidden = false;
      } else {
        groupsCount.textContent = String(vm.groups.length);
        groupsCount.hidden = false;
        groupsEmpty.hidden = true;
        groupsList.hidden = false;
        dragHint.hidden = false;
        groupsList.replaceChildren(...vm.groups.map(buildGroupRow));
      }
    }

    captureSection.classList.toggle('xp-dis', vm.captureDisabled);
    captureDisabledHint.hidden = !vm.captureDisabled;
    destSessionBtn.disabled = vm.captureDisabled;
    destSideChatBtn.disabled = vm.captureDisabled;
    destinationTargetSelect.disabled = vm.captureDisabled;
    const hasDestination = syncDestinationControls(vm);
    const captureDisabled = vm.captureDisabled || !hasDestination || uiState.busyMode !== null;
    captureTabBtn.disabled = captureDisabled;
    pickElementBtn.disabled = captureDisabled;
    captureConsoleBtn.disabled = captureDisabled;

    if (vm.consoleErrorCount > 0) {
      consoleErrorBadge.textContent = String(vm.consoleErrorCount);
      consoleErrorBadge.hidden = false;
    } else {
      consoleErrorBadge.hidden = true;
    }

    captureTabBtn.classList.toggle('on', uiState.busyMode === 'tab');
    pickElementBtn.classList.toggle('on', uiState.busyMode === 'element');
    captureConsoleBtn.classList.toggle('on', uiState.busyMode === 'console');

    privacyFooterText.textContent = vm.privacyText;
  }

  async function refreshStatus() {
    const previousStatus = uiState.lastStatus;
    const status = await chrome.runtime.sendMessage({ kind: 'popup_status' }).catch(() => null);
    // A worker push may have delivered the current connection state while the read was in flight.
    if (uiState.lastStatus !== previousStatus) return;
    render(status ?? { connected: false, supportsCdpAutomation: Boolean(chrome.debugger?.attach) });
  }

  async function setDestination(next) {
    if (next !== 'active_session' && next !== 'side_chat') return;
    uiState.destination = next;
    destinationSaveWarning.hidden = true;
    destinationSaveWarning.textContent = '';
    if (uiState.lastStatus) render(uiState.lastStatus);
    try {
      await chrome.storage?.local?.set({ [DESTINATION_STORAGE_KEY]: next });
    } catch {
      if (uiState.destination === next) {
        destinationSaveWarning.textContent = 'Could not save this choice.';
        destinationSaveWarning.hidden = false;
      }
    }
  }

  async function runCapture(mode) {
    if (uiState.busyMode !== null || !uiState.lastStatus?.connected || destinationTargetSelect.selectedIndex < 0) return;
    uiState.busyMode = mode;
    render(uiState.lastStatus);
    setFeedback(mode === 'element' ? 'Click an element on the page…' : 'Capturing…');

    try {
      const res = await chrome.runtime.sendMessage({
        kind: 'popup_capture',
        mode,
        destination: uiState.destination,
        ...(uiState.selectedSessionId ? { sessionId: uiState.selectedSessionId } : {}),
        ...(uiState.destination === 'side_chat' && !uiState.selectedSessionId ? { newSideChat: true } : {}),
      });
      uiState.busyMode = null;
      if (uiState.lastStatus) render(uiState.lastStatus);

      if (res?.ok) {
        setFeedback('Sent to Happier.');
      } else if (res?.cancelled) {
        setFeedback('Cancelled.');
      } else {
        setFeedback(
          res?.error || 'Could not capture active tab.',
          true,
          res?.errorCode,
        );
      }
    } catch {
      uiState.busyMode = null;
      if (uiState.lastStatus) render(uiState.lastStatus);
      setFeedback('Happier daemon is unavailable.', true, 'daemon_unavailable');
    }
  }

  destSessionBtn?.addEventListener('click', () => void setDestination('active_session'));
  destSideChatBtn?.addEventListener('click', () => void setDestination('side_chat'));
  destinationTargetSelect?.addEventListener('change', () => {
    uiState.selectedGroupKey = destinationTargetSelect.value;
    uiState.selectedSessionId = '';
    if (uiState.lastStatus) render(uiState.lastStatus);
  });

  captureTabBtn?.addEventListener('click', () => void runCapture('tab'));
  pickElementBtn?.addEventListener('click', () => void runCapture('element'));
  captureConsoleBtn?.addEventListener('click', () => void runCapture('console'));

  newGroupBtn?.addEventListener('click', async () => {
    const sessionId = destinationTargetSelect.selectedIndex >= 0 ? uiState.selectedSessionId : '';
    newGroupBtn.disabled = true;
    setFeedback('');
    try {
      const outcome = await chrome.runtime.sendMessage({ kind: 'popup_new_group', ...(sessionId ? { sessionId } : {}) });
      setFeedback(outcome?.ok ? 'Continue in Happier.' : outcome?.error || 'Could not send this tab to Happier.', !outcome?.ok);
    } catch {
      setFeedback('Could not reach Happier.', true);
    } finally {
      newGroupBtn.disabled = false;
    }
  });

  copySetupBtn?.addEventListener('click', async () => {
    const command = setupCommand(chrome.runtime.id);
    try {
      await navigator.clipboard.writeText(command);
      copySetupBtn.textContent = 'Copied';
      setupHint.textContent = 'Now paste it in a terminal on this computer.';
    } catch {
      // The command itself is the way forward when the clipboard is closed to the popup.
      setupHint.textContent = command;
    }
  });

  agentPointerBtn?.addEventListener('click', async () => {
    const visible = agentPointerBtn.getAttribute('aria-checked') !== 'true';
    setMenuOpen(false);
    const outcome = await chrome.runtime.sendMessage({ kind: 'popup_set_agent_pointer', visible }).catch(() => null);
    if (!outcome?.ok) setFeedback(outcome?.error || SAVE_FAILURE_MESSAGE, true);
    await refreshStatus();
  });

  moreMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setMenuOpen(!uiState.menuOpen);
  });

  detachAllBtn?.addEventListener('click', async () => {
    setMenuOpen(false);
    try {
      const outcome = await chrome.runtime.sendMessage({ kind: 'popup_detach_all' });
      if (outcome?.ok !== true) {
        setFeedback(outcome?.error || 'Could not detach tabs.', true);
        return;
      }
      setFeedback('Detached all tabs.');
      await refreshStatus();
    } catch {
      setFeedback('Could not detach tabs.', true);
    }
  });

  disconnectBtn?.addEventListener('click', async () => {
    setMenuOpen(false);
    try {
      const outcome = await chrome.runtime.sendMessage({ kind: 'popup_disconnect' });
      if (outcome?.ok) setFeedback('');
      else if (outcome?.ok === false && !outcome.errorCode) setFeedback(SAVE_FAILURE_MESSAGE, true, 'disconnect_save_failed');
      else setFeedback(outcome?.error || 'Could not disconnect.', true);
      await refreshStatus();
    } catch {
      setFeedback('Could not disconnect.', true);
    }
  });

  const connectOrRefresh = async () => {
    setMenuOpen(false);
    if (!uiState.lastStatus?.connected) setFeedback('');
    if (!uiState.lastStatus?.connected || uiState.lastStatus.errorCode === 'connection_save_failed') {
      await chrome.runtime.sendMessage({ kind: 'popup_connect' }).catch(() => null);
    }
    await refreshStatus();
  };
  refreshStatusBtn?.addEventListener('click', connectOrRefresh);
  connectBtn?.addEventListener('click', connectOrRefresh);

  document.addEventListener('click', (e) => {
    if (uiState.menuOpen && !moreMenu.contains(e.target) && e.target !== moreMenuBtn) {
      setMenuOpen(false);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && uiState.menuOpen) {
      setMenuOpen(false);
      moreMenuBtn.focus();
    }
  });

  try {
    const popupPort = chrome.runtime.connect?.({ name: 'happier-popup' });
    popupPort?.onMessage.addListener((message) => {
      if (message?.kind === 'popup_status_changed') render(message.status);
      if (message?.kind === 'popup_capture_ready' && uiState.busyMode === 'element') window.close();
    });
  } catch {
    // The status request below renders the offline state if the worker is unavailable.
  }
  await refreshStatus();
}

if (typeof document !== 'undefined' && typeof chrome !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => void initPopup());
}
