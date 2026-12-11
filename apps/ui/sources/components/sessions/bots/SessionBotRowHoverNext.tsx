import * as React from 'react';

import { useSessionNextScheduledRun } from '@/components/sessions/workState/SessionWorkStatePopover';

export type SessionBotRowHoverNextRun = Readonly<{
  title: string;
  when: string;
}>;

export function SessionBotRowHoverNext(
  props: Readonly<{
    homeId: string;
    sessionId: string;
    renderNextRun: (nextRun: SessionBotRowHoverNextRun) => React.ReactElement;
  }>,
): React.ReactElement | null {
  const nextRun = useSessionNextScheduledRun(props.homeId, props.sessionId);
  return nextRun ? props.renderNextRun(nextRun) : null;
}
