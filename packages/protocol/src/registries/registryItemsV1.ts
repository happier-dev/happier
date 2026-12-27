import { RegistryThemeListingV1Schema, RegistryThemePayloadV1Schema, type RegistryThemeFaceV1 } from './registryThemeV1.js';
import { RegistryFetchErrorV1 } from './registryListV1.js';
import { RegistryPetMetadataV1Schema, RegistryPetListingV1Schema } from './registryPetV1.js';
import { RegistryAppMappingV1Schema } from './registryAppMappingV1.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { RegistryProvenanceV1Schema } from './registryProvenanceV1.js';
import {
  isWave2CommunityArtifactKindV1,
  type Wave2CommunityArtifactKindV1,
  RegistryKindV1Schema,
  RegistryPackageContentPathV1Schema,
  WAVE2_COMMUNITY_ARTIFACT_KINDS_V1,
} from './registrySourcesV1.js';
import { MarketplaceIndexEntryV1Schema, MarketplaceIndexSourceSnapshotV1Schema } from '../marketplace/marketplaceIndexV1.js';
import { PinnedArchivePlatformSchema } from '../installables/sourceKind.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { registryPluginListingSummaryV1 } from './formats/registryPluginListingV1.js';
import { RegistrySkillContentRefV1Schema, RegistryContentRefV1Schema, RegistryContentDigestRefV1Schema, RegistryGitTreeRefV1Schema } from './registryContentRefV1.js';
import { DeploymentTemplateV1Schema } from '../plugins/contributions/deploymentTemplates.js';
import { RegistryBrowserExtensionV1Schema } from './registryBrowserExtensionV1.js';
import { RegistryStarterV1Schema } from './registryStarterV1.js';
import { DeployShapeV1Schema } from '../deployments/deployShapeV1.js';
import { PluginWorkflowContributionV1Schema } from '../plugins/contributions/workflowDeclarationV1.js';
import { PetAssetMediaTypeV1Schema } from '../pets/accountLibrary.js';
import { PluginContentNotImportedV1Schema, PluginGitCatalogPointerV1Schema, PluginGitCatalogSourceV1Schema } from '../plugins/sourceSpecV1.js';
import { WorkflowDefinitionV1Schema } from '../workflows/workflowV1.js';
import { projectRegistryAssetPackListingV1, RegistryAssetPackListingV1Schema, RegistryAssetPackPayloadV1Schema } from './registryAssetPackV1.js';
import { RegistryWorkflowPublicationV1Schema } from './registryWorkflowPublicationV1.js';
import { CommunityIndexCreatorProfileV1Schema } from './communityIndexCreatorProfileV1.js';
import { CommunityIndexListingDetailsV1Schema } from './communityIndexListingMetadataV1.js';
export { RegistryGitTreeRefV1Schema, WellKnownSkillRefV1Schema, RegistrySkillContentRefV1Schema,
  RegistryContentRefV1Schema, RegistryItemPointerV1Schema } from './registryContentRefV1.js';
export type { WellKnownSkillRefV1, RegistrySkillContentRefV1, RegistryContentRefV1, RegistryItemPointerV1 } from './registryContentRefV1.js';


export { RegistryRemoteProvenanceV1Schema, RegistryProvenanceV1Schema, type RegistryRemoteProvenanceV1, type RegistryProvenanceV1 } from './registryProvenanceV1.js';

