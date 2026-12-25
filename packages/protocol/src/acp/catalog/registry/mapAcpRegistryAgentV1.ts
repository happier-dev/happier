import type { AcpRegistryAgentV1, RegistryProvenanceV1 } from '../../../registries/registryItemsV1.js';
import { BUILT_IN_REGISTRY_SOURCES_V1, deriveRegistrySourceIdV1 } from '../../../registries/registrySourcesV1.js';
import { PinnedArchiveAssetsByPlatformSchema } from '../../../installables/sourceKind.js';
import type { AgentSessionModeDescriptor } from '../../../plugins/contributions/agentSessionCapabilities.js';
import { AcpBackendDefinitionV1Schema, type AcpBackendDefinitionV1, type AcpBackendLaunchV1 } from '../settingsV1.js';

/**
 * The ACP Registry admits only single-colour icons: fill and stroke are `currentColor`, `none` or `inherit`
 * (agentclientprotocol/registry CONTRIBUTING, "Icon Validation"). Its listings and the agents added from them are
 * drawn in theme ink.
 */
export const ACP_REGISTRY_ICONS_MONOCHROME_V1 = true;

function deriveAcpRegistryDefinitionId(sourceUrl: string, itemId: string): string {
  return `registry-${deriveRegistrySourceIdV1(sourceUrl).slice('registry:'.length)}-${itemId}`;
}

// Goose opens in `auto`, which runs every action, unless the person set another mode.
export const GOOSE_PERMISSION_MODE_MAPPING = Object.freeze({
  default: null,
  'read-only': 'approve',
  plan: 'approve',
  'safe-yolo': 'smart_approve',
  yolo: 'auto',
});

const GOOSE_MODE_DESCRIPTOR = Object.freeze({
  source: 'acp', semantics: 'policy-presets', runtimeSwitch: 'acp-setSessionMode',
} satisfies AgentSessionModeDescriptor);

/** Registry identity and native defaults stay together when the definition is installed or loaded. */
export function resolveAcpRegistryRuntimeV1(definition: AcpBackendDefinitionV1): Readonly<{
  definition: AcpBackendDefinitionV1;
  registryRuntime?: 'goose';
}> {
  const source = BUILT_IN_REGISTRY_SOURCES_V1.find(entry => entry.format === 'acp-registry');
  const provenance = definition.origin?.provenance;
  if (!source || definition.launch.kind === 'command' || provenance?.sourceId !== source.id || provenance.sourceUrl !== source.url
    || provenance.format !== source.format || provenance.itemId !== 'goose' || provenance.ref.kind !== 'version'
    || definition.id !== deriveAcpRegistryDefinitionId(source.url, provenance.itemId)) return { definition };

  // Keep the installed definition's explicit presets. Default always follows Goose.
  const chosen = Object.fromEntries(Object.entries(definition.runtime?.permissionModeMapping ?? {})
    .filter(([intent, mode]) => intent !== 'default' && mode !== null));
  return {
    registryRuntime: 'goose',
    definition: {
      ...definition,
      capabilities: { ...definition.capabilities, supportsLoadSession: true },
      runtime: { ...definition.runtime, permissionModeMapping: { ...GOOSE_PERMISSION_MODE_MAPPING, ...chosen } },
    },
  };
}

export function readAdmittedAcpRegistrySessionModeDescriptor(runtime: 'goose' | undefined): AgentSessionModeDescriptor | null {
  return runtime === 'goose' ? GOOSE_MODE_DESCRIPTOR : null;
}

/** One distribution choice for admission and previews; it never varies by machine. */
export function selectAcpRegistryDistributionV1(distributions: AcpRegistryAgentV1['distributions']) {
  if (distributions.npm) return { kind: 'npm' as const, distribution: distributions.npm };
  if (distributions.binary && Object.values(distributions.binary).some(Boolean)) return { kind: 'archive' as const, distribution: distributions.binary };
  if (distributions.uv) return { kind: 'uv' as const, distribution: distributions.uv };
  return null;
}

