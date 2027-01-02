import { createAnswerReadSchema, exactAnswerPart } from '../../json/storedReadSchema.js';
import { TeamComputePermissionSourceV1Schema } from '../../machines/managed/homeComputeV1.js';
import { ConnectedAccountDirectExportProjectionV1Schema } from '../../connect/pluginConnectedAccountAuthenticationV2.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ResourceTeamShareScopeV1Schema } from '../resourceGrantAccessV1.js';
import { TeamCredentialResourceCustodianListInputV1Schema } from './resourceSelectionV1.js';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '../../connect/connectedServiceUxDiagnostics.js';
import { z } from '../../zodRuntimePolicy.js';
import { MachinePoolPrivateLabelProjectionV1Schema } from '../../machines/pools/v1.js';
import {
  PrivateLabelReadV1Schema,
  PrivateLabelStoredV1Schema,
  type PrivateLabelBindingV1,
} from '../../crypto/privateLabelSchemaV1.js';
import { TeamCredentialExternalApiKeyIdV1Schema, TeamCredentialExternalApiUnavailableReasonV1Schema } from './externalApiKeyV1.js';

import {
  QualifiedConnectedAccountServiceRefSchema,
} from '../../connect/qualifiedConnectedAccountProjectionsV4.js';
import {
  TeamResourceConnectedServiceSelectionV2Schema,
  areTeamResourceConnectedServiceSelectionsEqual,
  type TeamResourceConnectedServiceSelectionV2,
} from '../../connect/connectedServiceBindings.js';
import { ProviderModelDescriptorV1Schema } from '../../models/descriptor.js';
import { ProviderBrokerSourceApplicationBindingV1Schema } from '../../providers/brokerApplicationBindingV1.js';
import { ProviderWireProtocolSchema } from '../../providers/capabilities/v1.js';
import { ProviderModelIdSchema } from '../../providers/ids.js';
import { ProviderErrorCodeV1Schema } from '../../providers/errors.js';
import { TeamCredentialProviderModelSelectionV1Schema } from './providerModelSelectionV1.js';
import { TeamCredentialProviderApplicationQueryV1Schema, TeamCredentialProviderModelCatalogEntryV1Schema } from './providerModelCatalogV1.js';
export { TeamCredentialProviderModelCatalogEntryV1Schema } from './providerModelCatalogV1.js';
export { TeamCredentialProviderModelSelectionV1Schema } from './providerModelSelectionV1.js';
export type { TeamCredentialProviderModelCatalogEntryV1 } from './providerModelCatalogV1.js';
export type { TeamCredentialProviderModelSelectionV1 } from './providerModelSelectionV1.js';
import { TeamCredentialRouteV1Schema } from './deliveryV1.js';
export { TEAM_CREDENTIAL_ROUTES_V1, TeamCredentialRouteV1Schema, TeamCredentialAllowedRoutesV1Schema, TeamCredentialDeliveryPolicyV1Schema, TeamCredentialDeliveryConfigurationV1Schema } from './deliveryV1.js';
export type { TeamCredentialRouteV1, TeamCredentialAllowedRoutesV1, TeamCredentialDeliveryPolicyV1, TeamCredentialDeliveryConfigurationV1 } from './deliveryV1.js';
import { PluginContributionIdentityV1Schema } from '../../plugins/contributionIdentity.js';
import { keysetCursorMaxEncodedLengthV1 } from '../../pagination/keysetCursorV1.js';
import {
  decodeTeamKeysetCursorV1,
  encodeTeamKeysetCursorV1,
  readTeamKeysetIdV1,
} from '../cursor.js';
import { TeamCredentialResourceReadinessV1Schema, TeamCredentialSessionPolicyRefusalV1Schema } from './resourceReadinessV1.js';
import { TeamCredentialUsageCapabilitiesV1Schema, TeamCredentialUsageLimitDenialV1Schema } from './usageV1.js';
import { TeamCredentialUsageLimitDefinitionV1Schema } from './usageV1.js';
import { TeamCredentialAllowedRoutesV1Schema, TeamCredentialDeliveryPolicyV1Schema } from './deliveryV1.js';
import {
  TeamCredentialConnectedAccountSourceBindingV1Schema,
  TeamCredentialSavedSecretSourceBindingV1Schema,
  TeamCredentialSourceBindingV1Schema,
} from './sourceBindingV1.js';

export {
  TeamCredentialSourceBindingV1Schema,
  TeamCredentialSourceCredentialIncarnationV1Schema,
} from './sourceBindingV1.js';
export type {
  TeamCredentialSourceBindingV1,
  TeamCredentialSourceCredentialIncarnationV1,
} from './sourceBindingV1.js';

const QualifiedConnectedAccountServiceRefZodSchema = lazyZodSchema(() => asProtocolZod(
  QualifiedConnectedAccountServiceRefSchema,
));
const PluginContributionIdentityV1ZodSchema = lazyZodSchema(() => asProtocolZod(
  PluginContributionIdentityV1Schema,
));

/** Public identity of the Provider definition selected by the source owner. */
export const TeamCredentialProviderPresentationV1Schema = lazyZodSchema(() => z.strictObject({
  identity: PluginContributionIdentityV1ZodSchema,
  definitionRevision: z.literal(1),
}));

export const TeamCredentialDisclosureCeilingV1Schema = lazyZodSchema(() => z.enum([
  'brokered_only',
  'direct_allowed',
]));

export const TeamCredentialSessionUsePolicyV1Schema = lazyZodSchema(() => z.enum([
  'personal_allowed',
  ...TeamCredentialSessionPolicyRefusalV1Schema.options,
]));

/** Evaluate the resource's context requirement before Home resolves any required visibility grant. */
export function readTeamCredentialSessionUseRequirementV1(input: Readonly<{
  policy: string;
  teamId: string | null;
  primaryTeamId: string | null;
}>): 'team_context_required' | 'team_visibility_required' | 'resource_corrupt' | null {
  switch (input.policy) {
    case 'personal_allowed': return null;
    case 'team_context_required': return input.teamId !== null && input.primaryTeamId === input.teamId ? null : input.policy;
    case 'team_visibility_required': return input.policy;
    default: return 'resource_corrupt';
  }
}

export const TeamCredentialDeliveryModeV1Schema = lazyZodSchema(() => z.enum([
  'brokered',
  'direct',
  'both',
]));

/** Closed broker-location authority. Selection resolves a Pool to one exact
 * Machine before the incumbent broker-open owner signs any route authority. */
export const TeamCredentialBrokerPlacementV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('machine'), machineId: z.string().check(z.minLength(1), z.maxLength(256)) }),
  z.strictObject({ kind: z.literal('machine_pool'), poolId: z.string().check(z.minLength(1), z.maxLength(256)) }),
]));
export type TeamCredentialBrokerPlacementV1 = z.infer<typeof TeamCredentialBrokerPlacementV1Schema>;

