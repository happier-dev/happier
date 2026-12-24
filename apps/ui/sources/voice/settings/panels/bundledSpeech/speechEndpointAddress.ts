import { normalizeProviderEndpointUrlSyntax } from '@happier-dev/protocol/providers/safety/url';
import { isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';

/** Whether the key crosses a network without HTTPS; a loopback address keeps it on the computer. */
export function sendsSpeechKeyOverPlainNetwork(baseUrl: string): boolean {
  return baseUrl.startsWith('http:') && URL.canParse(baseUrl) && !isLoopbackHostname(new URL(baseUrl).hostname);
}

/**
 * The stored form of an entered address, or null when it is none. The computer that sends the key
 * accepts plain HTTP only for a loopback or private-network address when it connects.
 */
export function normalizeSpeechEndpointAddress(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    return normalizeProviderEndpointUrlSyntax(trimmed, { allowQuery: false }).normalizedUrl;
  } catch {
    return null;
  }
}