/** Archive recognition shared by ACP mapping and platform-fit projection. */
export function isAcpRegistryArchiveUrlV1(archiveUrl: string): boolean {
  return /\.(?:zip|tar\.gz|tgz|tar\.xz|tar\.bz2|tbz2)$/i.test(new URL(archiveUrl).pathname);
}

/** The only ACP URL → archive/raw executable conversion, shared by mapping and platform fit. */
export function mapAcpRegistryBinaryAssetsV1(
  binary: NonNullable<AcpRegistryAgentV1['distributions']['binary']>,
): ReturnType<typeof PinnedArchiveAssetsByPlatformSchema.safeParse> {
  return PinnedArchiveAssetsByPlatformSchema.safeParse(Object.fromEntries(Object.entries(binary).map(([platform, asset]) => [platform, {
    archiveUrl: asset.archiveUrl, ...(asset.sha256 ? { sha256: asset.sha256 } : {}),
    kind: isAcpRegistryArchiveUrlV1(asset.archiveUrl) ? 'archive' : 'executable',
    executableSubpath: asset.command.replace(/\\/g, '/').replace(/^\.\//, ''), args: asset.args,
  }])));
}

export function mapAcpRegistryAgentToDefinitionV1(input: Readonly<{
  agent: AcpRegistryAgentV1; provenance: RegistryProvenanceV1; existing?: AcpBackendDefinitionV1; nowMs: number;
}>): Readonly<{ ok: true; definition: AcpBackendDefinitionV1 } | { ok: false; code: 'no_supported_distribution' }> {
  if (input.provenance.format !== 'acp-registry' || input.provenance.itemId !== input.agent.id
    || input.provenance.ref.kind !== 'version' || input.provenance.ref.version !== input.agent.version) {
    return { ok: false, code: 'no_supported_distribution' };
  }
  const selected = selectAcpRegistryDistributionV1(input.agent.distributions);
  if (!selected) return { ok: false, code: 'no_supported_distribution' };
  let launch: AcpBackendLaunchV1;
  let env: AcpBackendDefinitionV1['env'] = {};
  if (selected.kind === 'archive') {
    const assets = mapAcpRegistryBinaryAssetsV1(selected.distribution);
    if (!assets.success) return { ok: false, code: 'no_supported_distribution' };
    launch = { kind: 'archive', version: input.agent.version, assetsByPlatform: assets.data, args: [],
      envByPlatform: Object.fromEntries(Object.entries(selected.distribution).map(([platform, asset]) => [platform, asset.env])) };
  } else {
    const distribution = selected.distribution;
    launch = { kind: selected.kind, package: distribution.package, version: distribution.version, args: distribution.args };
    env = Object.fromEntries(Object.entries(distribution.env).map(([key, value]) => [key, { t: 'literal' as const, v: value }]));
  }
  const id = deriveAcpRegistryDefinitionId(input.provenance.sourceUrl, input.agent.id);
  const definition = AcpBackendDefinitionV1Schema.safeParse({
    id, name: id, title: input.agent.name, description: input.agent.description, env,
    createdAt: input.nowMs, ...input.existing, launch, updatedAt: input.nowMs,
    origin: { kind: 'registry', provenance: input.provenance,
      ...(input.agent.iconUrl ? { iconUrl: input.agent.iconUrl } : {}),
      ...(input.agent.authors?.length ? { publisher: input.agent.authors.join(', ') } : {}),
      ...(input.agent.license ? { license: input.agent.license } : {}),
      ...(input.agent.repository ? { repository: input.agent.repository } : {}),
      ...(input.agent.website ? { website: input.agent.website } : {}) },
  });
  return definition.success ? { ok: true, definition: resolveAcpRegistryRuntimeV1(definition.data).definition }
    : { ok: false, code: 'no_supported_distribution' };
}
