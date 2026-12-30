import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ProviderModelDescriptorV1Schema } from '../../models/descriptor.js';
import { ProviderBrokerApplicationBindingV1Schema, type ProviderBrokerSourceApplicationBindingV1 } from '../../providers/brokerApplicationBindingV1.js';
import { ProviderWireProtocolSchema, type ProviderWireProtocol } from '../../providers/capabilities/v1.js';
import { ProviderAgentTargetKeySchema, ProviderLocalIdSchema } from '../../providers/ids.js';
import { buildQualifiedPluginContributionKey } from '../../plugins/contributionIdentity.js';
import { ProviderModelBindingSourceV1Schema } from '../../providers/compatibility/sourceFacts.js';
import { ProviderBindingCompatibilityV1Schema } from '../../providers/compatibility/v1.js';
import { ProviderCompatibilityFingerprintV1Schema } from '../../providers/fingerprints.js';
import { ProviderMergedCatalogRowV1Schema } from '../../providers/catalog/merge.js';
import { SessionTeamCredentialNativeDeliveryV1Schema, type TeamCredentialRouteV1 } from './deliveryV1.js';
import { ProviderErrorCodeV1Schema } from '../../providers/errors.js';

import { TeamCredentialProviderModelSelectionV1Schema } from './providerModelSelectionV1.js';
export { TeamCredentialProviderModelSelectionV1Schema, type TeamCredentialProviderModelSelectionV1 } from './providerModelSelectionV1.js';

const CustomDirectApplicationQueryV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('custom_direct'),
  agentTargetKey: ProviderAgentTargetKeySchema,
  protocol: ProviderWireProtocolSchema,
  endpointTemplateId: z.optional(ProviderLocalIdSchema),
}));

export const TeamCredentialProviderApplicationQueryV1Schema = lazyZodSchema(() => z.union([
  ProviderBrokerApplicationBindingV1Schema, CustomDirectApplicationQueryV1Schema,
]));
export type TeamCredentialProviderApplicationQueryV1 = z.infer<typeof TeamCredentialProviderApplicationQueryV1Schema>;

export const TeamCredentialProviderApplicationV1Schema = lazyZodSchema(() => z.union([
  ProviderBrokerApplicationBindingV1Schema,
  z.extend(CustomDirectApplicationQueryV1Schema, { endpointTemplateId: ProviderLocalIdSchema }),
]));
export type TeamCredentialProviderApplicationV1 = z.infer<typeof TeamCredentialProviderApplicationV1Schema>;

export function projectCustomDirectTeamCredentialApplicationsV1(input: Readonly<{
  agentTargetKey: string;
  acceptedProtocols: readonly ProviderWireProtocol[];
}>): readonly TeamCredentialProviderApplicationQueryV1[] {
  return [...new Set(input.acceptedProtocols)].map(protocol => ({
    kind: 'custom_direct', agentTargetKey: input.agentTargetKey, protocol,
  }));
}

/** Matches a source-owned application to either a protocol query or a selected endpoint. */
export function matchesTeamCredentialProviderApplicationV1(
  query: TeamCredentialProviderApplicationQueryV1 | ProviderBrokerSourceApplicationBindingV1,
  exact: TeamCredentialProviderApplicationV1 | ProviderBrokerSourceApplicationBindingV1,
): boolean {
  if (query.agentTargetKey !== exact.agentTargetKey || query.protocol !== exact.protocol
    || (query.endpointTemplateId !== undefined && query.endpointTemplateId !== exact.endpointTemplateId)) return false;
  return 'kind' in query ? 'kind' in exact : 'implementationIdentity' in exact
    && buildQualifiedPluginContributionKey(query.implementationIdentity) === buildQualifiedPluginContributionKey(exact.implementationIdentity);
}

export function teamCredentialProviderApplicationKeyV1(application: TeamCredentialProviderApplicationQueryV1): string {
  return JSON.stringify([application.agentTargetKey, application.protocol, application.endpointTemplateId,
    'kind' in application ? application.kind : buildQualifiedPluginContributionKey(application.implementationIdentity)]);
}

