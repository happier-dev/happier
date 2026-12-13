import { act, useState } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { View } from 'react-native';

import {
  installHostedWebPluginUiHostApiClientBootstrap,
  type HostedWebPluginUiClientRealm,
} from '../../../plugin-sdk/src/ui/hostedWebClientBootstrapCore.js';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import {
  createHostApiStub,
  createSurfaceContext,
} from '../surfaceFixture.testSupport.js';
import { FlowSheet } from './FlowSheet.js';
import { PluginUiProvider } from './PluginUiProvider.js';

// A hosted guest is a document whose realm the SDK bootstrap controls. The bootstrap is the one signal that this
// realm is hosted, so the test installs it for real rather than naming the realm in the test.
const identity = { instanceId: 'hosted-flow', mountNonce: 'flow-nonce' };
const hostOrigin = 'https://host.test';

const dialogPrototype = HTMLDialogElement.prototype;
const savedDialog = {
  showModal: Object.getOwnPropertyDescriptor(dialogPrototype, 'showModal'),
  close: Object.getOwnPropertyDescriptor(dialogPrototype, 'close'),
};
const savedParent = Object.getOwnPropertyDescriptor(window, 'parent')!;
const savedAnimate = Object.getOwnPropertyDescriptor(
  Element.prototype,
  'animate',
);
const modalOpens = vi.fn();

// The SDK installs one controller per realm for its lifetime, as it does in a hosted frame.
beforeAll(() => {
  const parent = { postMessage: vi.fn() };
  Object.defineProperties(window, {
    parent: { configurable: true, value: parent },
    __HAPPIER_UI_FRAME_BOOTSTRAP_V1__: {
      configurable: true,
      value: { identity, frameOrigin: window.location.origin, hostOrigin },
    },
  });
  expect(
    installHostedWebPluginUiHostApiClientBootstrap(
      window as unknown as HostedWebPluginUiClientRealm,
    ),
  ).toBe(true);
});

afterAll(() => {
  Object.defineProperty(window, 'parent', savedParent);
  Reflect.deleteProperty(window, '__HAPPIER_UI_FRAME_BOOTSTRAP_V1__');
});

function resolveAnimation() {
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    value: vi.fn(() => ({ finished, cancel() {} })),
  });
  return finish;
}

beforeEach(() => {
  // jsdom has no dialog top layer; record that the presenter asks for the modal one.
  Object.defineProperties(dialogPrototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        modalOpens();
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
});

afterEach(() => {
  modalOpens.mockClear();
  for (const [key, descriptor] of Object.entries(savedDialog)) {
    if (descriptor) Object.defineProperty(dialogPrototype, key, descriptor);
    else Reflect.deleteProperty(dialogPrototype, key);
  }
  if (savedAnimate)
    Object.defineProperty(Element.prototype, 'animate', savedAnimate);
  else Reflect.deleteProperty(Element.prototype, 'animate');
});

function mountFlow(onOpenChange = vi.fn(), reducedMotion = false) {
  function Guest() {
    const [open, setOpen] = useState(true);
    return (
      <FlowSheet
        open={open}
        onOpenChange={(next) => {
          onOpenChange(next);
          setOpen(next);
        }}
        title="Save to library"
        subtitle="Reusable in this Design system"
        footer={<View testID="footer" />}
      >
        <View testID="body" />
      </FlowSheet>
    );
  }
  const base = createSurfaceContext();
  const context = reducedMotion ? { ...base, reducedMotion } : base;
  return mountThroughReactNativeWeb(
    <PluginUiProvider context={context} hostApi={createHostApiStub(context)}>
      <Guest />
    </PluginUiProvider>,
  );
}

describe('FlowSheet in a hosted guest realm', () => {
  it('opens the framed sheet as a modal dialog holding the question head, body and footer', () => {
    const mount = mountFlow();
    try {
      const dialog =
        mount.container.querySelector<HTMLDialogElement>('dialog[open]');
      expect(dialog).not.toBeNull();
      expect(modalOpens).toHaveBeenCalledTimes(1);
      expect(dialog!.getAttribute('aria-label')).toBe('Save to library');
      expect(dialog!.textContent).toContain('Reusable in this Design system');
      expect(dialog!.querySelector('[data-testid="body"]')).not.toBeNull();
      expect(dialog!.querySelector('[data-testid="footer"]')).not.toBeNull();
      expect(dialog!.querySelector('[aria-label="Close"]')).not.toBeNull();
    } finally {
      mount.unmount();
    }
  });

  it('dismisses through the close request, the scrim and the close control, but not on a press inside the sheet', () => {
    const onOpenChange = vi.fn();
    const mount = mountFlow(onOpenChange);
    try {
      const dialog =
        mount.container.querySelector<HTMLDialogElement>('dialog[open]')!;
      act(() =>
        dialog.querySelector<HTMLElement>('[data-testid="body"]')!.click(),
      );
      expect(onOpenChange).not.toHaveBeenCalled();
      // Escape (and the platform's Back gesture) reach a modal dialog as `cancel`; the sheet closes through onOpenChange.
      const cancel = new Event('cancel', { cancelable: true });
      act(() => {
        dialog.dispatchEvent(cancel);
      });
      expect(cancel.defaultPrevented).toBe(true);
      expect(onOpenChange).toHaveBeenLastCalledWith(false);
    } finally {
      mount.unmount();
    }

    const scrim = mountFlow(onOpenChange);
    try {
      act(() =>
        scrim.container
          .querySelector<HTMLDialogElement>('dialog[open]')!
          .click(),
      );
      expect(onOpenChange).toHaveBeenCalledTimes(2);
    } finally {
      scrim.unmount();
    }

    const control = mountFlow(onOpenChange);
    try {
      act(() =>
        control.container
          .querySelector<HTMLElement>('[aria-label="Close"]')!
          .click(),
      );
      expect(onOpenChange).toHaveBeenCalledTimes(3);
    } finally {
      control.unmount();
    }
  });

  it('keeps the sheet mounted through its exit motion, then closes the dialog', async () => {
    const finish = resolveAnimation();
    const mount = mountFlow();
    try {
      const dialog =
        mount.container.querySelector<HTMLDialogElement>('dialog[open]')!;
      act(() =>
        dialog.dispatchEvent(new Event('cancel', { cancelable: true })),
      );
      expect(dialog.open).toBe(true);
      expect(dialog.querySelector('[data-testid="body"]')).not.toBeNull();
      await act(async () => {
        finish();
        await Promise.resolve();
      });
      expect(mount.container.querySelector('dialog')).toBeNull();
    } finally {
      mount.unmount();
    }
  });

  it('leaves at once when the person prefers reduced motion', () => {
    resolveAnimation();
    const mount = mountFlow(vi.fn(), true);
    try {
      const dialog =
        mount.container.querySelector<HTMLDialogElement>('dialog[open]')!;
      act(() =>
        dialog.dispatchEvent(new Event('cancel', { cancelable: true })),
      );
      expect(mount.container.querySelector('dialog')).toBeNull();
    } finally {
      mount.unmount();
    }
  });
});
