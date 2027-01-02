// @vitest-environment jsdom
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { tmpdir } from 'node:os';
import { installNativeHostManifests, SUPPORTED_CHROMIUM_BROWSERS } from './installNativeHost';
import { composeActionCliInput, parseActionCliCommandInput } from '../../../cli/actions/parseCommandInput';
import { findCompiledActionCliCommandAsync } from '../../../cli/actions/compiledCommands';
import { stripTransportTokens } from '../../../cli/actions/executeCommand';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildBrowserCaptureComposerAttachment,
  readBrowserCaptureComposerAttachment,
} from '@happier-dev/protocol/browser/context/composerAttachment';
import { captureBrowserContext } from './captureBrowserContext';
import { redactExtensionBridgeCapturePayload } from './extensionBridgeBrokerAdapter';
import { createExtensionCdpControlTransport } from './extensionCdpControlTransport';
import { createMockChrome } from './extension.testkit';

afterEach(() => {
  const page = globalThis as typeof globalThis & { __happierCancelElementPick?: () => void };
  page.__happierCancelElementPick?.();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('agent pointer after worker restart', () => {
  it.each(['group exit', 'preference off'])('clears the surviving agent pointer on %s', async release => {
    const mock = createMockChrome();
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    if (!CSSStyleSheet.prototype.replaceSync) vi.stubGlobal('CSSStyleSheet', class { replaceSync() {} });
    const selector = '[data-happier-agent-pointer]';
    const send = mock.chrome.debugger.sendCommand.getMockImplementation()!;
    mock.chrome.debugger.sendCommand.mockImplementation(async (target, method, params) => {
      if (method === 'Runtime.evaluate') {
        return { result: { value: window.eval(String(params?.expression)) } };
      }
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
      if (method === 'DOM.querySelector') return { nodeId: document.querySelector(String(params?.selector)) ? 2 : 0 };
      if (method === 'DOM.removeNode' && params?.nodeId === 2) document.querySelector(selector)?.remove();
      return send(target, method, params);
    });
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    await controller.handleNativeMessage({
      kind: 'open_tab', requestId: 'pointer-open', url: 'https://example.com', sessionId: 'pointer-session',
    });
    const [tabId, record] = [...controller.getAttachedTabs()][0]!;
    await controller.handleNativeMessage({
      kind: 'cdp_command', requestId: 'pointer-move', targetId: record.targetId,
      method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 10, y: 20 },
    });
    expect(document.querySelector(selector)).not.toBeNull();

    mock.stopWorker();
    const restarted = createExtensionController(mock.chrome);
    await restarted.init();
    expect(restarted.getAttachedTabs().has(tabId)).toBe(true);
    try {
      if (release === 'group exit') {
        mock.tabs.get(tabId)!.groupId = -1;
        mock.emitTabUpdated(tabId, { groupId: -1 });
        await vi.waitFor(() => expect(mock.chrome.debugger.detach).toHaveBeenCalledWith({ tabId }));
      } else {
        const result = await mock.sendPopupMessage({ kind: 'popup_set_agent_pointer', visible: false });
        expect(result).toEqual({ ok: true });
        expect(restarted.getAttachedTabs().has(tabId)).toBe(true);
        expect(mock.chrome.debugger.detach).not.toHaveBeenCalled();
      }
      expect(document.querySelector(selector)).toBeNull();
      expect(mock.chrome.debugger.attach).toHaveBeenCalledTimes(1);
    } finally {
      document.querySelector(selector)?.remove();
    }
  });
});

describe('BR1 offline popup setup recovery', () => {
  it.each([
    { extensionId: 'browser-bridge@happier.dev', rejection: false, expected: ['firefox'] },
    { extensionId: 'browser-bridge@happier.dev', rejection: true, expected: ['firefox'] },
    { extensionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', rejection: false, expected: [...SUPPORTED_CHROMIUM_BROWSERS] },
    { extensionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', rejection: true, expected: [...SUPPORTED_CHROMIUM_BROWSERS] },
  ])('BR1 offline copied setup installs the actual browser: $extensionId / $rejection', async ({ extensionId, rejection, expected }) => {
    const extensionDir = join(dirname(fileURLToPath(import.meta.url)), '../../../../../browser-extension');
    document.documentElement.innerHTML = readFileSync(join(extensionDir, 'popup.html'), 'utf8');
    const writeText = vi.fn(async (_command: string) => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.stubGlobal('chrome', { runtime: { id: extensionId,
      sendMessage: async () => { if (rejection) throw new Error('Worker unavailable'); return undefined; },
      connect: () => { throw new Error('Worker unavailable'); },
    } });
    await import('../../../../../browser-extension/popup.js');
    document.dispatchEvent(new Event('DOMContentLoaded'));
    await vi.waitFor(() => expect(document.getElementById('connectSection')?.hidden).toBe(false));
    document.getElementById('copySetupBtn')!.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    const command = await findCompiledActionCliCommandAsync(['browser', 'bridge', 'install']);
    if (!command) throw new Error('Browser bridge install command unavailable');
    const argv = writeText.mock.calls[0]![0].split(' ').slice(1);
    const parsed = parseActionCliCommandInput(command, stripTransportTokens(command, argv));
    if (!parsed.ok) throw new Error('Copied setup command was refused');
    const composed = composeActionCliInput({ parsed, canonicalSchema: command.spec.inputSchema,
      callerSchema: command.callerSchema, context: { actionId: command.actionId, invocationId: 'offline-setup' } });
    expect(composed.ok).toBe(true);
    if (!composed.ok) throw new Error('Copied setup input was refused');
    const input = composed.input as { extensionIds: string[]; browsers?: ('firefox' | 'chrome')[] };
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-popup-offline-'));
    try {
      await expect(installNativeHostManifests({ ...input, platform: 'linux', homeDir,
        hostExecutablePath: '/usr/local/bin/happier' })).resolves.toMatchObject({
        written: expected.map(browser => ({ browser })),
      });
    } finally { rmSync(homeDir, { recursive: true, force: true }); }
  });
});

async function mountPreferencePopup(mock: ReturnType<typeof createMockChrome>) {
  const extensionDir = join(dirname(fileURLToPath(import.meta.url)), '../../../../../browser-extension');
  document.documentElement.innerHTML = readFileSync(join(extensionDir, 'popup.html'), 'utf8');
  let closePopup = () => {};
  vi.stubGlobal('chrome', { ...mock.chrome, runtime: { ...mock.chrome.runtime,
    sendMessage: mock.sendPopupMessage,
    connect: () => ({ onMessage: { addListener: (listener: (message: unknown) => void) => {
      closePopup = mock.openPopup(listener);
    } } }),
  } });
  await import('../../../../../browser-extension/popup.js');
  document.dispatchEvent(new Event('DOMContentLoaded'));
  await vi.waitFor(() => expect(document.getElementById('statusText')?.textContent).toBe('Connected'));
  return () => closePopup();
}

it('lets the person retry saving Disconnect after the native connection has closed', async () => {
  const mock = createMockChrome();
  const { createExtensionController } = await import('../../../../../browser-extension/background.js');
  const controller = createExtensionController(mock.chrome);
  await controller.init();
  await mock.sendPopupMessage({ kind: 'popup_connect' });
  mock.emitNativeMessage({ kind: 'bridge_ready' });
  const closePopup = await mountPreferencePopup(mock);
  const save = Promise.withResolvers<void>();
  mock.chrome.storage.local.set.mockReturnValueOnce(save.promise);
  try {
    const menu = document.getElementById('moreMenuBtn')!;
    const disconnect = document.getElementById('disconnectBtn') as HTMLButtonElement;
    const feedback = document.getElementById('feedbackText')!;
    menu.click();
    expect(disconnect.closest('[hidden]')).toBeNull();
    disconnect.click();
    await vi.waitFor(() => expect(controller.isConnected()).toBe(false));
    expect(mock.nativePort.disconnect).toHaveBeenCalledOnce();
    expect(mock.alarms.size).toBe(0);
    save.reject(new Error('Could not write browser storage.'));
    await vi.waitFor(() => expect(feedback.textContent).toBe('Could not save that.'));
    expect(feedback.closest('[hidden]')).toBeNull();

    menu.click();
    expect(disconnect.closest('[hidden]')).toBeNull();
    expect(disconnect.disabled).toBe(false);
    disconnect.click();
    await vi.waitFor(() => expect(feedback.hidden).toBe(true));
    expect(disconnect.hidden).toBe(true);
    closePopup();
    mock.stopWorker();
    await createExtensionController(mock.chrome).init();
    expect(mock.chrome.runtime.connectNative).toHaveBeenCalledOnce();
  } finally { save.resolve(); closePopup(); controller.disconnect(); }
});

it('shows when Chromium Reconnect could not save startup, then lets the person retry', async () => {
  const mock = createMockChrome();
  const { createExtensionController } = await import('../../../../../browser-extension/background.js');
  const controller = createExtensionController(mock.chrome);
  await controller.init();
  await mock.sendPopupMessage({ kind: 'popup_connect' });
  mock.emitNativeMessage({ kind: 'bridge_ready' });
  const closePopup = await mountPreferencePopup(mock);
  const preference = 'happierStayConnected';
  const save = mock.chrome.storage.local.set.getMockImplementation()!;
  const restarted = createMockChrome();
  restarted.chrome.storage.local.get.mockImplementation(mock.chrome.storage.local.get);
  try {
    expect(await mock.sendPopupMessage({ kind: 'popup_disconnect' })).toEqual({ ok: true });
    mock.chrome.storage.local.set.mockImplementation(async (values) => {
      if (values[preference] === true) throw new Error('Could not write browser storage.');
      await save(values);
    });
    document.getElementById('connectBtn')!.click();
    await vi.waitFor(() => expect(mock.chrome.runtime.connectNative).toHaveBeenCalledTimes(2));
    mock.emitNativeMessage({ kind: 'bridge_ready' });

    await createExtensionController(restarted.chrome).init();
    expect(restarted.chrome.runtime.connectNative).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(document.getElementById('statusText')?.textContent).toBe('Connected');
      const warning = document.getElementById('connectionSaveWarning');
      expect(warning?.hidden).toBe(false);
      expect(warning?.textContent).toContain('connect again');
    });

    mock.chrome.storage.local.set.mockImplementation(save);
    document.getElementById('moreMenuBtn')!.click();
    const reconnect = document.getElementById('refreshStatusBtn')!;
    expect(reconnect.closest('[hidden]')).toBeNull();
    expect(reconnect.textContent).toBe('Reconnect');
    reconnect.click();
    await vi.waitFor(() => expect(document.getElementById('connectionSaveWarning')?.hidden).toBe(true));
    expect(mock.chrome.runtime.connectNative).toHaveBeenCalledTimes(2);
    restarted.stopWorker();
    await createExtensionController(restarted.chrome).init();
    expect(restarted.chrome.runtime.connectNative).toHaveBeenCalledOnce();
  } finally { closePopup(); controller.disconnect(); }
});

it.each([false, true])('uses the saved destination on the next popup only when the write succeeds (write rejected: %s)', async (writeRejected) => {
  const mock = createMockChrome();
  const tab = { id: 76, url: 'https://example.test', title: 'Page', groupId: -1, windowId: 1 };
  mock.tabs.set(tab.id, tab);
  const { createExtensionController } = await import('../../../../../browser-extension/background.js');
  const controller = createExtensionController(mock.chrome);
  await controller.init();
  await mock.sendPopupMessage({ kind: 'popup_connect' });
  mock.emitNativeMessage({ kind: 'bridge_ready' });
  let closePopup = await mountPreferencePopup(mock);
  const submissions = () => mock.postedNativeMessages.filter(message => (message as { kind?: string }).kind === 'capture_submit');
  try {
    if (writeRejected) {
      const rejected = Promise.reject(new Error('Could not write browser storage.'));
      // Observe the injected browser rejection so the regression can fail on the missing popup feedback.
      void rejected.catch(() => {});
      mock.chrome.storage.local.set.mockReturnValueOnce(rejected);
    }
    const sideChat = () => document.getElementById('destSideChatBtn')!;
    const send = () => document.getElementById('captureTabBtn')!.click();
    const feedback = () => document.getElementById('feedbackText')!;
    sideChat().click();
    if (writeRejected) {
      const warning = document.getElementById('destinationSaveWarning')!;
      await vi.waitFor(() => expect(warning.textContent).toBe('Could not save this choice.'));
      expect(warning.closest('[hidden]')).toBeNull();
    }
    expect(sideChat().getAttribute('aria-checked')).toBe('true');
    send();
    await vi.waitFor(() => expect(feedback().textContent).toBe('Sent to Happier.'));
    expect(submissions()).toEqual([expect.objectContaining({ destination: 'side_chat', newSideChat: true })]);

    closePopup();
    closePopup = await mountPreferencePopup(mock);
    expect(sideChat().getAttribute('aria-checked')).toBe(String(!writeRejected));
    send();
    await vi.waitFor(() => expect(feedback().textContent).toBe('Sent to Happier.'));
    expect(submissions()).toHaveLength(2);
    expect(submissions()[1]).toMatchObject(writeRejected
      ? { destination: 'active_session' }
      : { destination: 'side_chat', newSideChat: true });
  } finally { closePopup(); controller.disconnect(); }
});

it.each(['send first', 'save first'] as const)('keeps both popup results visible when %s settles', async order => {
  const mock = createMockChrome();
  mock.tabs.set(76, { id: 76, url: 'https://example.test', title: 'Page', groupId: -1, windowId: 1 });
  mock.nativePort.postMessage.mockImplementation(message => { mock.postedNativeMessages.push(message); });
  const { createExtensionController } = await import('../../../../../browser-extension/background.js');
  const controller = createExtensionController(mock.chrome);
  await controller.init();
  await mock.sendPopupMessage({ kind: 'popup_connect' });
  mock.emitNativeMessage({ kind: 'bridge_ready' });
  const closePopup = await mountPreferencePopup(mock);
  const save = Promise.withResolvers<void>();
  try {
    document.getElementById('captureTabBtn')!.click();
    const submissions = () => (mock.postedNativeMessages as Array<{ kind: string; requestId: string; destination?: string }>)
      .filter(message => message.kind === 'capture_submit');
    await vi.waitFor(() => expect(submissions()).toMatchObject([{ destination: 'active_session' }]));
    mock.chrome.storage.local.set.mockReturnValueOnce(save.promise);
    document.getElementById('destSideChatBtn')!.click();

    const sendFeedback = document.getElementById('feedbackText')!;
    const acknowledge = () => mock.emitNativeMessage({ kind: 'capture_ack', requestId: submissions()[0]!.requestId, ok: true });
    const checkSend = () => expect(sendFeedback.textContent).toBe('Sent to Happier.');
    const checkSave = () => expect([...document.querySelectorAll('[role="status"]:not([hidden])')]
      .some(line => line !== sendFeedback && line.textContent === 'Could not save this choice.')).toBe(true);
    if (order === 'send first') {
      acknowledge();
      await vi.waitFor(checkSend);
    }
    save.reject(new Error('Could not write browser storage.'));
    await save.promise.catch(() => {});
    if (order === 'save first') acknowledge();

    await vi.waitFor(checkSend);
    checkSave();
    expect(sendFeedback.closest('[hidden]')).toBeNull();
    expect(submissions()).toHaveLength(1);
  } finally { save.resolve(); closePopup(); controller.disconnect(); }
});

it('keeps a named capture destination until the person chooses a different Session', async () => {
  const extensionDir = join(dirname(fileURLToPath(import.meta.url)), '../../../../../browser-extension');
  document.documentElement.innerHTML = readFileSync(join(extensionDir, 'popup.html'), 'utf8');
  const status = {
    connected: true,
    groups: [{ browserSessionId: 'group-one', sessionId: 'session-one', title: 'First Session', tabCount: 1 }],
    activeSessionLabel: 'Second Session',
  };
  const submit = vi.fn(async (_message: unknown) => ({ ok: true }));
  let onStatus: (message: unknown) => void = () => {};
  vi.stubGlobal('chrome', { runtime: {
    sendMessage: (message: { kind: string }) => message.kind === 'popup_status' ? Promise.resolve(status) : submit(message),
    connect: () => ({ onMessage: { addListener: (listener: typeof onStatus) => { onStatus = listener; } } }),
  } });
  await import('../../../../../browser-extension/popup.js');
  document.dispatchEvent(new Event('DOMContentLoaded'));
  const select = document.getElementById('destinationTargetSelect') as HTMLSelectElement;
  const capture = document.getElementById('captureTabBtn') as HTMLButtonElement;
  await vi.waitFor(() => expect(select.options).toHaveLength(2));
  select.value = 'group-one';
  select.dispatchEvent(new Event('change'));
  document.getElementById('destSideChatBtn')!.click();
  capture.click();
  await vi.waitFor(() => expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({
    kind: 'popup_capture', destination: 'side_chat', sessionId: 'session-one',
  })));
  expect(submit.mock.lastCall?.[0]).not.toHaveProperty('newSideChat');
  await vi.waitFor(() => expect(document.getElementById('feedbackText')?.textContent).toBe('Sent to Happier.'));
  submit.mockClear();

  onStatus({ kind: 'popup_status_changed', status: { ...status, groups: [] } });
  capture.click();
  expect(submit).not.toHaveBeenCalled();
  expect(capture.disabled).toBe(true);
  expect(select.disabled).toBe(false);

  const newGroup = document.getElementById('newGroupBtn') as HTMLButtonElement;
  newGroup.click();
  await vi.waitFor(() => expect(submit).toHaveBeenLastCalledWith({ kind: 'popup_new_group' }));
  submit.mockClear();

  onStatus({ kind: 'popup_status_changed', status });
  expect(select.value).toBe('group-one');
  expect(capture.disabled).toBe(false);

  select.value = '';
  select.dispatchEvent(new Event('change'));
  capture.click();
  await vi.waitFor(() => expect(submit).toHaveBeenCalledWith({
    kind: 'popup_capture', mode: 'tab', destination: 'side_chat', newSideChat: true,
  }));
});

it('keeps the selected Browser Session when groups share a capture Session', async () => {
  const extensionDir = join(dirname(fileURLToPath(import.meta.url)), '../../../../../browser-extension');
  document.documentElement.innerHTML = readFileSync(join(extensionDir, 'popup.html'), 'utf8');
  const alpha = { browserSessionId: 'group-alpha', sessionId: 'session-shared', title: 'Alpha', tabCount: 1, color: 'blue' };
  const beta = { browserSessionId: 'group-beta', sessionId: 'session-shared', title: 'Beta', tabCount: 3, color: 'green' };
  const status = { connected: true, supportsCdpAutomation: true, groups: [alpha, beta] };
  const submit = vi.fn(async (_message: unknown) => ({ ok: true }));
  let onStatus: (message: unknown) => void = () => {};
  vi.stubGlobal('chrome', { runtime: {
    sendMessage: (message: { kind: string }) => message.kind === 'popup_status' ? Promise.resolve(status) : submit(message),
    connect: () => ({ onMessage: { addListener: (listener: typeof onStatus) => { onStatus = listener; } } }),
  } });
  await import('../../../../../browser-extension/popup.js');
  document.dispatchEvent(new Event('DOMContentLoaded'));
  const select = document.getElementById('destinationTargetSelect') as HTMLSelectElement;
  const label = document.getElementById('destinationTargetLabel')!;
  await vi.waitFor(() => expect([...select.options].map(option => option.value)).toContain(beta.browserSessionId));
  select.value = beta.browserSessionId;
  select.dispatchEvent(new Event('change'));
  for (const groups of [[alpha, beta], [beta, alpha]]) {
    onStatus({ kind: 'popup_status_changed', status: { ...status, groups } });
    expect(select.value).toBe(beta.browserSessionId);
    expect(label.textContent).toBe(beta.title);
  }
  document.getElementById('captureTabBtn')!.click();
  await vi.waitFor(() => expect(submit).toHaveBeenCalledWith({
    kind: 'popup_capture', mode: 'tab', destination: 'active_session', sessionId: beta.sessionId,
  }));
  select.value = alpha.browserSessionId;
  select.dispatchEvent(new Event('change'));
  expect(label.textContent).toBe(alpha.title);
});

it('waits for a Send tab result before allowing another capture', async () => {
  const extensionDir = join(dirname(fileURLToPath(import.meta.url)), '../../../../../browser-extension');
  document.documentElement.innerHTML = readFileSync(join(extensionDir, 'popup.html'), 'utf8');
  const status = { connected: true };
  const pending: ((result: { ok: boolean; error?: string }) => void)[] = [];
  const submit = vi.fn((_message: unknown) => new Promise(resolve => pending.push(resolve)));
  let onStatus: (message: unknown) => void = () => {};
  vi.stubGlobal('chrome', { runtime: {
    sendMessage: (message: { kind: string }) => message.kind === 'popup_status' ? Promise.resolve(status) : submit(message),
    connect: () => ({ onMessage: { addListener: (listener: typeof onStatus) => { onStatus = listener; } } }),
  } });
  await import('../../../../../browser-extension/popup.js');
  document.dispatchEvent(new Event('DOMContentLoaded'));
  const capture = document.getElementById('captureTabBtn') as HTMLButtonElement;
  await vi.waitFor(() => expect(document.getElementById('connectSection')?.hidden).toBe(true));
  document.getElementById('destSideChatBtn')!.click();
  capture.click();
  capture.click();
  onStatus({ kind: 'popup_status_changed', status: { ...status, machineLabel: 'Laptop' } });
  capture.click();
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    kind: 'popup_capture', mode: 'tab', destination: 'side_chat', newSideChat: true,
  });
  expect(capture.disabled).toBe(true);
  pending[0]!({ ok: false, error: 'Attachment limit reached (64). Remove one first.' });
  await vi.waitFor(() => expect(document.getElementById('feedbackText')?.textContent).toBe('Attachment limit reached (64). Remove one first.'));
  capture.click();
  expect(submit).toHaveBeenCalledTimes(2);
  pending[1]!({ ok: true });
  await vi.waitFor(() => expect(document.getElementById('feedbackText')?.textContent).toBe('Sent to Happier.'));
  capture.click();
  expect(submit).toHaveBeenCalledTimes(3);
  pending[2]!({ ok: true });
  await vi.waitFor(() => expect(capture.disabled).toBe(false));
});