export const TeamCredentialProviderModelCatalogEntryV1Schema = lazyZodSchema(() => z.strictObject({
  selection: TeamCredentialProviderModelSelectionV1Schema,
  descriptor: ProviderModelDescriptorV1Schema,
  /** Exact source-owned application capable of serving this model. */
  application: TeamCredentialProviderApplicationV1Schema,
  sourceFacts: z.optional(ProviderModelBindingSourceV1Schema),
  /** Catalog evidence is presentation, independent of route readiness or consent.
   * Older producers omit these facts; absence never implies verification. */
  sources: z.optional(ProviderMergedCatalogRowV1Schema.shape.sources),
  confidence: z.optional(ProviderMergedCatalogRowV1Schema.shape.confidence),
  /** Source-reported state is presentation only; the worker derives admission. */
  compatibility: z.optional(z.strictObject({
    result: ProviderBindingCompatibilityV1Schema,
    compatibilityFingerprint: ProviderCompatibilityFingerprintV1Schema,
    confirmed: z.boolean(),
  })),
  /** Opaque current source/catalog identity. It contains no source-private data. */
  sourceRevision: z.string().check(z.minLength(1), z.maxLength(512)),
  nativeSource: z.optional(z.strictObject({
    providerTicket: SessionTeamCredentialNativeDeliveryV1Schema.shape.providerTicket,
  })),
  /** Opaque recipient-safe witness for current private direct material. */
  direct: z.optional(z.nullable(z.strictObject({
    sourceMemberKey: z.string().check(z.minLength(1), z.maxLength(512)),
    sourceVersion: z.string().check(z.minLength(1), z.maxLength(512)),
  }))),
  availability: z.enum(['available', 'source_owner_required', 'resource_corrupt', 'policy_denied']),
  /** Exact worker/custodian refusal for this presentation, never install authority. */
  deliveryUnavailableReason: z.optional(ProviderErrorCodeV1Schema),
}).check(z.superRefine((value, context) => {
  if (value.selection.modelId !== value.descriptor.id) {
    context.addIssue({ code: 'custom', path: ['descriptor', 'id'], message: 'Descriptor must identify the selected canonical model' });
  }
  if ('kind' in value.application && value.selection.deliveryMode !== 'direct') {
    context.addIssue({ code: 'custom', path: ['application'], message: 'Custom applications require Direct delivery' });
  }
  if (value.selection.agentTargetKey !== value.application.agentTargetKey) {
    context.addIssue({ code: 'custom', path: ['application', 'agentTargetKey'], message: 'Application must target the selected Agent' });
  }
})));

export type TeamCredentialProviderModelCatalogEntryV1 = z.infer<typeof TeamCredentialProviderModelCatalogEntryV1Schema>;

/** A route has an automatic model only when its available rows offer one distinct model ID. */
export function readSoleAvailableTeamCredentialProviderModelIdV1(
  rows: readonly TeamCredentialProviderModelCatalogEntryV1[],
  deliveryMode: TeamCredentialRouteV1,
): string | undefined {
  return readAvailableDefaultModelId(rows, deliveryMode);
}

export function readDefaultBrokeredPoolModelIdV1(
  rows: readonly TeamCredentialProviderModelCatalogEntryV1[],
  preferredModelId?: string,
): string | undefined {
  return readAvailableDefaultModelId(rows, 'brokered', preferredModelId);
}

function readAvailableDefaultModelId(
  rows: readonly TeamCredentialProviderModelCatalogEntryV1[],
  deliveryMode: TeamCredentialRouteV1,
  preferredModelId?: string,
): string | undefined {
  const modelIds = new Set(rows.filter(row => row.availability === 'available' && row.selection.deliveryMode === deliveryMode)
    .map(row => row.selection.modelId));
  if (preferredModelId && modelIds.has(preferredModelId)) return preferredModelId;
  return modelIds.size === 1 ? modelIds.values().next().value : undefined;
}
