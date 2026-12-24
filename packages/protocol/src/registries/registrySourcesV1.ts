import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { isPortableRelativePath } from '../filesystem/portablePathSegment.js';
import { listSavedSecretReferenceCarrierPathsV1 } from '../account/settings/savedSecretReferenceV1.js';
import type { DeploymentTemplateV1 } from '../plugins/contributions/deploymentTemplates.js';
import { COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1, PUBLIC_NPM_REGISTRY_ORIGIN_V1, DEFAULT_CURATED_MARKETPLACE_SOURCE_TITLE, DEFAULT_CURATED_MARKETPLACE_SOURCE_URL, deriveMarketplaceSourceId, isCatalogWebUrlV1, normalizeMarketplaceSourceUrlV1 } from '../marketplace/marketplaceSourceRegistryV1.js';

export const RegistryFormatV1Schema = lazyZodSchema(() => z.enum([
  'skills-sh', 'git', 'design-md', 'claude-marketplace', 'mcp-registry', 'acp-registry', 'happier-catalog', 'happier-npm', 'coolify-templates', 'dokploy-templates', 'chrome-web-store', 'open-vsx', 'codex-pets', 'petdex',
]));
export type RegistryFormatV1 = z.infer<typeof RegistryFormatV1Schema>;

const LEGACY_CATALOG_KINDS_V1 = ['skill', 'mcpServer', 'agent', 'plugin', 'app', 'browserExtension', 'theme', 'pet'] as const;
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
/** Every kind a Community Index publishes. */
const COMMUNITY_INDEX_KINDS_V1: readonly RegistryKindV1[] = [...COMMUNITY_ARTIFACT_KINDS_V1, 'theme'];
export const REGISTRY_KINDS_V1 = [...LEGACY_CATALOG_KINDS_V1, 'starter', ...COMMUNITY_ARTIFACT_KINDS_V1] as const;
export const RegistryKindV1Schema = lazyZodSchema(() => z.enum(REGISTRY_KINDS_V1));
export type RegistryKindV1 = z.infer<typeof RegistryKindV1Schema>;
export const REGISTRY_FORMAT_KINDS_V1: Readonly<Record<RegistryFormatV1, readonly RegistryKindV1[]>> = {
  'skills-sh': ['skill'], git: ['skill'], 'design-md': ['designSystem'], 'claude-marketplace': ['skill', 'plugin'], 'mcp-registry': ['mcpServer'],
  'acp-registry': ['agent'], 'happier-catalog': REGISTRY_KINDS_V1, 'happier-npm': ['plugin', 'agent'],
  'coolify-templates': ['app'], 'dokploy-templates': ['app'], 'chrome-web-store': ['browserExtension'], 'open-vsx': ['theme'],
  'codex-pets': ['pet'], petdex: ['pet'],
};
export const RegistrySourceTokenV1Schema = lazyZodSchema(() => z.strictObject({ secretRef: z.string().check(z.minLength(1)),
  header: z.optional(z.strictObject({ name: z.string().check(z.minLength(1)), scheme: z.optional(z.enum(['Bearer', 'token'])) })),
}));
export const RegistrySourceV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), title: z.string().check(z.minLength(1)), format: RegistryFormatV1Schema,
  kinds: z.array(RegistryKindV1Schema).check(z.minLength(1)), url: z.string().check(z.minLength(1)), path: z.optional(z.string()), ref: z.optional(z.string().check(z.minLength(1))),
  enabled: z.boolean(), token: z.optional(RegistrySourceTokenV1Schema),
  npmRegistryProfileId: z.optional(z.string().check(z.minLength(1))), addedAt: z.number().check(z.int(), z.nonnegative()),
}).check(z.superRefine((source, ctx) => {
  if (source.kinds.some(kind => !REGISTRY_FORMAT_KINDS_V1[source.format].includes(kind))) {
    ctx.addIssue({ code: 'custom', path: ['kinds'], message: 'Kind not supported by source format' });
  }
  try { const url = new URL(source.url); if (url.username || url.password || source.format !== 'git' && !isCatalogWebUrlV1(url)) throw new Error('credentials-or-scheme'); }
  catch { if (source.format !== 'git' || source.url.includes('://') && !/^(ssh|git):\/\//.test(source.url)) {
    ctx.addIssue({ code: 'custom', path: ['url'], message: 'Invalid credential-free source URL' });
  } }
})));
export type RegistrySourceV1 = z.infer<typeof RegistrySourceV1Schema>;
const RegistrySourceContributorV1Schema = lazyZodSchema(() => z.strictObject({
  pluginVersion: z.string().check(z.minLength(1)), occurrenceId: z.string().check(z.minLength(1)),
}));
const RegistryRemoteSourceDescriptorV1Schema = lazyZodSchema(() => z.strictObject({
  ...RegistrySourceV1Schema.shape,
  origin: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('built_in') }), z.strictObject({ kind: z.literal('user') }),
    z.strictObject({ kind: z.literal('organization'), organization: z.string().check(z.minLength(1)) }),
    z.strictObject({ kind: z.literal('plugin'), pluginId: z.string().check(z.minLength(1)), localId: z.string().check(z.minLength(1)),
      suppliers: z.array(z.string().check(z.minLength(1))), contributor: z.optional(RegistrySourceContributorV1Schema) })]),
  removable: z.boolean(),
}).check(z.superRefine((descriptor, ctx) => {
  const { origin: _origin, removable: _removable, ...source } = descriptor;
  const parsed = RegistrySourceV1Schema.safeParse(source);
  if (!parsed.success) for (const issue of parsed.error.issues) ctx.addIssue({code:'custom',path:issue.path,message:issue.message});
})));
export type RegistryRemoteSourceDescriptorV1 = RegistrySourceV1 & Readonly<{
  origin: Readonly<{ kind: 'built_in' }> | Readonly<{ kind: 'user' }>
    | Readonly<{ kind: 'organization'; organization: string }> | Readonly<{ kind: 'plugin'; pluginId: string; localId: string;
    suppliers: readonly string[]; contributor?: Readonly<z.infer<typeof RegistrySourceContributorV1Schema>> }>;
  removable: boolean;
}>;
export const RegistryPackageContentPathV1Schema = lazyZodSchema(() => z.string().check(z.refine(isPortableRelativePath,
  'Package content must use a confined portable package-relative path')));
