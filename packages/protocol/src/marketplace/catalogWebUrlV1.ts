import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

/** A catalog a person adds may have no certificate, as a Home on a home network often has not. Sign-ins never go in the link. */
export function isCatalogWebUrlV1(url: URL): boolean {
  return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password;
}

const MarketplaceSourceUrlV1Schema = lazyZodSchema(() => z.pipe(z.string().check(z.trim(), z.minLength(1)), z.transform((value, context) => {
  try {
    const url = new URL(value);
    if (!isCatalogWebUrlV1(url) || url.hash || !url.hostname) {
      context.issues.push({ code: 'custom', message: 'Expected a credential-free HTTP or HTTPS marketplace source URL', input: context.value });
      return z.NEVER;
    }
    return url.toString();
  } catch {
    context.issues.push({ code: 'custom', message: 'Expected a credential-free HTTP or HTTPS marketplace source URL', input: context.value });
    return z.NEVER;
  }
})));

export function normalizeMarketplaceSourceUrlV1(sourceUrl: string): string {
  return MarketplaceSourceUrlV1Schema.parse(String(sourceUrl ?? ''));
}
