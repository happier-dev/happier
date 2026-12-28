// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { ArtifactReviewPinV1 } from '@happier-dev/plugin-sdk/ui';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { SURFACE_CONTEXT_THEME_FIXTURE } from '@happier-dev/plugin-sdk/testing';
import type { DesignAppearanceSource } from '../ui/designAppearance.js';
import { mountDesignStudioView } from '../ui/systems/mountDesignStudioViews.js';
import designPreviewBrowser from './designPreviewBrowser.js';
import designSystemBrowser from './designSystemBrowser.js';
import { createPricingWork } from '../testkit/pricingWork.js';

const DESKTOP_LIGHT_APPEARANCE = { phone: false, mode: 'light', sideChatDocked: false, theme: SURFACE_CONTEXT_THEME_FIXTURE } as const;
const DESKTOP_LIGHT: DesignAppearanceSource = {
  current: () => DESKTOP_LIGHT_APPEARANCE,
  subscribe: () => () => {},
};

function trackAbortSignalListeners(signal: AbortSignal): { liveCount: () => number } {
  const active = new Set<EventListenerOrEventListenerObject>();
  const origAdd = signal.addEventListener.bind(signal);
  const origRemove = signal.removeEventListener.bind(signal);
  signal.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) => {
    if (type === 'abort' && listener) active.add(listener);
    return origAdd(type, listener, options);
  }) as typeof signal.addEventListener;
  signal.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) => {
    if (type === 'abort' && listener) active.delete(listener);
    return origRemove(type, listener, options);
  }) as typeof signal.removeEventListener;
  return { liveCount: () => active.size };
}

