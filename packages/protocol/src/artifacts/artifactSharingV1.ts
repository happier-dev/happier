import { projectPortablePresetV1, projectPortableRoleV1, type PortableStartOmissionV1 } from './portableStartArtifactsV1.js';
import type { ArtifactAccessGrantsListResponseV1, ArtifactCallerAccessV1, ArtifactReadAudienceV1 } from './artifactAccessV1.js';
import type { ArtifactPublicAudienceV1 } from './artifactActionsV1.js';
import type { ArtifactBodyV1 } from './artifactBinaryV1.js';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1, PROMPT_DOC_ARTIFACT_KIND_V2, PROMPT_BUNDLE_ARTIFACT_KIND_V2,
  WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, THEME_PROFILE_ARTIFACT_KIND_V1, APPROVAL_PROFILE_ARTIFACT_KIND_V1, getArtifactContentDeliveryPolicyV1,
  DESIGN_WORK_ARTIFACT_KIND_V1, DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_PREVIEW_ARTIFACT_KIND_V1, ASSET_PACK_ARTIFACT_KIND_V1,
  isDesignArtifactKindV1, isArtifactPublicCopyKindV1, PUBLIC_PAGE_ARTIFACT_KIND_V1, deriveArtifactKindV1,
  LAUNCH_PROFILE_ARTIFACT_KIND_V1, CREW_ARTIFACT_KIND_V1,
  RETURNED_ITEM_ARTIFACT_KIND_V1, WORKFLOW_PUBLICATION_INDEXED_KIND_V1, type ArtifactContentDeliveryPolicyV1 } from './artifactKindV1.js';
import { PROJECT_SETUP_ARTIFACT_KIND_V1, ProjectSetupContentV1Schema, ProjectSharedSetupV1Schema } from '../projects/projectSetupV1.js';
import { isArtifactHtmlHeaderV1 } from './artifactHtmlV1.js';
import type { ActionId } from '../actions/actionIds.js';
import { APPROVAL_ARTIFACT_KINDS_V1, SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1 } from '../approvals/approvalArtifactKindV1.js';
import { DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
  DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_KIND_V1,
  SOURCE_TELEMETRY_COLLECTOR_PINS_ARTIFACT_KIND_V1 } from './deploymentArtifactKindsV1.js';
import { WIDGET_SURFACE_ARTIFACT_KIND_V1, readWidgetSurfaceArtifactV1 } from '../widgets/widgetSurfaceArtifactV1.js';
import { HOME_HUB_ARTIFACT_KIND_V1 } from '../home/homeHubArtifactV1.js';
import { WIDGET_LAYOUT_FRAGMENT_ARTIFACT_KIND_V1 } from '../widgets/widgetLayoutFragmentArtifactV1.js';
import { USAGE_NOTICE_ARTIFACT_KIND_V1, ACCOUNT_NOTICE_ARTIFACT_KIND_V1, deploymentNoticeEnvironmentIndexedKindV1 } from '../activity/accountNoticeArtifactKindsV1.js';
import { WorkflowDefinitionArtifactHeaderV1ReadSchema } from '../workflows/workflowDefinitionV1.js';
import { buildRoleArtifactHeaderV1, readStoredRoleBodyV1 } from '../prompts/roles/roleArtifactV1.js';
import { readPortableCrewV1 } from './portableCrewV1.js';
import { buildCrewArtifactHeaderV1, crewArtifactSharingAdapterV1 } from '../sessions/crews/crewArtifactV1.js';
import { roleArtifactSharingAdapterV1 } from '../prompts/roles/roleArtifactSharingV1.js';
import { buildLaunchProfileArtifactHeaderV1, launchProfileArtifactSharingAdapterV1, readLaunchProfileArtifactV1 } from '../launchProfiles/launchProfileArtifactV1.js';
import { approvalProfileArtifactSharingAdapterV1, buildApprovalProfileArtifactHeaderV1, readApprovalProfileArtifactV1 } from '../actions/approvalProfileArtifactV1.js';
import { botTemplateArtifactSharingAdapterV1 } from '../bots/templates/botTemplateArtifactSharingV1.js';
import { BotTemplateArtifactHeaderV1StoredSchema, projectBotTemplateArtifactHeaderV1, readBotTemplateArtifactV1, projectPortableBotTemplateStartsAsV1 } from '../bots/templates/botTemplateV1.js';
import { pluginJsonValuesEqual } from '../plugins/contributions/jsonSchemaValues.js';
import { buildWorkBoardPreviewLayoutV1, freezeWorkBoardForStoreV1, readWorkBoardArtifactV1, WORK_BOARD_ARTIFACT_KIND_V1 } from '../boards/workBoardArtifactV1.js';
import { containsPrivateConnectedAccountSelection, getWidgetSharedInputIssuesV1 } from '../widgets/widgetSharedInputAdmissionV1.js';
import { buildWidgetDefinitionArtifactHeaderV1, readWidgetDefinitionArtifactV1, WIDGET_DEFINITION_ARTIFACT_KIND_V1 } from '../widgets/widgetDefinitionArtifactV1.js';
import { projectWidgetDefinitionForSharedPublicationV1, WidgetDefinitionV1StoredSchema } from '../widgets/widgetDefinitionV1.js';
import { PromptDocArtifactHeaderV1Schema, PromptDocBodyV1Schema } from '../prompts/library/promptDocV2.js';
import { isMemoryFactExpiredV1, MEMORY_ARCHIVE_TOPIC_TITLE_V1, MEMORY_DOC_ARTIFACT_KIND_V1, MemoryDocArtifactHeaderV1StoredSchema, MemoryDocBodyV1StoredSchema } from '../prompts/library/memoryDocV1.js';
import { readSkillBundleMarkdownV1, projectPromptBundleActionEntriesV1, PromptBundleArtifactHeaderV1Schema, PromptBundleBodyV1Schema, PromptBundleSchemaIdV1Schema,
  validatePromptBundleEntriesV1,
  validatePromptBundleBodyV1AgainstSchemaId } from '../prompts/library/promptBundleShapeV1.js';
