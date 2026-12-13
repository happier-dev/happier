import * as React from 'react';

import type { WorkflowEventFilter } from './workflowEventFacts';

type EventsFilterState = Readonly<{
  filter: WorkflowEventFilter;
  setFilter: React.Dispatch<React.SetStateAction<WorkflowEventFilter>>;
}>;
const WorkflowEventsFilterContext = React.createContext<EventsFilterState | null>(null);

/** The sidebar and responsive Events page share their mounted view selection. */
export function WorkflowEventsFilterProvider({ children }: React.PropsWithChildren) {
  const [filter, setFilter] = React.useState<WorkflowEventFilter>('all');
  const value = React.useMemo(() => ({ filter, setFilter }), [filter]);
  return <WorkflowEventsFilterContext.Provider value={value}>{children}</WorkflowEventsFilterContext.Provider>;
}

export function useWorkflowEventsFilter(): EventsFilterState {
  const state = React.useContext(WorkflowEventsFilterContext);
  if (!state) throw new Error('Workflow Events requires WorkflowEventsFilterProvider');
  return state;
}