import { TeamCredentialRequestProtocolKindV1Schema } from './externalApiCapabilityKindsV1.js';
export { TeamCredentialRequestProtocolKindV1Schema } from './externalApiCapabilityKindsV1.js';

export const TeamCredentialRequestPolicyV1Schema = lazyZodSchema(() => z.strictObject({
  allowedProtocolKinds: z.nullable(z.array(TeamCredentialRequestProtocolKindV1Schema).check(z.minLength(1))),
  allowedModelIds: z.nullable(z.array(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))).check(z.minLength(1))),
  reasoningEffort: z.nullable(z.strictObject({
    allowedValues: z.array(z.string().check(z.trim(), z.minLength(1), z.maxLength(64))).check(z.minLength(1)),
    defaultValue: z.string().check(z.trim(), z.minLength(1), z.maxLength(64)),
  })),
}).check(z.superRefine((value, ctx) => {
  if (value.reasoningEffort && !value.reasoningEffort.allowedValues.includes(value.reasoningEffort.defaultValue)) {
    ctx.addIssue({ code: "custom", path: ['reasoningEffort', 'defaultValue'], message: 'defaultValue must be allowed' });
  }
  if (value.allowedProtocolKinds && new Set(value.allowedProtocolKinds).size !== value.allowedProtocolKinds.length) {
    ctx.addIssue({ code: "custom", path: ['allowedProtocolKinds'], message: 'values must be unique' });
  }
  if (value.allowedModelIds && new Set(value.allowedModelIds).size !== value.allowedModelIds.length) {
    ctx.addIssue({ code: "custom", path: ['allowedModelIds'], message: 'values must be unique' });
  }
  if (value.reasoningEffort && new Set(value.reasoningEffort.allowedValues).size !== value.reasoningEffort.allowedValues.length) {
    ctx.addIssue({ code: "custom", path: ['reasoningEffort', 'allowedValues'], message: 'values must be unique' });
  }
})));

export type TeamCredentialDisclosureCeilingV1 = z.infer<
  typeof TeamCredentialDisclosureCeilingV1Schema
>;
export type TeamCredentialSessionUsePolicyV1 = z.infer<
  typeof TeamCredentialSessionUsePolicyV1Schema
>;
export type TeamCredentialDeliveryModeV1 = z.infer<
  typeof TeamCredentialDeliveryModeV1Schema
>;

export type TeamCredentialRequestProtocolKindV1 = z.infer<typeof TeamCredentialRequestProtocolKindV1Schema>;
export type TeamCredentialRequestPolicyV1 = z.infer<typeof TeamCredentialRequestPolicyV1Schema>;

const TEAM_CREDENTIAL_RESOURCE_ID_MAX_LENGTH = 256;
const TEAM_CREDENTIAL_RESOURCES_CURSOR_MAX_LENGTH = keysetCursorMaxEncodedLengthV1([TEAM_CREDENTIAL_RESOURCE_ID_MAX_LENGTH]);

/** The persisted credential resource owns the AAD identity of its display label. */
export function teamCredentialDisplayNamePrivateLabelBindingV1(resourceId: string): PrivateLabelBindingV1 {
  return {
    entity: 'team_credential_resource',
    field: 'displayName',
    id: resourceId,
  };
}

/**
 * Source-owned, value-free facts an editor may use to build a request policy.
 * The projection deliberately carries neither broker topology nor credential
 * material, and no numeric bound: a request policy constrains only facts a
 * Provider catalog publishes, never a caller-authored token ceiling.
 */
export const TeamCredentialRequestPolicyModelSupportV1Schema = lazyZodSchema(() => z.strictObject({
  descriptor: ProviderModelDescriptorV1Schema,
  application: ProviderBrokerSourceApplicationBindingV1Schema,
  sourceRevision: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
  allowedProtocolKinds: z.array(TeamCredentialRequestProtocolKindV1Schema).check(z.minLength(1), z.maxLength(3)),
  reasoningEffort: z.nullable(z.strictObject({
    allowedValues: z.array(z.string().check(z.trim(), z.minLength(1), z.maxLength(64))).check(z.minLength(1), z.maxLength(64)),
    defaultValue: z.string().check(z.trim(), z.minLength(1), z.maxLength(64)),
  })),
}).check(z.superRefine((value, ctx) => {
  if (new Set(value.allowedProtocolKinds).size !== value.allowedProtocolKinds.length) {
    ctx.addIssue({ code: "custom", path: ['allowedProtocolKinds'], message: 'values must be unique' });
  }
  if (value.reasoningEffort) {
    if (new Set(value.reasoningEffort.allowedValues).size !== value.reasoningEffort.allowedValues.length) {
      ctx.addIssue({ code: "custom", path: ['reasoningEffort', 'allowedValues'], message: 'values must be unique' });
    }
    if (!value.reasoningEffort.allowedValues.includes(value.reasoningEffort.defaultValue)) {
      ctx.addIssue({ code: "custom", path: ['reasoningEffort', 'defaultValue'], message: 'defaultValue must be allowed' });
    }
  }
})));
export type TeamCredentialRequestPolicyModelSupportV1 = z.infer<
  typeof TeamCredentialRequestPolicyModelSupportV1Schema
>;

export const TeamCredentialRequestPolicySupportInputV1Schema = lazyZodSchema(() => z.discriminatedUnion('scope', [
  z.strictObject({
    scope: z.literal('source_draft'),
    teamId: z.nullable(z.string().check(z.minLength(1))),
    source: TeamCredentialSourceBindingV1Schema,
    brokerPlacement: z.nullable(TeamCredentialBrokerPlacementV1Schema),
  }),
  z.strictObject({
    scope: z.literal('resource'),
    resourceId: z.string().check(z.minLength(1), z.maxLength(256)),
  }),
]));
export type TeamCredentialRequestPolicySupportInputV1 = z.infer<
  typeof TeamCredentialRequestPolicySupportInputV1Schema
>;

export const TeamCredentialRequestPolicySupportOutputV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('available'),
    models: z.array(TeamCredentialRequestPolicyModelSupportV1Schema),
  }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum([
      CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired,
      'broker_unavailable',
      'source_unavailable',
      'update_required',
      'unsupported_application',
      'model_catalog_unavailable',
    ]),
  }),
]));
export type TeamCredentialRequestPolicySupportOutputV1 = z.infer<
  typeof TeamCredentialRequestPolicySupportOutputV1Schema
>;

