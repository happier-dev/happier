import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { isProviderConnectionCredentialSlotDeclaredV1 } from '@happier-dev/protocol/providers/connections/sourceFactsV1';
import type { ProviderSettingsV1 } from '@happier-dev/protocol';
import { z as zodMiniCore0 } from 'zod/mini';

import type {
  ProviderConnectionResolution,
  ProviderEndpointDnsEvidence,
} from '@/providers/registry';
import { getProviderContribution } from '@/providers/registry/lookup';
import { createProviderOperationLifetime } from '@/providers/operationLifetime';
import { errorForProviderResolution, type ProviderConnectionServiceContext } from './context';
import { bindProviderConnectionSecret, setProviderConnectionGrant } from './grants';
import {
  ProviderConnectionValidationError,
  parseProviderError,
  readSettings,
  readSnapshotSettings,
  requireSavedSecretReferenceReady,
} from './settings';
import type {
  ProviderConnectionCreateInput,
  ProviderConnectionServiceResult,
  ProviderConnectionView,
} from './types';

export function createProviderAccessOperations(context: ProviderConnectionServiceContext) {
  const { deps, featureError, assertMachine, describe } = context;

  async function setEnabled(input: Readonly<{
    action: 'setEnabled'; machineId: string; connectionId: string;
    enabled: boolean; scope: 'account' | 'machine' | 'connection';
  }>): Promise<ProviderConnectionServiceResult<ProviderConnectionView>> {
    if (!deps.featureGate.isEnabled('providers')) return { status: 'error', error: featureError(input.connectionId) };
    const machineError = assertMachine(input.machineId, input.connectionId);
    if (machineError) return { status: 'error', error: machineError };
    if (input.scope !== 'machine') return { status: 'error', error: createProviderErrorV1('provider_connection_invalid', {
      connectionId: input.connectionId, machineId: input.machineId,
    }) };
    const lifetime = createProviderOperationLifetime({});
    const snapshot = await deps.loadSnapshot();
    const registryProjection = {
      registry: snapshot.registry,
      ...(snapshot.registryGeneration ? { generation: snapshot.registryGeneration } : {}),
    };
    const connection = readSnapshotSettings(snapshot).connections.find((entry) => entry.id === input.connectionId);
    if (!connection) return { status: 'error', error: createProviderErrorV1('provider_connection_not_found', { connectionId: input.connectionId, machineId: input.machineId }) };
    const scope = input.scope;
    // This Machine's consent follows where the address leads, not the Account consent that cannot cover it.
    const withoutAccountGrant = (settings: ProviderSettingsV1): ProviderSettingsV1 => ({ ...settings,
      accountGrants: settings.accountGrants.filter(grant => grant.connectionId !== input.connectionId) });
    let dnsEvidence: ProviderEndpointDnsEvidence = new Map();
    let previewResolution: Extract<ProviderConnectionResolution, { status: 'resolved' }> | null = null;
    if (input.enabled) {
      dnsEvidence = await deps.collectDnsEvidence({
        providerSettings: withoutAccountGrant(snapshot.providerSettings), connectionId: input.connectionId,
        machineId: input.machineId, registry: snapshot.registry,
        lifetime,
      });
      const resolution = deps.resolveConnection({
        providerSettings: withoutAccountGrant(snapshot.providerSettings), connectionId: input.connectionId,
        machineId: input.machineId, registry: snapshot.registry, dnsEvidence,
      });
      if (resolution.status !== 'resolved') return { status: 'error', error: errorForProviderResolution(resolution, input.machineId) };
      if (resolution.record.scope !== 'machine') return { status: 'error', error: createProviderErrorV1('provider_account_scope_required', {
        connectionId: input.connectionId, machineId: input.machineId,
      }) };
      previewResolution = resolution;
    }
    await deps.updateProviderSettings((providerSettings) => {
      const settings = readSettings(providerSettings);
      const resolution = input.enabled
        ? deps.resolveConnection({
            providerSettings: withoutAccountGrant(settings), connectionId: input.connectionId,
            machineId: input.machineId, registry: snapshot.registry, dnsEvidence,
          })
        : null;
      if (resolution && resolution.status !== 'resolved') throw errorForProviderResolution(resolution, input.machineId);
      if (resolution && (
        !previewResolution
        || resolution.record.connectionSecurityFingerprint !== previewResolution.record.connectionSecurityFingerprint
        || resolution.record.endpointSetFingerprint !== previewResolution.record.endpointSetFingerprint
      )) {
        throw createProviderErrorV1('provider_authorization_changed', {
          connectionId: input.connectionId, machineId: input.machineId,
        });
      }
      return setProviderConnectionGrant({
        settings, connectionId: input.connectionId, machineId: input.machineId,
        scope,
        enabled: input.enabled,
        connectionSecurityFingerprint: resolution?.record.connectionSecurityFingerprint ?? 'unused-for-disable',
        endpointSetFingerprint: resolution?.record.endpointSetFingerprint ?? 'unused-for-disable',
        now: deps.now(),
      });
    });
    if (input.enabled && deps.refreshOnEnable) {
      await deps.refreshOnEnable(
        { connectionId: input.connectionId, machineId: input.machineId },
        'enable',
      ).catch(() => undefined);
    }
    const described = await describe({
      machineId: input.machineId,
      connectionId: input.connectionId,
      registryProjection,
      lifetime,
    });
    if (described.status === 'error') return described;
    const view = described.connections[0];
    return view
      ? { status: 'success', ...view }
      : { status: 'error', error: createProviderErrorV1('provider_connection_not_found', { connectionId: input.connectionId, machineId: input.machineId }) };
  }

  async function bindSecret(input: Readonly<{
    action: 'bindSecret'; machineId: string; connectionId: string; credentialSlotId: string;
    savedSecretId: string | null; scope: 'account' | 'machine';
    preparedSavedSecret?: ProviderConnectionCreateInput['preparedSavedSecret'];
  }>): Promise<ProviderConnectionServiceResult<ProviderConnectionView>> {
    if (!deps.featureGate.isEnabled('providers')) return { status: 'error', error: featureError(input.connectionId) };
    const machineError = assertMachine(input.machineId, input.connectionId);
    if (machineError) return { status: 'error', error: machineError };
    if (input.scope !== 'machine') return { status: 'error', error: createProviderErrorV1('provider_connection_invalid', {
      connectionId: input.connectionId, machineId: input.machineId,
    }) };
    const lifetime = createProviderOperationLifetime({});
    const snapshot = await deps.loadSnapshot();
    const registryProjection = {
      registry: snapshot.registry,
      ...(snapshot.registryGeneration ? { generation: snapshot.registryGeneration } : {}),
    };
    try {
      if (input.preparedSavedSecret && input.savedSecretId !== input.preparedSavedSecret.id) {
        throw new ProviderConnectionValidationError('The prepared SavedSecret must be the exact bound secret');
      }
      await deps.updateProviderSettings((providerSettings) => {
        const settings = readSettings(providerSettings);
        const connection = settings.connections.find((entry) => entry.id === input.connectionId);
        if (!connection) {
          throw createProviderErrorV1('provider_connection_not_found', { connectionId: input.connectionId, machineId: input.machineId });
        }
        if (
          input.savedSecretId !== null
          && connection.deployment.kind === 'managedLocal'
        ) {
          throw new ProviderConnectionValidationError(
            'Managed Provider connections do not accept SavedSecret bindings',
          );
        }
        const contribution = connection.source.kind === 'contribution'
          ? getProviderContribution(snapshot.registry, connection.source.contributionKey)
          : null;
        const definition = connection.source.kind === 'custom' ? connection.source.template : contribution?.definition;
        if (input.savedSecretId !== null && connection.source.kind === 'contribution' && !contribution) {
          throw createProviderErrorV1('provider_contribution_unavailable', {
            connectionId: input.connectionId, machineId: input.machineId,
          });
        }
        if (input.savedSecretId !== null && (!definition || !isProviderConnectionCredentialSlotDeclaredV1(definition, input.credentialSlotId))) {
          throw createProviderErrorV1('provider_credential_transport_unavailable', {
            connectionId: input.connectionId, machineId: input.machineId,
          });
        }
        if (input.preparedSavedSecret && input.savedSecretId !== null) {
          requireSavedSecretReferenceReady({
            savedSecretId: input.savedSecretId,
            savedSecretMaterializer: snapshot.savedSecretMaterializer,
            connectionId: input.connectionId,
            machineId: input.machineId,
            preparedSavedSecret: input.preparedSavedSecret,
          });
        }
        return bindProviderConnectionSecret({
          settings, connectionId: input.connectionId,
          machineId: input.machineId,
          slotId: input.credentialSlotId, savedSecretId: input.savedSecretId,
        });
      }, { preparedSavedSecret: input.preparedSavedSecret, selectedSavedSecretId: input.savedSecretId });
    } catch (error) {
      const providerError = parseProviderError(error);
      if (providerError) return { status: 'error', error: providerError };
      if (error instanceof ProviderConnectionValidationError || error instanceof zodMiniCore0.core.$ZodError) {
        return { status: 'error', error: createProviderErrorV1('provider_connection_invalid', {
          connectionId: input.connectionId, machineId: deps.machineId,
        }) };
      }
      throw error;
    }
    const described = await describe({
      machineId: input.machineId,
      connectionId: input.connectionId,
      registryProjection,
      lifetime,
    });
    if (described.status === 'error') return described;
    const view = described.connections[0];
    return view
      ? { status: 'success', ...view }
      : { status: 'error', error: createProviderErrorV1('provider_connection_not_found', { connectionId: input.connectionId, machineId: input.machineId }) };
  }

  return Object.freeze({ setEnabled, bindSecret });
}
