import type { ReactElement } from 'react';
import type { TriageEntryRefV1 } from '@happier-dev/plugin-sdk/protocol';
import type { WorkflowRunStartRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';

import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';

export type WorkflowRunsForSubjectProps = Readonly<{
  subject: TriageEntryRefV1;
  /** The selected connection and exact locator from the mounted entry. */
  start?: Omit<NonNullable<WorkflowRunStartRequestV1['subject']>, 'entryRef'>;
}>;

/** Workflow owns the subject's mounted reads and navigation. */
export function WorkflowRunsForSubject(props: WorkflowRunsForSubjectProps): ReactElement | null {
  const host = useOptionalPluginUiPresentationHost();
  if (!host?.renderWorkflowRunsForSubject) return null;
  return <>{host.renderWorkflowRunsForSubject(props)}</>;
}
