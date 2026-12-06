import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const BrowserDiagnosticFamilyV1Schema = lazyZodSchema(() => z.enum([
  'console',
  'pageError',
  'network',
  'elements',
  'resources',
  'storage',
  'pageInfo',
  'performance',
  'screenshot',
  'proxyTunnel',
]));
export type BrowserDiagnosticFamilyV1 = z.infer<typeof BrowserDiagnosticFamilyV1Schema>;

export const BrowserDiagnosticFidelityV1Schema = lazyZodSchema(() => z.enum([
  'cdp',
  'previewProxy',
  'injectedPage',
  'nativeCallback',
  'streamFrame',
  'unavailable',
]));
export type BrowserDiagnosticFidelityV1 = z.infer<typeof BrowserDiagnosticFidelityV1Schema>;
