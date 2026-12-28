import { classifyHomeHttpHostname } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import { isLoopbackHostname as isProtocolLoopbackHostname, normalizeHostnameForLoopbackCheck } from '@happier-dev/protocol/server/urls/loopbackHostname';

export function isLocalishHostname(hostname: string): boolean {
  const range = classifyHomeHttpHostname(hostname);
  // A tailnet hostname can also be a public HTTPS address.
  return (range !== null && range !== 'tailnet') || normalizeHostnameForLoopbackCheck(hostname) === '0.0.0.0';
}

/**
 * Hosts that only resolve back to the machine the URL is read on.
 *
 * Broader than `isLoopbackHostname`: a bind address of `0.0.0.0` is not a
 * loopback address, but a *URL* carrying it is just as useless to another
 * device, and so is a `*.localhost` name.
 */
export function isLoopbackServerHost(serverUrl: string): boolean {
  try {
    const rawHost = String(new URL(serverUrl).hostname ?? '');

    // Loopback itself belongs to `@happier-dev/protocol`: it owns the bracket
    // and trailing-dot parsing that private copies of this check kept getting
    // wrong. `new URL('http://[::1]:3005').hostname` is `"[::1]"`, so comparing
    // raw strings classified an IPv6 loopback relay as remote.
    if (isProtocolLoopbackHostname(rawHost)) return true;

    // Not loopback in the networking sense, but a relay that reports 0.0.0.0 as
    // its own address is not something another device can be pointed at either.
    return normalizeHostnameForLoopbackCheck(rawHost) === '0.0.0.0';
  } catch {
    return false;
  }
}

export function isLoopbackHttpServerUrl(serverUrl: string): boolean {
  try {
    if (new URL(serverUrl).protocol !== 'http:') return false;
  } catch {
    return false;
  }
  return isLoopbackServerHost(serverUrl);
}

export function isLocalishServerUrl(serverUrl: string): boolean {
  try {
    const url = new URL(serverUrl);
    return isLocalishHostname(url.hostname);
  } catch {
    return false;
  }
}

export function isInsecureRemoteHttpServerUrl(serverUrl: string): boolean {
  try {
    const url = new URL(serverUrl);
    if (url.protocol !== 'http:') return false;
    return classifyHomeHttpHostname(url.hostname) === null && !isLoopbackServerHost(serverUrl);
  } catch {
    return false;
  }
}