export const TeamCredentialResourceCreateInputV1Schema = lazyZodSchema(() => z.strictObject({
  teamId: z.nullable(z.string().check(z.minLength(1))), resourceId: z.string().check(z.minLength(1), z.maxLength(TEAM_CREDENTIAL_RESOURCE_ID_MAX_LENGTH)),
  displayName: PrivateLabelStoredV1Schema,
  source: TeamCredentialSourceBindingV1Schema,
  quotaVisible: z.optional(z.boolean()),
  deliveryPolicy: z._default(TeamCredentialDeliveryPolicyV1Schema, { preferredAllowedModes: ['brokered'] }),
  sessionUsePolicy: TeamCredentialSessionUsePolicyV1Schema,
  brokerPlacement: z.nullable(TeamCredentialBrokerPlacementV1Schema),
  requestPolicy: z.nullable(TeamCredentialRequestPolicyV1Schema),
  allMembersAllowedRoutes: z.nullable(TeamCredentialAllowedRoutesV1Schema),
  groupGrants: z.array(z.strictObject({
    teamGroupId: z.string().check(z.minLength(1)),
    allowedRoutes: TeamCredentialAllowedRoutesV1Schema,
  })),
  memberGrants: z.array(z.strictObject({
    teamMembershipId: z.string().check(z.minLength(1)),
    allowedRoutes: TeamCredentialAllowedRoutesV1Schema,
  })),
  accountGrants: z.optional(z.array(TeamCredentialResourceAccountGrantV1Schema)),
  usageLimits: z.array(TeamCredentialUsageLimitDefinitionV1Schema),
}));


export const TeamCredentialResourceAudienceGrantV1Schema = lazyZodSchema(() => z.strictObject({
  teamGroupId: z.string().check(z.minLength(1)),
  allowedRoutes: TeamCredentialAllowedRoutesV1Schema,
}));

export const TeamCredentialResourceMemberGrantV1Schema = lazyZodSchema(() => z.strictObject({
  teamMembershipId: z.string().check(z.minLength(1)),
  allowedRoutes: TeamCredentialAllowedRoutesV1Schema,
}));

export const TeamCredentialResourceAccountGrantV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  allowedRoutes: TeamCredentialAllowedRoutesV1Schema,
}));
export type TeamCredentialResourceAccountGrantV1 = z.infer<typeof TeamCredentialResourceAccountGrantV1Schema>;

const TeamCredentialAutomationScopeV1Schema = lazyZodSchema(() => z.strictObject({
  grant: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('team') }),
    z.strictObject({ kind: z.literal('team_group'), teamGroupId: z.string().check(z.minLength(1)) }),
    z.strictObject({ kind: z.literal('team_member'), teamMembershipId: z.string().check(z.minLength(1)) }),
  ]),
  allowed: z.boolean(),
}));
export type TeamCredentialAutomationScopeV1 = z.infer<typeof TeamCredentialAutomationScopeV1Schema>;

export const TeamCredentialResourceAudienceInputV1Schema = lazyZodSchema(() => z.strictObject({
  resourceId: z.string().check(z.minLength(1)), expectedRevision: z.number().check(z.int(), z.nonnegative()),
  allMembersAllowedRoutes: z.nullable(TeamCredentialAllowedRoutesV1Schema),
  groupGrants: z.array(TeamCredentialResourceAudienceGrantV1Schema),
  memberGrants: z.array(TeamCredentialResourceMemberGrantV1Schema),
  accountGrants: z.optional(z.array(TeamCredentialResourceAccountGrantV1Schema)),
  automationScope: z.optional(TeamCredentialAutomationScopeV1Schema),
}));

export const TeamCredentialResourceDeleteInputV1Schema = lazyZodSchema(() => z.strictObject({
  resourceId: z.string().check(z.minLength(1)), expectedRevision: z.number().check(z.int(), z.nonnegative()),
}));

export const TeamCredentialResourceReplacementV1Schema = lazyZodSchema(() => z.strictObject({
  enabled: z.boolean(),
  displayName: PrivateLabelStoredV1Schema,
  sessionUsePolicy: TeamCredentialSessionUsePolicyV1Schema,
  requestPolicy: z.nullable(TeamCredentialRequestPolicyV1Schema),
  allMembersAllowedRoutes: z.nullable(TeamCredentialAllowedRoutesV1Schema),
  groupGrants: z.array(TeamCredentialResourceAudienceGrantV1Schema),
  memberGrants: z.array(TeamCredentialResourceMemberGrantV1Schema),
  accountGrants: z.optional(z.array(TeamCredentialResourceAccountGrantV1Schema)),
  /** Present only when the source custodian intentionally edits their private authority. */
  custodian: z.optional(z.strictObject({
    source: TeamCredentialSourceBindingV1Schema,
    deliveryPolicy: TeamCredentialDeliveryPolicyV1Schema,
    brokerPlacement: z.nullable(TeamCredentialBrokerPlacementV1Schema),
  })),
  /** Bounded edits preserve limit rows omitted by paginated administration reads. */
  usageLimitDelta: z.strictObject({
    upserts: z.array(z.extend(TeamCredentialUsageLimitDefinitionV1Schema, {
      id: z.optional(z.string().check(z.minLength(1))),
    })),
    deleteIds: z.array(z.string().check(z.minLength(1))),
  }).check(z.superRefine((value, context) => {
    if (new Set(value.deleteIds).size !== value.deleteIds.length) {
      context.addIssue({ code: "custom", path: ['deleteIds'], message: 'values must be unique' });
    }
  })),
}));

const teamCredentialResourceUpdateShape = <T extends z.ZodMiniType>(label: T) => ({
  resourceId: z.string().check(z.minLength(1)), expectedRevision: z.number().check(z.int(), z.nonnegative()),
  enabled: z.optional(z.boolean()),
  quotaVisible: z.optional(z.boolean()),
  displayName: z.optional(label),
  deliveryPolicy: z.optional(TeamCredentialDeliveryPolicyV1Schema),
  sessionUsePolicy: z.optional(TeamCredentialSessionUsePolicyV1Schema),
  brokerPlacement: z.optional(z.nullable(TeamCredentialBrokerPlacementV1Schema)),
  requestPolicy: z.optional(z.nullable(TeamCredentialRequestPolicyV1Schema)),
  /** Omitted fields retain storage values; custodians need not restate masked manager fields. */
  replacement: z.optional(z.partial(z.extend(TeamCredentialResourceReplacementV1Schema, { displayName: label }))),
});

const LEGACY_RESOURCE_PATCH_KEYS = ['enabled', 'displayName', 'deliveryPolicy', 'sessionUsePolicy', 'brokerPlacement', 'requestPolicy'] as const;

