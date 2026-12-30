import { parseProviderIpAddress } from '../providers/safety/locality.js';
import { isLoopbackHostname } from '../server/urls/loopbackHostname.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

function hasHttpProtocol(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isHttpOrigin(value: string): boolean {
  try {
    const parsed = new URL(value);
    return hasHttpProtocol(value) && parsed.href === parsed.origin + '/';
  } catch {
    return false;
  }
}

/** Project a Browser request to an outside origin using the address the page used. */
export function readBrowserOutsideServiceOrigin(requestUrl: unknown): string | undefined {
  if (typeof requestUrl !== 'string') return undefined;
  const url = URL.parse(requestUrl);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return undefined;
  const hostname = url.hostname.replace(/\.$/u, '');
  if (isLoopbackHostname(hostname)) return undefined;
  const ip = parseProviderIpAddress(hostname);
  if (ip ? ip.locality !== 'public' : !hostname.includes('.') || hostname.endsWith('.local')) return undefined;
  return url.origin;
}

export const BrowserHttpUrlV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.url(), z.refine(hasHttpProtocol, {
  message: 'Browser URLs must use http or https.',
})));
export type BrowserHttpUrlV1 = z.infer<typeof BrowserHttpUrlV1Schema>;

export const BrowserHttpOriginV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.url(), z.refine(isHttpOrigin, {
  message: 'Browser permission origins must be http/https origins without path, search, or hash.',
})));
export type BrowserHttpOriginV1 = z.infer<typeof BrowserHttpOriginV1Schema>;
