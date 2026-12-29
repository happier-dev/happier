import { ProviderConnectionV1Schema, patchProviderEndpointOverrideV1, resolveEffectiveProviderEndpointV1 } from '@happier-dev/protocol/providers/connections/v1';
import { readOwnRecordValue } from '@happier-dev/protocol/providers/ownRecordValue';
import { createProviderDiscoveryCandidateIdV1 } from '@happier-dev/protocol/providers/detection/v1';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import type { QualifiedConnectedAccountPurposeBindingsV1, ProviderConnectionV1, ProviderSettingsV1 } from '@happier-dev/protocol';
import { createProviderManagedRuntimeBindingEqualityKeyV1, resolveProviderManagedRuntimeFromContributionV1 } from '@happier-dev/protocol/providers/contributions';

import { createProviderConnectionId } from '../connectionId';
import { buildProviderDiscoveryEndpointOverrides } from '@/providers/discovery/bridge';
import { resolveProviderContributionRegistryView } from '@/providers/registry';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import {
  normalizeProviderContributionRegistryKey,
  resolveProviderContributionRegistryEntry,
} from '@/providers/registry/lookup';
import { providerManagedPurposeBindingError, resolveManagedProviderPurposeBindingSnapshot } from '@/providers/managed/resolvePurposeBindingSnapshot';
import { isRemoteProviderGatewayPlacement } from '@/providers/managed/gatewayPlacement';
import { createProviderOperationLifetime } from '@/providers/operationLifetime';
import { prepareProviderConnectionCreationV1 } from '@happier-dev/protocol/providers/connections/creationV1';
import { resolveProviderSecretBindingIdV1 } from '@happier-dev/protocol/providers/settings/operationsV1';
import { errorForProviderResolution, type ProviderConnectionServiceContext } from './context';
import { readProviderConnectionDiscoveryProjection } from './describe';
import { bindProviderConnectionSecret, setProviderConnectionGrant } from './grants';
import {
  readSettings,
  readSnapshotSettings,
} from './settings';
import type {
  ProviderConnectionServiceResult,
  ProviderConnectionView,
  ProviderDetectedEnableInput,
} from './types';

function emptyManagedPurposeBindings(): QualifiedConnectedAccountPurposeBindingsV1 {
  return { v: 1, bindings: [] };
}

