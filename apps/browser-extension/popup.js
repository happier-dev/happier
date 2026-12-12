const DESTINATION_STORAGE_KEY = 'happierDefaultCaptureDestination';
const SWATCH_ORDER = ['blue', 'orange', 'green', 'purple', 'cyan', 'pink', 'yellow', 'red', 'grey'];
const VALID_COLORS = new Set(SWATCH_ORDER);

function normalizeLabel(value, fallback = 'session') {
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  return fallback;
}

function resolveColorVar(color, fallbackIndex) {
  const key = typeof color === 'string' && VALID_COLORS.has(color)
    ? color
    : SWATCH_ORDER[fallbackIndex % SWATCH_ORDER.length];
  return `var(--g-${key})`;
}

/**
 * Group attached tabs by their Browser group key in insertion order.
 * The admitted Session ID is only a capture destination.
 */
export function groupAttachedTabs(attachedTabs) {
  if (!Array.isArray(attachedTabs) || attachedTabs.length === 0) {
    return [];
  }
  const byKey = new Map();
  for (const tab of attachedTabs) {
    if (!tab || typeof tab !== 'object') continue;
    const label = normalizeLabel(tab.sessionLabel, 'session');
    const canonicalSessionId =
      typeof tab.sessionId === 'string' && tab.sessionId.trim()
        ? tab.sessionId.trim()
        : null;
    const key =
      (typeof tab.groupKey === 'string' && tab.groupKey.trim() ? tab.groupKey.trim() : null) ||
      (typeof tab.targetId === 'string' && tab.targetId.trim() ? tab.targetId.trim() : null);
    if (!key) continue;
    let entry = byKey.get(key);
    if (!entry) {
      const idx = byKey.size;
      const rawColor = typeof tab.color === 'string' && VALID_COLORS.has(tab.color)
        ? tab.color
        : SWATCH_ORDER[idx % SWATCH_ORDER.length];
      entry = {
        key,
        sessionId: canonicalSessionId,
        label,
        count: 0,
        color: rawColor,
        status: 'idle',
        activity: '',
        skippedCount: 0,
      };
      byKey.set(key, entry);
    }
    entry.count += 1;

    const tabSkipped = Number(tab.skippedCount || 0);
    if (tabSkipped > entry.skippedCount) {
      entry.skippedCount = tabSkipped;
    }

    const tabStatus = typeof tab.status === 'string' ? tab.status : '';
    if (tabStatus === 'skipped' || entry.skippedCount > 0) {
      entry.status = 'skipped';
    } else if (tabStatus === 'paused' && entry.status !== 'skipped') {
      entry.status = 'paused';
    } else if (tabStatus === 'working' && entry.status !== 'skipped' && entry.status !== 'paused') {
      entry.status = 'working';
    } else if (!tabStatus && tab.mine === true && entry.status === 'idle') {
      entry.status = 'working';
    }

    if (typeof tab.activity === 'string' && tab.activity.trim() && !entry.activity) {
      entry.activity = tab.activity.trim();
    }
  }

  return [...byKey.values()];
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
  const groups = connected && supportsCdpAutomation ? groupAttachedTabs(status?.attachedTabs) : [];
  const attachedCount = Number(status?.attachedCount ?? groups.reduce((acc, g) => acc + g.count, 0));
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
  }

  let privacyText = 'Happier sees grouped tabs and what you send.';
  if (!connected) {
    privacyText = 'Your tab groups stay in Chrome while it’s disconnected.';
  } else if (!supportsCdpAutomation) {
    privacyText = 'Capture only · Happier sees only what you send.';
  }

  let notice = null;
  if (connected && status?.policyNotice && typeof status.policyNotice === 'object') {
    notice = {
      tone: status.policyNotice.tone === 'amber' ? 'amber' : 'error',
      title: String(status.policyNotice.title || ''),
      body: String(status.policyNotice.body || ''),
      actionLabel: typeof status.policyNotice.actionLabel === 'string' ? status.policyNotice.actionLabel : '',
      tabId: typeof status.policyNotice.tabId === 'number' ? status.policyNotice.tabId : null,
    };
  } else if (connected && status?.pausedNotice && typeof status.pausedNotice === 'object') {
    const targetId = typeof status.pausedNotice.targetId === 'string' ? status.pausedNotice.targetId : null;
    notice = {
      tone: 'amber',
      title: String(status.pausedNotice.title || 'You took back control'),
      body: String(status.pausedNotice.body || ''),
      actionLabel: targetId ? 'Hand back' : '',
      targetId,
      tabId: null,
    };
  }

  const activeSessionLabel =
    (typeof status?.activeSessionLabel === 'string' && status.activeSessionLabel.trim()) ||
    'Active Session';

  return {
    mode,
    connected,
    supportsCdpAutomation,
    connectionText,
    captureDisabled: !connected,
    privacyText,
    notice,
    groups,
    attachedCount,
    consoleErrorCount,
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

function buildGroupRow(group, index, onClick) {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'xp-g';
  row.dataset.groupKey = group.key;

  const swatch = document.createElement('i');
  swatch.className = 'bx-gsw';
  swatch.style.setProperty('--g', resolveColorVar(group.color, index));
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
    const dot = document.createElement('i');
    dot.className = 'bx-live-dot pulse';
    dot.setAttribute('aria-hidden', 'true');
    badge.appendChild(dot);
    badge.appendChild(document.createTextNode('Working'));
  } else {
    badge.classList.add('idle');
    badge.textContent = 'Idle';
  }

  row.appendChild(swatch);
  row.appendChild(textWrap);
  row.appendChild(badge);
  row.addEventListener('click', () => onClick(group));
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
  const refreshStatusBtn = document.getElementById('refreshStatusBtn');

  const connectSection = document.getElementById('connectSection');
  const groupsSection = document.getElementById('groupsSection');
  const groupsCount = document.getElementById('groupsCount');
  const noticeStripHost = document.getElementById('noticeStripHost');
  const groupsList = document.getElementById('groupsList');
  const dragHint = document.getElementById('dragHint');
  const groupsEmpty = document.getElementById('groupsEmpty');
  const newGroupBtn = document.getElementById('newGroupBtn');
  const installHelperBtn = document.getElementById('installHelperBtn');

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
  const feedbackText = document.getElementById('feedbackText');
  const privacyFooterText = document.getElementById('privacyFooterText');

  const uiState = {
    destination: 'active_session',
    selectedGroupKey: '',
    selectedSessionId: '',
    selectedSessionLabel: '',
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

  function setFeedback(text, isError = false) {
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
      el.textContent = opt.label;
      destinationTargetSelect.appendChild(el);
    }

    const matched =
      options.find((o) => o.value === uiState.selectedGroupKey) ||
      (uiState.selectedSessionId ? options.find((o) => o.sessionId === uiState.selectedSessionId) : null) ||
      options[0];
    destinationTargetSelect.value = matched.value;
    uiState.selectedGroupKey = matched.value;
    uiState.selectedSessionId = matched.sessionId;
    uiState.selectedSessionLabel = matched.label;

    destinationTargetLabel.textContent = isSide
      ? `Side chat in ${matched.label}`
      : matched.label;
  }

  function render(status) {
    uiState.lastStatus = status;
    const vm = derivePopupViewModel(status, uiState);

    statusDot.classList.toggle('off', !vm.connected);
    statusText.textContent = vm.connectionText;

    detachAllBtn.hidden = !(vm.connected && vm.supportsCdpAutomation && vm.attachedCount > 0);
    disconnectBtn.hidden = !vm.connected;
    refreshStatusBtn.textContent = vm.connected ? 'Refresh status' : 'Reconnect';

    if (vm.mode === 'offline') {
      connectSection.hidden = false;
      groupsSection.hidden = true;
    } else if (vm.mode === 'capture_only') {
      connectSection.hidden = true;
      groupsSection.hidden = true;
    } else {
      connectSection.hidden = true;
      groupsSection.hidden = false;

      if (vm.notice) {
        noticeStripHost.replaceChildren(
          buildNoticeStrip(vm.notice, async (n) => {
            if (typeof n.tabId === 'number' && chrome.tabs?.update) {
              try {
                await chrome.tabs.update(n.tabId, { active: true });
                setFeedback('Switched to tab.');
              } catch {
                setFeedback('Could not focus that tab.', true);
              }
            } else if (n.targetId) {
              try {
                const outcome = await chrome.runtime.sendMessage({ kind: 'popup_handback', targetId: n.targetId });
                setFeedback(
                  outcome?.ok ? 'Handed back to Happier.' : outcome?.error || 'Could not hand back control.',
                  !outcome?.ok,
                );
                await refreshStatus();
              } catch {
                setFeedback('Could not reach Happier.', true);
              }
            }
          }),
        );
        noticeStripHost.hidden = false;
      } else {
        noticeStripHost.replaceChildren();
        noticeStripHost.hidden = true;
      }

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
        groupsList.replaceChildren(
          ...vm.groups.map((g, i) =>
            buildGroupRow(g, i, (group) => {
              uiState.selectedGroupKey = group.key;
              uiState.selectedSessionId = group.sessionId || '';
              syncDestinationControls(vm);
              setFeedback(`Selected ${group.label}.`);
            }),
          ),
        );
      }
    }

    captureSection.classList.toggle('xp-dis', vm.captureDisabled);
    captureDisabledHint.hidden = !vm.captureDisabled;
    destSessionBtn.disabled = vm.captureDisabled;
    destSideChatBtn.disabled = vm.captureDisabled;
    destinationTargetSelect.disabled = vm.captureDisabled;
    captureTabBtn.disabled = vm.captureDisabled;
    pickElementBtn.disabled = vm.captureDisabled;
    captureConsoleBtn.disabled = vm.captureDisabled;

    syncDestinationControls(vm);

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
    try {
      const status = await chrome.runtime.sendMessage({ kind: 'popup_status' });
      render(status || { connected: false, supportsCdpAutomation: true, attachedTabs: [] });
    } catch {
      render({ connected: false, supportsCdpAutomation: true, attachedTabs: [] });
    }
  }

  function setDestination(next) {
    if (next !== 'active_session' && next !== 'side_chat') return;
    uiState.destination = next;
    if (chrome.storage?.local) {
      void chrome.storage.local.set({ [DESTINATION_STORAGE_KEY]: next });
    }
    if (uiState.lastStatus) {
      render(uiState.lastStatus);
    }
  }

  async function runCapture(mode) {
    if (!uiState.lastStatus?.connected) return;
    uiState.busyMode = mode;
    render(uiState.lastStatus);
    setFeedback(mode === 'element' ? 'Click an element on the page…' : 'Capturing…');

    try {
      const res = await chrome.runtime.sendMessage({
        kind: 'popup_capture',
        mode,
        destination: uiState.destination,
        ...(uiState.selectedSessionId ? { sessionId: uiState.selectedSessionId } : {}),
        ...(uiState.destination === 'side_chat' ? { newSideChat: true } : {}),
      });
      uiState.busyMode = null;
      if (uiState.lastStatus) render(uiState.lastStatus);

      if (res?.ok) {
        setFeedback('Sent to Happier.');
      } else if (res?.cancelled) {
        setFeedback('Cancelled.');
      } else {
        setFeedback(res?.error || 'Could not capture active tab.', true);
      }
    } catch {
      uiState.busyMode = null;
      if (uiState.lastStatus) render(uiState.lastStatus);
      setFeedback('Happier daemon is unavailable.', true);
    }
  }

  destSessionBtn?.addEventListener('click', () => setDestination('active_session'));
  destSideChatBtn?.addEventListener('click', () => setDestination('side_chat'));
  destinationTargetSelect?.addEventListener('change', () => {
    uiState.selectedGroupKey = destinationTargetSelect.value;
    uiState.selectedSessionId = '';
    if (uiState.lastStatus) render(uiState.lastStatus);
  });

  captureTabBtn?.addEventListener('click', () => void runCapture('tab'));
  pickElementBtn?.addEventListener('click', () => void runCapture('element'));
  captureConsoleBtn?.addEventListener('click', () => void runCapture('console'));

  newGroupBtn?.addEventListener('click', async () => {
    const sessionId = uiState.selectedSessionId;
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

  installHelperBtn?.addEventListener('click', () => {
    setFeedback('In Happier Desktop, open the Browser target menu and choose Install native host.');
  });

  moreMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setMenuOpen(!uiState.menuOpen);
  });

  detachAllBtn?.addEventListener('click', async () => {
    setMenuOpen(false);
    try {
      await chrome.runtime.sendMessage({ kind: 'popup_detach_all' });
      setFeedback('Detached all tabs.');
      await refreshStatus();
    } catch {
      setFeedback('Could not detach tabs.', true);
    }
  });

  disconnectBtn?.addEventListener('click', async () => {
    setMenuOpen(false);
    try {
      await chrome.runtime.sendMessage({ kind: 'popup_disconnect' });
      setFeedback('');
      await refreshStatus();
    } catch {
      setFeedback('Could not disconnect.', true);
    }
  });

  refreshStatusBtn?.addEventListener('click', async () => {
    setMenuOpen(false);
    if (!uiState.lastStatus?.connected) {
      try {
        const outcome = await chrome.runtime.sendMessage({ kind: 'popup_connect' });
        if (!outcome?.ok) setFeedback(outcome?.error || 'Could not connect to Happier.', true);
      } catch {
        setFeedback('Could not connect to Happier.', true);
      }
    }
    await refreshStatus();
  });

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
    });
  } catch {
    // The status request below renders the offline state if the worker is unavailable.
  }
  await refreshStatus();
}

if (typeof document !== 'undefined' && typeof chrome !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => void initPopup());
}
