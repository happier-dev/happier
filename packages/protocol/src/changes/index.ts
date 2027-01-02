import { exactAnswerPart, answerReader } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
export { buildChangesReadRequest, CHANGES_AFTER_CURSOR_HTTP_HEADER } from './readRequest.js';
export { changeRowsAlreadyHeld } from './heldRevisions.js';
import { z } from '../zodRuntimePolicy.js';

import { SessionIdSchema } from '../sessions/idsV1.js';
import { SessionRetainedTranscriptRevisionTargetV1Schema } from '../sessions/board/changeHint.js';
import { formatSharedSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { PluginDomainChangeEntrySchema } from './pluginDomain.js';
import { asProtocolZod } from "../plugins/actions/internalProtocolZodAdapter.js";
import { ProviderAccountUsageRecordIdSchema } from '../connect/providerAccountUsagePrimitives.js';
import { ConnectedAccountServiceIdentityV1Schema } from '../connect/qualifiedConnectedAccountPersistence.js';
import type { QualifiedConnectedAccountServiceRef } from '../connect/qualifiedConnectedAccountsV4.js';
import { buildQualifiedPluginContributionKey } from '../plugins/contributionKey.js';
import { decodeArtifactKindV1 } from '../artifacts/artifactKindV1.js';

/** Complete content-free type routing; any unclassified member keeps recovery coarse. */
export function readArtifactKindsV1(value: unknown): readonly string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const kinds = new Set<string>();
  for (const candidate of value) {
    const kind = decodeArtifactKindV1(candidate);
    if (typeof candidate !== 'string' || !kind.classified) return null;
    kinds.add(candidate);
  }
  return [...kinds];
}

export function readArtifactKindsChangeHintV1(hint: unknown): readonly string[] | null {
  return hint !== null && typeof hint === 'object' && !Array.isArray(hint) && 'artifactKinds' in hint
    ? readArtifactKindsV1(hint.artifactKinds) : null;
}

/** Run-local impact of the latest write. The coalescing writer supplies the replaced cursor. */
const workflowRunChangeHintV1Schema = lazyZodSchema(() => z.object({
  summary: z.nullable(z.object({
    sourceArtifactId: z.nullable(z.string().check(z.minLength(1))),
    automationId: z.nullable(z.string().check(z.minLength(1))),
    triggerId: z.optional(z.string().check(z.minLength(1))),
  })),
  attentionChanged: z.boolean(),
  originDeliveryAckOnly: z.optional(z.literal(true)),
  previousCursor: z.nullable(z.int().check(z.minimum(0))),
}));

export type WorkflowRunChangeHintV1 = z.infer<typeof workflowRunChangeHintV1Schema>;

export function readWorkflowRunChangeHintV1(hint: unknown): WorkflowRunChangeHintV1 | null {
  if (hint === null || typeof hint !== 'object' || !('workflowRun' in hint)) return null;
  const result = workflowRunChangeHintV1Schema.safeParse(hint.workflowRun);
  return result.success ? result.data : null;
}

/** Exact content-free hints exclude unrelated kinds; coarse/unknown hints retain recovery. */
export function artifactKindsMayIncludeKindV1(value: unknown, selectedKinds: readonly string[]): boolean {
  const kinds = readArtifactKindsV1(value);
  return kinds === null || kinds.some(encoded => {
    const { kindHint } = decodeArtifactKindV1(encoded);
    return kindHint === null || selectedKinds.includes(kindHint);
  });
}

export {
  PluginDomainAvailabilityChangeHintSchema,
  PluginDomainChangeEntrySchema,
  PluginDomainChangeHintSchema,
  PluginDomainDataCollectionChangeHintSchema,
  PluginDomainDataKvChangeHintSchema,
  PluginDomainSettingsChangeHintSchema,
  PluginDomainWebhookChangeHintSchema,
  buildPluginDomainAccountChangeEntityId,
  safeParsePluginDomainChangeEntry,
  type PluginDomainAvailabilityChangeHint,
  type PluginDomainChangeEntry,
  type PluginDomainChangeHint,
  type PluginDomainDataCollectionChangeHint,
  type PluginDomainDataKvChangeHint,
  type PluginDomainSettingsChangeHint,
  type PluginDomainWebhookChangeHint,
} from './pluginDomain.js';

/** Recipient/access-specific Machine projection invalidation on the existing AccountChange feed. */
export const MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1 = 'machineRecipientAccess' as const;

export const ChangeKindSchema = lazyZodSchema(() => z.enum([
  'account',
  'automation',
  'artifact',
  'discussion',
  'feed',
  'friends',
  'friend_request',
  'friend_accepted',
  'kv',
  'machine',
  MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1,
  'machinePool',
  'pet',
  'pluginDomain',
  'savedSecretResource',
  'session',
  'share',
]));

export type ChangeKind = z.infer<typeof ChangeKindSchema>;

export const AUTOMATION_SOURCE_STATUS_CHANGE_ENTITY_ID = 'automation-source-status';
export const AUTOMATION_SETTINGS_CHANGE_ENTITY_ID = 'automation-settings';

const MACHINE_AUTOMATION_ASSIGNMENT_RESIDENCY_PREFIX_V1 = 'automation-assignment-residency:';

/** A Machine's installed worker needs only a content-free residency invalidation. */
export function buildMachineAutomationAssignmentResidencyChangeEntityIdV1(machineId: string): string {
  return `${MACHINE_AUTOMATION_ASSIGNMENT_RESIDENCY_PREFIX_V1}${machineId}`;
}

export function isMachineAutomationAssignmentResidencyChangeEntityIdV1(entityId: string): boolean {
  return entityId.startsWith(MACHINE_AUTOMATION_ASSIGNMENT_RESIDENCY_PREFIX_V1);
}
const AUTOMATION_RUN_SUMMARY_CHANGE_PREFIX_V1 = 'automation-run-summary:';

/** Both the legacy per-Automation key and the current per-Run key identify a wake projection. */
export function readAutomationRunSummaryAutomationIdV1(entityId: string): string | null {
  if (!entityId.startsWith(AUTOMATION_RUN_SUMMARY_CHANGE_PREFIX_V1)) return null;
  const [automationId, runId, extra] = entityId.slice(AUTOMATION_RUN_SUMMARY_CHANGE_PREFIX_V1.length).split(':');
  return automationId && runId !== '' && extra === undefined ? automationId : null;
}

export function buildAutomationRunSummaryChangeEntityIdV1(automationId: string, runId?: string): string {
  const legacyKey = AUTOMATION_RUN_SUMMARY_CHANGE_PREFIX_V1 + automationId;
  return runId === undefined ? legacyKey : `${legacyKey}:${runId}`;
}