export const RegistryAppFieldDiagnosticV1Schema = lazyZodSchema(() => z.strictObject({
  field: z.string().check(z.minLength(1)), reason: z.string().check(z.minLength(1)),
}));
export const RegistryItemProblemV1Schema = lazyZodSchema(() => z.discriminatedUnion('code', [
  z.strictObject({ code: z.literal('too_large'), limit: z.enum(['files', 'bytes']) }),
  z.strictObject({ code: z.literal('unsupported_entry'), reason: z.enum(['symlink', 'submodule', 'distribution', 'package_type']) }),
  z.strictObject({ code: z.literal('removed_from_source') }),
  z.strictObject({ code: z.literal('needs_review'), diagnostics: z.array(RegistryAppFieldDiagnosticV1Schema).check(z.minLength(1)) }),
]));
export type RegistryItemProblemV1 = z.infer<typeof RegistryItemProblemV1Schema>;
/** Selected distribution only; list fit needs targets/extraction support, never executable operands. */
export const RegistryAgentDistributionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('npm') }),
  z.strictObject({ kind: z.literal('uv') }),
  z.strictObject({ kind: z.literal('archive'), platforms: z.partialRecord(PinnedArchivePlatformSchema,
    z.enum(['supported', 'archive_type_unsupported'])) }),
]));
export type RegistryAgentDistributionV1 = z.infer<typeof RegistryAgentDistributionV1Schema>;
/** Published discovery facts only. Installation still requires the selected pinned payload. */
export const RegistryPluginListingSummaryV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: MarketplaceIndexEntryV1Schema.shape.pluginId,
  packageName: MarketplaceIndexEntryV1Schema.shape.distribution.shape.packageName,
  publisher: MarketplaceIndexEntryV1Schema.shape.publisher,
  categories: MarketplaceIndexEntryV1Schema.shape.categories,
  contributions: MarketplaceIndexEntryV1Schema.shape.summary.shape.contributions,
  executableRealms: MarketplaceIndexEntryV1Schema.shape.summary.shape.executableRealms,
  platforms: MarketplaceIndexEntryV1Schema.shape.compatibility.shape.platforms,
  review: MarketplaceIndexEntryV1Schema.shape.review,
  updatePolicy: MarketplaceIndexEntryV1Schema.shape.updatePolicy,
  links: MarketplaceIndexEntryV1Schema.shape.links,
}));
export type RegistryPluginListingSummaryV1 = z.infer<typeof RegistryPluginListingSummaryV1Schema>;
/** Catalog-declared presentation facts. The installation review reports actual omissions. */
export const RegistryVendorPluginSummaryV1Schema = lazyZodSchema(() => {
  const count = PluginContentNotImportedV1Schema.shape.commands;
  return z.strictObject({
    categories: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
    contentCounts: z.optional(z.strictObject({
      skills: z.optional(count),
      commands: z.optional(count),
      agents: z.optional(count),
      mcpServers: z.optional(count),
    })),
    notImported: z.optional(z.partial(PluginContentNotImportedV1Schema)),
    suggestedAutomations: z.optional(z.array(PluginWorkflowContributionV1Schema)),
  });
});
export type RegistryVendorPluginSummaryV1 = z.infer<typeof RegistryVendorPluginSummaryV1Schema>;

const RegistryBrowserExtensionListingV1Schema = lazyZodSchema(() => z.strictObject({
  version: z.string().check(z.minLength(1)),
  permissions: z.array(z.string().check(z.minLength(1))),
  hostPermissions: z.array(z.string().check(z.minLength(1))),
}));

