/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { installModalComponentCommonModuleMocks } from '@/modal/components/modalComponentTestHelpers';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
installModalComponentCommonModuleMocks({
  reactNative: async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } =
      getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>(
        'node:module',
      );
    return await vi.importActual(
      createRequire(import.meta.url).resolve('react-native-web'),
    );
  },
  text: async () => await vi.importActual('@/text'),
});
vi.mock('@/utils/web/radixCjs', async () => {
  const { createRadixCjsRealModule } =
    await import('@/dev/testkit/mocks/radixCjs');
  return await createRadixCjsRealModule();
});
vi.mock('@/utils/web/reactDomCjs', async () => {
  const dom = await import('react-dom');
  return { requireReactDOM: () => dom };
});
vi.mock('react-native-keyboard-controller', async () => {
  const { View } =
    await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    );
  return { KeyboardAvoidingView: View };
});

const { ModalProvider } = await import('@/modal/ModalProvider');
const { Modal } = await import('@/modal/ModalManager');
const { motionTokens } = await import('@/components/ui/motion/motionTokens');
const { ModalCardFrame } = await import('@/modal/components/card/ModalCardFrame');
const { PresentationNoticeHost } = await import('./PresentationNoticeHost');
const { publishPresentationNotice, retirePresentationNotice } =
  await import('./presentationNotices');

const stack = () =>
  document.querySelector<HTMLElement>(
    '[data-testid="presentation-notice-stack"]',
  );

afterEach(() => {
  retirePresentationNotice();
});

/**
 * A dialog's title and Close sit at its top edge, and the notice floats above every dialog so its Undo stays
 * reachable. The notice therefore docks at the bottom of the window while a dialog is in front, and returns to
 * its resting place under the header when the dialog has gone.
 */
it('docks at the bottom while a dialog is open, keeps its Undo reachable, and returns to the top when the dialog closes', async () => {
  vi.useFakeTimers();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const undo = vi.fn();
  function Form() {
    return (
      <div>
        <button data-testid="form-close">Close</button>
      </div>
    );
  }
  try {
    await act(async () =>
      root.render(
        <ModalProvider>
          <PresentationNoticeHost />
        </ModalProvider>,
      ),
    );
    await act(async () => {
      publishPresentationNotice({
        key: 'rail',
        message: 'Machines is on your rail now',
        severity: 'info',
        sticky: true,
      });
    });
    expect(stack(), 'the notice is shown').not.toBeNull();
    expect(stack()?.style.top, 'resting place without a dialog').not.toBe('');
    expect(stack()?.style.bottom).toBe('');

    let dialogId = '';
    await act(async () => {
      dialogId = Modal.show({ component: Form });
    });
    expect(stack()?.style.bottom, 'docked while a dialog is in front').not.toBe(
      '',
    );
    expect(stack()?.style.top).toBe('');

    // An Undo published from inside the dialog stays visible and works.
    await act(async () => {
      publishPresentationNotice({
        key: 'undo',
        message: 'Renamed',
        severity: 'info',
        undo: { label: 'Undo', run: undo },
      });
    });
    const button = document.querySelector<HTMLElement>(
      '[data-testid="current-session-presentation-notice-undo"]',
    )!;
    expect(button).not.toBeNull();
    await act(async () => button.click());
    expect(undo).toHaveBeenCalledOnce();

    await act(async () => {
      Modal.hide(dialogId);
    });
    await act(async () => {
      vi.advanceTimersByTime(motionTokens.overlay.modal.exitMs);
    });
    // The Undo above replaced the first notice; a new one rests under the header again.
    await act(async () => {
      publishPresentationNotice({
        key: 'later',
        message: 'Saved',
        severity: 'info',
        sticky: true,
      });
    });
    expect(stack()?.style.top, 'back under the header once the dialog is gone').not.toBe('');
    expect(stack()?.style.bottom).toBe('');
  } finally {
    await act(async () => {
      retirePresentationNotice();
      root.unmount();
    });
    vi.useRealTimers();
    container.remove();
  }
});

/**
 * A route can present its flow sheet itself (Connect, restore and share routes stand a `ModalCardFrame` on the route page,
 * not on the modal stack). That sheet is just as much in front: its picture and title keep the top edge, so the notice
 * docks at the bottom while it is presented and returns under the header once it has gone.
 */
it('docks at the bottom while a route presents its own sheet outside the modal stack', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (sheet: boolean) =>
    root.render(
      <ModalProvider>
        {sheet ? (
          <ModalCardFrame header="question" title="Add the new device?" scrollHost="bounded">
            <div />
          </ModalCardFrame>
        ) : null}
        <PresentationNoticeHost />
      </ModalProvider>,
    );
  try {
    await act(async () => render(true));
    await act(async () => {
      publishPresentationNotice({ key: 'added', message: 'Marta\'s phone was added.', severity: 'info', sticky: true });
    });
    expect(stack()?.style.bottom, 'docked while the route sheet is in front').not.toBe('');
    expect(stack()?.style.top).toBe('');

    await act(async () => render(false));
    expect(stack()?.style.top, 'back under the header once the sheet has gone').not.toBe('');
    expect(stack()?.style.bottom).toBe('');
  } finally {
    await act(async () => {
      retirePresentationNotice();
      root.unmount();
    });
    container.remove();
  }
});
