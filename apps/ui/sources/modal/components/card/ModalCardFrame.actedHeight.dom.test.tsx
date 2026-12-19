/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { installModalComponentCommonModuleMocks } from '../modalComponentTestHelpers';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(document.documentElement, 'clientWidth', {
  configurable: true,
  value: 1440,
});
Object.defineProperty(document.documentElement, 'clientHeight', {
  configurable: true,
  value: 900,
});
installModalComponentCommonModuleMocks({
  reactNative: async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } =
      getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>(
        'node:module',
      );
    // The real react-native-web View decides which props reach the DOM: that is the boundary under test.
    return await vi.importActual(
      createRequire(import.meta.url).resolve('react-native-web'),
    );
  },
});

// Layout is the browser boundary: react-native-web reports onLayout from a ResizeObserver and offset sizes.
const observerCallbacks: ResizeObserverCallback[] = [];
const observed = new Set<Element>();
vi.stubGlobal(
  'ResizeObserver',
  class implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      observerCallbacks.push(callback);
    }
    disconnect(): void {}
    observe(target: Element): void {
      observed.add(target);
    }
    unobserve(target: Element): void {
      observed.delete(target);
    }
  },
);
const layout = { cardHeight: 760 };
Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
  configurable: true,
  get(this: HTMLElement) {
    return this.dataset.happyModalCardBoundary === 'true'
      ? layout.cardHeight
      : 0;
  },
});

const { ModalCardFrame } = await import('./ModalCardFrame');
const { View } = await import('react-native');

it('keeps the height a person pressed in on the web, so a shorter next step does not shrink and re-centre the card', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ModalCardFrame
          scrollHost="bounded"
          screenKey="add"
          dimensions={{ maxHeightRatio: 0.9 }}
          title="Add a sandbox"
        >
          <View testID="continue" />
        </ModalCardFrame>,
      ),
    );
    const card = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-happy-modal-card-boundary="true"]',
      ),
    ].pop()!;
    const deliverLayout = async () => {
      const entries = [...observed].map(
        (target) => ({ target }) as unknown as ResizeObserverEntry,
      );
      await act(async () => {
        for (const callback of observerCallbacks)
          callback(entries, {} as ResizeObserver);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };
    await deliverLayout();

    // The person presses Continue (a pointer press inside the card), then the next step lays out shorter.
    await act(async () => {
      document
        .querySelector('[data-testid="continue"]')!
        .dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    layout.cardHeight = 363;
    await deliverLayout();

    expect(card.style.minHeight).toBe('760px');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('opens each new screen at the top of its body, not at the previous screen’s scroll (PAGE-ACCEPT-176 R7-D2)', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const frame = (screenKey: string) => (
    <ModalCardFrame scrollHost="bounded" screenKey={screenKey} dimensions={{ maxHeightRatio: 0.9 }} title="Deploy an app">
      <View testID={`step-${screenKey}`} />
    </ModalCardFrame>
  );
  try {
    await act(async () => root.render(frame('where')));
    const body = document.querySelector<HTMLElement>('[data-testid="modal-card-body-viewport"]')!;
    // The person scrolled the previous step down to reach its Continue.
    body.scrollTop = 420;
    await act(async () => root.render(frame('deploy:details')));
    expect(body.scrollTop).toBe(0);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

async function renderCard(element: (extra: Readonly<{ loading: boolean }>) => React.ReactElement) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = async (loading: boolean) => act(async () => root.render(element({ loading })));
  const deliverLayout = async () => {
    const entries = [...observed].map((target) => ({ target }) as unknown as ResizeObserverEntry);
    await act(async () => {
      for (const callback of observerCallbacks) callback(entries, {} as ResizeObserver);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  const card = () => [...document.querySelectorAll<HTMLElement>('[data-happy-modal-card-boundary="true"]')].pop()!;
  return { render, deliverLayout, card, close: async () => { await act(async () => root.unmount()); container.remove(); } };
}

it('keeps the height a loading placeholder stood at when its answer is shorter, and still grows for a taller one', async () => {
  const { useKeepModalCardHeightOnLeave } = await import('./modalCardShownHeight');
  function Placeholder() {
    useKeepModalCardHeightOnLeave();
    return <View testID="placeholder" />;
  }
  const sheet = await renderCard(({ loading }) => (
    <ModalCardFrame scrollHost="bounded" screenKey="kind" dimensions={{ maxHeightRatio: 0.9 }} title="Where should this Session run?">
      {loading ? <Placeholder /> : <View testID="answer" />}
    </ModalCardFrame>
  ));
  try {
    layout.cardHeight = 549;
    await sheet.render(true);
    await sheet.deliverLayout();
    expect(sheet.card().style.minHeight).not.toBe('549px');
    // The read answers with fewer kinds than the placeholder drew.
    layout.cardHeight = 533;
    await sheet.render(false);
    await sheet.deliverLayout();
    expect(sheet.card().style.minHeight).toBe('549px');
  } finally {
    await sheet.close();
  }
});

it('fits a top-placed flow sheet to its content again after a press, so closing a disclosure gives its room back (owner ruling 2026-12-06)', async () => {
  const sheet = await renderCard(({ loading }) => (
    <ModalCardFrame scrollHost="bounded" screenKey="step-2" topPlacementDepth={0} dimensions={{ maxHeightRatio: 0.9 }}
      title="Start a Vercel sandbox">
      <View testID={loading ? 'more-open' : 'more-closed'} />
    </ModalCardFrame>
  ));
  try {
    // More settings is open: the step stands taller.
    layout.cardHeight = 620;
    await sheet.render(true);
    await sheet.deliverLayout();
    // The person presses More settings again to close it, and the step lays out at its closed height.
    await act(async () => {
      document.querySelector('[data-testid="more-open"]')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    layout.cardHeight = 430;
    await sheet.render(false);
    await sheet.deliverLayout();
    expect(sheet.card().style.minHeight).not.toBe('620px');
  } finally {
    await sheet.close();
  }
});

it('lets a new titled view fit its content after a press, when the host names no screens (FO-VISUAL-C item 3)', async () => {
  // A connect sheet's scanner switches to its paste view under a new title: the paste view fits, it does not keep the
  // scanner's height. The same title keeps what the person pressed in.
  const sheet = await renderCard(({ loading }) => (
    <ModalCardFrame scrollHost="bounded" dimensions={{ maxHeightRatio: 0.9 }}
      title={loading ? 'Scan the code on your new device' : 'Paste the link from your new device'}>
      <View testID={loading ? 'scanner' : 'paste'} />
    </ModalCardFrame>
  ));
  try {
    layout.cardHeight = 640;
    await sheet.render(true);
    await sheet.deliverLayout();
    await act(async () => {
      document.querySelector('[data-testid="scanner"]')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    layout.cardHeight = 420;
    await sheet.render(false);
    await sheet.deliverLayout();
    expect(sheet.card().style.minHeight).not.toBe('640px');
  } finally {
    await sheet.close();
  }
});
