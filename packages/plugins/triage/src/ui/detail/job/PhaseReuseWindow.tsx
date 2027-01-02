import * as React from 'react';
import { BrandMark, Button, FlowSheet, Icon, ModalCardFooterActions, Row, Stack, Text, usePluginBrandDisplayNameResolver, useSurfaceContext, type PluginTranslate } from '@happier-dev/plugin-ui';
import { TriageSourceMark } from '../../list/sourceMark.js';
import { useTriagePluralCount } from '../../pluralCount.js';
import { createTriageNameListFormatter } from '../../shell/nameList.js';
import type { PhaseReuseFailure } from './usePhaseReuse.js';
import type { PhaseReuseModel } from './phaseReuse.js';

export const TRIAGE_PHASE_REUSE_TEST_ID_V1 = 'triage-phase-reuse';

/** Lab story 13, `again`: two columns where both keep a readable line, otherwise one below the other. */
const COLUMNS = Object.freeze({ columnGap: 36, rowGap: 20 });
const COLUMN = Object.freeze({ flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0 });
const LINE = Object.freeze({ paddingTop: 8, paddingBottom: 8 });
const MARK = Object.freeze({ paddingTop: 1 });
const GROW = Object.freeze({ flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 });
const KEPT = Object.freeze({ paddingTop: 16 });

/** What the next job takes over from a finished phase, and what it has to be told again. */
export function PhaseReuseWindow({ model, text, busy, kept = false, failure, onClose, onKeep }: Readonly<{
  model: PhaseReuseModel | null;
  text: PluginTranslate;
  busy: boolean;
  /** This phase was kept: the window says where, and only closes. */
  kept?: boolean;
  failure: PhaseReuseFailure | undefined;
  onClose: () => void;
  onKeep: () => void;
}>): React.ReactElement {
  // The window keeps its words while it leaves.
  const [shown, setShown] = React.useState({ model, kept });
  if (model !== null && (shown.model !== model || shown.kept !== kept)) setShown({ model, kept });
  const phase = shown.model;
  const count = useTriagePluralCount();
  return <FlowSheet open={model !== null} onOpenChange={open => { if (!open) onClose(); }} testID={TRIAGE_PHASE_REUSE_TEST_ID_V1}
    title={text('plugins.triage.tasks.job.reuseTitle', '{phase}, for the next time', { phase: phase?.title ?? '' })}
    subtitle={count('tasks.job.reuseSub', phase?.tasks.length ?? 0, {
      one: 'The same Task again, for another project or another year.', other: 'The same Tasks again, for another project or another year.' })}
    footer={shown.kept ? <ModalCardFooterActions>
      <Button title={text('plugins.triage.tasks.job.reuseDone', 'Done')} onPress={onClose} />
    </ModalCardFooterActions> : <ModalCardFooterActions cancel={{ onPress: onClose, bordered: true }}
      cancelLabel={text('plugins.triage.tasks.job.reuseNotNow', 'Not now')} noteIcon="locked"
      note={text('plugins.triage.tasks.job.reusePrivacy', 'Titles and tests go along as written. Look them over for names, prices or keys.')}
      {...(failure === undefined ? {} : { failure })}>
      <Button title={text('plugins.triage.tasks.job.reuseKeep', 'Keep it')} busy={busy} onPress={onKeep} />
    </ModalCardFooterActions>}>
    {phase === null ? null : <PhaseReuseLines model={phase} text={text} kept={shown.kept} />}
  </FlowSheet>;
}

