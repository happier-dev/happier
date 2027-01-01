import type {
  AccountEncryptionMigrateAutomationsInventoryResponse, AccountEncryptionMigrateRequest, AccountEncryptionMigrateSuccessResponse,
} from '@happier-dev/protocol/account/encryptionMigrate';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';

type EncryptedStorage = Extract<AccountScopedStorageContext, { mode: 'e2ee' }>;
type BrokerWithdrawal = Readonly<{
  accountId: string;
  serverId: string;
  endpointUrl: string;
  token: string;
}> & (
  | Readonly<{ targetCredentials: AuthCredentials }>
  | Readonly<{ source: {
    storage: EncryptedStorage;
    templates: AccountEncryptionMigrateAutomationsInventoryResponse['templates'];
  } }>
);

type Params = Readonly<{
  request: AccountEncryptionMigrateRequest;
  migrate(request: AccountEncryptionMigrateRequest): Promise<AccountEncryptionMigrateSuccessResponse>;
  /** Persists this device's record of the committed mode before applying its local projection. */
  settleCommitted?(): Promise<void>;
  brokerWithdrawal?: BrokerWithdrawal;
  activateTargetMode(): void | Promise<void>;
  isCurrent?(): boolean;
  /** Default: the developer log. */
  reportLocalFailure?(error: unknown): void;
}>;

/**
 * The Home's answer decides whether the requested mode committed. Report failures applying it on this device
 * alongside the committed result.
 */
export async function runAccountEncryptionModeMigration(
  params: Params,
): Promise<AccountEncryptionMigrateSuccessResponse> {
  const result = await params.migrate(params.request);
  if (result.mode !== params.request.toMode) {
    throw new Error('Invalid Account mode migration response');
  }
  const report = params.reportLocalFailure
    ?? (error => console.info('[accountEncryption] local step after a committed change', error));
  // With a signer change the former key no longer owns these permissions: the Broker paused them.
  if (params.brokerWithdrawal && !params.request.brokerSignerChange) {
    // Open and sign with the migration's credentials before local mode adoption retires their read scope.
    await dispatchMigratedBrokerWithdrawals(params.brokerWithdrawal, params.request).catch(() => undefined);
  }
  try { await params.settleCommitted?.(); } catch (error) { report(error); }
  // Switching Homes retires the local projection.
  if (params.isCurrent && !params.isCurrent()) return result;
  try { await params.activateTargetMode(); } catch (error) { report(error); }
  return result;
}

async function dispatchMigratedBrokerWithdrawals(scope: BrokerWithdrawal, migration: AccountEncryptionMigrateRequest): Promise<void> {
  if (migration.automations.action !== 'migrate') return;
  const { accountId, serverId, endpointUrl, token } = scope;
  const { parseAutomationObservationOnlyDefinitionV1 } = await import('@happier-dev/protocol/automations/automationWorkflowRecipeV2');
  // OFF uses the original encrypted review. ON can use the submitted encrypted review after an OAuth callback.
  const templates = 'source' in scope ? scope.source.templates : migration.automations.templates;
  const reviews = templates.flatMap(({ automationId, templateCiphertext }) => {
    const stored = parseAutomationObservationOnlyDefinitionV1(templateCiphertext);
    if (!stored?.brokerDelivery || !('input' in stored.brokerDelivery) || !stored.brokerDeliveryReview) return [];
    return [{ automationId, pin: stored.brokerDelivery, review: stored.brokerDeliveryReview }];
  });
  if (!reviews.length) return;

  const [{ getServerProfileById }, { inspectUiDeploymentBrokerCustody, postUiBrokerRequest },
    { acquireHomeAuthenticationTransport }, { closeHomeAuthenticationTransport }, { createServerFetchAtEndpoint },
    { withdrawMigratedHostedDataViewBrokerAlert }] = await Promise.all([
    import('@/sync/domains/server/serverProfiles'),
    import('@/sync/ops/connectedAccounts/connectedAccountBroker'),
    import('@/auth/enrollment/homeEnrollmentTransport'),
    import('@/auth/flows/withHomeAuthenticationTransport'),
    import('@/sync/http/client'),
    import('@/sync/domains/workflows/hostedDataViewDeliveryBroker'),
  ]);
  const custody = inspectUiDeploymentBrokerCustody({
    homeId: getServerProfileById(serverId)?.serverIdentityId?.trim(),
    endpointUrl,
  });
  if (custody.kind !== 'bound') return;
  const broker = { pin: custody.pin, async post(path: string, value: unknown) {
    // The background request owns its transport after the migration releases its connection.
    const { transport, close } = await acquireHomeAuthenticationTransport({
      serverIdentityId: custody.pin.homeId, canonicalServerUrl: endpointUrl,
      fallbackAddress: endpointUrl, certificateScope: 'home',
    });
    try {
      const request = createServerFetchAtEndpoint({
        endpointUrl, serverId, ...transport,
        runtimeOrigin: transport.runtimeOrigin ?? undefined,
      });
      return await postUiBrokerRequest(request, token, path, value);
    } finally {
      await closeHomeAuthenticationTransport(close);
    }
  } };
  const postReviews = async (storage: Parameters<typeof withdrawMigratedHostedDataViewBrokerAlert>[5]) => {
    await Promise.allSettled(reviews.map(({ automationId, pin, review }) =>
      withdrawMigratedHostedDataViewBrokerAlert(broker, accountId, automationId, pin, review, storage)));
  };
  if ('source' in scope) {
    await postReviews(scope.source.storage);
    return;
  }

  const { resolveAccountScopedCryptoMaterialFromCredentials } = await import('@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials');
  const material = resolveAccountScopedCryptoMaterialFromCredentials(scope.targetCredentials, true, true);
  try {
    await postReviews({ mode: 'e2ee', material });
  } finally {
    material.contentRoot?.fill(0);
    if (material.type === 'legacy') material.secret.fill(0);
    if (material.type === 'dataKey') material.machineKey.fill(0);
  }
}
