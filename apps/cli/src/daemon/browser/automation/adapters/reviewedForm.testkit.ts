import type { BrowserAutomationActionRequestV1 } from '@happier-dev/protocol/browser/automation/v1';
import type { LoopbackWebSocketJsonClientV1 } from '../../../../plugins/runtime/exec/privateContract';

import { createBrowserSidecarCdpControlAdapter } from '../../sidecar/controlAdapter';
import { createBrowserSidecarCdpTransport } from '../../sidecar/cdpTransport';
import { createSnapshotCaptureTestRoutes, createSnapshotMaskingFixture } from '../../context/cdp/snapshotMasking.testkit';
import { executeBrowserAutomationAction } from '../actions';
import { createBrowserAutomationCdpAdapter } from './cdp';
import { createControlAdapterAutomationTransport } from './controlBridge';

const view = { browserSessionId: 'browser', viewId: 'draft' } as const;

/**
 * A managed page whose DOM is the test's own jsdom document. Only the CDP peer and layout are substituted;
 * the controller, page binding, input adapter, redaction and result envelope are the production path.
 */
export async function createReviewedFormPage(snapshotFields?: Parameters<typeof createSnapshotMaskingFixture>[0]) {
  type PageElement = { isConnected: boolean; closest(selector: string): unknown; click(): void; dispatchEvent(event: unknown): boolean;
    form?: { requestSubmit(): void } | null; tagName: string; type?: string; selectionStart?: number | null; selectionEnd?: number | null;
    setRangeText?(text: string, start: number, end: number, mode: 'end'): void };
  // jsdom has no layout: a connected element that is not inside a hidden one is on screen, each at a place of its own.
  const page = globalThis as unknown as { Element: { prototype: { getClientRects: unknown; scrollIntoView: unknown } };
    document: { body: { innerHTML: string }; activeElement: PageElement | null; elementFromPoint: unknown; querySelectorAll(selector: string): ArrayLike<PageElement> } };
  const elements = () => Array.from(page.document.querySelectorAll('*'));
  page.Element.prototype.getClientRects = function (this: PageElement) {
    return this.isConnected && !this.closest('[hidden]') ? [{ left: elements().indexOf(this) * 10, top: 0, width: 10, height: 10 }] : [];
  };
  const elementFromPoint = (x: number): PageElement | null => elements()[Math.floor(x / 10)] ?? null;
  page.document.elementFromPoint = elementFromPoint;
  /** What Chromium does with delivered input: a click activates what is under it, Enter in a field sends its form. */
  const deliver = (params: Record<string, unknown> = {}) => {
    if (params.type === 'mouseReleased' && params.button === 'left') elementFromPoint(Number(params.x))?.click();
    if (params.type === 'mouseMoved') elementFromPoint(Number(params.x))?.dispatchEvent(new (globalThis as unknown as { Event: new (type: string) => unknown }).Event('mouseenter'));
    if (params.type !== 'keyDown') return;
    const focused = page.document.activeElement;
    focused?.dispatchEvent(new (globalThis as unknown as { Event: new (type: string, init: object) => unknown }).Event('keydown', { bubbles: true }));
    if (params.text !== '\r') return;
    if (focused?.tagName === 'INPUT') {
      // Enter presses the form's own send button, on screen or not; a form without one is sent as it is.
      const button = Array.from(page.document.querySelectorAll('button,input')).find(control => control.form === focused.form && control.type === 'submit');
      if (button) button.click();
      else focused.form?.requestSubmit();
    }
    else focused?.click();
  };
  page.Element.prototype.scrollIntoView = () => {};
  const listeners = new Set<(message: unknown) => void | Promise<void>>();
  const emit = async (message: unknown) => { for (const listener of [...listeners]) await listener(message); };
  let beforeReply: ((method: string) => Promise<void> | undefined) | undefined;
  let opened = false;
  const remoteObjects = new Map<string, unknown>();
  const client: LoopbackWebSocketJsonClientV1 = {
    closed: new Promise<void>(() => {}),
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async sendJson(message) {
      const { id, method, params } = message as { id: number; method: string; params?: Record<string, unknown> };
      if (method === 'Input.insertText' && typeof params?.text === 'string') {
        // Model Chromium's delivery to the focused text input at the CDP boundary.
        const input = page.document.activeElement;
        if (input?.tagName === 'INPUT') {
          const { Event } = globalThis as unknown as { Event: new (type: string, init: object) => { defaultPrevented: boolean } };
          const announced = new Event('beforeinput', { bubbles: true, cancelable: true });
          input.dispatchEvent(announced);
          if (!announced.defaultPrevented) {
            input.setRangeText?.(params.text, input.selectionStart ?? 0, input.selectionEnd ?? 0, 'end');
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
      } else if (method.startsWith('Input.')) deliver(params);
      const evaluate = async () => {
        const evaluated: unknown = (0, eval)(String(params?.expression));
        const value = params?.awaitPromise ? await evaluated : evaluated;
        if (params?.returnByValue === false && value && typeof value === 'object') {
          const objectId = String(id);
          remoteObjects.set(objectId, value);
          return { result: { objectId } };
        }
        return { result: { value } };
      };
      if (method === 'Runtime.releaseObject') remoteObjects.delete(String(params?.objectId));
      const result = method === 'Target.createTarget' ? { targetId: 'target' }
        : method === 'Target.attachToTarget' ? { sessionId: 'cdp' }
        : method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'main-frame' } } }
        : method === 'Page.createIsolatedWorld' ? { executionContextId: 7 }
        : method === 'Page.getNavigationHistory' ? { currentIndex: 0, entries: [{ url: 'https://mail.example.test/', title: 'Mail' }] }
        : method === 'Runtime.evaluate' ? await evaluate()
        : method === 'Runtime.callFunctionOn' ? { result: { value: (0, eval)(`(${String(params?.functionDeclaration)})`)
            .call(remoteObjects.get(String(params?.objectId))) as unknown } }
        : method === 'DOMSnapshot.captureSnapshot' ? createSnapshotMaskingFixture(snapshotFields)
        : {};
      const pending = beforeReply?.(method);
      if (pending) await pending;
      // Chromium reports the new document: only then is the page there. A test that commits its own page does so in the hook.
      else if (opened && method === 'Page.navigate') {
        await emit({ sessionId: 'cdp', method: 'Page.frameNavigated', params: { frame: { id: 'main-frame', loaderId: `navigation:${id}`, url: params?.url } } });
      }
      await emit({ id, result });
    },
  };
  const transport = createBrowserSidecarCdpTransport({ client });
  const control = createBrowserSidecarCdpControlAdapter({ browserSessionId: view.browserSessionId, sidecarId: 'sidecar', transport });
  await control.dispatchCommand({ kind: 'openView', commandId: 'open', ...view, platform: 'web', focus: false,
    target: { kind: 'externalUrl', targetId: 'external', url: 'https://mail.example.test/' } });
  // Chromium reports the requested page once it is there; only what follows is a change of page.
  const firstPage = { id: 'main-frame', loaderId: 'https://mail.example.test/', url: 'https://mail.example.test/' };
  await emit({ sessionId: 'cdp', method: 'Page.frameNavigated', params: { frame: firstPage } });
  await emit({ sessionId: 'cdp', method: 'Page.frameStoppedLoading', params: { frameId: 'main-frame' } });
  opened = true;
  const contextCapture = { transport, resolvePageHandle: control.resolvePageHandle, getNavigationState: control.getNavigationState,
    subscribeCdpEvents: transport.subscribeCdpEvents };
  const browserContext = createSnapshotCaptureTestRoutes(contextCapture);
  const adapter = createBrowserAutomationCdpAdapter({ transport: createControlAdapterAutomationTransport({
    adapter: control, contextCapture, browserContext,
  }) });
  const readGeneration = () => control.getNavigationState(view)?.navigationGeneration ?? 0;
  const timeline: unknown[] = [];
  return {
    ...view,
    adapter,
    browserContext,
    readGeneration,
    timeline,
    /** Delay an acknowledgement from the page while keeping the real CDP client and Machine running. */
    beforeReply(hook: typeof beforeReply) { beforeReply = hook; },
    /** Chromium commits another document in this tab, and reports it whenever it is ready. */
    async commitPage(url: string, html: string) {
      page.document.body.innerHTML = html;
      await emit({ sessionId: 'cdp', method: 'Page.frameNavigated', params: { frame: { id: 'main-frame', loaderId: url, url } } });
      await emit({ sessionId: 'cdp', method: 'Page.frameStoppedLoading', params: { frameId: 'main-frame' } });
    },
    async execute(request: BrowserAutomationActionRequestV1, signal?: AbortSignal) {
      const { result, timelineEntry } = await executeBrowserAutomationAction({
        request, adapter, controlEpoch: 0, navigationGenerationBefore: readGeneration(), getNavigationGenerationAfter: readGeneration,
        generateTimelineEntryId: () => `entry:${request.automationRequestId}`,
        executionContext: { ...(signal ? { signal } : {}), ...(request.timeoutMs ? { deadlineMs: Date.now() + request.timeoutMs } : {}) },
      });
      timeline.push(timelineEntry);
      return result;
    },
    dispose() { control.dispose(); transport.dispose(); },
  };
}
