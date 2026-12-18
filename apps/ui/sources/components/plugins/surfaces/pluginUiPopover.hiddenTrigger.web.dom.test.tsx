/**
 * @vitest-environment jsdom
 */
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { Popover } from '@happier-dev/plugin-ui';
import { PluginUiProvider } from '@happier-dev/plugin-ui/advanced';

import { PluginUiPresentationHostProviderInternal } from '../../../../../../packages/plugin-ui/src/presentationHost/context';
import {
  createHostApiStub,
  createSurfaceContext,
} from '../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport';

import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { createPluginUiPrivatePresentationHost } from './pluginUiPrivatePresentationHost';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// DBW-QA-DEPLOYED-1214 (desktop web 1280×577): the Workbench's Export chooser, opened from the selection bar while its
// toolbar trigger is hidden, stood at y −35 with its Save file out of reach.
const viewport = vi.hoisted(() => ({ width: 1280, height: 577 }));

vi.mock('react-native', async () => {
  const actual =
    await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    );
  return {
    ...actual,
    Platform: {
      ...actual.Platform,
      OS: 'web',
      select: <T,>(
        values: Readonly<{
          web?: T;
          default?: T;
          native?: T;
          ios?: T;
          android?: T;
        }>,
      ) =>
        values.web ??
        values.default ??
        values.native ??
        values.ios ??
        values.android,
    },
    useWindowDimensions: () => ({ ...viewport, scale: 1, fontScale: 1 }),
    Dimensions: {
      get: () => ({ ...viewport, scale: 1, fontScale: 1 }),
      addEventListener: () => ({ remove: () => {} }),
    },
  };
});

vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

vi.mock('@/components/markdown/MarkdownView', () => ({
  MarkdownView: () => null,
}));
vi.mock('@/components/ui/code/blocks/CodeBlockView', () => ({
  CodeBlockView: () => null,
}));

vi.mock('@/utils/web/radixCjs', async () => {
  const { createRadixCjsRealModule } =
    await import('@/dev/testkit/mocks/radixCjs');
  return await createRadixCjsRealModule();
});

vi.mock('@/utils/web/reactDomCjs', async () => {
  const ReactDOM = await import('react-dom');
  return { requireReactDOM: () => ReactDOM };
});

vi.mock('react-native-keyboard-controller', () => ({
  KeyboardAvoidingView: (
    props: React.PropsWithChildren<Record<string, unknown>>,
  ) => React.createElement('div', props, props.children),
}));

/** Where the toolbar's Export… stands: the trailing end of the Data tab's header row. */
const SLOT = { x: 1204, y: 130 };
const CHOOSER = { width: 360, height: 200 };

function readPx(value: string): number | null {
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(value);
  return match ? Number(match[1]) : null;
}

/**
 * jsdom has no layout. Inside the toolbar slot a box measures as its own stated size (an empty box is 0×0), set at
 * the slot; the floating chooser measures as its content.
 */
function installGeometry(): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      if (this.closest('[data-testid="toolbar-slot"]')) {
        const width = readPx(this.style.width) ?? 0;
        const height = readPx(this.style.height) ?? 0;
        return new DOMRect(SLOT.x - width, SLOT.y - height / 2, width, height);
      }
      return new DOMRect(0, 0, CHOOSER.width, CHOOSER.height);
    },
  );
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(0), 0),
  );
  vi.stubGlobal('cancelAnimationFrame', (handle: number) =>
    window.clearTimeout(handle),
  );
}

