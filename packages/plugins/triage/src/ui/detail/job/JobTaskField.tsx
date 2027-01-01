import * as React from 'react';
import { Button, Form, RelationList, Row, Stack, Surface, Text, usePluginUiFocusTarget, useSurfaceContext } from '@happier-dev/plugin-ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { useTriagePickerSnapshot } from '../../../composer/entryPicker.js';
import { projectTriagePickerCorpusFacts } from '../../../composer/pickerFacts.js';
import { buildTriagePickerView, type TriagePickerRowV1 } from '../../../composer/pickerModel.js';
import { isInternalTaskReferenceV1 } from '../../../internalTasks/identity.js';
import { planTriageListContinuationV1 } from '../../list/continuation.js';
import { TriageSourceMark } from '../../list/sourceMark.js';
import { TriageTaskChoicesNotice } from '../../TaskChoicesNotice.js';
import type { TriageTaskChoiceNoticeItemV1 } from '../../../sessions/entrySessionStartController.js';
import { useTriageListWindow } from '../../window/useTriageListWindow.js';
import { resolveTriageSourceWorkflowSubjectV1 } from '../sourceSurface.js';
import type { TriageJobWords } from './jobWords.js';

type FieldProps = Readonly<{
  label: string; value: string; submit: string; cancel: string; ready: boolean;
  leading?: React.ReactNode;
  focusTarget?: React.ComponentProps<typeof Form.TextField>['focusTarget'];
  onChange: (value: string) => void; onSubmit: () => void; onCancel: () => void;
}>;

function FieldRow(props: FieldProps): React.ReactElement {
  const submit = () => { if (props.ready) props.onSubmit(); };
  return (
    <Row gap="xsmall" align="center">
      <Stack grow><Form.TextField presentation="field" label={props.label} placeholder={props.label} value={props.value} onChange={props.onChange} autoFocus
        {...(props.leading === undefined ? {} : { leading: props.leading })} {...(props.focusTarget === undefined ? {} : { focusTarget: props.focusTarget })}
        onSubmitEditing={submit} onEscape={() => { props.onCancel(); return true; }} /></Stack>
      <Button title={props.cancel} variant="plain" size="small" onPress={props.onCancel} />
      <Button title={props.submit} variant="primary" size="small" disabled={!props.ready} onPress={submit} />
    </Row>
  );
}

/** The one name a phase, or something that is renamed, needs. */
export function TriageJobNameField(props: Readonly<{
  label: string; initial: string; submit: string; cancel: string; busy: boolean; onSubmit: (title: string) => void; onCancel: () => void;
}>): React.ReactElement {
  const [value, setValue] = React.useState(props.initial);
  const title = value.trim();
  return <FieldRow label={props.label} value={value} submit={props.submit} cancel={props.cancel} onChange={setValue} onCancel={props.onCancel}
    ready={title !== '' && title !== props.initial && !props.busy} onSubmit={() => props.onSubmit(title)} />;
}

/** The unfinished Task of this job that an issue already has. */
export type TriageJobIssueTask = Readonly<{ state: string; open: () => void }>;

/**
 * What a new Task of a job is: its own words, or an issue from a connected source. The issues come from the message
 * field's own entry picker, so what is found there is found here, and what isn't becomes an ordinary Task as written.
 */
