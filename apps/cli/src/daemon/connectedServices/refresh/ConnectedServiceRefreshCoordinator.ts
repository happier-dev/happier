import { connectedServiceUsageRequiresOrganizationId } from '@happier-dev/protocol';
import {
  ConnectedServiceCredentialRevisionV1Schema,
  type AccountSettings,
  type ConnectedServiceCredentialRecordV1,
  type ConnectedServiceCredentialRevisionV1,
  type ConnectedServiceExecutionAuthorityV1,
  type ConnectedServiceId,
} from '@happier-dev/protocol';
import { isDeepStrictEqual } from 'node:util';

import type { ApiClient } from '@/api/api';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import type { CatalogAgentId } from '@/backends/types';
import type { Credentials } from '@/persistence';
import { logger } from '@/ui/logger';
import {
  type CodexChatGptAuthTokensRefreshResponse,
  type CodexChatGptAuthTokensRefreshSelection,
} from '@/backends/codex/connectedServices/codexChatGptAuthTokensRefreshBridgeContract';
import { createCodexChatGptBridgeRefreshHooks } from '@/backends/codex/connectedServices/createCodexChatGptBridgeRefreshHooks';
import {
  type ClaudeSubscriptionAuthTokensRefreshResponse,
  type ClaudeSubscriptionAuthTokensRefreshSelection,
} from '@/backends/claude/connectedServices/claudeSubscriptionAuthTokensRefreshBridgeContract';
import { createClaudeSubscriptionBridgeRefreshHooks } from '@/backends/claude/connectedServices/createClaudeSubscriptionBridgeRefreshHooks';
import type {
  ConnectedServiceBridgeRefreshCapabilities,
  ConnectedServiceBridgeRefreshProfileHooks,
} from './bridgeRefreshHooks';
import { computeConnectedServiceAccessTokenFingerprint } from './credentialFreshness/tokenFingerprint';
import {
  readConnectedServiceProfileHealths,
  resolveConnectedServiceCredentialsWithRevisions,
  type ConnectedServiceProfileHealth,
} from '@/cloud/connectedServices/resolveConnectedServiceCredentials';
import { materializeConnectedServicesForSpawn } from '../materialize/materializeConnectedServicesForSpawn';
import { runOutsideActiveSessionAuthSwitchLocks } from '../runtimeAuth/connectedServiceSessionAuthSwitchCore';
import { sanitizeConnectedServiceDiagnosticString } from '../diagnostics/sanitizeConnectedServiceDiagnosticString';
import { createConnectedServiceGroupMutationCurrentnessValidator } from '../credentials/createConnectedServiceGroupMutationCurrentnessValidator';
import { collectBlockingConnectedServicesMaterializationDiagnostics } from '../materialize/providerMaterializerTypes';
import { buildRefreshAbortSignal, refreshConnectedAccountOauthTokens } from './serviceRefreshers';
import {
  getConnectedAccountDescriptor,
  readConnectedServiceCredentialOrganizationId,
} from '../descriptors/connectedAccountDescriptors';
import { ConnectedServiceOauthRefreshError } from './serviceRefreshers';
import { resolveForcedRefreshFreshnessDecision } from './credentialFreshness/adoptFreshFirst';
import { resolveConnectedServiceCredentialLifecycleDescriptor } from '@/backends/catalog';
import type {
  ConnectedServiceCredentialLifecycleDescriptor,
  ConnectedServiceRefreshReason,
} from '@/daemon/connectedServices/credentials/lifecycleTypes';
import { readConnectedServiceMaterializationIdentityV1 } from '../materialize/createConnectedServiceMaterializationIdentity';
import {
  ConnectedServiceRuntimeRegistry,
} from '../runtimeRegistry/registry';
import {
  ConnectedServiceBridgeSelectionAuthorizationError,
  resolveCurrentBridgeSelectionForTarget,
} from './bridgeAuthorization';
import type { ConnectedServiceChildSelection } from '../connectedServiceChildEnvironment';
import {
  buildMaterializationFailureRefreshResult,
  buildMissingRuntimeAuthTargetRefreshResult,
  buildRefreshDiagnostic,
  classifyConnectedServiceMaterializationDiagnosticForCredentialRefresh,
  isReauthRequiredFailure,
  persistCredentialHealthForMaterializationFailure,
  persistCredentialHealthForRefreshResult,
} from './refreshDiagnostics';
import {
  canReprobeCredentialHealth,
  credentialHealthReprobeDelayMs,
  isReconnectRequiredProfileStatus,
  readCredentialHealthStatusForRefresh,
  shouldBlockRefreshForCredentialHealth,
  type CredentialHealthReprobeState,
} from './credentialHealthReprobe';
import {
  buildUpdatedOauthRecord,
  isChangedUsableOauthCredentialRevision,
} from './oauthCredentialRecords';
import {
  persistRefreshedCredential,
  readCredentialForRefresh,
} from './credentialStore';
import {
  clearRegisteredGroupMemberRuntimeStateWithPositiveEvidence,
} from './memberRuntimeStateEvidence';
import type {
  ConnectedServiceProjectedAccountPoolOauthProfile,
  ConnectedServiceProjectedCredential,
  ConnectedServiceProjectedCredentialBoundary,
} from '../accountGroups/generation/connectedServiceProjectionSnapshot';
import {
  buildResolvedSelectionsForTarget,
  canonicalizeTargetSelectionsForRematerialization,
  type CanonicalGroupStateForRematerialization,
  resolveSpawnTargetMaterializationIdentity,
} from './rematerialization';
import type {
  BoundProfile,
  ConnectedServiceCredentialHealthNotificationStatus,
  ConnectedServiceCredentialHealthNotificationTarget,
  ConnectedServiceCredentialRefreshDiagnostic,
  ConnectedServiceCredentialRefreshResult,
  RefusedRuntimeCredential,
  ConnectedServiceCredentialRefreshStatus,
  ConnectedServiceRuntimeAuthCredentialRefreshResult,
  ConnectedServiceCredentialSource,
  ConnectedServiceQuotaCredentialRefreshOutcome,
  RematerializedTargetsResult,
  RematerializedTargetFailure,
  SpawnTarget,
} from './refreshTypes';

export type {
  ConnectedServiceCredentialHealthNotificationStatus,
  ConnectedServiceCredentialHealthNotificationTarget,
  ConnectedServiceCredentialRefreshDiagnostic,
  ConnectedServiceCredentialRefreshResult,
  ConnectedServiceRuntimeAuthCredentialRefreshResult,
  ConnectedServiceCredentialRefreshStatus,
} from './refreshTypes';
export {
  CONNECTED_SERVICE_BRIDGE_SELECTION_NOT_AUTHORIZED,
  ConnectedServiceBridgeSelectionAuthorizationError,
  isConnectedServiceBridgeSelectionAuthorizationError,
} from './bridgeAuthorization';
export type {
  ConnectedServiceMaterializationCredentialRefreshClassification,
} from './refreshDiagnostics';
export {
  classifyConnectedServiceMaterializationDiagnosticForCredentialRefresh,
} from './refreshDiagnostics';

function bindingKey(binding: BoundProfile): string {
  return `${binding.serviceId}/${binding.profileId}`;
}

export type ConnectedServiceAuthUpdatedApplicationResult = Readonly<{
  /** Runtime identities whose exact refreshed credential was accepted by the live application owner. */
  appliedRuntimeIdentityKeys: ReadonlySet<string>;
  applicationFailure?: Readonly<{ cause: unknown }>;
}>;

export type ConnectedServiceExternalCredentialUpdate = Readonly<{
  serviceId: ConnectedServiceId;
  profileId: string;
  credentialBoundary: ConnectedServiceProjectedCredentialBoundary;
  executionAuthority: ConnectedServiceExecutionAuthorityV1;
  signal?: AbortSignal;
  isCurrent?: () => boolean;
}>;

/**
 * A forced caller may adopt an already-in-flight refresh only when that refresh actually
 * exercised (or attempted) a rotation. A `not_needed` early-return performed no rotation, so a
 * forced caller must still run its own refresh; every other outcome is either a real rotation or a
 * terminal condition that a duplicate concurrent refresh would not improve.
 */
function inFlightResultSatisfiesCaller(
  result: ConnectedServiceCredentialRefreshResult,
  caller: Readonly<{ force: boolean; ensureProviderContext?: boolean }>,
  providerContextAttempted: boolean,
): boolean {
  if (caller.ensureProviderContext && !providerContextAttempted
    && (result.status === 'not_needed' || result.status === 'refreshed')
    && result.credential && !readConnectedServiceCredentialOrganizationId(result.credential)) return false;
  // An adoption renewed nothing and answers only the runtime that was refused an older credential.
  if (result.adoptedCurrent) return false;
  if (!caller.force) return true;
  return result.status !== 'not_needed';
}

async function defaultSleepMs(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    const timeout = setTimeout(resolve, Math.max(0, Math.trunc(ms)));
    (timeout as unknown as { unref?: () => void }).unref?.();
  });
}

function resolveRuntimeAuthRematerializationFailures(input: Readonly<{
  result: RematerializedTargetsResult;
  sessionId: string | null;
}>): ReadonlyArray<RematerializedTargetFailure> {
  if (input.sessionId) {
    const sessionFailures = input.result.failedTargets.filter((failure) => failure.target.sessionId === input.sessionId);
    if (sessionFailures.length > 0) return sessionFailures;
    const sessionWasAffected = input.result.affectedTargets.some((target) => target.sessionId === input.sessionId);
    return sessionWasAffected ? [] : input.result.failedTargets;
  }
  if (input.result.affectedTargets.length === 0) return [];
  if (input.result.rematerializedTargets.length > 0) return [];
  return input.result.failedTargets;
}

function wasRuntimeAuthSessionRematerialized(input: Readonly<{
  result: RematerializedTargetsResult;
  sessionId: string | null;
}>): boolean {
  if (!input.sessionId) return true;
  return input.result.rematerializedTargets.some((target) => target.sessionId === input.sessionId);
}

function didRuntimeAuthSessionAdoptAnotherGroupMember(input: Readonly<{
  result: RematerializedTargetsResult;
  sessionId: string | null;
  binding: BoundProfile;
}>): boolean {
  if (!input.sessionId) return false;
  const target = input.result.rematerializedTargets.find((candidate) => candidate.sessionId === input.sessionId);
  if (!target) return false;
  const selection = target.selectionsByServiceId.get(input.binding.serviceId);
  return selection?.kind === 'group'
    && selection.activeProfileId !== input.binding.profileId;
}

export class ConnectedServiceCredentialRefreshError extends Error {
  readonly diagnostic: ConnectedServiceCredentialRefreshDiagnostic;

  constructor(diagnostic: ConnectedServiceCredentialRefreshDiagnostic) {
    super(`Connected service credential refresh failed: ${diagnostic.serviceId}/${diagnostic.profileId} ${diagnostic.category ?? 'unknown'}`);
    this.name = 'ConnectedServiceCredentialRefreshError';
    this.diagnostic = diagnostic;
  }
}

/**
 * `onAuthUpdated` applies credentials to Happier sessions. An execution run carries its host
 * session's id and pid, so addressing it there would apply the run's credential to the host session
 * (possibly another agent). Runs keep their rematerialized roots and their own registry revisions.
 */
function listSessionAuthUpdatedTargets(targets: ReadonlyArray<SpawnTarget>): ReadonlyArray<SpawnTarget> {
  return targets.filter((target) => target.runtimeTargetKind === 'session');
}

type OauthCredentialRecord = Extract<ConnectedServiceCredentialRecordV1, { kind: 'oauth' }>;

function isUsableUntil(expiresAt: number | null | undefined, now: number): boolean {
  return typeof expiresAt !== 'number' || expiresAt > now;
}

function isRefusedCredential(
  source: ConnectedServiceCredentialSource,
  record: OauthCredentialRecord,
  refused: RefusedRuntimeCredential | undefined,
): boolean {
  if (!refused) return false;
  const decision = resolveForcedRefreshFreshnessDecision({
    force: true,
    currentAccessToken: record.oauth.accessToken,
    currentTokenAdoptable: true,
    failingAccessTokenFingerprint: refused.accessTokenFingerprint,
    currentCredentialRevision: source.credentialRevision,
    failingCredentialRevision: refused.credentialRevision,
  });
  return decision.kind === 'rotate' && decision.reason === 'store_token_failed';
}

const ROTATION_DELIVERY_RETRY_BASE_MS = 5_000;
const ROTATION_DELIVERY_RETRY_MAX_MS = 60_000;
const ROTATION_DELIVERY_SLOW_AFTER_MS = 60 * 60_000;
const ROTATION_DELIVERY_SLOW_RETRY_MS = 10 * 60_000;

