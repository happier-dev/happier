import * as React from 'react';
import { HappierStatusDot, HappierTextLinkButton, HappierText, Row, Stack, Text, usePluginTheme, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import { formatTriageDateTime } from '../triageIntlCache.js';
import type { AnchoredDiscussionThreadProps } from '@happier-dev/plugin-ui';
import type { TaskStep } from './taskSteps.js';

const STEP_DAY: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' };
const LINE = Object.freeze({ minHeight: 28, columnGap: 10 });
const MARK_COLUMN = Object.freeze({ width: 18, alignItems: 'center' as const });
/** More than this many lines, and only the last three stand open (lab 13-8). */
const LINES_OPEN = 4;
const LAST_LINES = 3;

/** The Task's own Activity rows, for the thread to draw among the comments. */
export function TaskSteps({ steps, children }: Readonly<{
  steps?: readonly TaskStep[] | undefined;
  children: (activity?: AnchoredDiscussionThreadProps['itemActivity']) => React.ReactElement;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const theme = usePluginTheme();
  const { locale } = useSurfaceContext();
  const [all, setAll] = React.useState(false);
  const say = (step: TaskStep): string | null => {
    const date = formatTriageDateTime(locale, 'day-month', STEP_DAY, step.at);
    const you = step.who?.kind === 'you';
    const name = step.who?.kind === 'name' ? step.who.name : undefined;
    switch (step.kind) {
      case 'saved': return step.job === undefined ? text('plugins.triage.tasks.steps.youSaved', '{date}: You saved it', { date })
        : text('plugins.triage.tasks.steps.youSavedWith', '{date}: You saved it with {job}', { date, job: step.job });
      case 'added': return you && step.messages !== undefined ? step.messages === 1
        ? text('plugins.triage.tasks.steps.youMadeFrom.one', '{date}: You made it from a message', { date })
        : text('plugins.triage.tasks.steps.youMadeFrom', '{date}: You made it from {count} messages', { date, count: step.messages })
        : you ? text('plugins.triage.tasks.steps.youAdded', '{date}: You added it', { date })
        : text('plugins.triage.tasks.steps.added', '{date}: Added', { date });
      case 'asked': {
        const to = step.to?.kind === 'name' ? step.to.name : undefined;
        if (step.to?.kind === 'you') return name === undefined ? text('plugins.triage.tasks.steps.youWereAsked', '{date}: You were asked to take it', { date })
          : text('plugins.triage.tasks.steps.askedYou', '{date}: {name} asked you to take it', { date, name });
        if (to === undefined) return null;
        if (you) return text('plugins.triage.tasks.steps.youAsked', '{date}: You asked {to} to take it', { date, to });
        return name === undefined ? text('plugins.triage.tasks.steps.wasAsked', '{date}: {to} was asked to take it', { date, to })
          : text('plugins.triage.tasks.steps.asked', '{date}: {name} asked {to} to take it', { date, name, to });
      }
      case 'taken': return you ? text('plugins.triage.tasks.steps.youTook', '{date}: You took it', { date })
        : name === undefined ? text('plugins.triage.tasks.steps.agentTook', '{date}: An agent took it', { date })
          : text('plugins.triage.tasks.steps.took', '{date}: {name} took it', { date, name });
      case 'returned': return name === undefined ? text('plugins.triage.tasks.steps.agentReturned', '{date}: An agent brought it back', { date })
        : text('plugins.triage.tasks.steps.returned', '{date}: {name} brought it back', { date, name });
      case 'done': return you ? text('plugins.triage.tasks.steps.youDone', '{date}: You moved it to Done', { date })
        : name === undefined ? text('plugins.triage.tasks.steps.done', '{date}: Done', { date })
          : text('plugins.triage.tasks.steps.doneBy', '{date}: {name} moved it to Done', { date, name });
    }
  };
  const lines = steps?.flatMap((step, index) => {
    const words = say(step);
    if (words === null) return [];
    const good = step.kind === 'returned' || step.kind === 'done';
    return [{
      id: `${step.kind}:${step.at}:${index}`,
      at: step.at,
      content: (
        <Row align="center" style={LINE}>
          <Stack gap="none" style={MARK_COLUMN}>
            <HappierStatusDot glyph="check" color={good ? theme.colors.success : theme.colors.secondaryText} size={16} />
          </Stack>
          <Stack grow><Text tone="secondary" value={words} /></Stack>
        </Row>
      ),
    }];
  });
  if (!lines?.length) return children();
  const folded = all || lines.length <= LINES_OPEN ? 0 : lines.length - LAST_LINES;
  const rows = lines.slice(folded);
  const before = folded === 0 ? null : (
    <Row align="center" style={LINE}>
      <HappierTextLinkButton expanded={false} Text={HappierText}
        label={text('plugins.triage.tasks.steps.earlier', '{count} earlier', { count: folded })}
        labelStyle={{ color: theme.colors.secondaryText, lineHeight: LINE.minHeight }}
        hoverColor={theme.colors.text} focusColor={theme.colors.focus}
        onPress={() => { setAll(true); }} />
    </Row>
  );
  return children({
    rows,
    before,
    fallback: <Stack gap="none" testID="triage-task-steps">
      {before}
      {rows.map(row => <React.Fragment key={row.id}>{row.content}</React.Fragment>)}
    </Stack>,
  });
}
