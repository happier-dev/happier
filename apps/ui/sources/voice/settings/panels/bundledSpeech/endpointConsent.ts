import { normalizeProviderEndpointUrlSyntax } from '@happier-dev/protocol/providers/safety/url';
import { isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';

export type SpeechEndpointPatch = Readonly<{
  baseUrl: string;
  insecureLocalOriginConsent: string;
  insecureLocalConsentMachineId: string;
}>;

/** Whether the key crosses a network without HTTPS; a loopback address keeps it on the computer. */
export function sendsSpeechKeyOverPlainNetwork(baseUrl: string): boolean {
  return baseUrl.startsWith('http:') && URL.canParse(baseUrl) && !isLoopbackHostname(new URL(baseUrl).hostname);
}

/**
 * The stored form of an entered endpoint. Plain HTTP is saved for the computer that will send the key;
 * that computer accepts it only for a loopback or private-network address when it connects.
 */
export function resolveSpeechEndpointPatch(input: Readonly<{ value: string; machineId: string | null }>):
  SpeechEndpointPatch | 'endpoint_invalid' | 'machine_unavailable' {
  const trimmed = input.value.trim();
  if (!trimmed) return { baseUrl: '', insecureLocalOriginConsent: '', insecureLocalConsentMachineId: '' };
  let endpoint: ReturnType<typeof normalizeProviderEndpointUrlSyntax>;
  try {
    endpoint = normalizeProviderEndpointUrlSyntax(trimmed, { allowQuery: false });
  } catch {
    return 'endpoint_invalid';
  }
  if (endpoint.protocol !== 'http:') {
    return { baseUrl: endpoint.normalizedUrl, insecureLocalOriginConsent: '', insecureLocalConsentMachineId: '' };
  }
  if (!input.machineId) return 'machine_unavailable';
  return {
    baseUrl: endpoint.normalizedUrl,
    insecureLocalOriginConsent: endpoint.origin,
    insecureLocalConsentMachineId: input.machineId,
  };
}