import { splitSkillMarkdownV1 } from '../prompts/library/skills/skillLibraryItemV1.js';
import { REVIEW_ARTIFACT_KIND_V1, ReviewArtifactHeaderV1Schema, ReviewArtifactBodyV1Schema } from '../reviews/reviewArtifactV1.js';
import { isWave2CommunityArtifactKindV1, type RegistryKindV1, type Wave2CommunityArtifactKindV1 } from '../registries/registrySourcesV1.js';
import { hashRegistryCopyContentV1 } from '../registries/registryCopyLineageV1.js';
import { listSavedSecretReferenceCarrierPathsV1 } from '../account/settings/savedSecretReferenceV1.js';
import { resolveProjectDefinitionV1 } from '../workspaces/projectSetup/projectDefinitionCompositionV1.js';
import { hasResourceAccessLevelV1, type ResourceContributedAccessLevelV1 } from '../teams/resourceGrantAccessV1.js';
import { PublicPageHeaderV1Schema, type PublicPageBodyV1 } from './publicPageV1.js';
import { readRoleInlineInstructionsV1 } from '../prompts/roles/roleInstructionsV1.js';

export { readArtifactPublicNetworkPolicyV1 } from './artifactPublicNetworkPolicyV1.js';

export type ArtifactSharingResourceV1 = Readonly<{
  owner?: import('./artifactOwnerV1.js').ArtifactOwnerV1;
  canManageGrants?: boolean;
  canDelete?: boolean;
  artifactId: string;
  header: Readonly<Record<string, unknown>>;
  body?: ArtifactBodyV1 | null;
  ownerAccountId?: string | null;
  ownerDisplayName?: string | null;
  access?: ArtifactCallerAccessV1;
  /** The Teams of this person the whole item is shared with. */
  sharedTeamIds?: readonly string[];
  publicAudience?: ArtifactPublicAudienceV1;
  headerVersion?: number;
  revision?: Readonly<{ headerVersion: number; bodyVersion: number }>;
}>;

/** Admitted audience facts, not header metadata or the public-sharing availability bit. */
export async function readArtifactSharedAudienceV1(params: Readonly<{
  current: ArtifactSharingResourceV1;
  readGrants: () => Promise<ArtifactAccessGrantsListResponseV1>;
  signal?: AbortSignal;
}>): Promise<boolean> {
  params.signal?.throwIfAborted();
  if ((params.current.access && params.current.access !== 'owner') || params.current.publicAudience === 'retained') return true;
  const audience = await readAdmittedArtifactRoster(params);
  if (hasArtifactPeopleAudience(audience)) return true;
  if (params.current.publicAudience === 'none') return false;
  // Missing predecessor or unavailable exposure facts cannot prove privacy,
  // including kinds that no longer permit creating new public publications.
  throw artifactContentUnavailable();
}

/**
 * The same admitted roster also says whether anyone besides the owner can change the Artifact, or already has:
 * an edit or admin grant, a recipient's own read, or the server's sticky mark that another Account wrote its
 * content (a missing mark counts as written). View-only grants and a public link cannot write. Unprovable
 * facts still throw.
 */
export async function readArtifactAudienceFactsV1(params: Readonly<{
  current: ArtifactSharingResourceV1;
  readGrants: () => Promise<ArtifactAccessGrantsListResponseV1>;
  signal?: AbortSignal;
}>): Promise<ArtifactReadAudienceV1> {
  params.signal?.throwIfAborted();
  if (params.current.access && params.current.access !== 'owner') return projectArtifactReadAudienceV1(params.current.access);
  return projectArtifactReadAudienceV1('owner', await readAdmittedArtifactRoster(params), params.current.publicAudience);
}

type ArtifactReadRosterFactsV1 = Pick<ArtifactAccessGrantsListResponseV1, 'access' | 'writtenByOthers' | 'inheritedAudienceAccess'>
  & Readonly<{ grants: readonly Readonly<{ accessLevel: ResourceContributedAccessLevelV1 }>[] }>;

/** Batch reads and explicit roster reads use the same sharing policy. */
export function projectArtifactReadAudienceV1(access: ArtifactCallerAccessV1, roster?: ArtifactReadRosterFactsV1,
  publicAudience?: ArtifactPublicAudienceV1): ArtifactReadAudienceV1 {
  if (access !== 'owner') return { shared: true, othersCanWrite: true };
  if (!roster) throw artifactContentUnavailable();
  const othersCanWrite = artifactAudienceAllowsForeignWritesV1(roster);
  if (hasArtifactPeopleAudience(roster) || publicAudience === 'retained') return { shared: true, othersCanWrite };
  if (publicAudience === 'none') return { shared: false, othersCanWrite };
  throw artifactContentUnavailable();
}

export function artifactAudienceAllowsForeignWritesV1(audience: ArtifactReadRosterFactsV1): boolean {
  return audience.access !== 'owner' || audience.writtenByOthers !== false
    || hasResourceAccessLevelV1(audience.inheritedAudienceAccess ?? null, 'edit')
    || audience.grants.some(grant => hasResourceAccessLevelV1(grant.accessLevel, 'edit'));
}

function hasArtifactPeopleAudience(audience: ArtifactReadRosterFactsV1): boolean {
  return audience.access !== 'owner' || audience.grants.length > 0 || audience.inheritedAudienceAccess !== undefined;
}

function artifactContentUnavailable(): Error {
  return Object.assign(new Error('artifact_content_unavailable'), { code: 'content_unavailable' });
}

async function readAdmittedArtifactRoster(params: Readonly<{
  current: ArtifactSharingResourceV1;
  readGrants: () => Promise<ArtifactAccessGrantsListResponseV1>;
  signal?: AbortSignal;
}>): Promise<ArtifactAccessGrantsListResponseV1> {
  const audience = await params.readGrants();
  params.signal?.throwIfAborted();
  if (audience.artifactId !== params.current.artifactId
    || params.current.ownerAccountId !== undefined && (audience.ownerAccountId ?? null) !== params.current.ownerAccountId) {
    throw artifactContentUnavailable();
  }
  return audience;
}

/**
 * Kind policy delegates to the document owner; the host owns transport and keys.
 */