it.each(['opening', 'capture'])('recovers in the same popup when active-tab lookup fails during %s', async (phase) => {
  const mock = createMockChrome();
  const tab = { id: 25, url: 'https://example.test', title: 'Example', groupId: -1, windowId: 1 };
  mock.tabs.set(tab.id, tab);
  mock.chrome.tabs.query.mockResolvedValue([tab]);
  const { createExtensionController } = await import('../../../../../browser-extension/background.js');
  const controller = createExtensionController(mock.chrome);
  await controller.init();
  await mock.sendPopupMessage({ kind: 'popup_connect' });
  mock.emitNativeMessage({ kind: 'bridge_ready' });
  if (phase === 'opening') mock.chrome.tabs.query.mockRejectedValueOnce(new Error('Tab lookup failed'));

  const extensionDir = join(dirname(fileURLToPath(import.meta.url)), '../../../../../browser-extension');
  document.documentElement.innerHTML = readFileSync(join(extensionDir, 'popup.html'), 'utf8');
  let closePopup = () => {};
  const statusPush = vi.fn();
  const sendMessage = vi.fn(mock.sendPopupMessage);
  vi.stubGlobal('chrome', { ...mock.chrome, runtime: { ...mock.chrome.runtime,
    sendMessage,
    connect: () => ({ onMessage: { addListener: (listener: (message: unknown) => void) => {
      closePopup = mock.openPopup(message => { statusPush(message); listener(message); });
    } } }),
  } });
  await import('../../../../../browser-extension/popup.js');
  document.dispatchEvent(new Event('DOMContentLoaded'));
  try {
    const sendTab = document.getElementById('captureTabBtn') as HTMLButtonElement;
    const pickElement = document.getElementById('pickElementBtn') as HTMLButtonElement;
    await vi.waitFor(() => expect(statusPush).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'popup_status_changed', status: expect.objectContaining({ consoleErrorCount: 0 }) }),
    ));
    await vi.waitFor(() => expect(sendTab.disabled).toBe(false));
    if (phase === 'capture') {
      mock.chrome.tabs.query.mockRejectedValueOnce(new Error('Tab lookup failed'));
      sendTab.click();
      await vi.waitFor(() => expect(sendTab.disabled).toBe(false));
      expect(pickElement.disabled).toBe(false);
      const captureCall = sendMessage.mock.calls.findIndex(([message]) =>
        (message as { kind?: string }).kind === 'popup_capture');
      await expect(sendMessage.mock.results[captureCall]!.value).resolves.toMatchObject({ ok: false, errorCode: 'no_active_tab' });
      expect(mock.postedNativeMessages).not.toContainEqual(expect.objectContaining({ kind: 'capture_submit' }));
    }
    sendTab.click();
    await vi.waitFor(() => expect(document.getElementById('feedbackText')?.textContent).toBe('Sent to Happier.'));
    expect(mock.postedNativeMessages.filter(message => (message as { kind?: string }).kind === 'capture_submit')).toHaveLength(1);
    expect(sendTab.disabled).toBe(false);
    expect(pickElement.disabled).toBe(false);
  } finally { closePopup(); controller.disconnect(); }
});