const AUTOMATION_TRIGGER_DISPOSITION_CHANGE_PREFIX_V1 = 'automation-trigger:';

export function buildAutomationTriggerDispositionChangeEntityIdV1(triggerId: string): string {
  return AUTOMATION_TRIGGER_DISPOSITION_CHANGE_PREFIX_V1 + triggerId;
}

export function isAutomationTriggerDispositionChangeEntityIdV1(entityId: string): boolean {
  return entityId.startsWith(AUTOMATION_TRIGGER_DISPOSITION_CHANGE_PREFIX_V1);
}

/** History wakes occupy coalescing keys separate from definition edits. */
export function isAutomationDefinitionChangeV1(change: Readonly<{ kind: string; entityId: string }>): boolean {
  return change.kind === 'automation'
    && change.entityId !== AUTOMATION_SOURCE_STATUS_CHANGE_ENTITY_ID
    && !change.entityId.startsWith(AUTOMATION_RUN_SUMMARY_CHANGE_PREFIX_V1)
    && !isAutomationTriggerDispositionChangeEntityIdV1(change.entityId);
}

type AccountChangeHintRow = Readonly<{ kind: string; entityId: string; hint?: unknown }>;

const deploymentSavedCheckChangeHintV1Schema = lazyZodSchema(() => z.strictObject({
  deploymentSavedCheckEnvironmentId: z.nullable(z.string().check(z.minLength(1))),
}));

/** Automation definitions belong to one immutable Deployment Environment, or none. */
export function readDeploymentSavedCheckChangeTargetsV1(changes: readonly AccountChangeHintRow[]): string[] | undefined {
  if (changes.length === 0 || !changes.every(change => change.kind === 'automation')) return undefined;
  const environments = new Set<string>();
  for (const change of changes) {
    if (!isAutomationDefinitionChangeV1(change)) continue;
    const hint = deploymentSavedCheckChangeHintV1Schema.safeParse(change.hint);
    if (!hint.success) return undefined;
    if (hint.data.deploymentSavedCheckEnvironmentId !== null) environments.add(hint.data.deploymentSavedCheckEnvironmentId);
  }
  return [...environments];
}

/** Only an exact settings-version fact can exclude Account currentness/access changes. */
export function readAccountSettingsVersionChangeV1(
  change: Readonly<{ kind: string; entityId: string; hint?: unknown }>,
): number | null {
  if (change.kind !== 'account' || change.entityId !== 'self') return null;
  const hint = change.hint;
  if (hint === null || typeof hint !== 'object' || Array.isArray(hint)
    || Object.keys(hint).length !== 1 || !('settingsVersion' in hint)) return null;
  const version = hint.settingsVersion;
  return typeof version === 'number' && Number.isSafeInteger(version) && version >= 0 ? version : null;
}

export function isMachineProjectionChangeKindV1(kind: string): kind is 'machine' | typeof MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1 {
  return kind === 'machine' || kind === MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1;
}

export const PUBLIC_PROFILE_ACCOUNT_CHANGE_ENTITY_ID_V1 = 'public-profile' as const;

/** AccountChange entity identities for reconstructible Home administration projections. */
export const HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1 = 'home-governance' as const;

const homeGovernanceFacetV1Schema = lazyZodSchema(() => z.enum([
  'policy', 'roster', 'profile', 'identityProviders', 'settings', 'managedGitHubApp', 'communityIndex', 'compute',
]));
export type HomeGovernanceChangeFacetV1 = z.infer<typeof homeGovernanceFacetV1Schema>;

const homeGovernanceChangeHintV1Schema = lazyZodSchema(() => z.strictObject({
  homeGovernance: z.strictObject({
    v: z.literal(1),
    facet: homeGovernanceFacetV1Schema,
    sessionVisibilityChangedAtCursor: z.nullable(z.int().check(z.minimum(0))),
  }),
}));

export function buildHomeGovernanceChangeHintV1(facet: HomeGovernanceChangeFacetV1) {
  // The AccountChange publisher fills in the cursor under the Account writer fence.
  return { homeGovernance: { v: 1, facet, sessionVisibilityChangedAtCursor: null } } as const;
}

export function readHomeGovernanceChangeHintV1(hint: unknown) {
  const result = homeGovernanceChangeHintV1Schema.safeParse(hint);
  return result.success ? result.data.homeGovernance : null;
}

export function homeGovernanceFacetAffectsSessionVisibilityV1(facet: HomeGovernanceChangeFacetV1): boolean {
  // A lifecycle or role change of the affected Account arrives on its own self row.
  return facet === 'policy';
}

export function homeGovernanceChangeAffectsSessionVisibilityV1(
  change: Readonly<{ hint?: unknown; cursor: number }>,
  afterCursor?: number,
): boolean {
  const hint = readHomeGovernanceChangeHintV1(change.hint);
  if (!hint || homeGovernanceFacetAffectsSessionVisibilityV1(hint.facet)) return true;
  return hint.sessionVisibilityChangedAtCursor !== null
    && (afterCursor === undefined || hint.sessionVisibilityChangedAtCursor > afterCursor
      || hint.sessionVisibilityChangedAtCursor > change.cursor);
}
export const TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 = 'teams' as const;

const teamChangeHintV1Schema = lazyZodSchema(() => z.strictObject({
  teamId: z.string().check(z.minLength(1)),
  previousCursor: z.nullable(z.number().check(z.int(), z.minimum(0))),
}));

export function readTeamChangeHintV1(hint: unknown): z.infer<typeof teamChangeHintV1Schema> | null {
  const parsed = teamChangeHintV1Schema.safeParse(hint);
  return parsed.success ? parsed.data : null;
}

/** An unseen predecessor can cover another Team even if paging has advanced past its cursor. */
export function readTeamChangeTargetsV1(
  changes: readonly AccountChangeHintRow[],
  coveredPreviousTeamChange: (cursor: number) => boolean,
): string[] | undefined {
  const teamIds = new Set<string>();
  for (const change of changes) {
    if (isAccountCurrentnessChangeV1(change)) return undefined;
    if (change.kind !== 'account' || change.entityId !== TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1) continue;
    const hint = readTeamChangeHintV1(change.hint);
    if (!hint || (hint.previousCursor !== null && !coveredPreviousTeamChange(hint.previousCursor))) return undefined;
    teamIds.add(hint.teamId);
  }
  return teamIds.size > 0 ? [...teamIds] : undefined;
}
/** Delivered/withdrawn credential material changes no Team or source authority.
 * A separate coalescing row preserves any pending Team-authority invalidation. */
