import { act, type ReactNode } from 'react';
import {
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import type { PluginUiTestkitHostHandlers } from '@happier-dev/plugin-sdk/testing';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { RenderSurface } from '@happier-dev/plugin-sdk/ui';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

export type MountedSeo = Readonly<{
    kit: PluginUiTestkit;
    queryByRole: PluginUiTestkit['queryByRole'];
    getByRole: PluginUiTestkit['getByRole'];
    dispose: () => Promise<void>;
    text: () => string;
    byTestId: (id: string) => HTMLElement | null;
    /** Report a measured width to the Collection stage the way the platform's layout pass does. */
    measure: (stageTestId: string, width: number, height?: number) => void;
    pressByName: (name: string) => Promise<void>;
  }>;

/** Mount an SEO page through the real plugin-ui host boundary (theme, translation, presentation host). */
export async function mountSeo(
  element: () => ReactNode,
  handlers: PluginUiTestkitHostHandlers = {},
): Promise<MountedSeo> {
  return mountSeoSurface(defineUiSurface(element), handlers);
}

export async function mountSeoSurface(
  surface: RenderSurface,
  handlers: PluginUiTestkitHostHandlers,
  launchInput?: JsonValue,
): Promise<MountedSeo> {
  let fixture: PluginUiTestkit | undefined;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'seo-growth', mountNonce: 'seo-growth-mount' },
      authorPlugin: { id: 'happier.seo', version: '0.0.0' },
      surface,
      launchInput,
      surfaceContext: createSurfaceContextFixture({ colorScheme: 'light' }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers,
    });
  });
  const page = fixture!;
  const byTestId = (id: string) =>
    document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  return {
    kit: page,
    queryByRole: (role, options) => page.queryByRole(role, options),
    getByRole: (role, options) => page.getByRole(role, options),
    dispose: () => page.dispose(),
    text: () => document.body.textContent ?? '',
    byTestId,
    measure: (stageTestId: string, width: number, height = 800) => {
      const stage = byTestId(stageTestId) as unknown as {
        __reactLayoutHandler?: (event: unknown) => void;
      } | null;
      if (!stage?.__reactLayoutHandler)
        throw new Error(`No measured stage ${stageTestId}`);
      act(() =>
        stage.__reactLayoutHandler!({
          nativeEvent: { layout: { x: 0, y: 0, width, height } },
        }),
      );
    },
    pressByName: async (name: string) => {
      const target = await page.getByRole('button', { name });
      await act(async () => {
        await page.press(target);
      });
    },
  };
}