/** The legacy patch fields that a complete replacement must not be mixed with. */
function mixedLegacyResourcePatchKeys(value: Readonly<{ replacement?: unknown } & Partial<Record<typeof LEGACY_RESOURCE_PATCH_KEYS[number], unknown>>>) {
  return value.replacement === undefined ? [] : LEGACY_RESOURCE_PATCH_KEYS.filter(key => value[key] !== undefined);
}
const MIXED_LEGACY_PATCH_MESSAGE = 'legacy patch fields cannot be mixed with replacement';

export const TeamCredentialResourceUpdateInputV1Schema = lazyZodSchema(() =>
  z.strictObject(teamCredentialResourceUpdateShape(PrivateLabelStoredV1Schema)).check(z.superRefine((value, context) => {
    for (const key of mixedLegacyResourcePatchKeys(value)) context.addIssue({ code: 'custom', path: [key], message: MIXED_LEGACY_PATCH_MESSAGE });
  })));
/** What only the sharer decides about a share; the captured Account host records it and never sends it to the Home. */
export const TeamCredentialShareInputV1Schema = lazyZodSchema(() => z.strictObject({
  /** Every account of the person's own in a shared pool, switched-off ones too. */
  poolAccountIds: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1))),
  /** Whether recipients whose Account is Plain may receive a readable copy by direct delivery. */
  unencryptedRecipients: z.optional(z.boolean()),
}));
export type TeamCredentialShareInputV1 = z.infer<typeof TeamCredentialShareInputV1Schema>;

/** Sharing an existing share again also names its Team, as the person saw it. */
export const TeamCredentialReshareInputV1Schema = lazyZodSchema(() => z.extend(TeamCredentialShareInputV1Schema, {
  teamId: z.optional(z.nullable(z.string().check(z.minLength(1)))),
}));
export type TeamCredentialReshareInputV1 = z.infer<typeof TeamCredentialReshareInputV1Schema>;

export const TeamCredentialUpdateActionInputV1Schema = lazyZodSchema(() =>
  z.strictObject({ ...teamCredentialResourceUpdateShape(z.union([z.string(), PrivateLabelStoredV1Schema])),
    share: z.optional(TeamCredentialReshareInputV1Schema) }).check(z.superRefine((value, context) => {
    for (const key of mixedLegacyResourcePatchKeys(value)) context.addIssue({ code: 'custom', path: [key], message: MIXED_LEGACY_PATCH_MESSAGE });
  })));
export type TeamCredentialUpdateActionInputV1 = z.infer<typeof TeamCredentialUpdateActionInputV1Schema>;

const TeamCredentialResourcesCursorSchema = lazyZodSchema(() => z.string().check(
  z.minLength(1), z.maxLength(TEAM_CREDENTIAL_RESOURCES_CURSOR_MAX_LENGTH),
));

export const TeamCredentialResourceReadInputV1Schema = lazyZodSchema(() => z.strictObject({
  teamId: z.nullable(z.string().check(z.minLength(1))),
  resourceId: z.optional(z.string().check(z.minLength(1))),
  executionMachineId: z.optional(z.string().check(z.minLength(1))),
  /** Agent/Provider application whose current models are requested. */
  application: z.optional(TeamCredentialProviderApplicationQueryV1Schema),
  /** Current policy offer for a selected Direct or Brokered model. No other model is disclosed by the check. */
  brokerModelId: z.optional(ProviderModelIdSchema),
  /** The Session whose recorded Team model this reads. A computer that runs it with the person's signed start may read only that one. */
  sessionId: z.optional(z.string().check(z.minLength(1))),
  /** Also asks the sharer's computer whether this one resource can be used now, as its owner's page does. */
  observeSource: z.optional(z.literal(true)),
  cursor: z.optional(TeamCredentialResourcesCursorSchema),
  limit: z._default(z.number().check(z.int(), z.minimum(1), z.maximum(100)), 50),
}).check(z.refine(input => input.brokerModelId === undefined || Boolean(input.resourceId && input.application)),
  z.refine(input => input.observeSource === undefined || (input.resourceId !== undefined && input.application === undefined))));
export type TeamCredentialResourceReadInputV1 = z.infer<typeof TeamCredentialResourceReadInputV1Schema>;

export const PlannedSessionTeamCredentialContextV1Schema = z.strictObject({
  primaryTeamId: z.nullable(z.string().check(z.minLength(1))),
  teamVisibilityTeamIds: z.array(z.string().check(z.minLength(1))).check(z.maxLength(128)),
});
export type PlannedSessionTeamCredentialContextV1 = z.infer<typeof PlannedSessionTeamCredentialContextV1Schema>;

/** Account-scoped set read; Team authority is still admitted independently. */
export const TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 = '/v1/teams/credential-resources/entitled/discover';

export const TeamCredentialResourceDiscoverInputV1Schema = lazyZodSchema(() => z.strictObject({
  teamIds: z.array(z.string().check(z.minLength(1))),
  includeAccountShares: z.optional(z.literal(true)),
  /** Finite Action forms may list a brokered Team share that includes its own custodian. */
  includeOwnBrokeredTeamShares: z.optional(z.literal(true)),
  /** Exact selection. An empty Team set lets the Home resolve the selected resources' Teams. */
  resourceIds: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1))),
  executionMachineId: z.optional(z.string().check(z.minLength(1))),
  plannedSession: z.optional(PlannedSessionTeamCredentialContextV1Schema),
  sessionId: z.optional(z.string().check(z.minLength(1))),
  application: z.optional(TeamCredentialProviderApplicationQueryV1Schema),
  /** Each application receives its own projection of the same admitted candidate window. */
  applications: z.optional(z.array(TeamCredentialProviderApplicationQueryV1Schema).check(z.minLength(1))),
  /** Current offer for the selected Direct or Brokered model on one of the named resources. */
  brokerModel: z.optional(z.strictObject({ resourceId: z.string().check(z.minLength(1)), modelId: ProviderModelIdSchema })),
  cursor: z.optional(TeamCredentialResourcesCursorSchema),
  limit: z._default(z.number().check(z.int(), z.minimum(1), z.maximum(100)), 50),
}).check(z.refine(input => !input.application || !input.applications, {
  message: 'Select either a single application or an application set',
}), z.refine(input => !input.brokerModel || Boolean(input.resourceIds?.includes(input.brokerModel.resourceId)
  && (input.application || input.applications)))));
export type TeamCredentialResourceDiscoverInputV1 = z.infer<typeof TeamCredentialResourceDiscoverInputV1Schema>;

export const TeamCredentialResourceListFilterV1Schema = lazyZodSchema(() => z.enum([
  'all',
  'needs_attention',
  'brokered',
  'direct',
  'external_api',
]));

/** Administration-list query. Recipient catalog application selection remains
 * on the separate read input above. */