export const TEAM_CREDENTIAL_MATERIAL_ACCOUNT_CHANGE_ENTITY_ID_V1 = 'team-credential-material' as const;

const TEAM_CREDENTIAL_MEMBERSHIP_CHANGE_PREFIX_V1 = 'team-credential-membership:';

/** Each Team coalesces independently while an installed custodian is away. */
export function teamCredentialMembershipChangeEntityIdV1(teamId: string): string {
  return TEAM_CREDENTIAL_MEMBERSHIP_CHANGE_PREFIX_V1 + teamId;
}

export function readTeamCredentialMembershipChangeV1(change: Pick<ChangeEntry, 'kind' | 'entityId'>): string | null {
  return change.kind === 'account' && change.entityId.startsWith(TEAM_CREDENTIAL_MEMBERSHIP_CHANGE_PREFIX_V1)
    ? change.entityId.slice(TEAM_CREDENTIAL_MEMBERSHIP_CHANGE_PREFIX_V1.length) || null
    : null;
}
/**
 * Linked identity lifetime (link, unlink, relink, eligibility or provider projection) changes
 * which authentication methods an Account can satisfy, including restricted Team admission.
 * A separate coalescing row keeps this fact cursor-relative: a later or same-transaction
 * `self` profile/settings/security write cannot replace it.
 */
export const ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1 = 'linked-identities' as const;

/** Recorded sign-in creation and revocation update the Account's device list. */
export const ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1 = 'sign-ins' as const;

/** A key was added, changed, stopped or revoked: its owner's key list is out of date. */
export const ACCOUNT_API_TOKENS_ACCOUNT_CHANGE_ENTITY_ID_V1 = 'api-tokens' as const;

/** Completion advances the Account cursor without changing its encryption identity or Settings document. */
export const ACCOUNT_SCOPED_RESEAL_ACCOUNT_CHANGE_ENTITY_ID_V1 = 'account-scoped-reseal' as const;

export function buildAccountIdentitiesChangeV1() {
  return { kind: 'account', entityId: ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1, hint: { linkedProviders: true } } as const;
}

/** Also reads content-free wakes and the coarse `self` flag from retained rows and 0.2 servers. */
export function readAccountIdentitiesChangeV1(change: Readonly<{ kind: string; entityId: string; hint?: unknown }>): boolean {
  if (change.kind !== 'account') return false;
  if (change.entityId === ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1) return true;
  const hint = change.hint;
  return change.entityId === 'self' && hint !== null && typeof hint === 'object' && !Array.isArray(hint)
    && 'linkedProviders' in hint && hint.linkedProviders === true;
}

/**
 * Content-free wake/feed-id form of Account currentness, for readers that ignore hints:
 * a `self` id or the linked-identities id can change Team/Home qualification.
 */
export function isAccountCurrentnessEntityIdV1(entityId: string): boolean {
  return entityId === 'self' || entityId === ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1;
}

/**
 * Account/credential currentness consumed by Team admission and shared-material readers: every
 * linked-identity change and every `self` change except an exact settings-version fact.
 */
export function isAccountCurrentnessChangeV1(change: Readonly<{ kind: string; entityId: string; hint?: unknown }>): boolean {
  if (change.kind !== 'account') return false;
  if (change.entityId === ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1) return true;
  return change.entityId === 'self' && readAccountSettingsVersionChangeV1(change) === null;
}
/** Coalesce service and shared-source facts independently so neither can replace the other. */
const CONNECTED_SERVICE_ACCOUNT_CHANGE_PREFIX_V1 = 'connected-service:';
const CONNECTED_SERVICE_SHARED_SOURCE_CHANGE_PREFIX_V1 = 'connected-service-source:';
const CONNECTED_SERVICES_ACCOUNT_CHANGE_ENTITY_ID_V1 = 'connected-services';
const CONNECTED_SERVICES_SHARED_SOURCE_CHANGE_ENTITY_ID_V1 = 'connected-services-source';
export const ConnectedServicesAccountChangeV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    kind: z.literal('account'),
    entityId: z.enum([CONNECTED_SERVICES_ACCOUNT_CHANGE_ENTITY_ID_V1, CONNECTED_SERVICES_SHARED_SOURCE_CHANGE_ENTITY_ID_V1]),
    hint: z.strictObject({ connectedServices: z.literal(true) }),
  }),
  z.strictObject({
    kind: z.literal('account'),
    entityId: z.string(),
    hint: z.strictObject({
      connectedServices: z.literal(true),
      connectedServiceRef: asProtocolZod(ConnectedAccountServiceIdentityV1Schema),
    }),
  }).check(z.refine(change => {
    const key = buildQualifiedPluginContributionKey(change.hint.connectedServiceRef);
    return change.entityId === `${CONNECTED_SERVICE_ACCOUNT_CHANGE_PREFIX_V1}${key}`
      || change.entityId === `${CONNECTED_SERVICE_SHARED_SOURCE_CHANGE_PREFIX_V1}${key}`;
  })),
]));

export function buildConnectedServicesAccountChangeV1(
  service?: QualifiedConnectedAccountServiceRef,
  options?: Readonly<{ sharedSource?: boolean }>,
) {
  if (service) {
    const prefix = options?.sharedSource ? CONNECTED_SERVICE_SHARED_SOURCE_CHANGE_PREFIX_V1 : CONNECTED_SERVICE_ACCOUNT_CHANGE_PREFIX_V1;
    return ConnectedServicesAccountChangeV1Schema.parse({
      kind: 'account', entityId: `${prefix}${buildQualifiedPluginContributionKey(service)}`,
      hint: { connectedServices: true, connectedServiceRef: service },
    });
  }
  return ConnectedServicesAccountChangeV1Schema.parse({ kind: 'account',
    entityId: options?.sharedSource ? CONNECTED_SERVICES_SHARED_SOURCE_CHANGE_ENTITY_ID_V1 : CONNECTED_SERVICES_ACCOUNT_CHANGE_ENTITY_ID_V1,
    hint: { connectedServices: true },
  });
}

export type ConnectedServicesAccountChangeScopeV1 = (
  | Readonly<{ scope: 'service'; ref: QualifiedConnectedAccountServiceRef }>
  | Readonly<{ scope: 'all' }>
) & Readonly<{ sharedSource?: true }>;