async function forceGcAndSettle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    global.gc?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  global.gc?.();
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (typeof globalThis.ResizeObserver === 'undefined') {
    class MockResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  }
  if (typeof window.matchMedia !== 'function') {
    window.matchMedia = (() => ({
      matches: false,
      media: '',
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

it('follows the host theme at fixed width in an open Design System preview', async () => {
    const root = document.createElement('div');
    root.style.colorScheme = 'light';
    document.body.append(root);
    const system = {
        v: 1,
        kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1,
        designMarkdown: '# Northstar',
        tokenModes: [
            { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-paper': '#F6F7EE' } },
            { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-paper': '#172820' } },
        ],
        provenance: [], specimens: [], assets: [],
    };
    let dispose: (() => void) | null;
    onTestFinished(async () => { await act(async () => dispose?.()); });
    await act(async () => {
        dispose = designSystemBrowser.mount(root, {
            title: 'Northstar',
            header: { kind: system.kind },
            body: { kind: 'text', text: JSON.stringify(system) },
            networkOff: true,
            signal: new AbortController().signal,
        });
    });

    const selectedMode = () => root.querySelector('[aria-label="Specimen mode"] [aria-selected="true"]')?.textContent?.trim();
    const paper = () => root.querySelector<HTMLElement>('.xs-app')?.style.getPropertyValue('--x-bg');
    expect(selectedMode()).toBe('Light');
    expect(paper()).toBe('#F6F7EE');

    await act(async () => { root.style.colorScheme = 'dark'; });

    expect(selectedMode()).toBe('Dark');
    expect(paper()).toBe('#172820');
});

describe('w86 Design plugin lifecycle memory leak closure pass #3', () => {
  it('P1: mountDesignStudioView removes its abort listener from base.signal when unmounted explicitly', async () => {
    const page = new AbortController();
    const tracker = trackAbortSignalListeners(page.signal);
    const CYCLES = 30;

    for (let i = 0; i < CYCLES; i += 1) {
      const container = document.createElement('div');
      document.body.append(container);
      let unmount!: () => void;
      await act(async () => {
        unmount = mountDesignStudioView({
          element: container,
          executeAction: async () => ({ status: 'success', result: { items: [], nextCursor: null, total: 0 } }) as never,
          signal: page.signal,
          appearance: DESKTOP_LIGHT,
          view: {
            kind: 'project',
            serverId: 'server-1',
            project: { projectKey: 'project', name: 'Project', sourceId: 'source-1' },
            flow: { kind: 'create' },
            onSaved() {},
            onLeave() {},
          },
        });
      });
      await act(async () => {
        unmount();
      });
      container.remove();
    }

    const leaked = tracker.liveCount();
    console.log(`[METRIC][P1] cycles=${CYCLES} leakedAbortListeners=${leaked}`);
    expect(leaked).toBe(0);
  }, 20_000);

  it('P2: designPreviewBrowser releases replaced pin/segment DOM nodes on re-render and detaches listeners on dispose()', async () => {
    const controller = new AbortController();
    const signalTracker = trackAbortSignalListeners(controller.signal);
    const work = createPricingWork();
    const frameId = Object.keys(work.frames)[0]!;
    const nodeId = work.frames[frameId]!.layerTree.roots[0]!;

    const root = document.createElement('div');
    document.body.append(root);

    let emitPins: ((pins: readonly ArtifactReviewPinV1[]) => void) | undefined;
    let selectedPins = 0;

    const dispose = designPreviewBrowser.mount(root, {
      header: {
        kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1,
        title: 'Preview',
        version: 1,
      } as never,
      body: { kind: 'text', text: JSON.stringify(work) },
      signal: controller.signal,
      review: {
        observePins(listener) {
          emitPins = listener;
          return () => {
            emitPins = undefined;
          };
        },
        selectPin() {
          selectedPins += 1;
        },
        connect() {},
        pick() {},
      },
    } as never);

    expect(typeof dispose).toBe('function');

    const activeFrameId = root.querySelector<HTMLSelectElement>('select[aria-label="Frame"]')?.value || frameId;
    const activeNodeId = work.frames[activeFrameId]?.layerTree.roots[0] ?? nodeId;
    const detachedPinRefs: WeakRef<HTMLButtonElement>[] = [];
    const detachedThemeRefs: WeakRef<HTMLButtonElement>[] = [];
    let staleDetachedPinClicks = 0;

    const PIN_CYCLES = 50;
    const emitAndCapturePin = (i: number) => {
      const prevPin = root.querySelector<HTMLButtonElement>('button.design-preview__pin');
      emitPins?.([
        { id: `pin-a-${i}`, label: '1', selected: false, anchor: { kind: 'design', frameId: activeFrameId, nodeId: activeNodeId, x: 0.2, y: 0.2 } as never },
        { id: `pin-b-${i}`, label: '2', selected: true, anchor: { kind: 'design', frameId: activeFrameId, nodeId: activeNodeId, x: 0.8, y: 0.8 } as never },
      ]);
      if (prevPin) {
        const before = selectedPins;
        prevPin.click();
        if (selectedPins > before) staleDetachedPinClicks += 1;
        detachedPinRefs.push(new WeakRef(prevPin));
      }
    };
    for (let i = 0; i < PIN_CYCLES; i += 1) {
      emitAndCapturePin(i);
    }

    const THEME_SWITCHES = 30;
    const switchAndCaptureTheme = (i: number) => {
      const targetName = i % 2 === 0 ? 'Dark' : 'Light';
      const btn = Array.from(root.getElementsByTagName('button')).find((el) => el.getAttribute('aria-label') === targetName) ?? null;
      if (btn) {
        btn.click();
        detachedThemeRefs.push(new WeakRef(btn));
      }
    };
    for (let i = 0; i < THEME_SWITCHES; i += 1) {
      switchAndCaptureTheme(i);
    }

    const lastLivePin = root.querySelector<HTMLButtonElement>('button.design-preview__pin');
    (dispose as () => void)();
    const beforePostDisposeClick = selectedPins;
    lastLivePin?.click();
    const postDisposeClicks = selectedPins - beforePostDisposeClick;

    await forceGcAndSettle();
    const retainedPins = detachedPinRefs.filter((ref) => ref.deref() !== undefined).length;
    const leakedInputSignalListeners = signalTracker.liveCount();
    const retainedThemeButtons = detachedThemeRefs.filter((ref) => ref.deref() !== undefined).length;

    console.log(
      `[METRIC][P2] leakedInputSignalListeners=${leakedInputSignalListeners} staleDetachedPinClicks=${staleDetachedPinClicks} postDisposeClicks=${postDisposeClicks} retainedThemeButtons=${retainedThemeButtons}/${detachedThemeRefs.length}`,
    );
    expect(leakedInputSignalListeners).toBe(0);
    expect(staleDetachedPinClicks).toBe(0);
    expect(postDisposeClicks).toBe(0);
    if (typeof global.gc === 'function') {
      expect(retainedPins).toBe(0);
      expect(retainedThemeButtons).toBe(0);
    }
  });
});