it('withdraws a borrowed tab through the popup while its first group is being created', async () => {
  const mock = createMockChrome();
  const tab = { id: 77, url: 'https://example.test/own', title: 'My tab', groupId: -1, windowId: 1 };
  mock.tabs.set(tab.id, tab);
  const { createExtensionController } = await import('../../../../../browser-extension/background.js');
  const controller = createExtensionController(mock.chrome);
  await controller.init();
  await mock.sendPopupMessage({ kind: 'popup_connect' });
  mock.emitNativeMessage({ kind: 'bridge_ready' });

  const extensionDir = join(dirname(fileURLToPath(import.meta.url)), '../../../../../browser-extension');
  document.documentElement.innerHTML = readFileSync(join(extensionDir, 'popup.html'), 'utf8');
  let closePopup = () => {};
  const sendMessage = vi.fn(mock.sendPopupMessage);
  vi.stubGlobal('chrome', { runtime: {
    sendMessage,
    connect: () => ({ onMessage: { addListener: (listener: (message: unknown) => void) => {
      closePopup = mock.openPopup(listener);
    } } }),
  } });
  const grouped = Promise.withResolvers<void>();
  const finishGrouping = Promise.withResolvers<void>();
  try {
    await import('../../../../../browser-extension/popup.js');
    document.dispatchEvent(new Event('DOMContentLoaded'));
    const detachAll = document.getElementById('detachAllBtn') as HTMLButtonElement;
    await vi.waitFor(() => expect(document.getElementById('connectSection')?.hidden).toBe(true));
    expect(detachAll.hidden).toBe(true);

    const group = mock.chrome.tabs.group.getMockImplementation()!;
    mock.chrome.tabs.group.mockImplementationOnce(async input => {
      const groupId = await group(input);
      grouped.resolve();
      await finishGrouping.promise;
      return groupId;
    });
    mock.emitNativeMessage({ kind: 'attach_tab', requestId: 'first-attach', tabId: tab.id, browserSessionId: 'group-one' });
    await grouped.promise;
    document.getElementById('moreMenuBtn')!.click();
    await vi.waitFor(() => expect(detachAll.closest('[hidden]')).toBeNull());
    detachAll.click();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ kind: 'popup_detach_all' }));
    finishGrouping.resolve();

    await vi.waitFor(() => expect(mock.postedNativeMessages).toContainEqual(expect.objectContaining({
      kind: 'bridge_reply', requestId: 'first-attach', ok: false, errorCode: 'user_revoked',
    })));
    expect(controller.getAttachedTabs().size).toBe(0);
    expect(mock.tabs.get(tab.id)).toMatchObject({ title: 'My tab', groupId: -1 });
  } finally { finishGrouping.resolve(); closePopup(); controller.disconnect(); }
});

