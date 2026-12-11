import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { ConnectedAccountUiProjectionEntryV1Schema } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import type { TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { resolveMachineRpcRoutePolicy } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';
import { CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { CONNECTED_ACCOUNT_PURPOSE_DECLARATION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import { readAdmittedConnectedAccountCatalogInContext } from '@/sync/api/account/apiConnectedAccountCatalog';
import { readSessionOperationCredentialReadinessV1, type SessionCredentialReadinessV1 } from '@happier-dev/protocol/sessions/control/sessionReadinessV1';
import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { listEntitledTeamCredentialResources } from '@/sync/ops/teams/teamCredentialOperations';
import type { LazyActionAccountContext } from '../actions/actionAccountContext';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';

const ACCOUNT_PROFILE_CONNECTED_ACCOUNTS_ACCEPT = 'application/json;happier-account-profile-projection=connected-accounts-v1';
const ACCOUNT_PROFILE_CONNECTED_ACCOUNTS_NAMESPACE = 'account-profile-connected-accounts';

type PurposeReadinessInput = Parameters<typeof readSessionOperationCredentialReadinessV1>[0];

/** Read the selected controller's declared purpose using the already captured execution Account. */
export async function readControllerConnectedAccountReadiness({
    account, machineId, machineAccess, purpose, credentialTeamSelection, signal,
}: Readonly<{
    account: LazyActionAccountContext;
    machineId: string;
    machineAccess: PurposeReadinessInput['machineAccess'];
    purpose: PurposeReadinessInput['purpose'];
    credentialTeamSelection?: PurposeReadinessInput['teamSelection'];
    signal?: AbortSignal;
}>): Promise<SessionCredentialReadinessV1 | null> {
    account.assertCurrent();
    signal?.throwIfAborted();
    const projection = (await loadDaemonMergedProjectionInputs({ machineId, serverId: account.serverId,
      accountLifetime: account.accountLifetime, signal, sections: CONNECTED_ACCOUNT_PURPOSE_DECLARATION_SECTIONS }))?.pluginProjectionV2;
    account.assertCurrent();
    if (!projection) return null;
    const catalog = credentialTeamSelection ? null : await readAdmittedConnectedAccountCatalogInContext(account, 'purposes', signal);
    account.assertCurrent();
    if (!credentialTeamSelection && (catalog?.status !== 'ready' || catalog.record.key !== 'purposes')) return null;
    let profile: ReturnType<typeof AccountProfileSchema.parse> | null = null;
    if (!credentialTeamSelection) {
      const scope = resolveHttpConditionalScope({
        namespace: ACCOUNT_PROFILE_CONNECTED_ACCOUNTS_NAMESPACE,
        token: account.credentials.token,
        credentials: account.credentials,
        serverId: account.serverId,
        accountId: account.accountId,
        endpointUrl: account.endpointUrl,
        request: account.request,
      });
      const cacheKey = buildHttpConditionalCacheKey(scope, `/v1/account/profile\0${ACCOUNT_PROFILE_CONNECTED_ACCOUNTS_ACCEPT}`);
      profile = await runCoalescedConditionalHttpRequest(cacheKey, async (sharedSignal) => {
        const cached = readConditionalHttpCache<ReturnType<typeof AccountProfileSchema.parse>>(cacheKey);
        const response = await account.request('/v1/account/profile', {
          method: 'GET',
          headers: {
            Accept: ACCOUNT_PROFILE_CONNECTED_ACCOUNTS_ACCEPT,
            ...(cached ? { 'If-None-Match': cached.etag } : {}),
          },
          signal: sharedSignal,
        }, { retry: 'none' });
        if (response.status === 304 && cached) {
          return cached.value;
        }
        if (!response.ok) {
          if (response.status === 401 || response.status === 403 || response.status === 404) {
            deleteConditionalHttpCacheEntry(cacheKey);
          }
          return null;
        }
        const parsed = AccountProfileSchema.parse(await response.json());
        const etag = response.headers?.get?.('etag')?.trim();
        writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: parsed } : null);
        return parsed;
      }, signal);
      account.assertCurrent();
      if (!profile || profile.id !== account.accountId) return null;
    }
    const team = credentialTeamSelection;
    let resource: TeamCredentialResourceCatalogEntryV1 | null = null;
    if (team) {
      let cursor: string | null = null;
      do {
        const outcome = await listEntitledTeamCredentialResources({ scope: account.accountLifetime.scope,
          address: { serverId: account.serverId, teamId: team.teamId }, resourceId: team.selection.resourceId, cursor, signal });
        account.assertCurrent();
        if (outcome.kind !== 'succeeded') break;
        resource = outcome.value.resources.find(candidate => candidate.id === team.selection.resourceId) ?? null;
        cursor = outcome.value.nextCursor;
      } while (!resource && cursor);
    }
    const descriptors = Object.values(projection.familiesById.connectedAccounts?.entriesById ?? {}).flatMap(entry => {
      const parsed = ConnectedAccountUiProjectionEntryV1Schema.safeParse(entry);
      return parsed.success && parsed.data.availability.state === 'available' ? [parsed.data] : [];
    });
    return readSessionOperationCredentialReadinessV1({ purpose, machineId,
      executionAccountId: account.accountId, machineAccess,
      repairAccess: resolveMachineRpcRoutePolicy(CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD).sharedMachineAccess,
      bindings: catalog?.status === 'ready' && catalog.record.key === 'purposes' ? catalog.record.value : { v: 1, bindings: [] },
      ...(credentialTeamSelection ? { teamSelection: credentialTeamSelection } : {}),
      projection, machineProvisionersById: projection.familiesById.machineProvisioners?.entriesById ?? {},
      accounts: profile?.connectedAccountsV4 ?? [], groups: profile?.connectedAccountGroupsV4 ?? [],
      now: Date.now(), teamResource: resource, readAuthentication: service => {
        const matching = descriptors.filter(descriptor => descriptor.pluginId === service.pluginId && descriptor.serviceId === service.localId);
        return matching.length === 1 ? matching[0]!.authentication : null;
      } });
}