export const RegistryPackageContentSourceV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: z.string().check(z.minLength(1)), pluginVersion: z.string().check(z.minLength(1)),
  occurrenceId: z.string().check(z.minLength(1)), path: RegistryPackageContentPathV1Schema,
}));
export const RegistryPackageContentKindsV1Schema = lazyZodSchema(() =>
  z.array(z.enum(['app', 'starter', 'theme', ...COMMUNITY_ARTIFACT_KINDS_V1])).check(z.minLength(1)));
export const RegistryPackagedSourceDescriptorV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)), title: z.string().check(z.minLength(1)),
  format: z.literal('happier-catalog'), kinds: RegistryPackageContentKindsV1Schema,
  packageContent: RegistryPackageContentSourceV1Schema, enabled: z.boolean(),
  addedAt: z.number().check(z.int(), z.nonnegative()), removable: z.literal(false),
  origin: z.strictObject({ kind: z.literal('plugin'), pluginId: z.string().check(z.minLength(1)),
    localId: z.string().check(z.minLength(1)), suppliers: z.array(z.string().check(z.minLength(1))) }),
}).check(z.superRefine((source, context) => {
  if (source.origin.pluginId !== source.packageContent.pluginId || source.id !== `${source.origin.pluginId}/${source.origin.localId}`) {
    context.addIssue({ code: 'custom', path: ['packageContent'], message: 'Package source must match its qualified plugin declaration' });
  }
})));
export type RegistryPackagedSourceDescriptorV1 = z.infer<typeof RegistryPackagedSourceDescriptorV1Schema>;
export const RegistrySourceDescriptorV1Schema = lazyZodSchema(() => z.union([
  RegistryRemoteSourceDescriptorV1Schema, RegistryPackagedSourceDescriptorV1Schema,
]));
export type RegistrySourceDescriptorV1 = RegistryRemoteSourceDescriptorV1 | RegistryPackagedSourceDescriptorV1;
/** Kind membership over every descriptor shape. */
export function registrySourceSupportsKindV1(
  source: Readonly<{ kinds: readonly RegistryKindV1[]; format?: RegistryFormatV1; url?: string }>, kind: RegistryKindV1,
): boolean {
  if (source.kinds.includes(kind)) return true;
  // A Community Index serves every kind it publishes. The kinds recorded when it was added only
  // describe what it held then, so a kind it gains later needs no second add.
  return source.format === 'happier-catalog' && source.url !== undefined && isCommunityIndexCatalogUrlV1(source.url)
    && COMMUNITY_INDEX_KINDS_V1.includes(kind);
}
export const RegistrySourcesRecordV1Schema = lazyZodSchema(() => z.strictObject({ v: z.literal(2),
  sources: z.array(RegistrySourceV1Schema), disabledSourceIds: z.array(z.string().check(z.minLength(1))),
}));
export type RegistrySourcesRecordV1 = z.infer<typeof RegistrySourcesRecordV1Schema>;
export const RegistrySourcesReadEnvelopeV1Schema=lazyZodSchema(()=>z.object({v:z.union([z.literal(1),z.literal(2)]),sources:z.array(z.unknown()),
  disabledSourceIds:z.optional(z.array(z.string().check(z.minLength(1))))}));