it('shows the Detach all refusal, then confirms a successful retry after an inventory save fails', async () => {
  const mock = createMockChrome();
  const { createExtensionController } = await import('../../../../../browser-extension/background.js');
  const controller = createExtensionController(mock.chrome);
  await controller.init();
  await controller.handleNativeMessage({
    kind: 'open_tab', requestId: 'popup-detach', url: 'https://example.test', sessionId: 'detach-test',
  });
  await controller.handleNativeMessage({ kind: 'bridge_ready' });
  const tab = [...mock.tabs.values()][0]!;
  const groupId = tab.groupId;
  const extensionDir = join(dirname(fileURLToPath(import.meta.url)), '../../../../../browser-extension');
  document.documentElement.innerHTML = readFileSync(join(extensionDir, 'popup.html'), 'utf8');
  let closePopup = () => {};
  const restarted = createExtensionController(mock.chrome);
  const readInventory = mock.chrome.storage.session.get.getMockImplementation()!;
  const detach = vi.fn(mock.sendPopupMessage).mockImplementationOnce(async message => {
    closePopup();
    mock.stopWorker();
    mock.chrome.storage.session.get.mockRejectedValue(new Error('Inventory unavailable'));
    await restarted.init();
    return mock.sendPopupMessage(message);
  });
  vi.stubGlobal('chrome', { runtime: {
    sendMessage: (message: { kind: string }) =>
      message.kind === 'popup_detach_all' ? detach(message) : mock.sendPopupMessage(message),
    connect: () => ({ onMessage: { addListener: (listener: (message: unknown) => void) => {
      closePopup = mock.openPopup(listener);
    } } }),
  } });

  try {
    await import('../../../../../browser-extension/popup.js');
    document.dispatchEvent(new Event('DOMContentLoaded'));
    const groups = document.getElementById('groupsList')!;
    const feedback = document.getElementById('feedbackText')!;
    const menu = document.getElementById('moreMenuBtn')!;
    const detachAll = document.getElementById('detachAllBtn')!;
    await vi.waitFor(() => expect(groups.children).toHaveLength(1));

    menu.click();
    detachAll.click();
    await vi.waitFor(() => expect(feedback.textContent).toBe('Happier daemon is unavailable.'));
    expect(feedback.classList.contains('error')).toBe(true);
    expect(groups.children).toHaveLength(1);
    expect(groups.closest('[hidden]')).toBeNull();

    mock.chrome.storage.session.get.mockImplementation(readInventory);
    mock.chrome.storage.session.set.mockRejectedValueOnce(new Error('Inventory unavailable'));
    menu.click();
    detachAll.click();
    await vi.waitFor(() => expect(feedback.textContent).toBe('Detached all tabs.'));
    expect(feedback.classList.contains('error')).toBe(false);
    expect(detach).toHaveBeenCalledTimes(2);
    expect(restarted.getAttachedTabs().size).toBe(0);
    expect(mock.chrome.debugger.detach).toHaveBeenCalledExactlyOnceWith({ tabId: tab.id });
    expect(tab.groupId).toBe(groupId);
  } finally { closePopup(); restarted.disconnect(); controller.disconnect(); }
});

it('passes the detach owner refusal to the popup', async () => {
  const mock = createMockChrome();
  const { createExtensionController } = await import('../../../../../browser-extension/background.js');
  const controller = createExtensionController(mock.chrome);
  await controller.init();
  mock.chrome.alarms.clear.mockImplementationOnce(() => {
    throw new Error('Could not clear the keepalive alarm.');
  });
  try {
    await expect(mock.sendPopupMessage({ kind: 'popup_detach_all' })).resolves.toEqual({
      ok: false, errorCode: 'bridge_command_failed', error: 'Could not clear the keepalive alarm.',
    });
  } finally { controller.disconnect(); }
});

