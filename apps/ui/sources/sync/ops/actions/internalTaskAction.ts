import type { WorkSpendingLimitCheckInputV1 } from '@happier-dev/protocol/usage/workSpendingLimitV1';
import { SESSION_LIST_PAGE_MAX_LIMIT } from '@happier-dev/protocol/sessions/listing/query';
import { fetchSessionListPageCompat } from '@/sync/engine/sessions/sessionHttpCompat';
import { writeTodoPlanRunPiecesV1 } from '@happier-dev/protocol/todos/todoPlanSaveV1';
import { executeInternalTaskAction } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import type { InternalTaskActionId, InternalTaskActionOutput } from '@happier-dev/protocol/actions/internalTaskActions';
import type { ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { createTodoAccountKvTransport } from '@/sync/domains/todos/todoAccountKvTransport';
import { createServerFetchForActiveServer, type ServerFetch } from '@/sync/http/client';
import { bindAccountEncryptionObservation, readAccountEncryptionObservationBinding } from '@/sync/http/accountEncryptionObservationBinding';
import { sync } from '@/sync/sync';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { parseToken } from '@/utils/auth/parseToken';
import { randomUUID } from '@/platform/randomUUID';
import { createUiTaskResourceClient, createUiTaskResourceOptions } from '@/sync/domains/todos/taskResourceTransport';
import { readServerUnreachableFetchCode } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import type { LazyActionAccountContext } from './actionAccountContext';

function captureActiveTaskAccount(signal?: AbortSignal) {
  const lifetime = captureActiveServerAccountScopeLifetime();
  const credentials = sync?.getCredentials();
  if (!lifetime || !credentials) return null;
  const snapshot = getActiveServerSnapshot();
  const requireCurrent = () => {
    if (signal?.aborted || !lifetime.isCurrent() || snapshot.serverId !== lifetime.scope.serverId
      || parseToken(credentials.token) !== lifetime.scope.accountId) {
      throw Object.assign(new Error('task_scope_mismatch'), { code: 'task_scope_mismatch' });
    }
  };
  const capturedRequest = createServerFetchForActiveServer(snapshot, {
    credentials, signal, isCurrent: () => { try { requireCurrent(); return true; } catch { return false; } },
  });
  const request: ServerFetch = (path, init, options) => {
    requireCurrent();
    return capturedRequest(path, init, options);
  };
  bindAccountEncryptionObservation(request, readAccountEncryptionObservationBinding(capturedRequest, credentials) ?? undefined);
  return { scope: lifetime.scope, credentials, request, requireCurrent };
}

/** The Task operation reports a failed request by its code, so an unreachable Home gets its own. */
function nameUnreachableHome(request: ServerFetch, credentials: AuthCredentials): ServerFetch {
  const named: ServerFetch = async (path, init, options) => {
    try { return await request(path, init, options); }
    catch (error) {
      const code = readServerUnreachableFetchCode(error);
      throw code === null ? error : Object.assign(new TypeError('Failed to fetch', { cause: error }), { code });
    }
  };
  bindAccountEncryptionObservation(named, readAccountEncryptionObservationBinding(request, credentials) ?? undefined);
  return named;
}

export async function readTaskSpendingSessionMembers(account: LazyActionAccountContext, check: WorkSpendingLimitCheckInputV1,
  signal?: AbortSignal): Promise<WorkSpendingLimitCheckInputV1> {
  const { leadSessionIds = [] } = check;
  if (leadSessionIds.length === 0) return check;
  const sessionIds = new Set(check.members.map(member => member.sessionId));
  let omitsOtherAccounts = check.omitsOtherAccounts;
  const storageKinds = ['active', 'archived'] as const;
  const outcomes = await Promise.allSettled(leadSessionIds.flatMap(underSessionId =>
    storageKinds.map(storage => account.withAccountEncryptionReadRequest(signal, async request => {
      const page = await fetchSessionListPageCompat({
        request, token: account.credentials.token, credentials: account.credentials, serverId: account.serverId,
        source: { kind: 'query', allowV1Fallback: false, body: {
          v: 1, storage, includeInactive: true, scope: 'all_accessible', attention: 'any',
          audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, underSessionId,
        } },
        cursor: null, limit: SESSION_LIST_PAGE_MAX_LIMIT,
      });
      if (page.nextCursor || page.metadataUpgradeRequiredCount > 0 || page.membershipUnavailableReason) omitsOtherAccounts = true;
      for (const row of page.sessions) {
        if (row.effectiveAccess?.level === 'owner') sessionIds.add(row.id);
        else omitsOtherAccounts = true;
      }
    }))));
  signal?.throwIfAborted();
  account.assertCurrent();
  return { ...check, members: [...sessionIds].map(sessionId => ({ kind: 'session', sessionId })),
    omitsOtherAccounts: omitsOtherAccounts || outcomes.some(outcome => outcome.status === 'rejected') };
}

/** A plan Run writes as the Account whose press or open surface supplied the Run. */
export async function writePlanRunPieces(
  lifetime: ServerAccountScopeLifetime,
  args: Pick<Parameters<typeof writeTodoPlanRunPiecesV1>[0], 'attempt' | 'change'>,
  signal?: AbortSignal,
): Promise<readonly string[]> {
  const account = captureActiveTaskAccount(signal);
  if (!account || !lifetime.isCurrent() || !areServerAccountScopesEqual(account.scope, lifetime.scope)) {
    throw Object.assign(new Error('task_scope_mismatch'), { code: 'task_scope_mismatch' });
  }
  const options = { ...account, ...account.scope, signal,
    request: nameUnreachableHome(account.request, account.credentials) };
  return await writeTodoPlanRunPiecesV1({ ...args, scope: account.scope,
    port: createTodoAccountKvTransport(options), resources: createUiTaskResourceClient(options) });
}

export async function executeInternalTaskHostAction(args: Readonly<{
  actionId: InternalTaskActionId; input: unknown; shares?: ItemSharesV1; signal?: AbortSignal;
}> & Pick<Parameters<typeof executeInternalTaskAction>[0], 'acceptanceAuthor' | 'readAcceptanceBasis' | 'readOutsideBlockers' | 'spending' | 'admittedTaskStart' | 'workflowTakeRunId'>, admittedAccount?: LazyActionAccountContext): Promise<InternalTaskActionOutput> {
  const account = admittedAccount ? {
    scope: admittedAccount.accountLifetime.scope, credentials: admittedAccount.credentials, request: admittedAccount.request,
    requireCurrent: () => { args.signal?.throwIfAborted(); admittedAccount.assertCurrent(); },
    resolveEncryption: async () => (await admittedAccount.resolveAccountEncryption(args.signal)).encryption,
  } : captureActiveTaskAccount(args.signal);
  if (!account) return { status: 'unavailable' };
  const { scope, ...transport } = account;
  const options = { ...transport, request: nameUnreachableHome(transport.request, transport.credentials), ...scope, signal: args.signal };
  return executeInternalTaskAction({ ...args, scope, requireCurrent: transport.requireCurrent, createId: randomUUID,
    port: createTodoAccountKvTransport(options),
    resources: createUiTaskResourceOptions(options),
  });
}
