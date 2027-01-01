import * as React from 'react';
import { useSessionStates, usePluginTranslation } from '@happier-dev/plugin-ui';
import { presentTriageStatusWordV1 } from '@happier-dev/triage-protocol/v1';

import { internalTaskStateV1, type IssueTaskFacts } from '../internalTasks/source.js';
import { readTriageStartedTaskGroup, selectAgentState } from './list/useListSessionActivity.js';

/** The state of an issue's Tasks as their rows in the list say it: work its agent has finished is ready for review. */
export function useIssueTaskStates(tasks: readonly IssueTaskFacts[]) {
  const text = usePluginTranslation();
  const sessionIds = React.useMemo(() => [...new Set(tasks.flatMap(({ sessionId }) => sessionId ?? []))], [tasks]);
  const { sessions } = useSessionStates(sessionIds, { includeActivity: false, includeArchivedStop: true, select: selectAgentState });
  const agentOf = ({ sessionId }: IssueTaskFacts) => (sessionId === undefined ? undefined : sessions.get(sessionId)?.state ?? undefined);
  return {
    agentOf,
    wordOf(facts: IssueTaskFacts): string {
      const ready = facts.state === 'started' && facts.atWork === true
        && readTriageStartedTaskGroup(agentOf(facts), facts.readiness) === 'ready_for_review';
      return presentTriageStatusWordV1(internalTaskStateV1(ready ? 'ready_for_review' : facts.state).nativeLabel, text);
    },
  };
}