it('updates the connection reason on failure and recovery in an open Firefox popup', async () => {
  const extensionDir = join(dirname(fileURLToPath(import.meta.url)), '../../../../../browser-extension');
  document.documentElement.innerHTML = readFileSync(join(extensionDir, 'popup.html'), 'utf8');
  let status: { connected: boolean; supportsCdpAutomation?: boolean; errorCode?: string } | undefined;
  let onStatus: (message: unknown) => void = () => {};
  const send = vi.fn(async ({ kind }: { kind: string }) => {
    if (kind === 'popup_status' && status === undefined) throw new Error('Worker unreachable');
    if (kind === 'popup_connect') {
      status = { connected: false, supportsCdpAutomation: false, errorCode: 'daemon_unavailable' };
      return { ok: false, errorCode: 'daemon_unavailable', error: 'Happier daemon is unavailable.' };
    }
    if (kind === 'popup_capture') return { ok: true };
    return status;
  });
  vi.stubGlobal('chrome', { runtime: {
    id: 'browser-bridge@happier.dev', sendMessage: send,
    connect: () => ({ onMessage: { addListener: (listener: typeof onStatus) => { onStatus = listener; } } }),
  } });
  await import('../../../../../browser-extension/popup.js');
  document.dispatchEvent(new Event('DOMContentLoaded'));
  const connect = document.getElementById('connectBtn') as HTMLButtonElement;
  const text = () => document.body.textContent;
  await vi.waitFor(() => expect(document.getElementById('connectSection')?.hidden).toBe(false));
  expect(document.getElementById('agentPointerBtn')?.hidden).toBe(true);
  connect.click();
  await vi.waitFor(() => expect(text()).toContain('Happier daemon is unavailable.'));
  status = { connected: true, supportsCdpAutomation: false };
  onStatus({ kind: 'popup_status_changed', status });
  expect(text()).toContain('Firefox · Capture only');
  expect(text()).not.toContain('Happier daemon is unavailable.');
  document.getElementById('captureTabBtn')!.click();
  await vi.waitFor(() => expect(document.getElementById('feedbackText')?.textContent).toBe('Sent to Happier.'));
  status = { connected: false, supportsCdpAutomation: false, errorCode: 'daemon_unavailable' };
  onStatus({ kind: 'popup_status_changed', status });
  expect(text()).toContain('Happier daemon is unavailable.');
  expect(connect.disabled).toBe(false);
  connect.click();
  expect(document.getElementById('feedbackText')?.hidden).toBe(true);
  await vi.waitFor(() => expect(text()).toContain('Happier daemon is unavailable.'));
  expect(document.getElementById('copySetupBtn')?.closest('[hidden]')).toBeNull();
});

it.each(['before', 'after', 'never'] as const)('u65: shows the failed Send and a working capture control (connection lost and back %s the reply)', async (order) => {
  const extensionDir = join(dirname(fileURLToPath(import.meta.url)), '../../../../../browser-extension');
  document.documentElement.innerHTML = readFileSync(join(extensionDir, 'popup.html'), 'utf8');
  const online = { connected: true, supportsCdpAutomation: false };
  const failed = Promise.withResolvers<{ ok: boolean; errorCode: string; error: string }>();
  const submit = vi.fn().mockReturnValueOnce(failed.promise)
    .mockResolvedValueOnce({ ok: false, errorCode: 'runtime_action_disabled',
      error: 'Sending pages to Happier is turned off.' })
    .mockResolvedValueOnce({ ok: true });
  let publishStatus: (message: unknown) => void = () => {};
  vi.stubGlobal('chrome', { runtime: {
    sendMessage: ({ kind }: { kind: string }) => kind === 'popup_status' ? Promise.resolve(online) : submit(),
    connect: () => ({ onMessage: { addListener: (listener: typeof publishStatus) => { publishStatus = listener; } } }),
  } });
  await import('../../../../../browser-extension/popup.js');
  document.dispatchEvent(new Event('DOMContentLoaded'));
  const button = document.getElementById('captureTabBtn') as HTMLButtonElement;
  const feedback = document.getElementById('feedbackText')!;
  const update = (connected: boolean) => publishStatus({ kind: 'popup_status_changed', status: { ...online, connected } });
  await vi.waitFor(() => expect(document.body.textContent).toContain('Firefox · Capture only'));
  expect(button.disabled).toBe(false);
  button.click();
  expect(submit).toHaveBeenCalledOnce();
  if (order !== 'never') update(false);
  if (order === 'before') update(true);
  failed.resolve({ ok: false, errorCode: 'daemon_unavailable', error: 'Happier daemon is unavailable.' });
  if (order === 'after') {
    await vi.waitFor(() => expect(feedback.hidden).toBe(false));
    await vi.waitFor(() => expect(feedback.textContent).toBe('Happier daemon is unavailable.'));
    update(true);
  }
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  await vi.waitFor(() => expect(feedback.textContent).toBe('Could not send to Happier.'));
  update(true);
  expect(feedback.hidden).toBe(false);
  expect(submit).toHaveBeenCalledOnce();
  button.click();
  await vi.waitFor(() => expect(feedback.textContent).toBe('Sending pages to Happier is turned off.'));
  update(true);
  expect(feedback.hidden).toBe(false);
  button.click();
  await vi.waitFor(() => expect(feedback.textContent).toBe('Sent to Happier.'));
});

it.each(['local', 'session'] as const)('u65: lets a person Connect after a failed %s startup read', async storage => {
  const mock = createMockChrome();
  mock.tabs.set(77, { id: 77, url: 'https://example.test', title: 'Page', groupId: -1, windowId: 1 });
  const rejected = Promise.withResolvers<never>();
  mock.chrome.storage[storage].get.mockReturnValueOnce(rejected.promise);
  const { createExtensionController } = await import('../../../../../browser-extension/background.js');
  const controller = createExtensionController(mock.chrome);
  const starting = controller.init().catch(() => undefined);

  const extensionDir = join(dirname(fileURLToPath(import.meta.url)), '../../../../../browser-extension');
  document.documentElement.innerHTML = readFileSync(join(extensionDir, 'popup.html'), 'utf8');
  const send = vi.fn(mock.sendPopupMessage);
  let closePopup = () => {};
  vi.stubGlobal('chrome', { ...mock.chrome, runtime: { ...mock.chrome.runtime,
    sendMessage: send,
    connect: () => ({ onMessage: { addListener: (listener: (message: unknown) => void) => {
      closePopup = mock.openPopup(listener);
    } } }),
  } });
  await import('../../../../../browser-extension/popup.js');
  document.dispatchEvent(new Event('DOMContentLoaded'));
  try {
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ kind: 'popup_status' }));
    rejected.reject(new Error('Browser storage read failed'));
    await starting;
    let settled = false;
    void send.mock.results.find((_, index) =>
      (send.mock.calls[index]?.[0] as { kind?: string })?.kind === 'popup_status')?.value.then(() => { settled = true; });
    await vi.waitFor(() => expect(settled).toBe(true));
    expect(document.getElementById('connectSection')?.hidden).toBe(false);
    expect(mock.chrome.runtime.connectNative).not.toHaveBeenCalled();
    document.getElementById('connectBtn')!.click();
    await vi.waitFor(() => expect(mock.chrome.runtime.connectNative).toHaveBeenCalledOnce());
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    await vi.waitFor(() => expect(document.getElementById('captureTabBtn')?.hasAttribute('disabled')).toBe(false));
    document.getElementById('captureTabBtn')!.click();
    await vi.waitFor(() => expect(document.getElementById('feedbackText')?.textContent).toBe('Sent to Happier.'));
  } finally { closePopup(); controller.disconnect(); }
});

