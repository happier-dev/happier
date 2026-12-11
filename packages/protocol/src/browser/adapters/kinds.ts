import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const BrowserRenderEngineKindV1Schema = lazyZodSchema(() => z.enum([
  'webIframe',
  'nativeWebView',
  'desktopWebView',
  'electronWebContentsView',
  'streamedSurface',
  'unavailable',
]));
export type BrowserRenderEngineKindV1 = z.infer<typeof BrowserRenderEngineKindV1Schema>;

const daemonAdapterKinds = ['chromiumSidecar', 'streamedBrowserSurface', 'userBrowserExtension'] as const;

export const BrowserDaemonAdapterKindV1Schema = lazyZodSchema(() => z.enum(daemonAdapterKinds));

export const BrowserSemanticAdapterKindV1Schema = lazyZodSchema(() => z.enum([
  'localPreview',
  'hostedPlugin',
  'externalUrl',
  'simulatorPreview',
  ...daemonAdapterKinds,
]));
export type BrowserSemanticAdapterKindV1 = z.infer<typeof BrowserSemanticAdapterKindV1Schema>;
