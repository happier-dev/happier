import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { matchesQualifiedConnectedAccountDescriptorV1 } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import type { TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { resolveMachineRpcRoutePolicy } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';
import { CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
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

const accountProfileAnswer = answerReader(AccountProfileSchema);

const ACCOUNT_PROFILE_CONNECTED_ACCOUNTS_ACCEPT = 'application/json;happier-account-profile-projection=connected-accounts-v1';
const ACCOUNT_PROFILE_CONNECTED_ACCOUNTS_NAMESPACE = 'account-profile-connected-accounts';

type PurposeReadinessInput = Parameters<typeof readSessionOperationCredentialReadinessV1>[0];
type SettledRead<T> =
    | Readonly<{ kind: 'succeeded'; value: T }>
    | Readonly<{ kind: 'failed'; error: unknown }>;

function settleRead<T>(read: Promise<T>): Promise<SettledRead<T>> {
    return read.then<SettledRead<T>, SettledRead<T>>(
        value => ({ kind: 'succeeded', value }),
        error => ({ kind: 'failed', error }),
    );
}

function readSettledValue<T>(result: SettledRead<T>): T {
    if (result.kind === 'failed') throw result.error;
    return result.value;
}

async function readConnectedAccountProfile(account: LazyActionAccountContext,
    signal?: AbortSignal): Promise<ReturnType<typeof AccountProfileSchema.parse> | null> {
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
    return runCoalescedConditionalHttpRequest(cacheKey, async (sharedSignal) => {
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
        const parsed = accountProfileAnswer.parse(await response.json());
        const etag = response.headers?.get?.('etag')?.trim();
        writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: parsed } : null);
        return parsed;
    }, signal);
}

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
    const team = credentialTeamSelection;
    const projectionRead = settleRead(loadDaemonMergedProjectionInputs({ machineId, serverId: account.serverId,
        accountLifetime: account.accountLifetime, signal, selection: 'connectedAccountAdmission' }));
    const catalogRead = team ? null
        : settleRead(readAdmittedConnectedAccountCatalogInContext(account, 'purposes', signal));
    const profileRead = team ? null : settleRead(readConnectedAccountProfile(account, signal));
    const firstTeamResourceRead = team ? settleRead(listEntitledTeamCredentialResources({
        scope: account.accountLifetime.scope,
        address: { serverId: account.serverId, teamId: team.teamId },
        resourceId: team.selection.resourceId,
        cursor: null,
        signal,
    })) : null;
    const projection = readSettledValue(await projectionRead)?.pluginProjectionV2;
    signal?.throwIfAborted();
    account.assertCurrent();
    if (!projection) return null;
    const catalogResult = catalogRead ? await catalogRead : null;
    signal?.throwIfAborted();
    const catalog = catalogResult ? readSettledValue(catalogResult) : null;
    account.assertCurrent();
    if (!team && (catalog?.status !== 'ready' || catalog.record.key !== 'purposes')) return null;
    const profileResult = profileRead ? await profileRead : null;
    signal?.throwIfAborted();
    const profile = profileResult ? readSettledValue(profileResult) : null;
    if (profileRead) {
        account.assertCurrent();
        if (!profile || profile.id !== account.accountId) return null;
    }
    let resource: TeamCredentialResourceCatalogEntryV1 | null = null;
    if (team) {
      const firstTeamResourceResult = await firstTeamResourceRead!;
      signal?.throwIfAborted();
      const firstOutcome = readSettledValue(firstTeamResourceResult);
      account.assertCurrent();
      let cursor: string | null = null;
      if (firstOutcome.kind === 'succeeded') {
        resource = firstOutcome.value.resources.find(candidate => candidate.id === team.selection.resourceId) ?? null;
        cursor = firstOutcome.value.nextCursor;
      }
      while (!resource && cursor) {
        const outcome = await listEntitledTeamCredentialResources({ scope: account.accountLifetime.scope,
          address: { serverId: account.serverId, teamId: team.teamId }, resourceId: team.selection.resourceId, cursor, signal });
        account.assertCurrent();
        if (outcome.kind !== 'succeeded') break;
        resource = outcome.value.resources.find(candidate => candidate.id === team.selection.resourceId) ?? null;
        cursor = outcome.value.nextCursor;
      }
    }
    const descriptors = Object.values(projection.familiesById.connectedAccounts?.entriesById ?? {})
        .filter(descriptor => descriptor.availability.state === 'available');
    return readSessionOperationCredentialReadinessV1({ purpose, machineId,
      executionAccountId: account.accountId, machineAccess,
      repairAccess: resolveMachineRpcRoutePolicy(CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD).sharedMachineAccess,
      bindings: catalog?.status === 'ready' && catalog.record.key === 'purposes' ? catalog.record.value : { v: 1, bindings: [] },
      ...(credentialTeamSelection ? { teamSelection: credentialTeamSelection } : {}),
      projection, machineProvisionersById: projection.familiesById.machineProvisioners?.entriesById ?? {},
      accounts: profile?.connectedAccountsV4 ?? [], groups: profile?.connectedAccountGroupsV4 ?? [],
      now: Date.now(), teamResource: resource, readAuthentication: service => {
        const matching = descriptors.filter(descriptor => matchesQualifiedConnectedAccountDescriptorV1(descriptor, service));
        return matching.length === 1 ? matching[0]!.authentication : null;
      } });
}
