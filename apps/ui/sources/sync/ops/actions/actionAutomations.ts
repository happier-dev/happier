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
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { createUiWorkflowAction } from './workflowActionDeps';
import { subscribeHomeAccountChange, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { listCurrentUiContextContributedActionDefinitions } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';

type HostedIndex = Readonly<{
  token: string;
  port: ReturnType<typeof createActionAutomationHttpPortV1>;
  warm(): Promise<void>;
  dispose(): void;
}>;
type HostedIndexInput = Readonly<{
  serverId: string;
  accountId: string;
  token: string;
  lifetime: LazyActionAccountContext['accountOnlyLifetime'];
  initialTransport?: Awaited<ReturnType<typeof captureActionAccountTransport>>;
}>;
const indexes = new Map<string, HostedIndex>();
const warming = new Map<string, Promise<void>>();
const indexReader = answerReader(ActionAutomationIndexV1Schema);

function ensureHostedUiActionAutomationIndex({ serverId, accountId, token, lifetime, initialTransport }: HostedIndexInput): HostedIndex {
  const key = serverAccountScopeKeySuffix({ serverId, accountId });
  const current = indexes.get(key);
  if (current?.token === token) {
    initialTransport?.dispose();
    return current;
  }
  current?.dispose();
  let disposed = false;
  const disposeController = new AbortController();
  let retirement: ReturnType<typeof lifetime.onRetire> | undefined;
  let transport: ReturnType<typeof captureActionAccountTransport> | undefined = initialTransport
    ? Promise.resolve(initialTransport)
    : undefined;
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
    subscribe: (_apply, invalidate) => {
      if (disposed) return () => {};
      return subscribeHomeAccountChange(event => {
        if (disposed) return;
        if (event.changesCatchUp || event.feedPageConsumed) return;
        if (event.source === 'connected' || event.source === 'snapshot') {
          invalidate();
          if (!disposed && lifetime.isCurrent()) void port.warm(disposeController.signal).catch(() => {});
        } else if (event.source === 'catch-up-pending' && !event.entityIds?.length) {
          invalidate();
        }
      }, { serverIds: [serverId], includeCatchUpPending: 'recovery' });
    },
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
    disposeController.abort();
    if (indexes.get(key)?.port === port) indexes.delete(key);
    retirement?.dispose();
    unsubscribeCredentials();
    port.dispose();
    clearTransport();
  };
  const hosted: HostedIndex = { token, port, warm: () => port.warm(disposeController.signal), dispose };
  indexes.set(key, hosted);
  retirement = lifetime.onRetire(dispose);
  return hosted;
}

/** The Account owns the index; mounted executor instances borrow it. */
export function createUiActionAutomationPortV1(account: LazyActionAccountContext,
  checks: WorkflowActionAutomationChecksV1 = createUiWorkflowAction({ account,
    listContributedActionDefinitions: listCurrentUiContextContributedActionDefinitions,
  }).actionAutomationChecks): MatchingActionAutomationPortV1 {
  const hosted = ensureHostedUiActionAutomationIndex({
    serverId: account.serverId,
    accountId: account.accountId,
    token: account.credentials.token,
    lifetime: account.accountOnlyLifetime,
  });
  return bindWorkflowActionAutomationChecksV1(hosted.port, checks);
}

/** Pre-warm the Account's Action Automation index off the Send critical path. */
export async function warmUiActionAutomationIndexV1(scope: ServerAccountScope): Promise<void> {
  if (isEmbedWindowContext()) return;
  const canonicalServerId = resolveServerProfileScopeIdForIdentifier(scope.serverId) || scope.serverId;
  const canonicalScope: ServerAccountScope = { serverId: canonicalServerId, accountId: scope.accountId };
  const key = serverAccountScopeKeySuffix(canonicalScope);
  const existing = indexes.get(key);
  if (existing) {
    await existing.warm().catch(() => {});
    return;
  }
  const inFlight = warming.get(key);
  if (inFlight) {
    await inFlight;
    return;
  }
  const pending = (async () => {
    const captured = await captureActionAccountTransport(canonicalScope);
    if (!captured.accountLifetime.isCurrent()) {
      captured.dispose();
      return;
    }
    const hosted = ensureHostedUiActionAutomationIndex({
      serverId: captured.accountLifetime.scope.serverId,
      accountId: captured.accountLifetime.scope.accountId,
      token: captured.credentials.token,
      lifetime: captured.accountLifetime,
      initialTransport: captured,
    });
    await hosted.warm();
  })().catch(() => {}).finally(() => {
    if (warming.get(key) === pending) warming.delete(key);
  });
  warming.set(key, pending);
  await pending;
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
