import axios from 'axios';
import type { ActionExecuteFailure, ActionExecutorDeps } from '@happier-dev/protocol';
import { ACCOUNT_DELETE_ACTION_ID_V1, ACCOUNT_SIGN_OUT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { clientActionUnavailable } from '@happier-dev/protocol/actions/clientDispatchV1';
import {
  ACCOUNT_ERASURE_CONFIRMATION_V1,
  ACCOUNT_ERASURE_HTTP_PATH_V1,
  AccountErasureErrorV1Schema,
  AccountErasureRequestV1Schema,
  AccountErasureResponseV1Schema,
} from '@happier-dev/protocol/auth/accountErasure';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { hasStoredSessionCredentialProvenance, type StoredCredentials } from '@/persistence';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { isCliTerminalAccountLifecycleActionId } from './terminalClientActions';

const APP_REVIEW_REMEDY = 'Open Settings → Account → Delete account in the Happier app to review what this Home needs before deletion.';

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
    const response = await axios.post<unknown>(`${params.serverHttpBaseUrl()}${ACCOUNT_ERASURE_HTTP_PATH_V1}`,
      AccountErasureRequestV1Schema.parse({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }), {
        headers: { Authorization: `Bearer ${params.credentials.token}` },
        validateStatus: () => true,
        ...(context.signal ? { signal: context.signal } : {}),
      }).catch(() => null);
    if (!response) return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
    if (response.status < 200 || response.status >= 300) {
      // The Home refuses before retirement; review refusals need the app's dispositions.
      const failure = AccountErasureErrorV1Schema.safeParse(response.data);
      if (!failure.success) return refused('account_delete_failed', { status: response.status });
      return refused(failure.data.error, response.status === 409
        ? { home: failure.data, remedy: APP_REVIEW_REMEDY } : { home: failure.data });
    }
    const erasure = AccountErasureResponseV1Schema.safeParse(response.data);
    if (!erasure.success) return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
    try {
      await params.retireLocalSignIn(context.signal);
    } catch {
      return { ok: true, result: erasure.data.status === 'deleted' ? { status: 'deleted_cleanup_pending' } : erasure.data };
    }
    return { ok: true, result: erasure.data };
  };
}
