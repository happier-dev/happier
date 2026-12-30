import * as React from 'react';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { useHeldWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSetsById';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { readCoveredMonth } from './waitingOccurrence';

/** The month a date is about, once the schedule it belongs to is held. */
export function useCoveredMonth(summary: Pick<WorkflowRunSummaryV1, 'origin'>, accountLifetime: ServerAccountScopeLifetime | null): string | null {
    const automationId = summary.origin.kind === 'automation' ? summary.origin.automationId : '';
    const ids = React.useMemo(() => automationId ? [automationId] : [], [automationId]);
    return readCoveredMonth(summary, useHeldWorkflowTriggerSets(ids, accountLifetime).get(automationId));
}
