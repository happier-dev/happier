import type { CapabilityApplyTimingInputV1 } from '@happier-dev/protocol/reach/capabilityApplyTimingV1';
import { readSessionCapabilityAgentFactsV1 } from '@happier-dev/protocol/reach/capabilityApplyTimingV1';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { findCatalogEntry } from '@/agent/catalog/registry';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import { resolveAgentSkillsCapability } from '@/agent/skills/resolveAgentSkillsCapability';
import { getCatalogEntryVendorResumeSupport, getVendorResumeSupport } from './catalogHooks';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';

type CapabilityApplyAgentFactsSource = Readonly<{
  agentId: string; sessionRunning: boolean;
  registry?: ResolvedExecutablePluginRuntimeRegistry;
  /** Present (including null) when a Session owns an exact retained Agent source. */
  catalogEntry?: AgentCatalogEntry | null;
}>;
export type ReadCapabilityApplyAgentFacts = (metadata: unknown) => CapabilityApplyTimingInputV1['agent'];

/** Timing consumes the Agent catalog's declaration and its existing experimental runtime predicate. */
export async function resolveCapabilityApplyAgentFacts(
  { metadata, ...source }: CapabilityApplyAgentFactsSource & Readonly<{ metadata: unknown }>,
): Promise<CapabilityApplyTimingInputV1['agent']> {
  return readSessionCapabilityAgentFactsV1(metadata) ?? (await prepareCapabilityApplyAgentFacts(source))(metadata);
}

/** Loads what doesn't depend on the opened conversation, so its facts can be read at the moment it opens. */
export async function prepareCapabilityApplyAgentFacts(input: CapabilityApplyAgentFactsSource): Promise<ReadCapabilityApplyAgentFacts> {
  const scopedEntry = Object.hasOwn(input, 'catalogEntry');
  const entry = scopedEntry ? input.catalogEntry : input.registry
    ? input.registry.contributes.catalogEntriesById[input.agentId]
    : findCatalogEntry(input.agentId);
  const vendorResume = entry?.vendorResumeSupport ?? 'unsupported';
  const predicate = !input.sessionRunning || vendorResume !== 'experimental' ? null : scopedEntry && entry
    ? await getCatalogEntryVendorResumeSupport(entry)
    : await getVendorResumeSupport(input.agentId, input.registry);
  const skillsLiveReload = scopedEntry ? entry?.skills?.liveReload ?? 'unsupported'
    : resolveAgentSkillsCapability(input.agentId, input.registry?.contributes).liveReload;
  return metadata => readSessionCapabilityAgentFactsV1(metadata) ?? {
    vendorResume: predicate && !predicate({ runtimeDescriptorV1: readRuntimeDescriptorV1FromMetadata(metadata) ?? undefined })
      ? 'unsupported' : vendorResume,
    skillsLiveReload,
  };
}