/** Also reads content-free wake identities; a supplied durable hint must agree with its entity. */
export function readConnectedServicesAccountChangeV1(
  change: Readonly<{ kind: string; entityId: string; hint?: unknown }>,
): ConnectedServicesAccountChangeScopeV1 | null {
  if (change.kind !== 'account') return null;
  // Retained rows and 0.2 servers publish the coarse self flag. Never narrow it from extra fields.
  if (change.entityId === 'self') {
    const hint = change.hint;
    return hint !== null && typeof hint === 'object' && !Array.isArray(hint)
      && 'connectedServices' in hint && hint.connectedServices === true ? { scope: 'all' } : null;
  }
  const sharedSource = change.entityId === CONNECTED_SERVICES_SHARED_SOURCE_CHANGE_ENTITY_ID_V1
    || change.entityId.startsWith(CONNECTED_SERVICE_SHARED_SOURCE_CHANGE_PREFIX_V1);
  const all = change.entityId === CONNECTED_SERVICES_ACCOUNT_CHANGE_ENTITY_ID_V1
    || change.entityId === CONNECTED_SERVICES_SHARED_SOURCE_CHANGE_ENTITY_ID_V1;
  const prefix = sharedSource ? CONNECTED_SERVICE_SHARED_SOURCE_CHANGE_PREFIX_V1 : CONNECTED_SERVICE_ACCOUNT_CHANGE_PREFIX_V1;
  if (!all && !change.entityId.startsWith(prefix)) return null;
  const sourceFact = sharedSource ? { sharedSource: true as const } : {};
  if (change.hint === undefined) {
    if (all) return { scope: 'all', ...sourceFact };
    const key = change.entityId.slice(prefix.length);
    const separator = key.indexOf('/');
    const ref = ConnectedAccountServiceIdentityV1Schema.safeParse({ pluginId: key.slice(0, separator), localId: key.slice(separator + 1) });
    return separator > 0 && ref.success ? { scope: 'service', ref: ref.data, ...sourceFact } : null;
  }
  const parsed = ConnectedServicesAccountChangeV1Schema.safeParse({ kind: change.kind, entityId: change.entityId, hint: change.hint });
  if (!parsed.success) return null;
  return 'connectedServiceRef' in parsed.data.hint
    ? { scope: 'service', ref: parsed.data.hint.connectedServiceRef, ...sourceFact } : { scope: 'all', ...sourceFact };
}

/** A content-free wake shared by committed Account Usage writes and Changes consumers. */
export const USAGE_ACCOUNTING_ACCOUNT_CHANGE_ENTITY_ID_V1 = 'usage-accounting';

/** Rest proportional to completed work before repeating live Usage accounting work. */
export const USAGE_WORK_REST_MULTIPLIER = 10;

export { PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from './providerAccountUsage.js';
/** Advisory refresh routing on the existing Account feed; never credential authority. */
const PROVIDER_ACCOUNT_USAGE_REFRESH_PREFIX = 'provider-account-usage-refresh:';
export const ProviderAccountUsageRefreshChangeV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('account'),
  entityId: z.string(),
  hint: z.strictObject({ providerAccountUsageRefresh: z.literal(true), recordId: ProviderAccountUsageRecordIdSchema }),
}).check(z.refine(change => change.entityId === `${PROVIDER_ACCOUNT_USAGE_REFRESH_PREFIX}${change.hint.recordId}`)));

export function buildProviderAccountUsageRefreshChangeV1(recordId: string) {
  return ProviderAccountUsageRefreshChangeV1Schema.parse({ kind: 'account',
    entityId: `${PROVIDER_ACCOUNT_USAGE_REFRESH_PREFIX}${recordId}`, hint: { providerAccountUsageRefresh: true, recordId } });
}

/** Identifies the Account feed key on content-free socket wakes. */
export function isProviderAccountUsageRefreshChangeEntityIdV1(entityId: string): boolean {
  return entityId.startsWith(PROVIDER_ACCOUNT_USAGE_REFRESH_PREFIX)
    && ProviderAccountUsageRecordIdSchema.safeParse(entityId.slice(PROVIDER_ACCOUNT_USAGE_REFRESH_PREFIX.length)).success;
}

export function readProviderAccountUsageRefreshRecordIdV1(change: Readonly<{ kind: string; entityId: string; hint?: unknown }>): string | null {
  if (change.kind !== 'account' || !change.entityId.startsWith(PROVIDER_ACCOUNT_USAGE_REFRESH_PREFIX)) return null;
  const parsed = ProviderAccountUsageRefreshChangeV1Schema.safeParse({ kind: change.kind, entityId: change.entityId, hint: change.hint });
  return parsed.success ? parsed.data.hint.recordId : null;
}
/**
 * Coalescing identity for the creator's Runner-activation projection.
 *
 * Endpoint-driven activation transitions (claim, endpoint facts, consent,
 * readiness, decline) are the only activation facts a creator cannot learn from
 * its own request result. Waking on this entity lets the mounted creator refetch
 * the canonical activation projection instead of running a timer.
 */
export const EPHEMERAL_RUNNER_ACTIVATION_ACCOUNT_CHANGE_ENTITY_ID_V1 = 'ephemeral-runner-activation' as const;

export const SESSION_ORGANIZATION_FOLDERS_CHANGE_ENTITY_ID_V1 = 'session-organization-folders';
const SESSION_FOLDER_ASSIGNMENT_CHANGE_PREFIX_V1 = 'session-folder-assignments:';
const WORKFLOW_FOLDER_ASSIGNMENT_CHANGE_PREFIX_V1 = 'session-organization-workflow:';

export function buildSessionFolderAssignmentChangeEntityIdV1(sessionId: string): string {
  return SESSION_FOLDER_ASSIGNMENT_CHANGE_PREFIX_V1 + sessionId;
}

export function readSessionFolderAssignmentChangeSessionIdV1(change: Readonly<{ kind: string; entityId: string }>): string | null {
  if (change.kind !== 'account' || !change.entityId.startsWith(SESSION_FOLDER_ASSIGNMENT_CHANGE_PREFIX_V1)) return null;
  return change.entityId.slice(SESSION_FOLDER_ASSIGNMENT_CHANGE_PREFIX_V1.length) || null;
}

export function buildWorkflowFolderAssignmentChangeEntityIdV1(workflowId: string): string {
  return WORKFLOW_FOLDER_ASSIGNMENT_CHANGE_PREFIX_V1 + workflowId;
}

export function readWorkflowFolderAssignmentChangeEntityIdV1(entityId: string): string | null {
  if (!entityId.startsWith(WORKFLOW_FOLDER_ASSIGNMENT_CHANGE_PREFIX_V1)) return null;
  return entityId.slice(WORKFLOW_FOLDER_ASSIGNMENT_CHANGE_PREFIX_V1.length) || null;
}