export class ConnectedServiceRefreshCoordinator {
  private readonly runtimeRegistry: ConnectedServiceRuntimeRegistry;
  private readonly inFlightRefreshes = new Map<string, Readonly<{
    credentialReady: Promise<ConnectedServiceCredentialRefreshResult>;
    completion: Promise<ConnectedServiceCredentialRefreshResult>;
    ensureProviderContext: boolean;
  }>>();
  /**
   * Services whose stale home a scheduled check is handing out; the check doesn't wait for it.
   * One at a time per service: its accounts can share a home that the running one already repairs.
   */
  private readonly scheduledHandOuts = new Set<ConnectedServiceId>();
  private readonly inFlightRefreshRematerializations = new Map<string, Promise<RematerializedTargetsResult>>();
  private readonly inFlightRefreshAuthUpdatedNotifications = new Map<string, Promise<void>>();
  /** Distribution evidence belongs to the completed refresh that produced it. */
  private readonly distributionByRefreshResult = new WeakMap<
    ConnectedServiceCredentialRefreshResult,
    RematerializedTargetsResult
  >();
  private readonly canonicalGroupStateCache = new Map<string, Readonly<{
    atMs: number;
    group: CanonicalGroupStateForRematerialization;
  }>>();
  private readonly credentialHealthReprobeState = new Map<string, CredentialHealthReprobeState & Readonly<{
    pendingHealth?: Readonly<{ result: ConnectedServiceCredentialRefreshResult; attemptedAt: number }>;
  }>>();
  private readonly verifiedScheduledExpiryByKey = new Map<string, Readonly<{
    expiresAt: number;
    credentialRevision: string | null;
  }>>();
  private readonly scheduledRetryBackoffByKey = new Map<string, Readonly<{
    credentialRevision: string | null;
    failureCount: number;
    nextRetryAt: number;
  }>>();
  /**
   * Rotated credentials the server has not confirmed yet. The provider revokes the old refresh token
   * as soon as it issues a new one, so dropping one of these forces the user to sign in again. Kept
   * in memory only: a daemon that exits before delivery still loses it.
   */
  private readonly undeliveredRotations = new Map<string, {
    readonly binding: BoundProfile;
    /** Every token spent on the way to `updated`. A delayed earlier save can still store any of them. */
    readonly spentRefreshTokens: ReadonlySet<string>;
    readonly updated: OauthCredentialRecord;
    /** Start of the outage. Renewing the retained login does not restart it. */
    readonly undeliveredSinceMs: number;
    attempts: number;
    nextRetryAt: number;
  }>();
  private readonly committedQuotaCredentialByResult = new WeakMap<ConnectedServiceCredentialRefreshResult, Readonly<{
    credential: ConnectedServiceCredentialRecordV1;
    credentialRevision: string;
  }>>();
  private readonly rejectedDistributionQuotaCredentialByError = new WeakMap<object, Readonly<{
    credential: ConnectedServiceCredentialRecordV1;
    credentialRevision: string;
  }>>();
  private readonly rejectedDistributionQuotaCredentialByKey = new Map<string, Readonly<{
    credential: ConnectedServiceCredentialRecordV1;
    credentialRevision: string;
    error: unknown;
  }>>();

  constructor(private readonly params: Readonly<{
    api: ApiClient;
    credentials: Credentials;
    machineIdProvider: () => string;
    ownerIdProvider?: () => string | null | undefined;
    activeServerDir: string;
    baseDir: string;
    refreshWindowMs: number;
    refreshLeaseMs: number;
    leaseContentionWaitMaxMs?: number;
    sleepMs?: (ms: number) => Promise<void>;
    now: () => number;
    resolveProjectedCredentialHealth?: (serviceId: ConnectedServiceId, profileId: string) => ConnectedServiceProfileHealth;
    projectedPoolProfilesProvider?: () => ReadonlyArray<ConnectedServiceProjectedAccountPoolOauthProfile>;
    accountSettingsProvider?: () => AccountSettings | Readonly<Record<string, unknown>> | null | undefined;
    processEnv?: NodeJS.ProcessEnv;
    onAuthUpdated?: (event: Readonly<{
      signal?: AbortSignal;
      binding: BoundProfile;
      affectedTargets: ReadonlyArray<SpawnTarget>;
      credentialRevision?: ConnectedServiceCredentialRevisionV1 | null;
      mutation?: 'replaced' | 'deleted';
      trigger: 'refresh_triggered_restart' | 'reconnect_propagation';
    }>) => void | ConnectedServiceAuthUpdatedApplicationResult
      | Promise<void | ConnectedServiceAuthUpdatedApplicationResult>;
    onCredentialHealthNotification?: (event: Readonly<{
      diagnostic: ConnectedServiceCredentialRefreshDiagnostic;
      healthStatus: ConnectedServiceCredentialHealthNotificationStatus;
      affectedTargets: ReadonlyArray<ConnectedServiceCredentialHealthNotificationTarget>;
    }>) => void | Promise<void>;
    logRefreshDiagnostic?: (diagnostic: ConnectedServiceCredentialRefreshDiagnostic) => void;
    runtimeRegistry?: ConnectedServiceRuntimeRegistry;
    /**
     * Resolves a provider's credential lifecycle descriptor (RR-9). The coordinator consumes the
     * descriptor's `materializedHomeMaintenance` hook rather than importing provider-specific
     * freshness logic. Defaults to the canonical catalog resolver.
     */
    resolveLifecycleDescriptor?: (
      agentId: CatalogAgentId,
    ) => Promise<ConnectedServiceCredentialLifecycleDescriptor>;
  }>) {
    this.runtimeRegistry = params.runtimeRegistry ?? new ConnectedServiceRuntimeRegistry();
  }

  registerSpawnTarget(params: Readonly<{
    pid: number;
    agentId: CatalogAgentId;
    sessionId?: string | null;
    brokerSelectionIdentity?: string | null;
    materializationKey: string;
    /** Tracked session materialization identity; keeps rematerialization on the live `csm_*` root. */
    connectedServiceMaterializationIdentityV1?: unknown;
    /** Tracked session working directory; keeps workspace-trust projection on the session cwd. */
    sessionDirectory?: string | null;
    connectedServicesBindingsRaw: unknown;
    connectedServiceSelectionsEnv?: Pick<NodeJS.ProcessEnv, string>;
  }>): void {
    this.runtimeRegistry.registerTarget({
      pid: params.pid,
      agentId: params.agentId,
      sessionId: typeof params.sessionId === 'string' && params.sessionId.trim().length > 0
        ? params.sessionId.trim()
        : null,
      ...(typeof params.brokerSelectionIdentity === 'string' && params.brokerSelectionIdentity.trim().length > 0
        ? { brokerSelectionIdentity: params.brokerSelectionIdentity.trim() }
        : {}),
      materializationKey: params.materializationKey,
      connectedServiceMaterializationIdentityV1: readConnectedServiceMaterializationIdentityV1(
        params.connectedServiceMaterializationIdentityV1,
      ),
      sessionDirectory: typeof params.sessionDirectory === 'string' && params.sessionDirectory.trim().length > 0
        ? params.sessionDirectory.trim()
        : null,
      connectedServicesBindingsRaw: params.connectedServicesBindingsRaw,
      ...(params.connectedServiceSelectionsEnv ? { connectedServiceSelectionsEnv: params.connectedServiceSelectionsEnv } : {}),
    });
  }

  unregisterPid(pid: number): void {
    this.runtimeRegistry.unregisterPid(pid);
  }

  transferPid(fromPid: number, toPid: number): void {
    this.runtimeRegistry.transferPid(fromPid, toPid);
  }