it('shows why an empty console capture leaves the Session draft alone', async () => {
  const mock = createMockChrome();
  const tab = { id: 25, url: 'https://example.test', title: 'Example', groupId: -1, windowId: 1 };
  mock.tabs.set(tab.id, tab);
  mock.chrome.tabs.query.mockResolvedValue([tab]);
  mock.chrome.scripting.executeScript.mockImplementation(async (...call: unknown[]) => {
    const { func, args } = call[0] as { func: (...args: unknown[]) => unknown; args: unknown[] };
    const result = vm.runInNewContext(`(${func.toString()})(...${JSON.stringify(args)})`, {
      window: {}, document: { title: tab.title, body: {}, querySelectorAll: () => [] },
      location: { href: tab.url }, performance: { getEntriesByType: () => [] },
    });
    return [{ result }];
  });
  const bridge = createExtensionCdpControlTransport();
  const draft: Array<ReturnType<typeof buildBrowserCaptureComposerAttachment>> = [];
  bridge.subscribeCaptures(capture => {
    const context = captureBrowserContext(redactExtensionBridgeCapturePayload(capture));
    draft.push(buildBrowserCaptureComposerAttachment(context, 'capture-test', 'Browser capture'));
  });
  mock.nativePort.postMessage.mockImplementation(message => {
    if (!message || typeof message !== 'object' || !('requestId' in message)
      || !('kind' in message) || message.kind !== 'capture_submit') return;
    // The test replaces the native process boundary; the daemon decides whether to deliver.
    void bridge.handleCaptureSubmit(message).then(result => {
      mock.emitNativeMessage({
        kind: 'capture_ack', requestId: message.requestId, ok: result.captured, ...result,
      });
    });
  });
  const { createExtensionController } = await import('../../../../../browser-extension/background.js');
  const controller = createExtensionController(mock.chrome);
  let closePopup = () => {};
  try {
    await controller.init();
    await mock.sendPopupMessage({ kind: 'popup_connect' });
    mock.emitNativeMessage({ kind: 'bridge_ready' });
    closePopup = await mountPreferencePopup(mock);
    const feedback = document.getElementById('feedbackText');
    document.getElementById('captureTabBtn')!.click();
    await vi.waitFor(() => expect(feedback?.textContent).toBe('Sent to Happier.'));
    expect(draft).toHaveLength(1);
    const before = [...draft];

    const consoleButton = document.getElementById('captureConsoleBtn') as HTMLButtonElement;
    expect(consoleButton.disabled).toBe(false);
    consoleButton.click();
    await vi.waitFor(() => expect(feedback?.textContent).toBe('Happier saw no console errors on this page.'));
    expect(draft).toEqual(before);
    expect(consoleButton.disabled).toBe(false);
  } finally {
    closePopup();
    controller.disconnect();
    bridge.dispose();
  }
});