/** Account row addresses for coalesced Session Organization changes. */
export const SESSION_ORGANIZATION_ROW_CHANGE_ENTITY_IDS = {
  pins: 'session-organization-pins',
  attentionStandings: 'session-organization-attention-standings',
} as const;

/** Additive-open advisory hint for the canonical Session Organization owner. */
export const SessionOrganizationChangeHintSchema = lazyZodSchema(() => z.looseObject({
  sessionOrganization: z.literal(true),
  scope: z.enum(['pins', 'folders', 'folderAssignments', 'tags', 'tagAssignments', 'order', 'labels', 'attentionStandings', 'sessionAppearances', 'resourceSpaceMemberships']),
  spaceIds: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
  resourceIds: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
  sessionIds: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
  folderIds: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
  tagIds: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
  deletedTagIds: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
  scopeKeys: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
  orderScopes: z.optional(z.array(z.object({
    scopeKind: z.enum(['pinned', 'folder', 'tag', 'workspace', 'group']),
    scopeKey: z.string().check(z.trim(), z.minLength(1)),
  }))),
}));

export type SessionOrganizationChangeHint = z.infer<typeof SessionOrganizationChangeHintSchema>;

const NonPluginChangeEntrySchema = lazyZodSchema(() => z.strictObject({
  cursor: z.number().check(z.int(), z.minimum(0)),
  kind: z.string().check(z.trim(), z.minLength(1)),
  entityId: z.string(),
  changedAt: z.number().check(z.int(), z.minimum(0)),
  hint: z.optional(z.nullable(z.unknown())),
}).check(z.superRefine((entry, context) => {
  if (entry.kind === 'pluginDomain') {
    context.addIssue({
      code: "custom",
      message: 'Invalid pluginDomain AccountChange entry.',
    });
  }
  if (entry.kind === 'savedSecretResource') {
    try {
      formatSharedSavedSecretRefV1(entry.entityId);
    } catch {
      context.addIssue({
        code: "custom",
        message: 'Invalid savedSecretResource AccountChange entityId.',
      });
    }
    if (entry.hint !== null && entry.hint !== undefined) {
      context.addIssue({
        code: "custom",
        message: 'savedSecretResource AccountChange does not carry a hint.',
      });
    }
  }
})));

// Keep the hint shape visible to additive answer readers.
export const ChangeEntrySchema = lazyZodSchema(() => z.union([
  NonPluginChangeEntrySchema,
  PluginDomainChangeEntrySchema,
]));

export type ChangeEntry = z.infer<typeof ChangeEntrySchema>;

/** The last potentially count-affecting Account cursor before a run of private Session read writes. */
export function readSessionTeamSharedResourcesUnchangedSinceCursorV1(hint: unknown): number | null {
  if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return null;
  const record = hint as Record<string, unknown>;
  const cursor = record.teamSharedResourcesUnchangedSinceCursor;
  return record.teamSharedResourcesAffect === false && typeof cursor === 'number'
    && Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : null;
}

export function sessionChangeAffectsTeamSharedResourcesV1(
  change: Readonly<{ cursor: number; hint?: unknown }>, afterCursor: number | undefined,
): boolean {
  const since = readSessionTeamSharedResourcesUnchangedSinceCursorV1(change.hint);
  return since === null || since >= change.cursor || afterCursor === undefined
    || !Number.isSafeInteger(afterCursor) || afterCursor < since;
}

/** The existing Account cursor preceding a run of projection-only Session writes. */
export function readSessionFollowProjectionOnlySinceCursorV1(hint: unknown): number | null {
  if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return null;
  const record = hint as Record<string, unknown>;
  const cursor = record.followSourceUnchangedSinceCursor;
  return record.followSourceChanged === false && typeof cursor === 'number'
    && Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : null;
}

/** A coalesced title/read projection cannot hide a source fact not yet consumed. */
export function readSessionFollowSourceChangedV1(
  change: Readonly<{ kind: string; cursor: number; hint?: unknown }>, afterCursor: number,
): boolean {
  const since = change.kind === 'session' ? readSessionFollowProjectionOnlySinceCursorV1(change.hint) : null;
  return since === null || !Number.isSafeInteger(afterCursor) || afterCursor < since || since >= change.cursor;
}

/** Cursor floor of a server-owned proof of unchanged Workflow origin delivery. */
export function readSessionWorkflowOriginUnchangedSinceCursorV1(hint: unknown): number | null {
  if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return null;
  const cursor = (hint as Record<string, unknown>).workflowOriginUnchangedSinceCursor;
  return typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : null;
}

/** Null preserves recovery for missing or malformed facts and older Homes. */
export function readSessionWorkflowOriginChangedV1(
  change: Readonly<{ kind: string; cursor: number; hint?: unknown }>, afterCursor: number,
): boolean | null {
  if (change.kind !== 'session') return null;
  if (change.hint && typeof change.hint === 'object' && 'kind' in change.hint
      && change.hint.kind === 'workflow-run-delivery') return true;
  const since = readSessionWorkflowOriginUnchangedSinceCursorV1(change.hint);
  return since === null || since >= change.cursor || !Number.isSafeInteger(afterCursor) ? null : afterCursor < since;
}

/** The Account cursor preceding coalesced writes proven not to change server accounting. */
export function readSessionUsageAccountingProjectionOnlySinceCursorV1(hint: unknown): number | null {
  if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return null;
  const record = hint as Record<string, unknown>;
  const cursor = record.usageAccountingUnchangedSinceCursor;
  return record.usageAccountingChanged === false && typeof cursor === 'number'
    && Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : null;
}

/** Accounting-only proof is independent of Follow: Agent state and turn status still change Follow evidence. */
export function readSessionUsageAccountingChangedV1(
  change: Readonly<{ kind: string; cursor: number; hint?: unknown }>, afterCursor: number,
): boolean {
  const since = change.kind === 'session' ? readSessionUsageAccountingProjectionOnlySinceCursorV1(change.hint) : null;
  return since === null || !Number.isSafeInteger(afterCursor) || afterCursor < since || since >= change.cursor;
}

/** The Account cursor preceding coalesced writes proven not to change daemon Memory inputs. */
export function readSessionMemoryInputsProjectionOnlySinceCursorV1(hint: unknown): number | null {
  if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return null;
  const record = hint as Record<string, unknown>;
  const cursor = record.memoryInputsUnchangedSinceCursor;
  return record.memoryInputsChanged === false && typeof cursor === 'number'
    && Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : null;
}

