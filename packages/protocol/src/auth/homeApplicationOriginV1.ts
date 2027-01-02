import { lazyZodSchema } from '../lazyZodSchema.js';
import { isLoopbackHostname, normalizeHostnameForLoopbackCheck } from '../server/urls/loopbackHostname.js';
import { z } from '../zodRuntimePolicy.js';

export const ACCOUNT_DIRECTORY_MAX_URL_UTF8_BYTES = 512;
const UTF8_ENCODER = new TextEncoder();

function classifyPrivateIpv4(first: number, second: number): 'private' | 'cgnat' | null {
  if (first === 100 && second >= 64 && second <= 127) return 'cgnat';
  if (first === 10
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168)
    || (first === 169 && second === 254)) return 'private';
  return null;
}

/** Classifies the literal address. A hostname is never resolved to decide HTTP eligibility. */
export function classifyHomeHttpHostname(hostname: string): 'loopback' | 'private' | 'cgnat' | 'ula' | 'tailnet' | null {
  const host = normalizeHostnameForLoopbackCheck(hostname);
  if (!host) return null;
  if (isLoopbackHostname(host)) return 'loopback';

  if (host.includes(':')) {
    if (!/^[0-9a-f:]+$/u.test(host)) return null;
    const mapped = /^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/u.exec(host);
    if (mapped?.[1]) {
      const prefix = Number.parseInt(mapped[1], 16);
      return classifyPrivateIpv4(prefix >>> 8, prefix & 0xff);
    }
    const prefix = Number.parseInt(host.split(':', 1)[0] ?? '', 16);
    if ((prefix & 0xfe00) === 0xfc00) return 'ula';
    if ((prefix & 0xffc0) === 0xfe80) return 'private';
    return null;
  }

  if (/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host)) {
    const [first, second, ...rest] = host.split('.').map(Number);
    return first !== undefined && second !== undefined && [first, second, ...rest].every(octet => octet <= 255)
      ? classifyPrivateIpv4(first, second)
      : null;
  }
  if (host.length > '.ts.net'.length && host.endsWith('.ts.net')) return 'tailnet';
  return host.endsWith('.local') || !host.includes('.') ? 'private' : null;
}

export function isHttpHomeApplicationUrl(value: string): boolean {
  const parsed = HomeApplicationOriginV1Schema.safeParse(value);
  return parsed.success && new URL(parsed.data).protocol === 'http:';
}

export function isPrivateHttpHomeApplicationUrl(value: string): boolean {
  const parsed = HomeApplicationOriginV1Schema.safeParse(value);
  if (!parsed.success) return false;
  const url = new URL(parsed.data);
  return url.protocol === 'http:' && !isLoopbackHostname(url.hostname);
}

/** An observed or linked address cannot lower the transport of a known Home. */
export function isHomeApplicationTransportDowngrade(currentUrl: string, offeredUrl: string, canonicalUrl?: string): boolean {
  try {
    return new URL(offeredUrl).protocol === 'http:'
      && (new URL(currentUrl).protocol === 'https:' || (canonicalUrl !== undefined && new URL(canonicalUrl).protocol === 'https:'));
  } catch {
    return false;
  }
}

/**
 * Application endpoint policy for Home enrollment and canonical Home URLs.
 * Account Service endpoint parsing is a separate client-owned contract.
 */
function createHomeApplicationOriginSchema(allowPrivateHttp: boolean) {
  return z.string().check(z.trim(), z.minLength(1), z.maxLength(ACCOUNT_DIRECTORY_MAX_URL_UTF8_BYTES), z.superRefine((value, context) => {
    if (UTF8_ENCODER.encode(value).byteLength > ACCOUNT_DIRECTORY_MAX_URL_UTF8_BYTES) {
      context.addIssue({ code: "custom", message: 'URL exceeds its UTF-8 byte limit' });
    }
    try {
      const parsed = new URL(value);
      const httpHost = parsed.protocol === 'http:' ? classifyHomeHttpHostname(parsed.hostname) : null;
      if (parsed.protocol !== 'https:' && (!httpHost || (!allowPrivateHttp && httpHost !== 'loopback'))) {
        context.addIssue({
          code: "custom",
          message: allowPrivateHttp
            ? 'Use HTTPS or HTTP on this computer or a private network'
            : 'Use HTTPS or loopback HTTP',
        });
      }
      if (parsed.username || parsed.password || value.includes('?') || value.includes('#')) {
        context.addIssue({ code: "custom", message: 'Home application URL must not contain credentials, a query, or a fragment' });
      }
    } catch {
      context.addIssue({ code: "custom", message: 'URL must be absolute' });
    }
  }));
}

export const HomeApplicationOriginV1Schema = lazyZodSchema(() => createHomeApplicationOriginSchema(true));
/** For application routes where another party supplies the credential destination. */
export const HttpsOrLoopbackApplicationOriginV1Schema = lazyZodSchema(() => createHomeApplicationOriginSchema(false));
export type HomeApplicationOriginV1 = z.infer<typeof HomeApplicationOriginV1Schema>;

export function readHomeAddressLabel(normalized: string): string {
    try {
        const parsed = new URL(normalized);
        const host = parsed.hostname;
        if (!host) return normalized;
        return parsed.port ? `${host}:${parsed.port}` : host;
    } catch {
        return normalized;
    }
}

/**
 * Whether a stored name is only an address (a URL, IP, `host:port`, `localhost`, or a dotted host
 * name) and so not a name at all. Names are defaulted to addresses, and the place may since have
 * moved, so the address need not match its current URL. Single words ("devbox") and phrases stay
 * names. The one rule for every surface that names a Home or a sign-in service.
 */
export function isAddressOnlyName(nameRaw: string): boolean {
    const name = nameRaw.trim();
    if (!name) return false;
    if (/\s/.test(name)) return false;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(name)) return true;
    if (/^\[[0-9a-f:.]+\](?::\d{1,5})?$/i.test(name)) return true;
    if (/^[0-9a-f]*:[0-9a-f]*:[0-9a-f:.]*$/i.test(name)) return true;
    const withoutPort = name.replace(/:\d{1,5}$/, '');
    const hasPort = withoutPort !== name;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(withoutPort)) return true;
    if (withoutPort.toLowerCase() === 'localhost') return true;
    const labels = withoutPort.split('.');
    if (!labels.every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label))) return false;
    return hasPort || (labels.length > 1 && /^[a-z]{2,}$/i.test(labels[labels.length - 1]!));
}

/** A stored name can be the default for any of the Home's saved addresses. */
export function readChosenHomeName(
    rawName: string,
    addresses: readonly (string | null | undefined)[],
    normalizeAddress: (address: string) => string = address => address.trim(),
): string | null {
    const name = rawName.trim();
    if (!name || isAddressOnlyName(name)) return null;
    const comparable = name.toLocaleLowerCase();
    for (const address of addresses) {
        if (!address) continue;
        const normalized = normalizeAddress(address);
        if (comparable === readHomeAddressLabel(normalized).toLocaleLowerCase()) return null;
        if (comparable === normalized.toLocaleLowerCase()) return null;
    }
    return name;
}