export const RegistryItemSummaryV1Schema = lazyZodSchema(() => z.strictObject({
  sourceId: z.string().check(z.minLength(1)), kind: RegistryKindV1Schema, itemId: z.string(), title: z.string().check(z.minLength(1)),
  description: z.optional(z.string()), category: z.optional(z.string()),
  version: z.optional(z.string().check(z.minLength(1))), iconUrl: z.optional(z.string()),
  iconDarkUrl: z.optional(z.string()),
  /** The format declares its icons single-colour (`currentColor`): hosts draw them in theme ink. */
  iconMonochrome: z.optional(z.literal(true)),
  publisher: z.optional(z.strictObject({
    name: z.string().check(z.minLength(1)),
    accountId: z.optional(z.string().check(z.minLength(1))),
    verification: z.optional(z.enum(['github-account', 'domain', 'registry-checked', 'happier-reviewed'])),
  })),
  updatedAt: z.optional(z.number()), installs: z.optional(z.number().check(z.nonnegative())), license: z.optional(z.string()),
  links: z.optional(z.strictObject({ repository: z.optional(z.string()), website: z.optional(z.string()) })),
  flags: z.optional(z.strictObject({ deprecated: z.optional(z.literal(true)), pick: z.optional(z.literal(true)) })),
  problem: z.optional(RegistryItemProblemV1Schema),
  appMetadata: z.optional(z.strictObject({ category: z.optional(z.string()), tags: z.optional(z.array(z.string())),
    catalogTemplateLicense: z.optional(z.string().check(z.minLength(1))),
    upstreamIcon: z.optional(z.string()), upstreamMinimumVersion: z.optional(z.string()),
    containerPort: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(65535))),
    architectures: z.optional(z.array(z.enum(['amd64', 'arm64']))) })),
  agentDistribution: z.optional(RegistryAgentDistributionV1Schema),
  starterDeploy: z.optional(DeployShapeV1Schema),
  pluginListing: z.optional(RegistryPluginListingSummaryV1Schema),
  pluginGit: z.optional(PluginGitCatalogSourceV1Schema),
  vendorPlugin: z.optional(RegistryVendorPluginSummaryV1Schema),
  browserExtensionListing: z.optional(RegistryBrowserExtensionListingV1Schema),
  themeMetadata: z.optional(RegistryThemeListingV1Schema),
  petMetadata: z.optional(RegistryPetMetadataV1Schema),
  assetPackMetadata: z.optional(RegistryAssetPackListingV1Schema),
  adoption: z.optional(z.strictObject({
    uses: z.number().check(z.int(), z.nonnegative()),
    likes: z.number().check(z.int(), z.nonnegative()),
    followers: z.number().check(z.int(), z.nonnegative()),
  })),
}));
export type RegistryItemSummaryV1 = z.infer<typeof RegistryItemSummaryV1Schema>;
export const RegistrySkillSourceV1Schema = lazyZodSchema(() => z.strictObject({
  ref: RegistrySkillContentRefV1Schema, skillMarkdown: z.string(), files: z.array(z.strictObject({
    path: z.string().check(z.minLength(1)), size: z.number().check(z.int(), z.nonnegative()), unixMode: z.union([z.literal(0o644), z.literal(0o755)]), blobSha: z.string().check(z.minLength(1)),
  })), notImported: z.optional(PluginContentNotImportedV1Schema),
}));
export type RegistrySkillSourceV1 = z.infer<typeof RegistrySkillSourceV1Schema>;
const McpRegistryVariableV1Schema = lazyZodSchema(() => z.strictObject({
  description: z.optional(z.string()), required: z.boolean(), secret: z.boolean(),
  default: z.optional(z.string()), value: z.optional(z.string()), choices: z.optional(z.array(z.string())),
}));
export const McpRegistryInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(McpRegistryVariableV1Schema, {
  name: z.string().check(z.minLength(1)), target: z.enum(['env', 'header', 'url-variable']),
  variables: z.optional(z.record(z.string(), McpRegistryVariableV1Schema)),
})));
export type McpRegistryInputV1 = z.infer<typeof McpRegistryInputV1Schema>;
export const McpRegistryArgumentV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(McpRegistryVariableV1Schema, {
  type: z.enum(['named', 'positional']), name: z.optional(z.string()), valueHint: z.optional(z.string()),
  variables: z.optional(z.record(z.string(), McpRegistryVariableV1Schema)),
})));
export type McpRegistryArgumentV1 = z.infer<typeof McpRegistryArgumentV1Schema>;
export const McpRegistryServerV1Schema = lazyZodSchema(() => z.strictObject({
  name: z.string().check(z.minLength(1)), title: z.optional(z.string()), description: z.string(), version: z.string().check(z.minLength(1)),
  status: z.enum(['active', 'deprecated']), publishedAt: z.optional(z.number()), repository: z.optional(z.string()),
  websiteUrl: z.optional(z.string()), iconUrl: z.optional(z.string()), iconDarkUrl: z.optional(z.string()),
  remotes: z.array(z.strictObject({ transport: z.enum(['streamable-http', 'sse']), url: z.string(), inputs: z.array(McpRegistryInputV1Schema) })),
  packages: z.array(z.strictObject({ ecosystem: z.enum(['npm', 'pypi', 'oci', 'mcpb', 'nuget', 'cargo']),
    identifier: z.string().check(z.minLength(1)), version: z.string(), transport: z.enum(['stdio', 'streamable-http', 'sse']),
    fileSha256: z.optional(z.string().check(z.regex(/^[a-f0-9]{64}$/))), runtimeArguments: z.array(McpRegistryArgumentV1Schema),
    packageArguments: z.array(McpRegistryArgumentV1Schema), environment: z.array(McpRegistryInputV1Schema),
  })),
}));
export type McpRegistryServerV1 = z.infer<typeof McpRegistryServerV1Schema>;
const AcpRegistryPackageV1Schema = lazyZodSchema(() => z.strictObject({
  package: z.string().check(z.minLength(1)), version: z.string().check(z.regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/)),
  args: z.array(z.string()), env: z.record(z.string(), z.string()),
}));
export const AcpRegistryAgentV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.regex(/^[a-z][a-z0-9-]*$/)), name: z.string().check(z.minLength(1)), version: z.string().check(z.minLength(1)), description: z.string().check(z.minLength(1)),
  authors: z.optional(z.array(z.string())), license: z.optional(z.string()), licenseUrl: z.optional(z.string()),
  repository: z.optional(z.string()), website: z.optional(z.string()), iconUrl: z.optional(z.string()),
  distributions: z.strictObject({
    binary: z.optional(z.partialRecord(PinnedArchivePlatformSchema, z.strictObject({
      archiveUrl: z.string().check(z.url(), z.refine(url => url.startsWith('https://'))), command: z.string().check(z.minLength(1)),
      args: z.array(z.string()), env: z.record(z.string(), z.string()), sha256: z.optional(z.string().check(z.regex(/^[0-9a-f]{64}$/))),
    }))), npm: z.optional(AcpRegistryPackageV1Schema), uv: z.optional(AcpRegistryPackageV1Schema),
  }),
}));
export type AcpRegistryAgentV1 = z.infer<typeof AcpRegistryAgentV1Schema>;
export const RegistryDesignSystemPayloadV1Schema = lazyZodSchema(() => {
  const gitObjectId = z.string().check(z.regex(/^[a-f0-9]{40}$/i));
  const shared = {
    kind: z.literal('designSystem'),
    itemId: z.union([z.literal(''), RegistryPackageContentPathV1Schema]),
    ref: z.extend(RegistryGitTreeRefV1Schema, {
      path: z.union([z.literal(''), RegistryPackageContentPathV1Schema]),
      commit: gitObjectId,
    }),
  };
  return z.discriminatedUnion('state', [
    z.strictObject({ ...shared, state: z.literal('listing') }),
    z.strictObject({ ...shared, state: z.literal('ready'),
      designMarkdown: z.string().check(z.minLength(1)),
      tokensCss: z.optional(z.string()),
      files: z.array(z.strictObject({ path: RegistryPackageContentPathV1Schema, blobSha: gitObjectId })),
    }),
    z.strictObject({ kind: z.literal('designSystem'), state: z.literal('published'), ...publishedDesignContent() }),
  ]);
});
export type RegistryDesignSystemPayloadV1 = z.infer<typeof RegistryDesignSystemPayloadV1Schema>;