  async tickOnce(): Promise<void> {
    const now = this.params.now();
    const unique = new Map<string, BoundProfile>();
    const errors: unknown[] = [];

    for (const target of this.runtimeRegistry.listRefreshTargets()) {
      for (const binding of target.bindings) {
        unique.set(bindingKey(binding), binding);
      }
    }

    for (const profile of this.params.projectedPoolProfilesProvider?.() ?? []) {
      const binding: BoundProfile = { serviceId: profile.serviceId, profileId: profile.profileId };
      const key = bindingKey(binding);
      if (unique.has(key)) continue;
      const projectedRevision = profile.credentialRevision ?? null;
      let reprobe = this.credentialHealthReprobeState.get(key);
      if (reprobe) {
        if (projectedRevision !== null && reprobe.credentialRevision !== projectedRevision) {
          this.resetCredentialHealthReprobe(binding);
          this.scheduledRetryBackoffByKey.delete(key);
          this.verifiedScheduledExpiryByKey.delete(key);
          reprobe = undefined;
        } else if (reprobe.pendingHealth) {
          // Retry a pending health settlement for the same revision even if projected health
          // already flipped to needs_reauth or expiry is no longer near-term.
          if (now >= reprobe.nextProbeAt) {
            unique.set(key, binding);
          }
          continue;
        }
      }
      if (isReconnectRequiredProfileStatus(profile.status)) continue;
      if (reprobe && now < reprobe.nextProbeAt) continue;
      const verifiedExpiry = this.verifiedScheduledExpiryByKey.get(key);
      if (verifiedExpiry && projectedRevision !== null && verifiedExpiry.credentialRevision !== projectedRevision) {
        this.verifiedScheduledExpiryByKey.delete(key);
        this.scheduledRetryBackoffByKey.delete(key);
      }
      const retryBackoff = this.scheduledRetryBackoffByKey.get(key);
      if (retryBackoff) {
        if (projectedRevision !== null && retryBackoff.credentialRevision !== projectedRevision) {
          this.scheduledRetryBackoffByKey.delete(key);
        } else if (now < retryBackoff.nextRetryAt) {
          continue;
        }
      }
      const effectiveExpiresAt = this.verifiedScheduledExpiryByKey.get(key)?.expiresAt ?? profile.expiresAt;
      if (typeof effectiveExpiresAt !== 'number' || !Number.isFinite(effectiveExpiresAt)) continue;
      if (effectiveExpiresAt - now > this.params.refreshWindowMs) continue;
      unique.set(key, binding);
    }

    // Delivery still matters if the profile has no running session and no pool membership.
    for (const [key, retained] of this.undeliveredRotations) unique.set(key, retained.binding);

    for (const [key, binding] of unique) {
      // Joining a running renewal would hold back the checks of every other account.
      if (this.inFlightRefreshes.has(key)) continue;
      const retained = this.undeliveredRotations.get(key);
      if (retained && now < retained.nextRetryAt) continue;
      try {
        await this.maybeRefreshBinding(binding, now);
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length > 0) {
      throw new AggregateError(errors, 'Connected services refresh tick failed');
    }
  }

  async refreshOpenAiCodexChatGptTokensForBridge(input: Readonly<{
    sessionId?: string | null;
    /** Broker selection identity for shared-server providers (R3-6). Wire `selection` is IGNORED. */
    brokerSelectionIdentity?: string | null;
    selection?: CodexChatGptAuthTokensRefreshSelection;
    chatgptPlanType: string | null;
    forceRefresh?: boolean;
    failingAccessTokenFingerprint?: string | null;
  }>): Promise<CodexChatGptAuthTokensRefreshResponse> {
    return await this.refreshServiceTokensForBridge({
      serviceId: 'openai-codex',
      sessionId: input.sessionId,
      brokerSelectionIdentity: input.brokerSelectionIdentity,
      forceRefresh: input.forceRefresh,
      failingAccessTokenFingerprint: input.failingAccessTokenFingerprint,
      hooks: createCodexChatGptBridgeRefreshHooks({
        chatgptPlanType: input.chatgptPlanType,
        capabilities: this.bridgeRefreshCapabilities(),
      }),
    });
  }

  /**
   * Daemon-side handler for the OpenCode Claude broker bridge: deliver a fresh Anthropic ACCESS
   * token (never the refresh token). Reuses the canonical per-binding refresh (single-flight,
   * rotation-aware, persists the rotated refresh token) for subscription OAuth; setup-tokens are
   * long-lived access tokens and are returned as-is (nothing to refresh).
   */
  async refreshClaudeSubscriptionTokensForBridge(input: Readonly<{
    sessionId?: string | null;
    /**
     * Broker selection identity for shared-server providers (R3-6). Retained
     * `selection` on the wire is IGNORED for identity — the daemon re-resolves the current binding.
     */
    brokerSelectionIdentity?: string | null;
    selection?: ClaudeSubscriptionAuthTokensRefreshSelection;
    forceRefresh?: boolean;
    failingAccessTokenFingerprint?: string | null;
  }>): Promise<ClaudeSubscriptionAuthTokensRefreshResponse> {
    return await this.refreshServiceTokensForBridge({
      serviceId: 'claude-subscription',
      sessionId: input.sessionId,
      brokerSelectionIdentity: input.brokerSelectionIdentity,
      forceRefresh: input.forceRefresh,
      failingAccessTokenFingerprint: input.failingAccessTokenFingerprint,
      hooks: createClaudeSubscriptionBridgeRefreshHooks({
        capabilities: this.bridgeRefreshCapabilities(),
      }),
    });
  }

  /**
   * CS-FIX-1: the ONE generic access-token bridge-refresh skeleton. It owns the SHARED orchestration
   * every provider bridge needs — the single authz choke point (R3-3/R3-6), the F6
   * adopt-current-if-valid freshness decision, the positive-evidence runtime-state clear, forced
   * distribution, and the single `refreshOauthBinding` rotation owner — and delegates ONLY the
   * provider-specific steps (profile resolution, current-token probe incl. setup-token short-circuit,
   * refreshed-response shaping incl. any post-rotation materialization) to the provider's bridge hook.
   * A new provider adds a hook module and a thin typed adapter above; the skeleton never changes.
   */
  private async refreshServiceTokensForBridge<TResponse>(input: Readonly<{
    serviceId: ConnectedServiceId;
    sessionId?: string | null;
    brokerSelectionIdentity?: string | null;
    forceRefresh?: boolean;
    failingAccessTokenFingerprint?: string | null;
    hooks: ConnectedServiceBridgeRefreshProfileHooks<TResponse>;
  }>): Promise<TResponse> {
    const selection = this.resolveAuthorizedBridgeSelectionForBridge({
      sessionId: input.sessionId,
      brokerSelectionIdentity: input.brokerSelectionIdentity,
      serviceId: input.serviceId,
    });
    const profileId = input.hooks.resolveProfileId(selection);
    const binding = { serviceId: input.serviceId, profileId };

    const probe = await input.hooks.probeCurrentToken(binding);
    if (probe.kind === 'non_refreshable') {
      this.logBridgeCurrentTokenAdoptionDiagnostic({
        serviceId: input.serviceId,
        profileId,
        reason: 'setup_token',
        accessToken: probe.accessToken,
      });
      return probe.response;
    }
    // F6: return the CURRENT access token if still valid + not forced (avoid rotating on every cold
    // broker cache-miss). The broker forces a rotation ONLY on its 401-retry path.
    if (probe.kind === 'adoptable') {
      const credentialHealthAllowsAdoption = !isReconnectRequiredProfileStatus(
        await readCredentialHealthStatusForRefresh({
          api: this.params.api,
          binding,
        }),
      );
      const forceDecision = resolveForcedRefreshFreshnessDecision({
        force: input.forceRefresh === true,
        currentAccessToken: probe.accessToken,
        currentTokenAdoptable: true,
        failingAccessTokenFingerprint: input.failingAccessTokenFingerprint,
      });
      if (
        (input.forceRefresh === true && forceDecision.kind === 'adopt_current')
        || (credentialHealthAllowsAdoption && input.forceRefresh !== true)
      ) {
        if (input.forceRefresh === true) {
          await this.distributeRefreshedBinding(binding);
        }
        this.logBridgeCurrentTokenAdoptionDiagnostic({
          serviceId: input.serviceId,
          profileId,
          reason: input.forceRefresh === true ? 'adopted_current' : 'not_needed',
          accessToken: probe.accessToken,
        });
        return probe.buildResponse(selection);
      }
    }

    const updated = await this.refreshOauthBinding(
      binding,
      this.params.now(),
      { force: true, reason: 'provider_auth_bridge' },
    );
    if (updated.status !== 'refreshed' || updated.credential?.kind !== 'oauth') {
      throw new ConnectedServiceCredentialRefreshError(updated.diagnostic);
    }
    if (!updated.credentialRevision) {
      throw new ConnectedServiceCredentialRefreshError(updated.diagnostic);
    }
    return await input.hooks.finalizeRefreshedResponse({
      binding,
      selection,
      credential: updated.credential,
      credentialRevision: updated.credentialRevision,
    });
  }

  /**
   * Coordinator-owned runtime capabilities exposed to provider bridge hooks (CS-FIX-1). Provider
   * hooks reach daemon internals ONLY through this context, so they never re-implement the shared
   * skeleton and the coordinator stays the single owner of credential reads, freshness, and
   * rematerialization.
   */
  private bridgeRefreshCapabilities(): ConnectedServiceBridgeRefreshCapabilities {
    return {
      now: () => this.params.now(),
      readCredentialSource: (binding) => readCredentialForRefresh({
        api: this.params.api,
        credentials: this.params.credentials,
        binding,
      }),
      isOauthSourceStillValid: (source) => this.isOauthSourceStillValidForBridge(source),
      resolveSourceExpiresAt: (source) => this.resolveExpiresAtForSource(source),
      rematerializeTargets: async (binding) => {
        const targets = await this.rematerializeTargetsForBinding(binding);
        // Initial bridge authorization is anchored to a live target. If none remains writable,
        // a cutover or release has removed authority to return this captured credential as current.
        if (targets.length === 0) throw new ConnectedServiceBridgeSelectionAuthorizationError();
        return targets;
      },
    };
  }

  /** Resolve the authoritative expiry for a credential source (sealed metadata wins over the record). */
  private resolveExpiresAtForSource(source: ConnectedServiceCredentialSource): number | null {
    if (source.mode === 'plain') return source.record.expiresAt ?? null;
    return source.metadata.expiresAt ?? source.record.expiresAt ?? null;
  }

  /**
   * True when the source is an OAuth credential whose access token is NOT within the refresh window of
   * expiry. Mirrors the `force:false` not-needed gate in `refreshOauthBindingUnserialized` so the
   * bridge's "return current" path matches the proactive refresher's notion of "still valid".
   */
  private isOauthSourceStillValidForBridge(source: ConnectedServiceCredentialSource): boolean {
    if (source.record.kind !== 'oauth') return false;
    if (!source.record.oauth.accessToken.trim()) return false;
    const expiresAt = this.resolveExpiresAtForSource(source);
    if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return false;
    return expiresAt - this.params.now() > this.params.refreshWindowMs;
  }

  /**
   * The single bridge-authz choke point (R3-3 / R3-6). An access-token bridge is authorized iff the
   * caller's PROVEN identity maps to a live runtime target bound to `serviceId` right now — and the
   * returned selection is that target's CURRENT binding (current active profile + current group
   * generation), NEVER the caller's captured snapshot. Caller-supplied selection/generation is not
   * trusted for identity: it cannot authorize a refresh nor decide which credential is rotated.
   *
   * Two identity kinds are accepted, resolved against the SAME registry owner:
   * - `sessionId`: a per-session provider process (e.g. the Claude SDK callback). A no-restart pool
   *   swap bumps the registry generation; the daemon resolves the current one, so a callback captured
   *   at an older generation still authorizes and refreshes the current profile (R3-3).
   * - `brokerSelectionIdentity`: a provider whose managed server is SHARED across sessions (OpenCode /
   *   Pi). The broker cannot present a per-session id, so it presents its stable selection identity;
   *   the daemon matches a live target carrying that identity (R3-6).
   */
  private resolveAuthorizedBridgeSelectionForBridge(input: Readonly<{
    sessionId?: string | null;
    brokerSelectionIdentity?: string | null;
    serviceId: ConnectedServiceId;
  }>): ConnectedServiceChildSelection {
    const target = this.resolveBridgeRuntimeTargetForIdentity(input);
    const selection = target
      ? resolveCurrentBridgeSelectionForTarget(target, input.serviceId)
      : null;
    if (!selection) {
      throw new ConnectedServiceBridgeSelectionAuthorizationError();
    }
    return selection;
  }

  /**
   * SEC-F1: resolve the runtime target for a bridge caller by its DISCRIMINATED principal, never by
   * first-success precedence across two identities. The presence of a `brokerSelectionIdentity` is the
   * caller-mode discriminator: a shared broker (OpenCode/Pi) always presents one alongside a synthetic
   * sessionId; a per-session callback presents only a real sessionId.
   *
   * Broker mode (identity present): authorize EXCLUSIVELY through the broker selection identity. The
   * supplied sessionId is a synthetic broker tag and is NEVER used as a target key — otherwise a broker
   * naming a live VICTIM session would be handed that session's current selection + access token
   * (cross-account bypass inside a multi-account pool). Fail-closed defense-in-depth: if the supplied
   * sessionId DOES resolve to a live session target that differs from the broker's own target, the
   * caller conflated two principals — reject the mixed/mismatched pair with the typed authz error.
   *
   * Session mode (no identity): resolve by the real sessionId only (per-session callback, unchanged).
   */
  private resolveBridgeRuntimeTargetForIdentity(input: Readonly<{
    sessionId?: string | null;
    brokerSelectionIdentity?: string | null;
  }>): ReturnType<ConnectedServiceRuntimeRegistry['getBySessionId']> {
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
    const brokerSelectionIdentity = typeof input.brokerSelectionIdentity === 'string'
      ? input.brokerSelectionIdentity.trim()
      : '';
    if (brokerSelectionIdentity) {
      const brokerTarget = this.runtimeRegistry.getByBrokerSelectionIdentity(brokerSelectionIdentity);
      if (sessionId) {
        const sessionTarget = this.runtimeRegistry.getBySessionId(sessionId);
        if (sessionTarget && sessionTarget !== brokerTarget) {
          throw new ConnectedServiceBridgeSelectionAuthorizationError();
        }
      }
      return brokerTarget;
    }
    return sessionId ? this.runtimeRegistry.getBySessionId(sessionId) : null;
  }

  async refreshConnectedServiceCredentialForQuota(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    force: boolean;
    reason?: 'near_expiry' | 'auth_failure' | 'provider_context';
    expectedCredentialRevision?: string | null;
    bypassRetryBackoff?: boolean;
  }>): Promise<ConnectedServiceQuotaCredentialRefreshOutcome> {
    const binding = { serviceId: input.serviceId, profileId: input.profileId };
    const now = this.params.now();
    const retry = this.scheduledRetryBackoffByKey.get(bindingKey(binding));
    // A context lookup for a revision whose rotation is backing off would rotate it again, so it honors the same backoff.
    if ((input.reason === 'near_expiry' || input.reason === 'provider_context') && !input.force && !input.bypassRetryBackoff
      && retry && retry.credentialRevision === (input.expectedCredentialRevision ?? null) && now < retry.nextRetryAt) {
      return { record: null, reauthRequired: false };
    }
    let result: ConnectedServiceCredentialRefreshResult;
    try {
      result = await this.refreshOauthBinding(
        binding,
        now,
        {
          force: input.force,
          reason: 'quota_bridge',
          ensureProviderContext: input.reason === 'provider_context',
          ...(input.expectedCredentialRevision ? { expectedCredentialRevision: input.expectedCredentialRevision } : {}),
        },
      );
    } catch (error) {
      if (typeof error === 'object' && error !== null) {
        const rejectedByError = this.rejectedDistributionQuotaCredentialByError.get(error);
        if (rejectedByError) {
          return {
            record: rejectedByError.credential,
            reauthRequired: false,
            credentialRevision: rejectedByError.credentialRevision,
          };
        }
      }
      const key = bindingKey({ serviceId: input.serviceId, profileId: input.profileId });
      const rejectedDistribution = this.rejectedDistributionQuotaCredentialByKey.get(key);
      if (rejectedDistribution && rejectedDistribution.error === error) {
        return {
          record: rejectedDistribution.credential,
          reauthRequired: false,
          credentialRevision: rejectedDistribution.credentialRevision,
        };
      }
      throw error;
    }
    // Carry the reconnect-required verdict across the quota boundary: a refresh that failed
    // permanently (or was blocked by an existing needs_reauth latch) must not be reported as an
    // opaque `null` — the quota coordinator would otherwise overwrite the just-persisted
    // needs_reauth health with a retryable status and keep probing a dead account forever
    // (codex4 refresh_token_invalidated retry storm, 2026-07-09).
    const reauthRequired = result.status === 'blocked_by_credential_health'
      || (
        result.status === 'refresh_failed'
        && isReauthRequiredFailure(result.diagnostic.category ?? 'unknown')
      );
    const committedAfterDistributionFailure = !reauthRequired
      ? this.committedQuotaCredentialByResult.get(result)
      : undefined;
    if (committedAfterDistributionFailure) {
      return {
        record: committedAfterDistributionFailure.credential,
        reauthRequired: false,
        credentialRevision: committedAfterDistributionFailure.credentialRevision,
      };
    }
    const expectedRevisionMismatch = Boolean(
      input.expectedCredentialRevision
      && result.credentialRevision
      && result.credentialRevision !== input.expectedCredentialRevision,
    );
    const adoptableRecord = result.status === 'refreshed'
      || (result.status === 'not_needed' && (input.reason === 'provider_context' || expectedRevisionMismatch));
    const reauthCredentialRevision = result.credentialRevision ?? null;
    const outcome: ConnectedServiceQuotaCredentialRefreshOutcome = {
      record: adoptableRecord ? result.credential : null,
      reauthRequired,
      ...(result.credentialRevision && adoptableRecord
        ? { credentialRevision: result.credentialRevision }
        : {}),
    };
    if (reauthRequired && reauthCredentialRevision !== null) {
      Object.defineProperty(outcome, 'reauthCredentialRevision', {
        value: reauthCredentialRevision,
        enumerable: false,
        configurable: true,
      });
    }
    return outcome;
  }

