import { act, type ReactNode } from 'react';
import {
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { defineUiSurface, type PluginUiEphemeralSharedScope } from '@happier-dev/plugin-ui';
import type { PluginUiTestkitHostHandlers } from '@happier-dev/plugin-sdk/testing';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { RenderSurface, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import en from '../i18n/en.json' with { type: 'json' };
import { SEO_ACTION_IDS } from '../seoActionIds.js';
import { SEO_SITES_RESOURCE } from './siteReads.js';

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
    /** Open the filter that belongs to a list: from its search field, or with the F key. Answers what the menu says. */
    openFilter: (listTestId: string, way: 'press' | 'key') => Promise<string>;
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
  handlers: PluginUiTestkitHostHandlers & { readSitesResource?: PluginUiTestkitHostHandlers['readResource'] },
  launchInput?: JsonValue,
  accountEncryptionMode?: 'plain' | 'e2ee',
  machineExecutionReady?: boolean,
  target?: SurfaceContext['target'],
  ephemeralSharedScope?: PluginUiEphemeralSharedScope,
): Promise<MountedSeo> {
  let fixture: PluginUiTestkit | undefined;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'seo-growth', mountNonce: 'seo-growth-mount' },
      authorPlugin: { id: 'happier.seo', version: '0.0.0' },
      surface,
      launchInput,
      surfaceContext: createSurfaceContextFixture({ colorScheme: 'light',
        ...(target ? { target } : {}),
        ...(accountEncryptionMode ? { accountEncryptionMode } : {}),
        ...(machineExecutionReady === undefined ? {} : { machineExecutionReady }),
      }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true, ...(ephemeralSharedScope ? { ephemeralSharedScope } : {}) }),
      handlers: {
        // The App says a plugin's own code from the plugin's language file.
        presentActionFailure: async ({ failure }) => {
          const { errorCode, message, error } = failure as Readonly<{ errorCode: string; message?: string; error?: string }>;
          const words: Readonly<Record<string, string>> = en;
          return { reason: message ?? words[`plugins.seo.failure.${errorCode}`] ?? error ?? errorCode, nextStep: null,
            technicalDetails: [{ key: 'code', label: 'Code', value: errorCode }] };
        },
        ...handlers,
        async readResource(request) {
          const { resource } = request;
          if (typeof resource === 'object' && 'localId' in resource && resource.localId === SEO_SITES_RESOURCE.localId) {
            if (handlers.readSitesResource) return handlers.readSitesResource(request);
            const payload = await handlers.executeAction?.({ requestId: 'sites-fixture', signal: request.signal,
              action: { ...SEO_SITES_RESOURCE, localId: SEO_ACTION_IDS.sitesList }, input: {} });
            const bytes = new TextEncoder().encode(JSON.stringify(payload));
            return { contentType: 'application/json', digest: computePluginUiArtifactSha256DigestV1(bytes), bytes };
          }
          if (!handlers.readResource) throw new PluginError({ code: 'unsupported_method' });
          return handlers.readResource(request);
        },
      },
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
    openFilter: async (listTestId, way) => {
      if (way === 'press') {
        const funnel = await page.getByRole('button', { name: 'Filter' });
        await act(async () => { await page.press(funnel); });
      } else await act(async () => {
        byTestId(listTestId)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', bubbles: true }));
      });
      return document.querySelector('[role="menu"], [role="dialog"]')?.textContent ?? '';
    },
  };
}
