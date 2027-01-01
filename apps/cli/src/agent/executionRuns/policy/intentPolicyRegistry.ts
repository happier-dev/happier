import type {
  ExecutionRunClass,
  ExecutionRunIntent,
  ExecutionRunIoMode,
  ExecutionRunRetentionPolicy,
  FeatureId,
} from '@happier-dev/protocol';
import { actionInputIssueFailure } from '@happier-dev/protocol/actions/executor/actionInputValidation';

import {
  executionRunStartNotAllowed,
  type ExecutionRunIntentStartPreflightParams,
  type ExecutionRunStartIntentPolicyResult,
} from './executionRunStartPreflight';
import {
  EXECUTION_RUN_INTENT_POLICY_MATRIX, isSafePermissionModeForIntent, type ExecutionRunIntentPermissionModePolicy,
} from '@happier-dev/protocol/execution/runs/index';

export { isSafePermissionModeForIntent };

export type ExecutionRunIntentPolicy = Readonly<{
  intent: ExecutionRunIntent;
  permissionModePolicy: ExecutionRunIntentPermissionModePolicy;
  allowedRetentionPolicies: readonly ExecutionRunRetentionPolicy[];
  allowedRunClasses: readonly ExecutionRunClass[];
  allowedIoModes: readonly ExecutionRunIoMode[];
  usesReviewBoundedTimeoutOverride: boolean;
  requiredFeatureId?: FeatureId;
  startPreflight?: (params: ExecutionRunIntentStartPreflightParams) => Promise<ExecutionRunStartIntentPolicyResult>;
}>;

export const EXECUTION_RUN_INTENT_POLICY_REGISTRY: Readonly<Record<ExecutionRunIntent, ExecutionRunIntentPolicy>> = Object.freeze(
  Object.fromEntries(
    (Object.keys(EXECUTION_RUN_INTENT_POLICY_MATRIX) as ExecutionRunIntent[]).map((intent) => {
      const matrix = EXECUTION_RUN_INTENT_POLICY_MATRIX[intent];
      const policy: ExecutionRunIntentPolicy = {
        intent,
        permissionModePolicy: matrix.permissionModePolicy,
        allowedRetentionPolicies: matrix.allowedRetentionPolicies,
        allowedRunClasses: matrix.allowedRunClasses,
        allowedIoModes: matrix.allowedIoModes,
        usesReviewBoundedTimeoutOverride: intent === 'review',
        ...(intent === 'voice_agent' ? { requiredFeatureId: 'voice.agent' as const } : {}),
      };
      return [intent, policy];
    }),
  ) as Record<ExecutionRunIntent, ExecutionRunIntentPolicy>,
);

export function resolveExecutionRunIntentPolicy(intent: ExecutionRunIntent): ExecutionRunIntentPolicy {
  return EXECUTION_RUN_INTENT_POLICY_REGISTRY[intent];
}

export function resolveExecutionRunStartBoundedTimeoutMs(args: Readonly<{
  policy: Readonly<{
    boundedTimeoutMs?: number | null;
    reviewBoundedTimeoutMs?: number | null;
  }>;
  intent: ExecutionRunIntent;
}>): number | null {
  const intentPolicy = resolveExecutionRunIntentPolicy(args.intent);
  if (intentPolicy.usesReviewBoundedTimeoutOverride && typeof args.policy.reviewBoundedTimeoutMs === 'number') {
    return args.policy.reviewBoundedTimeoutMs;
  }
  return typeof args.policy.boundedTimeoutMs === 'number' ? args.policy.boundedTimeoutMs : null;
}

export function validateExecutionRunStartIntentPolicy(args: Readonly<{
  intent: ExecutionRunIntent;
  permissionMode: string;
  retentionPolicy: ExecutionRunRetentionPolicy;
  runClass: ExecutionRunClass;
  ioMode: ExecutionRunIoMode;
}>): ExecutionRunStartIntentPolicyResult {
  const policy = resolveExecutionRunIntentPolicy(args.intent);

  const constraints = [
    { field: 'retentionPolicy', value: args.retentionPolicy, acceptedValues: policy.allowedRetentionPolicies },
    { field: 'runClass', value: args.runClass, acceptedValues: policy.allowedRunClasses },
    { field: 'ioMode', value: args.ioMode, acceptedValues: policy.allowedIoModes },
  ];
  const issues = constraints.filter(constraint => !constraint.acceptedValues.some(value => value === constraint.value))
    .map(constraint => ({ code: 'invalid_value', path: [constraint.field], acceptedValues: constraint.acceptedValues }));
  if (issues.length > 0) {
    return { ...executionRunStartNotAllowed(`Unsupported ${issues[0]!.path[0]}`),
      details: actionInputIssueFailure(...issues).details };
  }
  if (!isSafePermissionModeForIntent(args.intent, args.permissionMode)) {
    return {
      ok: false,
      error: args.intent === 'review' || args.intent === 'plan' ? 'Reviews and plans run read-only' : 'This Run is read-only',
      errorCode: 'permission_denied',
    };
  }

  return { ok: true };
}
