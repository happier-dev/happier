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

import { createMockChrome } from './extension.testkit';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.replaceChildren(); });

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
  pending[0]!({ ok: false, error: 'Could not deliver to this Session.' });
  await vi.waitFor(() => expect(document.getElementById('feedbackText')?.textContent).toBe('Could not deliver to this Session.'));
  capture.click();
  expect(submit).toHaveBeenCalledTimes(2);
  pending[1]!({ ok: true });
  await vi.waitFor(() => expect(document.getElementById('feedbackText')?.textContent).toBe('Sent to Happier.'));
  capture.click();
  expect(submit).toHaveBeenCalledTimes(3);
  pending[2]!({ ok: true });
  await vi.waitFor(() => expect(capture.disabled).toBe(false));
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
  status = { connected: false, supportsCdpAutomation: false, errorCode: 'daemon_unavailable' };
  onStatus({ kind: 'popup_status_changed', status });
  expect(text()).toContain('Happier daemon is unavailable.');
  expect(connect.disabled).toBe(false);
});

describe('toolbar element capture handoff', () => {
  it.each([
    { injection: 'normal', browser: 'chromium', ack: { ok: true } },
    { injection: 'normal', browser: 'firefox', ack: { ok: true } },
    { injection: 'normal', ack: { ok: false, errorCode: 'capture_target_unavailable', error: 'Choose a running Session.' } },
    { injection: 'missing', ack: { ok: false, errorCode: 'capture_page_unavailable', error: 'Happier cannot capture this page.' } },
    { injection: 'rejected', ack: { ok: false, errorCode: 'capture_page_unavailable', error: 'Happier cannot capture this page.' } },
  ])('closes before picking and presents the actual outcome: $injection / $browser / $ack.ok', async ({ ack, injection, browser }) => {
    const mock = createMockChrome();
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
      location.href = 'https://example.test/after-route-change';
      pageDocument.title = 'Changed page';
      pageDocument.querySelector('button')!.click();
      if (injection === 'normal') {
        await vi.waitFor(() => expect(mock.postedNativeMessages).toContainEqual(expect.objectContaining({
          kind: 'capture_submit', destination: 'active_session', url: location.href, title: 'Changed page',
          payload: expect.objectContaining({ kind: 'element', text: 'Save changes' }),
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
      (result.querySelector('button') as HTMLButtonElement).click();
      expect(result.host.isConnected).toBe(false);
      expect(mock.chrome.scripting.executeScript).toHaveBeenCalledOnce();
    } finally { closePopup(); controller.disconnect(); }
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
    if (end === 'click') document.querySelector('button')!.click();
    else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await expect(first).resolves.toEqual({ kind: 'element', cancelled: true });
    await expect(second).resolves.toMatchObject(end === 'click' ? { kind: 'element', text: 'Save changes' } : { cancelled: true });
    // Only a sent element still waits for its outcome.
    expect(listeners.size).toBe(end === 'click' ? 1 : 0);
  });
});
