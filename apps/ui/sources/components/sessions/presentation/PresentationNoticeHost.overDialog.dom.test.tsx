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
const { SessionCockpitChromeRegistryProvider, useReportSessionCockpitComposerChromeHeight } =
  await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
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
 * A notice docks at the bottom of the window in every case: a page's identity and a dialog's title and Close keep the top
 * edge, and the notice floats above every dialog so its Undo stays reachable.
 */
it('docks at the bottom with or without a dialog in front and keeps its Undo reachable above one', async () => {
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
    expect(stack()?.style.bottom, 'docked without a dialog').not.toBe('');
    expect(stack()?.style.top).toBe('');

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
    // The Undo above replaced the first notice; a new one docks at the bottom again.
    await act(async () => {
      publishPresentationNotice({
        key: 'later',
        message: 'Saved',
        severity: 'info',
        sticky: true,
      });
    });
    expect(stack()?.style.bottom, 'still docked once the dialog is gone').not.toBe('');
    expect(stack()?.style.top).toBe('');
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
 * The session composer owns the bottom edge of a session and carries its actions, so the docked notice stands above the
 * composer band's top (reported in window space through the cockpit chrome registry) instead of over it.
 */
it('stands above the session composer instead of over it', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  function Composer({ topFromBottom }: Readonly<{ topFromBottom: number }>) {
    const report = useReportSessionCockpitComposerChromeHeight(true);
    React.useLayoutEffect(() => { report(96, topFromBottom); }, [report, topFromBottom]);
    return null;
  }
  try {
    await act(async () => root.render(
      <SessionCockpitChromeRegistryProvider>
        <ModalProvider>
          <Composer topFromBottom={140} />
          <PresentationNoticeHost />
        </ModalProvider>
      </SessionCockpitChromeRegistryProvider>,
    ));
    await act(async () => {
      publishPresentationNotice({ key: 'sent', message: 'Message queued', severity: 'info', sticky: true });
    });
    expect(Number.parseFloat(stack()?.style.bottom ?? ''), 'above the composer band').toBeGreaterThan(140);
  } finally {
    await act(async () => {
      retirePresentationNotice();
      root.unmount();
    });
    container.remove();
  }
});
