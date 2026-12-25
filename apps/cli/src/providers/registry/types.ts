import type {
  AssessedProviderEndpoint,
  CustomProviderTemplateV1,
  ProviderConnectionId,
  ProviderConnectionV1,
  ProviderContributionV1,
  ProviderErrorCodeV1,
  ResolvedProviderManagedRuntimeDeclarationV1,
  ProviderSettingsParseDiagnosticV1,
  ProviderSettingsV1,
  ProviderWireProtocol,
  QualifiedConnectedAccountPurposeBindingsV1,
} from '@happier-dev/protocol';
import type { ProviderConnectionSecurityFingerprintV1 } from '@happier-dev/protocol/providers';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { ProviderConnectionInvalidReasonV1 } from '@happier-dev/protocol/providers/errors';

import type {
  ResolvedContributionProvenance,
  ResolvedProviderContribution,
  ResolvedAgentContribution,
} from '@/plugins/projection/registry/types';

export type ProviderContributionRegistryView = Readonly<{
  providersByContributionKey: ReadonlyMap<string, ResolvedProviderContribution>;
  agentDefinitionsById?: ReadonlyMap<string, ResolvedAgentContribution>;
  /**
   * Aggregate executable-registry revision for projection invalidation only.
   * It is not Provider executable currentness.
   */
  runtimeRegistryGeneration?: number;
  /** Process-local activation occurrence for each Provider-owning plugin. */
  providerActivationOccurrenceIdsByPluginId?: ReadonlyMap<string, string>;
}>;

export type ProviderEndpointDnsEvidence = ReadonlyMap<string, readonly string[]>;

export type ResolvedProviderEndpointSource =
  | 'machine_override'
  | 'account_override'
  | 'contribution'
  | 'contribution_local_candidate'
  | 'custom';

export type ResolvedProviderConnectionEndpoint = Readonly<{
  endpointTemplateId: string;
  protocol: ProviderWireProtocol;
  publicHeaders: Readonly<Record<string, string>>;
  source: ResolvedProviderEndpointSource;
  machineOverrideApplied: boolean;
  normalizedUrl: string;
  locality: AssessedProviderEndpoint['locality'];
  endpointScope: AssessedProviderEndpoint['scope'];
  resolvedAddresses: readonly string[];
  nonPublicAddresses: readonly string[];
}>;

export type ResolvedProviderConnectionSource =
  | Readonly<{
      kind: 'contribution';
      contributionKey: string;
      pluginId: string;
      provenance: ResolvedContributionProvenance;
      definition: ProviderContributionV1;
    }>
  | Readonly<{
      kind: 'custom';
      template: CustomProviderTemplateV1;
    }>;

export type ResolvedProviderConnectionAuthorization =
  | Readonly<{
      authorized: true;
      grantKind: 'account' | 'machine';
      grantFingerprint: string;
      grantConfirmedAt: number;
    }>
  | Readonly<{
      authorized: false;
      errorCode: Extract<
        ProviderErrorCodeV1,
        | 'provider_connection_disabled'
        | 'provider_account_grant_stale'
        | 'provider_not_enabled_on_machine'
        | 'provider_own_machine_required'
        | 'provider_machine_grant_stale'
      >;
    }>;

type ResolvedProviderConnectionRecordBase = Readonly<{
  v: 1;
  connectionId: ProviderConnectionId;
  machineId: string;
  connection: ProviderConnectionV1;
  displayName: string;
  source: ResolvedProviderConnectionSource;
  scope: 'account' | 'machine';
  /** A gateway on the person's own Machine: their one yes for the Account also counts here. */
  accountGrantCoversMachine?: true;
  connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1;
  endpointSetFingerprint: string;
  /** Historical expected values exist only for an opaque grant already in the captured settings. */
  legacyGrantFingerprints?: Readonly<{ connectionSecurityFingerprint: string; endpointSetFingerprint: string }>;
  authorization: ResolvedProviderConnectionAuthorization;
}>;

export type ResolvedProviderConnectionRecord =
  ResolvedProviderConnectionRecordBase & Readonly<
    | {
        deployment: Readonly<{ kind: 'external' }>;
        endpoints: readonly ResolvedProviderConnectionEndpoint[];
      }
    | {
        deployment: Readonly<{
          kind: 'managedLocal';
          implementationIdentity: Readonly<{
            pluginId: string;
            localId: string;
          }>;
          managedRuntime: ResolvedProviderManagedRuntimeDeclarationV1;
          purposeBindingIntents: QualifiedConnectedAccountPurposeBindingsV1;
        }>;
        endpoints: readonly [];
        scope: 'machine';
      }
  >;

export type ProviderConnectionResolutionInvalidReason = ProviderConnectionInvalidReasonV1;

export type ProviderConnectionEndpointUnresolvedReason =
  | 'endpoint_resolution_required'
  | 'local_candidate_required'
  | 'endpoint_invalid';

type ResolutionDiagnostics = Readonly<{
  diagnostics: readonly ProviderSettingsParseDiagnosticV1[];
}>;

export type ProviderConnectionResolution =
  | (ResolutionDiagnostics & Readonly<{
      status: 'resolved';
      connectionId: ProviderConnectionId;
      record: ResolvedProviderConnectionRecord;
    }>)
  | (ResolutionDiagnostics & Readonly<{
      status: 'source_unavailable';
      connectionId: ProviderConnectionId;
      contributionKey: string;
      connection: ProviderConnectionV1;
    }>)
  | (ResolutionDiagnostics & Readonly<{
      status: 'deleted';
      connectionId: ProviderConnectionId;
      tombstone: Readonly<{
        v: 1;
        id: ProviderConnectionId;
        contributionKey: string | null;
        lastDisplayName: string;
        deletedAt: number;
      }>;
    }>)
  | (ResolutionDiagnostics & Readonly<{
      status: 'missing';
      connectionId: ProviderConnectionId;
    }>)
  | (ResolutionDiagnostics & Readonly<{
      status: 'invalid';
      connectionId: string;
      reason: ProviderConnectionResolutionInvalidReason;
    }>)
  | (ResolutionDiagnostics & Readonly<{
      status: 'endpoint_unresolved';
      connectionId: ProviderConnectionId;
      reason: ProviderConnectionEndpointUnresolvedReason;
    }>);

export type ResolveProviderConnectionForMachineInput = Readonly<{
  connectionId: string;
  machineId: string;
  providerSettings: ProviderSettingsV1;
  registry: ProviderContributionRegistryView;
  dnsEvidenceByEndpointUrl: ProviderEndpointDnsEvidence;
  /** From the Account snapshot: a public address needs this Machine's own grant too. */
  requiresMachineGrant?: ActiveAccountSettingsSnapshot['requiresMachineGrant'];
  additionalEndpointTemplateIds?: readonly string[];
  localCandidateUrlsByConnectionId?: ReadonlyMap<
    ProviderConnectionId,
    ReadonlyMap<string, string>
  >;
}>;