function PhaseReuseLines({ model, text, kept }: Readonly<{ model: PhaseReuseModel; text: PluginTranslate; kept: boolean }>): React.ReactElement {
  const { locale } = useSurfaceContext();
  const count = useTriagePluralCount();
  const brandName = usePluginBrandDisplayNameResolver();
  const list = createTriageNameListFormatter(locale);
  const total = model.tasks.length;
  const one = total === 1;

  const waits = model.waiting > 0 ? count('tasks.job.reuseWaits', model.waiting, {
    one: 'With what waits for what: {count} of them waits for another one', other: 'With what waits for what: {count} of them wait for another one' })
    : one ? text('plugins.triage.tasks.job.reuseWaitsNothing', 'It waits for nothing') : text('plugins.triage.tasks.job.reuseWaitsNone', 'None of them waits for another one');
  const leftOut = model.waitsLeftOut ?? 0;
  // The choice at Start stands last, after the agents that go along by name.
  const counts = [...model.agentCounts].sort((left, right) => Number(left.agent === undefined) - Number(right.agent === undefined) || right.count - left.count);
  const brand = counts.find(({ brandPluginId }) => brandPluginId !== undefined)?.brandPluginId;
  const who = list(counts.map(({ agent, brandPluginId, count: number }) => {
    const name = agent === undefined ? text('plugins.triage.tasks.job.reuseAtStart', 'chosen at Start')
      : (brandPluginId === undefined ? undefined : brandName(brandPluginId)) ?? agent;
    return one ? name : text('plugins.triage.tasks.job.reuseNumber', '{name} {count}', { name, count: number });
  }));
  const tests = model.tasks.flatMap(task => task.howTested === undefined ? [] : [task.howTested]);
  const issues = new Map<string, string[]>();
  for (const { source, label } of model.issues ?? []) issues.set(source, [...issues.get(source) ?? [], label]);
  const people = (model.people ?? []).flatMap(({ name }) => name === null ? [] : [name]);

  return <Stack gap="none">
    <Row wrap gap="none" align="flex-start" style={COLUMNS}>
      <ReuseColumn title={text('plugins.triage.tasks.job.reuseAlong', 'Goes along')}>
        <ReuseLine mark={<Icon name="checklist" size="small" tone="secondary" />}
          title={count('tasks.job.reuseTasks', total, { one: '{count} Task, not begun', other: '{count} Tasks, not begun' })}
          say={leftOut === 0 ? waits : `${waits}. ${count('tasks.job.reuseLeftOut', leftOut, {
            one: "{count} Task waited for something outside this phase. That wait isn't copied.",
            other: "{count} Tasks waited for something outside this phase. Those waits aren't copied." })}`} />
        <ReuseLine mark={brand === undefined ? <Icon name="assigned" size="small" tone="secondary" /> : <BrandMark pluginId={brand} size="small" externallyLabelled />}
          title={one ? text('plugins.triage.tasks.job.reuseWho', 'Who does it') : text('plugins.triage.tasks.job.reuseWhoMany', 'Who does how many')}
          say={capitalized(who, locale)} />
        {tests[0] === undefined ? null : <ReuseLine mark={<Icon name="task" size="small" tone="secondary" />}
          title={one ? text('plugins.triage.tasks.job.reuseTested', 'How it is tested')
            : tests.length === total ? text('plugins.triage.tasks.job.reuseTestedEach', 'How each one is tested') : text('plugins.triage.tasks.job.reuseLooked', 'How the result is looked at')}
          say={tests[0]} />}
      </ReuseColumn>
      <ReuseColumn title={text('plugins.triage.tasks.job.reuseAgain', 'You put in again')}>
        {[...issues].map(([source, labels]) => <ReuseLine key={source} mark={<TriageSourceMark source={{ pluginId: source }} />}
          title={count('tasks.job.reuseIssue', labels.length, { one: 'The issue in {source}', other: 'The issues in {source}' }, { source: brandName(source) ?? source })}
          say={count('tasks.job.reuseIssueStays', labels.length, { one: '{names} stays with this job', other: '{names} stay with this job' }, { names: list(labels) })} />)}
        <ReuseLine mark={<Icon name="folder" size="small" tone="secondary" />} title={text('plugins.triage.tasks.job.reuseProject', 'The project and its folder')}
          say={text('plugins.triage.tasks.job.reuseProjectAny', 'Any project of yours')} />
        {people.length === 0 ? null : <ReuseLine mark={<Icon name="assigned" size="small" tone="secondary" />} title={text('plugins.triage.tasks.job.reusePeople', 'The people')}
          say={count('tasks.job.reusePeopleSee', people.length, { one: '{names} sees it when you share it', other: '{names} see it when you share it' }, { names: list(people) })} />}
      </ReuseColumn>
    </Row>
    {kept ? <Row gap="small" align="flex-start" style={KEPT}>
      <Stack style={MARK}><Icon name="done" size="small" tone="success" /></Stack>
      <Stack style={GROW}><Text variant="body" value={text('plugins.triage.tasks.job.reuseKept', 'Kept in Workflows. Only you see it.')} /></Stack>
    </Row> : null}
  </Stack>;
}

function ReuseColumn({ title, children }: Readonly<{ title: string; children: React.ReactNode }>): React.ReactElement {
  return <Stack gap="xsmall" style={COLUMN}>
    <Text variant="label" emphasis="semiBold" value={title} />
    <Stack gap="none">{children}</Stack>
  </Stack>;
}

function ReuseLine({ mark, title, say }: Readonly<{ mark: React.ReactNode; title: string; say: string }>): React.ReactElement {
  return <Row gap="medium" align="flex-start" style={LINE}>
    <Stack style={MARK}>{mark}</Stack>
    <Stack gap="none" style={GROW}>
      <Text variant="body" emphasis="semiBold" value={title} />
      <Text variant="body" tone="secondary" value={say} />
    </Stack>
  </Row>;
}

function capitalized(words: string, locale: string | undefined): string {
  return words.charAt(0).toLocaleUpperCase(locale) + words.slice(1);
}
