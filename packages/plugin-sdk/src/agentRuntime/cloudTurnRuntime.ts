import { classifyHomeDomainHttpMutationFailureV1, readPluginFetchTransportFailure } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import type { AgentSessionRuntimeRetryV1 } from '@happier-dev/protocol/runtime/agentSessionRuntimeRetryV1';
import { canCloudAgentFollowPermissionV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { AGENT_STARTUP_FAILURE_PREVIEWS, CLOUD_MESSAGE_REFUSED, formatCloudMessageRefusalPreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import type { ConnectedAccountRef } from '../connectedAccounts.js';
import type { PluginDiagnosticData } from '../diagnostics.js';
import { parseRetryAfterHeader } from '../cloud/quotaTiming.js';
import { isPluginError, PluginError } from '../errors.js';
import { buildQualifiedPluginContributionKey } from '../identity.js';
import { isRecord } from '../sessions/fileStores/records.js';
import type { AgentSessionInputFilesService, AgentSessionRuntimeContext } from './context.js';
import { readAgentInputImageReferences } from './verifiedInputImages.js';
import { publishAgentSessionInputCustody } from './projections.js';
import { buildAgentProviderLimitDiagnostic, buildAgentResumeStateMissingDiagnostic } from './providerFailureDiagnostic.js';
import type {
  AgentSessionConfigurationResult,
  AgentSessionConfigurationSnapshot,
  AgentSessionConfigurationUpdate,
  AgentSessionOpenRequest,
  AgentSessionRuntime,
  AgentSessionRuntimeEvent,
  AgentSessionSendRequest,
} from './session.js';

type CloudEvent<Event = AgentSessionRuntimeEvent> = Event extends AgentSessionRuntimeEvent
  ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'>
  : never;

const unsupportedCloudPermissionPolicy: PluginDiagnosticData = {
  code: 'cloud_permission_policy_unsupported',
  message: AGENT_STARTUP_FAILURE_PREVIEWS.cloud_permission_policy_unsupported,
  severity: 'error',
};

const unsupportedCloudConfiguration: PluginDiagnosticData = {
  code: 'cloud_configuration_unsupported',
  message: 'This Cloud session uses its original model, mode and options.',
  severity: 'error',
};

function haveSameTools(opened: readonly string[] | undefined, updated: readonly string[] | undefined): boolean {
  return opened === updated || (opened !== undefined && updated !== undefined
    && opened.length === updated.length && opened.every((tool, index) => tool === updated[index]));
}

function haveSameOptionValues(
  opened: AgentSessionConfigurationSnapshot['options'],
  updated: AgentSessionConfigurationUpdate['options'],
): boolean {
  return Object.entries(opened).every(([id, option]) => option.value === (updated[id]?.value ?? null))
    && Object.entries(updated).every(([id, option]) => option.value === (opened[id]?.value ?? null));
}

/** The refusal for a prompt whose connection never opened. The vendor can't have it, so sending it again is safe. */
function readUnsentPrompt(error: unknown): PluginDiagnosticData | undefined {
  return classifyHomeDomainHttpMutationFailureV1({ error, issued: true, aborted: false }) === 'not_dispatched' ? {
    code: 'cloud_agent_unreachable', message: AGENT_STARTUP_FAILURE_PREVIEWS.cloud_agent_unreachable, severity: 'error',
  } : undefined;
}

function readCloudHttpDetails(error: PluginError) {
  const details = isRecord(error.data.details) ? error.data.details : {};
  const cause = isRecord(error.data.failureCause) ? error.data.failureCause : undefined;
  const { status = details.httpStatus ?? cause?.httpStatus, retryAfter } = details;
  return { status, retryAfter };
}

function readPromptHttpRefusal(error: unknown, options?: { paymentRequiredIsUsageLimit: true }): PluginDiagnosticData | undefined {
  if (!isPluginError(error)) return undefined;
  const { status, retryAfter } = readCloudHttpDetails(error);
  if (status === 429) {
    const limit = buildAgentProviderLimitDiagnostic({
      message: 'The Cloud vendor’s request limit was reached.',
      limitCategory: 'rate_limit',
      ...parseRetryAfterHeader(retryAfter, { nowMs: Date.now() }),
    });
    return { ...limit, details: {
      ...(isRecord(limit.details) ? limit.details : {}),
      failureCause: { phase: 'turn_start', failureReason: 'rate_limit', httpStatus: status },
    } };
  }
  if (status !== 422 && (status !== 402 || options?.paymentRequiredIsUsageLimit)) return undefined;
  return {
    code: CLOUD_MESSAGE_REFUSED,
    message: formatCloudMessageRefusalPreview(status),
    severity: 'error',
    details: { failureCause: { phase: 'turn_start', failureReason: 'unknown', httpStatus: status } },
  };
}

/** An existing vendor task can disappear before the next prompt. */
function readMissingTaskForPrompt(error: unknown): PluginDiagnosticData | undefined {
  if (!isPluginError(error) || readCloudHttpDetails(error).status !== 404) return undefined;
  return buildAgentResumeStateMissingDiagnostic({ providerErrorCode: error.code });
}

/** What a failed read says about the turn or retrying the vendor. */
function readCloudVendorFailure(error: unknown, diagnostic: PluginDiagnosticData, taskMayBePending: boolean | undefined) {
  if (!isPluginError(error) || readPluginFetchTransportFailure(error)) return { reason: 'connection_failed' } as const;
  const { status, retryAfter } = readCloudHttpDetails(error);
  if (status === 404 && !taskMayBePending) return { code: 'cloud_task_gone' } as const;
  if (status === 403) return { code: 'cloud_task_not_allowed' } as const;
  if (status === 401 || diagnostic.code === 'provider_endpoint_auth_required') return { reason: 'authentication_required', retryAfterMs: null } as const;
  if (diagnostic.code === 'credential_unavailable' || diagnostic.code === 'cloud_credential_missing'
    || diagnostic.code === 'credential_snapshot_unavailable') {
    // Acquisition stopped locally. Keep following on the normal gap without imposing a vendor pause.
    return { reason: 'authentication_required', retryAfterMs: 0 } as const;
  }
  if (typeof status !== 'number' || (status !== 429 && status < 500)) return undefined;
  const { retryAfterMs } = parseRetryAfterHeader(retryAfter, { nowMs: Date.now() });
  if (status === 429) return { reason: 'rate_limited', retryAfterMs } as const;
  return { reason: 'server_error', ...(retryAfterMs === null ? {} : { retryAfterMs }) } as const;
}

/** A refusal from a different pool member establishes only that member's access. */
function describeCloudTaskAccountMismatch(error: unknown, input: Readonly<{
  account: ConnectedAccountRef | undefined;
  reachedBy: string | null;
  vendor: string;
  task: string;
  answerPending: boolean;
}>): PluginDiagnosticData | undefined {
  if (!input.account || input.account.accountId === input.reachedBy || !isPluginError(error)) return undefined;
  const { status } = readCloudHttpDetails(error);
  if (status !== 403 && status !== 404) return undefined;
  return buildAgentResumeStateMissingDiagnostic({
    providerErrorCode: error.code,
    message: `The pool's current account can't open this ${input.task}, because ${input.vendor} keeps it with the account that started it. `
      + (input.answerPending ? `The answer to your last message is in ${input.vendor}. ` : '')
      + 'Start a new Session to go on.',
  });
}

export function createCloudTurnRuntime(
  request: AgentSessionOpenRequest,
  contextSignal: AbortSignal,
  usageReporting: 'supported' | 'unsupported' = 'unsupported',
  imageInput?: Readonly<{ inputFiles: AgentSessionInputFilesService | undefined }>,
) {
  const configuration = request.configuration;
  const permissionIntent = configuration?.permissionIntent.value;
  if ((configuration?.workspaceWrites !== undefined && configuration?.workspaceWrites !== 'allow') || configuration?.unlistedTools !== undefined
    || (permissionIntent && permissionIntent !== 'default' && permissionIntent !== 'yolo')) {
    throw new PluginError({
      code: unsupportedCloudPermissionPolicy.code,
      message: unsupportedCloudPermissionPolicy.message,
      effectAttempted: false,
      retryable: false,
    });
  }

  const lifetime = new AbortController();
  const listeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
  let sequence = 0;

  function stamp<Event extends CloudEvent>(event: Event) {
    return { ...event, sequence: ++sequence, sessionId: request.sessionId, emittedAtMs: Date.now() };
  }

  function emit(event: CloudEvent) {
    const published = stamp(event);
    for (const listener of listeners) listener(published);
  }

  function signalFor(signal?: AbortSignal) {
    return AbortSignal.any(signal ? [contextSignal, lifetime.signal, signal] : [contextSignal, lifetime.signal]);
  }

  function reject(input: AgentSessionSendRequest, diagnostic: PluginDiagnosticData) {
    publishAgentSessionInputCustody(input, { kind: 'rejected', diagnostic, retryable: false }, emit);
    return { status: 'rejected' as const, diagnostic, retryable: false };
  }

  /** The running Turn and why its last reading didn't get through; a change is told once, not with every reading. */
  let unreached: Readonly<{ turnId: string; reason: AgentSessionRuntimeRetryV1['reason'] }> | null = null;

  /** The accounts refused since a reading last got through. Their pool hears it once, not with every reading. */
  const refusedReadings = new Set<string>();

  /**
   * Tells the pool behind this Session that the vendor refused `account`, so that the next request uses the pool's
   * current one. False when no pool is chosen or it has heard so already. The caller still reports the refusal.
   */
  async function leaveRefusedAccount(
    context: Pick<AgentSessionRuntimeContext, 'services' | 'session'>,
    refused: Readonly<{
      purpose: string;
      account: ConnectedAccountRef;
      refusal: Readonly<{ kind: 'auth_expired' } | { kind: 'usage_limit'; resetAtMs?: number | null; retryAfterMs?: number | null }>;
      whileReading?: true;
    }>,
    signal: AbortSignal,
  ): Promise<boolean> {
    const { account, refusal } = refused;
    const auth = context.session.services.auth;
    if (!auth || (refused.whileReading && refusedReadings.has(account.accountId))) return false;
    try {
      const binding = await context.services.connectedAccounts.getBinding(refused.purpose, { signal, observation: true });
      if (!binding?.group || !binding.credentialRevision) return false;
      const serviceId = buildQualifiedPluginContributionKey(account.service);
      await auth.services.refreshRuntimeAuth({ serviceId, reason: refusal.kind, classification: {
        kind: refusal.kind, serviceId, profileId: account.accountId,
        groupId: binding.group.groupId, groupGeneration: binding.group.generation, expectedCredentialRevision: binding.credentialRevision,
        ...(refusal.kind === 'usage_limit'
          ? { limitCategory: 'usage_limit', quotaScope: 'account', resetsAtMs: refusal.resetAtMs ?? null, retryAfterMs: refusal.retryAfterMs ?? null }
          : { limitCategory: 'auth_invalid', resetsAtMs: null }),
        planType: null, rateLimits: null, source: 'structured_provider_error',
      } }, { signal });
    } catch {
      return false;
    }
    if (refused.whileReading) refusedReadings.add(account.accountId);
    return true;
  }

  function readingAnswered() {
    refusedReadings.clear();
    vendorReached();
  }

  function vendorReached() {
    if (!unreached) return;
    const { turnId } = unreached;
    unreached = null;
    emit({ kind: 'turn-progress', turnId });
  }

  /** Publish the vendor's current read failure and pass its pacing advisory to the follower. */
  function readingFailed(
    error: unknown,
    diagnostic: PluginDiagnosticData,
    active: Readonly<{ turnId: string; agentTurnId?: string; taskMayBePending?: boolean; finish(): void }> | undefined,
    signal: AbortSignal,
  ) {
    const failure = signal.aborted ? undefined : readCloudVendorFailure(error, diagnostic, active?.taskMayBePending);
    if (failure?.code !== undefined) {
      const problem: PluginDiagnosticData = {
        code: failure.code,
        message: AGENT_STARTUP_FAILURE_PREVIEWS[failure.code],
        severity: 'error',
      };
      if (active) {
        const { turnId, agentTurnId } = active;
        unreached = null;
        active.finish();
        emit({ kind: 'turn-failed', turnId, agentTurnId, diagnostic: problem });
      } else {
        vendorReached();
      }
      return { status: 'unavailable' as const, diagnostic: problem };
    }

    const turnId = active?.turnId;
    if (!failure) {
      if (!signal.aborted) vendorReached();
    } else if (turnId !== undefined && (unreached?.turnId !== turnId || unreached.reason !== failure.reason)) {
      unreached = { turnId, reason: failure.reason };
      emit({ kind: 'turn-progress', turnId, retry: { reason: failure.reason } });
    }
    return { status: 'unavailable' as const, diagnostic,
      ...(failure && 'retryAfterMs' in failure ? { retryAfterMs: failure.retryAfterMs } : {}) };
  }

  function readTurnRefusal(input: AgentSessionSendRequest, signal: AbortSignal, invalidInput: PluginDiagnosticData): PluginDiagnosticData | undefined {
    const structured = input.input.structuredInput;
    const images = imageInput && readAgentInputImageReferences(structured);
    const suppliesImages = Boolean(images?.length);
    if (signal.aborted || input.delivery.kind === 'steer' || (structured !== undefined && !suppliesImages)
      || input.input.outputSchema !== undefined || (!suppliesImages && !input.input.text.trim())) {
      return invalidInput;
    }

    const authority = input.causalPermissionAuthority;
    if (authority?.sourceAuthority
      || (authority && !canCloudAgentFollowPermissionV1(authority.admittedPermissionCeiling))
      || (request.machineAllowedPermissionIntents && !request.machineAllowedPermissionIntents.includes('yolo'))) {
      return unsupportedCloudPermissionPolicy;
    }
  }

  function readFixedConfigurationRefusal(update: AgentSessionConfigurationUpdate): PluginDiagnosticData | undefined {
    // Both fixed and configurable Cloud sessions keep the policy they opened with.
    const unchanged = {
      permissionIntent: (update.permissionIntent.value ?? 'default') === (configuration?.permissionIntent.value ?? 'default'),
      workspaceWrites: (update.workspaceWrites ?? 'allow') === (configuration?.workspaceWrites ?? 'allow'),
      allowedTools: haveSameTools(configuration?.allowedTools, update.allowedTools),
      unlistedTools: update.unlistedTools === configuration?.unlistedTools,
      nativeSandbox: update.nativeSandbox === configuration?.nativeSandbox,
      providerBinding: update.providerBinding === undefined,
      mcpToolPolicy: update.mcpToolPolicy === undefined,
    } satisfies Record<Exclude<keyof AgentSessionConfigurationUpdate, 'mode' | 'model' | 'options'>, boolean>;
    return Object.values(unchanged).every(Boolean) ? undefined : unsupportedCloudPermissionPolicy;
  }

  const runtime = {
    nativeGoalControlsSupported: false,
    inFlightSteerSupported: false,
    explicitTurnCancellationSupported: false,
    skillsDelivered: false,
    functionToolsDelivered: false,
    runtimeCapabilities: {
      localControl: null,
      sessionStorage: null,
      tools: null,
      handoff: null,
      executionRun: { supported: false },
      backend: { session: { media: { acceptsImageInput: { supported: typeof imageInput?.inputFiles?.readVerifiedImage === 'function' } } } },
      sessionCapabilities: {
        sessionListing: 'unsupported',
        sessionFork: { conversation: 'unsupported', fromMessage: 'unsupported' },
        sessionRollback: { conversation: 'unsupported' },
        compaction: null,
        usageReporting,
      },
    },
    async updateConfiguration(update: AgentSessionConfigurationUpdate): Promise<AgentSessionConfigurationResult> {
      if (!configuration) return { status: 'unsupported', diagnostic: unsupportedCloudConfiguration };
      const refusal = readFixedConfigurationRefusal(update);
      if (refusal) return { status: 'unsupported', diagnostic: refusal };

      if (update.mode.value !== configuration.mode.value
        || update.model.value !== configuration.model.value
        || (update.model.selectionSource ?? 'inherited') !== (configuration.model.selectionSource ?? 'inherited')
        || !haveSameOptionValues(configuration.options, update.options)) {
        return { status: 'unsupported', diagnostic: unsupportedCloudConfiguration };
      }
      return { status: 'applied', changed: [] };
    },
    watch(listener) {
      listeners.add(listener);
      return { dispose() { listeners.delete(listener); } };
    },
    dispose() {
      lifetime.abort();
      listeners.clear();
    },
  } satisfies Pick<AgentSessionRuntime, 'nativeGoalControlsSupported' | 'inFlightSteerSupported' | 'skillsDelivered'
    | 'functionToolsDelivered' | 'explicitTurnCancellationSupported' | 'runtimeCapabilities' | 'updateConfiguration' | 'watch' | 'dispose'>;

  return { runtime, stamp, emit, signalFor, reject, leaveRefusedAccount, readingAnswered, readingFailed, describeCloudTaskAccountMismatch, readMissingTaskForPrompt, readTurnRefusal, readUnsentPrompt, readPromptHttpRefusal, readFixedConfigurationRefusal };
}
