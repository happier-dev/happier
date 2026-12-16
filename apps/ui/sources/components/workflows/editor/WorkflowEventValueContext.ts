import * as React from 'react';

import { t } from '@/text';
import type { WorkflowValueContext } from './workflowConditionValueOptions';

/** Ephemeral declarations from the mounted trigger owner, shared by Insert, '@' and conditions. */
export const WorkflowEventValueContext = React.createContext<(WorkflowValueContext & Readonly<{
    /** A chosen trigger is not set up yet, so the values it will give cannot be offered. */
    triggerNeedsSetup?: boolean;
}>) | undefined>(undefined);

/** What an empty list of values says while a chosen trigger still needs setting up; otherwise the list speaks for itself. */
export function useWorkflowTriggerSetupNote(): string | undefined {
    return React.useContext(WorkflowEventValueContext)?.triggerNeedsSetup === true ? t('workflows.condition.setUpTriggerForValues') : undefined;
}
