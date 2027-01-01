import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { INTERNAL_TASK_SOURCE_LABEL_V1, INTERNAL_TASK_SOURCE_V1, internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1, type TriageEntryRefV1, type TriageSourceWorkflowSubjectV1 } from '@happier-dev/triage-protocol/v1';
import { sameTriageSourceIdentity } from '../corpus/identity/components.js';
export { INTERNAL_TASK_OWNERSHIP_SCOPE_V1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1 } from '@happier-dev/triage-protocol/v1';

export type TaskResourceAddressV1 = Extract<
  Parameters<PluginUiHostApi['openResource']>[0],
  { kind: 'artifact'; task: unknown }
>['task'];

export function isOutsideTaskSubjectV1(subject: TriageSourceWorkflowSubjectV1 | null | undefined): boolean {
  return subject === 'issue' || subject === 'errorIssue';
}

export const INTERNAL_TASK_CONFIGURE_ACTION_ID_V1 = 'internal/tasks/configure-v1';
export { INTERNAL_TASK_SOURCE_LABEL_V1 } from '@happier-dev/triage-protocol/v1';

/** The built-in source stores its English name; a reader sees it in their own language. Undefined for every other source. */
export function readInternalTaskSourceNameV1(source: TriageEntryRefV1['source'],
  text: (key: string, fallback: string) => string): string | undefined {
  return sameTriageSourceIdentity(source, INTERNAL_TASK_SOURCE_V1)
    ? text('plugins.triage.source.tasks', INTERNAL_TASK_SOURCE_LABEL_V1) : undefined;
}

/** Ordering is private Account data, regardless of shared-task edit access. */
export function isPersonalTaskReferenceV1(ref: TriageEntryRefV1, viewerAccountId?: string): boolean {
  return isInternalTaskReferenceV1(ref) && (ref.collisionScope === 'personal'
    || viewerAccountId !== undefined && internalTaskOwnerAccountIdV1(ref, viewerAccountId) === viewerAccountId);
}