export const TeamCredentialResourceListInputV1Schema = lazyZodSchema(() => z.union([z.strictObject({
  teamId: z.string().check(z.minLength(1)),
  cursor: z.optional(TeamCredentialResourcesCursorSchema),
  limit: z._default(z.number().check(z.int(), z.minimum(1), z.maximum(100)), 50),
  filter: z._default(TeamCredentialResourceListFilterV1Schema, 'all'),
}), z.extend(TeamCredentialResourceCustodianListInputV1Schema, {
  projection: z.optional(z.literal('sources')),
}), z.extend(TeamCredentialResourceCustodianListInputV1Schema, {
  filter: z.optional(z.literal('brokered')),
  projection: z.literal('broker-permissions'),
  membershipTeamId: z.optional(z.string().check(z.minLength(1))),
  includeAccountShares: z.optional(z.never()),
})]));

export type TeamCredentialResourceListInputV1 = z.infer<typeof TeamCredentialResourceListInputV1Schema>;

export function teamCredentialResourcesQueryKeyV1(
  input: Pick<Extract<TeamCredentialResourceListInputV1, { teamId: string }>, 'teamId' | 'filter'>,
): string {
  return `v1:credential-resources:${input.teamId}:${input.filter}`;
}

export type TeamCredentialResourcesCursorV1 = Readonly<{ id: string }>;

export function encodeTeamCredentialResourcesCursorV1(input: Readonly<{
  queryKey: string;
  id: string;
}>): string {
  return encodeTeamKeysetCursorV1({ queryKey: input.queryKey, parts: [input.id] });
}

export function decodeTeamCredentialResourcesCursorV1(
  value: string,
  queryKey: string,
): Readonly<{ status: 'ok'; cursor: TeamCredentialResourcesCursorV1 }> | Readonly<{ status: 'invalid' }> {
  const decoded = decodeTeamKeysetCursorV1(value, queryKey, TEAM_CREDENTIAL_RESOURCES_CURSOR_MAX_LENGTH);
  if (decoded.status !== 'ok' || decoded.parts.length !== 1) return { status: 'invalid' };
  const id = readTeamKeysetIdV1(decoded.parts[0]);
  return id === null ? { status: 'invalid' } : { status: 'ok', cursor: { id } };
}

export const TeamCredentialResourceGetInputV1Schema = lazyZodSchema(() => z.strictObject({
  resourceId: z.string().check(z.minLength(1), z.maxLength(256)),
  includeAutomationScopes: z.optional(z.literal(true)),
}));

export const TeamCredentialResourceSourcePresentationV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('connected_service'),
    service: QualifiedConnectedAccountServiceRefZodSchema,
  }),
  z.strictObject({
    kind: z.literal('provider'),
    /** Null for a provider the sharer set up by hand: it is current, but no plugin declares it. */
    provider: z.nullable(TeamCredentialProviderPresentationV1Schema),
  }),
  z.strictObject({ kind: z.literal('saved_secret') }),
]));

function teamCredentialBrokerTargetPresentationSchema() {
  return z.strictObject({
    machineId: z.string().check(z.minLength(1)),
    displayName: z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(120))),
    availability: z.enum(['available', 'offline', 'update_required', 'not_verified']),
    reason: z.optional(z.enum(['broker_presence_not_checked', 'broker_presence_unknown'])),
  });
}

function teamCredentialBrokerPoolPresentationSchema() {
  return z.strictObject({
    poolId: z.string().check(z.minLength(1), z.maxLength(256)),
    displayName: z.nullable(MachinePoolPrivateLabelProjectionV1Schema),
    availability: z.enum(['available', 'unavailable', 'not_verified']),
    availableMachineCount: z.nullable(z.number().check(z.int(), z.nonnegative())),
    reason: z.optional(z.enum([
      'source_eligibility_not_checked', 'source_eligibility_unknown', 'broker_presence_unknown', 'pool_not_found',
    ])),
  });
}

export const TeamCredentialBrokerPresentationV1Schema = lazyZodSchema(() => z.strictObject({
  selectedTarget: z.nullable(teamCredentialBrokerTargetPresentationSchema()),
  eligibleTargets: z.array(teamCredentialBrokerTargetPresentationSchema()),
  selectedPool: z.nullable(teamCredentialBrokerPoolPresentationSchema()),
  eligiblePools: z.array(teamCredentialBrokerPoolPresentationSchema()),
}));

/**
 * Operation-specific administration authority for one resource row.
 *
 * This is projected by the Home beside the row it authorized. A client cannot
 * derive these facts from Team role, source identity, enabled state, or the
 * presence of private fields without becoming a second policy owner.
 */
export const TeamCredentialResourceAdministrationCapabilitiesV1Schema = lazyZodSchema(() => z.strictObject({
  manageAudience: z.boolean(),
  managePolicy: z.boolean(),
  manageLimits: z.boolean(),
  updateBrokerPlacement: z.boolean(),
  updateDeliveryPolicy: z._default(z.boolean(), false),
  narrowDisclosure: z.boolean(),
  /** Source custodian consent to widen `brokered_only` to `direct_allowed`.
   * Absent on an older Home is read as not permitted. */
  widenDisclosure: z._default(z.boolean(), false),
  refreshDirectMaterial: z.boolean(),
  disable: z.boolean(),
  enable: z.boolean(),
  delete: z.boolean(),
  /** A viewer who is no manager may see and authorize the External API keys assigned to them.
   * Sent only when true, on the exact resource read. Managers read every key through `managePolicy`. */
  readOwnExternalApiKeys: z.optional(z.literal(true)),
}));

const sourceOwnerDisplayNameV1Schema = lazyZodSchema(() => z._default(
  z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(120))), null,
));