export type ArtifactSharingKindAdapterV1 = Readonly<{
  kind: string;
  canShare: (resource: ArtifactSharingResourceV1) => boolean;
}>;

/** Recipient intent and content admission only. Grants and content opening belong to the store. */
export type ArtifactUseTargetV1 = Readonly<{
  artifactId: string;
  kind: 'open' | 'prompt_doc' | 'prompt_bundle' | 'memory' | 'workflow' | 'role' | 'crew' | 'launch_profile' | 'approval_profile' | 'board' | 'widget' | 'approval' | 'bot_template' | 'review';
  canShare: boolean;
  browserListed: boolean;
  publicLinkAllowed: boolean;
}>;

/** Kind admission is shared by browser, grant and publication consumers. */
export type ArtifactKindPolicyV1 = Readonly<{
  browserListed: boolean;
  /** Addressed ordinary reads; authentication, grants and content opening stay at the store. */
  addressedReadAllowed: boolean;
  ownerDeleteAllowed: boolean;
  publicLinkAllowed: boolean;
  anonymousPublication: 'direct' | typeof WORKFLOW_PUBLICATION_INDEXED_KIND_V1 | typeof PUBLIC_PAGE_ARTIFACT_KIND_V1;
  /**
   * A signed-in link: every kind whose anonymous link is allowed, plus kinds that opt in without one.
   * The share sheet offers its row and the server admits its join from this one fact.
   */
  signedInLinkAllowed?: boolean;
  peopleSharingAllowed: boolean;
  grantInspection: 'all' | 'owner_only';
  registryKind?: RegistryKindV1;
  storePublishAllowed: boolean;
  /**
   * This content can start or steer work, so its own Actions check what it may allow. An Agent or external MCP
   * client writes it only through them; the generic document Actions refuse and name the one to use.
   * `genericWrites: 'open'` keeps those Actions for a kind whose own Action still decides whose content it is.
   */
  typedWrite?: Readonly<{ create: ActionId; update: ActionId; genericWrites?: 'open' }>;
}> & ArtifactContentDeliveryPolicyV1;

export const workflowDefinitionArtifactSharingAdapterV1 = {
  kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
  canShare: (resource: ArtifactSharingResourceV1) => {
    const parsed = WorkflowDefinitionArtifactHeaderV1ReadSchema.safeParse(resource.header);
    if (!parsed.success || parsed.data.definitionId !== resource.artifactId) return false;
    const revision = resource.revision;
    const headerVersion = revision?.headerVersion ?? resource.headerVersion;
    return (headerVersion === undefined || parsed.data.revision.headerVersion === headerVersion)
      && (revision === undefined || parsed.data.revision.bodyVersion === revision.bodyVersion);
  },
} as const satisfies ArtifactSharingKindAdapterV1;

function readBody(resource: Pick<ArtifactSharingResourceV1, 'body'>): unknown {
  return typeof resource.body === 'string' ? JSON.parse(resource.body) : null;
}

export const promptDocArtifactSharingAdapterV1 = {
  kind: PROMPT_DOC_ARTIFACT_KIND_V2,
  canShare(resource: ArtifactSharingResourceV1) {
    try {
      return PromptDocArtifactHeaderV1Schema.safeParse(resource.header).success
        && PromptDocBodyV1Schema.safeParse(readBody(resource)).success;
    } catch { return false; }
  },
} as const satisfies ArtifactSharingKindAdapterV1;

export const promptBundleArtifactSharingAdapterV1 = {
  kind: PROMPT_BUNDLE_ARTIFACT_KIND_V2,
  canShare(resource: ArtifactSharingResourceV1) {
    try {
      const schemaId = PromptBundleSchemaIdV1Schema.safeParse(resource.header.bundleSchemaId);
      const body = PromptBundleBodyV1Schema.safeParse(readBody(resource));
      return typeof resource.header.title === 'string' && resource.header.title.trim().length > 0
        && schemaId.success && body.success
        && validatePromptBundleBodyV1AgainstSchemaId({ bundleSchemaId: schemaId.data, body: body.data }).ok;
    } catch { return false; }
  },
} as const satisfies ArtifactSharingKindAdapterV1;

export const memoryDocArtifactSharingAdapterV1 = {
  kind: MEMORY_DOC_ARTIFACT_KIND_V1,
  canShare(resource: ArtifactSharingResourceV1) {
    try {
      return MemoryDocArtifactHeaderV1StoredSchema.safeParse(resource.header).success
        && MemoryDocBodyV1StoredSchema.safeParse(readBody(resource)).success;
    } catch { return false; }
  },
} as const satisfies ArtifactSharingKindAdapterV1;

function readWorkBoardForSharing(resource: Pick<ArtifactSharingResourceV1, 'artifactId' | 'header' | 'body'>) {
  try {
    return readWorkBoardArtifactV1({ artifactId: resource.artifactId, header: resource.header, body: resource.body ?? null });
  } catch { return null; }
}

export const workBoardArtifactSharingAdapterV1 = {
  kind: WORK_BOARD_ARTIFACT_KIND_V1,
  canShare(resource: ArtifactSharingResourceV1) {
    try {
      const board = readWorkBoardForSharing(resource);
      const body = readBody(resource);
      return board !== null && !storedWidgetContentHasPrivateInputs(body, 'widgets')
        && !(body && typeof body === 'object' && 'context' in body && containsPrivateConnectedAccountSelection(body.context));
    } catch { return false; }
  },
} as const satisfies ArtifactSharingKindAdapterV1;

/** Inspect original stored values before additive projection can drop a private pin. */
function storedWidgetContentHasPrivateInputs(body: unknown, list: 'widgets' | 'items'): boolean {
  if (!body || typeof body !== 'object' || !(list in body)) return false;
  const entries = (body as Record<string, unknown>)[list];
  if (!Array.isArray(entries)) return false;
  const pending: unknown[] = [...entries];
  while (pending.length) {
    const entry = pending.pop();
    if (!entry || typeof entry !== 'object') continue;
    if (list === 'items' && getWidgetSharedInputIssuesV1(entry).length > 0) return true;
    if ('instance' in entry && getWidgetSharedInputIssuesV1(entry.instance).length > 0) return true;
    // Groups are presentation only; every child still receives the same source/privacy admission.
    if (list === 'items' && 'kind' in entry && entry.kind === 'group' && 'children' in entry && Array.isArray(entry.children)) {
      for (const child of entry.children) pending.push(child);
    }
  }
  return false;
}

