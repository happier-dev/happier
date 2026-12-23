import type { StructuredQuestionAnswersV1 } from '@happier-dev/protocol';

/**
 * Provider-neutral result returned by the canonical permission coordinator.
 *
 * Keep structured user answers and execution-policy amendments on this shared
 * boundary: both are produced by BasePermissionHandler and consumed by ACP
 * adapters without provider-specific recovery casts.
 */
export interface PermissionResult {
  decision: 'approved' | 'approved_for_session' | 'approved_execpolicy_amendment' | 'denied' | 'abort';
  /** Approval came from the permission mode rather than a user decision or tool policy. */
  permissionModeApproval?: true;
  optionId?: string;
  execPolicyAmendment?: Readonly<{
    command: string[];
  }>;
  answers?: StructuredQuestionAnswersV1;
}