const publishedDesignContent = () => ({
  version: z.string().check(z.minLength(1)),
  contentBase64: z.string().check(z.minLength(1), z.base64()),
});

export const RegistryItemPayloadV1Schema = lazyZodSchema(() => z.union([z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pet'), pet: RegistryPetListingV1Schema,
    spritesheet: z.optional(z.strictObject({ mediaType: PetAssetMediaTypeV1Schema, contentBase64: z.string() })) }),
  RegistryThemePayloadV1Schema,
  RegistryDesignSystemPayloadV1Schema,
  RegistryAssetPackPayloadV1Schema,
  z.strictObject({ kind: z.literal('designTemplate'), ...publishedDesignContent() }),
  z.strictObject({ kind: z.literal('workflow'), version: z.string().check(z.minLength(1)), definition: WorkflowDefinitionV1Schema }),
  z.discriminatedUnion('state', [
    z.strictObject({ kind: z.literal('app'), state: z.literal('ready'), app: DeploymentTemplateV1Schema, ref: RegistryContentRefV1Schema }),
    z.strictObject({ kind: z.literal('app'), state: z.literal('needs_review'), ref: RegistryContentRefV1Schema,
      diagnostics: z.array(RegistryAppFieldDiagnosticV1Schema).check(z.minLength(1)), reviewSource: z.optional(RegistryAppMappingV1Schema) }),
  ]),
  z.strictObject({ kind: z.literal('skill'), skill: RegistrySkillSourceV1Schema }),
  z.strictObject({ kind: z.literal('mcpServer'), server: McpRegistryServerV1Schema }),
  z.strictObject({ kind: z.literal('agent'), agent: AcpRegistryAgentV1Schema }),
  z.strictObject({ kind: z.literal('browserExtension'), extension: RegistryBrowserExtensionV1Schema,
    ref: RegistryContentDigestRefV1Schema,
    /** Informational upstream manifest facts; acquired package consent remains the browser owner's review. */
    listing: z.optional(RegistryBrowserExtensionListingV1Schema) }),
  z.strictObject({ kind: z.literal('starter'), starter: RegistryStarterV1Schema, ref: RegistryContentRefV1Schema }),
  ...WAVE2_COMMUNITY_ARTIFACT_KINDS_V1.map((kind) => z.strictObject({
    kind: z.literal(kind),
    version: z.string().check(z.minLength(1)),
    artifactKind: z.string().check(z.minLength(1)),
    header: z.record(z.string(), z.unknown()),
    body: z.string(),
  })),
  ]),
  RegistryWorkflowPublicationV1Schema,
  z.strictObject({ kind: z.literal('plugin'), listing: MarketplaceIndexEntryV1Schema,
    source: MarketplaceIndexSourceSnapshotV1Schema.shape.source }),
  z.strictObject({ kind: z.literal('plugin'), git: PluginGitCatalogSourceV1Schema, catalog: PluginGitCatalogPointerV1Schema }),
]));
export type RegistryItemPayloadV1 = z.infer<typeof RegistryItemPayloadV1Schema>;
export const isWave2CommunityPayloadV1 = (payload: RegistryItemPayloadV1): payload is Extract<RegistryItemPayloadV1, { kind: Wave2CommunityArtifactKindV1 }> =>
  isWave2CommunityArtifactKindV1(payload.kind);
