import { assessProviderEndpoint, classifyProviderEndpointSyntaxScope } from '@happier-dev/protocol/providers/safety/url';
import { createProviderAccountGrantFingerprintV1, createProviderConnectionSecurityFingerprintV1, createProviderConnectionSecurityFingerprintV2, createProviderEndpointSetFingerprintV1, createProviderEndpointSetFingerprintV2, createProviderMachineGrantFingerprintV1, PROVIDER_CONNECTION_SECURITY_CONTRACT_VERSION_V1 } from '@happier-dev/protocol/providers/securityFingerprintsV1';
import { resolveProviderGrantV1 } from '@happier-dev/protocol/providers/settings/operationsV1';
import { ProviderConnectionIdSchema, ProviderMachineIdSchema } from '@happier-dev/protocol/providers/ids';
import { resolveProviderManagedRuntimeFromContributionV1, resolveManagedPurposeBindingIntentsV1 as resolveManagedPurposeBindingIntents } from '@happier-dev/protocol/providers/contributions';
import type { ProviderConnectionId, ProviderConnectionV1, ProviderEndpointTemplateV1, ProviderManagedSecurityEndpointV1, ProviderSettingsV1 } from '@happier-dev/protocol';
import type { ProviderConnectionSecurityFingerprintV1 } from '@happier-dev/protocol/providers';
import { ProviderConnectionSecurityFingerprintV1Schema, isProviderDestinationGrantFingerprintV2,
  selectProviderSecurityFingerprintProjectionV1, type ProviderSecurityFingerprintValuesV1 } from '@happier-dev/protocol/providers/fingerprints';
import { readProviderConnectionSourceFactsV1, type ProviderConnectionSourceFactsV1 } from '@happier-dev/protocol/providers/connections/sourceFactsV1';
import { resolveEffectiveProviderEndpointV1 } from '@happier-dev/protocol/providers/connections/v1';
import { providerEndpointPolicySecurityFactsV1 } from '@happier-dev/protocol/providers/contributions';

import type { ProviderSettingsReadResultV1 } from '@happier-dev/protocol';
import { getProviderContribution } from './lookup';
import type {
  ProviderConnectionResolution,
  ResolveProviderConnectionForMachineInput,
  ResolvedProviderConnectionAuthorization,
  ResolvedProviderConnectionEndpoint,
  ResolvedProviderConnectionRecord,
  ResolvedProviderConnectionSource,
} from './types';


class ProviderEndpointRealizationError extends Error {
  readonly code: 'local_candidate_required' | 'unknown_local_candidate';

  constructor(code: ProviderEndpointRealizationError['code'], message: string) {
    super(message);
    this.name = 'ProviderEndpointRealizationError';
    this.code = code;
  }
}

function validateOverrideIds(
  connection: ProviderConnectionV1,
  endpointTemplateIds: ReadonlySet<string>,
  additionalEndpointTemplateIds: readonly string[] = [],
): boolean {
  const accountOverrides = connection.endpointOverrides ?? [];
  const machineOverrides = Object.values(connection.endpointOverridesByMachineId ?? {}).flat();
  return [...accountOverrides, ...machineOverrides]
    .every((override) => endpointTemplateIds.has(override.endpointTemplateId))
    && additionalEndpointTemplateIds.every((id) => endpointTemplateIds.has(id));
}

function resolveEndpoints(input: Readonly<{
  connection: ProviderConnectionV1;
  machineId: string;
  endpointTemplates: readonly ProviderEndpointTemplateV1[];
  custom: boolean;
  dnsEvidenceByEndpointUrl: ResolveProviderConnectionForMachineInput['dnsEvidenceByEndpointUrl'];
  localCandidateUrlsByEndpointTemplateId: ReadonlyMap<string, string> | undefined;
  configurationMachineConsent: boolean;
}>): readonly ResolvedProviderConnectionEndpoint[] {
  return input.endpointTemplates.flatMap((template) => {
    const effective = resolveEffectiveProviderEndpointV1({ connection: input.connection, template, machineId: input.machineId,
      selectedLocalCandidateUrl: input.localCandidateUrlsByEndpointTemplateId?.get(template.id) });
    if (!effective.ready || !effective.baseUrl) {
      if (effective.reason === 'local_candidate_required') throw new ProviderEndpointRealizationError('local_candidate_required', 'A local provider endpoint must be selected');
      return [];
    }
    const normalizedUrl = effective.baseUrl;
    const resolvedAddresses = input.dnsEvidenceByEndpointUrl.get(normalizedUrl);
    const assessed = assessProviderEndpoint(normalizedUrl, {
      purpose: 'configuration',
      ...(resolvedAddresses ? { resolvedAddresses } : {}),
      // This call classifies the endpoint and computes grant identity. Authorization is
      // decided separately below; setting this flag never authorizes provider use.
      privateNetworkConfirmed: true,
      ...(input.configurationMachineConsent ? { configurationScope: 'machine' as const } : {}),
    });
    const source = effective.effectiveSource === 'machineOverride'
      ? 'machine_override'
      : effective.effectiveSource === 'accountOverride'
        ? 'account_override'
        : input.custom
          ? 'custom'
          : template.localUrlCandidates ? 'contribution_local_candidate' : 'contribution';
    return [{
      endpointTemplateId: template.id,
      protocol: template.protocol,
      publicHeaders: effective.publicHeaders,
      source,
      machineOverrideApplied: effective.machineOverrideBaseUrl !== null || effective.machineOverridePublicHeaders !== null,
      normalizedUrl: assessed.normalizedUrl,
      locality: assessed.locality,
      endpointScope: assessed.scope,
      resolvedAddresses: assessed.resolvedAddresses,
      nonPublicAddresses: assessed.nonPublicAddresses,
    }];
  });
}

