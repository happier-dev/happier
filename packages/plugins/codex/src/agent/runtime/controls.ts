import type {
  AgentSessionCatalogControl,
  AgentSessionContinuationControl,
  AgentSessionControlContext,
  AgentSessionGoalControl,
  AgentSessionGoalControlContext,
  AgentSessionUsageLimitRecoveryControl,
  AgentSessionUsageLimitRecoveryResult,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError } from '@happier-dev/plugin-sdk';
import {
  readUnexpectedActionErrorDiagnosticV1,
  projectSessionGoalControlDiagnosticDetails,
  type ActionFailureCauseV1,
  type SessionGoalControlDiagnosticStage,
} from '@happier-dev/plugin-sdk/errors';

import {
  readCodexSessionCatalog,
  type CodexSessionCatalogReader,
} from './appServer/catalog/index.js';
import { createCodexNativeAppServerClient } from './appServer/client.js';
import { readCodexAppServerPrimaryFailure } from './appServer/startupFailure.js';
import {
  isCodexAppServerApplicationRejectionForMethod,
  isCodexAppServerDefinitiveMethodNotFoundError,
  isCodexAppServerInvalidRequestForMethodError,
} from './appServer/compatibility.js';
import {
  createCodexGoalProjection,
  readCodexGoalPayload,
  type CodexGoalProjection,
} from './appServer/work/goalProjection.js';
import { readCodexUsageLimitRecoveryEvidence, readCodexUsageLimitRecoveryResult } from '../auth/services/quota/rateLimitSnapshot.js';
import { readCodexRuntimeRateLimitsSnapshot } from '../auth/services/quota/runtimeRateLimits.js';
import { mapCodexRateLimitResetCredits } from '../auth/services/quota/rateLimitResetCredits.js';
import {
  CODEX_RESET_CREDIT_WINDOW_UNAVAILABLE,
  consumeCodexRateLimitResetCredit,
  fetchCodexRateLimitResetCredits,
} from '../auth/services/quota/rateLimitResetCreditsClient.js';
import { readCodexApiKey, readCodexAuthTokensFromNativeHome } from '../cli/auth/environment.js';
import { supportsCodexNativeResetCreditRuntime } from '../../protocol/runtimeDescriptorV1.js';

function diagnostic(code: string, message = code) {
  return { code, severity: 'error' as const, message };
}

function readGoalRefusalCondition(error: unknown, stage: SessionGoalControlDiagnosticStage) {
  if (!stage.startsWith('thread/goal/') || !(error instanceof Error)
    || !isCodexAppServerApplicationRejectionForMethod(error, stage)
    || !('code' in error) || error.code !== -32600) return 'unclassified';
  // rust-v0.162.1 thread_goal_processor.rs: the same RPC code covers feature,
  // lookup and ownership failures. Never project native prose or thread ids.
  if (error.message === 'goals feature is disabled') return 'goals_disabled';
  if (error.message.startsWith('thread not found: ')) return 'thread_not_found';
  if (error.message.startsWith('ephemeral thread does not support goals: ')) return 'ephemeral_thread';
  if (error.message === 'thread metadata does not match requested id') return 'thread_identity_mismatch';
  return 'unclassified';
}

function goalFailureResult(
  context: AgentSessionControlContext,
  code: string,
  error: unknown,
  stage: SessionGoalControlDiagnosticStage,
  phase: 'native_effect' | 'host_publication_rejected',
) {
  const condition = readGoalRefusalCondition(error, stage);
  const details = projectSessionGoalControlDiagnosticDetails(stage, error);
  context.services.logger?.debug('Codex Goal control failed', { condition, ...details });
  const settingsMethod = 'thread/settings/update';
  if (stage === 'thread/goal/set' && (
    isCodexAppServerDefinitiveMethodNotFoundError(error, settingsMethod)
    || (error instanceof Error
      && isCodexAppServerApplicationRejectionForMethod(error, settingsMethod)
      && isCodexAppServerInvalidRequestForMethodError(error, settingsMethod)
      && error.message.startsWith('Invalid request: unknown variant `thread/settings/update`'))
  )) {
    return { status: 'unsupported' as const,
      diagnostic: { ...diagnostic('agent_cli_update_required', 'Update Codex to 0.133.0 or later to activate this Goal.'), details },
      goalControlFailure: { phase } };
  }
  if (condition === 'goals_disabled') {
    return { status: 'unsupported' as const,
      diagnostic: { ...diagnostic('codex_goals_disabled'), details }, goalControlFailure: { phase } };
  }
  return { status: 'unavailable' as const, retryable: true,
    diagnostic: { ...diagnostic(code), details }, goalControlFailure: { phase } };
}

