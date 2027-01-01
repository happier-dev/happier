import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { randomUUID } from 'node:crypto';
import { z } from 'zod/mini';

import type {
  ActionExecuteResult,
  ActionExecutorContext,
  ActionSpec,
  ExternalActionTargetV1,
  SignedRootActionId,
} from '@happier-dev/protocol';
import {
  ACTION_ID_FAMILIES_V1,
  ACTION_INVOKE_ACTION_ID_V1,
  ACTION_OPTIONS_RESOLVE_ACTION_ID_V1,
  WorkflowActionIdV1Schema,
  isApprovalRequestObservationActionIdV1,
} from '@happier-dev/protocol/actions/actionIds';
import { CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { resolveActionApprovalFlow } from '@happier-dev/protocol/actions/actionApprovalMetadata';
import {
  type ActionApprovalRequestCreatedResult,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveActionExecutionPlacementForInput } from '@happier-dev/protocol/actions/actionSpecsAsync';
import { hasDeclaredActionDaemonIngress } from '@happier-dev/protocol/actions/originalExecution';
import { isSettingsDeclarationActionIdV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { isDeploymentActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { MANAGED_MACHINE_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { isProviderActionIdV1 } from '@happier-dev/protocol/providers/providerActionIdsV1';

import {
  normalizeServerHttpBaseUrl,
  resolveServerHttpBaseUrl,
  runWithServerHttpBaseUrl,
} from '@/api/client/serverHttpBaseUrl';
import { decodeJwtPayload, readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import type { resolveLiveDaemonControlTargetForServer } from '@/daemon/multiDaemon';
import { hasStoredSessionCredentialProvenance, isMachineCliSignIn, type StoredCredentials } from '@/persistence';
import type { CliApprovalRequestedHandler, CliApprovalRequestExecute } from './approvals/deferredResult';

const MANAGED_MACHINE_ACTION_ID_SET: ReadonlySet<string> = new Set(MANAGED_MACHINE_ACTION_IDS_V1);
const MACHINE_REACHABILITY_ACTION_ID_SET: ReadonlySet<string> = new Set(ACTION_ID_FAMILIES_V1.machine_reachability);

export type LiveDaemonControlTarget = NonNullable<
  Awaited<ReturnType<typeof resolveLiveDaemonControlTargetForServer>>
>;

export type LiveDaemonTargetProbe = Readonly<{
  serverId: string;
  target: LiveDaemonControlTarget | null;
}>;

export type LiveDaemonSignedRootFastPathResult =
  | Readonly<{ kind: 'handled'; result: ActionExecuteResult }>
  | Readonly<{ kind: 'fallback'; liveDaemonTargetProbe?: LiveDaemonTargetProbe }>;

export type ExecuteLiveDaemonSignedRootActionParams = Readonly<{
  actionId: SignedRootActionId;
  input: unknown;
  target?: ExternalActionTargetV1;
  requestId: string;
  daemonControlTarget?: LiveDaemonControlTarget;
  liveResultCustody?: boolean;
  authorityCeiling?: 'account_automation';
  onApprovalRequested?: CliApprovalRequestedHandler;
  executeApprovalAction: CliApprovalRequestExecute;
  consumeDeferredApproval?: (result: ActionExecuteResult, requestId: string) => Promise<ActionExecuteResult>;
  context: ActionExecutorContext;
  signal?: AbortSignal;
}>;

export type TryExecuteLiveDaemonSignedRootActionParams = Readonly<{
  spec: ActionSpec;
  input: unknown;
  requestId: string;
  credentials: StoredCredentials;
  readCredentials: () => Promise<StoredCredentials | null>;
  externalActionClient?: true;
  afterHomeUnavailable?: true;
  duringStartup?: true;
  serverId?: string;
  serverApiUrl?: string;
  serverIdentityId?: string;
  machineId?: string;
  externalActionTarget?: ExternalActionTargetV1;
  authority?: ActionExecutorContext['authority'];
  onApprovalRequested?: CliApprovalRequestedHandler;
  signal?: AbortSignal;
}>;

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function hasPotentialMachineSelectorInInput(spec: ActionSpec, input: unknown): boolean {
  if (spec.machineRuntimeDemandForInput !== undefined) return true;
  const record = readRecord(input);
  if (!record) return false;
  if (typeof record.machineId === 'string' && record.machineId.trim().length > 0) return true;
  for (const key of ['destination', 'workspace', 'scope', 'controller', 'target'] as const) {
    const nested = readRecord(record[key]);
    if (nested && typeof nested.machineId === 'string' && nested.machineId.trim().length > 0) return true;
  }
  const choice = readRecord(record.choice);
  const destination = choice ? readRecord(choice.destination) : null;
  if (destination && typeof destination.machineId === 'string' && destination.machineId.trim().length > 0) return true;
  return false;
}

/**
 * Single canonical eligibility predicate for forwarding an original CLI
 * read-only signed-root Action directly to the caller's live own daemon.
 *
 * Derived from ActionSpec metadata and existing canonical protocol predicates
 * (zero hand-maintained action-ID exclusion lists). Any mutation, non-declared
 * Machine action, Session-placed action, or action needing CLI-side Home proof
 * or special routing returns `false` so `createCliActionExecutorFromCredentials`
 * owns it.
 */
export function canUseLiveDaemonSignedRootFastPath(spec: ActionSpec, input: unknown): boolean {
  if (spec.sideEffectClass !== 'none' && spec.sideEffectClass !== 'read') return false;
  if (
    spec.invocationServerIdForInput !== undefined
    || spec.requesterAccountContentDemandForInput !== undefined
    || spec.machineRuntimeDemandForInput !== undefined
  ) {
    return false;
  }
  if (
    spec.approvalPolicy?.uiConfirmation !== undefined
    || spec.approvalPolicy?.agentDefault !== undefined
    || (spec.safety === 'danger' && spec.surfaces.agent === true)
    || (spec.approvalResultCustody === 'live_only' && resolveActionApprovalFlow(spec.approval) === 'blocking')
  ) {
    return false;
  }
  const actionId = spec.id;
  if (
    actionId === ACTION_INVOKE_ACTION_ID_V1
    || actionId === ACTION_OPTIONS_RESOLVE_ACTION_ID_V1
    || actionId === CONNECTED_SERVICES_QUOTA_GET_ACTION_ID_V1
    || actionId.startsWith('action.spec.')
    || isApprovalRequestObservationActionIdV1(actionId)
    || isDeploymentActionIdV1(actionId)
    || isSettingsDeclarationActionIdV1(actionId)
    || WorkflowActionIdV1Schema.safeParse(actionId).success
    || MANAGED_MACHINE_ACTION_ID_SET.has(actionId)
    || MACHINE_REACHABILITY_ACTION_ID_SET.has(actionId)
    || isProviderActionIdV1(actionId)
  ) {
    return false;
  }
  if (hasPotentialMachineSelectorInInput(spec, input)) return false;

  let executionPlacement: ReturnType<typeof resolveActionExecutionPlacementForInput>;
  try {
    executionPlacement = resolveActionExecutionPlacementForInput(spec, input, undefined, 'cli');
  } catch (error) {
    if (error instanceof z.core.$ZodError) return false;
    throw error;
  }
  if (executionPlacement === 'account') return true;
  if (executionPlacement === 'client') return spec.cli !== undefined;
  if (executionPlacement === 'machine') return hasDeclaredActionDaemonIngress(spec, 'cli');
  return false;
}

/**
 * Single canonical owner for forwarding a signed root Action to the local
 * daemon (`POST /actions/root/execute`) with live streaming Ask and deferred
 * approval handling. Shared by both the CLI cold-start fast-path and
 * `createCliActionExecutorFromCredentials`.
 *
 * Keeps approval presentation and `approvals/deferredResult.ts` strictly lazy
 * so non-approval invocations load zero approval runtime modules.
 */
export async function executeLiveDaemonSignedRootAction(
  params: ExecuteLiveDaemonSignedRootActionParams,
): Promise<ActionExecuteResult> {
  if (params.signal?.aborted) {
    return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
  }
  const { requestDaemonSignedRootActionExecution } = await import('@/daemon/externalActions/signedRootActionClient');
  const runDaemonRequest = (
    requestSignal?: AbortSignal,
    onApprovalRequested?: (approval: ActionApprovalRequestCreatedResult) => void,
  ) => requestDaemonSignedRootActionExecution({
    actionId: params.actionId,
    input: params.input,
    ...(params.target ? { target: params.target } : {}),
    actionRequestId: params.requestId,
  }, {
    signal: requestSignal,
    ...(onApprovalRequested ? { onApprovalRequested } : {}),
    ...(params.liveResultCustody || params.onApprovalRequested ? { timeoutMs: null } : {}),
    ...(params.daemonControlTarget ? { target: params.daemonControlTarget } : {}),
    ...(params.authorityCeiling ? { authorityCeiling: params.authorityCeiling } : {}),
  });

  let result: ActionExecuteResult;
  if (params.onApprovalRequested) {
    const handler = params.onApprovalRequested;
    const lifetime = new AbortController();
    const liveSignal = params.signal ? AbortSignal.any([params.signal, lifetime.signal]) : lifetime.signal;
    let notification: Promise<void | ActionExecuteResult> | undefined;
    const notificationState: { failure?: { error: unknown } | { result: ActionExecuteResult } } = {};
    try {
      result = await runDaemonRequest(liveSignal, (approval) => {
        if (approval.actionId !== params.actionId) {
          handler.presentPendingChild?.(approval, params.requestId);
          return;
        }
        notification ??= Promise.resolve().then(() => handler(
          approval.artifactId,
          liveSignal,
          (decision) => params.executeApprovalAction(
            'approval.request.decide',
            { artifactId: approval.artifactId, decision },
            { ...params.context, signal: liveSignal, actionRequestId: randomUUID() },
          ),
          async () => {
            const observed = await params.executeApprovalAction(
              'approval.request.get',
              { artifactId: approval.artifactId },
              { ...params.context, signal: liveSignal, actionRequestId: randomUUID() },
            );
            if (!observed.ok) return undefined;
            const [{ ApprovalRequestGetResultV1Schema }, { describeWorkflowApprovalRequestText }] = await Promise.all([
              import('@happier-dev/protocol/approvals/approvalRequestPublicRead'),
              import('@happier-dev/protocol/actions/actionApprovalPresentation'),
            ]);
            const receipt = ApprovalRequestGetResultV1Schema.safeParse(observed.result);
            if (!receipt.success) return undefined;
            if (!('actionId' in receipt.data.request)) {
              return 'preview' in receipt.data.request ? receipt.data.request.preview : undefined;
            }
            const review = describeWorkflowApprovalRequestText(receipt.data.request);
            return review === null ? receipt.data.request.preview : { workflowTriggerReview: review };
          },
        )).then((decisionResult) => {
          if (decisionResult && !decisionResult.ok) {
            notificationState.failure = { result: decisionResult };
            lifetime.abort();
          }
          return decisionResult;
        });
        void notification.catch((error) => {
          notificationState.failure = { error };
          lifetime.abort(error);
        });
      });
      if (notificationState.failure) {
        if ('error' in notificationState.failure) throw notificationState.failure.error;
        result = notificationState.failure.result;
      }
    } finally {
      lifetime.abort();
      await notification?.catch(() => undefined);
    }
  } else {
    result = await runDaemonRequest(params.signal);
  }

  if (
    params.consumeDeferredApproval
    && params.onApprovalRequested
    && result.ok
    && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success
  ) {
    return await params.consumeDeferredApproval(result, params.requestId);
  }
  return result;
}

/**
 * Fast-paths qualifying original CLI read-only signed-root actions directly to
 * the caller's live own daemon (`POST /actions/root/execute`) without eagerly
 * loading `createCliActionExecutorFromCredentials.ts`.
 *
 * Fail-closed contract: requires `ownDaemon` (the live local daemon's
 * `accountId` matches the refreshed credential's `accountId`) for ALL callers
 * (`ordinary` and `machineCliSignIn`), re-reads credentials before dispatch, and
 * falls back to `createCliActionExecutorFromCredentials` whenever any check
 * does not qualify.
 */
export async function tryExecuteLiveDaemonSignedRootAction(
  params: TryExecuteLiveDaemonSignedRootActionParams,
): Promise<LiveDaemonSignedRootFastPathResult> {
  if (configuration.isDaemonProcess) return { kind: 'fallback' };
  if (!hasStoredSessionCredentialProvenance(params.credentials)) return { kind: 'fallback' };
  if (!params.duringStartup && (params.machineId !== undefined || params.externalActionTarget !== undefined)) {
    return { kind: 'fallback' };
  }
  if (params.signal?.aborted) {
    return { kind: 'handled', result: { ok: false, errorCode: 'cancelled', error: 'cancelled' } };
  }

  const { spec } = params;
  let admittedInput = params.input;
  if (spec.cli?.wholeInputSchema) {
    const cliInput = spec.cli.wholeInputSchema.safeParse(admittedInput);
    if (!cliInput.success) {
      return {
        kind: 'handled',
        result: { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' },
      };
    }
    admittedInput = cliInput.data;
  }

  const localControl = params.afterHomeUnavailable || params.duringStartup ? await import('./localSessionControl') : null;
  const exactLocalControl = localControl?.isExactLocalSessionControl(spec.id) === true && admittedInput !== null
    && typeof admittedInput === 'object' && 'sessionId' in admittedInput
    && typeof admittedInput.sessionId === 'string'
    && (await import('@/session/query/resolveSessionId')).isFullSessionId(admittedInput.sessionId);
  const startupRefusal = params.duringStartup && localControl?.requiresHomeForLocalSessionControl(spec.id);
  if (params.duringStartup && !startupRefusal && (!localControl?.isLocalSessionControl(spec.id)
    || params.machineId !== undefined || params.externalActionTarget !== undefined)) {
    return { kind: 'fallback' };
  }
  if (!exactLocalControl && !startupRefusal && !canUseLiveDaemonSignedRootFastPath(spec, admittedInput)) {
    return { kind: 'fallback' };
  }

  const declaredDaemonIngress = hasDeclaredActionDaemonIngress(spec, 'cli');
  const allowsDaemonIngress = spec.originalExecution?.daemonIngressSurfaces === undefined || declaredDaemonIngress;
  const usesDaemonIngress = declaredDaemonIngress || Boolean(params.externalActionClient && allowsDaemonIngress);
  if (!exactLocalControl && !startupRefusal && !usesDaemonIngress) return { kind: 'fallback' };

  // Re-read credentials through the exact same current-Account boundary as
  // `createCredentialSelectionReader` so sign-out or cross-Account switches
  // refuse before any daemon request is issued.
  const executorAccountId = readAccountIdFromToken(params.credentials.token);
  let current: StoredCredentials | null;
  try {
    current = await params.readCredentials();
  } catch {
    return { kind: 'fallback' };
  }
  if (current && executorAccountId && readAccountIdFromToken(current.token) !== executorAccountId) {
    return {
      kind: 'handled',
      result: { ok: false, errorCode: 'provider_authorization_changed', error: 'requester_not_current' },
    };
  }
  if (!current) {
    return {
      kind: 'handled',
      result: { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' },
    };
  }
  if (!hasStoredSessionCredentialProvenance(current)) {
    return { kind: 'fallback' };
  }

  const provenance = readAuthTokenProvenance(decodeJwtPayload(current.token), { allowLegacyHome: true });
  const ordinary = provenance?.provenance.kind === 'account'
    && provenance.provenance.authority === 'present_user'
    && params.authority !== 'account_automation';
  const machineCliSignIn = isMachineCliSignIn(current);
  if (!ordinary && (exactLocalControl || params.duringStartup || !machineCliSignIn)) {
    return { kind: 'fallback' };
  }

  const fixedServerId = params.serverId && params.serverApiUrl ? params.serverId.trim() : null;
  const fixedServerApiUrl = params.serverId && params.serverApiUrl
    ? normalizeServerHttpBaseUrl(params.serverApiUrl)
    : null;
  const approvalServerId = fixedServerId ?? configuration.activeServerId;

  const { resolveLiveDaemonControlTargetForServer } = await import('@/daemon/multiDaemon');
  const daemonControlTarget = await resolveLiveDaemonControlTargetForServer(approvalServerId,
    (exactLocalControl || startupRefusal || params.duringStartup) ? { allowLocalSessionControl: true } : undefined).catch(() => null);
  const liveDaemonTargetProbe: LiveDaemonTargetProbe = {
    serverId: approvalServerId,
    target: daemonControlTarget?.startupLocalOnly ? null : daemonControlTarget,
  };
  // Between an update and the daemon's restart, only this process knows the input it just parsed.
  if (!daemonControlTarget || daemonControlTarget.startedWithCliVersion !== configuration.currentCliVersion) {
    return { kind: 'fallback', liveDaemonTargetProbe };
  }

  // Require an own-Account daemon for ALL callers (both `ordinary` and
  // `machineCliSignIn`) so a CLI caller can never fast-path dispatch to another
  // Account's or unattributed legacy daemon.
  const ownDaemon = Boolean(
    daemonControlTarget.accountId
    && daemonControlTarget.accountId === readAccountIdFromToken(current.token),
  );
  if (!ownDaemon || params.duringStartup && !daemonControlTarget.startupLocalOnly) {
    return { kind: 'fallback', liveDaemonTargetProbe };
  }

  const runWithActionServer = <T>(run: () => Promise<T>): Promise<T> => (
    fixedServerId && fixedServerApiUrl
      ? runWithServerHttpBaseUrl({ serverId: fixedServerId, serverApiUrl: fixedServerApiUrl }, run)
      : run()
  );

  return await runWithActionServer(async () => {
    const actionId = spec.id as SignedRootActionId;
    const serverHttpBaseUrl = fixedServerApiUrl ?? resolveServerHttpBaseUrl();
    const approvalContext: ActionExecutorContext = {
      surface: 'cli',
      actionRequestId: params.requestId,
      ...(fixedServerId ? { serverId: fixedServerId } : {}),
      ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
      ...(params.authority ? { authority: params.authority } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
    };

    let approvalExecutorPromise: Promise<
      ReturnType<typeof import('./createCliActionExecutorFromCredentials').createCliActionExecutorFromCredentials>
    > | null = null;
    const executeApprovalAction: ExecuteLiveDaemonSignedRootActionParams['executeApprovalAction'] = async (
      approvalActionId,
      approvalInput,
      context,
    ) => {
      const [{ createCliActionExecutorFromCredentials }, { ensureCliActionPolicySettings }] = await Promise.all([
        import('./createCliActionExecutorFromCredentials'),
        import('./ensureCliActionPolicySettings'),
      ]);
      if (!context?.externalActionExecutionAuthorization) {
        await ensureCliActionPolicySettings(current, serverHttpBaseUrl);
      }
      const fixedServer = fixedServerId && fixedServerApiUrl ? { serverId: fixedServerId, serverApiUrl: fixedServerApiUrl } : {};
      approvalExecutorPromise ??= Promise.resolve(createCliActionExecutorFromCredentials({
        credentials: current,
        readCredentials: params.readCredentials,
        externalActionClient: true,
        ...fixedServer,
        ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
      }));
      return await (await approvalExecutorPromise).execute(approvalActionId, approvalInput, context);
    };

    if (startupRefusal) {
      return { kind: 'handled', result: { ok: false, errorCode: 'server_unreachable',
        error: localControl!.describeUnreachableHome(serverHttpBaseUrl) } };
    }
    const result = await executeLiveDaemonSignedRootAction({
      actionId,
      input: admittedInput,
      requestId: params.requestId,
      daemonControlTarget,
      ...(machineCliSignIn && params.authority === 'account_automation'
        ? { authorityCeiling: 'account_automation' as const }
        : {}),
      ...(params.onApprovalRequested ? { onApprovalRequested: params.onApprovalRequested } : {}),
      executeApprovalAction,
      consumeDeferredApproval: async (pendingResult) => {
        const { consumeDeferredCliApprovalResult } = await import('./approvals/deferredResult');
        return await consumeDeferredCliApprovalResult(pendingResult, {
          onApprovalRequested: params.onApprovalRequested,
          token: current.token,
          serverHttpBaseUrl,
          execute: executeApprovalAction,
          context: approvalContext,
        });
      },
      context: approvalContext,
      ...(params.signal ? { signal: params.signal } : {}),
    });

    return { kind: 'handled', result };
  });
}