export const widgetSurfaceArtifactSharingAdapterV1 = {
  kind: WIDGET_SURFACE_ARTIFACT_KIND_V1,
  canShare(resource: ArtifactSharingResourceV1) {
    try {
      return readWidgetSurfaceArtifactV1({ artifactId: resource.artifactId, header: resource.header, body: resource.body ?? null }) !== null
        && !storedWidgetContentHasPrivateInputs(readBody(resource), 'items');
    } catch { return false; }
  },
} as const satisfies ArtifactSharingKindAdapterV1;

export const widgetDefinitionArtifactSharingAdapterV1 = {
  kind: WIDGET_DEFINITION_ARTIFACT_KIND_V1,
  canShare(resource: ArtifactSharingResourceV1) {
    try {
      const stored = readBody(resource);
      const parsed = WidgetDefinitionV1StoredSchema.safeParse(stored);
      return resource.header.v === 1 && parsed.success && parsed.data.id === resource.artifactId
        && getWidgetSharedInputIssuesV1({ id: parsed.data.id, definition: { kind: 'inline', definition: stored } }).length === 0;
    } catch { return false; }
  },
} as const satisfies ArtifactSharingKindAdapterV1;

const documentPolicy: Pick<ArtifactKindPolicyV1, 'browserListed' | 'addressedReadAllowed' | 'ownerDeleteAllowed'
  | 'publicLinkAllowed' | 'peopleSharingAllowed' | 'storePublishAllowed' | 'grantInspection' | 'anonymousPublication'> = {
  browserListed: true, addressedReadAllowed: true, ownerDeleteAllowed: true, publicLinkAllowed: true,
  peopleSharingAllowed: true, storePublishAllowed: false, grantInspection: 'all', anonymousPublication: PUBLIC_PAGE_ARTIFACT_KIND_V1,
};
const privatePolicy = { browserListed: false, addressedReadAllowed: false, ownerDeleteAllowed: false, publicLinkAllowed: false,
  peopleSharingAllowed: false, storePublishAllowed: false, grantInspection: 'all', anonymousPublication: 'direct' } as const;
export const reviewArtifactSharingAdapterV1 = {
  kind: REVIEW_ARTIFACT_KIND_V1,
  canShare: (resource: ArtifactSharingResourceV1) => {
    const header = ReviewArtifactHeaderV1Schema.safeParse(resource.header);
    if (!header.success || header.data.reviewId !== resource.artifactId) return false;
    try { return ReviewArtifactBodyV1Schema.safeParse(readBody(resource)).success; }
    catch { return false; }
  },
} as const satisfies ArtifactSharingKindAdapterV1;