function ChooserHarness(props: Readonly<{ onOpenChange?: (open: boolean) => void; opener?: boolean }>) {
  const [open, setOpen] = React.useState(props.opener !== true);
  const context = React.useMemo(() => createSurfaceContext(), []);
  const host = React.useMemo(
    () => createPluginUiPrivatePresentationHost(undefined),
    [],
  );
  return (
    <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <PluginUiPresentationHostProviderInternal host={host}>
        {props.opener ? (
          <Tooltip testID="opener" label="Export selected" focusable={false}>
            <button type="button" aria-label="Export selected" onClick={() => setOpen(true)} />
          </Tooltip>
        ) : null}
        <div data-testid="toolbar-slot">
          {/* A composed control (the selection bar) opened it; its own trigger is hidden. */}
          <Popover
            open={open}
            onOpenChange={(next) => {
              props.onOpenChange?.(next);
              setOpen(next);
            }}
            trigger="Export…"
            triggerAccessibilityLabel="Export…"
            triggerHidden
            triggerAppearance="control"
            triggerSize="small"
          >
            <button type="button" data-testid="save-file">
              Save file…
            </button>
          </Popover>
        </div>
      </PluginUiPresentationHostProviderInternal>
    </PluginUiProvider>
  );
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  if (root)
    await act(async () => {
      root?.unmount();
    });
  root = null;
  container?.remove();
  container = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openChooser(onOpenChange?: (open: boolean) => void, opener = false): Promise<void> {
  installGeometry();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<ChooserHarness onOpenChange={onOpenChange} opener={opener} />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 150));
  });
}

it('places a chooser whose trigger a composed control replaced, in the window, where its trigger stands', async () => {
  await openChooser();

  const panel = document.querySelector<HTMLElement>('[id^="popover-"]');
  expect(panel).not.toBeNull();
  expect(panel!.querySelector('[data-testid="save-file"]')).not.toBeNull();
  // Placed and shown, not left unmeasured and invisible.
  expect(panel!.style.opacity).toBe('1');
  // It hangs from the trigger's place, inside the window: the slot has the room below it.
  const top = readPx(panel!.style.top);
  expect(top).not.toBeNull();
  expect(top!).toBeGreaterThanOrEqual(SLOT.y);
  expect(top! + CHOOSER.height).toBeLessThanOrEqual(viewport.height);
  // Its end meets the trigger's end, as the toolbar's own Export… chooser does, inside the window.
  const left = readPx(panel!.style.left);
  const right = readPx(panel!.style.right);
  const end = right !== null ? viewport.width - right : left! + CHOOSER.width;
  expect(end).toBeGreaterThan(SLOT.x - CHOOSER.width / 2);
  expect(end).toBeLessThanOrEqual(viewport.width);
});

// LIVE-QA-SETTINGS on repo-dev 2611d1e0042: Escape left the unplaced, invisible chooser mounted.
it('closes that chooser on Escape', async () => {
  const onOpenChange = vi.fn();
  await openChooser(onOpenChange);
  expect(document.querySelector('[id^="popover-"]')).not.toBeNull();

  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

  expect(onOpenChange).toHaveBeenCalledWith(false);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
  expect(document.querySelector('[data-testid="save-file"]')).toBeNull();
});

// LIVE-QA-SETTINGS on repo-dev 5c73a9ee551: the opener's help came back under the resting pointer and took this Escape.
it('closes on the first Escape while the pointer still rests on the control that opened it', async () => {
  const onOpenChange = vi.fn();
  await openChooser(onOpenChange, true);
  const host = document.querySelector<HTMLElement>('[data-testid="opener"]')!;
  const opener = host.querySelector('button')!;
  const tooltip = () => document.querySelector('[data-testid="opener-tooltip"]');
  await act(async () => { host.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })); });
  await vi.waitFor(() => expect(tooltip()).not.toBeNull(), { timeout: 10000 });
  await act(async () => {
    host.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    opener.focus();
    opener.click();
  });
  const save = await vi.waitFor(() => {
    const button = document.querySelector<HTMLElement>('[data-testid="save-file"]');
    expect(button).not.toBeNull();
    return button!;
  });
  await act(async () => { save.focus(); });
  // Longer than a cold hover waits before it shows help.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1500)); });

  await act(async () => {
    save.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(onOpenChange).toHaveBeenCalledWith(false);
});
