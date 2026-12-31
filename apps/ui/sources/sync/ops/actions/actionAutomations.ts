import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, bindWorkflowActionAutomationChecksV1, createActionAutomationHttpPortV1,
  readOwnActionTriggerReferencesV1, type MatchingActionAutomationPortV1, type WorkflowActionAutomationChecksV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { ActionAutomationIndexV1Schema, type OpenedActionTriggerV1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readAutomationJsonOrThrow } from '@/sync/api/automations/apiAutomationHttp';
import { getReadyServerFeatures } from '@/sync/api/capabilities/getReadyServerFeatures';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readServerUnreachableFetchCode } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { captureActionAccountTransport, captureLazyActionAccountContext, type LazyActionAccountContext } from './actionAccountContext';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createUiWorkflowAction } from './workflowActionDeps';
import { subscribeHomeAccountChange, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { listCurrentUiContextContributedActionDefinitions } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';

type HostedIndex = Readonly<{
  token: string;
  port: ReturnType<typeof createActionAutomationHttpPortV1>;
  dispose(): void;
}>;
const indexes = new Map<string, HostedIndex>();
const indexReader = answerReader(ActionAutomationIndexV1Schema);

/** The Account owns the index; mounted executor instances borrow it. */
export function createUiActionAutomationPortV1(account: LazyActionAccountContext,
  checks: WorkflowActionAutomationChecksV1 = createUiWorkflowAction({ account,
    listContributedActionDefinitions: listCurrentUiContextContributedActionDefinitions,
  }).actionAutomationChecks): MatchingActionAutomationPortV1 {
  const { serverId, accountId, credentials: { token }, accountOnlyLifetime: lifetime } = account;
  const key = serverAccountScopeKeySuffix({ serverId, accountId });
  const current = indexes.get(key);
  if (current?.token === token) return bindWorkflowActionAutomationChecksV1(current.port, checks);
  current?.dispose();
  let disposed = false;
  let retirement: ReturnType<typeof lifetime.onRetire> | undefined;
  let transport: ReturnType<typeof captureActionAccountTransport> | undefined;
  const clearTransport = () => {
    const previous = transport;
    transport = undefined;
    void previous?.then(captured => captured.dispose(), () => {});
  };
  const requireCurrent = () => {
    if (disposed || !lifetime.isCurrent()) {
      throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
    }
  };
  const requireCurrentTransport = (pending: typeof transport) => {
    requireCurrent();
    if (transport !== pending) {
      throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
    }
  };
  const readTransport = () => {
    requireCurrent();
    // Borrowers can end independently. One neutral Account capture serves the
    // index until its credential changes; each request still admits its own carrier.
    if (!transport) {
      const pending = captureActionAccountTransport(lifetime.scope).catch(error => {
        if (transport === pending) transport = undefined;
        throw error;
      });
      transport = pending;
    }
    return transport;
  };
  const port = createActionAutomationHttpPortV1({ accountId,
    readHomeFeatures: (signal, onWait) => getReadyServerFeatures({ serverId, signal, onWait }),
    subscribe: (_apply, invalidate) => subscribeHomeAccountChange(event => {
      if (event.changesCatchUp || event.feedPageConsumed) return;
      if (event.source === 'connected' || event.source === 'snapshot'
        || event.source === 'catch-up-pending' && !event.entityIds?.length) invalidate();
    }, { serverIds: [serverId], includeCatchUpPending: 'recovery' }),
    request: async (path, init) => {
      init.signal?.throwIfAborted();
      const pending = readTransport();
      const requestAccount = await pending;
      init.signal?.throwIfAborted();
      requireCurrentTransport(pending);
      const response = await requestAccount.request(path, { method: init.method,
        headers: { Authorization: `Bearer ${requestAccount.credentials.token}`, 'Content-Type': 'application/json' },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }), signal: init.signal })
        .catch((error: unknown) => {
          const code = path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 ? readServerUnreachableFetchCode(error) : null;
          if (code) throw Object.assign(new Error('Action index transport failed', { cause: error }), { code });
          throw error;
        });
      const result = await readAutomationJsonOrThrow(response);
      if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
        init.signal?.throwIfAborted();
        requireCurrentTransport(pending);
      }
      return result;
    },
  });
  const unsubscribeCredentials = subscribeHomeCredentialChange((event, { accountLeft }) => {
    if (!areServerProfileIdentifiersEquivalent(event.serverId, serverId)) return;
    if (accountLeft) dispose();
    else clearTransport();
  });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (indexes.get(key)?.port === port) indexes.delete(key);
    retirement?.dispose();
    unsubscribeCredentials();
    port.dispose();
    clearTransport();
  };
  indexes.set(key, { token, port, dispose });
  retirement = lifetime.onRetire(dispose);
  return bindWorkflowActionAutomationChecksV1(port, checks);
}

/** Whether a Before trigger applies when this Account starts a Session, from the Account's own index. */
export async function hasSessionStartBeforeTriggers(scope: ServerAccountScope): Promise<boolean> {
  const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
  try {
    return await createUiActionAutomationPortV1(account).hasBeforeActions?.([SESSION_SPAWN_NEW_ACTION_ID_V1]) ?? false;
  } finally { account.dispose(); }
}

/** This person's own rules around a Session start, for a computer that starts Sessions for them but can't open their rules. */
export async function readOwnSessionStartRulesInContext(account: LazyActionAccountContext, signal?: AbortSignal, scopedWorkflow = true): Promise<OpenedActionTriggerV1[]> {
  const response = await account.request(AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { method: 'GET', ...(signal ? { signal } : {}) },
    { includeAuth: true, retry: 'none' });
  const index = indexReader.parse(await readAutomationJsonOrThrow(response));
  const own = readOwnActionTriggerReferencesV1(account.accountId, SESSION_SPAWN_NEW_ACTION_ID_V1, index.rows);
  return own.length === 0 ? [] : await createUiWorkflowAction({ account }).openOwnActionTriggers(own, { beforeWithNames: scopedWorkflow });
}

/** Existing synced structural upserts are sufficient; only the content of somebody else's check is read at the next Action. */
export function applyUiActionAutomationUpdateV1(input: Readonly<{
  serverId: string; accountId: string; body: unknown;
}>): void {
  const index = indexes.get(serverAccountScopeKeySuffix(input));
  if (!index) return;
  index.port.applyUpdate(input.body);
}

/** Transport recovery changes availability, while the Account retains ownership. */
export function reconnectUiActionAutomationsV1(input: Readonly<{ serverId: string; accountId: string }>): void {
  indexes.get(serverAccountScopeKeySuffix(input))?.port.reconnect();
}

/** Recover only the scopes selected by the existing Home cursor page. */
export async function refreshUiActionAutomationsFromChangesV1(input: Readonly<{
  serverId: string; accountId: string;
  changes: Parameters<HostedIndex['port']['refreshChanges']>[0];
}>): Promise<void> {
  await indexes.get(serverAccountScopeKeySuffix(input))?.port.refreshChanges(input.changes);
}
