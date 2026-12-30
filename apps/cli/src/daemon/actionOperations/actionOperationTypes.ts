import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type {
  ActionOperationCancelV1Response,
  ActionOperationDeclarationV1,
  ActionOperationReentryPolicyV1,
  ActionOperationSnapshotV1,
} from '@happier-dev/protocol/actions/operations/v1';
import type { ProjectSetupConsentFailureDetailsV1 } from '@happier-dev/protocol/actions/projectActionFamily';
import type { MachineElevatedResultV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import { z } from 'zod/mini';
import { ActionApprovalRequestCreatedResultSchema, ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionActorV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { ActionOperationDomainRefV1Schema, ActionOperationObservationV1Schema,
  ActionOperationProgressPhaseV1Schema, ActionOperationProgressStepV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { ExternalSessionOperationAccountAdmission } from '@/session/actions/externalSessions/operationRecordStore';

/** Actual guest continuation outcome, retained privately with its acquisition invocation. */
export type ManagedCreationContinuationResult = ActionExecuteResult;

export type HostActionOperationExecute = (context: Readonly<{
  actionRequestId?: string;
  resumeActionRequest?: true;
  signal: AbortSignal;
  /** Transfer the existing admitted requester lifetime to this invocation's terminal finalizer. */
  retainRequesterOperation?: (authorization: NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>,
    release: () => Promise<void>) => void;
  /** Earlier compatible invocation selected by this host's operation owner. */
  earlierActiveResult?: Promise<ActionExecuteResult>;
  requesterWorkAttributionV1?: import('@happier-dev/protocol/machines/requesterWorkAttributionV1').RequesterWorkAttributionV1;
  operationProgress: Readonly<{ update: (update: ActionOperationProgressUpdate) => void }>;
  operationOwnerUpdate: Readonly<{ update: (update: ActionOperationOwnerUpdate) => void }>;
  operationAcceptance?: ActionExecutorContext['operationAcceptance'];
  operationCancellation?: ActionOperationCancellation;
  operationReview?: ActionOperationReviewContinuation;
  restartUserServices?: RegisterSetupUserServiceRestart;
  settleManagedNativeOperation?: import('@/machines/managed/managedIntentReconciler').ManagedMachineOperationSettlementContext['settleManagedNativeOperation'];
}>) => Promise<ActionExecuteResult>;

/** Native Setup registers its last effect. The receipt owner controls its dispatch and settlement. */
export type SetupRestartJournalAccess = 'readable' | 'denied';
export type RegisterSetupUserServiceRestart = (restart: () => Promise<MachineElevatedResultV1['outcome']>,
  journalAccess?: SetupRestartJournalAccess) => void;

/** Host-only authority captured from the currently admitted cancellation request. */
export type ActionOperationCancellationContext = Readonly<Partial<Pick<RpcHandlerContext,
  'signal' | 'machineAdmission' | 'verifyMachineAdmissionCurrent' | 'requesterSessionBootstrap'
  | 'callerInputAuthorization' | 'originalActionEnvelope' | 'callerAuthority' | 'callerInputConstraints'>> & {
  assertCurrent(): Promise<void>;
  /** Daemon-private capture of this external-operation request, never transported. */
  externalSessionOperationAdmission?: ExternalSessionOperationAccountAdmission;
}>;

export type ActionOperationCancellation = Readonly<{
  onRequest(listener: (context?: ActionOperationCancellationContext) => void | Promise<void>): () => void;
}>;

/** Retained setup-review continuation; the original invocation owns review and re-entry. */
export type ActionOperationSetupDecision = Readonly<{ reviewedEffectDigest: string; skipForInvocation: boolean }>;

export type ActionOperationReviewContinuation = Readonly<{
  waitForResume(details: ProjectSetupConsentFailureDetailsV1, producer?: Readonly<{
    /** Null means the canonical preparation owner has admitted the current effect. */
    review(decision?: ActionOperationSetupDecision): Promise<ProjectSetupConsentFailureDetailsV1 | null>;
  }>): Promise<void>;
}>;

export type ActionOperationScope = ActionOperationSnapshotV1['scope'];
/** Private native-invocation custody, never a public receipt or grant. */
export const DeploymentTokenOperationOriginSchema = z.strictObject({
  serverIdentityId: z.string(),
  credentialId: z.string(),
  environmentId: z.string(),
});
export type DeploymentTokenOperationOrigin = Readonly<z.infer<typeof DeploymentTokenOperationOriginSchema>>;
export type ActionOperationQueryScope = Readonly<{
  accountId: string;
  machineId: string;
  sessionId?: string;
}>;

export type ResolvedTrackedAction = Readonly<{
  actionId: string;
  title: string;
  operation?: ActionOperationDeclarationV1;
  operationReentry?: ActionOperationReentryPolicyV1;
}>;

/** Exact existing host-sink updates; private remote continuations consume this owner. */
export const ActionOperationProgressUpdateSchema = z.strictObject({ label: z.optional(z.string()),
  phase: z.optional(ActionOperationProgressPhaseV1Schema), queueAhead: z.optional(z.number()),
  review: z.optional(z.strictObject({ title: z.string(), destination: z.string() })),
  current: z.optional(z.number()), total: z.optional(z.number()), steps: z.optional(z.readonly(z.array(ActionOperationProgressStepV1Schema))), approval: z.optional(ActionApprovalRequestCreatedResultSchema) });
export type ActionOperationProgressUpdate = Readonly<z.infer<typeof ActionOperationProgressUpdateSchema>>;

export const ActionOperationOwnerUpdateSchema = z.strictObject({ actor: z.optional(z.nullable(ActionActorV1Schema)),
  state: z.optional(z.literal('running')), cancellation: z.optional(z.enum(['supported', 'unsupported'])),
  outcome: z.optional(ActionExecuteResultSchema), progress: z.optional(ActionOperationProgressUpdateSchema),
  domainRef: z.optional(ActionOperationDomainRefV1Schema), observation: z.optional(z.nullable(ActionOperationObservationV1Schema)),
  /** The owner's prepared operand when it differs from the admitted intent (a Move's SOURCE setup review). */
  preparedInput: z.optional(z.unknown()) });
export type ActionOperationOwnerUpdate = Readonly<
  Parameters<NonNullable<ActionExecutorContext['operationOwnerUpdate']>['update']>[0] & { preparedInput?: unknown }
>;

/** A projection of a lifecycle already owned by another domain. No runner or AbortController is created. */
export interface ActionOperationDomainOwner {
  readonly actionIds: readonly string[];
  list(scope: ActionOperationQueryScope): Promise<readonly ActionOperationSnapshotV1[]>;
  get(scope: ActionOperationQueryScope, operationId: string): Promise<ActionOperationSnapshotV1 | null>;
  cancel(scope: ActionOperationQueryScope, operationId: string, context?: ActionOperationCancellationContext): Promise<ActionOperationCancelV1Response | null>;
  refreshSetupReview?(scope: ActionOperationQueryScope, operationId: string, fresh?: boolean): Promise<void>;
  decideSetupReview?(scope: ActionOperationQueryScope, operationId: string,
    workspace: import('@happier-dev/protocol/workspaces/workspaceRefV1').WorkspaceAddressV1,
    phase: 'setup' | 'teardown', decision?: ActionOperationSetupDecision): Promise<ActionOperationSnapshotV1 | null>;
  waitForTerminal?(scope: ActionOperationQueryScope, operationId: string, signal?: AbortSignal,
    options?: Readonly<{ includeSetupReview?: true; includeManagedPrompt?: true; sinceRevision?: number }>): Promise<ActionOperationSnapshotV1 | null>;
  subscribe(input: Readonly<{
    resolveScope(): Promise<ActionOperationQueryScope | null>;
    publishSnapshot(snapshot: ActionOperationSnapshotV1): void;
  }>): () => void;
}