async function withControlClient<T>(
  context: AgentSessionControlContext,
  run: (client: Awaited<ReturnType<typeof createCodexNativeAppServerClient>>) => Promise<T>,
  onInitialize?: () => void,
  onContinuationInitializeFailure?: (cause: ActionFailureCauseV1) => void,
): Promise<T> {
  const processEnv = context.session.launchEnvironment?.values;
  if (!processEnv) throw new PluginError({ code: 'codex_control_launch_scope_unavailable',
    message: 'The target Session native launch environment is unavailable' });
  const client = await createCodexNativeAppServerClient({
    exec: context.services.exec,
    logger: context.services.logger,
    ...(context.session.nativeLaunch ? { nativeLaunch: context.session.nativeLaunch } : {}),
    cwd: context.session.cwd,
    processEnv,
    signal: context.signal,
    ...(onInitialize ? { onInitialize } : {}),
    ...(onContinuationInitializeFailure ? { onContinuationInitializeFailure } : {}),
  });
  try {
    return await run(client);
  } finally {
    await client.dispose().catch(() => undefined);
  }
}

/** Native status-only writes preserve the provider's objective, budget and counters. */
export function setCodexGoal(
  client: Pick<Awaited<ReturnType<typeof createCodexNativeAppServerClient>>, 'request'>,
  threadId: string,
  mutation: Parameters<AgentSessionGoalControl['set']>[0],
  signal?: AbortSignal,
): Promise<unknown> {
  return client.request('thread/goal/set', { threadId, ...mutation }, { signal });
}

export function createCodexGoalControl(
  goalProjection: CodexGoalProjection,
  withClient: typeof withControlClient = async (context, run, onInitialize) => {
    if (context.session.activity === 'active') throw new PluginError({ code: 'codex_live_goal_runtime_unavailable',
      message: 'Live Goals require the target Session runtime control' });
    return await withControlClient(context, run, onInitialize);
  },
  setNativeGoal = setCodexGoal,
): AgentSessionGoalControl {
  return {
    async get(context) {
      const threadId = context.session.providerSessionId;
      if (!threadId) return { status: 'unavailable', retryable: false, diagnostic: diagnostic('codex_goal_thread_unavailable'), goalControlFailure: { phase: 'native_effect' } };
      let phase: 'native_effect' | 'host_publication_rejected' = 'native_effect';
      let stage: SessionGoalControlDiagnosticStage = 'client_creation';
      try {
        const response = await withClient(context, async (client) => {
          stage = 'thread/goal/get';
          return await client.request('thread/goal/get', { threadId }, { signal: context.signal });
        }, () => { stage = 'initialize'; });
        phase = 'host_publication_rejected';
        stage = 'host_publication';
        return await goalProjection.publish(readCodexGoalPayload(response), context.goalSource);
      } catch (error) {
        return goalFailureResult(context, 'codex_goal_read_failed', error, stage, phase);
      }
    },
    async set(mutation, context) {
      const threadId = context.session.providerSessionId;
      if (!threadId) return { status: 'unavailable', retryable: false, diagnostic: diagnostic('codex_goal_thread_unavailable'), goalControlFailure: { phase: 'native_effect' } };
      let phase: 'native_effect' | 'host_publication_rejected' = 'native_effect';
      let stage: SessionGoalControlDiagnosticStage = 'client_creation';
      try {
        const response = await withClient(context, async (client) => {
          stage = 'thread/goal/set';
          return await setNativeGoal(client, threadId, mutation, context.signal);
        }, () => { stage = 'initialize'; });
        phase = 'host_publication_rejected';
        stage = 'host_publication';
        return await goalProjection.publish(readCodexGoalPayload(response), context.goalSource, 'set');
      } catch (error) {
        return goalFailureResult(context, 'codex_goal_write_failed', error, stage, phase);
      }
    },
    async clear(context) {
      const threadId = context.session.providerSessionId;
      if (!threadId) return { status: 'unavailable', retryable: false, diagnostic: diagnostic('codex_goal_thread_unavailable'), goalControlFailure: { phase: 'native_effect' } };
      let phase: 'native_effect' | 'host_publication_rejected' = 'native_effect';
      let stage: SessionGoalControlDiagnosticStage = 'client_creation';
      try {
        await withClient(context, async (client) => {
          stage = 'thread/goal/clear';
          await client.request('thread/goal/clear', { threadId }, { signal: context.signal });
        }, () => { stage = 'initialize'; });
        phase = 'host_publication_rejected';
        stage = 'host_publication';
        return await goalProjection.publish({ kind: 'absent' }, context.goalSource);
      } catch (error) {
        return goalFailureResult(context, 'codex_goal_clear_failed', error, stage, phase);
      }
    },
  };
}