/** New grants use destination identity; only existing opaque grants need the historical projection. */
function fingerprintsForRecord(
  securityFacts: Parameters<typeof createProviderConnectionSecurityFingerprintV1>[0],
  endpointFacts: Parameters<typeof createProviderEndpointSetFingerprintV1>[0],
) {
  return {
    connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1Schema.parse(createProviderConnectionSecurityFingerprintV2(securityFacts)),
    endpointSetFingerprint: createProviderEndpointSetFingerprintV2(endpointFacts),
    // Captured facts serve old grants AND persisted source pins after re-consent.
    // New-only admission does no historical hashing or inventory work.
    legacyGrantFingerprints: {
      get connectionSecurityFingerprint() { return createProviderConnectionSecurityFingerprintV1(securityFacts); },
      get endpointSetFingerprint() { return createProviderEndpointSetFingerprintV1(endpointFacts); },
    },
  };
}

/** Grant and source readers share the Protocol tag-selected historical/current projection. */
export function resolveProviderConnectionSecurityFingerprintMatch(
  record: Pick<ResolvedProviderConnectionRecord, 'connectionSecurityFingerprint' | 'endpointSetFingerprint' | 'legacyGrantFingerprints'>,
  expectedConnectionSecurityFingerprint: string,
): Readonly<{ matches: boolean; fingerprints: ProviderSecurityFingerprintValuesV1 }> {
  const fingerprints = selectProviderSecurityFingerprintProjectionV1(expectedConnectionSecurityFingerprint, record);
  return { matches: fingerprints.connectionSecurityFingerprint === expectedConnectionSecurityFingerprint, fingerprints };
}

function authorizationForRecord(
  settings: ProviderSettingsV1,
  record: Readonly<{
    scope: 'account' | 'machine';
    connectionId: ProviderConnectionId;
    machineId: string;
    connectionSecurityFingerprint: ProviderConnectionSecurityFingerprintV1;
    endpointSetFingerprint: string;
    legacyGrantFingerprints?: Readonly<{ connectionSecurityFingerprint: string; endpointSetFingerprint: string }>;
    accountGrantCoversMachine?: boolean;
  }>,
): ResolvedProviderConnectionAuthorization {
  const resolution = resolveProviderGrantV1(settings, {
    scope: record.scope,
    connectionId: record.connectionId,
    machineId: record.machineId,
    connectionSecurityFingerprint: record.connectionSecurityFingerprint,
    endpointSetFingerprint: record.endpointSetFingerprint,
    ...(record.legacyGrantFingerprints ? { legacyGrantFingerprints: record.legacyGrantFingerprints } : {}),
    ...(record.accountGrantCoversMachine ? { accountGrantCoversMachine: true } : {}),
  });
  if (!resolution.authorized) {
    switch (resolution.errorCode) {
      case 'provider_connection_not_found':
        throw new TypeError('Provider connection disappeared during pure authorization resolution');
      case 'provider_connection_disabled':
      case 'provider_account_grant_stale':
      case 'provider_not_enabled_on_machine':
      case 'provider_machine_grant_stale':
        return { authorized: false, errorCode: resolution.errorCode };
    }
  }
  if (resolution.grantKind === 'account') {
    const grant = settings.accountGrants.find((candidate) => candidate.connectionId === record.connectionId);
    if (!grant) throw new TypeError('Authorized account grant disappeared during pure resolution');
    return {
      authorized: true,
      grantKind: 'account',
      grantFingerprint: createProviderAccountGrantFingerprintV1(grant),
      grantConfirmedAt: grant.confirmedAt,
    };
  }
  const grant = settings.machineGrants.find((candidate) =>
    candidate.connectionId === record.connectionId && candidate.machineId === record.machineId);
  if (!grant) throw new TypeError('Authorized machine grant disappeared during pure resolution');
  return {
    authorized: true,
    grantKind: 'machine',
    grantFingerprint: createProviderMachineGrantFingerprintV1(grant),
    grantConfirmedAt: grant.confirmedAt,
  };
}