export function normalizeRegistrySourceUrlV1(raw: string): string {
  const url = new URL(raw.trim());
  if (!isCatalogWebUrlV1(url)) throw new Error('invalid_source');
  url.hash = ''; url.hostname = url.hostname.toLowerCase();
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (url.hostname === 'github.com') url.pathname = url.pathname.replace(/\.git$/, '');
  return url.toString().replace(/\/$/, '');
}
export function deriveRegistrySourceIdV1(url: string, format?: RegistryFormatV1): string {
  const normalized = normalizeRegistrySourceUrlV1(url);
  const identity = format === 'design-md' ? `${format}:${normalized}` : normalized;
  return `registry:${bytesToHex(sha256(new TextEncoder().encode(identity))).slice(0, 12)}`;
}
export const HAPPIER_PICKS_SOURCE_ID = deriveMarketplaceSourceId(DEFAULT_CURATED_MARKETPLACE_SOURCE_URL);
export const HAPPIER_COMMUNITY_SOURCE_ID = 'builtin:happier-community';
export const COMMUNITY_INDEX_HTTP_PATH_V1 = '/v1/community-index';
export const COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1 = `${COMMUNITY_INDEX_HTTP_PATH_V1}/catalog.json`;
export function isCommunityIndexCatalogUrlV1(catalogUrl: string): boolean {
  return new URL(catalogUrl).pathname === COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1;
}
export function communityIndexCatalogUrlV1(indexUrl: string): string {
  return new URL(COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1, indexUrl).href;
}

/** Resolves an Index to the enabled Registry source that can open its exact listings. */
export function findCommunityIndexRegistrySourceV1(
  sources: readonly RegistrySourceDescriptorV1[],
  indexUrl: string,
): RegistryRemoteSourceDescriptorV1 | undefined {
  const catalogUrl = communityIndexCatalogUrlV1(indexUrl);
  return sources.find((source): source is RegistryRemoteSourceDescriptorV1 =>
    'url' in source && source.enabled && source.format === 'happier-catalog'
      && (source.origin.kind === 'built_in' || source.origin.kind === 'user')
      && new URL(source.url).href === catalogUrl);
}

export type RegistrySourcesInventoryV1 = Readonly<{
  status: 'ready' | 'partial';
  record: RegistrySourcesRecordV1;
  diagnostics: readonly Readonly<{ index: number; reason: 'invalid-source' | 'duplicate-id' | 'unrepresented-config' }>[];
}>;