// One table owns presentation, grant/public admission, intent and content validation.
const kindPolicies: readonly Readonly<Omit<ArtifactKindPolicyV1, keyof ArtifactContentDeliveryPolicyV1> & {
  kind: string; adapter?: ArtifactSharingKindAdapterV1; useKind: ArtifactUseTargetV1['kind']; requiresTextBody?: boolean;
}>[] = [
  ...['', 'text', 'markdown', 'html', 'document', 'file', 'binary', 'image', 'pdf', 'published.v1'].map(kind => ({
    ...documentPolicy, kind, anonymousPublication: 'direct' as const, useKind: 'open' as const,
  })),
  ...([
    { adapter: workflowDefinitionArtifactSharingAdapterV1, useKind: 'workflow' as const, anonymousPublication: WORKFLOW_PUBLICATION_INDEXED_KIND_V1,
      registryKind: 'workflow' as const, storePublishAllowed: true,
      typedWrite: { create: 'workflow.definition.create', update: 'workflow.definition.update' } as const },
    { adapter: roleArtifactSharingAdapterV1, useKind: 'role' as const,
      registryKind: 'role' as const, storePublishAllowed: true,
      typedWrite: { create: 'roles.create', update: 'roles.update' } as const },
    { adapter: promptDocArtifactSharingAdapterV1, useKind: 'prompt_doc' as const,
      registryKind: 'prompt' as const, storePublishAllowed: true,
      typedWrite: { create: 'prompt_doc.create', update: 'prompt_doc.update', genericWrites: 'open' } as const },
    { adapter: memoryDocArtifactSharingAdapterV1, useKind: 'memory' as const,
      typedWrite: { create: 'memory.remember', update: 'memory.update', genericWrites: 'open' } as const },
    { adapter: promptBundleArtifactSharingAdapterV1, useKind: 'prompt_bundle' as const,
      registryKind: 'promptBundle' as const, storePublishAllowed: true,
      typedWrite: { create: 'skills.create', update: 'prompt_bundle.update' } as const },
    { adapter: workBoardArtifactSharingAdapterV1, useKind: 'board' as const,
      registryKind: 'board' as const, storePublishAllowed: true },
    { adapter: widgetDefinitionArtifactSharingAdapterV1, useKind: 'widget' as const, anonymousPublication: 'direct' as const,
      registryKind: 'widget' as const, storePublishAllowed: true },
  ] as const).map(policy => ({ ...documentPolicy, ...policy, kind: policy.adapter.kind, requiresTextBody: true })),
  { ...documentPolicy, kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, useKind: 'launch_profile', requiresTextBody: true,
    get adapter() { return launchProfileArtifactSharingAdapterV1; },
    registryKind: 'launchProfile', storePublishAllowed: true,
    typedWrite: { create: 'launch_profiles.create', update: 'launch_profiles.save' } },
  { ...documentPolicy, kind: CREW_ARTIFACT_KIND_V1,
    get adapter() { return crewArtifactSharingAdapterV1; },
    useKind: 'crew', requiresTextBody: true, publicLinkAllowed: false, registryKind: 'crew', storePublishAllowed: true,
    typedWrite: { create: 'crews.create', update: 'crews.update' } },
  ...Object.values(APPROVAL_ARTIFACT_KINDS_V1).map(kind => ({ ...privatePolicy, kind, useKind: 'approval' as const, requiresTextBody: true })),
  // A Session's own approval rows: no share, recipient or public link (F-3).
  { ...privatePolicy, kind: SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1, useKind: 'open', requiresTextBody: true },
  { ...privatePolicy, kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
    get adapter() { return approvalProfileArtifactSharingAdapterV1; },
    peopleSharingAllowed: true, registryKind: 'approvalProfile', storePublishAllowed: true, useKind: 'approval_profile', requiresTextBody: true },
  { ...documentPolicy, kind: botTemplateArtifactSharingAdapterV1.kind, adapter: botTemplateArtifactSharingAdapterV1,
    registryKind: 'botTemplate', storePublishAllowed: true,
    useKind: 'open', requiresTextBody: true, browserListed: false, addressedReadAllowed: false, publicLinkAllowed: false, signedInLinkAllowed: true, grantInspection: 'owner_only' },
  { ...documentPolicy, kind: WIDGET_SURFACE_ARTIFACT_KIND_V1, adapter: widgetSurfaceArtifactSharingAdapterV1, useKind: 'open', requiresTextBody: false,
    browserListed: false, addressedReadAllowed: false, ownerDeleteAllowed: false, publicLinkAllowed: false },
  { ...privatePolicy, kind: THEME_PROFILE_ARTIFACT_KIND_V1, registryKind: 'theme', storePublishAllowed: true, ownerDeleteAllowed: true, useKind: 'open', requiresTextBody: true },
  { ...documentPolicy, kind: ASSET_PACK_ARTIFACT_KIND_V1, registryKind: 'asset', storePublishAllowed: true,
    publicLinkAllowed: false, useKind: 'open', requiresTextBody: false },
  { ...privatePolicy, kind: REVIEW_ARTIFACT_KIND_V1, adapter: reviewArtifactSharingAdapterV1,
    addressedReadAllowed: true, ownerDeleteAllowed: true, peopleSharingAllowed: true, useKind: 'review', requiresTextBody: true },
  { ...documentPolicy, kind: WORKFLOW_PUBLICATION_INDEXED_KIND_V1, anonymousPublication: 'direct', useKind: 'open', requiresTextBody: true,
    // Its Workflow removes it.
    browserListed: false, ownerDeleteAllowed: false, peopleSharingAllowed: false },
  { ...privatePolicy, kind: PUBLIC_PAGE_ARTIFACT_KIND_V1, addressedReadAllowed: true, publicLinkAllowed: true,
    useKind: 'open', requiresTextBody: true },
  { ...documentPolicy, kind: DESIGN_WORK_ARTIFACT_KIND_V1, publicLinkAllowed: false, signedInLinkAllowed: true,
    useKind: 'open', requiresTextBody: false },
  { ...documentPolicy, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, publicLinkAllowed: false, signedInLinkAllowed: true,
    registryKind: 'designSystem', storePublishAllowed: true, useKind: 'open', requiresTextBody: false },
  { ...documentPolicy, kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, anonymousPublication: 'direct', peopleSharingAllowed: false,
    registryKind: 'designTemplate', storePublishAllowed: true, useKind: 'open', requiresTextBody: false },
  { ...documentPolicy, kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, browserListed: false, publicLinkAllowed: false,
    useKind: 'open', requiresTextBody: false },
  { ...privatePolicy, kind: HOME_HUB_ARTIFACT_KIND_V1, useKind: 'open', requiresTextBody: false },
  { ...privatePolicy, kind: WIDGET_LAYOUT_FRAGMENT_ARTIFACT_KIND_V1, useKind: 'open', requiresTextBody: true },
  { ...privatePolicy, kind: USAGE_NOTICE_ARTIFACT_KIND_V1, useKind: 'open', requiresTextBody: true },
  { ...privatePolicy, kind: RETURNED_ITEM_ARTIFACT_KIND_V1, ownerDeleteAllowed: true, useKind: 'open', requiresTextBody: false },
  { ...privatePolicy, kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1, useKind: 'open', requiresTextBody: true },
  // Deployments stay unlisted and have no public links; Source Move shares their
  // existing content through the ordinary authenticated grant writer.
  ...[DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1]
    .map(kind => ({ ...privatePolicy, kind, peopleSharingAllowed: true, useKind: 'open' as const, requiresTextBody: true })),
  // Home admits addressed reads through the version's Environment.
  { ...privatePolicy, kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, addressedReadAllowed: true, useKind: 'open', requiresTextBody: true },
  { ...privatePolicy, kind: PROJECT_SETUP_ARTIFACT_KIND_V1, peopleSharingAllowed: true,
    registryKind: 'projectSetup', storePublishAllowed: true, useKind: 'open', requiresTextBody: true },
  { ...privatePolicy, kind: SOURCE_TELEMETRY_COLLECTOR_PINS_ARTIFACT_KIND_V1, useKind: 'open', requiresTextBody: true },
  // The Project Source owns its audience and requires the referenced defaults to stay unpublished.
  { ...documentPolicy, kind: PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_KIND_V1, publicLinkAllowed: false,
    useKind: 'open', requiresTextBody: true },
];

/**
 * Project a public copy through the matching Artifact kind's content owner.
 * The Share caller supplies the real source ID. Registry admission checks the
 * embedded identity because an immutable payload has no private Artifact address.
 */
