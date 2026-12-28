import type { AgentId } from '../types.js';
import { getAgentCliRuntimeSpec } from './runtime.js';

export function getProviderCliInstallGuideUrl(providerId: AgentId): string | null {
  const spec = getAgentCliRuntimeSpec(providerId);
  return spec?.installGuideUrl ?? spec?.docsUrl ?? null;
}