export const RegistryItemV1Schema = lazyZodSchema(() => z.strictObject({
  summary: RegistryItemSummaryV1Schema, payload: RegistryItemPayloadV1Schema,
  fetchedAt: z.number().check(z.int(), z.nonnegative()),
  creatorProfile: z.optional(CommunityIndexCreatorProfileV1Schema),
  listingDetails: z.optional(CommunityIndexListingDetailsV1Schema),
}).check(z.superRefine((item, ctx) => {
  const version = item.payload.kind === 'skill' ? item.payload.skill.ref.kind === 'gitTree' ? item.payload.skill.ref.commit : item.payload.skill.ref.digest
    : item.payload.kind === 'app' ? item.payload.ref.kind === 'gitTree' ? item.payload.ref.commit
      : item.payload.ref.kind === 'version' ? item.payload.ref.version
      : item.payload.ref.kind === 'packageContent' ? item.payload.ref.pluginVersion : item.payload.ref.digest
    : item.payload.kind === 'browserExtension' ? item.payload.ref.digest
    : item.payload.kind === 'starter' ? item.payload.ref.kind === 'gitTree' ? item.payload.ref.commit
      : item.payload.ref.kind === 'version' ? item.payload.ref.version
      : item.payload.ref.kind === 'packageContent' ? item.payload.ref.pluginVersion : item.payload.ref.digest
    : item.payload.kind === 'pet' ? undefined
    : item.payload.kind === 'theme' || item.payload.kind === 'asset' || item.payload.kind === 'designTemplate'
      || item.payload.kind === 'workflow' || isWave2CommunityPayloadV1(item.payload) ? item.payload.version
    : item.payload.kind === 'designSystem' ? item.payload.state === 'published' ? item.payload.version : item.payload.ref.commit
    : item.payload.kind === 'agent' ? item.payload.agent.version
      : item.payload.kind === 'mcpServer' ? item.payload.server.version
        : 'listing' in item.payload ? item.payload.listing.distribution.version : undefined;
  if (item.summary.kind !== item.payload.kind || item.summary.version !== version
    || item.payload.kind === 'app' && (item.payload.state === 'needs_review'
      ? item.summary.problem?.code !== 'needs_review' || !sameStrictJsonValue(item.summary.problem.diagnostics, item.payload.diagnostics)
      : item.summary.problem !== undefined)
    || item.payload.kind === 'agent' && item.summary.itemId !== item.payload.agent.id
    || item.payload.kind === 'designSystem' && item.payload.state !== 'published' && item.summary.itemId !== item.payload.itemId
    || item.payload.kind === 'asset' && !sameStrictJsonValue(item.summary.assetPackMetadata, projectRegistryAssetPackListingV1(item.payload))
    || item.payload.kind === 'mcpServer' && item.summary.itemId !== item.payload.server.name
    || item.payload.kind === 'plugin' && ('git' in item.payload
      ? item.summary.sourceId !== item.payload.catalog.sourceId || item.summary.itemId !== item.payload.catalog.itemId
        || item.summary.pluginListing !== undefined || !sameStrictJsonValue(item.summary.pluginGit, item.payload.git)
      : item.summary.sourceId !== item.payload.source.id || item.summary.pluginGit !== undefined
        || item.summary.itemId !== (item.payload.source.kind === 'community-npm' ? item.payload.listing.distribution.packageName : item.payload.listing.pluginId)
        || item.summary.pluginListing !== undefined && !sameStrictJsonValue(item.summary.pluginListing, registryPluginListingSummaryV1(item.payload.listing)))) {
    ctx.addIssue({ code: 'custom', path: ['summary'], message: 'Read summary must identify the pinned payload' });
  }
})));
export type RegistryItemV1 = z.infer<typeof RegistryItemV1Schema>;

