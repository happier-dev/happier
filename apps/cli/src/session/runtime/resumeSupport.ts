import type { RuntimeDescriptorV1 } from '@happier-dev/protocol';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import type { ResolvedConfiguredAcpBackend } from '@/agent/acp/catalog/configured/resolveBackend';
import { getVendorResumeSupport } from './catalogHooks';

export function supportsConfiguredAcpSessionResume(backend: ResolvedConfiguredAcpBackend | null | undefined): boolean {
  return backend?.capabilities.supportsLoadSession === true;
}

/** Automatic stop and inactive launch consume the same admitted resume facts. */
export async function isSessionResumeSupported(input: Readonly<{
  agentId: CatalogAgentId | null;
  runtimeDescriptorV1?: RuntimeDescriptorV1;
  configuredBackend?: ResolvedConfiguredAcpBackend | null;
}>): Promise<boolean> {
  if (!input.agentId) return false;
  if ('configuredBackend' in input) return supportsConfiguredAcpSessionResume(input.configuredBackend);
  const supports = await getVendorResumeSupport(input.agentId);
  return supports(input.runtimeDescriptorV1 ? { runtimeDescriptorV1: input.runtimeDescriptorV1 } : {});
}