/** One stored projection serves display and transfer; only complete inventory admits authority. */
export function readRegistrySourcesInventoryV1(raw: unknown): RegistrySourcesInventoryV1 {
  const input = RegistrySourcesReadEnvelopeV1Schema.parse(raw);
  const sources: RegistrySourceV1[] = [];
  const diagnostics: Array<RegistrySourcesInventoryV1['diagnostics'][number]> = [];
  const seen = new Set<string>();
  for (const [index, entry] of input.sources.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      diagnostics.push({ index, reason: 'invalid-source' }); continue;
    }
    const value = entry as Record<string, unknown>;
    const config = value.config && typeof value.config === 'object' && !Array.isArray(value.config)
      ? value.config as Record<string, unknown> : {};
    const legacy = input.v === 1;
    if (legacy && ((value.config !== undefined && (value.config === null || typeof value.config !== 'object' || Array.isArray(value.config)))
      || (value.enabled !== undefined && typeof value.enabled !== 'boolean'))) {
      diagnostics.push({ index, reason: 'invalid-source' }); continue;
    }
    const legacySkillsSh = value.adapterId === 'skillsSh' || value.adapterId === 'skills-sh' || value.adapterId === 'skills_sh';
    const shape = legacy ? { id: value.id, title: value.title, format: legacySkillsSh ? 'skills-sh' : value.adapterId,
      kinds: ['skill'], url: config.repositoryUrl ?? config.baseUrl ?? (legacySkillsSh ? 'https://skills.sh' : undefined),
      ...(typeof config.subdirectory === 'string' ? { path: config.subdirectory } : {}),
      ...(typeof config.ref === 'string' ? { ref: config.ref } : {}), enabled: value.enabled !== false, addedAt: 0 }
      : Object.fromEntries(['id', 'title', 'format', 'kinds', 'url', 'path', 'ref', 'enabled', 'token', 'npmRegistryProfileId', 'addedAt']
        .filter(key => value[key] !== undefined).map(key => [key, value[key]]));
    const parsed = createStoredReadSchema(RegistrySourceV1Schema).safeParse(shape);
    if (!parsed.success) { diagnostics.push({ index, reason: 'invalid-source' }); continue; }
    if (seen.has(parsed.data.id)) { diagnostics.push({ index, reason: 'duplicate-id' }); continue; }
    // The released V1 adapter owns arbitrary config. Never certify a transfer
    // that projects away a field (including a second, shadowed URL).
    if (legacy && Object.entries(config).some(([key, value]) => typeof value !== 'string'
      || ![config.repositoryUrl !== undefined ? 'repositoryUrl' : 'baseUrl', 'subdirectory', 'ref'].includes(key))) {
      diagnostics.push({ index, reason: 'unrepresented-config' });
    }
    seen.add(parsed.data.id); sources.push(parsed.data);
  }
  // Stored projection may discard an unusable source, but never its token
  // binding: deletion and promotion consume this same complete inventory.
  const represented = new Set<string>();
  const sourcesById = new Map(sources.map(source => [source.id, source] as const));
  for (const [index, entry] of input.sources.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const value = entry as Record<string, unknown>;
    const token = value.token;
    if (!token || typeof token !== 'object' || Array.isArray(token) || !('secretRef' in token)) continue;
    const source = typeof value.id === 'string' ? sourcesById.get(value.id) : undefined;
    if (source?.token?.secretRef === token.secretRef) represented.add(`sources[${index}].token.secretRef`);
  }
  if (listSavedSecretReferenceCarrierPathsV1(raw).some(path => !represented.has(path))) {
    throw new Error('Registry token reference inventory is incomplete');
  }
  return { status: diagnostics.length ? 'partial' : 'ready', diagnostics,
    record: { v: 2, sources, disabledSourceIds: Array.isArray(input.disabledSourceIds)
      ? [...new Set(input.disabledSourceIds.filter((id): id is string => typeof id === 'string' && id.length > 0))] : [] } };
}

/** Display-only compatibility projection; not proof that every source was represented. */
export function readRegistrySourcesRecordV1(raw: unknown): RegistrySourcesRecordV1 {
  return readRegistrySourcesInventoryV1(raw).record;
}
// Design contributes these upstream catalogs through its bundled manifest.
export const DESIGN_MD_REGISTRY_CONTRIBUTIONS_V1 = {
    'open-design': {
        title: 'Open Design', format: 'design-md', kinds: ['designSystem'],
        url: 'https://github.com/attentiondotnet/open-design', path: 'design-systems',
    },
    'awesome-design-md': {
        title: 'Awesome Design MD', format: 'design-md', kinds: ['designSystem'],
        url: 'https://github.com/VoltAgent/awesome-design-md', path: 'design-md',
    },
} satisfies Record<string, Pick<RegistrySourceV1, 'title' | 'format' | 'kinds' | 'url' | 'path'>>;