const createCatalog = (readSessionCatalog: (sessionId: string) => CodexSessionCatalogReader | undefined): AgentSessionCatalogControl => ({
  async list(request, context) {
    let phase: 'startup' | 'request' = 'startup';
    try {
      const readLiveCatalog = readSessionCatalog(context.session.id);
      if (readLiveCatalog) {
        phase = 'request';
        return await readLiveCatalog(request, { signal: context.signal });
      }
      return await withControlClient(context, async (client) => {
        phase = 'request';
        return await readCodexSessionCatalog(request, {
          client: { request: (method, params) => client.request(method, params, { signal: context.signal }) },
          cwd: context.session.cwd,
        });
      });
    } catch (error) {
      const { errorClass, errorCode, httpStatus } = readUnexpectedActionErrorDiagnosticV1(error);
      const details = { phase, errorClass, errorCode, httpStatus };
      context.services.logger.warn('codex_catalog_read_failed', details);
      return { status: 'unavailable', retryable: true,
        diagnostic: { ...diagnostic(`codex_catalog_${phase}_failed`), details } };
    }
  },
});

export function createCodexUsageLimitRecoveryControl(
  readSnapshot: (
    context: AgentSessionControlContext,
    options?: Readonly<{ includeResetCreditInventory?: boolean }>,
  ) => Promise<unknown> = async (context) =>
    await withControlClient(context, async (client) => (
      await readCodexRuntimeRateLimitsSnapshot({
        request: (method, params) => client.request(method, params, { signal: context.signal }),
      })
    ).rawSnapshot),
  usesConnectedAccount: () => boolean = () => false,
): AgentSessionUsageLimitRecoveryControl {
  function connectedAccountRefusal(): AgentSessionUsageLimitRecoveryResult {
    return { status: 'unsupported', diagnostic: diagnostic('codex_reset_credit_connected_account') };
  }
  function signInRefusal(): AgentSessionUsageLimitRecoveryResult {
    return { status: 'rejected', retryable: false, diagnostic: diagnostic('codex_reset_credit_sign_in_required') };
  }
  /** The limit can settle without this request spending: it had already reset, or the provider knew its key. */
  function withoutSpend(result: AgentSessionUsageLimitRecoveryResult): AgentSessionUsageLimitRecoveryResult {
    return { ...result, diagnostic: { code: 'codex_reset_credit_not_used', severity: 'info',
      message: "This request didn't use a reset credit." } };
  }
  function probeUnavailable(): AgentSessionUsageLimitRecoveryResult {
    return { status: 'unavailable', retryable: true, diagnostic: diagnostic('codex_usage_limit_probe_failed') };
  }

  return {
    async execute(request, context) {
      const consuming = request.kind === 'consumeResetCredit';
      let spent = true;
      if (consuming) {
        if (context.session.connectedAccounts.length > 0 || usesConnectedAccount()) return connectedAccountRefusal();
        const { session, services, signal } = context;
        if (session.activity === 'inactive' && !supportsCodexNativeResetCreditRuntime(session.runtimeDescriptorV1)) {
          return { status: 'unsupported', diagnostic: diagnostic('codex_reset_credit_unsupported') };
        }
        if (readCodexApiKey(session.launchEnvironment?.values ?? {})) {
          return { status: 'unsupported', diagnostic: diagnostic('codex_reset_credit_native_login_required') };
        }
        let limit: ReturnType<typeof readCodexUsageLimitRecoveryEvidence>;
        try {
          limit = readCodexUsageLimitRecoveryEvidence(
            await readSnapshot(context, { includeResetCreditInventory: false }), Date.now(),
          );
        } catch {
          return probeUnavailable();
        }
        if (!limit || limit.exhaustedWindowsExpired) return probeUnavailable();
        if (limit.result.status === 'ready') return withoutSpend(limit.result);
        if (limit.resetAtMs === null) {
          return { status: 'unavailable', retryable: true,
            diagnostic: diagnostic(CODEX_RESET_CREDIT_WINDOW_UNAVAILABLE.code, CODEX_RESET_CREDIT_WINDOW_UNAVAILABLE.message) };
        }

        // The live probe above lets Codex refresh its native login before we open it.
        const { accessToken, accountId } = await readCodexAuthTokensFromNativeHome(session.nativeHome, { nativeLoginOnly: true });
        if (!accessToken || !accountId) {
          return { status: 'unsupported', diagnostic: diagnostic('codex_reset_credit_native_login_required') };
        }
        const client = { accessToken, accountId, runtimeFetch: services.http, signal };
        let inventory: ReturnType<typeof mapCodexRateLimitResetCredits>;
        try {
          inventory = mapCodexRateLimitResetCredits({ rawResetCredits: await fetchCodexRateLimitResetCredits(client) });
        } catch (error) {
          const { httpStatus } = readUnexpectedActionErrorDiagnosticV1(error);
          if (httpStatus === 401 || httpStatus === 403) return signInRefusal();
          return { status: 'unavailable', retryable: true, diagnostic: diagnostic('codex_reset_credit_inventory_unavailable') };
        }
        if (!inventory) {
          return { status: 'unavailable', retryable: true, diagnostic: diagnostic('codex_reset_credit_inventory_unavailable') };
        }
        if (inventory.credits.some(credit => credit.status === 'redeeming')) {
          return { status: 'unavailable', retryable: false, diagnostic: diagnostic('outcome_unknown') };
        }
        signal.throwIfAborted();
        try {
          const outcome = await consumeCodexRateLimitResetCredit({
            ...client,
            // Use the provider's account-level selector on every try. Choosing today's
            // first available credit could change the request after a lost reply.
            limitResetAtMs: limit.resetAtMs,
          });
          if (outcome.code === 'no_credit') {
            return { status: 'rejected', retryable: false, diagnostic: diagnostic('codex_reset_credit_no_available_credit') };
          }
          spent = outcome.code === 'reset';
        } catch (error) {
          const { httpStatus } = readUnexpectedActionErrorDiagnosticV1(error);
          if (httpStatus === 401 || httpStatus === 403) return signInRefusal();
          if (httpStatus !== null && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408) {
            return { status: 'rejected', retryable: false, diagnostic: diagnostic('codex_reset_credit_rejected') };
          }
          return { status: 'unavailable', retryable: false, diagnostic: diagnostic('outcome_unknown') };
        }
      }
      try {
        const snapshot = await readSnapshot(context);
        if (consuming) {
          const settled = readCodexUsageLimitRecoveryEvidence(snapshot, Date.now())?.result
            ?? { status: 'waiting' as const, diagnostic: diagnostic('codex_usage_limit_probe_failed') };
          return spent ? settled : withoutSpend(settled);
        }
        return readCodexUsageLimitRecoveryResult(snapshot, Date.now());
      } catch {
        if (consuming) {
          const unread = { status: 'waiting' as const, diagnostic: diagnostic('codex_usage_limit_probe_failed') };
          return spent ? unread : withoutSpend(unread);
        }
        return probeUnavailable();
      }
    },
  };
}

