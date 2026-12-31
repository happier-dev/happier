import * as React from 'react';
import { Column, Columns, Divider, Icon, ReturnedArtifactPreview, Row, Stack, Text, useSurfaceContext } from '@happier-dev/plugin-ui';
import { PieceMark } from '@happier-dev/plugin-ui/components';

import { formatTriageDateTime } from '../../triageIntlCache.js';
import type { TriageJobTask } from './jobModel.js';
import type { TriageJobWords } from './jobWords.js';
import type { PhaseCameBackModel } from './phaseCameBackModel.js';

const MARK_PX = 14;
/** Lab 13-8: as many beside each other as keep a sentence readable. */
const PART_WIDTH = 300;
const LIST = Object.freeze({ paddingTop: 10 });
const FACTS = Object.freeze({ paddingTop: 10 });
const LINES = Object.freeze({ gap: 14, paddingTop: 2 });
const PART = Object.freeze({ paddingTop: 12, paddingBottom: 12 });
const MARK = Object.freeze({ paddingTop: 3 });
const GROW = Object.freeze({ flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 });

/** What a finished phase brought back: its pictures, or each finished part in words, and where it stands. */
export function PhaseCameBack({ model, words, onOpen, narrow }: Readonly<{
  model: PhaseCameBackModel;
  words: TriageJobWords;
  onOpen: (task: TriageJobTask) => void;
  narrow: boolean;
}>): React.ReactElement {
  const { text, count } = words;
  const { locale } = useSurfaceContext();
  const choices = model.returned.flatMap(row => row.editions.map(edition => ({
    edition,
    item: {
      title: row.editions.length === 1 ? row.task.title
        : text('plugins.triage.tasks.phaseCameBack.edition', '{name} · Version {version}', { name: row.task.title, version: edition.bodyVersion }),
      say: row.say,
      onOpen: () => onOpen(row.task),
    },
  })));
  const finished = model.finished.length === 0 ? null : <Stack style={LIST}><Columns minColumnWidth={PART_WIDTH} gap="xlarge" rowGap="none">
    {model.finished.map(part => <Column key={part.key}>
      <Divider />
      <Row gap="medium" align="flex-start" style={PART}>
        <Stack style={MARK}><PieceMark state="done" size={MARK_PX} /></Stack>
        <Stack gap="none" style={GROW}>
          <Text variant="body" emphasis="semiBold" value={part.title} />
          {part.say === undefined && part.names.length === 0 ? null : <Text variant="body" tone="secondary" value={part.say ?? part.names.join(', ')} />}
        </Stack>
        {part.count === undefined ? null : <Text variant="meta" tone="secondary"
          value={count('tasks.phaseCameBack.tasks', part.count, { one: '{count} Task', other: '{count} Tasks' })} />}
      </Row>
    </Column>)}
  </Columns></Stack>;

  const lines: { say: string; done: boolean }[] = [];
  const { completion, next } = model;
  if (completion !== undefined) {
    const { done, canceled, lastAt } = completion;
    lines.push({ done: true, say: canceled > 0 ? text('plugins.triage.tasks.phaseCameBack.settled', '{done} done · {canceled} canceled', { done, canceled })
      : lastAt === undefined ? count('tasks.phaseCameBack.done', done, { one: 'Its one Task is done', other: 'All {count} Tasks are done' })
        : count('tasks.phaseCameBack.doneOn', done, { one: 'Its one Task was done on {date}', other: 'All {count} Tasks are done, the last one on {date}' },
          { date: formatTriageDateTime(locale, 'day-month', { day: 'numeric', month: 'long' }, lastAt) }) });
  }
  if (next !== undefined) {
    lines.push({ done: false, say: next.kind === 'started' ? text('plugins.triage.tasks.phaseCameBack.begun', '{name} has begun with it', { name: next.title })
      : text('plugins.triage.tasks.phaseCameBack.canStart', '{name} can start', { name: next.title }) });
  }
  const stands = lines.length === 0 ? null : <Stack gap="small">
    <Text variant="label" emphasis="semiBold" value={text('plugins.triage.stands.label', 'Where it stands')} />
    <Stack style={LINES}>{lines.map(({ say, done }) => <Row key={say} gap="small" align="flex-start">
      <Icon name={done ? 'done' : 'info'} size="small" tone="secondary" />
      <Stack style={GROW}><Text variant="body" value={say} /></Stack>
    </Row>)}</Stack>
  </Stack>;
  const heading = text('plugins.triage.cameBack.title', 'What came back');
  const inWords = <Stack gap="large">{finished}{stands === null ? null : <Stack style={FACTS}>{stands}</Stack>}</Stack>;
  return <Stack gap={model.say === undefined && choices.length > 0 ? 'none' : 'small'}>
    <Text variant="title" value={heading} />
    {model.say === undefined ? null : <Text variant="heading" emphasis="regular" tone="secondary" value={model.say} />}
    {choices.length === 0 ? inWords : <ReturnedArtifactPreview results={choices.map(choice => choice.edition)} fallback={finished ?? undefined} gallery={{
      label: heading,
      items: choices.map(choice => choice.item),
      openLabel: text('plugins.triage.surface.actions.openTask', 'Open the Task'),
      triedHeading: text('plugins.triage.tasks.phaseCameBack.tried', 'What was tried'),
      stands,
      narrow,
    }} />}
  </Stack>;
}