/**
 * Memory eligibility reads the Session row (seq, archive, timestamps, owner locality). Activity,
 * presence and ready-projection writes leave those inputs unchanged; any other write withdraws the proof.
 */
export function readSessionMemoryInputsChangedV1(
  change: Readonly<{ kind: string; cursor: number; hint?: unknown }>, afterCursor: number,
): boolean {
  const since = change.kind === 'session' ? readSessionMemoryInputsProjectionOnlySinceCursorV1(change.hint) : null;
  return since === null || !Number.isSafeInteger(afterCursor) || afterCursor < since || since >= change.cursor;
}

/** The Account cursor preceding coalesced writes proven not to change the Session's owner metadata (Memory locality). */
export function readSessionMemoryLocalityProjectionOnlySinceCursorV1(hint: unknown): number | null {
  if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return null;
  const record = hint as Record<string, unknown>;
  const cursor = record.memoryLocalityUnchangedSinceCursor;
  return record.memoryLocalityChanged === false && typeof cursor === 'number'
    && Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : null;
}

/**
 * Memory's only Session input besides the transcript seq and its own carriers (archive, removal,
 * access) is owner-metadata locality. Transcript writers and every Memory-unchanged writer leave it
 * unchanged; any other write withdraws the proof.
 */
export function readSessionMemoryLocalityChangedV1(
  change: Readonly<{ kind: string; cursor: number; hint?: unknown }>, afterCursor: number,
): boolean {
  const since = change.kind === 'session' ? readSessionMemoryLocalityProjectionOnlySinceCursorV1(change.hint) : null;
  return since === null || !Number.isSafeInteger(afterCursor) || afterCursor < since || since >= change.cursor;
}

/** Availability is advisory; a retained event is relevant only before its Account cursor. */
export function readSessionFollowReceiverAvailabilityChangedV1(
  change: Readonly<{ kind: string; cursor: number; hint?: unknown }>, afterCursor: number,
): boolean | undefined {
  if (change.kind !== 'session') return false;
  if (!change.hint || typeof change.hint !== 'object' || Array.isArray(change.hint)) return undefined;
  const hint = change.hint as Record<string, unknown>;
  if (hint.followReceiverAvailabilityChanged === false) return false;
  if (hint.followReceiverAvailabilityChanged === undefined) return undefined;
  if (hint.followReceiverAvailabilityChanged !== true) return false;
  const eventCursor = hint.followReceiverAvailabilityChangedAtCursor;
  const at = typeof eventCursor === 'number' && Number.isSafeInteger(eventCursor)
    && eventCursor > 0 && eventCursor <= change.cursor ? eventCursor : change.cursor;
  return !Number.isSafeInteger(afterCursor) || afterCursor < at;
}

/** Only a usage-wait marker committed after the caller's checkpoint can wake recovery. */
export function readSessionUsageLimitWaitChangedV1(
  change: Readonly<{ kind: string; cursor: number; hint?: unknown }>, afterCursor: number,
): boolean {
  if (change.kind !== 'session' || !change.hint || typeof change.hint !== 'object'
    || !('usageLimitWaitChangedAtCursor' in change.hint)) return false;
  const at = change.hint.usageLimitWaitChangedAtCursor;
  return typeof at === 'number' && Number.isSafeInteger(at) && at > 0 && at <= change.cursor && afterCursor < at;
}

/** Append and revision hints share the existing Session transcript carrier. */
export function readSessionTranscriptChangeHintV1(
  change: Readonly<{ kind: string; hint?: unknown }>,
): Readonly<{ seq: number; messageId?: string }> | null {
  if (change.kind !== 'session' && change.kind !== 'share') return null;
  const hint = change.hint;
  if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return null;
  const record = hint as Record<string, unknown>;
  const appended = typeof record.lastMessageSeq === 'number';
  const seq = appended ? record.lastMessageSeq : record.updatedMessageSeq;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return null;
  const id = appended ? record.lastMessageId : record.updatedMessageId;
  const messageId = typeof id === 'string' ? id.trim() : '';
  return messageId ? { seq, messageId } : { seq };
}

/**
 * Whether this Session's coalesced row retains a transcript revision made after `afterCursor`,
 * whatever later write replaced the direct revision hint.
 */
export function readSessionRetainedTranscriptRevisionV1(
  change: Readonly<{ kind: string; cursor: number; hint?: unknown }>, afterCursor: number,
): boolean {
  if (change.kind !== 'session' || !change.hint || typeof change.hint !== 'object' || Array.isArray(change.hint)) return false;
  const at = (change.hint as Record<string, unknown>).transcriptRevisedAtCursor;
  return typeof at === 'number' && Number.isSafeInteger(at) && at > 0 && at <= change.cursor
    && (!Number.isSafeInteger(afterCursor) || afterCursor < at);
}

/** The last retained revision's exact target, only for a reader that has yet to consume it. */
export function readSessionRetainedTranscriptRevisionTargetV1(
  change: Readonly<{ kind: string; cursor: number; hint?: unknown }>, afterCursor: number,
): Readonly<{ seq: number; messageId: string; updatedAt?: number }> | null {
  if (!readSessionRetainedTranscriptRevisionV1(change, afterCursor)) return null;
  const target = SessionRetainedTranscriptRevisionTargetV1Schema.safeParse(
    (change.hint as Record<string, unknown>).retainedTranscriptRevision,
  );
  return target.success ? target.data : null;
}

/**
 * Whether a transcript row was revised after `afterCursor`. Session coalescing replaces a revision
 * hint with a later append, metadata or lifecycle hint but retains the revision's own Account
 * cursor, so a reader that consumed the revision sees only the later write and one that did not
 * still learns of it. Other kinds keep no such fact and stay conservative.
 */
export function readSessionTranscriptRevisedV1(
  change: Readonly<{ kind: string; cursor: number; hint?: unknown }>, afterCursor: number,
): boolean {
  if (readSessionTranscriptChangeHintV1(change)
    && (change.kind !== 'session' || typeof (change.hint as Record<string, unknown>).lastMessageSeq !== 'number')) return true;
  return readSessionRetainedTranscriptRevisionV1(change, afterCursor);
}

/** The Account cursor preceding coalesced writes with no possibly indexable Memory append. */
export function readSessionMemoryIndexableAppendUnchangedSinceCursorV1(hint: unknown): number | null {
  if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return null;
  const record = hint as Record<string, unknown>;
  const cursor = record.memoryIndexableAppendUnchangedSinceCursor;
  return record.memoryIndexableAppendChanged === false && typeof cursor === 'number'
    && Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : null;
}

