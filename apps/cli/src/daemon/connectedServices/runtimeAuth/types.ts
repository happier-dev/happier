import type { ConnectedServiceBindingSelectionV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { UsageLimitRecoveryAdmissionV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { z } from 'zod/mini';
// From Protocol: the SDK's runtime barrel also loads the model price table, which a starting daemon never reads.
import { AGENT_CONNECTED_ACCOUNT_RUNTIME_AUTH_FAILURE_KINDS } from '@happier-dev/protocol/connect/connectedServiceLimitCategory';
import type {
  AgentConnectedAccountProviderOutcomeInputV1,
  AgentConnectedAccountProviderOutcomeTargetV1,
  AgentConnectedAccountProviderOutcomeVerificationResultV1,
  AgentConnectedAccountRuntimeAuthAdapterResultV1,
  AgentConnectedAccountRuntimeAuthFailureKind,
  AgentConnectedAccountRuntimeAuthSelectionV1,
  AgentConnectedAccountRuntimeFailureClassificationV1,
  AgentConnectedAccountRuntimeFailureInputV1,
  AgentSessionRuntimeAuthApplyResult,
  AgentConnectedAccountTransitionVerificationResultV1,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { ConnectedServiceCredentialRecordV1 } from '@happier-dev/plugin-sdk/connected-accounts';
import type {
  ConnectedServiceLimitCategoryV1,
  ProviderAccountUsageQuotaScopeV1,
} from '@happier-dev/protocol';

export const CONNECTED_SERVICE_RUNTIME_AUTH_FAILURE_KINDS =
  AGENT_CONNECTED_ACCOUNT_RUNTIME_AUTH_FAILURE_KINDS;
export type ConnectedServiceRuntimeAuthFailureKind =
  AgentConnectedAccountRuntimeAuthFailureKind;
export function isRuntimeAuthSignInFailure(kind: ConnectedServiceRuntimeAuthFailureKind | null | undefined): boolean {
  return kind === 'auth_expired' || kind === 'refresh_failed';
}

export const ConnectedServiceRuntimeAuthFailureKindSchema = lazyZodSchema(() => z.enum(
  CONNECTED_SERVICE_RUNTIME_AUTH_FAILURE_KINDS,
));

export type ConnectedServiceRuntimeLimitCategory = ConnectedServiceLimitCategoryV1;
export type ConnectedServiceRuntimeQuotaScope = ProviderAccountUsageQuotaScopeV1;
export type ConnectedServiceRuntimeFailureClassification =
  AgentConnectedAccountRuntimeFailureClassificationV1 & Readonly<{
    /** HTTP status from the request owner’s failure cause. */
    httpStatus?: number;
    /** Host association with the exact accepted public runtime issue. */
    runtimeIssueFingerprint?: string | null;
    /** Original observation time carried by the durable retry, including manual wakes. */
    replayedFailureObservedAtMs?: number;
    /** Daemon-owned bounds for probing accounts on the interrupted message. */
    usageLimitRecoveryStartedAtMs?: number;
    allowUnprovenUsageLimitRetry?: boolean;
    /** Declared provider output needs the selected member's quota confirmation. */
    pendingQuotaScope?: 'account';
    /** Job preference supplied by its host and retained across retries. */
    usageLimitRecoveryPreference?: UsageLimitRecoveryAdmissionV1;
    /** Exact durable Pending refusal supplied by the Session host. */
    rejectedInput?: Readonly<{ localId: string; occurredAt: number }>;
  }>;
export type ConnectedServiceRuntimeAuthTargetInput = Readonly<{
  target: Readonly<{ agentId: string; targetId?: string | null }>;
  selection: AgentConnectedAccountRuntimeAuthSelectionV1;
  credential?: ConnectedServiceCredentialRecordV1;
  applySelectedAuthGeneration?: () => Promise<AgentSessionRuntimeAuthApplyResult>;
  readProviderAccount?: () => Promise<unknown>;
  readProviderUsage?: (params?: unknown) => Promise<unknown>;
  nativeHome?: Readonly<{
    readFiles(fileIds: readonly string[]): Promise<Readonly<Record<string, Uint8Array>>>;
    replaceFiles(files: Readonly<Record<string, Uint8Array>>): Promise<void>;
  }>;
  validateCurrentBeforeMutation?: () => Promise<Readonly<
    | { current: true }
    | { current: false; reason: string }
  >>;
}>;
export type ConnectedServiceRuntimeFailureInput =
  AgentConnectedAccountRuntimeFailureInputV1;
export type ConnectedServiceRuntimeAuthAdapterResult =
  AgentConnectedAccountRuntimeAuthAdapterResultV1;
export type ConnectedServiceProviderOutcomeTarget =
  AgentConnectedAccountProviderOutcomeTargetV1;
export type ConnectedServiceProviderOutcomeInput =
  AgentConnectedAccountProviderOutcomeInputV1;
export type ConnectedServiceProviderOutcomeVerificationResult =
  AgentConnectedAccountProviderOutcomeVerificationResultV1;
export type ConnectedServiceAccountTransitionVerificationResult =
  AgentConnectedAccountTransitionVerificationResultV1;
export type ConnectedServiceProviderRuntimeAuthAdapter = Readonly<{
  classifyRuntimeAuthFailure(input: ConnectedServiceRuntimeFailureInput): ConnectedServiceRuntimeFailureClassification | null;
  materializeActiveProfile(input: ConnectedServiceRuntimeAuthTargetInput): Promise<ConnectedServiceRuntimeAuthAdapterResult>;
  canHotApply(input: ConnectedServiceRuntimeAuthTargetInput): ConnectedServiceRuntimeAuthAdapterResult;
  hotApply(input: ConnectedServiceRuntimeAuthTargetInput): Promise<ConnectedServiceRuntimeAuthAdapterResult>;
  verifyActiveAccount?(input: ConnectedServiceRuntimeAuthTargetInput): Promise<ConnectedServiceAccountTransitionVerificationResult>;
  verifyProviderOutcome?(input: ConnectedServiceProviderOutcomeInput): Promise<ConnectedServiceProviderOutcomeVerificationResult>;
  probeQuota?(input: ConnectedServiceRuntimeAuthTargetInput): Promise<ConnectedServiceRuntimeAuthAdapterResult>;
  refreshActiveProfile(input: ConnectedServiceRuntimeAuthTargetInput): Promise<ConnectedServiceRuntimeAuthAdapterResult>;
}>;

// A supplied reader selects the model's binding independently of the Agent's
// sign-in. Null means the model no longer uses this service; undefined means
// its current binding could not be established.
export type ReadRuntimeAuthModelSourceSelection = (
  serviceId: string,
  metadata?: Readonly<Record<string, unknown>> | null,
) => Promise<ConnectedServiceBindingSelectionV2 | null | undefined>;