describe('toolbar element capture handoff', () => {
  const cases: Array<{
    injection: 'normal' | 'missing' | 'rejected';
    browser?: 'chromium' | 'firefox';
    ack: { ok: boolean; errorCode?: string; error?: string; details?: unknown };
    repeat?: boolean;
    reconnect?: 'explicit reconnect' | 'native port drop';
    openShadow?: 'confirm' | 'escape';
    activation?: 'Enter' | 'Space';
    dom?: { length: number; character: string; truncated: boolean; id?: string; selectorPath?: string; legacy?: boolean };
  }> = [
    { injection: 'normal', browser: 'chromium', ack: { ok: true }, repeat: true, activation: 'Enter' },
    ...([
      { browser: 'chromium', reconnect: 'explicit reconnect' },
      { browser: 'firefox', reconnect: 'native port drop' },
    ] as const).map(scenario => ({
      ...scenario,
      injection: 'normal' as const,
      ack: { ok: false, errorCode: 'daemon_unavailable', error: 'Happier daemon is unavailable.' },
    })),
    ...[
      { length: 8000, character: 'a', truncated: false, id: 'release_button-1', selectorPath: 'read-only=button#release_button-1' },
      { length: 8001, character: 'a', truncated: true, id: 'release:button', selectorPath: 'read-only=button' },
      { length: 9017, character: 'a', truncated: true },
      { length: 6000, character: '界', truncated: true },
      { length: 8000, character: 'a', truncated: false, legacy: true },
    ].map(dom => ({ injection: 'normal', browser: 'chromium', ack: { ok: true }, dom } as const)),
    { injection: 'normal', browser: 'firefox', ack: { ok: true }, activation: 'Space' },
    { injection: 'normal', browser: 'chromium', ack: { ok: true }, openShadow: 'confirm',
      dom: { length: 240, character: 'x', truncated: false, selectorPath: 'read-only=button#inside-shadow' } },
    { injection: 'normal', browser: 'chromium', ack: { ok: true }, openShadow: 'escape' },
    { injection: 'normal', ack: { ok: false, errorCode: 'capture_target_unavailable', error: 'Choose a running Session.' } },
    { injection: 'normal', ack: {
      ok: false, errorCode: 'composer_attachment_limit', error: 'Attachment limit reached (64). Remove one first.',
      details: { status: 'limitExceeded', limit: 'composerAttachments', maximum: 64, actual: 65 },
    } },
    { injection: 'missing', ack: { ok: false, errorCode: 'capture_page_unavailable', error: 'Happier cannot capture this page.' } },
    { injection: 'rejected', ack: { ok: false, errorCode: 'capture_page_unavailable', error: 'Happier cannot capture this page.' } },
  ];
  it.each(cases)('closes before picking and presents the actual outcome: $injection / $browser / $ack.ok / $dom / $activation / $openShadow / $reconnect', async ({ ack, injection, browser, dom, repeat, activation, openShadow, reconnect }) => {
    const mock = createMockChrome();
    const replacement = createMockChrome();
    const replacementSubmissions = () => replacement.postedNativeMessages
      .map(message => message as { kind: string; requestId: string })
      .filter(message => message.kind === 'capture_submit');
    if (reconnect) {
      replacement.nativePort.postMessage.mockImplementation(message => { replacement.postedNativeMessages.push(message); });
      mock.chrome.runtime.connectNative.mockReturnValueOnce(mock.nativePort).mockReturnValue(replacement.nativePort);
    }
    const tab = { id: 25, url: 'https://example.test', title: 'Example', groupId: -1, windowId: 1 };
    mock.tabs.set(tab.id, tab);
    mock.chrome.tabs.query.mockResolvedValue([tab]);
    // The native host is the process boundary. Withhold its acknowledgement until after the popup closes.
    mock.nativePort.postMessage.mockImplementation(message => { mock.postedNativeMessages.push(message); });
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const { debugger: _debugger, tabGroups: _tabGroups, ...firefox } = mock.chrome;
    const controller = createExtensionController(browser === 'firefox' ? firefox : mock.chrome);
    await controller.init();
    await mock.sendPopupMessage({ kind: 'popup_connect' });
    mock.emitNativeMessage({ kind: 'bridge_ready', machineLabel: 'Browser test' });
    const extensionDir = join(dirname(fileURLToPath(import.meta.url)), '../../../../../browser-extension');
    document.documentElement.innerHTML = readFileSync(join(extensionDir, 'popup.html'), 'utf8');
    // A real page realm owns its constructed stylesheets; a detached document cannot adopt the popup's.
    const pageFrame = document.createElement('iframe');
    document.body.appendChild(pageFrame);
    const pageWindow = pageFrame.contentWindow! as Window & typeof globalThis;
    const pageDocument = pageWindow.document;
    pageDocument.body.innerHTML = '<button>Save changes</button>';
    const pageButton = pageDocument.querySelector('button')!;
    const sibling = pageDocument.createElement('button');
    if (openShadow) {
      const host = pageDocument.createElement('shop-card');
      pageDocument.body.append(host);
      pageButton.id = 'inside-shadow';
      host.attachShadow({ mode: 'open' }).append(sibling, pageButton);
    }
    const clickHoveredPageButton = () => {
      pageButton.dispatchEvent(new pageWindow.MouseEvent('mousemove', { bubbles: true, composed: true }));
      pageButton.click();
    };
    const activatePageButton = (key: 'Enter' | ' ') => {
      const down = pageButton.dispatchEvent(new pageWindow.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      // jsdom leaves the button's native activation click to the test.
      if (down && key === 'Enter') pageButton.click();
      const up = pageButton.dispatchEvent(new pageWindow.KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }));
      if (down && up && key === ' ') pageButton.click();
    };
    if (dom?.id) pageButton.id = dom.id;
    if (dom) pageButton.setAttribute('data-content', dom.character.repeat(dom.length - pageButton.outerHTML.length - ' data-content=""'.length));
    const shadows: ShadowRoot[] = [];
    const attachShadow = pageWindow.Element.prototype.attachShadow;
    vi.spyOn(pageWindow.Element.prototype, 'attachShadow').mockImplementation(function (this: Element, init) {
      const shadow = attachShadow.call(this, init);
      shadows.push(shadow);
      return shadow;
    });
    const contentListeners = new Set<(message: unknown) => void>();
    const contentChrome = { runtime: {
      sendMessage: (message: unknown) => mock.sendPopupMessage(message),
      onMessage: {
        addListener: (listener: (message: unknown) => void) => contentListeners.add(listener),
        removeListener: (listener: (message: unknown) => void) => contentListeners.delete(listener),
      },
    } };
    // Chrome owns serialization, DOM and extension messaging. The real injected capture runs beneath that boundary.
    const location = { href: tab.url };
    const page = vm.createContext({ document: pageDocument, window: pageWindow,
      location, Element: pageWindow.Element,
      CSSStyleSheet: pageWindow.CSSStyleSheet, chrome: contentChrome });
    const injectionErrors: unknown[] = [];
    mock.chrome.scripting.executeScript.mockImplementation(async (...call: unknown[]) => {
      const { func, args } = call[0] as { func: (...args: unknown[]) => unknown; args: unknown[] };
      try {
        const result = await vm.runInContext(`(${func.toString()})(...${JSON.stringify(args)})`, page);
        // An older extension omits the upstream truncation fact.
        if (dom?.legacy) delete result.outerHtmlTruncated;
        // Chrome may lose the serialized result or reject after the picker has run in the page.
        if (injection === 'rejected') throw new Error('Chrome lost the script result.');
        return injection === 'missing' ? [] : [{ result }];
      } catch (error) {
        injectionErrors.push(error);
        throw error;
      }
    });
    const sendToPage = vi.fn(async (_tabId: number, message: unknown) => {
      for (const listener of [...contentListeners]) listener(message);
    });
    Object.assign(mock.chrome.tabs, { sendMessage: sendToPage });
    let popupListener: (message: unknown) => void = () => {};
    let closeReopenedPopup = () => {};
    let closePopup = () => {};
    const close = vi.spyOn(window, 'close').mockImplementation(() => closePopup());
    vi.stubGlobal('chrome', { ...mock.chrome, runtime: { ...mock.chrome.runtime,
      sendMessage: mock.sendPopupMessage,
      connect: () => {
        closePopup = mock.openPopup(message => popupListener(message));
        return { onMessage: { addListener: (listener: typeof popupListener) => { popupListener = listener; } } };
      },
    } });
    await import('../../../../../browser-extension/popup.js');
    document.dispatchEvent(new Event('DOMContentLoaded'));
    try {
      await vi.waitFor(() => expect(document.getElementById('statusText')?.textContent).toContain(browser === 'firefox' ? 'Capture only' : 'Connected'));
      await vi.waitFor(() => expect(document.getElementById('pickElementBtn')?.hasAttribute('disabled')).toBe(false));
      document.getElementById('pickElementBtn')!.click();
      await vi.waitFor(() => expect(close, `Injection errors: ${injectionErrors.map(String).join('; ')}; executions: ${mock.chrome.scripting.executeScript.mock.calls.length}; feedback: ${document.getElementById('feedbackText')?.textContent}`).toHaveBeenCalledOnce());
      expect(mock.postedNativeMessages).not.toContainEqual(expect.objectContaining({ kind: 'capture_submit' }));
      if (reconnect) {
        closeReopenedPopup = mock.openPopup(() => {});
        if (reconnect === 'explicit reconnect') await mock.sendPopupMessage({ kind: 'popup_disconnect' });
        else mock.emitNativeDisconnect();
        await expect(mock.sendPopupMessage({ kind: 'popup_connect' })).resolves.toMatchObject({ ok: true });
        replacement.emitNativeMessage({ kind: 'bridge_ready', machineLabel: 'Reconnected browser test' });
        expect(mock.chrome.runtime.connectNative).toHaveBeenCalledTimes(2);
      }
      location.href = 'https://example.test/after-route-change';
      pageDocument.title = 'Changed page';
      if (activation) {
        const key = activation === 'Enter' ? 'Enter' : ' ';
        pageButton.focus();
        activatePageButton(key);
        const outline = shadows.at(-1)?.querySelector<HTMLElement>('.box');
        expect(outline?.style.left).toBe(`${pageButton.getBoundingClientRect().left}px`);
        expect(mock.postedNativeMessages).not.toContainEqual(expect.objectContaining({ kind: 'capture_submit' }));
        activatePageButton(key);
      } else if (openShadow) {
        sibling.dispatchEvent(new pageWindow.MouseEvent('mousemove', { bubbles: true, composed: true }));
        pageButton.click();
        if (openShadow === 'escape') {
          pageDocument.dispatchEvent(new pageWindow.KeyboardEvent('keydown', { key: 'Escape' }));
          await vi.waitFor(() => expect(contentListeners.size).toBe(0));
          expect(pageDocument.querySelector('[data-happier-element-picker]')).toBeNull();
          expect(mock.postedNativeMessages).not.toContainEqual(expect.objectContaining({ kind: 'capture_submit' }));
          return;
        }
        expect(mock.postedNativeMessages).not.toContainEqual(expect.objectContaining({ kind: 'capture_submit' }));
        pageButton.click();
      } else {
        clickHoveredPageButton();
      }
      if (reconnect) {
        await vi.waitFor(() => expect(sendToPage.mock.calls.length + replacementSubmissions().length).toBeGreaterThan(0));
        expect(replacementSubmissions()).toHaveLength(0);
        expect(mock.postedNativeMessages).not.toContainEqual(expect.objectContaining({ kind: 'capture_submit' }));
      } else if (injection === 'normal') {
        await vi.waitFor(() => expect(mock.postedNativeMessages).toContainEqual(expect.objectContaining({
          kind: 'capture_submit', destination: 'active_session', url: location.href, title: 'Changed page',
          payload: expect.objectContaining({ kind: 'element', text: 'Save changes', ...(openShadow ? { id: 'inside-shadow' } : {}) }),
        })));
        const submissions = mock.postedNativeMessages.filter(message => (message as { kind?: string }).kind === 'capture_submit') as { requestId: string }[];
        expect(submissions).toHaveLength(1);
        const [submitted] = submissions;
        expect(shadows.some(shadow => shadow.textContent?.includes('Sent to Happier.'))).toBe(false);
        mock.emitNativeMessage({ kind: 'capture_ack', requestId: submitted!.requestId, ...ack });
      }
      await vi.waitFor(() => expect(shadows.some(shadow => shadow.textContent?.includes(
        ack.ok ? 'Sent to Happier.' : ack.error!,
      ))).toBe(true));
      expect(contentListeners.size).toBe(0);
      expect(sendToPage).toHaveBeenCalledWith(tab.id, expect.objectContaining({ kind: 'capture_result', result: ack }));
      if (injection !== 'normal') {
        expect(mock.postedNativeMessages).not.toContainEqual(expect.objectContaining({ kind: 'capture_submit' }));
      }
      const result = shadows.find(shadow => shadow.querySelector('[role="status"], [role="alert"]'))!;
      expect(result.querySelector('[role]')?.getAttribute('role')).toBe(ack.ok ? 'status' : 'alert');
      if (dom) {
        expect(pageButton.outerHTML).toHaveLength(dom.length);
        const bridge = createExtensionCdpControlTransport();
        try {
          bridge.subscribeCaptures(capture => {
            const context = captureBrowserContext(redactExtensionBridgeCapturePayload(capture));
            const portable = buildBrowserCaptureComposerAttachment(context, 'capture-test', 'Browser capture');
            expect(readBrowserCaptureComposerAttachment(portable)?.contexts)
              .toContainEqual(expect.objectContaining({ kind: 'browserSelectedElement', selectorPath: dom.selectorPath ?? 'read-only=button' }));
            const snapshot = readBrowserCaptureComposerAttachment(portable)?.contexts
              .find(item => item.kind === 'browserDomSnapshotSummary');
            expect(snapshot).toMatchObject({ truncated: dom.truncated });
            if (snapshot?.kind !== 'browserDomSnapshotSummary') throw new Error('Missing DOM snapshot');
            if (dom.character === '界') expect(snapshot.summary.length).toBeLessThan(dom.length);
            else expect(snapshot.summary).toBe(pageButton.outerHTML.slice(0, 8000));
          });
          const submission = mock.postedNativeMessages.find(message => (message as { kind?: string }).kind === 'capture_submit');
          await expect(bridge.handleCaptureSubmit(submission)).resolves.toEqual({ captured: true });
        } finally { bridge.dispose(); }
      }
      const dismiss = result.querySelector('button') as HTMLButtonElement;
      if (reconnect) {
        const freshPick = mock.sendPopupMessage({ kind: 'popup_capture', mode: 'element' });
        await vi.waitFor(() => expect(shadows).toHaveLength(2));
        closeReopenedPopup();
        clickHoveredPageButton();
        await vi.waitFor(() => expect(replacementSubmissions()).toHaveLength(1));
        replacement.emitNativeMessage({ kind: 'capture_ack', requestId: replacementSubmissions()[0]!.requestId, ok: true });
        controller.disconnect();
        await expect(freshPick).resolves.toEqual({ ok: true });
        expect(sendToPage).toHaveBeenLastCalledWith(tab.id, expect.objectContaining({ kind: 'capture_result', result: { ok: true } }));
        expect(shadows[1]?.querySelector('[role="status"]')?.textContent).toBe('Sent to Happier.');
        expect(replacementSubmissions()).toHaveLength(1);
      } else if (repeat) {
        const nextPick = mock.sendPopupMessage({ kind: 'popup_capture', mode: 'element' });
        await vi.waitFor(() => expect(shadows).toHaveLength(2));
        dismiss.dispatchEvent(new pageWindow.MouseEvent('click', { bubbles: true, composed: true, cancelable: true }));
        expect(result.host.isConnected).toBe(false);
        expect(pageDocument.querySelectorAll('[data-happier-element-picker]')).toHaveLength(1);
        const submissions = () => mock.postedNativeMessages.filter(message =>
          (message as { kind?: string }).kind === 'capture_submit') as { requestId: string; payload: unknown }[];
        expect(submissions()).toHaveLength(1);
        clickHoveredPageButton();
        await vi.waitFor(() => expect(submissions()).toHaveLength(2));
        expect(submissions()[1]?.payload).toMatchObject({ tagName: 'button', text: 'Save changes' });
        const lastPick = mock.sendPopupMessage({ kind: 'popup_capture', mode: 'element' });
        await vi.waitFor(() => expect(mock.chrome.scripting.executeScript).toHaveBeenCalledTimes(3));
        const refusal = { ok: false, errorCode: 'composer_attachment_limit',
          error: 'Attachment limit reached (64). Remove one first.' };
        mock.emitNativeMessage({ kind: 'capture_ack', requestId: submissions()[1]!.requestId, ...refusal });
        await expect(nextPick).resolves.toMatchObject(refusal);
        expect(shadows[1]?.host.isConnected).toBe(true);
        expect(shadows[1]?.querySelector('[role="alert"]')?.textContent).toBe(refusal.error);
        await expect(lastPick).resolves.toMatchObject({ ok: false, error: 'Sending to Happier…' });
        expect(submissions()).toHaveLength(2);
        const followingPick = mock.sendPopupMessage({ kind: 'popup_capture', mode: 'element' });
        await vi.waitFor(() => expect(shadows).toHaveLength(3));
        clickHoveredPageButton();
        await vi.waitFor(() => expect(submissions()).toHaveLength(3));
        mock.emitNativeMessage({ kind: 'capture_ack', requestId: submissions()[2]!.requestId, ...ack });
        await expect(followingPick).resolves.toMatchObject(ack);
      } else {
        dismiss.click();
        expect(result.host.isConnected).toBe(false);
        expect(mock.chrome.scripting.executeScript).toHaveBeenCalledOnce();
      }
    } finally {
      vm.runInContext('globalThis.__happierCancelElementPick?.()', page);
      closePopup();
      closeReopenedPopup();
      controller.disconnect();
    }
  });

  it.each([
    { kind: 'popup_capture', mode: 'tab', submission: 'capture_submit' },
    { kind: 'popup_capture', mode: 'console', submission: 'capture_submit' },
    { kind: 'popup_capture', mode: 'console_errors', submission: 'capture_submit' },
    { kind: 'popup_new_group', mode: undefined, submission: 'tab_handoff' },
  ])('keeps $kind $mode on its original port while reading the active tab', async ({ kind, mode, submission }) => {
    const mock = createMockChrome();
    const replacement = createMockChrome();
    mock.chrome.runtime.connectNative.mockReturnValueOnce(mock.nativePort).mockReturnValue(replacement.nativePort);
    const { createExtensionController } = await import('../../../../../browser-extension/background.js');
    const controller = createExtensionController(mock.chrome);
    await controller.init();
    try {
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      mock.emitNativeMessage({ kind: 'bridge_ready' });
      const tab = { id: 25, url: 'https://example.test', title: 'Example', groupId: -1, windowId: 1 };
      let returnActiveTab!: (tabs: (typeof tab)[]) => void;
      mock.chrome.tabs.query.mockReturnValueOnce(new Promise(resolve => { returnActiveTab = resolve; }));
      mock.chrome.scripting.executeScript.mockResolvedValue([{ result: { kind: mode, errors: [] } }]);
      const pending = mock.sendPopupMessage({ kind, mode });
      await mock.sendPopupMessage({ kind: 'popup_disconnect' });
      await mock.sendPopupMessage({ kind: 'popup_connect' });
      replacement.emitNativeMessage({ kind: 'bridge_ready' });
      returnActiveTab([tab]);
      const posted = () => replacement.postedNativeMessages.find(
        message => (message as { kind: string }).kind === submission,
      ) as { requestId: string } | undefined;
      // Let a misrouted handoff finish at the process boundary too, so RED reports the result immediately.
      const reply = vi.fn();
      void pending.then(reply);
      await vi.waitFor(() => expect(posted() ?? reply.mock.calls[0]).toBeDefined());
      const request = posted();
      if (request && submission === 'tab_handoff') {
        replacement.emitNativeMessage({ kind: 'tab_handoff_ack', requestId: request.requestId, ok: true });
      }
      await expect(pending).resolves.toEqual({
        ok: false, errorCode: 'daemon_unavailable', error: 'Happier daemon is unavailable.',
      });
      expect(posted()).toBeUndefined();
      expect(mock.postedNativeMessages).not.toContainEqual(expect.objectContaining({ kind: submission }));
    } finally {
      controller.disconnect();
    }
  });

  it.each(['click', 'Escape'] as const)('lets a second Pick element take over from the first, then ends on %s', async (end) => {
    const { runActiveTabCapture } = await import('../../../../../browser-extension/capture.js');
    const listeners = new Set<unknown>();
    vi.stubGlobal('chrome', { runtime: { sendMessage: async () => {}, onMessage: {
      addListener: (listener: unknown) => listeners.add(listener), removeListener: (listener: unknown) => listeners.delete(listener),
    } } });
    document.documentElement.innerHTML = '<body><button>Save changes</button></body>';
    const first = runActiveTabCapture('element', 'for-session-a');
    const second = runActiveTabCapture('element', 'for-session-b');
    expect(document.querySelectorAll('[data-happier-element-picker]')).toHaveLength(1);
    const button = document.querySelector('button')!;
    if (end === 'click') button.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    button.click();
    if (end === 'Escape') button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await expect(first).resolves.toEqual({ kind: 'element', cancelled: true });
    await expect(second).resolves.toMatchObject(end === 'click' ? { kind: 'element', text: 'Save changes' } : { cancelled: true });
    // Only a sent element still waits for its outcome.
    expect(listeners.size).toBe(end === 'click' ? 1 : 0);
  });

  it('sends only the element that is outlined when the page changes under the pointer', async () => {
    const { runActiveTabCapture } = await import('../../../../../browser-extension/capture.js');
    document.documentElement.innerHTML = '<body><p id="old">Build failed</p><p id="new">Inserted above</p></body>';
    const old = document.getElementById('old')!;
    const inserted = document.getElementById('new')!;
    let sent = false;
    const pick = Promise.resolve(runActiveTabCapture('element')).then(result => { sent = true; return result; });
    old.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    inserted.click();
    await new Promise(resolve => setTimeout(resolve));
    expect(sent).toBe(false);
    inserted.click();
    await expect(pick).resolves.toMatchObject({ kind: 'element', text: 'Inserted above' });

    const still = Promise.resolve(runActiveTabCapture('element'));
    old.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    inserted.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    inserted.click();
    await expect(still).resolves.toMatchObject({ kind: 'element', text: 'Inserted above' });
  });
});