export function freezeWave2StoreArtifactContentV1(kind: Wave2CommunityArtifactKindV1, input: Readonly<{
  artifactId?: string; header: Readonly<Record<string, unknown>>; body: string;
}>): Readonly<{ header: Readonly<Record<string, unknown>>; body: string; removed?: readonly PortableStartOmissionV1[]; losesLocalContent?: boolean }> | null {
  const policy = kindPolicies.find(row => row.kind === input.header.kind);
  if (!policy?.storePublishAllowed || policy.registryKind !== kind) return null;
  try {
    const raw: unknown = JSON.parse(input.body);
    const id = raw && typeof raw === 'object' && 'id' in raw && typeof raw.id === 'string' ? raw.id : '';
    const resource = { ...input, artifactId: input.artifactId ?? id };
    const document = (header: Readonly<Record<string, unknown>>, body: unknown) => ({ header, body: JSON.stringify(body) });
    switch (kind) {
      case 'crew': {
        const copy = readPortableCrewV1(raw);
        return copy ? document(buildCrewArtifactHeaderV1(copy.crew), copy) : null;
      }
      case 'board': {
        const board = readWorkBoardArtifactV1(resource);
        if (!board || storedWidgetContentHasPrivateInputs(raw, 'widgets')) return null;
        const frozen = freezeWorkBoardForStoreV1(board);
        return frozen ? { header: frozen.header, body: frozen.body, losesLocalContent: frozen.losesLocalContent } : null;
      }
      case 'widget': {
        const widget = readWidgetDefinitionArtifactV1(resource);
        const portable = projectWidgetDefinitionForSharedPublicationV1({
          ...widget, provenance: { source: { kind: 'authored' }, author: widget.provenance.author, createdAt: widget.provenance.createdAt },
        });
        if (getWidgetSharedInputIssuesV1({ id: widget.id, definition: { kind: 'inline', definition: portable } }).length) return null;
        return { ...document(buildWidgetDefinitionArtifactHeaderV1(portable), portable),
          losesLocalContent: !pluginJsonValuesEqual(widget.body, portable.body) };
      }
      case 'botTemplate': {
        const bot = readBotTemplateArtifactV1(resource);
        if (bot?.state !== 'released') return null;
        const projected = projectPortableBotTemplateStartsAsV1(bot.release.content.startsAs);
        const removed = [...new Set([...(bot.release.omittedSetup ?? []), ...projected.removed])];
        const portable = { ...bot, release: { ...bot.release, content: { ...bot.release.content, startsAs: projected.startsAs },
          ...(removed.length ? { omittedSetup: removed } : {}) } };
        if (listSavedSecretReferenceCarrierPathsV1(portable).length) return null;
        return { ...document(projectBotTemplateArtifactHeaderV1(portable), portable), ...(removed.length ? { removed } : {}) };
      }
      case 'prompt': {
        const { folderId: _folder, tags: _tags, favorite: _favorite, ...header } = PromptDocArtifactHeaderV1Schema.parse(input.header);
        return document(header, PromptDocBodyV1Schema.parse(raw));
      }
      case 'promptBundle': {
        const { kind: artifactKind, v, title, bundleSchemaId } = PromptBundleArtifactHeaderV1Schema.parse(input.header);
        const { entries, createdAtMs, updatedAtMs } = PromptBundleBodyV1Schema.parse(raw);
        const bundle = { v: 1 as const, entries: projectPromptBundleActionEntriesV1(entries), createdAtMs, updatedAtMs };
        return validatePromptBundleEntriesV1(bundleSchemaId, bundle, true).ok
          ? document({ kind: artifactKind, v, title, bundleSchemaId }, bundle) : null;
      }
      case 'role': {
        const source = readStoredRoleBodyV1(resource.body);
        if (!source) return null;
        const { role, removed } = projectPortableRoleV1(source);
        return { ...document(buildRoleArtifactHeaderV1(role), role), ...(removed.length ? { removed } : {}) };
      }
      case 'launchProfile': {
        const source = readLaunchProfileArtifactV1(resource);
        if (!source) return null;
        const { profile, kind: artifactKind } = source;
        const projected = 'v' in profile ? projectPortablePresetV1(profile) : { preset: profile, removed: [] };
        const removed: PortableStartOmissionV1[] = [...projected.removed];
        if (Object.keys(source.secretBindings).length) removed.push('secrets');
        const portable = { kind: artifactKind, profile: projected.preset, secretBindings: {} };
        if (listSavedSecretReferenceCarrierPathsV1(portable).length) return null;
        return { ...document(buildLaunchProfileArtifactHeaderV1(portable), portable), ...(removed.length ? { removed } : {}) };
      }
      case 'approvalProfile': {
        const profile = readApprovalProfileArtifactV1(resource);
        return profile ? document(buildApprovalProfileArtifactHeaderV1(profile), profile) : null;
      }
      case 'projectSetup': {
        const shared = ProjectSharedSetupV1Schema.safeParse(raw);
        const manifest = shared.success ? shared.data.manifest : resolveProjectDefinitionV1({
          ...ProjectSetupContentV1Schema.parse(raw), repositoryManifest: null,
        }).effectiveManifest;
        return manifest ? document({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1 }, { kind: PROJECT_SETUP_ARTIFACT_KIND_V1, manifest }) : null;
      }
    }
  } catch { return null; }
}

/** Decide from the opened source on the keyholding host, or from the indexed kind on Home. */
export function artifactAnonymousPublicCopyKindV1(sourceKind: unknown) {
  const policy = getArtifactKindPolicyV1(sourceKind);
  return policy.publicLinkAllowed && policy.anonymousPublication !== 'direct' ? policy.anonymousPublication : undefined;
}

/** Shared admission for issuing a bearer and delivering its anonymous content or comments. */
export function admitArtifactAnonymousPublicationV1(
  indexed: Readonly<{ kindHint: string | null; classified: boolean }>,
  openedHeader?: unknown,
): Readonly<{ kind: string | null; requiresSource: boolean }> | null {
  if (openedHeader === undefined && !indexed.classified) return null;
  const header = openedHeader && typeof openedHeader === 'object' && !Array.isArray(openedHeader) ? openedHeader as Readonly<Record<string, unknown>> : undefined;
  if (openedHeader !== undefined && !header) return null;
  const kind = header ? deriveArtifactKindV1(header).kindHint : indexed.kindHint;
  if (header) {
    if (indexed.classified && kind !== indexed.kindHint) return null;
    if (!indexed.classified && (isArtifactPublicCopyKindV1(kind) || isDesignArtifactKindV1(kind))) return null;
    if (kind === PUBLIC_PAGE_ARTIFACT_KIND_V1 && !PublicPageHeaderV1Schema.safeParse(header).success) return null;
  }
  const policy = getArtifactKindPolicyV1(kind);
  return policy.publicLinkAllowed && policy.anonymousPublication === 'direct'
    ? { kind, requiresSource: isArtifactPublicCopyKindV1(kind) } : null;
}

