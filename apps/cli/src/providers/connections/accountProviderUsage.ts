import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { QualifiedConnectedAccountMaterialError } from '@happier-dev/cli-common/connectedAccounts/materialError';
import { isPluginError } from '@happier-dev/protocol/plugins/errorPredicate';
import type { ProviderUsageObservationV1 } from '@happier-dev/protocol/providers/acquireProviderConnectionUsageV1';
import type { AccountProviderUsageReadV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { parseProviderContributionIdentityV1 } from '@happier-dev/protocol/providers/contribution-identity';
import { renderProviderCredentialDestinationV1 } from '@happier-dev/protocol/providers/credentials/v1';
import { readOwnRecordValue } from '@happier-dev/protocol/providers/ownRecordValue';
import { createProviderErrorV1, createSavedSecretProviderErrorV1, ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';
import { parseHttpHeadersRequestAuthMaterial, projectRequestAuthQueryParameters } from '@/daemon/connectedServices/requestAuth/parseHttpHeadersRequestAuthMaterial';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountExecutionRuntime } from '@/plugins/runtime/accountExecutionRuntime';
import type { CredentialedConnectedAccountAuthenticationHost } from '@/plugins/runtime/connectedAccounts/authenticationHost';
import { createProviderProbeHttpClient, ProviderProbeCancelledError, ProviderProbeClientError, type ProviderProbeCredentialMaterial } from '@/providers/probe/client';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { savedSecretOperationAdmissionReason } from '@/settings/secrets/savedSecretCatalog';
import { readSavedSecretMaterializerForOperation, SavedSecretOperationAdmissionError } from '@/settings/secrets/savedSecretCatalogRead';
import { createInvocationSavedSecretOperationContextV1, type SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { logger } from '@/ui/logger';

type AccountUsageHost = Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  serverHttpBaseUrl: string;
  operationContext?: SavedSecretOperationContextV1;
  verifyCurrent(): Promise<void>;
}>;

async function appendSavedCredentials(
  host: AccountUsageHost,
  request: AccountProviderUsageReadV1,
  materials: ProviderProbeCredentialMaterial[],
  register: (values: readonly string[]) => void,
) {
  const parent = host.operationContext;
  const snapshot = parent ? parent.readSnapshot() : getActiveAccountSettingsSnapshot();
  const identity = { connectionId: request.connectionId };
  if (!snapshot?.scopeKey) throw createProviderErrorV1('provider_secret_unavailable', identity);
  const scope = createInvocationSavedSecretOperationContextV1({
    snapshot, credentials: parent?.credentials ?? host.credentials,
    serverHttpBaseUrl: parent?.serverHttpBaseUrl ?? host.serverHttpBaseUrl,
    machineAdmission: parent?.machineAdmission, secretSources: parent?.secretSources,
    settingsWithheld: parent?.settingsWithheld, accountMaterialWithheld: parent?.accountMaterialWithheld,
    async isCurrent() { await host.verifyCurrent(); return true; },
  });
  try {
    const { materializer } = await readSavedSecretMaterializerForOperation({
      expectedScopeKey: snapshot.scopeKey, operationContext: scope, signal: request.signal,
      references: request.credentials.map(({ savedSecretId }) => ({ ref: savedSecretId })),
    });
    for (const { savedSecretId, destination } of request.credentials) {
      const material = materializer.resolve(savedSecretId);
      if (material.status !== 'ready') throw createSavedSecretProviderErrorV1(savedSecretOperationAdmissionReason(material.status), {
        ...identity, ...(material.failureCause ? { failureCause: material.failureCause } : {}),
      });
      const rendered = renderProviderCredentialDestinationV1(material.value, destination);
      register([material.value, rendered.value]);
      materials.push(rendered);
    }
  } catch (error) {
    request.signal?.throwIfAborted();
    if (ProviderErrorV1Schema.safeParse(error).success) throw error;
    if (error instanceof SavedSecretOperationAdmissionError) {
      throw createSavedSecretProviderErrorV1(error.reason, { ...identity, failureCause: error.failureCause });
    }
    throw createProviderErrorV1('provider_secret_unavailable', identity);
  } finally { scope.withdrawCatalog(); }
}

async function appendConnectedCredentials(
  host: CredentialedConnectedAccountAuthenticationHost,
  connected: NonNullable<AccountProviderUsageReadV1['connectedAccount']>,
  request: AccountProviderUsageReadV1,
  materials: ProviderProbeCredentialMaterial[],
  register: (values: readonly string[]) => void,
  signal: AbortSignal,
): Promise<string | undefined> {
  const { account, materialization, acceptedCredentialKinds } = connected;
  const identity = { connectionId: request.connectionId, connectedAccountTarget: { kind: 'account' as const, account } };
  const unavailable = () => createProviderErrorV1('provider_credential_transport_unavailable', identity);
  let credentialRevision: string | undefined;
  try {
    const material = await host.materialize({
      account, request: materialization, acceptedCredentialKinds,
      signal,
      observeMaterializationSecretValues: register,
      credentialRevisionBasis: { expectedCredentialRevision: null,
        captureCredentialRevision: revision => { credentialRevision = revision; } },
    });
    // The established owner reports this host-private metadata through the receipt.
    const { secretValues: _secretValues, ...requestAuthMaterial } = material;
    const { headers, facts } = parseHttpHeadersRequestAuthMaterial(materialization, requestAuthMaterial);
    for (const name of materialization.headerNames) {
      const value = headers[name];
      if (!value) throw unavailable();
      register([value]);
      materials.push({ kind: 'httpHeader', name, value });
    }
    const query = projectRequestAuthQueryParameters(materialization, facts);
    for (const [name, value] of Object.entries(query ?? {})) {
      register([value]);
      materials.push({ kind: 'queryParam', name, value });
    }
    return credentialRevision;
  } catch (error) {
    request.signal?.throwIfAborted();
    if (isPluginError(error) && error.code === 'credential_expired') {
      throw createProviderErrorV1(CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired, {
        ...identity, failureCause: projectActionFailureCauseV1(error, 'providers.usage.refresh', { allowUnknownErrorCode: true }),
      });
    }
    if (error instanceof QualifiedConnectedAccountMaterialError && error.code === 'credential_snapshot_unavailable') {
      throw createProviderErrorV1('provider_materialization_failed', {
        ...identity, failureCause: projectActionFailureCauseV1(error, 'providers.usage.refresh', { allowUnknownErrorCode: true }),
      });
    }
    throw unavailable();
  }
}

/** Protocol admits the use; the CLI pins the vendor endpoint and opens material for this read. */
export async function readCliAccountProviderUsage(
  host: AccountUsageHost,
  request: AccountProviderUsageReadV1,
): Promise<ProviderUsageObservationV1> {
  const { contributionKey, connectionId, source, endpointUrl, connectedAccount } = request;
  const signal = request.signal ?? new AbortController().signal;
  const identity = { connectionId };
  const failure = (error: ReturnType<typeof createProviderErrorV1>): ProviderUsageObservationV1 => ({ status: 'error', error });
  const provider = parseProviderContributionIdentityV1(contributionKey);
  if (!provider) return failure(createProviderErrorV1('provider_contribution_unavailable', identity));
  const pluginIds = [provider.identity.pluginId, ...(connectedAccount ? [connectedAccount.account.service.pluginId] : [])];
  let registry: Awaited<ReturnType<typeof resolveAccountExecutionRuntime>>['registry'] | undefined;
  try {
    const operationContext = host.operationContext;
    ({ registry } = await resolveAccountExecutionRuntime({ pluginIds, signal, accountExecution: {
      credentials: operationContext?.credentials ?? host.credentials,
      serverUrl: operationContext?.serverHttpBaseUrl ?? host.serverHttpBaseUrl, serverId: host.serverId,
      isCurrent: () => !signal.aborted,
      async isCredentialCurrent() { await host.verifyCurrent(); return true; },
      savedSecretOperationContext: operationContext,
    } }));
    const parsers = await registry.acquireProviderUsageParsers?.(provider.identity);
    const parse = readOwnRecordValue(parsers?.parsersByFormat, source.parser);
    if (!parse) return failure(createProviderErrorV1('provider_contribution_unavailable', identity));
    const authenticationHost = registry.connectedAccountAuthenticationHost;
    let credentialRevision: string | undefined;
    const result = await createProviderProbeHttpClient({}).getUsage({
      endpointUrl, path: source.path, parse, signal, followRedirects: false, publicHeaders: request.publicHeaders,
      async authorizeDestination(destination) {
        if (destination.locality !== 'public' || (connectedAccount && destination.origin !== connectedAccount.materialization.origin)) {
          throw createProviderErrorV1('provider_endpoint_unavailable', identity);
        }
      },
      ...(request.credentials.length || connectedAccount ? { async resolveCredential() {
        const redaction = createProviderRedactionLease({ values: [] });
        try {
          const materials: ProviderProbeCredentialMaterial[] = [];
          if (request.credentials.length) await appendSavedCredentials(host, request, materials, redaction.add);
          if (connectedAccount) {
            if (!authenticationHost || operationContext?.accountMaterialWithheld) {
              throw createProviderErrorV1('provider_credential_transport_unavailable', identity);
            }
            credentialRevision = await appendConnectedCredentials(authenticationHost, connectedAccount, request, materials, redaction.add, signal);
          }
          const [primary, ...additionalCredentials] = materials;
          if (!primary) throw createProviderErrorV1('provider_credential_transport_unavailable', identity);
          return { credential: { ...primary, additionalCredentials }, containsSensitiveValue: redaction.containsSensitiveValue, close: redaction.close };
        } catch (error) {
          redaction.close();
          throw error;
        }
      } } : {}),
    });
    return { status: 'observed', subject: { contributionKey, connectionId, sourceId: source.id, endpointUrl,
      credentialIds: request.credentials.map(credential => credential.savedSecretId),
      ...(connectedAccount ? { account: connectedAccount.account, credentialRevision } : {}),
    }, meters: result.meters };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ProviderProbeCancelledError) throw error;
    const typed = ProviderErrorV1Schema.safeParse(error);
    if (typed.success) return failure(typed.data);
    if (error instanceof ProviderProbeClientError) {
      return failure(createProviderErrorV1(error.code, { ...identity, retryAfterMs: error.retryAfterMs,
        failureCause: error.failureCause }));
    }
    return failure(createProviderErrorV1('provider_probe_response_invalid', identity));
  } finally {
    try { await registry?.dispose(); } catch { logger.debug('[PROVIDER] Account usage runtime cleanup failed'); }
  }
}
