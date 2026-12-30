import { bytesToHex } from '@noble/hashes/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { RegistryFormatV1 } from './registryFormatV1.js';
import { normalizeRegistrySourceUrlV1 } from './registrySourceUrlV1.js';

export const builtInAcpRegistrySourceUrlV1 = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';

export function deriveRegistrySourceIdV1(url: string, format?: RegistryFormatV1): string {
  const normalized = normalizeRegistrySourceUrlV1(url);
  const identity = format === 'design-md' ? `${format}:${normalized}` : normalized;
  return `registry:${bytesToHex(sha256(new TextEncoder().encode(identity))).slice(0, 12)}`;
}

function deriveAcpRegistryDefinitionPrefix(sourceUrl: string): string {
  return `registry-${deriveRegistrySourceIdV1(sourceUrl).slice('registry:'.length)}-`;
}

const builtInAcpRegistryDefinitionPrefix = deriveAcpRegistryDefinitionPrefix(builtInAcpRegistrySourceUrlV1);

/** Registry imports and retained Agent references share this definition identity. */
export function deriveAcpRegistryDefinitionId(sourceUrl: string, itemId: string): string {
  return `${deriveAcpRegistryDefinitionPrefix(sourceUrl)}${itemId}`;
}

export function readBuiltInAcpRegistryDefinitionIdV1(itemId: string): string {
  return `${builtInAcpRegistryDefinitionPrefix}${itemId}`;
}
