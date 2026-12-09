const DESTINATION_STORAGE_KEY = 'happierDefaultCaptureDestination';

async function initPopup() {
  if (typeof chrome !== 'undefined' && chrome.runtime?.connect) {
    try {
      chrome.runtime.connect({ name: 'happier-popup' });
    } catch {
      // Non-fatal if background port is unavailable.
    }
  }
  const statusDot = document.getElementById('statusDot');
  const statusBadge = document.getElementById('statusBadge');
  const destinationSelect = document.getElementById('destinationSelect');
  const sandboxSection = document.getElementById('sandboxSection');
  const sandboxSummary = document.getElementById('sandboxSummary');
  const feedbackText = document.getElementById('feedbackText');

  if (chrome.storage?.local) {
    const stored = await chrome.storage.local.get(DESTINATION_STORAGE_KEY);
    const saved = stored?.[DESTINATION_STORAGE_KEY];
    if (saved === 'active_session' || saved === 'side_chat') {
      destinationSelect.value = saved;
    }
  }

  destinationSelect.addEventListener('change', () => {
    if (chrome.storage?.local) {
      void chrome.storage.local.set({ [DESTINATION_STORAGE_KEY]: destinationSelect.value });
    }
  });

  async function refreshStatus() {
    try {
      const status = await chrome.runtime.sendMessage({ kind: 'popup_status' });
      if (status?.connected) {
        statusDot.classList.add('connected');
        statusBadge.textContent = status.supportsCdpAutomation ? 'Connected' : 'Firefox · Capture only';
      } else {
        statusDot.classList.remove('connected');
        statusBadge.textContent = 'Daemon offline';
      }

      if (status?.supportsCdpAutomation) {
        sandboxSection.hidden = false;
        const count = Number(status.attachedCount || 0);
        sandboxSummary.textContent = `${count} ${count === 1 ? 'tab' : 'tabs'} in happier · session`;
      } else {
        sandboxSection.hidden = true;
      }
    } catch {
      statusDot.classList.remove('connected');
      statusBadge.textContent = 'Daemon offline';
    }
  }

  async function runCapture(mode) {
    feedbackText.textContent = mode === 'element' ? 'Click an element on the page…' : 'Capturing…';
    try {
      const res = await chrome.runtime.sendMessage({
        kind: 'popup_capture',
        mode,
        destination: destinationSelect.value,
        ...(destinationSelect.value === 'side_chat' ? { newSideChat: true } : {}),
      });
      if (res?.ok) {
        feedbackText.textContent = 'Sent to Happier.';
      } else if (res?.cancelled) {
        feedbackText.textContent = 'Cancelled.';
      } else {
        feedbackText.textContent = res?.error || 'Could not capture active tab.';
      }
    } catch {
      feedbackText.textContent = 'Happier daemon is unavailable.';
    }
  }

  document.getElementById('captureTabBtn')?.addEventListener('click', () => void runCapture('tab'));
  document.getElementById('pickElementBtn')?.addEventListener('click', () => void runCapture('element'));
  document.getElementById('captureConsoleBtn')?.addEventListener('click', () => void runCapture('console'));
  document.getElementById('detachAllBtn')?.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ kind: 'popup_detach_all' });
    feedbackText.textContent = 'Detached all tabs.';
    await refreshStatus();
  });

  await refreshStatus();
}

if (typeof document !== 'undefined' && typeof chrome !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => void initPopup());
}
