import * as React from 'react';
import { Action, Banner, Button, Form, Icon, Row, Stack, Text, usePluginHostApi, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import { formatTriageTimestampV1 } from '@happier-dev/triage-protocol/v1';

import { useTriagePluralCount } from '../pluralCount.js';
import { taskLeadNoticeTitle, type TriageTaskLeadNoticeFailure } from './useTaskLeadNotice.js';

export const TRIAGE_TASK_PAUSE_TEST_ID_V1 = 'triage-task-pause';
export const TRIAGE_TASK_LEAD_NOTICE_TEST_ID_V1 = 'triage-task-lead-notice';

type PauseControl = Readonly<{
  action: React.ComponentProps<typeof Action.Control>['action'];
  controller: React.ComponentProps<typeof Action.Control>['controller'];
  disabled?: boolean;
}>;

/** A paused Task says so above its story: why, who still works, who paused it, and the way back. */
export function TriageTaskPauseBanner(props: Readonly<{
  at: number;
  limitReached?: boolean;
  reason?: string;
  /** Who paused it; absent while no name is known. */
  byName?: string;
  /** The Task that carries the pause when it is not this one; `null` when the viewer cannot read its title. */
  inheritedFrom?: string | null;
  /** Tasks under this one whose agent is seen working now. */
  working: number;
  /** Absent for a reader who may not change the Task. */
  allow?: PauseControl;
  /** Saves why, which nobody has to give; `false` when it was not saved. Only whoever paused this Task may say it. */
  onSayWhy?: (reason: string) => Promise<boolean>;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const count = useTriagePluralCount();
  const { locale } = useSurfaceContext();
  const when = formatTriageTimestampV1(locale, props.at, 'relative', Date.now());
  const inheritedTitle = props.inheritedFrom == null ? undefined
    : text('plugins.triage.tasks.hold.with', 'Paused with {title}', { title: props.inheritedFrom });
  const title = props.limitReached === true ? text('plugins.triage.tasks.hold.limitReached', 'The limit was reached')
    : inheritedTitle ?? text('plugins.triage.tasks.hold.title', 'New work paused');
  const facts = [
    props.limitReached === true ? inheritedTitle : undefined,
    props.onSayWhy === undefined ? props.reason?.trim() : undefined,
    props.working === 0 ? undefined
      : count('tasks.hold.working', props.working, { one: '{count} is still working', other: '{count} are still working' }),
    props.byName === undefined ? when : `${props.byName}, ${when}`,
  ].filter((fact): fact is string => fact !== undefined && fact !== '');
  const allow = props.allow === undefined ? null
    : <Action.Control action={props.allow.action} controller={props.allow.controller} disabled={props.allow.disabled === true}
      variant="secondary" title={text('plugins.triage.tasks.hold.allow', 'Allow new work')} />;
  const { onSayWhy: sayWhy } = props;
  if (sayWhy !== undefined) return (
    <Stack gap="small" testID={TRIAGE_TASK_PAUSE_TEST_ID_V1}>
      <Row gap="small" align="baseline" wrap>
        <Text variant="label" value={title} />
        <Text variant="meta" tone="secondary" value={facts.join(' · ')} />
      </Row>
      <Row gap="small" align="center">
        <Icon name="pause" tone="secondary" size="small" />
        <Stack grow style={SAY_WHY_STYLE}>
          <Form.TextField presentation="field" label={text('plugins.triage.tasks.hold.reason', 'Say why')}
            placeholder={text('plugins.triage.tasks.hold.reason', 'Say why')} value={props.reason ?? ''} onChange={() => {}}
            onCommit={draft => draft === '' ? props.reason ?? '' : sayWhy(draft)} />
        </Stack>
        {allow}
      </Row>
    </Stack>
  );
  return (
    <Banner tone="info" testID={TRIAGE_TASK_PAUSE_TEST_ID_V1}
      title={title}
      description={facts.join(' · ')}
      {...(allow === null ? {} : { action: allow })} />
  );
}

export function TriageTaskLeadNotice(props: Readonly<{
  failure: TriageTaskLeadNoticeFailure;
  /** The lead's chat, when the page has read it. */
  leadName?: string;
  busy: boolean;
}>): React.ReactElement {
  const text = usePluginTranslation();
  return <Banner tone="info" testID={TRIAGE_TASK_LEAD_NOTICE_TEST_ID_V1}
    title={taskLeadNoticeTitle(text, props.leadName)}
    {...(props.failure.reason === null ? {} : { description: props.failure.reason })}
    action={<Button variant="secondary" busy={props.busy} disabled={props.busy}
      title={text('plugins.triage.tasks.hold.notifyLead', 'Notify lead')} onPress={props.failure.retry} />} />;
}

/** One line of words, never a page-wide box. */
const SAY_WHY_STYLE = Object.freeze({ maxWidth: 360 });

/** Named after the person's own press: whom their pause doesn't reach. The grants are read only then. */
export function TriageTaskPauseShareHint(props: Readonly<{ unfinishedDescendantIds: readonly string[] | undefined }>): React.ReactElement | null {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const [targets, setTargets] = React.useState(props.unfinishedDescendantIds);
  if (targets === undefined && props.unfinishedDescendantIds !== undefined) setTargets(props.unfinishedDescendantIds);
  const [sharedInside, setSharedInside] = React.useState(false);
  React.useEffect(() => {
    if (targets === undefined || targets.length === 0) return;
    const controller = new AbortController();
    const { signal } = controller;
    for (const taskId of targets) {
      void host.executeAction('tasks.internal.grants', { taskId }, { signal }).then(result => {
        if (signal.aborted || result.status !== 'access' || result.grants.length === 0) return;
        setSharedInside(true);
        controller.abort();
      }).catch(() => { /* An unavailable grant leaves the sentence out. */ });
    }
    return () => controller.abort();
  }, [host, targets]);
  return sharedInside ? <Text variant="meta" tone="secondary"
    value={text('plugins.triage.tasks.hold.shared', 'People you gave only one task can still start it.')} /> : null;
}
