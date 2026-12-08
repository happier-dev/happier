import type { ApprovalRequestConflictFieldV1 } from '../actions/actionExecutionResult.js';

type ApprovalCreationIssue = Readonly<{ code: string; path: readonly PropertyKey[]; message: string }>;

export class ApprovalRequestConflict extends Error {
  readonly code = 'approval_request_conflict';
  readonly details?: Readonly<{ mismatches: readonly ApprovalRequestConflictFieldV1[] }>;
  constructor(mismatches?: readonly ApprovalRequestConflictFieldV1[]) {
    super('approval_request_conflict');
    if (mismatches) this.details = { mismatches };
  }
}

export class ApprovalRequestInvalid extends Error {
  readonly code = 'approval_invalid';
  readonly details: Readonly<{ issues: readonly ApprovalCreationIssue[] }>;
  constructor(issues: readonly ApprovalCreationIssue[]) {
    super('approval_invalid');
    // Never include Zod's input, native error objects or the approval payload.
    this.details = { issues: issues.map(({ code, path, message }) => ({ code, path, message })) };
  }
}
