/**
 * The host appearance a Design page composes for: the colour scheme the host resolved (`surface.colorScheme`, kept
 * current through `watchContext`) and whether the guest is phone-wide. Both change while a page stays mounted (the
 * shell's theme toggle, a window resize or rotation), so Home and the Project Design page read them live from here.
 */
import { useSyncExternalStore } from 'react';

import { isHappierCoarsePrimaryPointer } from '@happier-dev/plugin-ui/environment';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiThemeV1, RenderContext } from '@happier-dev/plugin-sdk/ui';
import type { DesignCommentExpressionHost } from './editor/designCollaboration.js';

export type DesignAppearance = Readonly<{
  phone: boolean;
  /** Phone-wide, but a desktop pane a mouse works in: Session Details keeps its compact chrome instead of the touch canvas. */
  pane?: boolean;
  mode: 'light' | 'dark';
  theme: PluginUiThemeV1;
  sideChatDocked: boolean;
  /** The Machine this page's plugin runs on, when the host lets a canvas page draw its chip. */
  machine?: DesignPageMachine;
  /** The host has a way back for this page (`context().page.back`); Studio's Back then takes it (`pageBack`). */
  back?: boolean;
  /** Room the host keeps at the page header's trailing end for its own control (`context().page.headerEndInsetPx`). */
  headerEndInsetPx?: number;
}>;

export type DesignPageMachine = Readonly<{ label: string; note?: string }>;

const machineOf = (surface: Pick<RenderContext['surface'], 'page'>): DesignPageMachine | undefined =>
  surface.page?.machine;

export type DesignAppearanceSource = Readonly<{
  current(): DesignAppearance;
  subscribe(onChange: () => void): () => void;
}>;

/** A guest narrower than this composes for a phone: Home's layout and the editor's touch canvas both read it here. */
export const isDesignPhoneWidth = (width: number) => width < 600;

/** Below this width the Details header and frame bar no longer fit, whatever the pointer. */
const MIN_DETAILS_WIDTH = 480;
const isDesignPane = (width: number) => isDesignPhoneWidth(width) && width >= MIN_DETAILS_WIDTH && !isHappierCoarsePrimaryPointer();

const schemeOf = (colorScheme: string | undefined) =>
  colorScheme === 'dark' ? ('dark' as const) : ('light' as const);

export function watchDesignAppearance(
  context: Pick<RenderContext, 'hostApi' | 'surface' | 'signal'>,
  view: Window = window,
  onContextChange?: () => void,
): DesignAppearanceSource & Readonly<{
  postedGifAvailability: NonNullable<DesignCommentExpressionHost['postedGifAvailability']>;
}> {
  const { hostApi, signal } = context;
  const listeners = new Set<() => void>();
  const postedGifListeners = new Set<() => void>();
  let postedGifRevision = context.surface.postedGifRevision;
  let current: DesignAppearance = {
    phone: isDesignPhoneWidth(view.innerWidth),
    pane: isDesignPane(view.innerWidth),
    mode: schemeOf(context.surface.colorScheme),
    theme: context.surface.theme,
    sideChatDocked: context.surface.page?.sideChatDocked === true,
    machine: machineOf(context.surface),
    back: context.surface.page?.back === true,
    headerEndInsetPx: context.surface.page?.headerEndInsetPx,
  };
  function update(next: Partial<DesignAppearance>) {
    const phone = next.phone ?? current.phone;
    const pane = next.pane ?? current.pane;
    const mode = next.mode ?? current.mode;
    const theme = next.theme ?? current.theme;
    const sideChatDocked = next.sideChatDocked ?? current.sideChatDocked;
    const machine = 'machine' in next ? next.machine : current.machine;
    const back = next.back ?? current.back;
    const headerEndInsetPx = 'headerEndInsetPx' in next ? next.headerEndInsetPx : current.headerEndInsetPx;
    if (
      signal.aborted
      || (phone === current.phone && pane === current.pane && mode === current.mode && sideChatDocked === current.sideChatDocked && back === current.back && headerEndInsetPx === current.headerEndInsetPx &&
        (theme === current.theme || pluginJsonValuesEqual(theme, current.theme)) &&
        (machine === current.machine || pluginJsonValuesEqual(machine ?? null, current.machine ?? null)))
    )
      return;
    current = { phone, pane, mode, theme, sideChatDocked, machine, back, headerEndInsetPx };
    for (const listener of listeners) listener();
  }
  view.addEventListener(
    'resize',
    () => update({ phone: isDesignPhoneWidth(view.innerWidth), pane: isDesignPane(view.innerWidth) }),
    { signal },
  );
  void (async () => {
    try {
      const watch = await hostApi.watchContext(
        (surface) => {
          if (signal.aborted) return;
          if (postedGifRevision !== surface.postedGifRevision) {
            postedGifRevision = surface.postedGifRevision;
            for (const listener of postedGifListeners) listener();
          }
          onContextChange?.();
          update({
            mode: schemeOf(surface.colorScheme),
            theme: surface.theme,
            sideChatDocked: surface.page?.sideChatDocked === true,
            machine: machineOf(surface),
            back: surface.page?.back === true,
            headerEndInsetPx: surface.page?.headerEndInsetPx,
          });
        },
        { signal },
      );
      if (signal.aborted) void watch.dispose();
      else
        signal.addEventListener('abort', () => void watch.dispose(), {
          once: true,
        });
    } catch {
      // A host that cannot watch its context keeps the launch scheme; the preview's Light/Dark tabs still switch.
    }
  })();
  return {
    postedGifAvailability: {
      current: () => postedGifRevision,
      subscribe(listener) {
        postedGifListeners.add(listener);
        return () => { postedGifListeners.delete(listener); };
      },
    },
    current: () => current,
    subscribe(onChange) {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
  };
}

export function useDesignAppearance(
  source: DesignAppearanceSource,
): DesignAppearance {
  return useSyncExternalStore(source.subscribe, source.current);
}