/**
 * Memory facts a coalesced Session change row carries: the Session's current transcript seq
 * (every projection writer stamps it; an append hint carries it too), plus whether owner-metadata
 * locality and possibly indexable appends are unchanged since `afterCursor`. Absent facts are unknown.
 */
export function readSessionMemoryPushedFactsV1(
  change: Readonly<{ kind: string; cursor: number; hint?: unknown }>, afterCursor: number,
): Readonly<{ transcriptSeq?: number; localityUnchanged?: true; indexableAppendUnchanged?: true }> {
  if (change.kind !== 'session') return {};
  const hint = change.hint;
  if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return {};
  const record = hint as Record<string, unknown>;
  const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  const transcriptSeq = count(record.transcriptSeq) ?? count(record.lastMessageSeq);
  const appendFloor = readSessionMemoryIndexableAppendUnchangedSinceCursorV1(hint);
  return { ...(transcriptSeq !== undefined ? { transcriptSeq } : {}),
    ...(readSessionMemoryLocalityChangedV1(change, afterCursor) ? {} : { localityUnchanged: true as const }),
    ...(appendFloor !== null && Number.isSafeInteger(afterCursor) && appendFloor <= afterCursor && appendFloor < change.cursor
      ? { indexableAppendUnchanged: true as const } : {}) };
}

/** The server's existing advisory hint for a durable row revised at unchanged seq. */
export function readSessionUpdatedMessageChangeHintV1(
  change: Readonly<{ kind: string; hint?: unknown }>,
): Readonly<{ seq: number; messageId: string; updatedAt?: number }> | null {
  if (change.kind !== 'session' && change.kind !== 'share') return null;
  const hint = change.hint;
  if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return null;
  const record = hint as Record<string, unknown>;
  const seq = record.updatedMessageSeq;
  const messageId = typeof record.updatedMessageId === 'string' ? record.updatedMessageId.trim() : '';
  if (typeof seq !== 'number' || !Number.isFinite(seq) || seq < 0 || !messageId) return null;
  // The committed row revision (ms). Absent or malformed keeps the conservative read.
  const updatedAt = record.updatedMessageUpdatedAt;
  return typeof updatedAt === 'number' && Number.isSafeInteger(updatedAt) && updatedAt >= 0
    ? { seq: Math.trunc(seq), messageId, updatedAt }
    : { seq: Math.trunc(seq), messageId };
}

/**
 * Durable Account-change fact retiring the recipient's Session projection.
 * Version 1 was also used for Account-relative removal such as cloud-copy
 * withdrawal, so it cannot authorize deleting another Account's local work.
 */
export const SessionDeletedChangeHintV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  lifecycle: z.literal('deleted'),
}));

export type SessionDeletedChangeHintV1 = z.infer<
  typeof SessionDeletedChangeHintV1Schema
>;

export const SessionPhysicallyDeletedChangeHintV2Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2),
  lifecycle: z.literal('deleted'),
}));

export const SessionDeletionChangeHintSchema = lazyZodSchema(() => z.union([
  SessionDeletedChangeHintV1Schema,
  SessionPhysicallyDeletedChangeHintV2Schema,
]));

const ChangeSessionIdSchema = asProtocolZod(SessionIdSchema);

export function readAuthoritativeSessionDeletionChangeV1(
  value: unknown,
): Readonly<{ sessionId: string; cursor: number; physicalDeletion?: true }> | null {
  const entry = ChangeEntrySchema.safeParse(value);
  if (!entry.success || entry.data.kind !== 'session') return null;
  const sessionId = ChangeSessionIdSchema.safeParse(entry.data.entityId);
  const hint = SessionDeletionChangeHintSchema.safeParse(entry.data.hint);
  if (!sessionId.success || !hint.success) return null;
  return Object.freeze({
    sessionId: sessionId.data,
    cursor: entry.data.cursor,
    ...(hint.data.v === 2 ? { physicalDeletion: true as const } : {}),
  });
}

export const SessionAccessWitnessStatusV1Schema = lazyZodSchema(() => z.enum([
  'available',
  'unavailable',
]));

export type SessionAccessWitnessStatusV1 = z.infer<
  typeof SessionAccessWitnessStatusV1Schema
>;

export const SessionAccessWitnessEntryV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: z.string().check(z.trim(), z.minLength(1)),
  cursor: z.number().check(z.int(), z.minimum(0)),
  status: SessionAccessWitnessStatusV1Schema,
}));

export type SessionAccessWitnessEntryV1 = z.infer<
  typeof SessionAccessWitnessEntryV1Schema
>;

/**
 * Account-change pages carry this additive proof when the server can attest
 * the current Account-scoped access state of every Session change on the
 * page. It is intentionally optional for supported older servers; callers
 * decide which scoped operation must fail closed when it is absent.
 */
export const SessionAccessWitnessV1Schema = exactAnswerPart(lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  throughCursor: z.number().check(z.int(), z.minimum(0)),
  entries: z.array(SessionAccessWitnessEntryV1Schema).check(z.maxLength(500)),
}).check(z.superRefine((witness, context) => {
  const sessionIds = new Set<string>();
  for (const entry of witness.entries) {
    if (entry.cursor > witness.throughCursor) {
      context.addIssue({
        code: "custom",
        message: 'Session access witness entry exceeds its captured cursor.',
      });
    }
    if (sessionIds.has(entry.sessionId)) {
      context.addIssue({
        code: "custom",
        message: 'Session access witness has duplicate Session entries.',
      });
    }
    sessionIds.add(entry.sessionId);
  }
}))));

export type SessionAccessWitnessV1 = z.infer<typeof SessionAccessWitnessV1Schema>;

/**
 * Host-private, one-Session access proof returned by the incumbent Account
 * change carrier. Callers use it for admission only and never acknowledge its
 * cursor as a consumed change-feed page.
 */
export const SessionAccessProbeV1Schema = exactAnswerPart(lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  sessionId: ChangeSessionIdSchema,
  throughCursor: z.number().check(z.int(), z.minimum(0)),
  status: SessionAccessWitnessStatusV1Schema,
})));

export type SessionAccessProbeV1 = z.infer<typeof SessionAccessProbeV1Schema>;