export const TeamCredentialResourceSummaryV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  id: z.string(), teamId: z.nullable(z.string()), custodianAccountId: z.string(),
  /** Human label for the source owner; the stable Account id remains above. */
  sourceOwnerDisplayName: sourceOwnerDisplayNameV1Schema,
  displayName: PrivateLabelReadV1Schema, enabled: z.boolean(), revision: z.number().check(z.int(), z.nonnegative()),
  quotaVisible: z.optional(z.boolean()),
  deliveryPolicy: TeamCredentialDeliveryPolicyV1Schema,
  sessionUsePolicy: TeamCredentialSessionUsePolicyV1Schema,
  /** Exact source lifetime is visible only to its custodian. */
  source: z.nullable(TeamCredentialSourceBindingV1Schema),
  /** Recipient-safe source family shown to every authorized administrator. */
  sourcePresentation: z.nullable(TeamCredentialResourceSourcePresentationV1Schema),
  /** Safe source-owner projection used to keep direct choices truthful. */
  directExportSupport: z._default(z.enum(['supported', 'mixed', 'unsupported']), 'unsupported'),
  directExportFailure: ConnectedAccountDirectExportProjectionV1Schema.shape.directExportFailure,
  usageCapabilities: z.optional(TeamCredentialUsageCapabilitiesV1Schema),
  /** Enabled limits only; detailed evaluation remains owned by the limits API. */
  activeUsageLimitCount: z._default(z.number().check(z.int(), z.nonnegative()), 0),
  requestPolicy: z.nullable(TeamCredentialRequestPolicyV1Schema),
  brokerPlacement: z.nullable(TeamCredentialBrokerPlacementV1Schema),
  allMembersAllowedRoutes: z.nullable(TeamCredentialAllowedRoutesV1Schema),
  /**
   * The complete audience, projected because the audience mutation replaces it
   * whole. Without it an editor could express "add" but never "keep", so every
   * save would silently drop the grants that editor had not been shown.
   *
   * `allMembersDeliveryMode: null` is not an empty audience: it means nobody
   * holds access by default, which is a different fact from having no Group or
   * member grants.
   */
  groupGrants: z.array(TeamCredentialResourceAudienceGrantV1Schema),
  memberGrants: z.array(TeamCredentialResourceMemberGrantV1Schema),
  accountGrants: z.optional(z.array(TeamCredentialResourceAccountGrantV1Schema)),
  automationScopes: z.optional(z.array(TeamCredentialAutomationScopeV1Schema)),
  readiness: TeamCredentialResourceReadinessV1Schema,
  recoveryAction: z.nullable(z.enum([
    'retry',
    'source_owner_action',
    'select_broker',
    'update_required',
    'choose_another_resource',
  ])),
  brokerPresentation: TeamCredentialBrokerPresentationV1Schema,
  // Older Homes do not project operation-specific administration authority.
  // New readers must degrade to no authority rather than reject the otherwise
  // usable row or infer permissions from legacy role/source fields.
  capabilities: z._default(TeamCredentialResourceAdministrationCapabilitiesV1Schema, {
    manageAudience: false,
    managePolicy: false,
    manageLimits: false,
    updateBrokerPlacement: false,
    updateDeliveryPolicy: false,
    narrowDisclosure: false,
    widenDisclosure: false,
    refreshDirectMaterial: false,
    disable: false,
    enable: false,
    delete: false,
  }),
  createdAt: z.string(), updatedAt: z.string(),
}).check(z.superRefine((value, context) => {
  if (value.sourcePresentation === null && value.readiness.kind === 'available') {
    context.addIssue({ code: 'custom', path: ['sourcePresentation'], message: 'An available resource must have a current source presentation' });
  }
}))));

/** Closed manager/source-owner projection; never use it for recipient discovery. */
export const TeamCredentialResourceAdministrationV1Schema = TeamCredentialResourceSummaryV1Schema;

/**
 * What this exact viewer may do with Team credential resources, decided by the
 * Home inside the same read that produced the rows.
 *
 * The Team V1 capability projection deliberately does not carry resource
 * authority, and a client cannot derive it: `custodianAccountId` says who owns a
 * source, not who administers the Team's resources, and a role string withdraws
 * nothing when a membership is suspended or the Team is archived. Projecting it
 * beside the rows is what lets a surface hide a management entry it would only
 * be refused, without becoming a second authority for the same question.
 */
export const TeamCredentialViewerCapabilitiesV1Schema = lazyZodSchema(() => z.strictObject({
  /** May create, edit, re-audience and delete this Team's resources. */
  manageCredentials: z.boolean(),
  /** May offer one of their own owned sources to this Team. */
  offerOwnCredential: z.boolean(),
}));

export const TeamCredentialDirectMaterialStateV1Schema = lazyZodSchema(() => z.enum([
  'never_delivered',
  'preparing',
  'current',
  'stale',
  'revoked',
]));

export const TeamCredentialResourceRecoveryActionV1Schema = lazyZodSchema(() => z.enum([
  'retry',
  'source_owner_action',
  'select_broker',
  'update_required',
  'choose_another_resource',
]));

export const TeamCredentialResourceCatalogEntryV1Schema = lazyZodSchema(() => z.strictObject({
  sharedWithTeamScope: z.optional(ResourceTeamShareScopeV1Schema),
  /** Public human label for recovery; no private source Account identity. */
  sourceOwnerDisplayName: sourceOwnerDisplayNameV1Schema,
  id: z.string(),
  teamId: z.nullable(z.string()),
  displayName: z.nullable(PrivateLabelReadV1Schema),
  resourceRevision: z.number().check(z.int(), z.nonnegative()),
  readiness: TeamCredentialResourceReadinessV1Schema,
  recoveryAction: z.nullable(TeamCredentialResourceRecoveryActionV1Schema),
  mayBroker: z.boolean(),
  mayReceiveDirect: z.boolean(),
  /** Brokered single Account source, eligible for a same-service pool. */
  poolMemberEligible: z.optional(z.literal(true)),
  deliveryPolicy: z.optional(TeamCredentialDeliveryPolicyV1Schema),
  allowedRoutes: z.optional(TeamCredentialAllowedRoutesV1Schema),
  /** Presentation for an unavailable route when no model row can be emitted. */
  deliveryUnavailableReason: z.optional(ProviderErrorCodeV1Schema),
  directMaterialState: TeamCredentialDirectMaterialStateV1Schema,
  /**
   * Retained first-disclosure history for this viewer, separate from the
   * readiness `directMaterialState` describes: present and true only when the
   * Home has recorded a direct delivery to them. Absence means no recorded
   * disclosure, so first direct use still asks (child 06 L10D-R3).
   */
  directDeliveryRecorded: z.optional(z.boolean()),
  sessionUsePolicy: z.nullable(TeamCredentialSessionUsePolicyV1Schema),
  providerModels: z.array(TeamCredentialProviderModelCatalogEntryV1Schema),
  /** Exact, content-free direct Connected Service choices current for this recipient. */
  connectedServiceSelections: z._default(z.array(TeamResourceConnectedServiceSelectionV2Schema), []),
  sourcePresentation: z.nullable(TeamCredentialResourceSourcePresentationV1Schema),
  usageCapabilities: z.optional(TeamCredentialUsageCapabilitiesV1Schema),
  /** Current exhausted broker ceiling for this recipient, without private
   * limit/audience/member identity. */
  usageLimit: z.optional(z.nullable(TeamCredentialUsageLimitDenialV1Schema)),
}).check(z.superRefine((value, context) => {
  if (value.sourcePresentation === null && value.readiness.kind === 'available' && value.providerModels.length === 0) {
    context.addIssue({ code: 'custom', path: ['sourcePresentation'], message: 'An available catalog row must have a current source presentation' });
  }
})));