type ReadyRegistryThemePayloadV1 = Extract<RegistryItemV1['payload'], { kind: 'theme'; state: 'ready' }>;
type ReadyRegistryThemeItemV1 = RegistryItemV1 & { payload: ReadyRegistryThemePayloadV1 };

export function isReadyRegistryThemeItemV1(item: RegistryItemV1): item is ReadyRegistryThemeItemV1 {
  return item.payload.kind === 'theme' && item.payload.state === 'ready';
}

/** Ready theme adapters admit their raw faces at acquisition, using the public item contract. */
export function admitRegistryThemeItemV1(item: Omit<RegistryItemV1, 'payload'> & {
  payload: Omit<ReadyRegistryThemePayloadV1, 'themes'> & {
    themes: readonly (Omit<RegistryThemeFaceV1, 'document'> & { document: unknown })[];
  };
}): RegistryItemV1 {
  const themes = item.payload.themes.map(({ document: raw, ...face }) => ({
    ...face, document: { raw, profile: null, compatibility: null },
  }));
  const result = RegistryItemV1Schema.safeParse({ ...item, payload: { ...item.payload, themes } });
  if (!result.success) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
  return result.data;
}

export function admitRegistryAdapterItemV1(item: RegistryItemV1): RegistryItemV1 {
  if (isReadyRegistryThemeItemV1(item)) return item;
  const result = RegistryItemV1Schema.safeParse(item);
  if (!result.success) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
  return result.data;
}
export type RegistrySkillItemV1 = RegistryItemV1 & Readonly<{ payload: Extract<RegistryItemPayloadV1, { kind: 'skill' }> }>;