function invalidResolution(
  connectionId: string,
  diagnostics: ProviderConnectionResolution['diagnostics'],
  reason: Extract<ProviderConnectionResolution, { status: 'invalid' }>['reason'],
): ProviderConnectionResolution {
  return { status: 'invalid', connectionId, reason, diagnostics };
}

function endpointUnresolved(
  connectionId: ProviderConnectionId,
  diagnostics: ProviderConnectionResolution['diagnostics'],
  reason: Extract<ProviderConnectionResolution, { status: 'endpoint_unresolved' }>['reason'],
): ProviderConnectionResolution {
  return { status: 'endpoint_unresolved', connectionId, reason, diagnostics };
}

function resolveProviderConnectionFromSettings(
  input: Omit<ResolveProviderConnectionForMachineInput, 'providerSettings'>,
  settingsRead: ProviderSettingsReadResultV1,
): ProviderConnectionResolution {
  const connectionIdResult = ProviderConnectionIdSchema.safeParse(input.connectionId);
  if (!connectionIdResult.success) return invalidResolution(input.connectionId, [], 'invalid_connection_id');
  const machineIdResult = ProviderMachineIdSchema.safeParse(input.machineId);
  if (!machineIdResult.success) return invalidResolution(input.connectionId, [], 'invalid_machine_id');
  const connectionId = connectionIdResult.data;
  const machineId = machineIdResult.data;
  const { settings, diagnostics } = settingsRead;
  const connection = settings.connections.find((candidate) => candidate.id === connectionId);
  if (!connection) {
    const tombstone = settings.connectionTombstones.find((candidate) => candidate.id === connectionId);
    return tombstone
      ? { status: 'deleted', connectionId, tombstone, diagnostics }
      : { status: 'missing', connectionId, diagnostics };
  }

  let source: ResolvedProviderConnectionSource;
  let facts: ProviderConnectionSourceFactsV1;
  let managedDeployment: Omit<Extract<
    ResolvedProviderConnectionRecord['deployment'],
    { kind: 'managedLocal' }
  >, 'purposeBindingIntents'> | null = null;
  let displayName = connection.displayName;
  if (connection.source.kind === 'contribution') {
    const resolvedContribution = getProviderContribution(input.registry, connection.source.contributionKey);
    if (!resolvedContribution) {
      return {
        status: 'source_unavailable',
        connectionId,
        contributionKey: connection.source.contributionKey,
        connection,
        diagnostics,
      };
    }
    source = {
      kind: 'contribution',
      contributionKey: connection.source.contributionKey,
      pluginId: resolvedContribution.pluginId,
      provenance: resolvedContribution.provenance,
      definition: resolvedContribution.definition,
    };
    facts = readProviderConnectionSourceFactsV1(resolvedContribution.definition);
    if (connection.deployment.kind === 'managedLocal') {
      const declaredManagedRuntime =
        resolvedContribution.definition.managedRuntime;
      if (!declaredManagedRuntime) {
        return invalidResolution(
          connectionId,
          diagnostics,
          'managed_deployment_unavailable',
        );
      }
      const managedRuntime = resolveProviderManagedRuntimeFromContributionV1({
        implementationIdentity: resolvedContribution.identity,
        definition: { ...resolvedContribution.definition, managedRuntime: declaredManagedRuntime },
        connectedAccountDeclarations: resolvedContribution.connectedAccountDeclarations,
      });
      managedDeployment = {
        kind: 'managedLocal',
        implementationIdentity: resolvedContribution.identity,
        managedRuntime,
      };
    }
    if (connection.displayNameMode === 'automatic') displayName = resolvedContribution.definition.name;
  } else {
    source = { kind: 'custom', template: connection.source.template };
    facts = readProviderConnectionSourceFactsV1(connection.source.template);
  }

  if (connection.deployment.kind === 'managedLocal') {
    if (!managedDeployment || source.kind !== 'contribution') {
      return invalidResolution(
        connectionId,
        diagnostics,
        'managed_deployment_unavailable',
      );
    }
    const purposeBindingIntents =
      resolveManagedPurposeBindingIntents(connection, managedDeployment);
    if (purposeBindingIntents === 'unbound') {
      return invalidResolution(connectionId, diagnostics, 'managed_purpose_bindings_missing');
    }
    if (!purposeBindingIntents) {
      return invalidResolution(
        connectionId,
        diagnostics,
        'managed_purpose_bindings_invalid',
      );
    }
    const resolvedManagedDeployment = {
      ...managedDeployment,
      purposeBindingIntents,
    };
    // A managed connection has no durable URL, but the declared protocol and
    // immutable public headers of its selected endpoint templates still decide
    // what the host sends. They belong to the same machine grant.
    const managedLogicalEndpoints: ProviderManagedSecurityEndpointV1[] = [];
    for (const endpointTemplateId of resolvedManagedDeployment.managedRuntime.endpointTemplateIds) {
      const template = facts.endpointTemplates.find(
        (candidate) => candidate.id === endpointTemplateId,
      );
      if (!template) {
        return invalidResolution(
          connectionId,
          diagnostics,
          'managed_deployment_unavailable',
        );
      }
      managedLogicalEndpoints.push({
        endpointTemplateId: template.id,
        protocol: template.protocol,
        ...(template.publicHeaders ? { publicHeaders: template.publicHeaders } : {}),
      });
    }
    const securityFacts = {
      securityContractVersion: PROVIDER_CONNECTION_SECURITY_CONTRACT_VERSION_V1,
      endpoints: [],
      catalogProbes: facts.catalogProbes,
      ...(facts.availabilityProbe ? { availabilityProbe: facts.availabilityProbe } : {}),
      ...(facts.catalogFallback ? { catalogFallback: facts.catalogFallback } : {}),
      credentialTransports: facts.credentialTransports,
      ...(facts.usageSources ? { usageSources: facts.usageSources } : {}),
      ...(facts.modelLoad ? { modelLoad: facts.modelLoad } : {}),
      ...(facts.inlineCompletion ? { inlineCompletion: facts.inlineCompletion } : {}),
      managedDeployment: {
        gatewayPlacement: connection.gatewayPlacement,
        implementationIdentity: resolvedManagedDeployment.implementationIdentity,
        managedRuntime: resolvedManagedDeployment.managedRuntime,
        logicalEndpoints: managedLogicalEndpoints,
      },
    } satisfies Parameters<typeof createProviderConnectionSecurityFingerprintV1>[0];
    const fingerprints = fingerprintsForRecord(securityFacts, { endpoints: [] });
    const recordWithoutAuthorization = {
      v: 1 as const,
      connectionId,
      machineId,
      connection,
      displayName,
      source,
      deployment: resolvedManagedDeployment,
      endpoints: [] as const,
      scope: 'machine' as const,
      // Each Machine runs its own gateway, but the yes given when it was created holds on all of the person's own.
      ...(input.requiresMachineGrant ? {} : { accountGrantCoversMachine: true as const }),
      ...fingerprints,
    };
    return {
      status: 'resolved',
      connectionId,
      record: {
        ...recordWithoutAuthorization,
        // Decided before the grant: enabling a gateway where its sign-in never arrives can't help.
        authorization: input.requiresMachineGrant === 'without_account_sign_in'
          ? { authorized: false, errorCode: 'provider_own_machine_required' }
          : authorizationForRecord(settings, recordWithoutAuthorization),
      },
      diagnostics,
    };
  }

  const endpointTemplateIds = new Set(facts.endpointTemplates.map((endpoint) => endpoint.id));
  if (!validateOverrideIds(connection, endpointTemplateIds, input.additionalEndpointTemplateIds)) {
    return invalidResolution(connectionId, diagnostics, 'unknown_endpoint_override');
  }

  let endpoints: readonly ResolvedProviderConnectionEndpoint[];
  const hasMachineConsent = settings.machineGrants.some(grant => grant.connectionId === connectionId
    && grant.machineId === machineId && isProviderDestinationGrantFingerprintV2(grant.connectionSecurityFingerprint));
  try {
    endpoints = resolveEndpoints({
      connection,
      machineId,
      endpointTemplates: facts.endpointTemplates,
      custom: source.kind === 'custom',
      dnsEvidenceByEndpointUrl: input.dnsEvidenceByEndpointUrl,
      localCandidateUrlsByEndpointTemplateId: input.localCandidateUrlsByConnectionId?.get(connectionId),
      configurationMachineConsent: hasMachineConsent,
    });
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : null;
    const reason = code === 'dns_resolution_required'
      ? 'endpoint_resolution_required'
      : code === 'local_candidate_required'
        ? 'local_candidate_required'
        : 'endpoint_invalid';
    return endpointUnresolved(connectionId, diagnostics, reason);
  }

  // A V2 grant captures the deliberate consent scope, independently of DNS.
  // Machine consent takes precedence on its Machine; opaque grants preserve
  // the historical observed-locality selection until explicit re-consent.
  const hasAccountConsent = settings.accountGrants.some(grant => grant.connectionId === connectionId
    && isProviderDestinationGrantFingerprintV2(grant.connectionSecurityFingerprint));
  const syntaxRequiresMachine = endpoints.some(endpoint => endpoint.machineOverrideApplied
    || classifyProviderEndpointSyntaxScope(endpoint.normalizedUrl) === 'machine');
  const scope: ResolvedProviderConnectionRecord['scope'] = syntaxRequiresMachine || hasMachineConsent || input.requiresMachineGrant
    ? 'machine'
    : hasAccountConsent ? 'account' : endpoints.some(endpoint => endpoint.endpointScope === 'machine') ? 'machine' : 'account';
  const securityFacts = {
    securityContractVersion: PROVIDER_CONNECTION_SECURITY_CONTRACT_VERSION_V1,
    endpoints: facts.endpointTemplates.map(template => {
      const effective = resolveEffectiveProviderEndpointV1({ connection, template, machineId,
        selectedLocalCandidateUrl: input.localCandidateUrlsByConnectionId?.get(connectionId)?.get(template.id) });
      return { endpointTemplateId: template.id, protocol: template.protocol, url: effective.baseUrl,
        publicHeaders: effective.publicHeaders, ...providerEndpointPolicySecurityFactsV1(template) };
    }),
    catalogProbes: facts.catalogProbes,
    ...(facts.availabilityProbe ? { availabilityProbe: facts.availabilityProbe } : {}),
    ...(facts.catalogFallback ? { catalogFallback: facts.catalogFallback } : {}),
    credentialTransports: facts.credentialTransports,
    ...(facts.usageSources ? { usageSources: facts.usageSources } : {}),
    ...(facts.modelLoad ? { modelLoad: facts.modelLoad } : {}),
    ...(facts.inlineCompletion ? { inlineCompletion: facts.inlineCompletion } : {}),
  } satisfies Parameters<typeof createProviderConnectionSecurityFingerprintV1>[0];
  const assessedByTemplateId = new Map(endpoints.map((endpoint) => [
    endpoint.endpointTemplateId,
    assessProviderEndpoint(endpoint.normalizedUrl, {
      purpose: 'configuration',
      ...(endpoint.resolvedAddresses.length > 0 ? { resolvedAddresses: endpoint.resolvedAddresses } : {}),
      privateNetworkConfirmed: true,
      ...(hasMachineConsent ? { configurationScope: 'machine' as const } : {}),
    }),
  ]));
  const fingerprints = fingerprintsForRecord(securityFacts, {
    endpoints: endpoints.map((endpoint) => ({
      endpointTemplateId: endpoint.endpointTemplateId,
      endpoint: assessedByTemplateId.get(endpoint.endpointTemplateId)!,
    })),
  });
  const recordWithoutAuthorization = {
    v: 1 as const,
    connectionId,
    machineId,
    connection,
    displayName,
    source,
    deployment: { kind: 'external' as const },
    endpoints,
    scope,
    ...fingerprints,
  };
  return {
    status: 'resolved',
    connectionId,
    record: {
      ...recordWithoutAuthorization,
      authorization: authorizationForRecord(settings, recordWithoutAuthorization),
    },
    diagnostics,
  };
}

export function resolveProviderConnectionForMachine(
  input: ResolveProviderConnectionForMachineInput,
): ProviderConnectionResolution {
  return resolveProviderConnectionFromSettings(input, { settings: input.providerSettings, diagnostics: [] });
}

/**
 * Reuses the canonical connection resolver with one already-parsed settings
 * snapshot. Bulk consumers use this to share one admitted domain basis
 * while preserving the resolver's endpoint, grant, and
 * deployment decisions in one owner.
 */
export function resolveProviderConnectionForMachineFromSettingsRead(
  input: Omit<ResolveProviderConnectionForMachineInput, 'providerSettings'>,
  settingsRead: ProviderSettingsReadResultV1,
): ProviderConnectionResolution {
  return resolveProviderConnectionFromSettings(input, settingsRead);
}