/** Select only the fields intended for a visitor. The opened source never travels with its page. */
export function projectArtifactPublicPageV1(resource: Pick<ArtifactSharingResourceV1, 'artifactId' | 'header' | 'body'>,
  sharedAtMs: number): PublicPageBodyV1 | null {
  if (artifactAnonymousPublicCopyKindV1(resource.header.kind) !== PUBLIC_PAGE_ARTIFACT_KIND_V1) return null;
  const { header, body } = resource;
  const page = (of: PublicPageBodyV1['of'], title: string, sections: PublicPageBodyV1['sections'] = [],
    description?: string): PublicPageBodyV1 => ({
    v: 1, of, title, ...(description === undefined ? {} : { description }), sharedAtMs, sections,
  });
  const text = (markdown: string): PublicPageBodyV1['sections'] => [{ kind: 'text', markdown }];
  try {
    switch (header.kind) {
      case WORK_BOARD_ARTIFACT_KIND_V1: {
        const board = readWorkBoardForSharing(resource);
        if (!board) return null;
        const boxes = buildWorkBoardPreviewLayoutV1(board).widgets.map(({ title, size, position }) => ({
          title, size, ...(position ? { position } : {}),
        }));
        return page('board', board.name, [{ kind: 'layout', boxes }]);
      }
      case roleArtifactSharingAdapterV1.kind: {
        const role = readStoredRoleBodyV1(body);
        return role ? page('role', role.name, text(readRoleInlineInstructionsV1(role.instructions))) : null;
      }
      case LAUNCH_PROFILE_ARTIFACT_KIND_V1: {
        const source = readLaunchProfileArtifactV1({ ...resource, body: body ?? null });
        return source ? page('launch_profile', source.profile.name, [], source.profile.description) : null;
      }
      case PROMPT_BUNDLE_ARTIFACT_KIND_V2: {
        const bundle = PromptBundleArtifactHeaderV1Schema.parse(header);
        const { entries } = PromptBundleBodyV1Schema.parse(readBody(resource));
        const markdown = readSkillBundleMarkdownV1(entries);
        const names = entries.filter(entry => entry.path !== 'SKILL.md').map(entry => entry.path);
        return page('prompt_bundle', bundle.title, [...(markdown === null ? [] : text(splitSkillMarkdownV1(markdown).body)), { kind: 'names', names }]);
      }
      case PROMPT_DOC_ARTIFACT_KIND_V2: {
        const { title } = PromptDocArtifactHeaderV1Schema.parse(header);
        return page('prompt', title, text(PromptDocBodyV1Schema.parse(readBody(resource)).markdown));
      }
      case MEMORY_DOC_ARTIFACT_KIND_V1: {
        const { title } = MemoryDocArtifactHeaderV1StoredSchema.parse(header);
        const { topics } = MemoryDocBodyV1StoredSchema.parse(readBody(resource));
        return page('memory', title, topics.filter(topic => topic.title !== MEMORY_ARCHIVE_TOPIC_TITLE_V1).map(topic => ({
          kind: 'facts', title: topic.title, rows: [
            { label: 'summary', value: topic.summary },
            ...topic.facts.filter(fact => !isMemoryFactExpiredV1(fact, sharedAtMs))
              .map(fact => ({ label: 'fact' as const, value: fact.text })),
          ],
        })));
      }
      default: {
        const mime = typeof header.mime === 'string' ? header.mime.split(';', 1)[0]?.trim().toLowerCase() : undefined;
        const sections = typeof body === 'string' && mime && /^text\/[^/\s]+$/.test(mime) ? text(body) : [];
        return page('other', typeof header.title === 'string' ? header.title : '',
          sections, typeof header.description === 'string' ? header.description : undefined);
      }
    }
  } catch { return null; }
}

/** Hash the kind owner's portable content after recipient identity has been materialized. */
export function hashWave2StoreCopyContentV1(kind: Wave2CommunityArtifactKindV1,
  input: Parameters<typeof freezeWave2StoreArtifactContentV1>[1]): string | null {
  const content = freezeWave2StoreArtifactContentV1(kind, input);
  return content ? hashRegistryCopyContentV1({ header: content.header, body: content.body }) : null;
}

/** Choices omitted from the portable copy still count as local edits when replacement would overwrite them. */
export function isUnchangedWave2StoreCopyContentV1(
  content: ReturnType<typeof freezeWave2StoreArtifactContentV1>, baseContentHash: string,
): boolean {
  return content !== null && !content.losesLocalContent && !content.removed?.length
    && hashRegistryCopyContentV1({ header: content.header, body: content.body }) === baseContentHash;
}

/** Coverage checks use the declared rows without granting the ordinary fallback. */
export function hasExplicitArtifactKindPolicyV1(kind: string): boolean {
  return kindPolicies.some(policy => policy.kind === kind);
}

/** Indexed browser selection is the complement of this policy, including unknown kinds. */
export const ARTIFACT_BROWSER_NON_LISTED_KINDS_V1: readonly string[] = Object.freeze(
  kindPolicies.filter(policy => !policy.browserListed).map(policy => policy.kind),
);

export const ARTIFACT_PEOPLE_SHARING_DISALLOWED_KINDS_V1: readonly string[] = Object.freeze(
  kindPolicies.filter(policy => !policy.peopleSharingAllowed).map(policy => policy.kind),
);

/** Documents whose earlier Store copy is updated in place. A Crew opens as a draft and a Bot template updates its Bot. */
export const STORE_COPY_UPDATE_ARTIFACT_KINDS_V1: readonly string[] = Object.freeze(kindPolicies
  .filter(({ registryKind }) => registryKind && registryKind !== 'crew' && registryKind !== 'botTemplate' && isWave2CommunityArtifactKindV1(registryKind))
  .map(policy => policy.kind));

export function storePublishArtifactKindsForRegistryKindV1(kind: unknown): readonly string[] {
  return kindPolicies.filter(policy => policy.storePublishAllowed && policy.registryKind === kind).map(policy => policy.kind);
}