export function TriageJobTaskField(props: Readonly<{
  busy: boolean; narrow: boolean; words: TriageJobWords;
  inJob: (issue: TriageEntryRefV1) => TriageJobIssueTask | undefined;
  /** Several of the person's own Tasks are about the issue: which one comes into this job. */
  choices: Readonly<{ issue: TriageEntryRefV1; tasks: readonly TriageTaskChoiceNoticeItemV1[] }> | null;
  onChange: () => void;
  onAdd: (title: string, issue?: TriageEntryRefV1) => void;
  onCancel: () => void;
}>): React.ReactElement {
  const { choices, words: { text } } = props;
  const { targetedContributions } = useSurfaceContext();
  const [value, setValue] = React.useState('');
  const [issue, setIssue] = React.useState<TriagePickerRowV1 | null>(null);
  const focusTarget = usePluginUiFocusTarget();
  const title = value.trim();
  const change = (next: string) => {
    setValue(next);
    // Emptied, the field is for something else.
    if (next.trim() === '') setIssue(null);
    props.onChange();
  };
  return (
    <Stack gap="small">
      <FieldRow label={text('plugins.triage.tasks.job.taskName', 'What has to be done?')} value={value} focusTarget={focusTarget}
        submit={text('plugins.triage.tasks.job.add', 'Add')} cancel={text('plugins.triage.tasks.job.cancel', 'Cancel')}
        {...(issue === null ? {} : { leading: (
          <Row gap="xsmall" align="center" style={ISSUE_MARK}>
            <TriageSourceMark source={issue.entryRef.source} pixelSize={14} />
            {issue.identifierLabel === undefined ? null : <Text variant="meta" tone="secondary" value={issue.identifierLabel} numberOfLines={1} />}
          </Row>
        ) })}
        ready={title !== '' && !props.busy && choices === null} onChange={change} onCancel={props.onCancel} onSubmit={() => props.onAdd(title, issue?.entryRef)} />
      {choices !== null ? (
        <TriageTaskChoicesNotice tasks={choices.tasks} question={resolveTriageSourceWorkflowSubjectV1(targetedContributions, choices.issue) === 'pullRequest'
          ? text('plugins.triage.tasks.job.moveWhichPullRequest', 'Several of your tasks are about this pull request. Which one should move here?')
          : text('plugins.triage.tasks.job.moveWhichIssue', 'Several of your tasks are about this issue. Which one should move here?')} />
      ) : title === '' || issue !== null || props.busy ? null : (
        <IssueList query={title} narrow={props.narrow} text={text} inJob={props.inJob} onChoose={row => {
          setIssue(row);
          setValue(row.title);
          focusTarget.focus();
        }} />
      )}
    </Stack>
  );
}

const ISSUES_SHOWN = 7;
const ISSUE_MARK = Object.freeze({ marginRight: 8 });
const LIST_WIDTH = Object.freeze({ width: '100%' as const, maxWidth: 320 });

/** It stands under the field and its buttons, so it never covers them. */
function IssueList(props: Readonly<{
  query: string; narrow: boolean; text: TriageJobWords['text'];
  inJob: (issue: TriageEntryRefV1) => TriageJobIssueTask | undefined;
  onChoose: (row: TriagePickerRowV1) => void;
}>): React.ReactElement | null {
  const { text } = props;
  const window = useTriageListWindow();
  const snapshot = useTriagePickerSnapshot(window);
  const facts = projectTriagePickerCorpusFacts({ snapshot, nowMs: Date.now() });
  const { rows } = buildTriagePickerView({
    facts: { ...facts, rows: facts.rows.filter(row => !isInternalTaskReferenceV1(row.entryRef)) }, query: props.query, attached: [],
  });
  const more = planTriageListContinuationV1({ section: 'entries', state: window.snapshot.loadMore, text });
  if (rows.length === 0 && more.actionLabel === undefined) return null;
  return (
    <Stack {...(props.narrow ? {} : { style: LIST_WIDTH })}>
      <Surface materialRole="floating" padding="small" testID="triage-job-issues">
        <Stack gap="none">
          {rows.length === 0 ? null : <RelationList accessibilityLabel={text('plugins.triage.surface.actions.subject.issue', 'Issues')} entries={rows.slice(0, ISSUES_SHOWN).map(row => {
            const task = props.inJob(row.entryRef);
            const designation = [row.identifierLabel, task?.state].filter(Boolean).join(' · ');
            return { id: row.id, title: row.title, mark: <TriageSourceMark source={row.entryRef.source} pixelSize={14} />,
              ...(designation === '' ? {} : { designation }), onOpen: task === undefined ? () => props.onChoose(row) : task.open };
          })} />}
          {rows.length > ISSUES_SHOWN || more.actionLabel === undefined ? null
            : <Row><Button title={more.actionLabel} busy={more.busy} variant="plain" size="small" onPress={() => window.loadMore()} /></Row>}
        </Stack>
      </Surface>
    </Stack>
  );
}