const continuation: AgentSessionContinuationControl = {
  async verify(request, context) {
    const providerSessionId = request.kind === 'resume'
      ? request.providerSessionId
      : request.source.providerSessionId;
    let phase = 'codex.app_server_spawn';
    let initializeCause: ActionFailureCauseV1 | undefined;
    let lookupClient: Awaited<ReturnType<typeof createCodexNativeAppServerClient>> | undefined;
    try {
      await withControlClient(context, async (client) => {
        phase = 'codex.thread_read';
        lookupClient = client;
        await client.request('thread/read', { threadId: providerSessionId, includeTurns: false });
      }, () => {
        phase = 'codex.app_server_initialize';
      }, (cause) => { initializeCause = cause; });
      return { status: 'reachable' };
    } catch (error) {
      const { errorClass, errorCode, httpStatus } = readUnexpectedActionErrorDiagnosticV1(readCodexAppServerPrimaryFailure(error));
      const failureCause = initializeCause ?? { phase, errorClass, errorCode, httpStatus } satisfies ActionFailureCauseV1;
      context.services.logger.warn('codex_continuation_unreachable', {
        ...failureCause,
        ...(lookupClient ? {
          ...lookupClient.launchDetails,
          nativeVersion: lookupClient.launchFeatures.nativeVersion ?? null,
          ...(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(providerSessionId) ? { threadId: providerSessionId } : {}),
        } : {}),
      });
      return {
        status: 'unreachable',
        diagnostic: { ...diagnostic('codex_continuation_unreachable'), details: { failureCause } },
      };
    }
  },
};

export function createCodexNativeSessionControls(
  goalProjection: CodexGoalProjection = createCodexGoalProjection(),
) {
  // The runtime owns its native client, delivered roots and disposal.
  const catalogReaders = new Map<string, CodexSessionCatalogReader>();
  return Object.freeze({
    goals: createCodexGoalControl(goalProjection),
    catalog: createCatalog(sessionId => catalogReaders.get(sessionId)),
    usageLimitRecovery: createCodexUsageLimitRecoveryControl(),
    continuation,
    bindSessionCatalog(sessionId: string, readCatalog: CodexSessionCatalogReader) {
      catalogReaders.set(sessionId, readCatalog);
      return () => {
        if (catalogReaders.get(sessionId) === readCatalog) catalogReaders.delete(sessionId);
      };
    },
  });
}

export type CodexSessionCatalogBinder = ReturnType<typeof createCodexNativeSessionControls>['bindSessionCatalog'];