  async refreshConnectedServiceCredentialForSpawnPreflight(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    force?: boolean;
  }>): Promise<ConnectedServiceCredentialRefreshResult> {
    return await this.refreshOauthBinding(
      { serviceId: input.serviceId, profileId: input.profileId },
      this.params.now(),
      {
        force: input.force === true,
        reason: 'spawn_preflight',
        returnWhenCredentialReady: true,
      },
    );
  }

  async refreshConnectedServiceCredentialForRuntimeAuthFailure(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    sessionId?: string | null;
    refusedCredential?: RefusedRuntimeCredential;
  }>): Promise<ConnectedServiceRuntimeAuthCredentialRefreshResult> {
    const binding = { serviceId: input.serviceId, profileId: input.profileId } satisfies BoundProfile;
    const registeredBinding = input.sessionId
      ? this.runtimeRegistry.getBySessionId(input.sessionId)?.activeBindings.find((candidate) =>
        candidate.serviceId === binding.serviceId && candidate.profileId === binding.profileId)
      : undefined;
    const result = await this.refreshOauthBinding(
      binding,
      this.params.now(),
      {
        force: true,
        reason: 'runtime_auth_failure',
        refusedCredential: {
          credentialRevision: input.refusedCredential?.credentialRevision ?? registeredBinding?.credentialRevision ?? null,
          accessTokenFingerprint: input.refusedCredential?.accessTokenFingerprint ?? null,
        },
      },
    );
    if (result.status !== 'refreshed') return result;

    // An adopted credential was already distributed when it was renewed; only this Session still lacks it.
    const rematerialization = result.adoptedCurrent
      ? await this.applyCurrentCredentialToSession(binding, result, input.sessionId ?? null)
      : this.distributionByRefreshResult.get(result);
    if (!rematerialization) throw new Error('connected_service_refresh_distribution_missing');
    const targetFailures = resolveRuntimeAuthRematerializationFailures({
      result: rematerialization,
      sessionId: input.sessionId ?? null,
    });
    if (targetFailures.length > 0) {
      return buildMaterializationFailureRefreshResult({
        sourceResult: result,
        failure: targetFailures[0]!,
        now: this.params.now(),
        refreshWindowMs: this.params.refreshWindowMs,
      });
    }

    if (didRuntimeAuthSessionAdoptAnotherGroupMember({
      result: rematerialization,
      sessionId: input.sessionId ?? null,
      binding,
    }) || await this.didRegisteredRuntimeAuthSessionAdvanceToAnotherGroupMember({
      sessionId: input.sessionId ?? null,
      binding,
    })) {
      return {
        ...result,
        runtimeAuthDisposition: 'superseded_by_current_group',
      };
    }
    if (!wasRuntimeAuthSessionRematerialized({ result: rematerialization, sessionId: input.sessionId ?? null })) {
      return await this.finalizeRefreshResult(binding, buildMissingRuntimeAuthTargetRefreshResult({
        binding,
        sourceResult: result,
        now: this.params.now(),
        refreshWindowMs: this.params.refreshWindowMs,
      }));
    }
    return result;
  }

  private async didRegisteredRuntimeAuthSessionAdvanceToAnotherGroupMember(input: Readonly<{
    sessionId: string | null;
    binding: BoundProfile;
  }>): Promise<boolean> {
    if (!input.sessionId) return false;
    const target = this.runtimeRegistry.getBySessionId(input.sessionId);
    const selection = target?.connectedServiceSelections.find((candidate) => (
      candidate.serviceId === input.binding.serviceId
      && candidate.kind === 'group'
    ));
    if (!selection || selection.kind !== 'group') return false;
    const canonical = await this.refreshCanonicalGroupStateForRefresh({
      serviceId: selection.serviceId,
      groupId: selection.groupId,
    }, this.params.now());
    return canonical?.activeProfileId != null
      && canonical.activeProfileId !== input.binding.profileId;
  }

  private invalidateProjectedCredentialCaches(
    binding: BoundProfile,
    credentialBoundary: ConnectedServiceProjectedCredentialBoundary,
  ): void {
    const key = bindingKey(binding);
    const knownRevision = credentialBoundary.status === 'present'
      ? credentialBoundary.credentialRevision
      : null;
    const previousExpiry = this.verifiedScheduledExpiryByKey.get(key);
    if (
      credentialBoundary.status === 'absent'
      || !previousExpiry
      || knownRevision === null
      || previousExpiry.credentialRevision !== knownRevision
    ) {
      this.verifiedScheduledExpiryByKey.delete(key);
      this.scheduledRetryBackoffByKey.delete(key);
    }
    const previousReprobe = this.credentialHealthReprobeState.get(key);
    if (
      credentialBoundary.status === 'absent'
      || (previousReprobe && (knownRevision === null || previousReprobe.credentialRevision !== knownRevision))
    ) {
      this.resetCredentialHealthReprobe(binding);
    }
  }

  async handleProjectedCredentialBoundariesChanged(
    boundaries: ReadonlyArray<Readonly<{
      serviceId: ConnectedServiceId;
      profileId: string;
      credentialBoundary?: ConnectedServiceProjectedCredentialBoundary;
      boundary?: ConnectedServiceProjectedCredentialBoundary;
    }>>,
  ): Promise<void> {
    for (const entry of boundaries) {
      const profileId = String(entry.profileId ?? '').trim();
      if (!profileId) continue;
      const credentialBoundary = entry.credentialBoundary ?? entry.boundary;
      if (!credentialBoundary) continue;
      this.invalidateProjectedCredentialCaches({ serviceId: entry.serviceId, profileId }, credentialBoundary);
    }
  }

  async handleExternalCredentialUpdate(input: ConnectedServiceExternalCredentialUpdate): Promise<void | 'superseded'> {
    input.signal?.throwIfAborted();
    if (input.isCurrent?.() === false) return 'superseded';
    const profileId = String(input.profileId ?? '').trim();
    if (!profileId) return;
    const binding = { serviceId: input.serviceId, profileId } satisfies BoundProfile;
    if (input.credentialBoundary.status === 'absent') {
      const listSessionTargets = () => listSessionAuthUpdatedTargets(this.runtimeRegistry.listRefreshTargets()).filter(
        (target) => target.bindings.some((candidate) => (
          candidate.serviceId === binding.serviceId && candidate.profileId === binding.profileId
        )),
      );
      const observedTargetKeys = new Set(listSessionTargets().map((target) => target.runtimeIdentityKey));
      if (observedTargetKeys.size === 0) {
        this.invalidateProjectedCredentialCaches(binding, input.credentialBoundary);
        return;
      }
      // The projection can predate a reconnect made while this notification was waiting to run.
      // Confirm the profile is still absent without fetching or opening any credential payload.
      const health = (await readConnectedServiceProfileHealths({
        api: this.params.api,
        serviceId: binding.serviceId,
        profileIds: [profileId],
        ...(input.signal ? { signal: input.signal } : {}),
      })).get(profileId);
      input.signal?.throwIfAborted();
      if (input.isCurrent?.() === false) return 'superseded';
      const sessionTargets = listSessionTargets().filter((target) => observedTargetKeys.has(target.runtimeIdentityKey));
      if (sessionTargets.length === 0) return;
      if (!health || health.kind === 'unknown') {
        throw new ConnectedServiceCredentialRefreshError(buildRefreshDiagnostic({
          binding,
          reason: 'runtime_auth_failure',
          status: 'refresh_failed',
          category: 'unknown',
          providerErrorCode: 'credential_deletion_unconfirmed',
          now: this.params.now(),
          refreshWindowMs: this.params.refreshWindowMs,
        }));
      }
      if (health.kind !== 'confirmed_missing') return;
      this.invalidateProjectedCredentialCaches(binding, input.credentialBoundary);
      await this.params.onAuthUpdated?.({
        ...(input.signal ? { signal: input.signal } : {}),
        binding,
        affectedTargets: sessionTargets,
        credentialRevision: null,
        mutation: 'deleted',
        trigger: 'reconnect_propagation',
      });
      return;
    }
    this.invalidateProjectedCredentialCaches(binding, input.credentialBoundary);
    const credentialRevision = input.credentialBoundary.credentialRevision;
    const targets = this.runtimeRegistry.listRefreshTargets().filter((target) => (
      credentialRevision === null || !target.activeBindings.some((active) => (
        active.serviceId === binding.serviceId
        && active.profileId === binding.profileId
        && active.credentialRevision === credentialRevision
      ))
    ));
    const result = await this.rematerializeTargetsForBindingDetailed(binding, targets, input);
    input.signal?.throwIfAborted();
    if (input.isCurrent?.() === false) return 'superseded';
    const affectedTargets = listSessionAuthUpdatedTargets(result.rematerializedTargets);
    if (affectedTargets.length > 0) {
      const application = await this.params.onAuthUpdated?.({
        ...(input.signal ? { signal: input.signal } : {}),
        binding,
        affectedTargets,
        credentialRevision,
        mutation: 'replaced',
        trigger: 'reconnect_propagation',
      });
      input.signal?.throwIfAborted();
      const current = input.isCurrent?.() !== false;
      this.settleAuthUpdatedApplication(binding, current ? credentialRevision : null, application);
    }
    for (const failure of result.failedTargets) {
      const classification = classifyConnectedServiceMaterializationDiagnosticForCredentialRefresh(failure.diagnostic);
      if (isReauthRequiredFailure(classification.category)) continue;
      throw new ConnectedServiceCredentialRefreshError(buildRefreshDiagnostic({
        binding: failure.binding,
        reason: 'runtime_auth_failure',
        status: 'refresh_failed',
        ...classification,
        now: this.params.now(),
        refreshWindowMs: this.params.refreshWindowMs,
      }));
    }
  }

  private async distributeRefreshedBinding(
    binding: BoundProfile,
    credentialRevision: ConnectedServiceCredentialRevisionV1 | null = null,
  ): Promise<RematerializedTargetsResult> {
    const rematerialization = await this.rematerializeTargetsForBindingAfterRefresh(binding);
    await this.notifyAuthUpdatedForRefreshedBinding(binding, credentialRevision, rematerialization.rematerializedTargets);
    return rematerialization;
  }

  private async applyCurrentCredentialToSession(
    binding: BoundProfile,
    result: ConnectedServiceCredentialRefreshResult,
    sessionId: string | null,
  ): Promise<RematerializedTargetsResult> {
    const credentialRevision = ConnectedServiceCredentialRevisionV1Schema.parse(result.credentialRevision);
    const rematerialization = await this.rematerializeTargetsForBindingDetailed(
      binding,
      this.runtimeRegistry.listRefreshTargets().filter((target) => !sessionId || target.sessionId === sessionId),
    );
    await this.notifyAuthUpdatedTargets(binding, credentialRevision, rematerialization.rematerializedTargets);
    return rematerialization;
  }

  private async maybeRefreshBinding(binding: BoundProfile, now: number): Promise<void> {
    // Handing out takes every Session's switch lock in turn, which can take minutes. Waiting for it
    // here would hold back the checks, and so the renewals, of every other account.
    const result = await this.refreshOauthBinding(binding, now, {
      force: false,
      reason: 'scheduled',
      returnWhenCredentialReady: true,
    });
    if (result.status === 'refresh_failed') {
      throw new ConnectedServiceCredentialRefreshError(result.diagnostic);
    }
    if (result.status !== 'not_needed' || this.scheduledHandOuts.has(binding.serviceId)) return;
    if (await this.hasStaleMaterializedHomeForBinding(binding, result, now)) {
      this.scheduledHandOuts.add(binding.serviceId);
      void this.distributeRefreshedBinding(binding)
        .catch((error: unknown) => {
          logger.warn('[DAEMON RUN] Connected-service credential of a stale home could not be applied', {
            serviceId: binding.serviceId,
            error: sanitizeConnectedServiceDiagnosticString(error instanceof Error ? error.message : String(error), { redactedValues: [binding.profileId] }),
          });
        })
        .finally(() => this.scheduledHandOuts.delete(binding.serviceId));
    }
    // A 'refreshed' result already distributed BY CONSTRUCTION on the completion path (RR-1).
  }

  private async hasStaleMaterializedHomeForBinding(
    binding: BoundProfile,
    result: ConnectedServiceCredentialRefreshResult,
    now: number,
  ): Promise<boolean> {
    const targets = this.runtimeRegistry.listRefreshTargets();
    const agentIds = new Set(targets.map((target) => target.agentId));
    if (agentIds.size === 0) return false;

    const fingerprintCache = new Map<string, string | null>();
    fingerprintCache.set(
      binding.profileId,
      result.credential?.kind === 'oauth'
        ? computeConnectedServiceAccessTokenFingerprint(result.credential.oauth.accessToken)
        : null,
    );
    const stalenessInput = {
      binding,
      targets,
      activeServerDir: this.params.activeServerDir,
      processEnv: this.params.processEnv ?? process.env,
      now,
      refreshWindowMs: this.params.refreshWindowMs,
      resolveCanonicalGroupActiveProfileId: async (input: Readonly<{ serviceId: ConnectedServiceId; groupId: string }>) =>
        (await this.resolveCanonicalGroupStateForRefresh(input, now))?.activeProfileId ?? null,
      resolveStoreAccessTokenFingerprintForProfile: async (profileId: string) => {
        if (fingerprintCache.has(profileId)) return fingerprintCache.get(profileId) ?? null;
        let fingerprint: string | null = null;
        try {
          const source = await readCredentialForRefresh({
            api: this.params.api,
            credentials: this.params.credentials,
            binding: { serviceId: binding.serviceId, profileId },
          });
          fingerprint = source?.record.kind === 'oauth'
            ? computeConnectedServiceAccessTokenFingerprint(source.record.oauth.accessToken)
            : null;
        } catch {
          fingerprint = null;
        }
        fingerprintCache.set(profileId, fingerprint);
        return fingerprint;
      },
    };

    // RR-9: ask each live provider (via its lifecycle descriptor) whether its materialized home is
    // stale for this binding — no provider-specific import in the shared coordinator.
    const resolveDescriptor = this.params.resolveLifecycleDescriptor
      ?? resolveConnectedServiceCredentialLifecycleDescriptor;
    for (const agentId of agentIds) {
      const descriptor = await resolveDescriptor(agentId);
      const hasStale = descriptor.materializedHomeMaintenance?.hasStaleMaterializedHomeForBinding;
      if (!hasStale) continue;
      if (!(descriptor.serviceIds as readonly string[]).includes(binding.serviceId)) continue;
      if (await hasStale(stalenessInput)) return true;
    }
    return false;
  }

  /**
   * Reads the CANONICAL current state of an auth group (server truth). The refresh corridor must
   * never trust a target's spawn-time selection snapshot for SHARED group-home identity: sessions
   * spawned at different generations carry divergent snapshots, and snapshot-based freshness checks
   * or rewrites make them fight over the one shared home (live incident 2026-07-08: alternating
   * cross-account clobbers of the pool home plus a per-refresh-cycle restart loop).
   */
  private async resolveCanonicalGroupStateForRefresh(
    input: Readonly<{ serviceId: ConnectedServiceId; groupId: string }>,
    now: number,
  ): Promise<CanonicalGroupStateForRematerialization> {
    const key = `${input.serviceId}::${input.groupId}`;
    const cached = this.canonicalGroupStateCache.get(key);
    if (cached && now - cached.atMs < 15_000) return cached.group;
    return await this.refreshCanonicalGroupStateForRefresh(input, now);
  }

  private async refreshCanonicalGroupStateForRefresh(
    input: Readonly<{ serviceId: ConnectedServiceId; groupId: string }>,
    now: number,
    signal?: AbortSignal,
  ): Promise<CanonicalGroupStateForRematerialization> {
    const key = `${input.serviceId}::${input.groupId}`;
    let group: CanonicalGroupStateForRematerialization;
    const reader = this.params.api.getConnectedServiceAuthGroup;
    if (typeof reader === 'function') {
      try {
        const value = await reader.call(this.params.api, {
          serviceId: input.serviceId,
          groupId: input.groupId,
          ...(signal ? { signal } : {}),
        });
        group = value
          ? {
              activeProfileId: typeof value.activeProfileId === 'string' && value.activeProfileId.trim().length > 0
                ? value.activeProfileId
                : null,
              generation: value.generation,
            }
          : null;
      } catch {
        signal?.throwIfAborted();
      }
    }
    this.canonicalGroupStateCache.set(key, { atMs: now, group });
    return group;
  }

  private resetCredentialHealthReprobe(binding: BoundProfile): void {
    const key = bindingKey(binding);
    this.credentialHealthReprobeState.delete(key);
  }

  private armCredentialHealthReprobeBackoff(
    binding: BoundProfile,
    credentialRevision: string,
    now: number,
    pendingHealth?: Readonly<{ result: ConnectedServiceCredentialRefreshResult; attemptedAt: number }>,
  ): void {
    const key = bindingKey(binding);
    const previous = this.credentialHealthReprobeState.get(key);
    const failureCount = previous?.credentialRevision === credentialRevision ? previous.failureCount + 1 : 1;
    this.credentialHealthReprobeState.set(key, {
      credentialRevision,
      failureCount,
      nextProbeAt: now + credentialHealthReprobeDelayMs(failureCount - 1),
      pendingHealth,
    });
  }

  private armScheduledRetryBackoff(
    binding: BoundProfile,
    now: number,
    credentialRevision: string | null = null,
  ): void {
    const key = bindingKey(binding);
    const previous = this.scheduledRetryBackoffByKey.get(key);
    const failureCount = (previous?.credentialRevision === credentialRevision ? previous.failureCount : 0) + 1;
    this.scheduledRetryBackoffByKey.set(key, {
      credentialRevision,
      failureCount,
      nextRetryAt: now + credentialHealthReprobeDelayMs(failureCount - 1),
    });
  }

  private async refreshOauthBinding(
    binding: BoundProfile,
    now: number,
    options: Readonly<{
      force: boolean;
      reason: ConnectedServiceRefreshReason;
      returnWhenCredentialReady?: boolean;
      ensureProviderContext?: boolean;
      expectedCredentialRevision?: string | null;
      refusedCredential?: RefusedRuntimeCredential;
    }>,
  ): Promise<ConnectedServiceCredentialRefreshResult> {
    // One rotation per profile. Spawn and candidate preparation can use a persisted rotation
    // while distribution acquires the session locks needed to apply it.
    const key = bindingKey(binding);
    while (true) {
      const existing = this.inFlightRefreshes.get(key);
      if (existing) {
        // A rejecting credential rotation represents an attempt that re-running concurrently would
        // not improve; every joiner adopts the same rejection rather than firing a duplicate refresh.
        const observed = await existing.credentialReady;
        if (inFlightResultSatisfiesCaller(observed, options, existing.ensureProviderContext)) {
          return options.returnWhenCredentialReady === true && observed.status === 'refreshed'
            ? await this.resolveStoredCredentialForAdoption(binding, observed, options)
            : await existing.completion;
        }
        // Preserve the existing serialized forced-after-non-forced contract: health persistence and
        // any non-rotation completion work settle before the forced retry re-reads canonical state.
        await existing.completion;
        continue;
      }

      const credentialReady = this.refreshOauthBindingUnserialized(binding, now, options)
        .finally(() => this.deferUndeliveredRotation(binding));
      const completion = credentialReady.then((result) => result.adoptedCurrent
        ? result
        : runOutsideActiveSessionAuthSwitchLocks(() => this.finalizeRefreshResult(binding, result)));
      const inFlight = { credentialReady, completion, ensureProviderContext: options.ensureProviderContext === true } as const;
      this.inFlightRefreshes.set(key, inFlight);
      const clearInFlight = () => {
        if (this.inFlightRefreshes.get(key) === inFlight) this.inFlightRefreshes.delete(key);
      };
      void completion.then(clearInFlight, (error: unknown) => {
        clearInFlight();
        logger.warn('[DAEMON RUN] Connected-service credential refresh completion failed', {
          serviceId: binding.serviceId,
          error: sanitizeConnectedServiceDiagnosticString(error instanceof Error ? error.message : String(error), { redactedValues: [binding.profileId] }),
        });
      });
      if (options.returnWhenCredentialReady) {
        const ready = await credentialReady;
        if (ready.status === 'refreshed') return ready;
      }
      return await completion;
    }
  }

  /**
   * Distribution can outlive the rotation it belongs to. Another machine may rotate the credential
   * in the meantime, so an adopting caller takes the stored revision, not the remembered one, and
   * gets the same typed failure as a fresh read when that revision is gone or unusable.
   */
  private async resolveStoredCredentialForAdoption(
    binding: BoundProfile,
    observed: ConnectedServiceCredentialRefreshResult,
    options: Readonly<{ force: boolean; reason: ConnectedServiceRefreshReason }>,
  ): Promise<ConnectedServiceCredentialRefreshResult> {
    const readStored = () => readCredentialForRefresh({
      api: this.params.api,
      credentials: this.params.credentials,
      binding,
    });
    const stored = await readStored();
    const expiresAt = stored ? this.resolveExpiresAtForSource(stored) : null;
    const diagnose = (
      status: ConnectedServiceCredentialRefreshStatus,
      now = this.params.now(),
    ) => buildRefreshDiagnostic({
      binding,
      reason: options.reason,
      status,
      expiresAt,
      now,
      refreshWindowMs: this.params.refreshWindowMs,
    });
    if (!stored) {
      return { status: 'credential_missing', credential: null, diagnostic: diagnose('credential_missing') };
    }
    if (stored.revisionSemantics !== 'revisioned') return observed;
    const { credentialRevision } = stored;
    const reconnectRequired = await this.credentialHealthRequiresReconnect(binding, options, false);
    // This profile health endpoint does not identify the credential revision it describes.
    const current = await readStored();
    if (!current) {
      return { status: 'credential_missing', credential: null, diagnostic: diagnose('credential_missing') };
    }
    if (current.revisionSemantics !== 'revisioned' || current.credentialRevision !== credentialRevision) {
      return { status: 'lease_not_acquired', credential: null, diagnostic: diagnose('lease_not_acquired') };
    }
    if (reconnectRequired) {
      return {
        status: 'blocked_by_credential_health',
        credential: null,
        credentialRevision,
        diagnostic: diagnose('blocked_by_credential_health'),
      };
    }
    // The credential can expire while its health and revision are being checked.
    const now = this.params.now();
    if (typeof expiresAt === 'number' && Number.isFinite(expiresAt) && expiresAt <= now) {
      // The next rotation belongs to the pending refresh or to the machine that wrote this revision.
      return {
        status: 'lease_not_acquired',
        credential: null,
        credentialRevision,
        diagnostic: diagnose('lease_not_acquired', now),
      };
    }
    if (credentialRevision === observed.credentialRevision) return observed;
    return { status: 'refreshed', credential: stored.record, credentialRevision, diagnostic: diagnose('refreshed', now) };
  }

  private async finalizeRefreshResult(
    binding: BoundProfile,
    result: ConnectedServiceCredentialRefreshResult,
  ): Promise<ConnectedServiceCredentialRefreshResult> {
    let finalizedResult = result;
    if (result.status === 'refreshed') {
      const credentialRevision = ConnectedServiceCredentialRevisionV1Schema.parse(result.credentialRevision);
      if (result.mutationKind !== 'provider_context') this.resetCredentialHealthReprobe({
        serviceId: result.diagnostic.serviceId,
        profileId: result.diagnostic.profileId,
      });
      // The in-flight refresh owns distribution through completion, including any preflight
      // that joins it during session application.
      const distributionKey = bindingKey(binding);
      this.rejectedDistributionQuotaCredentialByKey.delete(distributionKey);
      let distribution: RematerializedTargetsResult;
      try {
        distribution = await this.distributeRefreshedBinding(binding, credentialRevision);
      } catch (distError) {
        if (result.credential) {
          if (typeof distError === 'object' && distError !== null) {
            this.rejectedDistributionQuotaCredentialByError.set(distError, {
              credential: result.credential,
              credentialRevision,
            });
          } else {
            this.rejectedDistributionQuotaCredentialByKey.set(distributionKey, {
              credential: result.credential,
              credentialRevision,
              error: distError,
            });
          }
        }
        throw distError;
      }
      this.distributionByRefreshResult.set(result, distribution);
      const failedTarget = distribution.failedTargets[0] ?? null;
      if (failedTarget) {
        finalizedResult = buildMaterializationFailureRefreshResult({
          sourceResult: result,
          failure: failedTarget,
          now: this.params.now(),
          refreshWindowMs: this.params.refreshWindowMs,
        });
        if (
          result.credential
          && !isReauthRequiredFailure(finalizedResult.diagnostic.category ?? 'unknown')
        ) {
          this.committedQuotaCredentialByResult.set(finalizedResult, {
            credential: result.credential,
            credentialRevision,
          });
        }
      }
    }
    const key = bindingKey(binding);
    if (result.status === 'refreshed' || result.status === 'not_needed') {
      this.scheduledRetryBackoffByKey.delete(key);
      const observedExpiresAt = result.credential?.kind === 'oauth' ? result.credential.expiresAt : null;
      if (typeof observedExpiresAt === 'number' && Number.isFinite(observedExpiresAt)) {
        this.verifiedScheduledExpiryByKey.set(key, {
          expiresAt: observedExpiresAt,
          credentialRevision: result.credentialRevision ?? null,
        });
      }
    } else if (result.status === 'refresh_failed') {
      if (isReauthRequiredFailure(result.diagnostic.category ?? 'unknown')) {
        this.verifiedScheduledExpiryByKey.delete(key);
      } else {
        this.armScheduledRetryBackoff(binding, this.params.now(), result.credentialRevision ?? null);
      }
    } else if (result.status === 'lease_not_acquired') {
      this.armScheduledRetryBackoff(binding, this.params.now(), result.credentialRevision ?? null);
    } else if (result.status === 'credential_missing' || result.status === 'blocked_by_credential_health') {
      this.verifiedScheduledExpiryByKey.delete(key);
    }
    this.logRefreshDiagnostic(finalizedResult.diagnostic);
    if (result.mutationKind === 'provider_context') return finalizedResult;
    const now = this.params.now();
    const reprobe = this.credentialHealthReprobeState.get(key);
    if (finalizedResult.status === 'blocked_by_credential_health') {
      if (reprobe?.pendingHealth && reprobe.credentialRevision === finalizedResult.credentialRevision
        && now >= reprobe.nextProbeAt) {
        const { result: pendingResult, attemptedAt } = reprobe.pendingHealth;
        const settled = await this.settleRefreshCredentialHealth(pendingResult, attemptedAt);
        if (this.credentialHealthReprobeState.get(key) === reprobe) {
          this.armCredentialHealthReprobeBackoff(
            binding,
            reprobe.credentialRevision,
            now,
            settled ? undefined : reprobe.pendingHealth,
          );
        }
      } else if (finalizedResult.credentialRevision && finalizedResult.diagnostic.category !== undefined) {
        this.armCredentialHealthReprobeBackoff(binding, finalizedResult.credentialRevision, now);
      }
      return finalizedResult;
    }
    const settled = await this.settleRefreshCredentialHealth(finalizedResult, now);
    if (finalizedResult.status === 'refresh_failed' && finalizedResult.credentialRevision
      && isReauthRequiredFailure(finalizedResult.diagnostic.category ?? 'unknown')) {
      this.armCredentialHealthReprobeBackoff(
        binding,
        finalizedResult.credentialRevision,
        now,
        settled ? undefined : { result: finalizedResult, attemptedAt: now },
      );
    }
    return finalizedResult;
  }

  private async settleRefreshCredentialHealth(
    result: ConnectedServiceCredentialRefreshResult,
    attemptedAt: number,
  ): Promise<boolean> {
    const settled = await persistCredentialHealthForRefreshResult({
      api: this.params.api,
      result,
      now: attemptedAt,
    });
    if (settled) await this.notifyCredentialHealthForRefreshResult(result);
    return settled;
  }

  private logRefreshDiagnostic(diagnostic: ConnectedServiceCredentialRefreshDiagnostic): void {
    if (this.params.logRefreshDiagnostic) {
      this.params.logRefreshDiagnostic(diagnostic);
      return;
    }
    logger.debug('[DAEMON RUN] Connected-service credential refresh diagnostic', diagnostic);
  }

  /**
   * R3-M1: the bridge's adopt/return-current (non-rotating) short-circuits used to be INVISIBLE —
   * the "invisible refresh" visibility gap. Emit one structured diagnostic so an operator can see
   * that a bridge served the current token without rotating. Names/fingerprints ONLY — a token value
   * is never logged (only a safe salted fingerprint of the served access token).
   */
  private logBridgeCurrentTokenAdoptionDiagnostic(input: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    reason: 'setup_token' | 'adopted_current' | 'not_needed';
    accessToken: string;
  }>): void {
    logger.debug('[DAEMON RUN] Connected-service bridge served current access token (no rotation)', {
      serviceId: input.serviceId,
      profileId: input.profileId,
      reason: input.reason,
      accessTokenFingerprint: computeConnectedServiceAccessTokenFingerprint(input.accessToken),
    });
  }

  private async notifyCredentialHealthForRefreshResult(
    result: ConnectedServiceCredentialRefreshResult,
  ): Promise<void> {
    if (result.status !== 'refresh_failed') return;
    const notify = this.params.onCredentialHealthNotification;
    if (!notify) return;

    const diagnostic = result.diagnostic;
    const binding = {
      serviceId: diagnostic.serviceId,
      profileId: diagnostic.profileId,
    };
    const category = diagnostic.category ?? 'unknown';
    const healthStatus: ConnectedServiceCredentialHealthNotificationStatus = isReauthRequiredFailure(category)
      ? 'reconnect_required'
      : 'refresh_failed_retryable';
    const affectedTargets = this.resolveNotificationTargetsForBinding(binding);

    try {
      await notify({
        diagnostic,
        healthStatus,
        affectedTargets,
      });
    } catch (error) {
      logger.warn('[DAEMON RUN] Failed to dispatch connected-service credential health notification', {
        serviceId: diagnostic.serviceId,
        profileId: diagnostic.profileId,
        status: diagnostic.status,
        category: diagnostic.category ?? null,
        error: serializeAxiosErrorForLog(error),
      });
    }
  }

  private resolveNotificationTargetsForBinding(
    binding: BoundProfile,
  ): ReadonlyArray<ConnectedServiceCredentialHealthNotificationTarget> {
    return this.runtimeRegistry.listRefreshTargets()
      .filter((target) => target.bindings.some((b) => b.serviceId === binding.serviceId && b.profileId === binding.profileId))
      .map((target) => ({
        pid: target.pid,
        agentId: target.agentId,
        sessionId: target.sessionId ?? target.materializationKey,
      }));
  }

  private async credentialHealthRequiresReconnect(
    binding: BoundProfile,
    options: Readonly<{ force: boolean; reason: ConnectedServiceRefreshReason }>,
    refreshDue: boolean,
  ): Promise<boolean> {
    if (options.reason === 'scheduled' || (options.reason === 'quota_bridge' && !options.force)) {
      const health = this.params.resolveProjectedCredentialHealth?.(binding.serviceId, binding.profileId);
      if (health && health.kind !== 'unknown') {
        return health.kind === 'present_but_unusable' && isReconnectRequiredProfileStatus(health.status);
      }
      // A due refresh can write health. Check the existing latch when the push projection
      // cannot answer, while settled credentials wait for their normal account update.
      if (!refreshDue) return false;
    }
    return isReconnectRequiredProfileStatus(await readCredentialHealthStatusForRefresh({ api: this.params.api, binding }));
  }

  /**
   * The retained rotation, as long as the server still holds a refresh token that led to it. The
   * revision alone does not tell: a provider-context update mints a new one around the revoked token.
   */
  private resolveUndeliveredRotation(
    binding: BoundProfile,
    source: ConnectedServiceCredentialSource,
  ): OauthCredentialRecord | null {
    const retained = this.undeliveredRotations.get(bindingKey(binding));
    if (!retained) return null;
    if (source.record.kind === 'oauth' && retained.spentRefreshTokens.has(source.record.oauth.refreshToken)) {
      return retained.updated;
    }
    // Either an earlier attempt was committed after all, or the user signed in again.
    this.forgetUndeliveredRotation(binding);
    return null;
  }

  private retainUndeliveredRotation(binding: BoundProfile, revokedRefreshToken: string, updated: OauthCredentialRecord): void {
    // A provider that keeps the refresh token valid loses nothing when the write is dropped.
    if (updated.oauth.refreshToken === revokedRefreshToken) return;
    const existing = this.undeliveredRotations.get(bindingKey(binding));
    if (existing?.updated === updated) return;
    const spentRefreshTokens = new Set([revokedRefreshToken]);
    if (existing) {
      for (const token of existing.spentRefreshTokens) spentRefreshTokens.add(token);
      spentRefreshTokens.add(existing.updated.oauth.refreshToken);
      spentRefreshTokens.delete(updated.oauth.refreshToken);
    }
    this.undeliveredRotations.set(bindingKey(binding), {
      binding,
      spentRefreshTokens,
      updated,
      undeliveredSinceMs: existing?.undeliveredSinceMs ?? this.params.now(),
      attempts: existing?.attempts ?? 0,
      nextRetryAt: existing?.nextRetryAt ?? 0,
    });
  }

  private forgetUndeliveredRotation(binding: BoundProfile): void {
    this.undeliveredRotations.delete(bindingKey(binding));
  }

  private deferUndeliveredRotation(binding: BoundProfile): void {
    const retained = this.undeliveredRotations.get(bindingKey(binding));
    const now = this.params.now();
    if (!retained || now < retained.nextRetryAt) return;
    const delayMs = now - retained.undeliveredSinceMs > ROTATION_DELIVERY_SLOW_AFTER_MS
      ? ROTATION_DELIVERY_SLOW_RETRY_MS
      : Math.min(ROTATION_DELIVERY_RETRY_MAX_MS, ROTATION_DELIVERY_RETRY_BASE_MS * 2 ** retained.attempts);
    logger.warn('[DAEMON RUN] Rotated connected-service credential is not stored yet; retrying', {
      serviceId: binding.serviceId, profileId: binding.profileId, attempts: retained.attempts, delayMs,
    });
    retained.attempts += 1;
    retained.nextRetryAt = now + delayMs;
  }

  private async refreshOauthBindingUnserialized(
    binding: BoundProfile,
    now: number,
    options: Readonly<{
      force: boolean;
      reason: ConnectedServiceRefreshReason;
      ensureProviderContext?: boolean;
      expectedCredentialRevision?: string | null;
      refusedCredential?: RefusedRuntimeCredential;
    }>,
  ): Promise<ConnectedServiceCredentialRefreshResult> {
    const source = await readCredentialForRefresh({
      api: this.params.api,
      credentials: this.params.credentials,
      binding,
    });
    if (!source) {
      // Keep a retained rotation: a server with connected services switched off reads the same as a
      // disconnected account. Delivery needs a stored credential, so this never brings one back.
      return {
        status: 'credential_missing',
        credential: null,
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'credential_missing',
          now,
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    }

    const record = source.record;
    if (record.kind !== 'oauth') {
      this.forgetUndeliveredRotation(binding);
      return {
        status: 'not_oauth',
        credential: null,
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'not_oauth',
          expiresAt: record.expiresAt,
          now,
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    }

    const effectiveForce = options.force && (
      !options.expectedCredentialRevision
      || source.revisionSemantics !== 'revisioned'
      || source.credentialRevision === options.expectedCredentialRevision
    );
    const expiresAt = this.resolveExpiresAtForSource(source);
    const observedAt = this.params.now();
    const confirmedRotation = this.confirmObservedRotation(binding, source, options);
    if (confirmedRotation) return await confirmedRotation;
    const undelivered = this.resolveUndeliveredRotation(binding, source);
    const refreshDue = effectiveForce || undelivered !== null || (
      typeof expiresAt === 'number' && Number.isFinite(expiresAt) && expiresAt - observedAt <= this.params.refreshWindowMs
    );
    const previousReprobe = this.credentialHealthReprobeState.get(bindingKey(binding));
    // A pushed healthy status can predate our failure. The exact credential read
    // establishes whether this attempt still uses the revision whose reprobe is armed.
    if (previousReprobe && source.revisionSemantics === 'revisioned'
      && previousReprobe.credentialRevision !== source.credentialRevision) {
      this.resetCredentialHealthReprobe(binding);
    }
    const currentReprobe = previousReprobe?.credentialRevision === source.credentialRevision ? previousReprobe : undefined;
    let isCredentialHealthReprobe = false;
    // Another daemon may have reported the revoked predecessor as broken. Delivery is the repair.
    if (!undelivered && shouldBlockRefreshForCredentialHealth(options.reason)
      && (currentReprobe || await this.credentialHealthRequiresReconnect(binding, options, refreshDue))) {
      if (!canReprobeCredentialHealth(options.reason, options)
        || (currentReprobe && (currentReprobe.pendingHealth || now < currentReprobe.nextProbeAt))) {
        return {
          status: 'blocked_by_credential_health',
          credential: null,
          ...(source.revisionSemantics === 'revisioned' ? { credentialRevision: source.credentialRevision } : {}),
          diagnostic: buildRefreshDiagnostic({
            binding,
            reason: options.reason,
            status: 'blocked_by_credential_health',
            expiresAt,
            now,
            refreshWindowMs: this.params.refreshWindowMs,
          }),
        };
      }
      isCredentialHealthReprobe = true;
    }
    if (
      options.refusedCredential
      // While a rotation is undelivered, the stored credential is the revoked predecessor.
      && !undelivered
      && !isCredentialHealthReprobe
      && source.revisionSemantics === 'revisioned'
      && resolveForcedRefreshFreshnessDecision({
        force: options.force,
        currentAccessToken: record.oauth.accessToken,
        currentTokenAdoptable: record.oauth.accessToken.trim().length > 0 && (expiresAt === null || expiresAt > observedAt),
        failingAccessTokenFingerprint: options.refusedCredential.accessTokenFingerprint,
        currentCredentialRevision: source.credentialRevision,
        failingCredentialRevision: options.refusedCredential.credentialRevision,
      }).kind === 'adopt_current'
    ) {
      return {
        status: 'refreshed',
        adoptedCurrent: true,
        credential: record,
        credentialRevision: source.credentialRevision,
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'refreshed',
          expiresAt,
          now,
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    }
    const descriptor = getConnectedAccountDescriptor(binding.serviceId);
    const providerContextOnly = options.ensureProviderContext === true && !refreshDue && !isCredentialHealthReprobe;
    const needsProviderContext = providerContextOnly
      && connectedServiceUsageRequiresOrganizationId(binding.serviceId) && descriptor?.oauth?.resolveRefreshCredentialEvidence
      && !readConnectedServiceCredentialOrganizationId(record);
    if (!refreshDue && !isCredentialHealthReprobe && !needsProviderContext) {
      return {
        status: 'not_needed',
        credential: record,
        ...(source.revisionSemantics === 'revisioned' ? { credentialRevision: source.credentialRevision } : {}),
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'not_needed',
          expiresAt,
          now,
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    }

    if (source.revisionSemantics !== 'revisioned') {
      return {
        status: 'lease_not_acquired',
        credential: null,
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'lease_not_acquired',
          expiresAt,
          now,
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    }

    const machineId = this.params.machineIdProvider();
    if (!machineId) {
      return {
        status: 'lease_not_acquired',
        credential: null,
        credentialRevision: source.credentialRevision,
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'lease_not_acquired',
          expiresAt,
          now,
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    }

    const ownerId = this.params.ownerIdProvider?.()?.trim();
    const lease = await this.params.api.acquireConnectedServiceRefreshLease({
      serviceId: binding.serviceId,
      profileId: binding.profileId,
      machineId,
      ...(ownerId ? { ownerId } : {}),
      leaseMs: this.params.refreshLeaseMs,
      ...(source.credentialRevision ? { expectedCredentialRevision: source.credentialRevision } : {}),
    });
    if (!lease.acquired) {
      const observed = await this.waitForContendedRefresh(binding, source, lease.leaseUntil, now, options);
      if (observed) return observed;
      return {
        status: 'lease_not_acquired',
        credential: null,
        ...(source.revisionSemantics === 'revisioned' ? { credentialRevision: source.credentialRevision } : {}),
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'lease_not_acquired',
          expiresAt,
          now,
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    }

    // The lease serializes provider rotation across daemons, but the credential read above happened
    // before acquisition. Another daemon may therefore have rotated and persisted this binding while
    // we waited. Re-read under the acquired lease so provider I/O, persistence, and health evidence
    // are all based on the same canonical credential revision.
    const leasedSource = await readCredentialForRefresh({
      api: this.params.api,
      credentials: this.params.credentials,
      binding,
    });
    if (!leasedSource) {
      return {
        status: 'credential_missing',
        credential: null,
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'credential_missing',
          now,
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    }
    if (leasedSource.revisionSemantics !== 'revisioned') {
      return {
        status: 'lease_not_acquired',
        credential: null,
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'lease_not_acquired',
          expiresAt: this.resolveExpiresAtForSource(leasedSource),
          now: this.params.now(),
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    }
    if (leasedSource.record.kind !== 'oauth') {
      return {
        status: 'not_oauth',
        credential: null,
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'not_oauth',
          expiresAt: this.resolveExpiresAtForSource(leasedSource),
          now,
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    }

    const confirmedUnderLease = this.confirmObservedRotation(binding, leasedSource, options);
    if (confirmedUnderLease) return await confirmedUnderLease;
    const leasedExpiresAt = this.resolveExpiresAtForSource(leasedSource);
    const leasedObservedAtMs = this.params.now();
    // A changed credential that still holds a spent refresh token is no newer login to adopt.
    const pending = undelivered && this.resolveUndeliveredRotation(binding, leasedSource);
    if (
      !pending
      && (!providerContextOnly || readConnectedServiceCredentialOrganizationId(leasedSource.record))
      && !isRefusedCredential(leasedSource, leasedSource.record, options.refusedCredential)
      && isChangedUsableOauthCredentialRevision({
        before: record,
        after: leasedSource.record,
        authoritativeExpiresAt: leasedExpiresAt,
        now: leasedObservedAtMs,
      })
    ) {
      return {
        status: 'refreshed',
        credential: leasedSource.record,
        credentialRevision: leasedSource.credentialRevision,
        ...(providerContextOnly ? { mutationKind: 'provider_context' as const } : {}),
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'refreshed',
          expiresAt: leasedExpiresAt,
          now: leasedObservedAtMs,
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    }

    const refreshRecord = leasedSource.record;

    if (!providerContextOnly && !refreshRecord.oauth.refreshToken.trim()) {
      return {
        status: 'refresh_failed',
        credential: null,
        credentialRevision: leasedSource.credentialRevision,
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'refresh_failed',
          category: 'missing_refresh_token',
          expiresAt,
          now,
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    }

    // After a long outage the retained access token has expired, but its refresh token still works.
    const resumed = pending && isUsableUntil(pending.expiresAt, this.params.now()) ? pending : null;
    let refreshed;
    let leaseAuthority = true;
    let renewalInFlight: Promise<void> = Promise.resolve();
    const renewalEveryMs = Math.max(1_000, Math.trunc(this.params.refreshLeaseMs / 2));
    const renewalTimer = setInterval(() => {
      renewalInFlight = renewalInFlight.then(async () => {
        const renewed = await this.params.api.acquireConnectedServiceRefreshLease({
          serviceId: binding.serviceId,
          profileId: binding.profileId,
          machineId,
          ownerId: lease.ownerId ?? ownerId ?? machineId,
          leaseMs: this.params.refreshLeaseMs,
          expectedCredentialRevision: leasedSource.credentialRevision,
        });
        if (
          !renewed.acquired
          || renewed.credentialRevision !== leasedSource.credentialRevision
          || renewed.ownerId !== (lease.ownerId ?? ownerId ?? machineId)
        ) {
          leaseAuthority = false;
        }
      }).catch(() => {
        leaseAuthority = false;
      });
    }, renewalEveryMs);
    (renewalTimer as unknown as { unref?: () => void }).unref?.();
    try {
      if (resumed) {
        refreshed = { ...resumed.oauth, expiresAt: resumed.expiresAt };
      } else if (providerContextOnly) {
        const evidence = readConnectedServiceCredentialOrganizationId(refreshRecord)
          ? null
          : await descriptor?.oauth?.resolveRefreshCredentialEvidence?.({
            accessToken: refreshRecord.oauth.accessToken,
            expectedProviderAccountId: refreshRecord.oauth.providerAccountId,
            fetcher: fetch,
            signal: buildRefreshAbortSignal(),
          });
        const candidate = evidence?.status === 'accepted' ? buildUpdatedOauthRecord({
          now, record: refreshRecord,
          next: { ...refreshRecord.oauth, expiresAt: refreshRecord.expiresAt, raw: evidence.raw,
            providerAccountId: evidence.providerAccountId, providerEmail: evidence.providerEmail },
        }) : null;
        if (!candidate || candidate.kind !== 'oauth' || !readConnectedServiceCredentialOrganizationId(candidate)) {
          if (evidence) logger.infoFile('[connected-services] Provider credential context was not attested', {
            serviceId: binding.serviceId, profileId: binding.profileId, status: evidence.status,
          });
          return {
            status: 'not_needed', credential: refreshRecord, credentialRevision: leasedSource.credentialRevision,
            mutationKind: 'provider_context',
            diagnostic: buildRefreshDiagnostic({ binding, reason: options.reason, status: 'not_needed',
              expiresAt: refreshRecord.expiresAt, now, refreshWindowMs: this.params.refreshWindowMs }),
          };
        }
        refreshed = { ...candidate.oauth, expiresAt: candidate.expiresAt };
      } else refreshed = await refreshConnectedAccountOauthTokens({
        serviceId: binding.serviceId,
        refreshToken: (pending ?? refreshRecord).oauth.refreshToken,
        expectedProviderAccountId: refreshRecord.oauth.providerAccountId,
        now,
      });
    } catch (error) {
      if (providerContextOnly) {
        logger.infoFile('[connected-services] Provider credential context lookup failed', {
          serviceId: binding.serviceId, profileId: binding.profileId,
        });
        return {
          status: 'not_needed', credential: refreshRecord, credentialRevision: leasedSource.credentialRevision,
          mutationKind: 'provider_context',
          diagnostic: buildRefreshDiagnostic({ binding, reason: options.reason, status: 'not_needed',
            expiresAt: refreshRecord.expiresAt, now, refreshWindowMs: this.params.refreshWindowMs }),
        };
      }
      const refreshError = error instanceof ConnectedServiceOauthRefreshError ? error : null;
      const category = refreshError?.category ?? 'unknown';
      const reauthRequired = isReauthRequiredFailure(category);
      if (pending && reauthRequired) this.forgetUndeliveredRotation(binding);
      if (!reauthRequired && (
        isCredentialHealthReprobe || (pending && (
          currentReprobe?.credentialRevision === leasedSource.credentialRevision
          || await this.credentialHealthRequiresReconnect(binding, options, true)
        ))
      )) {
        // A transient renewal failure must preserve reconnect health, including when
        // the pushed projection predates the latch for the revision under the lease.
        return {
          status: 'blocked_by_credential_health',
          credential: null,
          credentialRevision: leasedSource.credentialRevision,
          diagnostic: buildRefreshDiagnostic({
            binding,
            reason: options.reason,
            status: 'blocked_by_credential_health',
            category,
            providerStatus: refreshError?.status,
            providerErrorCode: refreshError?.providerErrorCode,
            expiresAt,
            now,
            refreshWindowMs: this.params.refreshWindowMs,
          }),
        };
      }
      return {
        status: 'refresh_failed',
        credential: null,
        credentialRevision: leasedSource.credentialRevision,
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'refresh_failed',
          category,
          providerStatus: refreshError?.status,
          providerErrorCode: refreshError?.providerErrorCode,
          expiresAt,
          now,
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    } finally {
      clearInterval(renewalTimer);
      await renewalInFlight;
    }
    const next = {
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken,
      idToken: refreshed.idToken,
      scope: refreshed.scope,
      tokenType: refreshed.tokenType,
      providerAccountId: refreshed.providerAccountId,
      providerEmail: refreshed.providerEmail,
      raw: refreshed.raw,
      expiresAt: refreshed.expiresAt,
    };

    const updated = resumed ?? buildUpdatedOauthRecord({
      now,
      record: refreshRecord,
      next,
    });
    if (!providerContextOnly && updated.kind === 'oauth') {
      this.retainUndeliveredRotation(binding, refreshRecord.oauth.refreshToken, updated);
    }
    if (!leaseAuthority) {
      return {
        status: 'lease_not_acquired',
        credential: null,
        credentialRevision: leasedSource.credentialRevision,
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'lease_not_acquired',
          expiresAt: leasedExpiresAt,
          now: this.params.now(),
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    }
    const persisted = await persistRefreshedCredential({
      api: this.params.api,
      credentials: this.params.credentials,
      binding,
      source: leasedSource,
      updated,
      refreshLeaseOwnerId: lease.ownerId ?? ownerId ?? machineId,
    });
    if (persisted && 'error' in persisted) {
      const current = await readCredentialForRefresh({
        api: this.params.api,
        credentials: this.params.credentials,
        binding,
      });
      if (current) {
        const confirmedAfterConflict = this.confirmObservedRotation(binding, current, options);
        if (confirmedAfterConflict) return await confirmedAfterConflict;
      }
      const stillPending = current && this.resolveUndeliveredRotation(binding, current);
      return {
        status: 'lease_not_acquired',
        credential: stillPending ? null : current?.record ?? null,
        ...(current?.revisionSemantics === 'revisioned'
          ? { credentialRevision: current.credentialRevision }
          : {}),
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'lease_not_acquired',
          expiresAt: current ? this.resolveExpiresAtForSource(current) : null,
          now: this.params.now(),
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    }
    this.forgetUndeliveredRotation(binding);
    const settledSource = await readCredentialForRefresh({
      api: this.params.api,
      credentials: this.params.credentials,
      binding,
    });
    if (
      !persisted
      || !settledSource
      || settledSource.revisionSemantics !== 'revisioned'
      || settledSource.credentialRevision !== persisted.credentialRevision
      || !isDeepStrictEqual(settledSource.record, updated)
    ) {
      return {
        status: 'lease_not_acquired',
        credential: settledSource?.record ?? null,
        ...(settledSource?.revisionSemantics === 'revisioned'
          ? { credentialRevision: settledSource.credentialRevision }
          : {}),
        diagnostic: buildRefreshDiagnostic({
          binding,
          reason: options.reason,
          status: 'lease_not_acquired',
          expiresAt: settledSource ? this.resolveExpiresAtForSource(settledSource) : null,
          now: this.params.now(),
          refreshWindowMs: this.params.refreshWindowMs,
        }),
      };
    }
    return await this.confirmStoredRefresh(binding, settledSource, {
      reason: options.reason,
      providerContextOnly,
      rotationObservedAt: updated.updatedAt,
    });
  }

  private confirmObservedRotation(
    binding: BoundProfile,
    source: ConnectedServiceCredentialSource,
    options: Readonly<{ reason: ConnectedServiceRefreshReason; refusedCredential?: RefusedRuntimeCredential }>,
  ): Promise<ConnectedServiceCredentialRefreshResult> | null {
    const rotation = this.undeliveredRotations.get(bindingKey(binding))?.updated;
    if (!rotation || source.revisionSemantics !== 'revisioned' || source.record.kind !== 'oauth'
      || source.record.oauth.refreshToken !== rotation.oauth.refreshToken
      || !isUsableUntil(this.resolveExpiresAtForSource(source), this.params.now())
      || isRefusedCredential(source, source.record, options.refusedCredential)) return null;

    // The relay committed the write. Send the same evidence and credential as an acknowledged save.
    this.forgetUndeliveredRotation(binding);
    return this.confirmStoredRefresh(binding, source, {
      reason: options.reason,
      rotationObservedAt: rotation.updatedAt,
    });
  }

  private async confirmStoredRefresh(
    binding: BoundProfile,
    source: Extract<ConnectedServiceCredentialSource, { revisionSemantics: 'revisioned' }>,
    options: Readonly<{
      reason: ConnectedServiceRefreshReason;
      providerContextOnly?: boolean;
      rotationObservedAt: number;
    }>,
  ): Promise<ConnectedServiceCredentialRefreshResult> {
    if (!options.providerContextOnly) await clearRegisteredGroupMemberRuntimeStateWithPositiveEvidence({
      api: this.params.api,
      runtimeRegistry: this.runtimeRegistry,
      binding,
      evidence: { kind: 'credential_refresh', observedAtMs: options.rotationObservedAt },
    });
    return {
      status: 'refreshed',
      credential: source.record,
      credentialRevision: source.credentialRevision,
      ...(options.providerContextOnly ? { mutationKind: 'provider_context' as const } : {}),
      diagnostic: buildRefreshDiagnostic({
        binding,
        reason: options.reason,
        status: 'refreshed',
        expiresAt: this.resolveExpiresAtForSource(source),
        now: this.params.now(),
        refreshWindowMs: this.params.refreshWindowMs,
      }),
    };
  }

  private async waitForContendedRefresh(
    binding: BoundProfile,
    source: ConnectedServiceCredentialSource,
    leaseUntil: number,
    now: number,
    options: Readonly<{ reason: ConnectedServiceRefreshReason; refusedCredential?: RefusedRuntimeCredential }>,
  ): Promise<ConnectedServiceCredentialRefreshResult | null> {
    if (options.reason === 'scheduled') return null;
    if (source.record.kind !== 'oauth') return null;
    const waitMaxMs = typeof this.params.leaseContentionWaitMaxMs === 'number'
      && Number.isFinite(this.params.leaseContentionWaitMaxMs)
      ? Math.max(0, Math.trunc(this.params.leaseContentionWaitMaxMs))
      : 0;
    if (waitMaxMs <= 0) return null;

    const currentNow = this.params.now();
    const waitMs = Math.min(waitMaxMs, Math.max(0, Math.trunc(leaseUntil - currentNow)));
    if (waitMs > 0) {
      await (this.params.sleepMs ?? defaultSleepMs)(waitMs);
    }

    const observedSource = await readCredentialForRefresh({
      api: this.params.api,
      credentials: this.params.credentials,
      binding,
    });
    if (
      !observedSource
      || observedSource.revisionSemantics !== 'revisioned'
      || observedSource.record.kind !== 'oauth'
    ) return null;
    const confirmedAfterWait = this.confirmObservedRotation(binding, observedSource, options);
    if (confirmedAfterWait) return await confirmedAfterWait;
    // Changed context around a spent refresh token is no login another daemon renewed.
    if (this.resolveUndeliveredRotation(binding, observedSource)
      || isRefusedCredential(observedSource, observedSource.record, options.refusedCredential)) return null;
    const observedExpiresAt = observedSource.mode === 'plain'
      ? observedSource.record.expiresAt
      : observedSource.metadata.expiresAt ?? observedSource.record.expiresAt;
    if (!isChangedUsableOauthCredentialRevision({
      before: source.record,
      after: observedSource.record,
      authoritativeExpiresAt: observedExpiresAt,
      now: this.params.now(),
    })) return null;
    return {
      status: 'refreshed',
      credential: observedSource.record,
      credentialRevision: observedSource.credentialRevision,
      diagnostic: buildRefreshDiagnostic({
        binding,
        reason: options.reason,
        status: 'refreshed',
        expiresAt: observedExpiresAt,
        now: this.params.now(),
        refreshWindowMs: this.params.refreshWindowMs,
      }),
    };
  }

  private async rematerializeTargetsForBinding(binding: BoundProfile): Promise<ReadonlyArray<SpawnTarget>> {
    return (await this.rematerializeTargetsForBindingDetailed(binding)).rematerializedTargets;
  }

  private async rematerializeTargetsForBindingAfterRefresh(binding: BoundProfile): Promise<RematerializedTargetsResult> {
    const key = bindingKey(binding);
    const existing = this.inFlightRefreshRematerializations.get(key);
    if (existing) return await existing;

    const promise = this.rematerializeTargetsForBindingDetailed(binding);
    this.inFlightRefreshRematerializations.set(key, promise);
    try {
      return await promise;
    } finally {
      if (this.inFlightRefreshRematerializations.get(key) === promise) {
        this.inFlightRefreshRematerializations.delete(key);
      }
    }
  }

  private settleAuthUpdatedApplication(
    binding: BoundProfile,
    credentialRevision: ConnectedServiceCredentialRevisionV1 | null,
    application: ConnectedServiceAuthUpdatedApplicationResult | void,
  ): void {
    if (!application) return;
    if (credentialRevision && application.appliedRuntimeIdentityKeys.size > 0) {
      this.runtimeRegistry.adoptCredentialRevisionForProfile({
        ...binding,
        credentialRevision,
        runtimeIdentityKeys: application.appliedRuntimeIdentityKeys,
      });
    }
    if (application.applicationFailure) throw application.applicationFailure.cause;
  }

  private async notifyAuthUpdatedForRefreshedBinding(
    binding: BoundProfile,
    credentialRevision: ConnectedServiceCredentialRevisionV1 | null,
    rematerializedTargets: ReadonlyArray<SpawnTarget>,
  ): Promise<void> {
    if (listSessionAuthUpdatedTargets(rematerializedTargets).length === 0 || !this.params.onAuthUpdated) return;
    const key = bindingKey(binding);
    const existing = this.inFlightRefreshAuthUpdatedNotifications.get(key);
    if (existing) {
      return await existing;
    }

    const promise = this.notifyAuthUpdatedTargets(binding, credentialRevision, rematerializedTargets);
    this.inFlightRefreshAuthUpdatedNotifications.set(key, promise);
    try {
      return await promise;
    } finally {
      queueMicrotask(() => {
        if (this.inFlightRefreshAuthUpdatedNotifications.get(key) === promise) {
          this.inFlightRefreshAuthUpdatedNotifications.delete(key);
        }
      });
    }
  }

  private async notifyAuthUpdatedTargets(
    binding: BoundProfile,
    credentialRevision: ConnectedServiceCredentialRevisionV1 | null,
    rematerializedTargets: ReadonlyArray<SpawnTarget>,
  ): Promise<void> {
    const affectedTargets = listSessionAuthUpdatedTargets(rematerializedTargets);
    if (affectedTargets.length === 0) return;
    const application = await this.params.onAuthUpdated?.({
      binding,
      affectedTargets,
      credentialRevision,
      trigger: 'refresh_triggered_restart',
    });
    this.settleAuthUpdatedApplication(binding, credentialRevision, application);
  }

  private async rematerializeTargetsForBindingDetailed(
    binding: BoundProfile,
    targets: ReadonlyArray<SpawnTarget> = this.runtimeRegistry.listRefreshTargets(),
    delivery?: Readonly<{ signal?: AbortSignal; isCurrent?: () => boolean }>,
  ): Promise<RematerializedTargetsResult> {
    const affected = targets.filter((target) =>
      target.bindings.some((b) => b.serviceId === binding.serviceId && b.profileId === binding.profileId),
    );
    const rematerialized: SpawnTarget[] = [];
    const failed: RematerializedTargetFailure[] = [];
    for (const rawTarget of affected) {
      delivery?.signal?.throwIfAborted();
      if (delivery?.isCurrent?.() === false) break;
      // SHARED group homes are owned by the group's CURRENT canonical active profile. Rewrite them
      // from canonical state only — a spawn-time selection snapshot may be stale (deferred switch,
      // respawn with old env), and snapshot-based rewrites make concurrent sessions clobber each
      // other's account token in the shared home. Fail closed when canonical state is unreadable.
      // Read it for each target: handing out takes minutes with many sessions, and a group that
      // moves meanwhile would otherwise make every remaining target look superseded.
      const target = await canonicalizeTargetSelectionsForRematerialization({
        target: rawTarget,
        credentialServiceId: binding.serviceId,
        resolveCanonicalGroupState: async (input) =>
          await this.refreshCanonicalGroupStateForRefresh(input, this.params.now(), delivery?.signal),
      });
      if (target === null) continue;
      if (target === undefined) {
        failed.push({
          target: rawTarget,
          binding,
          diagnostic: {
            code: 'canonical_group_state_unavailable',
            providerId: rawTarget.agentId,
            severity: 'blocking',
            serviceId: binding.serviceId,
            reason: 'Canonical connected-service group state blocked credential distribution.',
            credentialRefreshFailure: {
              category: 'unknown',
              providerErrorCode: 'canonical_group_state_unavailable',
            },
          },
        });
        logger.warn('[DAEMON RUN] Skipping connected-service rematerialization; canonical group state unavailable', {
          serviceId: binding.serviceId,
          profileId: binding.profileId,
          agentId: rawTarget.agentId,
          pid: rawTarget.pid,
        });
        continue;
      }
      const resolvedCredentials = await resolveConnectedServiceCredentialsWithRevisions({
        credentials: this.params.credentials,
        api: this.params.api,
        bindings: target.bindings,
      });
      delivery?.signal?.throwIfAborted();
      if (delivery?.isCurrent?.() === false) break;
      const records = new Map(Array.from(resolvedCredentials, ([serviceId, resolved]) => [serviceId, resolved.record] as const));
      const materialized = await materializeConnectedServicesForSpawn({
        agentId: target.agentId,
        materializationKey: target.materializationKey,
        // RD-MAT-6: without the identity the root resolver sha256-hashes the key into an orphan
        // root the session never reads; thread the identity so refresh-driven rematerialization
        // applies fresh credentials to the LIVE `<baseDir>/<csm_*>/<agentId>` root.
        connectedServiceMaterializationIdentityV1: resolveSpawnTargetMaterializationIdentity(target),
        // RD-MAT-6: without the session directory, Claude workspace-trust projection falls back to
        // the daemon's cwd instead of the session's project directory.
        sessionDirectory: target.sessionDirectory,
        activeServerDir: this.params.activeServerDir,
        baseDir: this.params.baseDir,
        recordsByServiceId: records,
        accountSettings: this.params.accountSettingsProvider?.() ?? null,
        processEnv: this.params.processEnv ?? process.env,
        ...(delivery?.signal ? { signal: delivery.signal } : {}),
        validateGroupMutationCurrentness: createConnectedServiceGroupMutationCurrentnessValidator({
          api: this.params.api,
          credentials: this.params.credentials,
        }),
        ...(target.selectionsByServiceId.size > 0
          ? { selectionsByServiceId: buildResolvedSelectionsForTarget(target, resolvedCredentials) }
          : {}),
      });
      const blockingDiagnostics = collectBlockingConnectedServicesMaterializationDiagnostics(materialized?.diagnostics);
      if (blockingDiagnostics.length > 0) {
        const primaryDiagnostic = blockingDiagnostics[0]!;
        const affectedBinding = target.bindings.find((candidate) => candidate.serviceId === primaryDiagnostic.serviceId)
          ?? target.bindings.find((candidate) => candidate.serviceId === binding.serviceId)
          ?? binding;
        await persistCredentialHealthForMaterializationFailure({
          api: this.params.api,
          binding: affectedBinding,
          diagnostic: primaryDiagnostic,
          now: this.params.now(),
        });
        failed.push({
          target,
          binding: affectedBinding,
          diagnostic: primaryDiagnostic,
        });
        logger.warn('[DAEMON RUN] Connected-service rematerialization blocked; skipping auth-update restart', {
          serviceId: affectedBinding.serviceId,
          profileId: affectedBinding.profileId,
          agentId: target.agentId,
          materializationCode: primaryDiagnostic.code,
          reason: primaryDiagnostic.reason ?? null,
        });
        continue;
      }
      rematerialized.push(target);
    }
    return {
      affectedTargets: affected,
      rematerializedTargets: rematerialized,
      failedTargets: failed,
    };
  }
}
