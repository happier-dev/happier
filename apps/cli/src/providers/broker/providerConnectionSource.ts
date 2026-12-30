import { isDeepStrictEqual } from 'node:util';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { compareProviderCanonicalStringsV1 } from '@happier-dev/protocol/providers/canonicalOrderV1';
import { readOwnRecordValue } from '@happier-dev/protocol/providers/ownRecordValue';
import { createProviderErrorV1, sharedConnectionErrorV1 } from '@happier-dev/protocol/providers/errors';
import { resolveProviderSecretBindingIdV1 } from '@happier-dev/protocol/providers/settings/operationsV1';
import { projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AgentProviderCredentialTransport } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ProviderCredentialTransportV1, ProviderErrorV1, ProviderWireProtocol, ProviderSettingsV1 } from '@happier-dev/protocol';
import { createProviderCatalogAdmissionError, readProviderSettingsForCli } from '@/providers/settings/read';
import { prepareProviderConnectionsCatalogForCli } from '@/providers/settings/hydrate';
import type {
  TeamCredentialBrokerPlacementV1,
  TeamCredentialDirectMaterialPayloadV1,
  TeamCredentialSourceBindingV1,
  TeamCredentialSourceMemberV1,
} from '@happier-dev/protocol/teams';

import { getActiveAccountSettingsSnapshotLifetimeToken, type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createSavedSecretMaterializerFromSnapshotV1, type SavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';
import { refreshSavedSecretCatalogForOperation } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { resolveProviderConnectionForMachine, resolveProviderConnectionSecurityFingerprintMatch } from '@/providers/registry';
import type {
  ProviderContributionRegistryView,
  ProviderEndpointDnsEvidence,
  ResolvedProviderConnectionRecord,
} from '@/providers/registry/types';
import {
  resolveProviderCredentialReference,
  resolveProviderCredentialPlaintext,
  type ProviderCredentialPlaintextResultForSpawn,
  type ProviderProbeHostCredentialReference,
} from '@/providers/spawn/credentials';
import { providerSavedSecretAdmissionError, resolveRuntimeProviderCredential } from '@/providers/spawn/runtimeCredential';
import { assessProviderDispatch } from '@/providers/spawn/resolve';
import { createProviderOperationLifetime } from '@/providers/operationLifetime';
import type { TeamCredentialBrokerSourceOpenInput, TeamCredentialBrokerOpenedSource, TeamCredentialBrokerSourceOpenFailureReason } from './teamCredentialBrokerSourceOwner';
import { preserveBrokerSourceHealthFailure } from './sourceFailure';
import { resolveProviderConnectionBrokerDownstreamUrl } from './providerConnectionBrokerApplication';
import type { ProviderConnectionHttpTransport } from './providerConnectionHttpTransport';
import {
  providerConnectionBrokerSourceMember,
  sameTeamCredentialBrokerSource,
  teamCredentialBrokerResourceAcceptsMachine,
} from './teamCredentialBrokerSourceOwner';

type ProviderConnectionSource = Extract<TeamCredentialSourceBindingV1, { kind: 'provider_connection' }>;

type ProviderDefinitionBinding = Readonly<{
  identity: Readonly<{ pluginId: string; localId: string }>;
  definitionRevision: number;
}>;

type ProviderDirectCustomFacts = NonNullable<Extract<
  TeamCredentialDirectMaterialPayloadV1['material'], { kind: 'provider_api_key' }
>['runtimeBinding']['custom']>;

type ProviderConnectionSourceSnapshot = Readonly<{
  source: ProviderConnectionSource;
  machineId: string;
  connectionRevision: number;
  endpointSetFingerprint: string;
  grantFingerprint: string;
  activationOccurrenceId: string | null;
  requestCostDeclared?: true;
  quotaTelemetry?: import('@happier-dev/protocol/providers/contributions').ProviderContributionV1['quotaTelemetry'];
  endpoint: Readonly<{
    endpointTemplateId: string;
    normalizedUrl: string;
    protocol: ProviderWireProtocol;
    publicHeaders: Readonly<Record<string, string>>;
    resolvedAddresses: readonly string[];
  }>;
  credentialRef: ProviderProbeHostCredentialReference;
}> & (
  | Readonly<{ provider: ProviderDefinitionBinding }>
  | Readonly<{ provider: null; customTemplate: ProviderDirectCustomFacts['template'] }>
);

export type ProviderConnectionBrokerSourceSnapshot = ProviderConnectionSourceSnapshot;
export type ProviderConnectionDirectSourceSnapshot = ProviderConnectionSourceSnapshot & Readonly<{
  /** Every address the shared key may be used for; at least one. */
  directEndpoints: readonly (ProviderConnectionSourceSnapshot['endpoint']
    & Readonly<{ credentialTransport: ProviderCredentialTransportV1 }>)[];
}> & (
  | Readonly<{ provider: ProviderDefinitionBinding; custom?: never }>
  | Readonly<{ provider: null; custom: ProviderDirectCustomFacts }>
);

export type ResolveProviderConnectionBrokerSourceInput = Readonly<{
  source: ProviderConnectionSource;
  machineId: string;
  endpointTemplateId: string;
  protocol: ProviderWireProtocol;
  expectedCredentialTransport?: AgentProviderCredentialTransport;
  accountSettings: unknown;
  providerSettings: ProviderSettingsV1;
  savedSecretMaterializer: SavedSecretMaterializerV1;
  registry: ProviderContributionRegistryView;
  dnsEvidenceByEndpointUrl: ProviderEndpointDnsEvidence;
  localCandidateUrlsByConnectionId?: Parameters<typeof resolveProviderConnectionForMachine>[0]['localCandidateUrlsByConnectionId'];
}>;

type ResolveResult<Snapshot = ProviderConnectionSourceSnapshot> =
  | Readonly<{ ok: true; snapshot: Snapshot }>
  | Readonly<{ ok: false; error: ProviderErrorV1 }>;

type ProviderConnectionOpenInput = TeamCredentialBrokerSourceOpenInput & Readonly<{
  source: ProviderConnectionSource;
}>;

type RuntimeCredentialResult = Awaited<ReturnType<typeof resolveRuntimeProviderCredential>>;
type RuntimeCredentialLease = Extract<RuntimeCredentialResult, { ok: true }>['lease'];

type SourceSavedSecretAdmissionInput = Readonly<{
  source: ProviderConnectionSource;
  machineId: string;
  expectedScopeKey: string;
  operationContext?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1;
  signal?: AbortSignal;
}>;

export type ProviderConnectionRegistryReader = <TResult>(
  read: (registry: ProviderContributionRegistryView) => TResult | Promise<TResult>,
) => Promise<TResult>;

function fail(
  code: ProviderErrorV1['code'],
  source: ProviderConnectionSource,
  machineId: string,
  cause?: unknown,
): Readonly<{ ok: false; error: ProviderErrorV1 }> {
  return { ok: false, error: createProviderErrorV1(code, { connectionId: source.connectionId, machineId }, cause) };
}

export function supportsTeamProviderConnectionDeployment(
  deployment: ResolvedProviderConnectionRecord['deployment'],
): boolean {
  return deployment.kind === 'external';
}

function selectCredential(input: Readonly<{
  record: ResolvedProviderConnectionRecord;
  protocol: ProviderWireProtocol;
  expectedTransport?: AgentProviderCredentialTransport;
}>): Readonly<{ slotId: string; transport: ProviderCredentialTransportV1 }> | null {
  const credential = input.record.source.kind === 'contribution'
    ? input.record.source.definition.credential
    : input.record.source.template.credential;
  if (!credential) return null;
  const transports = credential.transports.filter((candidate) => (
    candidate.uses.includes('runtime')
    && candidate.protocols.includes(input.protocol)
    && candidate.destination.kind === 'httpHeader'
  ));
  // The pinned final hop carries the selected primary and required companion headers.
  // Other transports for the same Provider protocol are valid for their
  // native Agent consumers and must not make this adapter ambiguous.
  const selected = input.expectedTransport
    ? transports.find((candidate) => (
        candidate.id === input.expectedTransport!.id
        && JSON.stringify(candidate) === JSON.stringify(input.expectedTransport)
      )) ?? null
    : transports.length === 1 ? transports[0]! : null;
  if (!selected || selected.additionalCredentials?.some(row => row.destination.kind !== 'httpHeader')) return null;
  return { slotId: credential.slotId, transport: selected };
}

/**
 * Projects the exact current Provider facts required by Team delivery. The
 * Provider registry remains the sole endpoint, grant, catalog and credential
 * binding owner. Sealed credential descriptors are opened by the Saved Secret
 * owner; this adapter never probes, refreshes or acquires native material.
 */
export function resolveProviderConnectionBrokerSource(
  input: ResolveProviderConnectionBrokerSourceInput,
): ResolveResult {
  const result = resolveProviderConnectionSource(input);
  return result.ok ? result : { ...result, error: sharedConnectionErrorV1(result.error) };
}

function resolveProviderConnectionSource(input: ResolveProviderConnectionBrokerSourceInput): ResolveResult {
  const resolution = resolveProviderConnectionForMachine({
    connectionId: input.source.connectionId,
    machineId: input.machineId,
    providerSettings: input.providerSettings,
    registry: input.registry,
    dnsEvidenceByEndpointUrl: input.dnsEvidenceByEndpointUrl,
    ...(input.localCandidateUrlsByConnectionId
      ? { localCandidateUrlsByConnectionId: input.localCandidateUrlsByConnectionId }
      : {}),
  });
  if (resolution.status !== 'resolved') {
    return fail(
      resolution.status === 'endpoint_unresolved'
        ? 'provider_endpoint_unavailable'
        : 'provider_connection_invalid',
      input.source,
      input.machineId,
    );
  }
  return projectProviderConnectionSource(input, resolution.record);
}

function projectProviderConnectionSource(
  input: Pick<ResolveProviderConnectionBrokerSourceInput,
    'source' | 'machineId' | 'endpointTemplateId' | 'protocol' | 'expectedCredentialTransport'
    | 'accountSettings' | 'providerSettings' | 'savedSecretMaterializer' | 'registry'>,
  record: ResolvedProviderConnectionRecord,
): ResolveResult {
  // Before consent: turning a changed connection on again does not share its new version.
  const sourceFingerprint = resolveProviderConnectionSecurityFingerprintMatch(record, input.source.connectionSecurityFingerprint);
  if (!sourceFingerprint.matches) return fail('shared_connection_changed', input.source, input.machineId);
  if (!record.authorization.authorized) {
    return fail(record.authorization.errorCode, input.source, input.machineId);
  }
  if (!supportsTeamProviderConnectionDeployment(record.deployment)) {
    return fail('provider_authorization_changed', input.source, input.machineId);
  }
  const endpoint = record.endpoints.find((candidate) => (
    candidate.endpointTemplateId === input.endpointTemplateId
    && candidate.protocol === input.protocol
  ));
  if (!endpoint) return fail('provider_endpoint_unavailable', input.source, input.machineId);
  const credential = selectCredential({
    record,
    protocol: input.protocol,
    ...(input.expectedCredentialTransport
      ? { expectedTransport: input.expectedCredentialTransport }
      : {}),
  });
  if (!credential || credential.slotId !== input.source.credentialSlotId) {
    return fail('provider_credential_transport_unavailable', input.source, input.machineId);
  }
  const materializer = input.savedSecretMaterializer;
  const reference = resolveProviderCredentialReference({
    providerSettings: input.providerSettings,
    accountSettings: input.accountSettings,
    savedSecretMaterializer: materializer,
    connectionId: record.connectionId,
    machineId: input.machineId,
    credentialSlotId: credential.slotId,
    required: true,
    additionalCredentials: credential.transport.additionalCredentials,
  });
  if (!reference.ok) return reference;
  if (reference.reference.kind === 'apiKey') {
    const refs = [reference.reference.secretId, ...(reference.reference.additionalCredentials ?? []).map(row => row.secretId)];
    for (const ref of refs) {
      // The reference owner already admitted personal settings storage.
      // Only shared resources can contain a native external source.
      if (parseSavedSecretRefV1(ref).kind === 'personal') continue;
      const content = materializer.resolveContent(ref);
      if (content.status === 'forbidden'
        || content.status === 'ready' && content.content.v === 2 && content.content.source.kind === 'external') {
        return fail('provider_credential_transport_unavailable', input.source, input.machineId);
      }
    }
  }
  const contribution = record.source.kind === 'contribution' ? record.source : null;
  return {
    ok: true,
    snapshot: {
      source: input.source,
      ...(record.source.kind === 'custom' ? { provider: null, customTemplate: record.source.template } : {
        provider: {
          identity: { pluginId: record.source.pluginId, localId: record.source.definition.id },
          definitionRevision: record.source.definition.v,
        },
      }),
      machineId: input.machineId,
      connectionRevision: record.connection.revision,
      endpointSetFingerprint: record.endpointSetFingerprint,
      ...(contribution?.definition.requestCost?.endpointTemplateIds.includes(endpoint.endpointTemplateId)
        ? { requestCostDeclared: true as const } : {}),
      ...(contribution?.definition.quotaTelemetry ? { quotaTelemetry: contribution.definition.quotaTelemetry } : {}),
      grantFingerprint: record.authorization.grantFingerprint,
      activationOccurrenceId: contribution ? (
        input.registry.providerActivationOccurrenceIdsByPluginId?.get(contribution.pluginId)
        ?? input.registry.providersByContributionKey.get(
          contribution.contributionKey,
        )?.managedRuntime?.activationOccurrenceId
        ?? input.registry.providersByContributionKey.get(
          contribution.contributionKey,
        )?.catalogParsers?.activationOccurrenceId
        ?? null
      ) : null,
      endpoint: {
        endpointTemplateId: endpoint.endpointTemplateId,
        normalizedUrl: endpoint.normalizedUrl,
        protocol: endpoint.protocol,
        publicHeaders: endpoint.publicHeaders,
        resolvedAddresses: endpoint.resolvedAddresses,
      },
      credentialRef: {
        connectionId: record.connectionId,
        machineId: input.machineId,
        reference: reference.reference,
        transport: credential.transport,
        protocol: input.protocol,
      },
    },
  };
}

/** The endpoints carried by Direct API-key material, shared by publication and catalog projection. */
export function selectProviderConnectionDirectEndpoints(record: ResolvedProviderConnectionRecord) {
  const candidates = record.endpoints.flatMap(endpoint => {
    const credential = selectCredential({ record, protocol: endpoint.protocol });
    // Direct delivers one API key. Companion sets stay with the custodian.
    return credential && !credential.transport.additionalCredentials?.length ? [{ endpoint, credential }] : [];
  });
  return candidates.sort(({ endpoint: left }, { endpoint: right }) => compareProviderCanonicalStringsV1(
    [left.endpointTemplateId, left.protocol, left.normalizedUrl].join('\u0000'),
    [right.endpointTemplateId, right.protocol, right.normalizedUrl].join('\u0000'),
  ));
}

function readProviderDirectCustomFacts(
  template: ProviderDirectCustomFacts['template'],
  providerSettings: ProviderSettingsV1,
  connectionId: string,
): ProviderDirectCustomFacts {
  return {
    template,
    manualModels: readOwnRecordValue(providerSettings.manualModelsByConnectionId, connectionId) ?? [],
  };
}

/** Enters the existing exact Provider snapshot owner and adds every published endpoint. */
export function resolveProviderConnectionDirectSourceSnapshot(input: Readonly<{
  source: ProviderConnectionSource;
  machineId: string;
  accountSettings: unknown;
  providerSettings: ProviderSettingsV1;
  savedSecretMaterializer: SavedSecretMaterializerV1;
  registry: ProviderContributionRegistryView;
  dnsEvidenceByEndpointUrl: ProviderEndpointDnsEvidence;
}>): ResolveResult<ProviderConnectionDirectSourceSnapshot> {
  const resolution = resolveProviderConnectionForMachine({
    connectionId: input.source.connectionId,
    machineId: input.machineId,
    providerSettings: input.providerSettings,
    registry: input.registry,
    dnsEvidenceByEndpointUrl: input.dnsEvidenceByEndpointUrl,
  });
  if (resolution.status !== 'resolved') {
    return fail(
      resolution.status === 'endpoint_unresolved'
        ? 'provider_endpoint_unavailable'
        : 'provider_connection_invalid',
      input.source,
      input.machineId,
    );
  }
  const candidates = selectProviderConnectionDirectEndpoints(resolution.record);
  const candidate = candidates[0];
  if (!candidate || candidate.credential.slotId !== input.source.credentialSlotId) {
    return fail('provider_credential_transport_unavailable', input.source, input.machineId);
  }
  const { endpoint } = candidate;
  const resolved = projectProviderConnectionSource({
    ...input,
    endpointTemplateId: endpoint.endpointTemplateId,
    protocol: endpoint.protocol,
  }, resolution.record);
  if (!resolved.ok) return resolved;
  const snapshot = {
    ...resolved.snapshot,
    directEndpoints: candidates.map(({ endpoint, credential }) => ({
      endpointTemplateId: endpoint.endpointTemplateId, normalizedUrl: endpoint.normalizedUrl, protocol: endpoint.protocol,
      publicHeaders: endpoint.publicHeaders, resolvedAddresses: endpoint.resolvedAddresses, credentialTransport: credential.transport,
    })),
  };
  return {
    ok: true,
    snapshot: snapshot.provider === null ? {
      ...snapshot,
      custom: readProviderDirectCustomFacts(snapshot.customTemplate, input.providerSettings, input.source.connectionId),
    } : snapshot,
  };
}

/**
 * Direct-material preparation is an operation boundary: it admits the source's
 * Saved Secret against the Home (teams-lane-10 08 §5.8) and resolves the
 * source from the admitted Account snapshot, so a revocation whose
 * AccountChange hint was missed is never prepared for recipients. An unchanged
 * catalog publishes nothing, so this admission cannot wake the reconciler
 * that called it.
 */
export async function resolveAdmittedProviderConnectionDirectSourceSnapshot(input: Readonly<{
  source: ProviderConnectionSource;
  machineId: string;
  expectedScopeKey: string;
  registry: ProviderContributionRegistryView;
  dnsEvidenceByEndpointUrl: ProviderEndpointDnsEvidence;
  getAccountSettingsSnapshot: () => ActiveAccountSettingsSnapshot | null;
  signal?: AbortSignal;
}>): Promise<ResolveResult<ProviderConnectionDirectSourceSnapshot>> {
  return resolveAdmittedProviderConnectionSourceSnapshot(input);
}

type AdmittedProviderConnectionSourceInput = Readonly<{
  source: ProviderConnectionSource;
  machineId: string;
  expectedScopeKey: string;
  registry: ProviderContributionRegistryView;
  dnsEvidenceByEndpointUrl: ProviderEndpointDnsEvidence;
  getAccountSettingsSnapshot: () => ActiveAccountSettingsSnapshot | null;
  operationContext?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1;
  signal?: AbortSignal;
}>;
type SelectedProviderSourceEndpoint = Readonly<{ endpointTemplateId: string; protocol: ProviderWireProtocol; credentialTransport: ProviderCredentialTransportV1 }>;

/** Source-only admission shared by direct export and native installation. An
 * exact selected endpoint/transport is supplied by native Provider admission;
 * direct export carries every endpoint its key serves. */
export async function resolveAdmittedProviderConnectionSourceSnapshot(
  input: AdmittedProviderConnectionSourceInput & Readonly<{ endpoint: SelectedProviderSourceEndpoint }>,
): Promise<ResolveResult>;
export async function resolveAdmittedProviderConnectionSourceSnapshot(
  input: AdmittedProviderConnectionSourceInput & Readonly<{ endpoint?: undefined }>,
): Promise<ResolveResult<ProviderConnectionDirectSourceSnapshot>>;
export async function resolveAdmittedProviderConnectionSourceSnapshot(
  input: AdmittedProviderConnectionSourceInput & Readonly<{ endpoint?: SelectedProviderSourceEndpoint }>,
): Promise<ResolveResult> {
  const resolveFrom = (snapshot: ActiveAccountSettingsSnapshot) => {
    if (snapshot.scopeKey !== input.expectedScopeKey || input.signal?.aborted) {
      return fail('provider_authorization_changed', input.source, input.machineId);
    }
    const catalog = snapshot.providerConnectionsCatalog;
    if (catalog?.status !== 'ready') {
      return input.endpoint ? fail('provider_authorization_changed', input.source, input.machineId) : {
        ok: false as const,
        error: createProviderCatalogAdmissionError(catalog, {
          connectionId: input.source.connectionId, machineId: input.machineId,
        }),
      };
    }
    return input.endpoint
      ? resolveProviderConnectionBrokerSource({
        source: input.source, machineId: input.machineId, endpointTemplateId: input.endpoint.endpointTemplateId,
        protocol: input.endpoint.protocol, expectedCredentialTransport: input.endpoint.credentialTransport,
        accountSettings: snapshot.settings, providerSettings: readProviderSettingsForCli(snapshot).settings,
        savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(snapshot, {
          isCurrent: () => !input.signal?.aborted,
        }), registry: input.registry,
        dnsEvidenceByEndpointUrl: input.dnsEvidenceByEndpointUrl,
      }) : resolveProviderConnectionDirectSourceSnapshot({
        source: input.source,
        machineId: input.machineId,
        accountSettings: snapshot.settings,
        providerSettings: readProviderSettingsForCli(snapshot).settings,
        savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(snapshot, {
          isCurrent: () => !input.signal?.aborted,
        }),
        registry: input.registry,
        dnsEvidenceByEndpointUrl: input.dnsEvidenceByEndpointUrl,
      });
  };
  const catalog = await prepareProviderConnectionsCatalogForCli({ expectedScopeKey: input.expectedScopeKey,
    operationContext: input.operationContext, signal: input.signal });
  if (catalog.status !== 'ready') return { ok: false, error: createProviderCatalogAdmissionError(catalog, {
    connectionId: input.source.connectionId, machineId: input.machineId,
  }) };
  const current = input.getAccountSettingsSnapshot();
  if (!current || current.scopeKey !== input.expectedScopeKey || input.signal?.aborted) {
    return fail('provider_authorization_changed', input.source, input.machineId);
  }
  const admitted = await admitProviderConnectionSourceSavedSecrets(input, current, input.endpoint?.credentialTransport);
  return admitted.ok ? resolveFrom(admitted.snapshot) : admitted;
}

async function admitProviderConnectionSourceSavedSecrets(
  input: SourceSavedSecretAdmissionInput,
  snapshot: ActiveAccountSettingsSnapshot,
  transport?: ProviderCredentialTransportV1,
): Promise<Readonly<{ ok: true; snapshot: ActiveAccountSettingsSnapshot } | { ok: false; error: ProviderErrorV1 }>> {
  const providerSettings = readProviderSettingsForCli(snapshot).settings;
  // Binding selection does not require opened material. The direct selector
  // excludes companion sets; native preparation supplies its selected transport.
  const references = [input.source.credentialSlotId,
    ...(transport?.additionalCredentials ?? []).map(row => row.slotId)]
    .flatMap(slotId => {
      const ref = resolveProviderSecretBindingIdV1(providerSettings, input.source.connectionId, input.machineId, slotId);
      return ref === null ? [] : [{ ref }];
    });
  if (!references.length) return { ok: true, snapshot };
  try {
    const admitted = await refreshSavedSecretCatalogForOperation({
      expectedScopeKey: input.expectedScopeKey,
      operationContext: input.operationContext,
      references,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    return { ok: true, snapshot: admitted };
  } catch (error) {
    return { ok: false, error: providerSavedSecretAdmissionError(error, {
      connectionId: input.source.connectionId, machineId: input.machineId,
    }) };
  }
}

/** A new broker open or request acquires the custodian's selected references
 * before using the catalog. Native installation supplies an admitted snapshot. */
async function projectBrokerSourceWithSavedSecretAdmission(input: Readonly<{
  source: ProviderConnectionSource;
  machineId: string;
  snapshot: ActiveAccountSettingsSnapshot;
  brokerSignal?: AbortSignal;
  captureOnly?: true;
  transport?: ProviderCredentialTransportV1;
  project(snapshot: ActiveAccountSettingsSnapshot, materializer: SavedSecretMaterializerV1): ResolveResult;
}>) {
  let snapshot = input.snapshot;
  const expectedScopeKey = input.snapshot.scopeKey;
  const signal = input.brokerSignal;
  const lifetime = getActiveAccountSettingsSnapshotLifetimeToken();
  if (signal) {
    if (!expectedScopeKey) return fail('provider_authorization_changed', input.source, input.machineId);
    const admitted = await admitProviderConnectionSourceSavedSecrets({
      source: input.source, machineId: input.machineId, expectedScopeKey, signal,
    }, snapshot, input.transport);
    if (!admitted.ok) return admitted;
    // Keep connection and grant facts fixed for this projection.
    snapshot = {
      ...snapshot,
      savedSecretResources: admitted.snapshot.savedSecretResources,
      savedSecretCatalogState: admitted.snapshot.savedSecretCatalogState,
      settingsSecretsReadKeys: admitted.snapshot.settingsSecretsReadKeys,
    };
  }
  const isCurrent = signal ? () => !signal.aborted
    && getActiveAccountSettingsSnapshotLifetimeToken() === lifetime : undefined;
  const materializer = createSavedSecretMaterializerFromSnapshotV1(snapshot, {
    reuseOpenedContents: !input.captureOnly,
    isCurrent,
  });
  const result = input.project(snapshot, materializer);
  return result.ok ? { ok: true as const, source: result.snapshot, snapshot, materializer } : result;
}

/** Direct material captures plaintext and therefore pins the exact Saved
 * Secret record. Unlike broker requests, which intentionally acquire the
 * latest value for every request, a rotated direct credential must invalidate
 * the captured snapshot before it can be published. */
export async function isProviderConnectionDirectSourceCurrent(input: Readonly<{
  expected: ProviderConnectionSourceSnapshot & Readonly<{ custom?: ProviderDirectCustomFacts }>;
  registry: ProviderContributionRegistryView;
  dnsEvidenceByEndpointUrl: ProviderEndpointDnsEvidence;
  localCandidateUrlsByConnectionId?: ResolveProviderConnectionBrokerSourceInput['localCandidateUrlsByConnectionId'];
  getAccountSettingsSnapshot: () => ActiveAccountSettingsSnapshot | null;
}>): Promise<boolean> {
  try {
    const accountSnapshot = input.getAccountSettingsSnapshot();
    if (!accountSnapshot) return false;
    const providerSettings = readProviderSettingsForCli(accountSnapshot).settings;
    const current = resolveProviderConnectionBrokerSource({
      source: input.expected.source,
      machineId: input.expected.machineId,
      endpointTemplateId: input.expected.endpoint.endpointTemplateId,
      protocol: input.expected.endpoint.protocol,
      expectedCredentialTransport: input.expected.credentialRef.transport,
      accountSettings: accountSnapshot.settings,
      providerSettings,
      savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(accountSnapshot),
      registry: input.registry,
      dnsEvidenceByEndpointUrl: input.dnsEvidenceByEndpointUrl,
      ...(input.localCandidateUrlsByConnectionId
        ? { localCandidateUrlsByConnectionId: input.localCandidateUrlsByConnectionId }
        : {}),
    });
    if (!current.ok) return false;
    if (input.expected.custom && (current.snapshot.provider !== null || !isDeepStrictEqual(
      input.expected.custom,
      readProviderDirectCustomFacts(current.snapshot.customTemplate, providerSettings, input.expected.source.connectionId),
    ))) return false;
    const expectedReference = input.expected.credentialRef.reference;
    const currentReference = current.snapshot.credentialRef.reference;
    return expectedReference.kind === 'apiKey'
      && currentReference.kind === 'apiKey'
      && expectedReference.secretId === currentReference.secretId
      && expectedReference.secretRecordFingerprint === currentReference.secretRecordFingerprint
      && JSON.stringify(expectedReference.additionalCredentials) === JSON.stringify(currentReference.additionalCredentials);
  } catch {
    return false;
  }
}

/**
 * Materializes the unrendered Provider credential only for the source-owned
 * direct-delivery producer. Broker/runtime callers continue to receive only
 * the rendered, redaction-leased HTTP projection.
 */
export async function materializeProviderConnectionDirectCredential(input: Readonly<{
  expected: ProviderConnectionSourceSnapshot;
  registry: ProviderContributionRegistryView;
  dnsEvidenceByEndpointUrl: ProviderEndpointDnsEvidence;
  localCandidateUrlsByConnectionId?: ResolveProviderConnectionBrokerSourceInput['localCandidateUrlsByConnectionId'];
  getAccountSettingsSnapshot: () => ActiveAccountSettingsSnapshot | null;
}>): Promise<ProviderCredentialPlaintextResultForSpawn> {
  const accountSnapshot = input.getAccountSettingsSnapshot();
  if (!accountSnapshot) return fail('provider_authorization_changed', input.expected.source, input.expected.machineId);
  const catalog = accountSnapshot.providerConnectionsCatalog;
  if (catalog?.status !== 'ready') {
    return { ok: false, error: createProviderCatalogAdmissionError(catalog, {
      connectionId: input.expected.source.connectionId,
      machineId: input.expected.machineId,
    }) };
  }
  const current = resolveProviderConnectionSource({
    source: input.expected.source,
    machineId: input.expected.machineId,
    endpointTemplateId: input.expected.endpoint.endpointTemplateId,
    protocol: input.expected.endpoint.protocol,
    expectedCredentialTransport: input.expected.credentialRef.transport,
    accountSettings: accountSnapshot.settings,
    providerSettings: readProviderSettingsForCli(accountSnapshot).settings,
    savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(accountSnapshot),
    registry: input.registry,
    dnsEvidenceByEndpointUrl: input.dnsEvidenceByEndpointUrl,
    ...(input.localCandidateUrlsByConnectionId
      ? { localCandidateUrlsByConnectionId: input.localCandidateUrlsByConnectionId }
      : {}),
  });
  if (!current.ok) return current;
  const reference = current.snapshot.credentialRef.reference;
  if (reference.kind === 'team_direct') {
    return {
      ok: false,
      error: createProviderErrorV1('provider_authorization_changed', {
        connectionId: input.expected.source.connectionId,
        machineId: input.expected.machineId,
      }),
    };
  }
  return resolveProviderCredentialPlaintext({
    reference,
    accountSettings: accountSnapshot.settings,
    savedSecretMaterializer: createSavedSecretMaterializerFromSnapshotV1(accountSnapshot),
    settingsSecretsReadKeys: accountSnapshot.settingsSecretsReadKeys,
    connectionId: current.snapshot.credentialRef.connectionId,
    machineId: current.snapshot.credentialRef.machineId,
  });
}

/**
 * Re-resolves every source fact and then delegates plaintext rendering,
 * current Saved Secret verification and redaction to the canonical runtime
 * credential owner. The returned lease is request-scoped and must be closed by
 * the caller.
 */
export async function materializeProviderConnectionBrokerSource(input: Readonly<{
  expected: ProviderConnectionBrokerSourceSnapshot;
  requireContribution?: true;
  registry: ProviderContributionRegistryView;
  dnsEvidenceByEndpointUrl: ProviderEndpointDnsEvidence;
  localCandidateUrlsByConnectionId?: ResolveProviderConnectionBrokerSourceInput['localCandidateUrlsByConnectionId'];
  getAccountSettingsSnapshot: () => ActiveAccountSettingsSnapshot | null;
  /** Native callers already completed Saved Secret admission in their invocation. */
  brokerSignal?: AbortSignal;
}>): Promise<Awaited<ReturnType<typeof resolveRuntimeProviderCredential>>> {
  const accountSnapshot = input.getAccountSettingsSnapshot();
  if (accountSnapshot?.providerConnectionsCatalog?.status !== 'ready') {
    return {
      ok: false,
      error: createProviderErrorV1('provider_authorization_changed', {
        connectionId: input.expected.source.connectionId,
        machineId: input.expected.machineId,
      }),
    };
  }
  const projected = await projectBrokerSourceWithSavedSecretAdmission({
    source: input.expected.source,
    machineId: input.expected.machineId,
    snapshot: accountSnapshot,
    brokerSignal: input.brokerSignal,
    transport: input.expected.credentialRef.transport,
    project: (snapshot, savedSecretMaterializer) => resolveProviderConnectionBrokerSource({
      source: input.expected.source, machineId: input.expected.machineId,
      endpointTemplateId: input.expected.endpoint.endpointTemplateId,
      protocol: input.expected.endpoint.protocol,
      // The open already carries the exact selected transport; final
      // materialization must too, or a Provider publishing
      // several runtime header transports for one protocol becomes ambiguous
      // here and no request can be brokered.
      expectedCredentialTransport: input.expected.credentialRef.transport,
      accountSettings: snapshot.settings,
      providerSettings: readProviderSettingsForCli(snapshot).settings,
      savedSecretMaterializer,
      registry: input.registry,
      dnsEvidenceByEndpointUrl: input.dnsEvidenceByEndpointUrl,
      ...(input.localCandidateUrlsByConnectionId
        ? { localCandidateUrlsByConnectionId: input.localCandidateUrlsByConnectionId }
        : {}),
    }),
  });
  if (!projected.ok) return projected;
  if (input.requireContribution && !projected.source.provider) {
    return fail('provider_authorization_changed', input.expected.source, input.expected.machineId);
  }
  return resolveRuntimeProviderCredential({
    credentialRef: projected.source.credentialRef,
    // Broker source selection already refused native external material.
    // Render through the same Saved Secret owner and its request-local opens.
    resolveSavedSecretMaterializer: async () => projected.materializer,
    // Materialize from the exact current snapshot whose connection, grant,
    // endpoint and credential slot were just revalidated. The credential
    // reference deliberately comes from that current snapshot so rotation of
    // the Saved Secret in the pinned slot is adopted at request time.
    getAccountSettingsSnapshot: () => projected.snapshot,
  });
}

/**
 * Captures the admitted Provider destination once for the pinned HTTP transport.
 * The transport acquires a fresh lease from the current Saved Secret per request.
 */
export function createProviderConnectionBrokerSourceOpen(input: Readonly<{
  acquireRequestCostParser?(identity: Readonly<{ pluginId: string; localId: string }>): Promise<import('@/plugins/projection/registry/types').ResolvedProviderRequestCostParser | null>;
  machineId: string;
  readResource(
    resourceId: string,
    signal: AbortSignal,
  ): Promise<Readonly<{
    teamId?: string | null;
    source: TeamCredentialSourceBindingV1;
    brokerPlacement: TeamCredentialBrokerPlacementV1 | null;
    revision: number;
    enabled: boolean;
  }> | null>;
  withRegistry: ProviderConnectionRegistryReader;
  getAccountSettingsSnapshot: () => ActiveAccountSettingsSnapshot | null;
  collectDnsEvidence(input: Readonly<{
    source: ProviderConnectionSource;
    registry: ProviderContributionRegistryView;
    signal: AbortSignal;
  }>): Promise<ProviderEndpointDnsEvidence>;
  resolveAddresses?: (hostname: string) => Promise<readonly string[]>;
  localCandidateUrlsByConnectionId?: ResolveProviderConnectionBrokerSourceInput['localCandidateUrlsByConnectionId'];
  openProviderConnectionTransport: ProviderConnectionHttpTransport['open'];
  resolveExactSelection?(input: Readonly<{
    machineId: string;
    teamId: string | null;
    resourceId: string;
    expectedResourceRevision: number;
    source: ProviderConnectionSource;
    application: ProviderConnectionOpenInput['application'];
    modelId: string;
    sourceRevision: string;
    signal: AbortSignal;
  }>): Promise<Readonly<{
    endpointTemplateId: string;
    protocol: ProviderWireProtocol;
    credentialTransport: ProviderCredentialTransportV1;
  }> | null>;
}>): (request: ProviderConnectionOpenInput) => Promise<TeamCredentialBrokerOpenedSource
  | Readonly<{ unavailable: TeamCredentialBrokerSourceOpenFailureReason; failureCause?: ActionFailureCauseV1 }>> {
  const unavailable = (reason: TeamCredentialBrokerSourceOpenFailureReason, cause?: unknown): Readonly<{
    unavailable: TeamCredentialBrokerSourceOpenFailureReason;
    failureCause?: ActionFailureCauseV1;
  }> => ({ unavailable: reason, ...(cause === undefined ? {} : { failureCause: projectActionFailureCauseV1(cause) }) });
  return async (request) => {
    if (request.brokerMachineId !== input.machineId) return unavailable('broker_machine_mismatch');
    if (request.signal.aborted) return unavailable('request_cancelled');

    const capture = await input.withRegistry(async (registry) => {
      const applicationBaseUrl = resolveProviderConnectionBrokerDownstreamUrl(registry, request.application);
      if (!applicationBaseUrl) return unavailable('application_unavailable');
      const resource = await input.readResource(request.resourceId, request.signal);
      if (!teamCredentialBrokerResourceAcceptsMachine(resource, request.brokerMachineId)
        || !sameTeamCredentialBrokerSource(resource.source, request.source)) return unavailable('resource_not_current');
      const exactSelection = request.operation.kind === 'session' || request.operation.kind === 'execution_run'
        ? await (async () => {
          if (
            !input.resolveExactSelection
            || resource?.teamId === undefined
            || !request.modelId
            || !request.sourceRevision
          ) return null;
          return await input.resolveExactSelection({
              machineId: input.machineId,
              teamId: resource.teamId,
              resourceId: request.resourceId,
              expectedResourceRevision: request.resourceRevision,
              source: request.source,
              application: request.application,
              modelId: request.modelId,
              sourceRevision: request.sourceRevision,
              signal: request.signal,
            });
        })()
      : null;
      if ((request.operation.kind === 'session' || request.operation.kind === 'execution_run')
        && !exactSelection) return unavailable('source_selection_unavailable');
      if (exactSelection?.protocol !== undefined
        && exactSelection.protocol !== request.application.protocol) return unavailable('source_protocol_mismatch');

      const captured = input.getAccountSettingsSnapshot();
      if (!captured?.scopeKey) return unavailable('account_snapshot_unavailable');
      const catalog = captured.providerConnectionsCatalog?.status === 'ready'
        ? captured.providerConnectionsCatalog
        : await prepareProviderConnectionsCatalogForCli({ expectedScopeKey: captured.scopeKey, signal: request.signal });
      const accountSnapshot = input.getAccountSettingsSnapshot();
      if (catalog.status !== 'ready') throw createProviderCatalogAdmissionError(catalog);
      if (accountSnapshot?.scopeKey !== captured.scopeKey) return unavailable('account_snapshot_unavailable');
      const dnsEvidenceByEndpointUrl = await input.collectDnsEvidence({
        source: request.source,
        registry,
        signal: request.signal,
      });
      const providerSettings = readProviderSettingsForCli(accountSnapshot).settings;
      const resolution = resolveProviderConnectionForMachine({
        connectionId: request.source.connectionId,
        machineId: input.machineId,
        providerSettings,
        registry,
        dnsEvidenceByEndpointUrl,
        ...(input.localCandidateUrlsByConnectionId
          ? { localCandidateUrlsByConnectionId: input.localCandidateUrlsByConnectionId }
          : {}),
      });
      if (resolution.status !== 'resolved' || !supportsTeamProviderConnectionDeployment(resolution.record.deployment)) {
        return unavailable('endpoint_resolution_unavailable');
      }
      const endpoints = resolution.record.endpoints.filter((candidate) => (
        candidate.protocol === request.application.protocol
        && (!exactSelection
          || candidate.endpointTemplateId === exactSelection.endpointTemplateId)
      ));
      // Private Session/Run opens consume the canonical exact source endpoint
      // above. One-shot external/resource-test admission currently carries
      // only the protocol, so refuse ambiguity rather than guessing among
      // same-protocol Provider destinations.
      if (endpoints.length !== 1) return unavailable('endpoint_selection_unavailable');
      const resolved = await projectBrokerSourceWithSavedSecretAdmission({
        source: request.source,
        machineId: input.machineId,
        snapshot: accountSnapshot,
        brokerSignal: request.signal,
        captureOnly: true,
        transport: exactSelection?.credentialTransport ?? selectCredential({
          record: resolution.record, protocol: request.application.protocol,
        })?.transport,
        project: (snapshot, savedSecretMaterializer) => projectProviderConnectionSource({
          source: request.source, machineId: input.machineId,
          endpointTemplateId: endpoints[0]!.endpointTemplateId,
          protocol: request.application.protocol,
          ...(exactSelection
            ? { expectedCredentialTransport: exactSelection.credentialTransport }
            : {}),
          accountSettings: snapshot.settings,
          providerSettings,
          savedSecretMaterializer,
          registry,
        }, resolution.record),
      });
      if (!resolved.ok) {
        preserveBrokerSourceHealthFailure(sharedConnectionErrorV1(resolved.error));
        return unavailable('source_selection_unavailable');
      }
      if (resolved.source.provider && resolved.source.activationOccurrenceId === null) {
        return unavailable('activation_occurrence_unavailable');
      }
      let endpoint = resolved.source.endpoint;
      // Configuration-only grants can resolve a source without network evidence.
      // The daemon's pinned HTTP transport needs the addresses admitted for dispatch.
      if (endpoint.resolvedAddresses.length === 0) {
        const dispatch = await assessProviderDispatch({
          record: resolution.record,
          providerSettings,
          endpoint: endpoints[0]!,
          lifetime: createProviderOperationLifetime({ signal: request.signal }),
          resolveAddresses: input.resolveAddresses,
        });
        if (!dispatch.ok) {
          preserveBrokerSourceHealthFailure(sharedConnectionErrorV1(dispatch.error));
          return unavailable('endpoint_resolution_unavailable');
        }
        endpoint = { ...endpoint, resolvedAddresses: dispatch.addresses };
      }
      return { snapshot: { ...resolved.source, endpoint }, registry, dnsEvidenceByEndpointUrl, applicationBaseUrl, scopeKey: captured.scopeKey };
    }).catch(error => {
      preserveBrokerSourceHealthFailure(error);
      return unavailable('source_currentness_unknown', error);
    });
    if ('unavailable' in capture) return capture;
    const expected = capture.snapshot;
    const requestCost = request.operation.kind === 'external_api_key' && expected.provider && expected.requestCostDeclared === true
      ? await input.acquireRequestCostParser?.(expected.provider.identity).catch(() => null)
      : null;
    const requestCostParser = requestCost && requestCost.activationOccurrenceId === expected.activationOccurrenceId
      && requestCost.endpointTemplateIds.includes(expected.endpoint.endpointTemplateId)
      ? (usage: unknown) => requestCost.isCurrent() ? requestCost.parse(usage) : null
      : undefined;
    const reopen = async (rejoinSignal: AbortSignal): Promise<TeamCredentialBrokerOpenedSource
      | Readonly<{ unavailable: TeamCredentialBrokerSourceOpenFailureReason }>> => {
      const isCurrent = async (
        signal: AbortSignal = rejoinSignal,
      ): Promise<boolean> => {
        return !signal.aborted && input.getAccountSettingsSnapshot()?.scopeKey === capture.scopeKey;
      };
      const acquireRequestCredential = async (signal = rejoinSignal): Promise<RuntimeCredentialLease | null> => {
        if (!await isCurrent(signal)) return null;
        try {
          const materialized = await materializeProviderConnectionBrokerSource({
            expected,
            brokerSignal: signal,
            registry: capture.registry,
            dnsEvidenceByEndpointUrl: capture.dnsEvidenceByEndpointUrl,
            ...(input.localCandidateUrlsByConnectionId
              ? { localCandidateUrlsByConnectionId: input.localCandidateUrlsByConnectionId }
              : {}),
            getAccountSettingsSnapshot: () => {
              const current = input.getAccountSettingsSnapshot();
              return current?.scopeKey === capture.scopeKey ? current : null;
            },
          });
          if (!materialized.ok) return preserveBrokerSourceHealthFailure(materialized.error);
          if (signal.aborted) { materialized.lease.close(); return null; }
          return materialized.lease;
        } catch (error) {
          preserveBrokerSourceHealthFailure(error);
          throw error;
        }
      };
      let projection: Awaited<ReturnType<typeof input.openProviderConnectionTransport>>;
      try {
        projection = await input.openProviderConnectionTransport({
          applicationEndpointTemplateId: request.application.endpointTemplateId,
          applicationBaseUrl: capture.applicationBaseUrl,
          endpoint: expected.endpoint,
          signal: rejoinSignal,
          isCurrent,
          acquireRequestCredential,
        });
      } catch (error) {
        preserveBrokerSourceHealthFailure(error);
        return unavailable('source_currentness_unknown', error);
      }
      if (!projection) return unavailable(rejoinSignal.aborted ? 'request_cancelled' : 'projection_not_current');
      if (rejoinSignal.aborted || !projection.isCurrent()) {
        if (!rejoinSignal.aborted && !projection.isCurrent()) {
          await projection.retire().catch(() => undefined);
        }
        await Promise.resolve(projection.cleanup()).catch(() => undefined);
        return unavailable(rejoinSignal.aborted ? 'request_cancelled' : 'projection_not_current');
      }
      return Object.freeze({
        projection: Object.freeze({
          ...projection,
          ...(requestCostParser ? { requestCostParser } : {}),
          ...(expected.quotaTelemetry ? { access: { ...projection.access, quotaTelemetry: expected.quotaTelemetry } } : {}),
        }),
        retire: projection.retire,
        sourceMember: providerConnectionBrokerSourceMember(request.source),
        reopen,
      });
    };
    return await reopen(request.signal);
  };
}
