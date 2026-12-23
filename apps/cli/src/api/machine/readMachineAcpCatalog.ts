import { refreshActiveAcpCatalog, refreshDaemonAcpCatalog } from '@/agent/acp/catalog/hydrateAcpCatalog';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readRequesterAccountActionContext, readRunRequesterAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readStoredCredentials } from '@/persistence';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { RpcHandlerContext } from '../rpc/types';

export async function readCurrentMachineAcpCatalog(context: RpcHandlerContext, purpose: 'sign-in' | 'install') {
  const admission = context.machineAdmission;
  if (!admission || !context.verifyMachineAdmissionCurrent || context.signal.aborted) return null;
  const authorization = readRunRequesterAuthorization(context);
  const requester = readRequesterAccountActionContext(authorization);
  const bootstrap = context.requesterSessionBootstrap;
  const operation = requester?.savedSecretOperationContext ?? bootstrap?.savedSecretOperationContext;
  const operationAccountId = requester?.authorization.binding.accountId ?? bootstrap?.attribution.accountId;
  const installedAccount = admission.actorAccountId === admission.custodianAccountId;
  // Install already refreshes the custodian's catalog after Registry Add. Other
  // requesters continue to read only the Account operation that travelled in.
  if (operation && !(purpose === 'install' && installedAccount)) {
    if (operationAccountId !== admission.actorAccountId) return null;
    return await runWithServerHttpBaseUrl(operation.serverHttpBaseUrl, () => refreshActiveAcpCatalog({
      credentials: operation.credentials, operationContext: operation, signal: context.signal,
    }));
  }
  if (!installedAccount || (purpose === 'sign-in' && authorization)) return null;
  const credentials = await readStoredCredentials();
  if (!credentials || readAccountIdFromToken(credentials.token) !== admission.actorAccountId
    || getActiveAccountSettingsSnapshot()?.scopeKey !== resolveAccountSettingsScopeKey(credentials)) return null;
  const refresh = purpose === 'install' ? refreshDaemonAcpCatalog : refreshActiveAcpCatalog;
  return await refresh({ credentials, signal: context.signal });
}