export function isStorePublishAllowedRegistryKindV1(kind: unknown): boolean {
  return kindPolicies.some(policy => policy.storePublishAllowed && policy.registryKind === kind);
}

/** Unknown and untyped ordinary documents retain generic document behavior. */
export function getArtifactKindPolicyV1(kind: unknown, audience: 'anonymous' | 'signed_in' = 'anonymous'): ArtifactKindPolicyV1
  & Readonly<{ signedInLinkAllowed: boolean }> {
  const base = typeof kind === 'string' && deploymentNoticeEnvironmentIndexedKindV1(kind) !== null
    ? ACCOUNT_NOTICE_ARTIFACT_KIND_V1 : kind;
  const policy = kindPolicies.find(policy => policy.kind === (base ?? '')) ?? documentPolicy;
  // A signed-in link doesn't depend on peopleSharingAllowed: it never adds anyone by name. It admits whoever
  // the owner sends the link to, at Can read, and the owner can still remove each of them.
  const signedInLinkAllowed = (base !== PUBLIC_PAGE_ARTIFACT_KIND_V1 && policy.publicLinkAllowed) || ('signedInLinkAllowed' in policy && policy.signedInLinkAllowed === true);
  return { ...policy, ...getArtifactContentDeliveryPolicyV1(kind), signedInLinkAllowed,
    ...(audience === 'signed_in' ? { publicLinkAllowed: signedInLinkAllowed } : {}) };
}

/** Public-link-eligible kinds open guest comments by default. */
export function defaultArtifactPublicShareCommentModeV1(kind: unknown): 'open' | 'off' {
  return getArtifactKindPolicyV1(kind).publicLinkAllowed ? 'open' : 'off';
}

/** Addressed document readers consume the same rule after the resource owner admits access. */
export function isAddressedArtifactReadAllowedV1(artifact: Readonly<{
  header: Readonly<{ kind?: unknown }>; body?: unknown; access?: string;
}>): boolean {
  if (getArtifactKindPolicyV1(artifact.header.kind).addressedReadAllowed) return true;
  if (artifact.header.kind !== PROJECT_SETUP_ARTIFACT_KIND_V1 || typeof artifact.body !== 'string') return false;
  let content: unknown;
  try { content = JSON.parse(artifact.body); }
  catch { return false; }
  return ProjectSharedSetupV1Schema.safeParse(content).success
    || (artifact.access === 'owner' && ProjectSetupContentV1Schema.safeParse(content).success);
}

/** The server combines kind policy with admitted access before collecting audience details. */
export function getArtifactGrantInspectionPolicyV1(kind: unknown): ArtifactKindPolicyV1['grantInspection'] {
  return getArtifactKindPolicyV1(kind).grantInspection;
}

/** The current specialized kind owners all require a JSON text document, never a blob reference. */
export function artifactKindRequiresTextBodyV1(kind: unknown): boolean {
  return kindPolicies.find(policy => policy.kind === kind)?.requiresTextBody ?? false;
}

/**
 * Whether people edit and comment on this kind's body as text. A kind whose policy says it needs no
 * text body (a dashboard layout, the Home hub) is changed only through its own owner; unknown and
 * untyped documents stay text documents.
 */
export function artifactKindIsTextDocumentV1(kind: unknown): boolean {
  return kindPolicies.find(policy => policy.kind === kind)?.requiresTextBody !== false;
}

/** Collaboration edits ordinary prose only; structured content retains its existing kind-owned writer. */
export function artifactSupportsProseCollaborationV1(resource: Pick<ArtifactSharingResourceV1, 'header' | 'body'>): boolean {
  const policy = kindPolicies.find(policy => policy.kind === resource.header.kind);
  return !isDesignArtifactKindV1(resource.header.kind) && (policy?.browserListed ?? true) && (policy?.useKind ?? 'open') === 'open'
    && !isArtifactHtmlHeaderV1(resource.header) && typeof resource.body === 'string';
}

/** These kind-owned readers need the Artifact owner's shared-audience fact. */
export function artifactKindRequiresSharedAudienceV1(kind: unknown): boolean {
  const adapter = kindPolicies.find(policy => policy.kind === kind)?.adapter;
  return adapter === workBoardArtifactSharingAdapterV1 || adapter === widgetSurfaceArtifactSharingAdapterV1
    || adapter === widgetDefinitionArtifactSharingAdapterV1 || adapter === botTemplateArtifactSharingAdapterV1;
}

export function getArtifactUseTargetV1(resource: ArtifactSharingResourceV1, audience: 'anonymous' | 'signed_in' = 'anonymous'): ArtifactUseTargetV1 {
  const policy = kindPolicies.find(policy => policy.kind === resource.header.kind);
  const admission = getArtifactKindPolicyV1(resource.header.kind, audience);
  const validContent = policy?.adapter ? policy.adapter.canShare(resource) : true;
  const anonymousBoardLayout = !validContent && audience === 'anonymous' && policy?.adapter === workBoardArtifactSharingAdapterV1
    && readWorkBoardForSharing(resource) !== null;
  const templateHeader = policy?.adapter === botTemplateArtifactSharingAdapterV1
    ? BotTemplateArtifactHeaderV1StoredSchema.safeParse(resource.header) : null;
  const useKind = templateHeader?.success && templateHeader.data.state === 'released' ? 'bot_template' : policy?.useKind ?? 'open';
  // The authenticated ordinary reader excludes plugin-owned storage. Untyped/predecessor and
  // unknown ordinary documents use the generic viewer; this does not confer grant authority.
  return { artifactId: resource.artifactId, kind: useKind,
    browserListed: admission.browserListed, publicLinkAllowed: admission.publicLinkAllowed && (validContent || anonymousBoardLayout),
    canShare: admission.peopleSharingAllowed && validContent };
}

/** Only already-authorized, opened headers enter this projection; no foreign scan. */
export function filterArtifactSharingResourcesByKindV1<T extends ArtifactSharingResourceV1>(
  resources: readonly T[], adapter: ArtifactSharingKindAdapterV1,
): T[] {
  return resources.filter((resource) => resource.header.kind === adapter.kind && adapter.canShare(resource));
}
