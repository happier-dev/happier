import * as React from 'react';
import { Action, Banner, Button, Form, Row, Stack, Text, usePluginHostApi, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import { formatTriageTimestampV1 } from '@happier-dev/triage-protocol/v1';

import { useTriagePluralCount } from '../pluralCount.js';

export const TRIAGE_TASK_PAUSE_TEST_ID_V1 = 'triage-task-pause';

type PauseControl = Readonly<{
  action: React.ComponentProps<typeof Action.Control>['action'];
  controller: React.ComponentProps<typeof Action.Control>['controller'];
  disabled?: boolean;
}>;

/** A paused Task says so above its story: why, who still works, who paused it, and the way back. */
export function TriageTaskPauseBanner(props: Readonly<{
  at: number;
  reason?: string;
  /** Who paused it; absent while no name is known. */
  byName?: string;
  /** The Task that carries the pause when it is not this one; `null` when the viewer cannot read its title. */
  inheritedFrom?: string | null;
  /** Tasks under this one whose agent is seen working now. */
  working: number;
  /** Absent for a reader who may not change the Task. */
  allow?: PauseControl;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const count = useTriagePluralCount();
  const { locale } = useSurfaceContext();
  const when = formatTriageTimestampV1(locale, props.at, 'relative', Date.now());
  const facts = [
    props.reason?.trim(),
    props.working === 0 ? undefined
      : count('tasks.hold.working', props.working, { one: '{count} is still working', other: '{count} are still working' }),
    props.byName === undefined ? when : `${props.byName}, ${when}`,
  ].filter((fact): fact is string => fact !== undefined && fact !== '');
  return (
    <Banner tone="info" testID={TRIAGE_TASK_PAUSE_TEST_ID_V1}
      title={props.inheritedFrom == null ? text('plugins.triage.tasks.hold.title', 'New work paused')
        : text('plugins.triage.tasks.hold.with', 'Paused with {title}', { title: props.inheritedFrom })}
      description={facts.join(' · ')}
      {...(props.allow === undefined ? {} : {
        action: <Action.Control action={props.allow.action} controller={props.allow.controller} disabled={props.allow.disabled === true}
          variant="secondary" title={text('plugins.triage.tasks.hold.allow', 'Allow new work')} />,
      })} />
  );
}

/** Read the owner's descendant grants during the lifetime of this open form. */
export function TriageTaskPauseFormWithShareHint(props: Omit<React.ComponentProps<typeof TriageTaskPauseForm>, 'sharedInside'> & Readonly<{
  ownsTask: boolean;
  unfinishedDescendantIds: readonly string[] | undefined;
}>): React.ReactElement {
  const host = usePluginHostApi();
  const [targets, setTargets] = React.useState(props.unfinishedDescendantIds);
  if (targets === undefined && props.unfinishedDescendantIds !== undefined) setTargets(props.unfinishedDescendantIds);
  const [sharedInside, setSharedInside] = React.useState(false);
  React.useEffect(() => {
    if (!props.ownsTask || targets === undefined || targets.length === 0) return;
    const controller = new AbortController();
    const { signal } = controller;
    for (const taskId of targets) {
      void host.executeAction('tasks.internal.grants', { taskId }, { signal }).then(result => {
        if (signal.aborted || result.status !== 'access' || result.grants.length === 0) return;
        setSharedInside(true);
        controller.abort();
      }).catch(() => { /* An unavailable grant does not delay the form. */ });
    }
    return () => controller.abort();
  }, [host, props.ownsTask, targets]);
  return <TriageTaskPauseForm pause={props.pause} onCancel={props.onCancel} sharedInside={props.ownsTask && sharedInside} />;
}

/** Pausing asks once, for a reason nobody has to give, and says whom the pause does not reach. */
export function TriageTaskPauseForm(props: Readonly<{
  /** Receives the words as typed; an empty reason pauses without one. */
  pause(reason: string): PauseControl;
  /** Whether somebody was given one of the Tasks inside, and so doesn't see the pause above it. */
  sharedInside: boolean;
  onCancel(): void;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const [reason, setReason] = React.useState('');
  const pause = props.pause(reason.trim());
  return (
    <Stack gap="small" testID={`${TRIAGE_TASK_PAUSE_TEST_ID_V1}:form`}>
      <Stack gap="xsmall">
        <Text variant="label" value={text('plugins.triage.tasks.hold.pause', 'Pause new work')} />
        <Text variant="meta" tone="secondary" value={text('plugins.triage.tasks.hold.running', 'Agents already working will finish.')} />
        {props.sharedInside ? <Text variant="meta" tone="secondary"
          value={text('plugins.triage.tasks.hold.shared', 'People you gave only one task can still start it.')} /> : null}
      </Stack>
      <Form.TextField label={text('plugins.triage.tasks.hold.reason', 'Why? (optional)')} value={reason} onChange={setReason} autoFocus
        onEscape={() => { props.onCancel(); return true; }} />
      <Row gap="small" wrap>
        <Action.Control action={pause.action} controller={pause.controller} disabled={pause.disabled === true}
          variant="primary" title={text('plugins.triage.tasks.hold.pause', 'Pause new work')} />
        <Button variant="plain" titleKey="plugins.triage.surface.actions.cancel" title="Cancel" onPress={props.onCancel} />
      </Row>
    </Stack>
  );
}
