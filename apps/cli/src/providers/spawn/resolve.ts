import { MODEL_NOT_IN_PROVIDER_LIST_CAUSE } from '@/providers/lifecycle/presentProviderCliRefusal';
import { SessionModelRefSchema, readSessionModelRefProviderConnectionId, readSessionModelSelectionProviderConnectionId, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { AgentProviderRequirementsV1Schema } from '@happier-dev/protocol/providers/compatibility/v1';
import { SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { createProviderBindingSecurityFingerprintV1, createProviderObservationAuthorizationFingerprintV1, createProviderManagedProbeRequestFingerprintV1, createProviderProbeRequestFingerprintV1, createProviderUsageRequestFingerprintV1, createProviderEndpointSetFingerprintV1, resolveProviderUsageRequestTargetV1 } from '@happier-dev/protocol/providers/securityFingerprintsV1';
import { isProviderDestinationGrantFingerprintV2 } from '@happier-dev/protocol/providers/fingerprints';
import { createProviderErrorV1, providerBindingIncompatibilityCodeV1 } from '@happier-dev/protocol/providers/errors';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { ProviderModelLoadAuthorization } from '../modelManagement/load';
import type { admitRuntimeProviderSavedSecret } from './runtimeCredential';
import { createSavedSecretMaterializerFromSnapshotV1 } from '@/settings/secrets/savedSecretCatalog';
import { mergeProviderCatalogV1, resolveProviderCatalogReferenceV1 } from '@happier-dev/protocol/providers/catalog/merge';
import { assessProviderEndpoint, normalizeProviderEndpointUrlSyntax } from '@happier-dev/protocol/providers/safety/url';
import { readConfiguredProviderRequestRoutingV1, resolveProviderRequestRoutingFormatV1 } from '@happier-dev/protocol/providers/requestRoutingV1';
import { resolveProviderGrantV1 } from '@happier-dev/protocol/providers/settings/operationsV1';
import type { AssessedProviderEndpoint } from '@happier-dev/protocol';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readOwnRecordValue } from '@happier-dev/protocol/providers/ownRecordValue';
import type { ProviderSettingsReadResultV1 } from '@happier-dev/protocol';
import { ProviderModelDescriptorV1Schema, resolveModelDisplayName } from '@happier-dev/protocol/models/descriptor';
import { createProviderManagedRuntimeBindingEqualityKeyV1, resolveProviderManagedRuntimeFromContributionV1 } from '@happier-dev/protocol/providers/contributions';
import { ProviderCredentialTransportAmbiguityErrorV1, resolveProviderBindingDeclarationCompatibilityV1, selectProviderRuntimeCredentialTransportV1 } from '@happier-dev/protocol/providers/binding-compatibility';
import type { AgentProviderRequirementsV1, ProviderBindingAuthorizationTicketV1, ProviderCredentialTransportV1, ProviderErrorV1, ProviderModelLoadDescriptorV1, ProviderModelDescriptorV1, ProviderSettingsV1, ProviderObservationAuthorizationFingerprintV1, ProviderProbeRequestFingerprintV1, ResolvedProviderManagedRuntimeDeclarationV1, QualifiedConnectedAccountPurposeBindingsV1, SessionProviderBindingMetadataV1 } from '@happier-dev/protocol';
import type {
  AgentProviderBindingAdapter,
  AgentProviderBindingPrepared,
  AgentProviderBindingResolvedFacts,
} from '@happier-dev/plugin-sdk/agents/runtime';

import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import type { SavedSecretCatalogResourceInputV1, SavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';
import {
  prepareLeasedAgentProviderBinding,
  readLeasedAgentProviderBindingAdapter,
} from '@/plugins/runtime/providerBindings/adapter';

import {
  resolveProviderConnectionForMachine,
  resolveProviderConnectionForMachineFromSettingsRead,
} from '../registry/resolve';
import type {
  ProviderContributionRegistryView,
  ProviderEndpointDnsEvidence,
  ResolvedProviderConnectionEndpoint,
  ResolvedProviderConnectionRecord,
} from '../registry/types';
import { resolveProviderDispatchEndpoint } from '../registry/dnsEvidence';
import { ProviderOperationAbandonedError, type ProviderOperationLifetime } from '../operationLifetime';
import { providerConnectionResolutionError } from '../registry/resolutionError';
export { providerConnectionResolutionError } from '../registry/resolutionError';
import {
  resolveProviderCredentialReference,
  providerCredentialReferenceFingerprint,
  type ProviderCredentialReference,
  type ProviderProbeHostCredentialReference,
} from './credentials';
import { mintProviderBindingAuthorizationTicket } from './ticket';
import type { ProviderProbeAuthorizationRequest } from '../probe/authorization';
import { resolveProviderModelLoadTarget, resolveProviderSourceFacts, type ResolvedProviderSourceFacts } from '../registry/sourceFacts';
import { resolveProviderModelCompatibility } from '../catalog/compatibility';
import type {
  ResolvedManagedProviderRuntime,
  ResolvedContributionRegistry,
  ResolvedProviderContribution,
} from '@/plugins/projection/registry/types';
import { projectProviderRuntimeBindingBasis } from './runtimeBindingBasis';
import { isRemoteProviderGatewayPlacement } from '../managed/gatewayPlacement';
import { readProviderModelNameCatalog } from '../registry/contributions';
import { canAgentApplyProviderReasoningEffort, readProviderReasoningEffortOption, projectProviderModelReasoningForAgent } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import type { AcpConfigOptionOverridesV1 } from '@happier-dev/protocol/sessions/metadata/overrides';

export function selectProviderSpawnRoleModels(input: Readonly<{
  adapter?: Pick<AgentProviderBindingAdapter, 'modelRoles'>;
  configuredModels?: AgentProviderBindingResolvedFacts['roleModels'];
}>): AgentProviderBindingResolvedFacts['roleModels'] {
  const roles = input.adapter?.modelRoles;
  if (!roles?.length) return undefined;
  return Object.fromEntries(roles.flatMap(({ id }) => {
    const modelId = input.configuredModels && readOwnRecordValue(input.configuredModels, id);
    return modelId === undefined ? [] : [[id, modelId]];
  }));
}

export type ManagedProviderBindingAuthorizationFacts = Readonly<{
  v: 1;
  agentTargetKey: string;
  selection: AgentProviderBindingResolvedFacts['selection'];
  roleModels?: AgentProviderBindingResolvedFacts['roleModels'];
  modelSettings?: AgentProviderBindingResolvedFacts['modelSettings'];
  contributionKey: string;
  endpoint: Readonly<{
    endpointTemplateId: string;
    protocol: AgentProviderBindingResolvedFacts['endpoint']['protocol'];
    publicHeaders: Readonly<Record<string, string>>;
  }>;
  runtimeCredentialTransport: ProviderCredentialTransportV1 | null;
  compatibilityFingerprint: string;
}>;

type ProviderSpawnAuthorizationBase = Readonly<{
  ticket: ProviderBindingAuthorizationTicketV1;
  bindingSecurityFingerprint: string;
  observationAuthorizationFingerprint: string;
  prepared: AgentProviderBindingPrepared;
  support: AgentProviderRequirementsV1;
  adapterVersion: number;
  sessionBindingMetadata: SessionProviderBindingMetadataV1;
}>;

export type ProviderSpawnAuthorization = ProviderSpawnAuthorizationBase & Readonly<
  | {
      deployment: Readonly<{ kind: 'external' }>;
      binding: AgentProviderBindingResolvedFacts;
      credentialReference: Exclude<ProviderCredentialReference, { kind: 'team_direct' }>;
      authorizeDestination?: ProviderDispatchGrantAuthorization;
    }
  | {
      deployment: Readonly<{
        kind: 'managedLocal';
        gatewayPlacement?: import('@happier-dev/protocol/providers/connections/v1').ProviderGatewayPlacementV1;
        contribution: ResolvedProviderContribution;
        implementation: Readonly<
          Omit<
            Extract<
              ResolvedProviderConnectionRecord['deployment'],
              { kind: 'managedLocal' }
            >,
            'purposeBindingIntents'
          > & {
            runtime: ResolvedManagedProviderRuntime;
            purposeBindings: QualifiedConnectedAccountPurposeBindingsV1;
          }
        >;
      }>;
      binding: ManagedProviderBindingAuthorizationFacts;
      credentialReference: Readonly<{ kind: 'none' }>;
    }
>;

export type ProviderSpawnAuthorizationResult =
  | Readonly<{ ok: true; authorization: ProviderSpawnAuthorization }>
  | Readonly<{ ok: false; error: ProviderErrorV1 }>;

/** Only opaque legacy Machine grants bind DNS evidence. Destination-only grants
 * retain their admission; the transport separately assesses the actual dial. */
type ProviderDispatchGrantAuthorization = (destination: AssessedProviderEndpoint) =>
  Readonly<{ ok: true } | { ok: false; error: ProviderErrorV1 }>;

/** Consent for one Machine covers its exact origin, public or local. Consent for all Machines covers public addresses only. */
export function refuseProviderDispatchDestination(
  destination: AssessedProviderEndpoint,
  admittedUrl: string,
  admittedScope: AssessedProviderEndpoint['scope'],
  context: Readonly<{ connectionId: ResolvedProviderConnectionRecord['connectionId']; machineId: string }>,
): ProviderErrorV1 | null {
  if (destination.origin !== new URL(admittedUrl).origin) return createProviderErrorV1('provider_authorization_changed', context);
  // The configured name led to a private address: only this Machine's own consent can cover it.
  return admittedScope === 'machine' || destination.scope === 'account'
    ? null : createProviderErrorV1('provider_not_enabled_on_machine', context);
}

export function captureProviderDispatchGrantAuthorization(input: Readonly<{
  record: ResolvedProviderConnectionRecord;
  providerSettings: ProviderSettingsV1;
  endpointTemplateId: string | null;
}>): ProviderDispatchGrantAuthorization {
  const machineGrant = input.record.authorization.authorized && input.record.authorization.grantKind === 'machine'
    ? input.providerSettings.machineGrants.find(grant => grant.connectionId === input.record.connectionId && grant.machineId === input.record.machineId)
    : undefined;
  if (!machineGrant || isProviderDestinationGrantFingerprintV2(machineGrant.connectionSecurityFingerprint)) {
    return () => ({ ok: true });
  }
  return destination => {
    const endpointFacts = {
      endpoints: input.record.endpoints.map(endpoint => {
        const resolvedAddresses = endpoint.endpointTemplateId === input.endpointTemplateId
          ? destination.resolvedAddresses : endpoint.resolvedAddresses;
        return { endpointTemplateId: endpoint.endpointTemplateId,
          endpoint: assessProviderEndpoint(endpoint.normalizedUrl, {
          purpose: 'configuration', privateNetworkConfirmed: true,
          ...(endpoint.endpointTemplateId === input.endpointTemplateId || resolvedAddresses.length ? { resolvedAddresses } : {}),
          ...(input.record.scope === 'machine' ? { configurationScope: 'machine' as const } : {}),
          }),
        };
      }),
    };
    const grant = resolveProviderGrantV1(input.providerSettings, { scope: input.record.scope,
      connectionId: input.record.connectionId, machineId: input.record.machineId,
      connectionSecurityFingerprint: input.record.connectionSecurityFingerprint, endpointSetFingerprint: input.record.endpointSetFingerprint,
      ...(input.record.legacyGrantFingerprints ? { legacyGrantFingerprints: {
        connectionSecurityFingerprint: input.record.legacyGrantFingerprints.connectionSecurityFingerprint,
        endpointSetFingerprint: createProviderEndpointSetFingerprintV1(endpointFacts),
      } } : {}),
    });
    return grant.authorized ? { ok: true } : { ok: false,
      error: createProviderErrorV1(grant.errorCode, { connectionId: input.record.connectionId, machineId: input.record.machineId }) };
  };
}

export type ProviderDispatchAssessment =
  | Readonly<{ ok: true; destination: AssessedProviderEndpoint; addresses: readonly string[] }>
  | Readonly<{ ok: false; error: ProviderErrorV1 }>;

/**
 * The one dispatch check before a Provider request dials: resolve and assess
 * the actual destination, require it to match the admitted origin and scope,
 * and apply the grant. Callers dial only the returned addresses.
 */
export async function assessProviderDispatch(input: Readonly<{
  record: ResolvedProviderConnectionRecord;
  providerSettings: ProviderSettingsV1;
  endpoint: ResolvedProviderConnectionEndpoint;
  lifetime: ProviderOperationLifetime;
  resolveAddresses?: (hostname: string) => Promise<readonly string[]>;
}>): Promise<ProviderDispatchAssessment> {
  const context = { connectionId: input.record.connectionId, machineId: input.record.machineId };
  let destination: AssessedProviderEndpoint;
  try {
    destination = await resolveProviderDispatchEndpoint(input.endpoint.normalizedUrl, input.lifetime, input.resolveAddresses);
  } catch (error) {
    if (error instanceof ProviderOperationAbandonedError) throw error;
    return { ok: false, error: createProviderErrorV1('provider_endpoint_unreachable', {
      ...context, failureCause: projectActionFailureCauseV1(error, 'providers.dispatch.resolve_host') }) };
  }
  const refusal = refuseProviderDispatchDestination(destination, input.endpoint.normalizedUrl, input.record.scope, context);
  if (refusal) return { ok: false, error: refusal };
  const granted = captureProviderDispatchGrantAuthorization({ record: input.record, providerSettings: input.providerSettings,
    endpointTemplateId: input.endpoint.endpointTemplateId })(destination);
  return granted.ok ? { ok: true, destination, addresses: destination.resolvedAddresses } : granted;
}

export type ProviderExternalProbeHostAuthorizationTicket = Readonly<{
  authorizeDestination?: ProviderDispatchGrantAuthorization;
  deployment?: 'external';
  connectionId: ProviderBindingAuthorizationTicketV1['connectionId'];
  connectionRevision: number;
  machineId: string;
  connectionSecurityFingerprint: string;
  endpointSetFingerprint: string;
  grantFingerprint: string;
  connectionScope: 'account' | 'machine';
  endpointTemplateId: string;
  endpointUrl: string;
  protocol: ProviderProbeAuthorizationRequest['protocol'];
  probeRequestFingerprint: ProviderProbeRequestFingerprintV1;
  selectedSecretBindingId: string | null;
  selectedSecretRecordFingerprint: string | null;
  /** Usage requests bind their selected transport independently of inference. */
  usageAuthorization?: Readonly<{ sourceId: string; observationAuthorizationFingerprint: ProviderObservationAuthorizationFingerprintV1 }>;
}>;

export type ProviderManagedProbeHostAuthorizationTicket = Readonly<{
  deployment: 'managedLocal';
  connectionId: ProviderBindingAuthorizationTicketV1['connectionId'];
  connectionRevision: number;
  machineId: string;
  connectionSecurityFingerprint: string;
  endpointSetFingerprint: string;
  grantFingerprint: string;
  connectionScope: 'machine';
  contributionKey: string;
  implementationIdentity: Readonly<{ pluginId: string; localId: string }>;
  managedRuntime: ResolvedProviderManagedRuntimeDeclarationV1;
  purposeBindings: QualifiedConnectedAccountPurposeBindingsV1;
  endpointTemplateId: string;
  protocol: ProviderProbeAuthorizationRequest['protocol'];
  sourceRegistryVersion: string;
  path: string;
  parser: Extract<ProviderProbeAuthorizationRequest, { deployment: 'managedLocal' }>['parser'];
  probeRequestFingerprint: ProviderProbeRequestFingerprintV1;
}>;

export type ProviderProbeHostAuthorizationTicket =
  | ProviderExternalProbeHostAuthorizationTicket
  | ProviderManagedProbeHostAuthorizationTicket;

export type ProviderProbeHostAuthorizationResult =
  | Readonly<{
      ok: true;
      ticket: ProviderProbeHostAuthorizationTicket;
      observationAuthorizationFingerprint: ProviderObservationAuthorizationFingerprintV1;
      credentialRef: ProviderProbeHostCredentialReference | null;
    }>
  | Readonly<{ ok: false; error: ProviderErrorV1 }>;

export type ProviderModelLoadHostRequest = Readonly<{
  connectionId: string;
  machineId: string;
  modelId: string;
}>;

export type ProviderModelLoadHostAuthorizationTicket = Readonly<{
  authorizeDestination?: ProviderDispatchGrantAuthorization;
  connectionId: ProviderBindingAuthorizationTicketV1['connectionId'];
  connectionRevision: number;
  machineId: string;
  modelId: string;
  connectionSecurityFingerprint: string;
  endpointSetFingerprint: string;
  grantFingerprint: string;
  connectionScope: 'account' | 'machine';
  endpointTemplateId: string;
  endpointUrl: string;
  protocol: ProviderCredentialTransportV1['protocols'][number];
  descriptor: ProviderModelLoadDescriptorV1;
  selectedSecretBindingId: string | null;
  selectedSecretRecordFingerprint: string | null;
}>;

export type ProviderModelLoadHostAuthorizationResult =
  | Readonly<{ status: 'unavailable' }>
  | Readonly<{ status: 'error'; error: ProviderErrorV1 }>
  | Readonly<{
      status: 'authorized';
      authorization: ProviderModelLoadAuthorization<ProviderModelLoadHostAuthorizationTicket, ProviderProbeHostCredentialReference>;
    }>;

export type ResolveProviderSpawnAuthorizationInput = Readonly<{
  selection: SessionModelSelection;
  /** Requested launch overrides only; inherited/default configuration is normalized by the runtime. */
  sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
  machineId: string;
  /** Exact persisted backend target identity (for example `backend:codex`). */
  agentTargetKey: string;
  /** Runtime/catalog agent id used only to look up the executable adapter. */
  agentId: string;
  accountSettings: unknown;
  savedSecretResources?: readonly SavedSecretCatalogResourceInputV1[];
  savedSecretMaterializer: SavedSecretMaterializerV1;
  providerSettings: ProviderSettingsV1;
  /** Current Team source identity supplied by its owning resource admission. */
  teamCredentialResource?: Parameters<typeof resolveProviderModelCompatibility>[0]['teamCredentialResource'];
  registry: ProviderContributionRegistryView;
  dnsEvidenceByEndpointUrl: ProviderEndpointDnsEvidence;
  requiresMachineGrant?: boolean;
  localCandidateUrlsByConnectionId?: Parameters<typeof resolveProviderConnectionForMachine>[0]['localCandidateUrlsByConnectionId'];
  lease: PluginRuntimeRegistryLease;
  /** Exact selected-model descriptor from the current runtime catalog snapshot. */
  runtimeModelDescriptor?: ProviderModelDescriptorV1;
  /** Helper descriptors from the same current authorized catalog observation. */
  runtimeAdditionalModelDescriptors?: readonly ProviderModelDescriptorV1[];
  /** True when the exact current catalog has a successful snapshot, including an empty one. */
  runtimeCatalogSnapshotExists?: boolean;
  managedPurposeBindingSnapshot?: QualifiedConnectedAccountPurposeBindingsV1;
  /** Exact current activation-owned runtime acquired by the runtime registry. */
  managedProviderRuntime?: ResolvedManagedProviderRuntime;
}>;

function managedPurposeBindingSnapshotMatchesDeclarations(input: Readonly<{
  implementationIdentity: Readonly<{ pluginId: string; localId: string }>;
  connectedAccounts: readonly Readonly<{
    purpose: string;
    service: Readonly<{ pluginId: string; localId: string }>;
    required?: boolean;
  }>[];
  snapshot: QualifiedConnectedAccountPurposeBindingsV1;
}>): boolean {
  const bindings = input.snapshot.bindings;
  const declarationsByPurpose = new Map(
    input.connectedAccounts.map((declaration) => [
      declaration.purpose,
      declaration,
    ]),
  );
  if (declarationsByPurpose.size !== input.connectedAccounts.length) return false;
  const seen = new Set<string>();
  for (const binding of bindings) {
    const key = JSON.stringify(binding.purpose);
    if (
      seen.has(key)
      || binding.purpose.consumer.pluginId !== input.implementationIdentity.pluginId
      || binding.purpose.consumer.localId !== input.implementationIdentity.localId
    ) {
      return false;
    }
    seen.add(key);
    const declaration = declarationsByPurpose.get(binding.purpose.purpose);
    const targetService = binding.target.kind === 'account'
      ? binding.target.account.service
      : binding.target.service;
    if (
      !declaration
      || declaration.service.pluginId !== targetService.pluginId
      || declaration.service.localId !== targetService.localId
    ) {
      return false;
    }
  }
  return input.connectedAccounts.every((declaration) => (
    declaration.required !== true
    || bindings.some((binding) => binding.purpose.purpose === declaration.purpose)
  ));
}

export function resolveProviderProbeAuthorization(input: Readonly<{
  request: ProviderProbeAuthorizationRequest;
  accountSettingsScopeKey?: string;
  accountSettings: unknown;
  savedSecretResources?: readonly SavedSecretCatalogResourceInputV1[];
  savedSecretMaterializer: SavedSecretMaterializerV1;
  providerSettings: ProviderSettingsV1;
  /** A caller-owned point-in-time parse for one bulk Provider projection. */
  settingsRead?: ProviderSettingsReadResultV1;
  registry: ProviderContributionRegistryView;
  dnsEvidenceByEndpointUrl: ProviderEndpointDnsEvidence;
  localCandidateUrlsByConnectionId?: ResolveProviderSpawnAuthorizationInput['localCandidateUrlsByConnectionId'];
  managedPurposeBindingSnapshot?: QualifiedConnectedAccountPurposeBindingsV1;
}>): ProviderProbeHostAuthorizationResult {
  const settingsRead = input.settingsRead ?? { settings: input.providerSettings, diagnostics: [] };
  const providerSettings = settingsRead.settings;
  const resolution = resolveProviderConnectionForMachineFromSettingsRead({
    connectionId: input.request.connectionId,
    machineId: input.request.machineId,
    registry: input.registry,
    dnsEvidenceByEndpointUrl: input.dnsEvidenceByEndpointUrl,
    ...(input.localCandidateUrlsByConnectionId
      ? { localCandidateUrlsByConnectionId: input.localCandidateUrlsByConnectionId }
      : {}),
  }, settingsRead);
  if (resolution.status !== 'resolved') {
    return { ok: false, error: providerConnectionResolutionError(resolution, input.request.machineId) };
  }
  const record = resolution.record;
  const context = { connectionId: record.connectionId, machineId: input.request.machineId };
  if (!record.authorization.authorized) {
    return { ok: false, error: createProviderErrorV1(record.authorization.errorCode, context) };
  }
  if (input.request.deployment === 'managedLocal') {
    const placement = record.connection.gatewayPlacement;
    if (isRemoteProviderGatewayPlacement(placement, input.request.machineId)) {
      return { ok: false, error: createProviderErrorV1('provider_not_enabled_on_machine', context) };
    }
    const managedPurposeBindingSnapshot =
      input.managedPurposeBindingSnapshot;
    const contribution = record.source.kind === 'contribution'
      ? input.registry.providersByContributionKey.get(record.source.contributionKey)
      : undefined;
    const sourceRegistryVersion = contribution
      && 'sourceRegistryVersion' in contribution.definition.catalog
      ? contribution.definition.catalog.sourceRegistryVersion
      : undefined;
    const endpointTemplate = record.source.kind === 'contribution'
      ? record.source.definition.endpointTemplates.find(
          (candidate) => candidate.id === input.request.endpointTemplateId,
        )
      : undefined;
    const declaredProbe = record.source.kind === 'contribution'
      && 'probes' in record.source.definition.catalog
      ? record.source.definition.catalog.probes.find((candidate) => (
          candidate.endpointTemplateId === input.request.endpointTemplateId
          && candidate.path === input.request.path
          && candidate.parser === input.request.parser
        ))
      : undefined;
    const contributionManagedRuntime = contribution?.definition.managedRuntime
      ? resolveProviderManagedRuntimeFromContributionV1({
          implementationIdentity: contribution.identity,
          definition: { ...contribution.definition, managedRuntime: contribution.definition.managedRuntime },
          connectedAccountDeclarations: contribution.connectedAccountDeclarations,
        })
      : null;
    if (
      record.deployment.kind !== 'managedLocal'
      || record.scope !== 'machine'
      || record.source.kind !== 'contribution'
      || !contribution
      || !contribution.definition.managedRuntime
      || !contributionManagedRuntime
      || sourceRegistryVersion === undefined
      || !endpointTemplate
      || !declaredProbe
      || input.request.sourceRegistryVersion !== sourceRegistryVersion
      || endpointTemplate.protocol !== input.request.protocol
      || !record.deployment.managedRuntime.endpointTemplateIds.includes(
        endpointTemplate.id,
      )
      || !managedPurposeBindingSnapshot
      || !managedPurposeBindingSnapshotMatchesDeclarations({
        implementationIdentity: record.deployment.implementationIdentity,
        connectedAccounts:
          record.deployment.managedRuntime.connectedAccounts ?? [],
        snapshot: managedPurposeBindingSnapshot,
      })
    ) {
      return {
        ok: false,
        error: createProviderErrorV1('provider_probe_authorization_invalid', context),
      };
    }
    const requestManagedBindingKey =
      createProviderManagedRuntimeBindingEqualityKeyV1({
        implementationIdentity: input.request.implementationIdentity,
        managedRuntime: input.request.managedRuntime,
        purposeBindings: input.request.purposeBindings,
      });
    const recordManagedBindingKey =
      createProviderManagedRuntimeBindingEqualityKeyV1({
        implementationIdentity: record.deployment.implementationIdentity,
        managedRuntime: record.deployment.managedRuntime,
        purposeBindings: input.request.purposeBindings,
      });
    const contributionManagedBindingKey =
      createProviderManagedRuntimeBindingEqualityKeyV1({
        implementationIdentity: contribution.identity,
        managedRuntime: contributionManagedRuntime,
        purposeBindings: input.request.purposeBindings,
      });
    const snapshotManagedBindingKey =
      createProviderManagedRuntimeBindingEqualityKeyV1({
        implementationIdentity: record.deployment.implementationIdentity,
        managedRuntime: record.deployment.managedRuntime,
        purposeBindings: managedPurposeBindingSnapshot,
      });
    if (
      recordManagedBindingKey !== requestManagedBindingKey
      || contributionManagedBindingKey !== requestManagedBindingKey
      || snapshotManagedBindingKey !== requestManagedBindingKey
    ) {
      return {
        ok: false,
        error: createProviderErrorV1('provider_probe_authorization_invalid', context),
      };
    }
    const expectedProbeRequestFingerprint = createProviderManagedProbeRequestFingerprintV1({
      implementationIdentity: record.deployment.implementationIdentity,
      managedRuntime: record.deployment.managedRuntime,
      purposeBindings: input.request.purposeBindings,
      endpointTemplateId: endpointTemplate.id,
      protocol: endpointTemplate.protocol,
      sourceRegistryVersion,
      method: 'GET',
      path: declaredProbe.path,
      parser: declaredProbe.parser,
      publicHeaders: endpointTemplate.publicHeaders ?? {},
    });
    if (input.request.probeRequestFingerprint !== expectedProbeRequestFingerprint) {
      return {
        ok: false,
        error: createProviderErrorV1('provider_probe_authorization_invalid', context),
      };
    }
    return {
      ok: true,
      ticket: {
        deployment: 'managedLocal',
        connectionId: record.connectionId,
        connectionRevision: record.connection.revision,
        machineId: input.request.machineId,
        connectionSecurityFingerprint: record.connectionSecurityFingerprint,
        endpointSetFingerprint: record.endpointSetFingerprint,
        grantFingerprint: record.authorization.grantFingerprint,
        connectionScope: 'machine',
        contributionKey: record.source.contributionKey,
        implementationIdentity: record.deployment.implementationIdentity,
        managedRuntime: record.deployment.managedRuntime,
        purposeBindings: input.request.purposeBindings,
        endpointTemplateId: endpointTemplate.id,
        protocol: endpointTemplate.protocol,
        sourceRegistryVersion,
        path: declaredProbe.path,
        parser: declaredProbe.parser,
        probeRequestFingerprint: expectedProbeRequestFingerprint,
      },
      observationAuthorizationFingerprint:
        createProviderObservationAuthorizationFingerprintV1({
          accountSettingsScopeKey: input.accountSettingsScopeKey,
          selectedSecretBindingId: null,
          selectedSecretRecordFingerprint: null,
          credential: null,
        }),
      credentialRef: null,
    };
  }
  if (record.deployment.kind === 'managedLocal') {
    return {
      ok: false,
      error: createProviderErrorV1('provider_probe_authorization_invalid', context),
    };
  }
  const facts = resolveProviderSourceFacts(record);
  const declaredProbes = [
    ...('probes' in facts.catalog ? facts.catalog.probes : []),
    ...(record.source.kind === 'contribution' && record.source.definition.discovery
      ? [record.source.definition.discovery.availabilityProbe]
      : []),
  ];
  const usageSourceId = input.request.purpose === 'usage' ? input.request.usageSourceId : undefined;
  const usageSource = usageSourceId !== undefined && record.source.kind === 'contribution'
    ? record.source.definition.usageSources?.find(source => source.id === usageSourceId)
    : undefined;
  const endpoint = record.endpoints.find((candidate) =>
    candidate.endpointTemplateId === input.request.endpointTemplateId && candidate.protocol === input.request.protocol);
  if (!endpoint) return { ok: false, error: createProviderErrorV1('provider_endpoint_unavailable', context) };
  const usageTarget = usageSource ? resolveProviderUsageRequestTargetV1(usageSource, endpoint) : null;
  const endpointUrl = usageTarget?.endpointUrl ?? endpoint.normalizedUrl;
  if (endpointUrl !== normalizeProviderEndpointUrlSyntax(input.request.endpointUrl).normalizedUrl) {
    return { ok: false, error: createProviderErrorV1('provider_endpoint_unavailable', context) };
  }
  const candidates = usageSourceId !== undefined ? (usageSource ? [usageSource] : []) : declaredProbes;
  const declaredProbe = candidates.find((probe) =>
    probe.endpointTemplateId === endpoint.endpointTemplateId
    && probe.path === input.request.path
    && probe.parser === input.request.parser);
  if (!declaredProbe) {
    return { ok: false, error: createProviderErrorV1('provider_probe_authorization_invalid', context) };
  }
  const expectedProbeRequestFingerprint = usageSource && usageTarget
    ? createProviderUsageRequestFingerprintV1({ ...usageTarget, source: usageSource })
    : createProviderProbeRequestFingerprintV1({
    method: 'GET',
    endpointUrl: endpoint.normalizedUrl,
    path: declaredProbe.path,
    parser: declaredProbe.parser,
    publicHeaders: endpoint.publicHeaders,
  });
  if (input.request.probeRequestFingerprint !== expectedProbeRequestFingerprint) {
    return { ok: false, error: createProviderErrorV1('provider_probe_authorization_invalid', context) };
  }
  const billingCredential = usageSource?.billingCredential;
  const credentialRequirement = billingCredential ? { slotId: billingCredential.slotId, required: true } : facts.credential;
  const probeTransports: readonly ProviderCredentialTransportV1[] = billingCredential && usageSource
    ? [{ id: usageSource.id, protocols: [endpoint.protocol], uses: ['management'], destination: billingCredential.destination }]
    : facts.credential?.transports.filter((transport) =>
        transport.protocols.includes(endpoint.protocol) && transport.uses.includes('probe')) ?? [];
  const selectedTransport = probeTransports[0] ?? null;
  if (credentialRequirement && probeTransports.length !== 1) {
    return { ok: false, error: createProviderErrorV1('provider_credential_transport_unavailable', context) };
  }
  const credentialReferenceResult = credentialRequirement
    ? resolveProviderCredentialReference({
        providerSettings,
        accountSettings: input.accountSettings,
        savedSecretResources: input.savedSecretResources,
        savedSecretMaterializer: input.savedSecretMaterializer,
        connectionId: record.connectionId,
        machineId: input.request.machineId,
        credentialSlotId: credentialRequirement.slotId,
        required: credentialRequirement.required,
        additionalCredentials: selectedTransport?.additionalCredentials,
      })
    : { ok: true as const, reference: { kind: 'none' as const } };
  if (!credentialReferenceResult.ok) return credentialReferenceResult;
  const reference = credentialReferenceResult.reference;
  const observationAuthorizationFingerprint = createProviderObservationAuthorizationFingerprintV1({
    accountSettingsScopeKey: input.accountSettingsScopeKey,
    selectedSecretBindingId: reference.kind === 'apiKey' ? reference.secretId : null,
    selectedSecretRecordFingerprint: reference.kind === 'apiKey' ? providerCredentialReferenceFingerprint(reference) : null,
    credential: reference.kind === 'apiKey' && selectedTransport
      ? { transport: selectedTransport, selectedProtocol: endpoint.protocol, selectedUse: billingCredential ? 'management' : 'probe' }
      : null,
  });
  const billingOrigin = billingCredential?.origin;
  const authorizeDispatch = captureProviderDispatchGrantAuthorization({ record, providerSettings,
    endpointTemplateId: billingOrigin ? null : endpoint.endpointTemplateId });
  return {
    ok: true,
    ticket: {
      deployment: 'external',
      authorizeDestination: destination => billingOrigin && destination.locality !== 'public'
        ? { ok: false, error: createProviderErrorV1('provider_authorization_changed', context) }
        : authorizeDispatch(destination),
      connectionId: record.connectionId,
      connectionRevision: record.connection.revision,
      machineId: input.request.machineId,
      connectionSecurityFingerprint: record.connectionSecurityFingerprint,
      endpointSetFingerprint: record.endpointSetFingerprint,
      grantFingerprint: record.authorization.grantFingerprint,
      connectionScope: record.scope,
      endpointTemplateId: endpoint.endpointTemplateId,
      endpointUrl,
      protocol: endpoint.protocol,
      probeRequestFingerprint: input.request.probeRequestFingerprint,
      selectedSecretBindingId: reference.kind === 'apiKey' ? reference.secretId : null,
      selectedSecretRecordFingerprint: reference.kind === 'apiKey' ? providerCredentialReferenceFingerprint(reference) : null,
      ...(usageSource ? { usageAuthorization: { sourceId: usageSource.id, observationAuthorizationFingerprint } } : {}),
    },
    observationAuthorizationFingerprint,
    credentialRef: reference.kind === 'apiKey' && selectedTransport
      ? {
          connectionId: record.connectionId,
          machineId: input.request.machineId,
          reference,
          transport: selectedTransport,
          protocol: endpoint.protocol,
        }
      : null,
  };
}

/**
 * Resolves the one deliberately narrow provider-management capability. It
 * reuses the connection/grant/secret-reference owner but never accepts a
 * custom descriptor or treats an ordinary cloud contribution as trusted
 * local management authority.
 */
export async function resolveProviderModelLoadAuthorization(input: Readonly<{
  request: ProviderModelLoadHostRequest;
  snapshot: ActiveAccountSettingsSnapshot;
  admitCredential: (record: ResolvedProviderConnectionRecord,
    additionalCredentials: ProviderCredentialTransportV1['additionalCredentials']) => ReturnType<typeof admitRuntimeProviderSavedSecret>;
  signal?: AbortSignal;
  providerSettings: ProviderSettingsV1;
  registry: ProviderContributionRegistryView;
  dnsEvidenceByEndpointUrl: ProviderEndpointDnsEvidence;
  localCandidateUrlsByConnectionId?: ResolveProviderSpawnAuthorizationInput['localCandidateUrlsByConnectionId'];
}>): Promise<ProviderModelLoadHostAuthorizationResult> {
  const providerSettings = input.providerSettings;
  const resolution = resolveProviderConnectionForMachine({
    connectionId: input.request.connectionId,
    machineId: input.request.machineId,
    providerSettings,
    registry: input.registry,
    dnsEvidenceByEndpointUrl: input.dnsEvidenceByEndpointUrl,
    requiresMachineGrant: input.snapshot.requiresMachineGrant,
    ...(input.localCandidateUrlsByConnectionId
      ? { localCandidateUrlsByConnectionId: input.localCandidateUrlsByConnectionId }
      : {}),
  });
  if (resolution.status !== 'resolved') {
    return { status: 'error', error: providerConnectionResolutionError(resolution, input.request.machineId) };
  }
  const record = resolution.record;
  const target = resolveProviderModelLoadTarget(record);
  if (!target) return { status: 'unavailable' };

  const context = { connectionId: record.connectionId, machineId: input.request.machineId };
  if (!record.authorization.authorized) {
    return { status: 'error', error: createProviderErrorV1(record.authorization.errorCode, context) };
  }
  if (target.status === 'endpoint_unavailable') return { status: 'unavailable' };
  if (target.status === 'credential_transport_unavailable') {
    return { status: 'error', error: createProviderErrorV1('provider_credential_transport_unavailable', context) };
  }

  const { descriptor, endpoint, credential, selectedTransport } = target;
  const admission = credential ? await input.admitCredential(record, selectedTransport?.additionalCredentials) : undefined;
  if (admission?.ok === false) return { status: 'error', error: admission.error };
  const snapshot = admission?.snapshot ?? input.snapshot;
  const credentialReferenceResult = credential
    ? resolveProviderCredentialReference({
        providerSettings,
        accountSettings: snapshot.settings,
        savedSecretResources: snapshot.savedSecretResources,
        savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(snapshot, { isCurrent: () => !input.signal?.aborted }),
        connectionId: record.connectionId,
        machineId: input.request.machineId,
        credentialSlotId: credential.slotId,
        required: credential.required,
        additionalCredentials: selectedTransport?.additionalCredentials,
      })
    : { ok: true as const, reference: { kind: 'none' as const } };
  if (!credentialReferenceResult.ok) {
    return { status: 'error', error: credentialReferenceResult.error };
  }
  const reference = credentialReferenceResult.reference;
  const ticket: ProviderModelLoadHostAuthorizationTicket = {
    authorizeDestination: captureProviderDispatchGrantAuthorization({ record, providerSettings, endpointTemplateId: endpoint.endpointTemplateId }),
    connectionId: record.connectionId,
    connectionRevision: record.connection.revision,
    machineId: input.request.machineId,
    modelId: input.request.modelId,
    connectionSecurityFingerprint: record.connectionSecurityFingerprint,
    endpointSetFingerprint: record.endpointSetFingerprint,
    grantFingerprint: record.authorization.grantFingerprint,
    connectionScope: record.scope,
    endpointTemplateId: endpoint.endpointTemplateId,
    endpointUrl: endpoint.normalizedUrl,
    protocol: endpoint.protocol,
    descriptor,
    selectedSecretBindingId: reference.kind === 'apiKey' ? reference.secretId : null,
    selectedSecretRecordFingerprint: reference.kind === 'apiKey' ? providerCredentialReferenceFingerprint(reference) : null,
  };
  return {
    status: 'authorized',
    authorization: {
      ticket,
      source: 'trusted_local_contribution',
      operationScope: {
        registry: input.registry,
        ...(reference.kind === 'apiKey' && admission ? { admittedPrimaryCredential: admission } : {}),
      },
      descriptor,
      endpoint: {
        endpointTemplateId: endpoint.endpointTemplateId,
        endpointUrl: endpoint.normalizedUrl,
        // The connection-security fingerprint covers this exact endpoint and
        // model-load descriptor/path. Combined with connectionId/modelId it is
        // the stable single-flight identity expected by the load owner.
        endpointFingerprint: record.connectionSecurityFingerprint,
        publicHeaders: endpoint.publicHeaders,
      },
      credentialRef: reference.kind === 'apiKey' && selectedTransport
        ? {
            connectionId: record.connectionId,
            machineId: input.request.machineId,
            reference,
            admittedSnapshot: snapshot,
            transport: selectedTransport,
            protocol: endpoint.protocol,
          }
        : null,
    },
  };
}

/**
 * One catalog-reference decision for both the definitive pre-launch phase and
 * the eventual authorization.  A launch may add a current runtime observation;
 * the pre-launch phase intentionally has no such observation and therefore
 * rejects only a model the static/manual catalog already proves invalid.
 */
function resolveProviderCatalogModel(input: Readonly<{
  modelNameCatalog?: readonly ProviderModelDescriptorV1[];
  modelId: string;
  connectionId: string;
  catalog: ResolvedProviderSourceFacts['catalog'];
  providerSettings: ProviderSettingsV1;
  supportsFreeformModelIds: boolean;
  runtimeProbe?: ProviderModelDescriptorV1;
  runtimeCatalogSnapshotExists: boolean;
}>): Readonly<{ model: ProviderModelDescriptorV1 | null; listed: boolean }> {
  const runtimeProbe = input.runtimeProbe
    ? ProviderModelDescriptorV1Schema.parse(input.runtimeProbe)
    : null;
  if (runtimeProbe && runtimeProbe.id !== input.modelId) {
    throw new TypeError('Resolved provider model descriptor does not match the selection');
  }
  const manualModels = readOwnRecordValue(
    input.providerSettings.manualModelsByConnectionId,
    input.connectionId,
  ) ?? [];
  const merged = mergeProviderCatalogV1({
    modelNameCatalog: input.modelNameCatalog,
    staticModels: 'staticModels' in input.catalog
      ? input.catalog.staticModels
      : [],
    manualModels,
    probeState: {
      snapshot: input.runtimeCatalogSnapshotExists
        ? {
            models: runtimeProbe ? [runtimeProbe] : [],
            observedAt: 0,
            stale: false,
          }
        : null,
      staleProbeModels: [],
    },
    ...('membershipPolicy' in input.catalog
      && input.catalog.membershipPolicy
      ? { membershipPolicy: input.catalog.membershipPolicy }
      : {}),
  });
  // Catalog membership is not the authority over whether a Provider model is
  // real. The Protocol reference resolver owns that decision — including the
  // two-sided freeform policy — so spawn authorization cannot become a second,
  // stricter answer to the same question the picker already asked.
  const resolution = resolveProviderCatalogReferenceV1({
    modelId: input.modelId,
    activeRows: merged.rows,
    staleRows: merged.staleRows,
    manualModelPolicy: input.catalog.manualModelPolicy,
    agentSupportsFreeformModelIds: input.supportsFreeformModelIds,
  });
  if (resolution.status === 'listed') return { model: resolution.row.descriptor, listed: true };
  if (resolution.status === 'not_currently_listed') {
    return { listed: false, model: ProviderModelDescriptorV1Schema.parse({
      ...resolution.descriptor,
      name: resolveModelDisplayName(resolution.descriptor, input.modelNameCatalog ?? []),
    }) };
  }
  return { model: null, listed: false };
}

function selectedModel(input: Readonly<{
  modelNameCatalog?: readonly ProviderModelDescriptorV1[];
  modelId: string;
  record: ResolvedProviderConnectionRecord;
  facts: ResolvedProviderSourceFacts;
  providerSettings: ProviderSettingsV1;
  supportsFreeformModelIds: boolean;
  runtimeProbe?: ProviderModelDescriptorV1;
  runtimeCatalogSnapshotExists: boolean;
}>): ReturnType<typeof resolveProviderCatalogModel> {
  return resolveProviderCatalogModel({
    modelNameCatalog: input.modelNameCatalog,
    modelId: input.modelId,
    connectionId: input.record.connectionId,
    catalog: input.facts.catalog,
    providerSettings: input.providerSettings,
    supportsFreeformModelIds: input.supportsFreeformModelIds,
    ...(input.runtimeProbe ? { runtimeProbe: input.runtimeProbe } : {}),
    runtimeCatalogSnapshotExists: input.runtimeCatalogSnapshotExists,
  });
}

export type ProviderSpawnDefinitiveRejectionResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; error: ProviderErrorV1 }>;

/**
 * Side-effect-free subset of provider launch authority.
 *
 * This owns only facts that the admitted Provider catalog and cold plugin
 * manifest prove locally.  It deliberately does not resolve endpoints, DNS,
 * grants, activation, runtime observations, credentials, or materialization:
 * those retain their normal launch-time owners and may still fail after a
 * Session cutover.
 */
export function resolveProviderSpawnDefinitiveRejection(input: Readonly<{
  selection: unknown;
  agentTargetKey: string;
  agentId: string;
  providerSettings: ProviderSettingsV1;
  registry: Pick<
    ResolvedContributionRegistry,
    'agentDefinitionsById' | 'providersByContributionKey'
  >;
}>): ProviderSpawnDefinitiveRejectionResult {
  const selection = SessionModelRefSchema.safeParse(input.selection);
  if (!selection.success) {
    return { ok: false, error: createProviderErrorV1('provider_incompatible_with_agent') };
  }
  if (selection.data.agentTargetKey !== input.agentTargetKey) {
    return { ok: false, error: createProviderErrorV1('provider_incompatible_with_agent') };
  }
  const connectionId = readSessionModelRefProviderConnectionId(selection.data);
  if (connectionId === null) return { ok: true };

  const providerSettings = input.providerSettings;
  const connection = providerSettings.connections.find((candidate) => candidate.id === connectionId);
  if (!connection) {
    return {
      ok: false,
      error: createProviderErrorV1('provider_connection_not_found', { connectionId }),
    };
  }

  // The cold source projection: a contribution connection resolves its manifest
  // through the registry, a custom one carries its own template.  Only a
  // contribution can declare the managed runtime a managedLocal deployment needs.
  let catalog: ResolvedProviderContribution['definition']['catalog'];
  let declaration: ResolvedProviderContribution['definition'] | Extract<ResolvedProviderConnectionRecord['source'], { kind: 'custom' }>['template'];
  if (connection.source.kind === 'contribution') {
    const source = input.registry.providersByContributionKey?.get(connection.source.contributionKey);
    if (!source) {
      return {
        ok: false,
        error: createProviderErrorV1('provider_contribution_unavailable', { connectionId }),
      };
    }
    if (connection.deployment.kind === 'managedLocal' && !source.definition.managedRuntime) {
      return {
        ok: false,
        error: createProviderErrorV1('provider_connection_not_found', { connectionId }),
      };
    }
    catalog = source.definition.catalog;
    declaration = source.definition;
  } else {
    if (connection.deployment.kind === 'managedLocal') {
      return {
        ok: false,
        error: createProviderErrorV1('provider_connection_not_found', { connectionId }),
      };
    }
    catalog = connection.source.template.catalog;
    declaration = connection.source.template;
  }

  const rawSupport = input.registry.agentDefinitionsById.get(input.agentId)
    ?.definition.providerRequirements;
  if (rawSupport === undefined) {
    return { ok: false, error: createProviderErrorV1('provider_incompatible_with_agent', { connectionId }) };
  }
  const support = AgentProviderRequirementsV1Schema.safeParse(rawSupport);
  if (!support.success) {
    return { ok: false, error: createProviderErrorV1('provider_incompatible_with_agent', { connectionId }) };
  }
  if (declaration.credential && declaration.credential.transports.length > 1) {
    try {
      // Only ambiguity is locally definitive. The canonical resolver owns model
      // pattern/protocol eligibility; its provisional capability result is ignored.
      resolveProviderBindingDeclarationCompatibilityV1({ agentTargetKey: input.agentTargetKey,
        endpoints: declaration.endpointTemplates, credential: declaration.credential, agent: support.data,
        model: { id: selection.data.modelId, name: selection.data.modelId } });
    } catch (error) {
      if (!(error instanceof ProviderCredentialTransportAmbiguityErrorV1)) throw error;
      return { ok: false, error: createProviderErrorV1('provider_incompatible_with_agent', { connectionId }, error) };
    }
  }

  // The cold manifest is the complete set of model ids only when the Provider
  // declares no runtime probe.  A probe-capable Provider can report a model the
  // manifest never listed, so an unlisted id is not proven invalid here and the
  // launch owner decides it against the live catalog observation instead.
  if (!('probes' in catalog)) {
    const { model } = resolveProviderCatalogModel({
      modelId: selection.data.modelId,
      connectionId,
      catalog,
      providerSettings,
      supportsFreeformModelIds: support.data.supportsFreeformModelIds,
      runtimeCatalogSnapshotExists: false,
    });
    if (!model) {
      return {
        ok: false,
        error: createProviderErrorV1('provider_model_not_found', { connectionId,
          ...(catalog.source === 'static' ? { failureCause: MODEL_NOT_IN_PROVIDER_LIST_CAUSE } : {}) }),
      };
    }
  }
  return { ok: true };
}

type ProviderSpawnSelectionResult = Readonly<
  | { ok: false; error: ProviderErrorV1 }
  | { ok: true; selection: Readonly<{
      connectionId: string;
      providerSettings: ProviderSettingsV1;
      record: ResolvedProviderConnectionRecord;
      authorization: Extract<ResolvedProviderConnectionRecord['authorization'], { authorized: true }>;
      errorContext: Readonly<{ connectionId: string; machineId: string }>;
      adapter: NonNullable<ReturnType<typeof readLeasedAgentProviderBindingAdapter>>;
      facts: ResolvedProviderSourceFacts;
      modelNameCatalog: ReturnType<typeof readProviderModelNameCatalog>;
      model: ProviderModelDescriptorV1;
      modelSettings: AgentProviderBindingResolvedFacts['modelSettings'];
      requestRoutingFormat: AgentProviderBindingResolvedFacts['requestRoutingFormat'];
      compatibility: ReturnType<typeof resolveProviderModelCompatibility>;
      compatibilityResult: Exclude<ReturnType<typeof resolveProviderModelCompatibility>['result'], { status: 'incompatible' }>;
      selectedCredentialTransport: ProviderCredentialTransportV1 | null;
    }> }
>;

/** Resolve the existing model/protocol decision before admitting its required secrets. */
export function resolveProviderSpawnSelection(
  input: Omit<ResolveProviderSpawnAuthorizationInput, 'savedSecretMaterializer'>,
): ProviderSpawnSelectionResult {
  // The cold definitive-rejection phase is deliberately not re-run here.  It
  // answers the same questions from strictly less evidence — no resolved
  // connection record, no runtime catalog observation, and the lease registry
  // rather than this call's own — so consulting it would make it a second,
  // stricter authority over facts this owner resolves below.
  const connectionId = readSessionModelSelectionProviderConnectionId(input.selection);
  if (connectionId === null || input.selection.ref.agentTargetKey !== input.agentTargetKey) {
    return { ok: false, error: createProviderErrorV1('provider_incompatible_with_agent') };
  }
  const providerSettings = input.providerSettings;
  const resolution = resolveProviderConnectionForMachine({
    connectionId,
    machineId: input.machineId,
    providerSettings,
    registry: input.registry,
    dnsEvidenceByEndpointUrl: input.dnsEvidenceByEndpointUrl,
    requiresMachineGrant: input.requiresMachineGrant,
    ...(input.localCandidateUrlsByConnectionId
      ? { localCandidateUrlsByConnectionId: input.localCandidateUrlsByConnectionId }
      : {}),
  });
  if (resolution.status !== 'resolved') {
    return { ok: false, error: providerConnectionResolutionError(resolution, input.machineId) };
  }
  const record = resolution.record;
  const authorization = record.authorization;
  const errorContext = { connectionId, machineId: input.machineId };
  if (!authorization.authorized) {
    return { ok: false, error: createProviderErrorV1(authorization.errorCode, errorContext) };
  }

  let adapter: ReturnType<typeof readLeasedAgentProviderBindingAdapter>;
  try {
    adapter = readLeasedAgentProviderBindingAdapter({ lease: input.lease, agentId: input.agentId });
  } catch (error) {
    return { ok: false, error: createProviderErrorV1('provider_incompatible_with_agent', errorContext, error) };
  }
  if (!adapter) return { ok: false, error: createProviderErrorV1('provider_incompatible_with_agent', errorContext) };
  const facts = resolveProviderSourceFacts(record);
  const modelNameCatalog = readProviderModelNameCatalog(input.registry);
  const { model, listed } = selectedModel({
    modelNameCatalog,
    modelId: input.selection.ref.modelId,
    record,
    facts,
    providerSettings,
    supportsFreeformModelIds: adapter.support.supportsFreeformModelIds,
    runtimeCatalogSnapshotExists:
      input.runtimeCatalogSnapshotExists === true
      || input.runtimeModelDescriptor !== undefined,
    ...(input.runtimeModelDescriptor
      ? { runtimeProbe: input.runtimeModelDescriptor }
      : {}),
  });
  // A static manifest is the whole list; a probed one only once its catalog was loaded. Models named by hand are no list.
  const modelListLoaded = facts.catalog.source === 'static' || input.runtimeCatalogSnapshotExists === true;
  const modelErrorContext = !listed && modelListLoaded ? { ...errorContext, failureCause: MODEL_NOT_IN_PROVIDER_LIST_CAUSE } : errorContext;
  if (!model) return { ok: false, error: createProviderErrorV1('provider_model_not_found', modelErrorContext) };
  const configuredModelSettings = record.connection.modelSettings?.[model.id];
  const { requestRouting, ...generationSettings } = configuredModelSettings ?? {};
  const hasGenerationSettings = generationSettings.temperature != null || generationSettings.maxTokens != null;
  if (hasGenerationSettings && adapter.adapter.supportsModelSettings !== true) {
    return { ok: false, error: createProviderErrorV1('provider_incompatible_with_agent', errorContext) };
  }
  const compatibility = resolveProviderModelCompatibility({
    record,
    providerSettings,
    ...(input.teamCredentialResource ? { teamCredentialResource: input.teamCredentialResource } : {}),
    agentTargetKey: input.agentTargetKey,
    support: adapter.support,
    model,
    adapterVersion: adapter.adapter.adapterVersion,
  });
  const compatibilityResult = compatibility.result;
  const requestedEffort = input.sessionConfigOptionOverrides?.overrides.reasoning_effort?.value;
  const effortOption = readProviderReasoningEffortOption(model);
  // Missing model facts are unknown, not a declaration that effort is unsupported.
  // Preserve the requested override for the Agent when the source has no exact list.
  if (requestedEffort != null && (
    !canAgentApplyProviderReasoningEffort(adapter.support, requestedEffort, model,
      compatibilityResult.status === 'incompatible' ? undefined : compatibilityResult.selectedProtocol)
    || model.capabilities?.reasoningControls === 'unsupported'
    || effortOption !== null && !effortOption.options?.some(option => option.value === requestedEffort)
  )) {
    return { ok: false, error: createProviderErrorV1('provider_model_config_option_unsupported', errorContext) };
  }
  if (compatibilityResult.status === 'incompatible') {
    return { ok: false, error: createProviderErrorV1(providerBindingIncompatibilityCodeV1(compatibilityResult), errorContext) };
  }
  if (compatibilityResult.status === 'experimental' && !compatibility.confirmed) {
    return { ok: false, error: createProviderErrorV1('provider_compatibility_unverified', modelErrorContext) };
  }
  const personalRequestRouting = input.teamCredentialResource ? undefined : readConfiguredProviderRequestRoutingV1(requestRouting);
  let requestRoutingFormat: AgentProviderBindingResolvedFacts['requestRoutingFormat'];
  if (personalRequestRouting !== undefined) {
    const protocol = compatibilityResult.selectedProtocol;
    const endpoint = record.endpoints.find(candidate => candidate.protocol === protocol);
    const template = record.source.kind === 'contribution'
      ? record.source.definition.endpointTemplates.find(candidate => candidate.id === endpoint?.endpointTemplateId)
      : undefined;
    const declaredRouting = endpoint && template?.protocol === protocol
      ? resolveProviderRequestRoutingFormatV1(template.requestRouting, endpoint.normalizedUrl, personalRequestRouting)
      : undefined;
    if (record.deployment.kind !== 'external' || declaredRouting === undefined || !adapter.adapter.requestRoutingProtocols?.includes(protocol)) {
      return { ok: false, error: createProviderErrorV1('provider_model_config_option_unsupported', errorContext) };
    }
    requestRoutingFormat = declaredRouting;
  }
  const modelSettings = personalRequestRouting !== undefined
    ? { ...generationSettings, requestRouting: personalRequestRouting }
    : hasGenerationSettings ? generationSettings : undefined;
  const selectedCredentialTransport = facts.credential ? selectProviderRuntimeCredentialTransportV1({
    transports: facts.credential.transports, protocol: compatibilityResult.selectedProtocol, agent: adapter.support,
  }) : null;
  if (facts.credential && !selectedCredentialTransport) return { ok: false,
    error: createProviderErrorV1('provider_credential_transport_unavailable', errorContext) };
  return { ok: true, selection: { connectionId, providerSettings, record, authorization, errorContext, adapter, facts,
    modelNameCatalog, model, modelSettings, requestRoutingFormat, compatibility, compatibilityResult, selectedCredentialTransport } };
}

type ProviderSpawnCredentialInput = Pick<ResolveProviderSpawnAuthorizationInput,
  'accountSettings' | 'savedSecretResources' | 'savedSecretMaterializer'>;

/** Retain the model and transport choice across acquisition of their companion material. */
export function prepareProviderSpawnAuthorization(input: Parameters<typeof resolveProviderSpawnSelection>[0]) {
  const resolved = resolveProviderSpawnSelection(input);
  if (!resolved.ok) return resolved;
  const { record, selectedCredentialTransport, errorContext } = resolved.selection;
  const companion = record.deployment.kind === 'external' && selectedCredentialTransport?.additionalCredentials?.length
    ? { connection: record, additionalCredentials: selectedCredentialTransport.additionalCredentials }
    : null;
  return {
    ok: true as const,
    companion,
    authorize(credentials: ProviderSpawnCredentialInput): ProviderSpawnAuthorizationResult {
      if (companion) {
        // Companion acquisition can yield. Keep the same adapter-generation check at that boundary.
        try {
          if (!readLeasedAgentProviderBindingAdapter({ lease: input.lease, agentId: input.agentId })) {
            return { ok: false, error: createProviderErrorV1('provider_incompatible_with_agent', errorContext) };
          }
        } catch (error) {
          return { ok: false, error: createProviderErrorV1('provider_incompatible_with_agent', errorContext, error) };
        }
      }
      return completeProviderSpawnAuthorization({ ...input, ...credentials }, resolved.selection);
    },
  };
}

export function resolveProviderSpawnAuthorization(
  input: ResolveProviderSpawnAuthorizationInput,
): ProviderSpawnAuthorizationResult {
  const resolved = resolveProviderSpawnSelection(input);
  return resolved.ok ? completeProviderSpawnAuthorization(input, resolved.selection) : resolved;
}

function completeProviderSpawnAuthorization(
  input: ResolveProviderSpawnAuthorizationInput,
  selection: Extract<ProviderSpawnSelectionResult, { ok: true }>['selection'],
): ProviderSpawnAuthorizationResult {
  const { connectionId, providerSettings, record, authorization: connectionAuthorization, errorContext, adapter, facts, modelNameCatalog, model,
    modelSettings, requestRoutingFormat, compatibility, compatibilityResult, selectedCredentialTransport } = selection;
  if (record.deployment.kind === 'managedLocal') {
    const managedPurposeBindingSnapshot = input.managedPurposeBindingSnapshot;
    const contributionSource = record.source.kind === 'contribution'
      ? record.source
      : null;
    const contribution = input.registry.providersByContributionKey.get(
      contributionSource?.contributionKey ?? '',
    );
    const endpointTemplate = contributionSource
      ? contributionSource.definition.endpointTemplates.find(
          (candidate) => candidate.protocol === compatibilityResult.selectedProtocol,
        )
      : null;
    const managedProviderRuntime = input.managedProviderRuntime;
    if (
      !contribution
      || !contributionSource
      || !endpointTemplate
      || contribution.definition.managedRuntime?.kind !== 'managed'
      || contribution.identity.pluginId
        !== record.deployment.implementationIdentity.pluginId
      || contribution.identity.localId
        !== record.deployment.implementationIdentity.localId
      || !record.deployment.managedRuntime.endpointTemplateIds.includes(
        endpointTemplate.id,
      )
      || !managedProviderRuntime
      || managedProviderRuntime.isCurrent() !== true
      || !managedPurposeBindingSnapshot
      || !managedPurposeBindingSnapshotMatchesDeclarations({
        implementationIdentity: record.deployment.implementationIdentity,
        connectedAccounts: record.deployment.managedRuntime.connectedAccounts,
        snapshot: managedPurposeBindingSnapshot,
      })
    ) {
      return { ok: false, error: createProviderErrorV1('provider_connection_invalid', errorContext) };
    }
    const runtimeCredentialTransport = selectedCredentialTransport;
    const roleModels = selectProviderSpawnRoleModels({
      adapter: adapter.adapter,
      configuredModels: record.connection.roleModels,
    });
    for (const modelId of Object.values(roleModels ?? {})) {
      const runtimeProbe = modelId === model.id
        ? input.runtimeModelDescriptor
        : input.runtimeAdditionalModelDescriptors?.find((candidate) => candidate.id === modelId);
      const { model: helperModel } = selectedModel({
        modelNameCatalog,
        modelId,
        record,
        facts,
        providerSettings,
        supportsFreeformModelIds: adapter.support.supportsFreeformModelIds,
        runtimeCatalogSnapshotExists: input.runtimeCatalogSnapshotExists === true
          || input.runtimeModelDescriptor !== undefined,
        ...(runtimeProbe ? { runtimeProbe } : {}),
      });
      if (!helperModel) {
        return { ok: false, error: createProviderErrorV1('provider_model_not_found', errorContext) };
      }
      const helperCompatibility = resolveProviderModelCompatibility({ record, providerSettings,
        ...(input.teamCredentialResource ? { teamCredentialResource: input.teamCredentialResource } : {}),
        agentTargetKey: input.agentTargetKey, support: adapter.support, model: helperModel,
        adapterVersion: adapter.adapter.adapterVersion });
      if (helperCompatibility.result.status === 'incompatible') {
        return { ok: false, error: createProviderErrorV1(providerBindingIncompatibilityCodeV1(helperCompatibility.result), errorContext) };
      }
      if (helperCompatibility.result.selectedProtocol !== compatibilityResult.selectedProtocol) {
        return { ok: false, error: createProviderErrorV1('provider_incompatible_with_agent', errorContext) };
      }
      if (helperCompatibility.result.status === 'experimental' && !helperCompatibility.confirmed) {
        return { ok: false, error: createProviderErrorV1('provider_compatibility_unverified', errorContext) };
      }
    }
    let prepared: AgentProviderBindingPrepared;
    try {
      prepared = prepareLeasedAgentProviderBinding({
        lease: input.lease,
        agentId: input.agentId,
        input: {
          v: 1,
          agentTargetKey: input.agentTargetKey,
          connectionId,
          model,
          ...(roleModels !== undefined ? { roleModels } : {}),
        },
      });
    } catch (error) {
      return { ok: false, error: createProviderErrorV1('provider_incompatible_with_agent', errorContext, error) };
    }
    const bindingSecurityFingerprint = createProviderBindingSecurityFingerprintV1({
      agentTargetKey: input.agentTargetKey,
      connectionId,
      modelId: model.id,
      modelCapabilities: {
        ...(model.capabilities?.reasoningControls
          ? { reasoningControls: model.capabilities.reasoningControls }
          : {}),
      },
      deployment: {
        kind: 'managedLocal',
        gatewayPlacement: record.connection.gatewayPlacement ?? { kind: 'sessionMachine' },
        implementationIdentity: record.deployment.implementationIdentity,
        managedRuntime: record.deployment.managedRuntime,
      },
      endpointTemplateId: endpointTemplate.id,
      protocol: compatibilityResult.selectedProtocol,
      publicHeaders: endpointTemplate.publicHeaders ?? {},
      materialization: prepared.materialization,
      ...(prepared.adapterBindingKey ? { adapterBindingKey: prepared.adapterBindingKey } : {}),
      ...(runtimeCredentialTransport
        ? { credentialDestination: runtimeCredentialTransport.destination }
        : {}),
      compatibilityFingerprint: compatibility.compatibilityFingerprint,
      adapterVersion: adapter.adapter.adapterVersion,
    });
    const binding: ManagedProviderBindingAuthorizationFacts = {
      v: 1,
      agentTargetKey: input.agentTargetKey,
      selection: { connectionId, model: projectProviderModelReasoningForAgent(model, adapter.support, compatibilityResult.selectedProtocol) },
      ...(modelSettings ? { modelSettings } : {}),
      ...(roleModels !== undefined ? { roleModels } : {}),
      contributionKey: contributionSource.contributionKey,
      endpoint: {
        endpointTemplateId: endpointTemplate.id,
        protocol: compatibilityResult.selectedProtocol,
        publicHeaders: endpointTemplate.publicHeaders ?? {},
      },
      runtimeCredentialTransport,
      compatibilityFingerprint: compatibility.compatibilityFingerprint,
    };
    const ticket = mintProviderBindingAuthorizationTicket({
      connectionId: record.connectionId,
      connectionRevision: record.connection.revision,
      machineId: input.machineId,
      connectionSecurityFingerprint: record.connectionSecurityFingerprint,
      bindingSecurityFingerprint,
      grantFingerprint: connectionAuthorization.grantFingerprint,
      selectedSecretBindingId: null,
      selectedSecretRecordFingerprint: null,
    });
    const sessionBindingMetadata = SessionProviderBindingMetadataV1Schema.parse({
      v: 1,
      connectionId,
      contributionKey: contributionSource.contributionKey,
      connectionRevision: record.connection.revision,
      model,
      ...(modelSettings ? { modelSettings } : {}),
      managedPurposeBindings: managedPurposeBindingSnapshot,
      protocol: compatibilityResult.selectedProtocol,
      materialization: prepared.materialization,
      ...(prepared.adapterBindingKey ? { adapterBindingKey: prepared.adapterBindingKey } : {}),
      compatibilityFingerprint: compatibility.compatibilityFingerprint,
      bindingSecurityFingerprint,
      displaySnapshot: {
        providerName: contributionSource.definition.name,
        connectionName: record.displayName,
        connectionRole: record.connection.role,
        connectionDisplayNameMode: record.connection.displayNameMode,
      },
    });
    const authorization: ProviderSpawnAuthorization = {
        deployment: {
          kind: 'managedLocal',
          gatewayPlacement: record.connection.gatewayPlacement ?? { kind: 'sessionMachine' },
          contribution,
          implementation: {
            kind: 'managedLocal',
            implementationIdentity: record.deployment.implementationIdentity,
            managedRuntime: record.deployment.managedRuntime,
            runtime: managedProviderRuntime,
            purposeBindings: managedPurposeBindingSnapshot,
          },
        },
        ticket,
        bindingSecurityFingerprint,
        observationAuthorizationFingerprint: createProviderObservationAuthorizationFingerprintV1({
          selectedSecretBindingId: null,
          selectedSecretRecordFingerprint: null,
          credential: null,
        }),
        binding,
        prepared,
        support: adapter.support,
        adapterVersion: adapter.adapter.adapterVersion,
        credentialReference: { kind: 'none' },
        sessionBindingMetadata,
    };
    return {
      ok: true,
      authorization: {
        ...authorization,
        sessionBindingMetadata: SessionProviderBindingMetadataV1Schema.parse({
          ...sessionBindingMetadata,
          runtimeBindingBasis:
            projectProviderRuntimeBindingBasis(authorization),
        }),
      },
    };
  }
  const endpoint = record.endpoints.find((candidate) => candidate.protocol === compatibilityResult.selectedProtocol);
  if (!endpoint) return { ok: false, error: createProviderErrorV1('provider_endpoint_unavailable', errorContext) };

  const credentialReferenceResult = facts.credential
    ? resolveProviderCredentialReference({
        providerSettings,
        accountSettings: input.accountSettings,
        savedSecretResources: input.savedSecretResources,
        savedSecretMaterializer: input.savedSecretMaterializer,
        connectionId,
        machineId: input.machineId,
        credentialSlotId: facts.credential.slotId,
        required: facts.credential.required,
        additionalCredentials: selectedCredentialTransport?.additionalCredentials,
      })
    : { ok: true as const, reference: { kind: 'none' as const } };
  if (!credentialReferenceResult.ok) return credentialReferenceResult;
  const runtimeCredentialTransport = credentialReferenceResult.reference.kind === 'apiKey'
    ? selectedCredentialTransport
    : null;
  if (credentialReferenceResult.reference.kind === 'apiKey' && !runtimeCredentialTransport) {
    return { ok: false, error: createProviderErrorV1('provider_credential_transport_unavailable', errorContext) };
  }

  let prepared: AgentProviderBindingPrepared;
  try {
    prepared = prepareLeasedAgentProviderBinding({
      lease: input.lease,
      agentId: input.agentId,
      input: {
        v: 1,
        agentTargetKey: input.agentTargetKey,
        connectionId,
        ...(facts.contributionKey
          ? {
              reservedBindingCandidate: {
                contributionKey: facts.contributionKey,
                endpointTemplateId: endpoint.endpointTemplateId,
                protocol: endpoint.protocol,
                normalizedUrl: endpoint.normalizedUrl,
              },
            }
          : {}),
      },
    });
  } catch (error) {
    return { ok: false, error: createProviderErrorV1('provider_incompatible_with_agent', errorContext, error) };
  }
  const bindingSecurityFingerprint = createProviderBindingSecurityFingerprintV1({
    agentTargetKey: input.agentTargetKey,
    connectionId,
    modelId: model.id,
    modelCapabilities: {
      ...(model.capabilities?.reasoningControls
        ? { reasoningControls: model.capabilities.reasoningControls }
        : {}),
    },
    endpointTemplateId: endpoint.endpointTemplateId,
    endpointUrl: endpoint.normalizedUrl,
    protocol: endpoint.protocol,
    publicHeaders: endpoint.publicHeaders,
    materialization: prepared.materialization,
    ...(prepared.adapterBindingKey ? { adapterBindingKey: prepared.adapterBindingKey } : {}),
    ...(runtimeCredentialTransport ? { credentialDestination: runtimeCredentialTransport.destination } : {}),
    compatibilityFingerprint: compatibility.compatibilityFingerprint,
    adapterVersion: adapter.adapter.adapterVersion,
  });
  const binding: AgentProviderBindingResolvedFacts = {
    v: 1,
    agentTargetKey: input.agentTargetKey,
    selection: {
      connectionId,
      model: projectProviderModelReasoningForAgent(model, adapter.support, compatibilityResult.selectedProtocol),
    },
    contributionKey: facts.contributionKey,
    ...(modelSettings ? { modelSettings } : {}),
    ...(requestRoutingFormat !== undefined ? { requestRoutingFormat } : {}),
    endpoint: {
      endpointTemplateId: endpoint.endpointTemplateId,
      normalizedUrl: endpoint.normalizedUrl,
      protocol: endpoint.protocol,
      publicHeaders: endpoint.publicHeaders,
    },
    runtimeCredentialTransport,
    compatibilityFingerprint: compatibility.compatibilityFingerprint,
  };
  const reference = credentialReferenceResult.reference;
  const ticket = mintProviderBindingAuthorizationTicket({
    connectionId: record.connectionId,
    connectionRevision: record.connection.revision,
    machineId: input.machineId,
    connectionSecurityFingerprint: record.connectionSecurityFingerprint,
    bindingSecurityFingerprint,
    grantFingerprint: connectionAuthorization.grantFingerprint,
    selectedSecretBindingId: reference.kind === 'apiKey' ? reference.secretId : null,
    selectedSecretRecordFingerprint: reference.kind === 'apiKey' ? providerCredentialReferenceFingerprint(reference) : null,
  });
  const sessionBindingMetadata = SessionProviderBindingMetadataV1Schema.parse({
    v: 1,
    connectionId,
    contributionKey: facts.contributionKey,
    connectionRevision: record.connection.revision,
    model,
    ...(modelSettings ? { modelSettings } : {}),
    protocol: endpoint.protocol,
    materialization: prepared.materialization,
    ...(prepared.adapterBindingKey ? { adapterBindingKey: prepared.adapterBindingKey } : {}),
    compatibilityFingerprint: compatibility.compatibilityFingerprint,
    bindingSecurityFingerprint,
    displaySnapshot: {
      providerName: record.source.kind === 'contribution'
        ? record.source.definition.name
        : record.source.template.name,
      connectionName: record.displayName,
      connectionRole: record.connection.role,
      connectionDisplayNameMode: record.connection.displayNameMode,
    },
  });
  const authorization: ProviderSpawnAuthorization = {
      deployment: { kind: 'external' },
      ticket,
      bindingSecurityFingerprint,
      observationAuthorizationFingerprint: createProviderObservationAuthorizationFingerprintV1({
        selectedSecretBindingId: ticket.selectedSecretBindingId,
        selectedSecretRecordFingerprint: ticket.selectedSecretRecordFingerprint,
        credential: runtimeCredentialTransport
          ? { transport: runtimeCredentialTransport, selectedProtocol: endpoint.protocol, selectedUse: 'runtime' }
          : null,
      }),
      binding,
      authorizeDestination: captureProviderDispatchGrantAuthorization({ record, providerSettings, endpointTemplateId: endpoint.endpointTemplateId }),
      prepared,
      support: adapter.support,
      adapterVersion: adapter.adapter.adapterVersion,
      credentialReference: reference,
      sessionBindingMetadata,
  };
  return {
    ok: true,
    authorization: {
      ...authorization,
      sessionBindingMetadata: SessionProviderBindingMetadataV1Schema.parse({
        ...sessionBindingMetadata,
        runtimeBindingBasis:
          projectProviderRuntimeBindingBasis(authorization),
      }),
    },
  };
}