const TeamCredentialDirectSourceListEntryV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string(),
  teamId: z.nullable(z.string()),
  source: TeamCredentialSourceBindingV1Schema,
}));

export const TeamCredentialResourcePageV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  /** Administration rows: Team managers plus the viewer's own source rows only. */
  resources: z.array(TeamCredentialResourceSummaryV1Schema),
  /** Returned only on explicit custodian source reads. */
  directSources: z.optional(z.array(TeamCredentialDirectSourceListEntryV1Schema)),
  brokerPermissionSources: z.optional(z.array(z.strictObject({
    id: z.string(),
    teamId: z.string(),
    source: z.union([TeamCredentialConnectedAccountSourceBindingV1Schema, TeamCredentialSavedSecretSourceBindingV1Schema]),
  }))),
  teamComputePermissionSources: z.optional(z.array(TeamComputePermissionSourceV1Schema)),
  viewer: TeamCredentialViewerCapabilitiesV1Schema,
  nextCursor: z._default(z.nullable(TeamCredentialResourcesCursorSchema), null),
})));

// The Home offers these selections for submission in Session requests. Keep
// their shape exact here without changing the existing Provider projection reader.
const TeamCredentialResourceEntitledCatalogEntryV1Schema = lazyZodSchema(() => z.safeExtend(
  TeamCredentialResourceCatalogEntryV1Schema,
  {
    connectedServiceSelections: exactAnswerPart(TeamCredentialResourceCatalogEntryV1Schema.shape.connectedServiceSelections),
    providerModels: z.array(z.safeExtend(TeamCredentialProviderModelCatalogEntryV1Schema, {
      selection: exactAnswerPart(TeamCredentialProviderModelSelectionV1Schema),
    })),
  },
));

export const TeamCredentialResourceEntitledPageV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  resources: z.array(TeamCredentialResourceEntitledCatalogEntryV1Schema).check(z.maxLength(100)),
  nextCursor: z._default(z.nullable(TeamCredentialResourcesCursorSchema), null),
})));

export const TeamCredentialResourceMutationResultV1Schema = lazyZodSchema(() => z.strictObject({
  resourceId: z.string(), revision: z.number().check(z.int(), z.nonnegative()),
}));

const TEAM_CREDENTIAL_RESOURCE_ACTIVITY_KINDS_V1 = [
  'resource_created', 'resource_updated', 'resource_deleted', 'audience_changed',
  'direct_delivered', 'limits_changed',
] as const;
const TEAM_CREDENTIAL_EXTERNAL_KEY_ACTIVITY_KINDS_V1 = [
  'external_key_created', 'external_key_revoked',
] as const;

export const TeamCredentialActivityKindV1Schema = lazyZodSchema(() => z.enum([
  ...TEAM_CREDENTIAL_RESOURCE_ACTIVITY_KINDS_V1,
  ...TEAM_CREDENTIAL_EXTERNAL_KEY_ACTIVITY_KINDS_V1,
]));
export type TeamCredentialActivityKindV1 = z.infer<typeof TeamCredentialActivityKindV1Schema>;

export const TeamCredentialResourceActivityReadInputV1Schema = lazyZodSchema(() => z.strictObject({
  resourceId: z.string().check(z.minLength(1), z.maxLength(256)),
  cursor: z.optional(z.string().check(z.minLength(1), z.maxLength(512))),
  limit: z._default(z.number().check(z.int(), z.minimum(1), z.maximum(100)), 50),
}));

export const TeamCredentialResourceActivityEventV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    kind: z.enum(TEAM_CREDENTIAL_RESOURCE_ACTIVITY_KINDS_V1),
    actorDisplayName: z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(120))),
    /** Sealed snapshot bound to the resource display-name identity. */
    subjectDisplayName: PrivateLabelReadV1Schema,
    createdAt: z.string().check(z.iso.datetime({ offset: true })),
  }),
  z.strictObject({
    kind: z.enum(TEAM_CREDENTIAL_EXTERNAL_KEY_ACTIVITY_KINDS_V1),
    actorDisplayName: z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(120))),
    /** A key-label snapshot is bound to this immutable external-key id. */
    externalApiKeyId: TeamCredentialExternalApiKeyIdV1Schema,
    subjectDisplayName: PrivateLabelReadV1Schema,
    createdAt: z.string().check(z.iso.datetime({ offset: true })),
  }),
]));
export type TeamCredentialResourceActivityEventV1 = z.infer<typeof TeamCredentialResourceActivityEventV1Schema>;

export const TeamCredentialResourceActivityPageV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(TeamCredentialResourceActivityEventV1Schema).check(z.maxLength(100)),
  nextCursor: z.nullable(z.string().check(z.minLength(1), z.maxLength(512))),
}));

/**
 * The typed refusals a credential-resource operation may answer with.
 *
 * It is a bare enum, and the reply envelope below is derived from it, so a
 * client transport can recognize this domain's vocabulary the same way it
 * already recognizes Team and Home-governance codes. Without that a real
 * refusal — a stale revision, an uncovered cost limit, a subject who left the
 * Team — reaches a surface as an anonymous failure and loses its recovery.
 */
export const TeamCredentialErrorCodeV1Schema = lazyZodSchema(() => z.enum([
  CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired,
  'invalid_resource_input', 'not_found_or_not_visible', 'forbidden', 'resource_changed',
  'team_authentication_required', 'team_seat_required', 'team_authentication_policy_unavailable',
  'feature_disabled',
  'source_owner_required', 'source_replaced_or_missing', 'invalid_audience',
  'access_only_expiry_unavailable', 'disclosure_not_allowed', 'broker_unavailable', 'broker_operation_unavailable', 'broker_signer_unavailable', 'share_again_required', 'update_required', 'resource_corrupt',
  'resource_not_found', 'resource_forbidden', 'model_not_allowed',
  'member_not_eligible', 'session_policy_incompatible', 'team_context_required', 'team_visibility_required',
  'invalid_limit', 'limit_identity_immutable', 'subject_not_in_team',
  'token_limit_unavailable', 'cost_limit_unavailable', 'team_credential_usage_limit',
  'plugin_declaration_not_found',
]));
export type TeamCredentialErrorCodeV1 = z.infer<typeof TeamCredentialErrorCodeV1Schema>;

