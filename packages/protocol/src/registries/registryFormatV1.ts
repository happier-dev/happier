import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

export const RegistryFormatV1Schema = lazyZodSchema(() => z.enum([
  'skills-sh', 'git', 'design-md', 'claude-marketplace', 'mcp-registry', 'acp-registry', 'happier-catalog', 'happier-npm', 'coolify-templates', 'dokploy-templates', 'chrome-web-store', 'open-vsx', 'codex-pets', 'petdex',
]));
export type RegistryFormatV1 = z.infer<typeof RegistryFormatV1Schema>;

export const LEGACY_CATALOG_KINDS_V1 = ['skill', 'mcpServer', 'agent', 'plugin', 'app', 'browserExtension', 'theme', 'pet'] as const;
export const WAVE2_COMMUNITY_ARTIFACT_KINDS_V1 = [
  'botTemplate', 'prompt', 'promptBundle', 'role', 'launchProfile',
  'board', 'widget', 'approvalProfile', 'projectSetup', 'crew',
] as const;
export type Wave2CommunityArtifactKindV1 = (typeof WAVE2_COMMUNITY_ARTIFACT_KINDS_V1)[number];
const WAVE2_COMMUNITY_ARTIFACT_KIND_SET_V1: ReadonlySet<string> = new Set(WAVE2_COMMUNITY_ARTIFACT_KINDS_V1);
export function isWave2CommunityArtifactKindV1(kind: string): kind is Wave2CommunityArtifactKindV1 {
  return WAVE2_COMMUNITY_ARTIFACT_KIND_SET_V1.has(kind);
}
export const COMMUNITY_ARTIFACT_KINDS_V1 = [
  'designSystem', 'designTemplate', 'workflow', 'asset',
  ...WAVE2_COMMUNITY_ARTIFACT_KINDS_V1,
] as const;
export const REGISTRY_KINDS_V1 = [...LEGACY_CATALOG_KINDS_V1, 'starter', ...COMMUNITY_ARTIFACT_KINDS_V1] as const;
export const RegistryKindV1Schema = lazyZodSchema(() => z.enum(REGISTRY_KINDS_V1));
export type RegistryKindV1 = z.infer<typeof RegistryKindV1Schema>;
export const REGISTRY_FORMAT_KINDS_V1: Readonly<Record<RegistryFormatV1, readonly RegistryKindV1[]>> = {
  'skills-sh': ['skill'], git: ['skill'], 'design-md': ['designSystem'], 'claude-marketplace': ['skill', 'plugin'], 'mcp-registry': ['mcpServer'],
  'acp-registry': ['agent'], 'happier-catalog': REGISTRY_KINDS_V1, 'happier-npm': ['plugin', 'agent'],
  'coolify-templates': ['app'], 'dokploy-templates': ['app'], 'chrome-web-store': ['browserExtension'], 'open-vsx': ['theme'],
  'codex-pets': ['pet'], petdex: ['pet'],
};
