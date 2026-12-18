/**
 * The host appearance a Design page composes for: the colour scheme the host resolved (`surface.colorScheme`, kept
 * current through `watchContext`) and whether the guest is phone-wide. Both change while a page stays mounted (the
 * shell's theme toggle, a window resize or rotation), so Home and the Project Design page read them live from here.
 */
import { useSyncExternalStore } from 'react';

import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import type { DesignCommentExpressionHost } from './editor/designCollaboration.js';

export type DesignAppearance = Readonly<{
  phone: boolean;
  mode: 'light' | 'dark';
  sideChatDocked: boolean;
}>;

export type DesignAppearanceSource = Readonly<{
  current(): DesignAppearance;
  subscribe(onChange: () => void): () => void;
}>;

/** A guest narrower than this composes for a phone: Home's layout and the editor's touch canvas both read it here. */
const PHONE_WIDTH = 600;

const schemeOf = (colorScheme: string | undefined) =>
  colorScheme === 'dark' ? ('dark' as const) : ('light' as const);

export function watchDesignAppearance(
  context: Pick<RenderContext, 'hostApi' | 'surface' | 'signal'>,
  view: Window = window,
): DesignAppearanceSource & Readonly<{
  postedGifAvailability: NonNullable<DesignCommentExpressionHost['postedGifAvailability']>;
}> {
  const { hostApi, signal } = context;
  const listeners = new Set<() => void>();
  const postedGifListeners = new Set<() => void>();
  let postedGifRevision = context.surface.postedGifRevision;
  let current: DesignAppearance = {
    phone: view.innerWidth < PHONE_WIDTH,
    mode: schemeOf(context.surface.colorScheme),
    sideChatDocked: context.surface.page?.sideChatDocked === true,
  };
  function update(next: Partial<DesignAppearance>) {
    const phone = next.phone ?? current.phone;
    const mode = next.mode ?? current.mode;
    const sideChatDocked = next.sideChatDocked ?? current.sideChatDocked;
    if (
      signal.aborted
      || (phone === current.phone && mode === current.mode && sideChatDocked === current.sideChatDocked)
    )
      return;
    current = { phone, mode, sideChatDocked };
    for (const listener of listeners) listener();
  }
  view.addEventListener(
    'resize',
    () => update({ phone: view.innerWidth < PHONE_WIDTH }),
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
          update({
            mode: schemeOf(surface.colorScheme),
            sideChatDocked: surface.page?.sideChatDocked === true,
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
