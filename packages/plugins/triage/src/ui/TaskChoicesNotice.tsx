import * as React from 'react';
import { Stack, Status, Text, usePluginTheme, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import { HappierTaskChoiceList, HappierTaskChoiceRow } from '@happier-dev/plugin-ui/components';
import { formatTriageTimestampV1 } from '@happier-dev/triage-protocol/v1';

import type { IssueTaskFacts } from '../internalTasks/source.js';
import { TRIAGE_SEVERAL_TASKS_COPY_V1 } from './list/bulkSessionOutcome.js';
import { useIssueTaskStates } from './useIssueTaskStates.js';

/** The words stand as far from the box as in the plan card (`PlanTaskSave`). */
const CHOICES = Object.freeze({ gap: 10 });

export type TriageTaskChoiceNoticeItemV1 = Readonly<{ id: string; title: string; facts?: IssueTaskFacts; open(): void }>;

/** Tasks taken from one issue share its title: the state, who worked on it and when tell them apart. */
export function TriageTaskChoicesNotice({ tasks, question }: Readonly<{
  tasks: readonly TriageTaskChoiceNoticeItemV1[];
  /** Asks for one of them. Without it nothing was started, and a press opens the Task. */
  question?: string;
}>) {
  const text = usePluginTranslation();
  const theme = usePluginTheme();
  const { locale } = useSurfaceContext();
  const { agentOf, wordOf } = useIssueTaskStates(React.useMemo(() => tasks.flatMap(({ facts }) => facts ?? []), [tasks]));
  const nowMs = Date.now();
  const describe = (facts: IssueTaskFacts, when: string) => [
    wordOf(facts),
    agentOf(facts)?.agent?.displayName,
    when,
  ].filter(Boolean).join(' · ');
  const lines = tasks.map(({ facts }) => (
    facts === undefined ? undefined : describe(facts, formatTriageTimestampV1(locale, facts.updatedAt, 'relative', nowMs))));
  return (
    <Stack align="stretch" style={CHOICES}>
      {question !== undefined ? <Text variant="body" value={question} />
        : <Status tone="warning" labelKey={TRIAGE_SEVERAL_TASKS_COPY_V1.key} label={TRIAGE_SEVERAL_TASKS_COPY_V1.fallback} />}
      <HappierTaskChoiceList theme={theme} accessibilityLabel={text('plugins.triage.surface.detail.linkedTasks.many', 'Tasks')}>
        {tasks.map(({ id, title, facts, open }, index) => {
          const line = lines[index];
          // Two that still read the same show exactly when each was created.
          const detail = facts !== undefined && lines.indexOf(line) !== lines.lastIndexOf(line)
            ? describe(facts, formatTriageTimestampV1(locale, facts.createdAt, 'absolute', nowMs))
            : line;
          return <HappierTaskChoiceRow key={id} theme={theme} title={title} detail={detail} onPress={open} />;
        })}
      </HappierTaskChoiceList>
    </Stack>
  );
}
