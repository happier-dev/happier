import * as React from 'react';
import { Platform } from 'react-native';
import type { McpServerCatalogEntryV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/serverActionsV1';
import {
  MCP_OAUTH_CALLBACK_URL_V1,
  type McpOAuthClientRegistrationV1,
} from '@happier-dev/protocol/mcp/oauth/mcpOAuthClientIdentityV1';
import type { ConnectedAccountRevokedResponseV1Schema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { createActionExecuteFailureError, isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';
import { runConnectedAccountAuthenticationAction } from '@/sync/ops/connectedAccounts/connectedAccountDaemon';
import { readMcpOAuthOpenerMessage } from '@/sync/ops/connectedAccounts/mcpOAuthCallback';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { normalizeInternalReturnPath } from '@/utils/path/routeUtils';
import { openExternalUrl } from '@/utils/url/openExternalUrl';
import { resolveMcpServerAdministrationMachineId } from '@/sync/ops/actions/mcpServerAdministrationTarget';

import type { McpServerSignInFact } from '../status/mcpServerStatus';
import { aggregateMcpMachineOnline, findMcpSignInGrant, isMcpServerSignInAvailable, mcpSignInGrantView, mcpSignInFact, type McpSignInView } from './mcpSignInGrantView';
import { useMcpSignInGrantDiagnostics } from './useMcpSignInGrantDiagnostics';
export { findMcpSignInGrant, mcpSignInGrantIdentity, mcpSignInGrantView, mcpSignInFact, type McpSignInView } from './mcpSignInGrantView';

/** A machine as the sign-in needs it: REACH's presence and a name to say where it finishes. */
export type McpSignInMachine = Readonly<{
  machineId: string;
  name: string;
  online: boolean | null;
}>;

export type McpSignInCompletion = Readonly<{
  code: string;
  state: string;
  iss?: string;
}>;

type McpServerSignInOptions = Readonly<{
  stepUp?: boolean;
  client?: McpOAuthClientRegistrationV1;
  scopes?: string[] | null;
}>;

export type McpServerSignIn = Readonly<{
  view: McpSignInView | null;
  /** The same state in the status owner's vocabulary (banner, rail chip). */
  fact: McpServerSignInFact;
  start: (options?: McpServerSignInOptions) => Promise<void>;
  cancel: () => Promise<void>;
  complete: (completion: McpSignInCompletion) => Promise<boolean>;
  signOut: () => Promise<boolean>;
  busy: boolean;
}>;

type Attempt = Readonly<{
  attemptId: string;
  machineId: string;
  authorizationUrl: string;
  expiresAtMs: number;
  clientRegistration?: 'not_needed';
}>;
type Local =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'starting'; baseline: string | null }>
  | Readonly<{ kind: 'signing'; attempt: Attempt; baseline: string | null }>
  | Readonly<{ kind: 'finishing'; attempt: Attempt; baseline: string | null }>
  | Readonly<{
      kind: 'failed';
      view: ReturnType<typeof failureView>;
      baseline: string | null;
    }>;

const IDLE: Local = { kind: 'idle' };

function failureView(
  code: string | undefined,
): Extract<McpSignInView, { state: 'did_not_finish' | 'https_address_required' | 'no_machine_online' | 'client_refused' | 'invalid_client' }> {
  if (code === 'mcp_oauth_resource_requires_https') return { state: 'https_address_required' };
  if (code === 'no_machine_online' || code === 'client_refused' || code === 'invalid_client') return { state: code };
  return { state: 'did_not_finish', ...(code ? { diagnosticCode: code } : {}) };
}

/** A failure that was thrown rather than answered, for example settings that could not load. */
function thrownFailureCode(cause: unknown): string | undefined {
  return cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined;
}

const EMPTY_MCP_SIGN_IN_PROFILE_SCOPE: StorageSubscriptionScope = Object.freeze({});
const MCP_SIGN_IN_PROFILE_SCOPE: StorageSubscriptionScope = Object.freeze({
  profileScope: true,
  profile: Object.freeze(['connectedAccountsV4']),
});

/**
 * One OAuth MCP server's sign-in (T2): the Account's grant (synced with the profile, so every device sees
 * it land) plus this page's own attempt. Start, cancel, finish (an opener message from the callback page,
 * or a pasted answer) and sign out all go through the existing Actions; the daemon owns PKCE, state and
 * issuer checks. The grant is the truth: an attempt ends when the grant it was waiting for changes.
 */
export function useMcpServerSignIn(
  server: McpServerCatalogEntryV1 | null,
  machines: readonly McpSignInMachine[],
  options?: Readonly<{ returnTo?: string; scope?: AccountSettingsScope | null; authenticationRequired?: boolean }>,
): McpServerSignIn {
  const signsIn = isMcpServerSignInAvailable(server, options?.authenticationRequired);
  const activeSettingsScope = useAccountSettingsScope();
  const settingsScope = options?.scope === undefined ? activeSettingsScope : options.scope;
  const homeId = settingsScope?.serverId;
  const accountId = settingsScope?.accountId;
  const scope = React.useMemo(
    () => (homeId && accountId ? { serverId: homeId, accountId } : null),
    [homeId, accountId],
  );
  const execution = useMountedActionExecution(scope);
  const execute = execution.execute;
  const selectProfiles = React.useCallback(
    (state: StorageState) => (scope && areServerAccountScopesEqual(scope, state.profileScope) ? state.profile.connectedAccountsV4 : null),
    [scope],
  );
  const profiles = useStorage(selectProfiles, scope ? MCP_SIGN_IN_PROFILE_SCOPE : EMPTY_MCP_SIGN_IN_PROFILE_SCOPE);
  const grant = server ? findMcpSignInGrant(profiles, server.id) : null;
  const diagnostics = useMcpSignInGrantDiagnostics(signsIn && grant ? [grant] : null, scope);
  // A configuration CAS can precede a provider refusal. Only a new credential
  // receipt, not configuration or health changes, proves that this flow connected.
  const fingerprint = grant ? grant.credentialRevision ?? '' : null;
  const targetKey = JSON.stringify([scope?.serverId, scope?.accountId, server?.id]);
  const target = React.useMemo(() => ({ key: targetKey }), [targetKey]);
  const [localState, setLocalState] = React.useState<Readonly<{ target: typeof target; value: Local }>>({ target, value: IDLE });
  const local = localState.target === target ? localState.value : IDLE;
  const currentLocal = React.useRef({ target, value: local });
  currentLocal.current = { target, value: local };
  const setLocal = React.useCallback((update: React.SetStateAction<Local>) => {
    if (currentLocal.current.target !== target) return;
    const current = currentLocal.current.value;
    const value = typeof update === 'function' ? update(current) : update;
    if (value === current) return;
    // Claim a transition before React renders: callback and paste can arrive in the same turn.
    const next = { target, value };
    currentLocal.current = next;
    setLocalState(next);
  }, [target]);
  const isLocalCurrent = React.useCallback((value: Local) =>
    currentLocal.current.target === target && currentLocal.current.value === value, [target]);
  const [signingOut, setSigningOut] = React.useState(false);
  const [revocation, setRevocation] = React.useState<Readonly<{
    key: string;
    receipt: ReturnType<typeof ConnectedAccountRevokedResponseV1Schema.parse>;
    credentialRevision: NonNullable<typeof grant>['credentialRevision'];
  }> | null>(null);
  const anyOnline = aggregateMcpMachineOnline(machines);

  // An attempt ends when its connected credential lands (from this page, the callback page or another device).
  React.useEffect(() => {
    if (
      local.kind !== 'idle' &&
      fingerprint !== local.baseline &&
      grant?.status === 'connected'
    ) {
      setLocal(IDLE);
    }
  }, [fingerprint, grant?.status, local, setLocal]);

  // The authorization link has a lifetime; past it the attempt didn't finish.
  const signingAttempt = local.kind === 'signing' ? local.attempt : null;
  React.useEffect(() => {
    if (!signingAttempt) return;
    const remaining = signingAttempt.expiresAtMs - Date.now();
    const timer = setTimeout(
      () =>
        setLocal((current) =>
          current.kind === 'signing' && current.attempt === signingAttempt
            ? { kind: 'failed', view: failureView(undefined), baseline: current.baseline }
            : current,
        ),
      Math.max(0, remaining),
    );
    return () => clearTimeout(timer);
  }, [signingAttempt, setLocal]);

  const complete = React.useCallback(
    async (completion: McpSignInCompletion): Promise<boolean> => {
      if (local.kind !== 'signing' || !scope || !isLocalCurrent(local)) return false;
      const { attempt, baseline } = local;
      if (completion.state.slice(0, completion.state.lastIndexOf('.')) !== attempt.attemptId) return false;
      const finishing: Local = { kind: 'finishing', attempt, baseline };
      setLocal(finishing);
      const fail = (code?: string) => setLocal(current => current === finishing
        ? { kind: 'failed', view: failureView(code), baseline } : current);
      try {
        const response = await runConnectedAccountAuthenticationAction({
          serverId: scope.serverId,
          expectedAccountId: scope.accountId,
          executeAction: execute,
          command: {
            operation: 'completeOAuth',
            attemptId: attempt.attemptId,
            completion: {
              code: completion.code,
              state: completion.state,
              callbackUrl: MCP_OAUTH_CALLBACK_URL_V1,
              ...(completion.iss === undefined ? {} : { iss: completion.iss }),
            },
          },
        });
        if (response.status === 'connected') return true;
        fail('code' in response ? response.code : undefined);
        return false;
      } catch (cause) {
        fail(thrownFailureCode(cause));
        return false;
      }
    },
    [execute, isLocalCurrent, local, scope, setLocal],
  );

  // The callback page hands the answer back to the page that opened it, from the hosted web app only.
  const completeRef = React.useRef(complete);
  completeRef.current = complete;
  const listening = local.kind === 'signing' ? local.attempt.attemptId : null;
  React.useEffect(() => {
    if (!listening || Platform.OS !== 'web') return;
    const target = globalThis as unknown as {
      addEventListener?: Window['addEventListener'];
      removeEventListener?: Window['removeEventListener'];
    };
    if (!target.addEventListener) return;
    const onMessage = (event: MessageEvent) => {
      const message = readMcpOAuthOpenerMessage(event);
      if (!message) return;
      void completeRef.current(message);
    };
    target.addEventListener('message', onMessage);
    return () => target.removeEventListener?.('message', onMessage);
  }, [listening]);

  const start = React.useCallback(
    async (startOptions?: McpServerSignInOptions) => {
      if (!server || !scope || currentLocal.current.target !== target) return;
      const starting: Local = { kind: 'starting', baseline: fingerprint };
      setLocal(starting);
      const result = await execute('mcp.servers.signIn.start', {
        serverId: server.id,
        ...(startOptions?.stepUp ? { stepUp: true } : {}),
        ...(startOptions?.client !== undefined ? { client: startOptions.client } : {}),
        ...(startOptions?.scopes !== undefined ? { scopes: startOptions.scopes } : {}),
      }).catch((cause: unknown) => ({ ok: false as const, errorCode: thrownFailureCode(cause) }));
      if (!isLocalCurrent(starting) || !execution.isCurrent()) return;
      if (!result.ok) {
        setLocal({ kind: 'failed', view: failureView(result.errorCode), baseline: fingerprint });
        return;
      }
      const parsed = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1[
        'mcp.servers.signIn.start'
      ].safeParse(result.result);
      if (!parsed.success) {
        setLocal({ kind: 'failed', view: failureView(undefined), baseline: fingerprint });
        return;
      }
      const signing: Local = {
        kind: 'signing',
        attempt: parsed.data,
        baseline: fingerprint,
      };
      setLocal(signing);
      const returnTo = normalizeInternalReturnPath(options?.returnTo);
      if (returnTo) {
        // Reuse the generic external-connect continuation; OAuth state remains daemon-owned.
        const retained = await TokenStorage.setPendingExternalConnect({ provider: `mcp:${parsed.data.attemptId}`,
          returnTo, serverId: scope.serverId, serverUrl: getServerProfileById(scope.serverId)?.serverUrl });
        if (!isLocalCurrent(signing) || !execution.isCurrent()) return;
        if (!retained) { setLocal({ kind: 'failed', view: failureView(undefined), baseline: fingerprint }); return; }
      }
      await openExternalUrl(parsed.data.authorizationUrl).catch(() => false);
    },
    [execute, execution.isCurrent, fingerprint, isLocalCurrent, server, scope, options?.returnTo, target, setLocal],
  );

  const cancel = React.useCallback(async () => {
    if (!isLocalCurrent(local)) return;
    const attempt = local.kind === 'signing' ? local.attempt : null;
    setLocal(IDLE);
    if (!attempt || !scope) return;
    await runConnectedAccountAuthenticationAction({
      serverId: scope.serverId,
      expectedAccountId: scope.accountId,
      executeAction: execute,
      command: { operation: 'cancel', attemptId: attempt.attemptId },
    }).catch(() => undefined);
  }, [execute, isLocalCurrent, local, scope, setLocal]);

  const signOut = React.useCallback(async (): Promise<boolean> => {
    const machineId = scope ? resolveMcpServerAdministrationMachineId(scope, { intent: 'retry' }) : null;
    if (!grant || !machineId) return false;
    setSigningOut(true);
    try {
      const result = await execute('connectedServices.accounts.revoke', {
        machineId,
        account: grant.ref,
        cleanupGroupReferences: true,
        ...(grant.revisionSemantics === 'revisioned'
          ? { expectedCredentialRevision: grant.credentialRevision }
          : {}),
      }, { confirmed: true });
      // A declined press or retired page is handled without presenting a failed sign-out.
      if (!result.ok && (isActionApprovalDeclinedErrorCode(result.errorCode)
        || result.errorCode === 'action_account_scope_changed')) return true;
      if (!result.ok) throw createActionExecuteFailureError(result);
      const revoked = CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.accounts.revoke'].safeParse(result.result);
      if (!revoked.success) return false;
      if (revoked.data.status === 'unavailable' || revoked.data.status === 'conflict') throw revoked.data;
      if (revoked.data.status === 'outcomeUnknown') throw { ...revoked.data, code: 'connected_account_revoke_outcome_unknown' };
      if (revoked.data.status !== 'revoked' || revoked.data.account.accountId !== grant.ref.accountId
        || revoked.data.account.service.pluginId !== grant.ref.service.pluginId || revoked.data.account.service.localId !== grant.ref.service.localId) return false;
      setRevocation({ key: targetKey, receipt: revoked.data, credentialRevision: grant.credentialRevision });
      return true;
    } finally {
      setSigningOut(false);
    }
  }, [execute, grant, scope, targetKey]);

  const view = React.useMemo((): McpSignInView | null => {
    if (!signsIn || !server) return null;
    switch (local.kind) {
      case 'starting':
        return { state: 'starting' };
      case 'signing':
        return {
          state: 'signing',
          authorizationUrl: local.attempt.authorizationUrl,
          expiresAtMs: local.attempt.expiresAtMs,
          ...(local.attempt.clientRegistration ? { clientRegistration: local.attempt.clientRegistration } : {}),
        };
      case 'finishing':
        return {
          state: 'finishing',
          machineName:
            machines.find(
              (machine) => machine.machineId === local.attempt.machineId,
            )?.name ?? local.attempt.machineId,
        };
      case 'failed':
        // The refusal describes the last attempt. Once presence recovers, keep
        // its diagnostic and offer Retry instead of disabling Sign in forever.
        if (local.view.state === 'no_machine_online' && anyOnline === true) {
          return { state: 'did_not_finish', diagnosticCode: 'no_machine_online' };
        }
        return local.view;
      case 'idle':
        break;
    }
    return mcpSignInGrantView(server, grant, anyOnline, {
      ...diagnostics[server.id],
      authenticationRequired: options?.authenticationRequired,
      ...(revocation?.key === targetKey && (!grant || grant.credentialRevision === revocation.credentialRevision) ? { revoked: revocation.receipt } : {}),
    });
  }, [anyOnline, diagnostics, grant, local, machines, options?.authenticationRequired, revocation, server, signsIn, targetKey]);

  const fact = React.useMemo(() => mcpSignInFact(view), [view]);
  return {
    view,
    fact,
    start,
    cancel,
    complete,
    signOut,
    busy: local.kind === 'starting' || signingOut,
  };
}
