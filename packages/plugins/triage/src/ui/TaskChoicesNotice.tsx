import * as React from 'react';
import { Item, ItemGroup, Stack, Status, usePluginTranslation, useSessionStates, useSurfaceContext } from '@happier-dev/plugin-ui';
import { formatTriageTimestampV1, presentTriageStatusWordV1 } from '@happier-dev/triage-protocol/v1';

import { internalTaskStateV1, type IssueTaskFacts } from '../internalTasks/source.js';
import { TRIAGE_SEVERAL_TASKS_COPY_V1 } from './list/bulkSessionOutcome.js';

export type TriageTaskChoiceNoticeItemV1 = Readonly<{ id: string; title: string; facts?: IssueTaskFacts; open(): void }>;

/** Tasks taken from one issue share its title: the state, who worked on it and when tell them apart. */
export function TriageTaskChoicesNotice({ tasks }: Readonly<{ tasks: readonly TriageTaskChoiceNoticeItemV1[] }>) {
  const text = usePluginTranslation();
  const { locale } = useSurfaceContext();
  const sessionIds = React.useMemo(
    () => [...new Set(tasks.flatMap(({ facts }) => facts?.sessionId ?? []))], [tasks]);
  const { sessions } = useSessionStates(sessionIds, { includeActivity: false });
  const nowMs = Date.now();
  const describe = (facts: IssueTaskFacts, when: string) => [
    presentTriageStatusWordV1(internalTaskStateV1(facts.state).nativeLabel, text),
    facts.sessionId === undefined ? undefined : sessions.get(facts.sessionId)?.state?.agent?.displayName,
    when,
  ].filter(Boolean).join(' · ');
  const lines = tasks.map(({ facts }) => (
    facts === undefined ? undefined : describe(facts, formatTriageTimestampV1(locale, facts.updatedAt, 'relative', nowMs))));
  return (
    <Stack gap="xsmall" align="stretch">
      <Status tone="warning" labelKey={TRIAGE_SEVERAL_TASKS_COPY_V1.key} label={TRIAGE_SEVERAL_TASKS_COPY_V1.fallback} />
      <ItemGroup accessibilityLabel={text('plugins.triage.surface.detail.linkedTasks.many', 'Tasks')}>
        {tasks.map(({ id, title, facts, open }, index) => {
          const line = lines[index];
          // Two that still read the same show exactly when each was created.
          const detail = facts !== undefined && lines.indexOf(line) !== lines.lastIndexOf(line)
            ? describe(facts, formatTriageTimestampV1(locale, facts.createdAt, 'absolute', nowMs))
            : line;
          return (
            <Item key={id} title={title} {...(detail === undefined ? {} : { subtitle: detail })}
              accessibilityLabel={detail === undefined ? title : `${title}, ${detail}`} onPress={open} />
          );
        })}
      </ItemGroup>
    </Stack>
  );
}