export const ChangesResponseSchema = lazyZodSchema(() => z.strictObject({
  changes: z.array(ChangeEntrySchema),
  nextCursor: z.number().check(z.int(), z.minimum(0)),
  /**
   * More stored rows follow `nextCursor`: the reader reads on. Judged by the server on the rows it
   * read, before any filter, so a filtered page with fewer `changes` than the limit is not "done".
   */
  full: z.optional(z.boolean()),
  sessionAccessWitness: z.optional(SessionAccessWitnessV1Schema),
  sessionAccessProbe: z.optional(SessionAccessProbeV1Schema),
}).check(z.superRefine((response, context) => {
  if (
    response.sessionAccessWitness !== undefined
    && response.sessionAccessWitness.throughCursor !== response.nextCursor
  ) {
    context.addIssue({
      code: "custom",
      message: 'Session access witness must be captured through nextCursor.',
    });
  }
  if (response.sessionAccessProbe !== undefined) {
    if (
      response.sessionAccessProbe.throughCursor !== response.nextCursor
      || response.changes.length !== 0
      || response.sessionAccessWitness !== undefined
    ) {
      context.addIssue({
        code: "custom",
        message: 'Session access probe must be the sole fact captured through nextCursor.',
      });
    }
  }
})));

export type ChangesResponse = z.infer<typeof ChangesResponseSchema>;

export const CurrentCursorResponseSchema = lazyZodSchema(() => z.strictObject({
  cursor: z.number().check(z.int(), z.minimum(0)),
  changesFloor: z.number().check(z.int(), z.minimum(0)),
}));

export type CurrentCursorResponse = z.infer<typeof CurrentCursorResponseSchema>;

export const CursorGoneErrorSchema = lazyZodSchema(() => z.strictObject({
  error: z.literal('cursor-gone'),
  currentCursor: z.number().check(z.int(), z.minimum(0)),
}));

export type CursorGoneError = z.infer<typeof CursorGoneErrorSchema>;

/**
 * A consumer socket's standing demand for pushed Account change pages, declared
 * in its socket auth. The server reads each pushed page through the same feed
 * owner as `GET /v2/changes`, with this socket's credential, these kinds and the
 * feed page limit; it never widens what that read would return.
 */
export const ACCOUNT_CHANGE_ROWS_SOCKET_AUTH_KEY_V1 = 'accountChangeRows' as const;

/** The feed's default page size; also the most rows one pushed page carries (more rows: `full`, read on). */
export const ACCOUNT_CHANGES_PAGE_LIMIT_V1 = 200;

/** Whether a page has more rows after `nextCursor`: the server's explicit `full`, else (older server) a page of `limit` rows. */
export function isChangesPageFull(page: Pick<ChangesResponse, 'changes' | 'full'>, limit: number): boolean {
  return page.full ?? page.changes.length >= limit;
}

export const AccountChangeRowsDemandV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  kinds: z.array(ChangeKindSchema).check(z.minLength(1), z.maxLength(64)),
}));

export type AccountChangeRowsDemandV1 = z.infer<typeof AccountChangeRowsDemandV1Schema>;

export function buildAccountChangeRowsSocketAuthV1(kinds: readonly ChangeKind[]) {
  return { [ACCOUNT_CHANGE_ROWS_SOCKET_AUTH_KEY_V1]: { v: 1 as const, kinds: [...kinds] } };
}

/** Absent or malformed demand: the socket receives the content-free wake only. */
export function readAccountChangeRowsDemandV1(auth: unknown): AccountChangeRowsDemandV1 | null {
  if (!auth || typeof auth !== 'object' || Array.isArray(auth)) return null;
  const parsed = AccountChangeRowsDemandV1Schema.safeParse((auth as Record<string, unknown>)[ACCOUNT_CHANGE_ROWS_SOCKET_AUTH_KEY_V1]);
  return parsed.success ? { v: 1, kinds: [...new Set(parsed.data.kinds)] } : null;
}

/**
 * One recipient's authorized feed page carried by an Account wake: exactly the
 * page `GET /v2/changes?after=<after>` returns to that socket's credential at
 * fan-out. A consumer applies it only when its own cursor lies in
 * `[after, page.nextCursor)`; any other cursor is a gap it reads through the feed.
 */
export const PushedAccountChangesPageV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  after: z.number().check(z.int(), z.minimum(0)),
  page: ChangesResponseSchema,
}).check(z.superRefine((pushed, context) => {
  if (pushed.page.sessionAccessProbe !== undefined) {
    context.addIssue({ code: 'custom', message: 'A pushed change page never carries a Session access probe.' });
  }
  if (pushed.page.nextCursor < pushed.after || pushed.page.changes.some(change => change.cursor <= pushed.after)) {
    context.addIssue({ code: 'custom', message: 'A pushed change page covers only cursors after its start.' });
  }
})));

export type PushedAccountChangesPageV1 = z.infer<typeof PushedAccountChangesPageV1Schema>;

const pushedAccountChangesPageReader = answerReader(PushedAccountChangesPageV1Schema);

/**
 * The pushed page an Account wake body carries, parsed explicitly: `undefined` when the wake
 * carries none (a bare wake), `null` when it carries one that does not parse. A malformed page
 * is unknown wake content (it may hold rows the wake's routing omits), so every consumer reads
 * the feed for it rather than trusting the routing alone.
 */
export function readPushedAccountChangesPageV1(body: unknown): PushedAccountChangesPageV1 | null | undefined {
  if (!body || typeof body !== 'object' || !('rows' in body)) return undefined;
  const parsed = pushedAccountChangesPageReader.safeParse((body as { rows: unknown }).rows);
  return parsed.success ? parsed.data : null;
}

/**
 * What a consumer at `cursor` applies from one pushed page, or null when the page does not cover
 * that cursor (`after <= cursor < nextCursor`): a gap the feed read covers, or a page already
 * applied. The page is the server's read of `(after, nextCursor]` for this socket, so a consumer
 * already past `after` applies only its rows after `cursor`, which is what a read from `cursor`
 * at that snapshot returns.
 */
export function projectPushedChangesPageAt(
  pushed: PushedAccountChangesPageV1, cursor: number,
): Readonly<{ page: ChangesResponse; full: boolean }> | null {
  if (cursor < pushed.after || cursor >= pushed.page.nextCursor) return null;
  const full = isChangesPageFull(pushed.page, ACCOUNT_CHANGES_PAGE_LIMIT_V1);
  if (pushed.after === cursor) return { page: pushed.page, full };
  const witness = pushed.page.sessionAccessWitness;
  return {
    page: {
      ...pushed.page,
      changes: pushed.page.changes.filter(change => change.cursor > cursor),
      ...(witness ? { sessionAccessWitness: { ...witness, entries: witness.entries.filter(entry => entry.cursor > cursor) } } : {}),
    },
    full,
  };
}