// Other built-ins co-land with their format's first consuming unit.
const BUILT_IN_APP_TEMPLATE_CATALOGS_V1: readonly Readonly<{
  source: RegistryRemoteSourceDescriptorV1;
  catalogTemplateLicense: string;
}>[] = [
  {
    source: { id: 'builtin:compose-catalog', title: 'Service templates', format: 'coolify-templates', kinds: ['app'],
      url: 'https://github.com/coollabsio/coolify', enabled: true, addedAt: 0, origin: { kind: 'built_in' }, removable: false },
    // https://github.com/coollabsio/coolify/blob/c8fcfc5cb405fae365adeaa89f5955916aa64118/LICENSE
    catalogTemplateLicense: 'Apache-2.0',
  },
  {
    source: { id: 'builtin:dokploy-templates', title: 'Dokploy templates', format: 'dokploy-templates', kinds: ['app'],
      url: 'https://templates.dokploy.com/meta.json', enabled: true, addedAt: 0, origin: { kind: 'built_in' }, removable: false },
    // https://github.com/Dokploy/templates/blob/21888459532a1c8bec331ed902b108f6d85179da/LICENSE
    catalogTemplateLicense: 'MIT',
  },
];

export const BUILT_IN_REGISTRY_SOURCES_V1: readonly RegistryRemoteSourceDescriptorV1[] = [{
  id: HAPPIER_PICKS_SOURCE_ID, title: DEFAULT_CURATED_MARKETPLACE_SOURCE_TITLE, format: 'happier-catalog', kinds: [...LEGACY_CATALOG_KINDS_V1],
  url: DEFAULT_CURATED_MARKETPLACE_SOURCE_URL, enabled: true, addedAt: 0, origin: { kind: 'built_in' }, removable: false,
}, {
  id: 'builtin:open-vsx', title: 'Open VSX', format: 'open-vsx', kinds: ['theme'], url: 'https://open-vsx.org/api', enabled: true, addedAt: 0, origin: { kind: 'built_in' }, removable: false,
}, {
  id: 'builtin:chrome-web-store', title: 'Chrome Web Store', format: 'chrome-web-store', kinds: ['browserExtension'], url: 'https://chromewebstore.google.com', enabled: true, addedAt: 0, origin: { kind: 'built_in' }, removable: false,
}, {
  id: 'builtin:skills-sh', title: 'skills.sh', format: 'skills-sh', kinds: ['skill'], url: 'https://skills.sh', enabled: true,
  addedAt: 0, origin: { kind: 'built_in' }, removable: false,
}, {
  id: 'builtin:mcp-registry', title: 'MCP Registry', format: 'mcp-registry', kinds: ['mcpServer'],
  url: 'https://registry.modelcontextprotocol.io', enabled: true, addedAt: 0, origin: { kind: 'built_in' }, removable: false,
}, {
  id: 'builtin:acp-registry', title: 'ACP Registry', format: 'acp-registry', kinds: ['agent'],
  url: 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json', enabled: true,
  addedAt: 0, origin: { kind: 'built_in' }, removable: false,
}, {
  id: COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1, title: 'Community npm', format: 'happier-npm', kinds: ['plugin', 'agent'],
  url: `${PUBLIC_NPM_REGISTRY_ORIGIN_V1}/-/v1/search`, enabled: true, addedAt: 0, origin: { kind: 'built_in' }, removable: false,
}, {
  id: 'builtin:claude-plugins', title: 'Claude plugins', format: 'claude-marketplace', kinds: ['plugin'],
  url: 'https://raw.githubusercontent.com/anthropics/claude-plugins-official/HEAD/.claude-plugin/marketplace.json', enabled: true,
  addedAt: 0, origin: { kind: 'built_in' }, removable: false,
}, {
  id: 'builtin:codex-plugins', title: 'Codex plugins', format: 'claude-marketplace', kinds: ['plugin'],
  url: 'https://raw.githubusercontent.com/openai/plugins/HEAD/.agents/plugins/marketplace.json', enabled: true,
  addedAt: 0, origin: { kind: 'built_in' }, removable: false,
}, {
  id: 'builtin:cursor-plugins', title: 'Cursor plugins', format: 'claude-marketplace', kinds: ['plugin'],
  url: 'https://raw.githubusercontent.com/cursor/plugins/HEAD/.cursor-plugin/marketplace.json', enabled: true,
  addedAt: 0, origin: { kind: 'built_in' }, removable: false,
}, ...BUILT_IN_APP_TEMPLATE_CATALOGS_V1.map(catalog => catalog.source), {
  id: 'builtin:codex-pets', title: 'codex-pets.net', format: 'codex-pets', kinds: ['pet'], url: 'https://codex-pets.net',
  enabled: true, addedAt: 0, origin: { kind: 'built_in' }, removable: false,
}, {
  id: 'builtin:petdex', title: 'petdex.dev', format: 'petdex', kinds: ['pet'], url: 'https://petdex.dev',
  enabled: true, addedAt: 0, origin: { kind: 'built_in' }, removable: false,
}];