export function createProviderLocalOperations(context: ProviderConnectionServiceContext) {
  const { deps, featureError, assertMachine } = context;

  async function enableDetected(input: ProviderDetectedEnableInput): Promise<ProviderConnectionServiceResult<ProviderConnectionView>> {
    if (!deps.featureGate.isEnabled('providers') || !deps.featureGate.isEnabled('providers.localDiscovery')) {
      return { status: 'error', error: featureError(input.connectionId) };
    }
    const machineError = assertMachine(input.machineId, input.connectionId);
    if (machineError) return { status: 'error', error: machineError };

    const lifetime = createProviderOperationLifetime({});
    const snapshot = await deps.loadSnapshot(undefined, undefined, lifetime.signal);

    const projection = await readProviderConnectionDiscoveryProjection(deps, {
      machineId: input.machineId,
      lifetime,
    }, snapshot);
    if (projection.status === 'error') return projection;
    const candidate = projection.discoveryCandidates.find((entry) => entry.candidateId === input.candidateId);
    if (!candidate
      || (candidate.connection.status === 'requires_named_connection' && input.displayName === null)
      || (candidate.connection.status !== 'requires_named_connection' && input.displayName !== null)) {
      return { status: 'error', error: createProviderErrorV1('provider_authorization_changed', {
        connectionId: input.connectionId, machineId: input.machineId,
      }) };
    }

    const resolved = resolveProviderContributionRegistryEntry(snapshot.registry, candidate.contributionKey);
    const contribution = resolved?.contribution;
    if (!resolved || !contribution?.definition.discovery) {
      return { status: 'error', error: createProviderErrorV1('provider_contribution_unavailable', {
        connectionId: input.connectionId, machineId: input.machineId,
      }) };
    }
    const currentCandidateId = createProviderDiscoveryCandidateIdV1({
      machineId: candidate.machineId,
      contributionKey: resolved.contributionKey,
      endpointTemplateId: candidate.endpointTemplateId,
      normalizedEndpointUrl: candidate.normalizedEndpointUrl,
    });
    if (candidate.machineId !== input.machineId || candidate.candidateId !== currentCandidateId) {
      return { status: 'error', error: createProviderErrorV1('provider_authorization_changed', {
        connectionId: input.connectionId, machineId: input.machineId,
      }) };
    }
    const credential = contribution.definition.credential;
    const matchedConnectionId = candidate.connection.status === 'matched'
      ? candidate.connection.connectionId
      : null;
    // A connection that is found again keeps its key when none is named.
    const savedSecretId = input.savedSecretId ?? (matchedConnectionId && credential
      ? resolveProviderSecretBindingIdV1(readSnapshotSettings(snapshot), matchedConnectionId, input.machineId, credential.slotId)
      : null);
    if ((credential?.required === true && savedSecretId === null)
      || (credential === undefined && input.savedSecretId !== null)) {
      return { status: 'error', error: createProviderErrorV1(
        credential === undefined ? 'provider_credential_transport_unavailable' : 'provider_secret_missing',
        { connectionId: input.connectionId, machineId: input.machineId },
      ) };
    }
    const allocatedConnectionId = matchedConnectionId ?? input.connectionId ?? createProviderConnectionId();
    const endpointOverrides = buildProviderDiscoveryEndpointOverrides({
      contribution: contribution.definition,
      endpointTemplateId: candidate.endpointTemplateId,
      normalizedEndpointUrl: candidate.normalizedEndpointUrl,
    });

    const prepare = (providerSettings: ProviderSettingsV1, requireCreate: boolean) => {
      let settings = readSettings(providerSettings);
      let connection: ProviderConnectionV1;
      if (matchedConnectionId) {
        const existing = settings.connections.find((entry) => entry.id === matchedConnectionId);
        if (!existing || existing.source.kind !== 'contribution'
          || normalizeProviderContributionRegistryKey(existing.source.contributionKey) !== resolved.contributionKey) {
          throw createProviderErrorV1('provider_authorization_changed', {
            connectionId: allocatedConnectionId, machineId: input.machineId,
          });
        }
        const savedOverrides = readOwnRecordValue(existing.endpointOverridesByMachineId, input.machineId);
        let nextOverrides = savedOverrides;
        for (const template of contribution.definition.endpointTemplates) {
          const effective = resolveEffectiveProviderEndpointV1({ connection: existing, template, machineId: input.machineId });
          if (effective.baseUrl !== null) continue;
          const baseUrl = endpointOverrides.find((entry) => entry.endpointTemplateId === template.id)?.baseUrl;
          if (baseUrl !== undefined) {
            nextOverrides = patchProviderEndpointOverrideV1(nextOverrides, { endpointTemplateId: template.id, baseUrl });
          }
        }
        connection = existing;
        if (nextOverrides !== savedOverrides) {
          connection = ProviderConnectionV1Schema.parse({
            ...existing,
            endpointOverridesByMachineId: { ...existing.endpointOverridesByMachineId, [input.machineId]: nextOverrides },
            revision: existing.revision + 1,
            updatedAt: deps.now(),
          });
          settings = { ...settings, connections: settings.connections.map((entry) => entry.id === existing.id ? connection : entry) };
        }
      } else {
        const mutation = prepareProviderConnectionCreationV1({
          settings,
          source: { kind: 'contribution', contributionKey: resolved.contributionKey,
            definition: contribution.definition, displayName: input.displayName },
          connectionId: allocatedConnectionId,
          savedSecretId: null,
          endpointOverrides: { values: endpointOverrides, machineId: input.machineId },
          now: deps.now(),
        });
        if (requireCreate && !mutation.created) {
          throw createProviderErrorV1('provider_authorization_changed', {
            connectionId: allocatedConnectionId, machineId: input.machineId,
          });
        }
        settings = mutation.settings;
        connection = mutation.connection;
      }
      if (!matchedConnectionId || input.savedSecretId !== null) settings = bindProviderConnectionSecret({
        settings,
        connectionId: connection.id,
        machineId: input.machineId,
        slotId: credential?.slotId ?? 'apiKey',
        savedSecretId: input.savedSecretId,
      });
      return { settings, connection };
    };

    const preview = prepare(readSnapshotSettings(snapshot), candidate.connection.status === 'enable_default');
    const previewRaw = preview.settings;
    const dnsEvidence = await deps.collectDnsEvidence({
      providerSettings: previewRaw,
      connectionId: preview.connection.id,
      machineId: input.machineId,
      registry: snapshot.registry,
      lifetime,
    });
    const previewResolution = deps.resolveConnection({
      providerSettings: previewRaw,
      connectionId: preview.connection.id,
      machineId: input.machineId,
      registry: snapshot.registry,
      dnsEvidence,
    });
    if (previewResolution.status !== 'resolved') {
      return { status: 'error', error: errorForProviderResolution(previewResolution, input.machineId) };
    }

    const committedSettings = await deps.updateProviderSettings((providerSettings) => {
      const prepared = prepare(providerSettings, candidate.connection.status === 'enable_default');
      const candidateRaw = prepared.settings;
      const resolution = deps.resolveConnection({
        providerSettings: candidateRaw,
        connectionId: prepared.connection.id,
        machineId: input.machineId,
        registry: snapshot.registry,
        dnsEvidence,
      });
      if (resolution.status !== 'resolved'
        || resolution.record.connectionSecurityFingerprint !== previewResolution.record.connectionSecurityFingerprint
        || resolution.record.endpointSetFingerprint !== previewResolution.record.endpointSetFingerprint) {
        throw createProviderErrorV1('provider_authorization_changed', {
          connectionId: prepared.connection.id, machineId: input.machineId,
        });
      }
      return setProviderConnectionGrant({
        settings: prepared.settings,
        connectionId: prepared.connection.id,
        machineId: input.machineId,
        scope: 'machine',
        enabled: true,
        connectionSecurityFingerprint: resolution.record.connectionSecurityFingerprint,
        endpointSetFingerprint: resolution.record.endpointSetFingerprint,
        now: deps.now(),
      });
    }, { selectedSavedSecretId: input.savedSecretId });
    if (deps.refreshOnEnable) {
      await deps.refreshOnEnable(
        { connectionId: preview.connection.id, machineId: input.machineId },
        'enable',
      ).catch(() => undefined);
    }
    const finalProjection = await readProviderConnectionDiscoveryProjection(deps, {
      machineId: input.machineId,
      connectionId: preview.connection.id,
      lifetime,
    }, { ...snapshot, providerSettings: committedSettings });
    if (finalProjection.status === 'error') return finalProjection;
    const view = finalProjection.connections[0];
    return view
      ? { status: 'success', ...view }
      : { status: 'error', error: createProviderErrorV1('provider_connection_not_found', {
          connectionId: preview.connection.id, machineId: input.machineId,
        }) };
  }

  async function startLocal(input: Readonly<{
    action: 'startLocal'; machineId: string; connectionId?: string; contributionKey: string;
  }>): Promise<ProviderConnectionServiceResult<Readonly<{
    contributionKey: string; phase: 'detecting' | 'running';
  }>>> {
    if (!deps.featureGate.isEnabled('providers')
      || !deps.startManagedProviderRuntime) {
      return { status: 'error', error: featureError(input.connectionId) };
    }
    const machineError = assertMachine(input.machineId, input.connectionId);
    if (machineError) return { status: 'error', error: machineError };
    let runtimeRegistryLease: PluginRuntimeRegistryLease | null = null;
    try {
      runtimeRegistryLease = deps.acquireManagedProviderRuntimeRegistryLease
        ? await deps.acquireManagedProviderRuntimeRegistryLease()
        : null;
      const registryGeneration = runtimeRegistryLease?.registry.generation;
      if (runtimeRegistryLease && typeof registryGeneration !== 'number') {
        throw new Error('Authoritative Provider registry is missing its immutable generation tag');
      }
      const registryProjection = runtimeRegistryLease && typeof registryGeneration === 'number'
        ? Object.freeze({
            registry: resolveProviderContributionRegistryView(
              runtimeRegistryLease.registry.contributes,
              registryGeneration,
              runtimeRegistryLease.registry.readPluginOccurrenceId,
            ),
            generation: String(registryGeneration),
          })
        : undefined;
      const snapshot = await deps.loadSnapshot(registryProjection);
      const resolved = resolveProviderContributionRegistryEntry(snapshot.registry, input.contributionKey);
      const contribution = resolved?.contribution;
      const declaration = contribution?.definition.managedRuntime;
      if (!resolved || !contribution || declaration?.kind !== 'managed') {
        return { status: 'error', error: createProviderErrorV1('provider_connection_invalid', {
          ...(input.connectionId ? { connectionId: input.connectionId } : {}),
          machineId: input.machineId,
        }) };
      }

      const managedRuntime = resolveProviderManagedRuntimeFromContributionV1({
        implementationIdentity: contribution.identity,
        definition: { ...contribution.definition, managedRuntime: declaration },
        connectedAccountDeclarations: contribution.connectedAccountDeclarations,
      });
      const resolvePurposeBindings = async (
        candidateSnapshot: typeof snapshot,
        candidateResolved: NonNullable<typeof resolved>,
        candidateContribution: typeof contribution,
        candidateRuntime: typeof managedRuntime,
      ) => {
        const connectedAccounts = candidateRuntime.connectedAccounts ?? [];
        const selectedConnection = readSnapshotSettings(candidateSnapshot)
          .connections.find((connection) => input.connectionId
            ? connection.id === input.connectionId
            : connection.role === 'default'
              && connection.deployment.kind === 'managedLocal'
              && connection.source.kind === 'contribution'
              && normalizeProviderContributionRegistryKey(connection.source.contributionKey)
                === candidateResolved.contributionKey);
        if (!selectedConnection && connectedAccounts.length === 0 && !input.connectionId) {
          const purposeBindings = emptyManagedPurposeBindings();
          return {
            status: 'unconfigured' as const,
            connectionId: undefined,
            purposeBindings,
            basis: createProviderManagedRuntimeBindingEqualityKeyV1({
              implementationIdentity: candidateContribution.identity,
              managedRuntime: candidateRuntime,
              purposeBindings,
            }),
          };
        }
        if (!selectedConnection) return { status: 'missing_default' as const };

        const connectionResolution = deps.resolveConnection({
          providerSettings: candidateSnapshot.providerSettings,
          connectionId: selectedConnection.id,
          machineId: input.machineId,
          registry: candidateSnapshot.registry,
          // Managed Local deployments have no network endpoint to resolve. The
          // canonical connection resolver still validates the selected record,
          // source, deployment, and purpose-binding intent.
          dnsEvidence: new Map(),
        });
        if (connectionResolution.status !== 'resolved') {
          return { status: 'refused' as const, error: errorForProviderResolution(connectionResolution, input.machineId) };
        }
        if (
          connectionResolution.record.deployment.kind !== 'managedLocal'
          || connectionResolution.record.source.kind !== 'contribution'
          || normalizeProviderContributionRegistryKey(
            connectionResolution.record.source.contributionKey,
          ) !== candidateResolved.contributionKey
          || connectionResolution.record.deployment.implementationIdentity.pluginId
            !== candidateContribution.identity.pluginId
          || connectionResolution.record.deployment.implementationIdentity.localId
            !== candidateContribution.identity.localId
          || (connectedAccounts.length > 0 && !deps.resolveManagedPurposeBindingIntent)
        ) {
          return { status: 'invalid' as const };
        }
        const record = connectionResolution.record;
        const placement = record.connection.gatewayPlacement;
        if (isRemoteProviderGatewayPlacement(placement, input.machineId)) {
          return { status: 'wrong_machine' as const };
        }

        try {
          const purposeBindings = connectedAccounts.length === 0 ? emptyManagedPurposeBindings()
            : await resolveManagedProviderPurposeBindingSnapshot({
            implementationIdentity:
              connectionResolution.record.deployment.implementationIdentity,
            connectedAccounts:
              connectionResolution.record.deployment.managedRuntime.connectedAccounts ?? [],
            purposeBindingIntents:
              connectionResolution.record.deployment.purposeBindingIntents,
            resolveBindingIntent: deps.resolveManagedPurposeBindingIntent!,
          });
          return {
            status: 'configured' as const,
            connectionId: record.connectionId,
            purposeBindings,
            basis: JSON.stringify([record.connectionId, record.connectionSecurityFingerprint, createProviderManagedRuntimeBindingEqualityKeyV1({
              implementationIdentity: candidateContribution.identity,
              managedRuntime: candidateRuntime,
              purposeBindings,
            })]),
          };
        } catch (error) {
          throw providerManagedPurposeBindingError(error, { connectionId: record.connectionId, machineId: input.machineId });
        }
      };

      const purposeBindingResolution = await resolvePurposeBindings(
        snapshot,
        resolved,
        contribution,
        managedRuntime,
      );
      if (purposeBindingResolution.status === 'refused') {
        return { status: 'error', error: purposeBindingResolution.error };
      }
      if (purposeBindingResolution.status === 'missing_default') {
        return { status: 'error', error: createProviderErrorV1('provider_connection_not_found', {
          ...(input.connectionId ? { connectionId: input.connectionId } : {}),
          machineId: input.machineId,
        }) };
      }
      if (purposeBindingResolution.status === 'wrong_machine') {
        return { status: 'error', error: createProviderErrorV1('provider_not_enabled_on_machine', {
          ...(input.connectionId ? { connectionId: input.connectionId } : {}), machineId: input.machineId,
        }) };
      }
      if (purposeBindingResolution.status === 'invalid') {
        return { status: 'error', error: createProviderErrorV1('provider_authorization_changed', {
          ...(input.connectionId ? { connectionId: input.connectionId } : {}),
          machineId: input.machineId,
        }) };
      }

      let authorizationCurrent = true;
      const isAuthorizationCurrent = () => authorizationCurrent;
      const revalidateAuthorization = async (): Promise<boolean> => {
        authorizationCurrent = authorizationCurrent && deps.featureGate.isEnabled('providers');
        if (!isAuthorizationCurrent()) return false;
        const current = await deps.loadSnapshot(registryProjection);
        const currentResolved = resolveProviderContributionRegistryEntry(
          current.registry,
          resolved.contributionKey,
        );
        const currentDeclaration = currentResolved?.contribution.definition.managedRuntime;
        if (
          !currentResolved
          || currentResolved.contribution.identity.pluginId !== contribution.identity.pluginId
          || currentResolved.contribution.identity.localId !== contribution.identity.localId
          || currentDeclaration?.kind !== 'managed'
        ) {
          authorizationCurrent = false;
          return false;
        }
        const currentPurposeBindingResolution = await resolvePurposeBindings(
          current,
          currentResolved,
          currentResolved.contribution,
          resolveProviderManagedRuntimeFromContributionV1({
            implementationIdentity: currentResolved.contribution.identity,
            definition: { ...currentResolved.contribution.definition, managedRuntime: currentDeclaration },
            connectedAccountDeclarations: currentResolved.contribution.connectedAccountDeclarations,
          }),
        );
        authorizationCurrent = currentPurposeBindingResolution.status
          === purposeBindingResolution.status
          && currentPurposeBindingResolution.basis === purposeBindingResolution.basis;
        return isAuthorizationCurrent();
      };
      const started = await deps.startManagedProviderRuntime({
        ...(purposeBindingResolution.connectionId ? { connectionId: purposeBindingResolution.connectionId } : {}),
        contributionKey: resolved.contributionKey,
        identity: contribution.identity,
        request: {
          reason: 'explicitStartLocal',
          endpointTemplateIds: [...managedRuntime.endpointTemplateIds],
        },
        purposeBindings: purposeBindingResolution.purposeBindings,
        isAuthorizationCurrent,
        revalidateAuthorization,
        ...(runtimeRegistryLease ? { runtimeRegistryLease } : {}),
      });
      return { status: 'success', contributionKey: resolved.contributionKey, phase: started.status };
    } finally {
      // A settled live start has already transferred its cleanup to the exact
      // registry generation. A late lease-release acknowledgement must not
      // turn that success into a retryable caller failure.
      await runtimeRegistryLease?.release().catch(() => undefined);
    }
  }

  return Object.freeze({ enableDetected, startLocal });
}
