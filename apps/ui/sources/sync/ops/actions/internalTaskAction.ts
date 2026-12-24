import { executeInternalTaskAction } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import type { InternalTaskActionId, InternalTaskActionOutput } from '@happier-dev/protocol/actions/internalTaskActions';
import type { ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { createTodoAccountKvTransport } from '@/sync/domains/todos/todoAccountKvTransport';
import { createServerFetchForActiveServer, type ServerFetch } from '@/sync/http/client';
import { bindAccountEncryptionObservation, readAccountEncryptionObservationBinding } from '@/sync/http/accountEncryptionObservationBinding';
import { sync } from '@/sync/sync';
import { parseToken } from '@/utils/auth/parseToken';
import { randomUUID } from '@/platform/randomUUID';
import { createUiTaskResourceOptions } from '@/sync/domains/todos/taskResourceTransport';

export async function executeInternalTaskHostAction(args: Readonly<{
  actionId: InternalTaskActionId; input: unknown; shares?: ItemSharesV1; signal?: AbortSignal;
}>): Promise<InternalTaskActionOutput> {
  const lifetime = captureActiveServerAccountScopeLifetime();
  const credentials = sync?.getCredentials();
  if (!lifetime || !credentials) return { status: 'unavailable' };
  const snapshot = getActiveServerSnapshot();
  const requireCurrent = () => {
    if (args.signal?.aborted || !lifetime.isCurrent() || snapshot.serverId !== lifetime.scope.serverId
      || parseToken(credentials.token) !== lifetime.scope.accountId) {
      throw Object.assign(new Error('task_scope_mismatch'), { code: 'task_scope_mismatch' });
    }
  };
  const capturedRequest = createServerFetchForActiveServer(snapshot, {
    credentials, signal: args.signal, isCurrent: () => { try { requireCurrent(); return true; } catch { return false; } },
  });
  const request: ServerFetch = (path, init, options) => {
    requireCurrent();
    return capturedRequest(path, init, options);
  };
  bindAccountEncryptionObservation(request, readAccountEncryptionObservationBinding(capturedRequest, credentials) ?? undefined);
  return executeInternalTaskAction({ ...args, scope: lifetime.scope, requireCurrent, createId: randomUUID,
    port: createTodoAccountKvTransport({ credentials, request, requireCurrent }),
    resources: createUiTaskResourceOptions({ credentials, request, requireCurrent, ...lifetime.scope, signal: args.signal }),
  });
}
