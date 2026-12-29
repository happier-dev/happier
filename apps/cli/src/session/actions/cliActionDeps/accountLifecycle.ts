import axios from '@/api/client/credentialAxios';
import type { ActionExecuteFailure, ActionExecutorDeps } from '@happier-dev/protocol';
import { ACCOUNT_DELETE_ACTION_ID_V1, ACCOUNT_SIGN_OUT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { clientActionUnavailable } from '@happier-dev/protocol/actions/clientDispatchV1';
import { CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD, ConnectedAccountControlCommandRequestSchema,
  ConnectedAccountDaemonControlResponseSchema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import {
  ACCOUNT_ERASURE_CONFIRMATION_V1,
  ACCOUNT_ERASURE_HTTP_PATH_V1,
  AccountErasureErrorV1Schema,
  AccountErasureRequestV1Schema,
  AccountErasureResponseV1Schema,
} from '@happier-dev/protocol/auth/accountErasure';
import { qualifiedConnectedAccountMayHoldOauthGrantV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1, ACCOUNT_ERASURE_TEAM_CONTENT_ITEMS_DETAIL_V1, AccountErasurePreviewResponseV1Schema } from '@happier-dev/protocol/auth/accountErasureReview';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { fetchAccountProfile } from '@/api/accountProfile';
import { isProvenPreDispatchConnectionFailure } from '@/api/client/classifyServerEndpointError';
import { fetchAccountMachineReplacements } from '@/api/machine/fetchAccountMachineReplacements';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { hasStoredSessionCredentialProvenance, type StoredCredentials } from '@/persistence';
import { callMachineRpc } from '@/session/transport/rpc/machineRpc';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { ACCOUNT_SETTINGS_REQUEST_TIMEOUT_MS } from '@/settings/accountSettings/accountSettingsRequestTimeout';
import { isCliTerminalAccountLifecycleActionId } from './terminalClientActions';

const APP_REVIEW_REMEDY = 'Open Settings → Account → Delete account in the Happier app to review what this Home needs before deletion.';
const MANUAL_REVOKE_NOTICE = 'Happier could not confirm access was revoked at every connected OAuth provider. Open each provider’s account settings and revoke Happier there.';

async function revokeOauthBeforeErasure(params: Readonly<{ credentials: StoredCredentials; serverUrl: string;
  accountId: string; signal?: AbortSignal }>): Promise<boolean> {
  try {
    const profile = await runWithServerHttpBaseUrl(params.serverUrl,
      () => fetchAccountProfile({ token: params.credentials.token, projection: 'connected-accounts', signal: params.signal }));
    if (profile.id !== params.accountId) return false;
    const accounts = profile.connectedAccountsV4.filter(qualifiedConnectedAccountMayHoldOauthGrantV4);
    if (accounts.length === 0) return true;
    const machines = await fetchAccountMachineReplacements({ credentials: params.credentials, serverUrl: params.serverUrl });
    if (!machines?.length) return false;
    const confirmations = await Promise.all(accounts.map(async (account) => {
      for (const machine of machines) {
        const command = ConnectedAccountControlCommandRequestSchema.parse({ v: 1, machineId: machine.id,
          command: { operation: 'revokeAccount', account: account.ref, cleanupGroupReferences: false,
            remoteOnlyForErasure: true } });
        const result = await callMachineRpc({ credentials: params.credentials, serverUrl: params.serverUrl,
          machineId: command.machineId, method: CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD,
          request: command, signal: params.signal }).then(value => ConnectedAccountDaemonControlResponseSchema.safeParse(value))
          .catch(() => null);
        if (result?.success && result.data.status === 'remoteOnly' && result.data.remoteStatus === 'remoteRevoked') {
          return true;
        }
      }
      return false;
    }));
    return confirmations.every(Boolean);
  } catch {
    return false;
  }
}

function refused(errorCode: string, details?: unknown): ActionExecuteFailure {
  return { ok: false, errorCode, error: errorCode, effectAttempted: false, ...(details === undefined ? {} : { details }) };
}

/**
 * The person's own Account lifecycle Actions from their signed-in terminal.
 * The Action approval supplies consent. CLI auth still owns local retirement.
 */
export function createCliAccountLifecycleAction(params: Readonly<{
  credentials: StoredCredentials;
  /** The Home profile these credentials sign in to. */
  serverId: string;
  serverHttpBaseUrl: () => string;
  /** Retires this terminal's local sign-in for the deleted Account; throws when it cannot complete. */
  retireLocalSignIn: (signal?: AbortSignal) => Promise<void>;
}>): NonNullable<ActionExecutorDeps['accountLifecycleAction']> {
  return async ({ actionId, input, context }) => {
    if (!isCliTerminalAccountLifecycleActionId(actionId)) return clientActionUnavailable(actionId);
    if (context.surface !== 'cli' || context.authority !== 'present_user'
      || context.externalActionExecutionAuthorization || context.actionCaller && context.actionCaller.kind !== 'host'
      || !hasStoredSessionCredentialProvenance(params.credentials)) return refused('present_user_required');
    if (input.accountId !== readAccountIdFromToken(params.credentials.token)
      || !await isServerProfileHomeIdentity(params.serverId, input.serverId)) return refused('action_account_scope_changed');
    context.signal?.throwIfAborted();
    if (actionId !== ACCOUNT_DELETE_ACTION_ID_V1) {
      const { isActiveHomeSignInFor, signOutActiveHome } = await import('@/cli/commands/auth/retireActiveHomeSignIn');
      if (!await isActiveHomeSignInFor(params.credentials, params.serverId)) return refused('action_account_scope_changed');
      context.signal?.throwIfAborted();
      try {
        if (actionId === ACCOUNT_SIGN_OUT_ACTION_ID_V1) {
          const { homeSignOutConfirmed } = await signOutActiveHome(params.credentials, context.signal);
          return { ok: true, result: { status: 'signed_out', ...(homeSignOutConfirmed ? {} : { homeSignOut: 'unconfirmed' }) } };
        }
        const { retireAllLocalSignIns } = await import('@/cli/commands/auth/logout');
        context.signal?.throwIfAborted();
        const { unconfirmedHomes } = await retireAllLocalSignIns(context.signal);
        return { ok: true, result: { status: 'forgotten',
          ...(unconfirmedHomes.length ? { unconfirmedServerIds: unconfirmedHomes.map(home => home.id) } : {}) } };
      } catch (error) {
        const { isDaemonStopIncompleteError } = await import('@/daemon/controlClient');
        if (!isDaemonStopIncompleteError(error)) throw error;
        const command = actionId === ACCOUNT_SIGN_OUT_ACTION_ID_V1 ? 'happier auth logout' : 'happier auth logout --all';
        return { ok: false, errorCode: error.code, error: `Could not stop the daemon. Stop it and retry with ${command}.` };
      }
    }
    const serverUrl = params.serverHttpBaseUrl();
    const consent = context.accountErasureConsent;
    const storeCancellationReviewed = consent?.accountErasureStoreCancellationReviewed
      || context.presentUserConfirmation?.accountErasureStoreCancellationReviewed;
    const reviewedIds = consent?.reviewedTeamArtifactIds;
    const previewResponse = await axios.get<unknown>(`${serverUrl}${ACCOUNT_ERASURE_PREVIEW_HTTP_PATH_V1}`, {
      params: { teamContentItems: ACCOUNT_ERASURE_TEAM_CONTENT_ITEMS_DETAIL_V1 },
      headers: { Authorization: `Bearer ${params.credentials.token}` },
      ...(context.signal ? { signal: context.signal } : {}),
    }).then(response => AccountErasurePreviewResponseV1Schema.safeParse(response.data)).catch(() => null);
    const canRevokeBeforeErasure = previewResponse?.success === true
      && previewResponse.data.erasureBlocked === false
      && previewResponse.data.managedResources?.length === 0
      && (!previewResponse.data.storeCancellations?.length || storeCancellationReviewed === true)
      && (previewResponse.data.teamEnvironmentsLosingContent ?? []).every(row => !('artifactId' in row)
        || reviewedIds?.includes(row.artifactId));
    const manualRevokeRequired = !canRevokeBeforeErasure || !await revokeOauthBeforeErasure({ credentials: params.credentials,
      serverUrl, accountId: input.accountId, signal: context.signal });
    context.signal?.throwIfAborted();
    const response = await axios.post<unknown>(`${serverUrl}${ACCOUNT_ERASURE_HTTP_PATH_V1}`,
      AccountErasureRequestV1Schema.parse({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1,
        ...(reviewedIds?.length ? { reviewedTeamArtifactIds: reviewedIds } : {}),
        ...(storeCancellationReviewed ? { storeCancellationAcknowledged: true } : {}),
      }), {
        headers: { Authorization: `Bearer ${params.credentials.token}` },
        validateStatus: () => true,
        timeout: ACCOUNT_SETTINGS_REQUEST_TIMEOUT_MS,
        ...(context.signal ? { signal: context.signal } : {}),
      }).catch((error: unknown) => isProvenPreDispatchConnectionFailure(error) ? refused('server_unreachable') : null);
    if (!response) return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
    if ('errorCode' in response) return response;
    if (response.status < 200 || response.status >= 300) {
      // The Home refuses before retirement; review refusals need the app's dispositions.
      const failure = AccountErasureErrorV1Schema.safeParse(response.data);
      if (!failure.success) return refused('account_delete_failed', { status: response.status });
      return refused(failure.data.error, response.status === 409 || failure.data.error === 'present_user_required'
        ? { home: failure.data, remedy: APP_REVIEW_REMEDY } : { home: failure.data });
    }
    const erasure = AccountErasureResponseV1Schema.safeParse(response.data);
    if (!erasure.success) return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
    try {
      await params.retireLocalSignIn(context.signal);
    } catch {
      return { ok: true, result: { ...(erasure.data.status === 'deleted' ? { ...erasure.data, status: 'deleted_cleanup_pending' as const } : erasure.data),
        ...(manualRevokeRequired ? { manualRevokeNotice: MANUAL_REVOKE_NOTICE } : {}) } };
    }
    return { ok: true, result: { ...erasure.data, ...(manualRevokeRequired ? { manualRevokeNotice: MANUAL_REVOKE_NOTICE } : {}) } };
  };
}