export function createHappierCommunitySourceV1(indexUrl: string): RegistryRemoteSourceDescriptorV1 {
  return {
    id: HAPPIER_COMMUNITY_SOURCE_ID, title: 'Happier Community', format: 'happier-catalog',
    kinds: [...COMMUNITY_INDEX_KINDS_V1], url: communityIndexCatalogUrlV1(indexUrl),
    enabled: true, addedAt: 0, origin: { kind: 'built_in' }, removable: false,
  };
}

/** A Home's own Community index, offered beside the official one where its operator switched the index on. */
export function createHomeCommunitySourceV1({ indexUrl, title }: Readonly<{ indexUrl: string; title: string }>): RegistryRemoteSourceDescriptorV1 {
  const url = communityIndexCatalogUrlV1(indexUrl);
  // The same id as an address added by hand, so copies taken from either keep finding their updates.
  return { ...createHappierCommunitySourceV1(indexUrl), id: deriveMarketplaceSourceId(url), title };
}

/** Host-authored descriptor metadata and probes for existing catalog Domain keys. */
export type RegistryAppTemplateHintsV1 = Pick<DeploymentTemplateV1, 'data' | 'loginFields' | 'firstRunSetup'> & Readonly<{
  domainHealthChecks?: Readonly<Record<string, DeploymentTemplateV1['domains'][number]['healthCheck']>>;
  upstreamProjectLicense?: string;
}>;
const BUILT_IN_APP_TEMPLATE_HINTS_V1: Readonly<Record<string, Readonly<Record<string, RegistryAppTemplateHintsV1>>>> = {
  'builtin:compose-catalog': {
    linkding: {
      // The upstream Compose file supplies these generated values to the first-admin variables.
      // https://github.com/coollabsio/coolify/blob/main/templates/compose/linkding.yaml
      loginFields: { username: 'SERVICE_USER_LINKDING', password: 'SERVICE_PASSWORD_LINKDING' },
      // Linkding's default SQLite file is inside the catalog's persistent mount.
      // https://github.com/sissbruecker/linkding/blob/v1.47.0/bookmarks/settings/base.py#L237-L267
      data: { engine: 'sqlite', service: 'linkding', logicalBackup: { adapter: 'sqlite-v1', path: '/etc/linkding/data/db.sqlite3' } },
      // linkding bookmarks/views/health.py checks its database and returns 200 on success.
      // https://github.com/sissbruecker/linkding/blob/master/bookmarks/views/health.py
      domainHealthChecks: { SERVICE_URL_LINKDING_9090: { path: '/health', expectStatus: 200 } },
    },
    '9router': {
      // decolua/9router:0.5.65 GET returns JSON 200; the Compose wget '/' check is not an exact-status probe.
      // https://github.com/decolua/9router/blob/v0.5.65/src/app/api/health/route.js
      domainHealthChecks: { SERVICE_URL_9ROUTER_20128: { path: '/api/health', expectStatus: 200 } },
    },
    'uptime-kuma': {
      firstRunSetup: true,
      // Uptime Kuma 2.0.0 server/routers/api-router.js: public JSON entry-page endpoint.
      domainHealthChecks: { SERVICE_URL_UPTIMEKUMA_3001: { path: '/api/entry-page', expectStatus: 200 } },
      // https://github.com/louislam/uptime-kuma/blob/master/LICENSE
      upstreamProjectLicense: 'MIT',
    },
  },
  'builtin:dokploy-templates': {
    'uptime-kuma': { firstRunSetup: true,
      domainHealthChecks: { main_domain: { path: '/api/entry-page', expectStatus: 200 } },
    },
    '9router': {
      domainHealthChecks: { main_domain: { path: '/api/health', expectStatus: 200 } },
    },
    'gitea-sqlite': { firstRunSetup: true,
      // Gitea routers/web/web.go registers this public database-health probe before authentication.
      domainHealthChecks: { main_domain: { path: '/api/healthz', expectStatus: 200 } },
    },
  },
};
export function readBuiltInRegistryAppTemplateHintsV1(source: RegistryRemoteSourceDescriptorV1,
  itemId: string): (RegistryAppTemplateHintsV1 & Readonly<{ catalogTemplateLicense: string }>) | undefined {
  if (source.origin.kind !== 'built_in') return undefined;
  const builtin = BUILT_IN_APP_TEMPLATE_CATALOGS_V1.find(({ source: candidate }) => candidate.id === source.id
    && candidate.format === source.format && candidate.url === source.url
    && candidate.path === source.path && candidate.ref === source.ref);
  return builtin && { ...BUILT_IN_APP_TEMPLATE_HINTS_V1[builtin.source.id]?.[itemId],
    catalogTemplateLicense: builtin.catalogTemplateLicense };
}
/** The catalogue an organization policy names. A download profile the person already chose for it stays theirs. */
function organizationCatalogSourceV1(
  { url, title, organization }: Readonly<{ url: string; title?: string; organization: string }>,
  record: RegistrySourcesRecordV1,
): RegistryRemoteSourceDescriptorV1 {
  const sourceUrl = normalizeMarketplaceSourceUrlV1(url);
  const id = deriveMarketplaceSourceId(sourceUrl);
  const { token, npmRegistryProfileId } = record.sources.find(source => source.id === id) ?? {};
  return { id, title: title ?? organization, format: 'happier-catalog', kinds: ['plugin'], url: sourceUrl, enabled: true, addedAt: 0,
    ...(token ? { token } : {}), ...(npmRegistryProfileId ? { npmRegistryProfileId } : {}),
    origin: { kind: 'organization', organization }, removable: false };
}
export function listRegistrySourcesV1(input: Readonly<{
  record: RegistrySourcesRecordV1;
  pluginSources: readonly RegistrySourceDescriptorV1[];
  /** The distribution's built-in Community source, supplied by its host. */
  communitySource?: RegistryRemoteSourceDescriptorV1;
  /** The current Home's own index. Left out when the official source or the person's own entry already reads that address. */
  homeCommunitySource?: RegistryRemoteSourceDescriptorV1 | null;
  /** From this computer's organization policy; no person switches it off. */
  organizationCatalog?: Readonly<{ url: string; title?: string; organization: string }> | null;
}>): readonly RegistrySourceDescriptorV1[] {
  const disabled = new Set(input.record.disabledSourceIds);
  const seen = new Set<string>();
  const home = input.homeCommunitySource;
  const homeListed = home && [input.communitySource, ...input.record.sources].some(source => source?.url === home.url);
  return [...(input.organizationCatalog ? [organizationCatalogSourceV1(input.organizationCatalog, input.record)] : []),
    ...BUILT_IN_REGISTRY_SOURCES_V1, ...(input.communitySource ? [input.communitySource] : []), ...input.pluginSources,
    ...(home && !homeListed ? [home] : []),
    ...input.record.sources.map(source => ({ ...source, origin: { kind: 'user' as const }, removable: true }))]
    .filter(source => { if (seen.has(source.id)) return false; seen.add(source.id); return true; })
    // Existing plugin-only declarations also provide Agent plugin discovery.
    // This is a source projection, not a rewrite of the person's stored kinds.
    .map(source => !('packageContent' in source)
      && source.kinds.some(kind => kind === 'plugin') && !source.kinds.some(kind => kind === 'agent')
      && REGISTRY_FORMAT_KINDS_V1[source.format].includes('agent')
      ? { ...source, kinds: [...source.kinds, 'agent' as const] } : source)
    .map(source => source.origin.kind === 'user' || source.origin.kind === 'organization' ? source : { ...source, enabled: !disabled.has(source.id) });
}
export function resolveLegacyRegistrySourceRefV1(sourceId: string): string {
  return sourceId.startsWith('git:') ? sourceId.slice(4) : sourceId;
}