export const TeamCredentialResourceDiscoveryPageV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  resources: z.array(TeamCredentialResourceEntitledCatalogEntryV1Schema).check(z.maxLength(100)),
  /** In request application order. All pages share the same candidate cursor. */
  applicationPages: z.optional(z.array(TeamCredentialResourceEntitledPageV1Schema)),
  nextCursor: z.nullable(TeamCredentialResourcesCursorSchema),
  failures: z.array(z.union([
    z.strictObject({
      teamId: z.string().check(z.minLength(1)),
      error: TeamCredentialErrorCodeV1Schema,
    }),
    z.strictObject({
      teamId: z.null(),
      resourceId: z.string().check(z.minLength(1)),
      error: z.literal('model_not_allowed'),
    }),
  ])),
})));
export type TeamCredentialResourceDiscoveryPageV1 = z.infer<typeof TeamCredentialResourceDiscoveryPageV1Schema>;

export const TeamCredentialResourceErrorV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  error: TeamCredentialErrorCodeV1Schema,
  message: z.optional(z.string()),
  externalApiUnavailableReason: z.optional(TeamCredentialExternalApiUnavailableReasonV1Schema),
})));

/**
 * The status each refusal is served with, owned beside the vocabulary so the
 * route that sends it and the client that reads it cannot disagree. It mirrors
 * `registerTeamCredentialResourceRoutes`, which is the one producer.
 */
export function teamCredentialErrorHttpStatusV1(code: TeamCredentialErrorCodeV1): 400 | 403 | 404 | 409 | 503 {
  switch (code) {
    case 'forbidden':
    case 'resource_forbidden':
    case 'model_not_allowed':
    case 'member_not_eligible':
    case 'broker_signer_unavailable':
    case 'share_again_required':
    case 'team_authentication_required':
    case 'team_seat_required':
      return 403;
    case 'not_found_or_not_visible':
    case 'resource_not_found':
    case 'plugin_declaration_not_found':
      return 404;
    case 'resource_changed':
    case 'session_policy_incompatible':
    case 'team_context_required':
    case 'team_visibility_required':
      return 409;
    case 'team_authentication_policy_unavailable':
    case 'feature_disabled':
    case 'broker_operation_unavailable':
      return 503;
    default:
      return 400;
  }
}

export type TeamCredentialViewerCapabilitiesV1 = z.infer<typeof TeamCredentialViewerCapabilitiesV1Schema>;
export type TeamCredentialResourceAdministrationCapabilitiesV1 = z.infer<
  typeof TeamCredentialResourceAdministrationCapabilitiesV1Schema
>;
export type TeamCredentialResourceSummaryV1 = z.infer<typeof TeamCredentialResourceSummaryV1Schema>;
export type TeamCredentialResourceAdministrationV1 = z.infer<typeof TeamCredentialResourceAdministrationV1Schema>;
export type TeamCredentialProviderPresentationV1 = z.infer<typeof TeamCredentialProviderPresentationV1Schema>;
export type TeamCredentialResourceSourcePresentationV1 = z.infer<
  typeof TeamCredentialResourceSourcePresentationV1Schema
>;
export type TeamCredentialResourceRecoveryActionV1 = z.infer<typeof TeamCredentialResourceRecoveryActionV1Schema>;
export type TeamCredentialDirectMaterialStateV1 = z.infer<typeof TeamCredentialDirectMaterialStateV1Schema>;
export type TeamCredentialResourceCatalogEntryV1 = z.infer<typeof TeamCredentialResourceCatalogEntryV1Schema>;

/** Exact resource/service identity, retaining unavailable owner facts when no choice can be offered. */
export function resolveTeamResourceConnectedServiceSelectionV1(input: Readonly<{
  resource: TeamCredentialResourceCatalogEntryV1;
  teamId: string | null;
  selection: TeamResourceConnectedServiceSelectionV2;
  services: readonly Readonly<{ pluginId: string; localId: string }>[];
  retainMissingDirectSelectionForRefusal?: boolean;
}>): TeamResourceConnectedServiceSelectionV2 | null {
  const source = input.resource.sourcePresentation;
  if (input.resource.teamId !== input.teamId || input.resource.id !== input.selection.resourceId
    || source && (source.kind !== 'connected_service'
      || !input.services.some(service => service.pluginId === source.service.pluginId && service.localId === source.service.localId))) return null;
  if (input.selection.deliveryMode === 'direct') {
    const member = input.selection.disclosedMember.service;
    if (!input.services.some(service => service.pluginId === member.pluginId && service.localId === member.localId)
      || source?.kind === 'connected_service' && (source.service.pluginId !== member.pluginId || source.service.localId !== member.localId)) return null;
  }
  if (input.resource.readiness.kind === 'available' && !source) return null;
  const offered = input.resource.connectedServiceSelections.find(selection =>
    areTeamResourceConnectedServiceSelectionsEqual(selection, input.selection));
  // Home omits unusable choices. Retain the requested identity for a refusal only
  // when Home has omitted the choice, and let an explicitly changed choice fail matching.
  const unavailableSource = input.resource.readiness.kind !== 'available' && input.resource.connectedServiceSelections.length === 0;
  const missingDirectSelection = input.retainMissingDirectSelectionForRefusal && input.selection.deliveryMode === 'direct'
    && !input.resource.connectedServiceSelections.some(selection => selection.deliveryMode === 'direct');
  return offered ?? (unavailableSource || missingDirectSelection ? input.selection : null);
}
export type TeamCredentialResourcePageV1 = z.infer<typeof TeamCredentialResourcePageV1Schema>;
export type TeamCredentialResourceListFilterV1 = z.infer<typeof TeamCredentialResourceListFilterV1Schema>;
export type TeamCredentialResourceEntitledPageV1 = z.infer<typeof TeamCredentialResourceEntitledPageV1Schema>;
export type TeamCredentialResourceMutationResultV1 = z.infer<typeof TeamCredentialResourceMutationResultV1Schema>;
export type TeamCredentialResourceActivityPageV1 = z.infer<typeof TeamCredentialResourceActivityPageV1Schema>;
export type TeamCredentialResourceReplacementV1 = z.infer<typeof TeamCredentialResourceReplacementV1Schema>;
export type TeamCredentialResourceUpdateInputV1 = z.infer<typeof TeamCredentialResourceUpdateInputV1Schema>;
export type TeamCredentialResourceAudienceGrantV1 = z.infer<typeof TeamCredentialResourceAudienceGrantV1Schema>;
export type TeamCredentialResourceMemberGrantV1 = z.infer<typeof TeamCredentialResourceMemberGrantV1Schema>;
export type TeamCredentialResourceCreateInputV1 = z.infer<typeof TeamCredentialResourceCreateInputV1Schema>;
export type TeamCredentialResourceAudienceInputV1 = z.infer<typeof TeamCredentialResourceAudienceInputV1Schema>;
export type TeamCredentialResourceActivityReadInputV1 = z.infer<typeof TeamCredentialResourceActivityReadInputV1Schema>;
