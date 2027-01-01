import * as React from 'react';
import { Banner, Button, HappierText, HappierTextLinkButton, Row, Stack, Status, usePluginHostApi, usePluginTheme, usePluginTranslation } from '@happier-dev/plugin-ui';
import { TriageTaskWriteResultV1Schema, type TriageEntryLocatorV1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import type { TriageStartEntrySessionResultV1 } from '../../actions/entrySessionProtocol.js';
import { TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1 } from '../../actions/tasksProtocol.js';
import { presentTriageMountedUiActionFailure } from '../mountedActions.js';
import { openTriageLinkedEntry } from '../navigation/openLinkedEntry.js';
import { useLinkedSessionOpen } from './useLinkedSessionOpen.js';

/** Why a Task was not given, in the words of the Task's own refusal. Nothing was sent in any of them. */
const REFUSED: Readonly<Record<string, Readonly<{ key: string; title: string }>>> = Object.freeze({
  task_claimed: { key: 'claimed', title: 'Someone else took this task first. Nothing was sent.' },
  on_hold: { key: 'paused', title: 'New work is paused on this task. Nothing was sent.' },
  task_not_ready: { key: 'waiting', title: 'This task still waits for another one. Nothing was sent.' },
  task_version_conflict: { key: 'changed', title: 'This task changed meanwhile. Nothing was sent. Look at it, then try again.' },
});

export function readTaskTakeRefusalCopyV1(code: string): Readonly<{ labelKey: string; label: string }> | undefined {
  if (code === 'task_review_pending') return { labelKey: 'plugins.triage.status.readyForReview', label: 'Ready for review' };
  const words = REFUSED[code];
  return words === undefined ? undefined : { labelKey: `plugins.triage.tasks.give.refused.${words.key}`, label: words.title };
}

/** Holds the name's place while the sentence is split around it. */
const NAME_PLACE = '\u0000';

/**
 * A Task that builds on another one's branch found none, so nothing began. The other Task opens from its name; the
 * same start goes on from the project's branch, or from one chosen in New Session.
 */
export function TaskBaseNotice(props: Readonly<{
  /** The Task it builds on; without a name the reader may not see it. */
  predecessor: Readonly<{ entryRef: TriageEntryRefV1; name?: string }>;
  /** The branch exists, but not on the computer that was to start. */
  missingOnComputer: boolean;
  recovery?: Readonly<{ useProject(): void; chooseBranch(): void }>;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const theme = usePluginTheme();
  const { entryRef } = props.predecessor;
  const { recovery } = props;
  const name = props.missingOnComputer ? undefined : props.predecessor.name?.trim() || undefined;
  const sentence = (shown: string) => text('plugins.triage.tasks.give.base.none', '“{name}” has no branch to build on. Nothing was sent.', { name: shown });
  const title = props.missingOnComputer
    ? text('plugins.triage.tasks.give.base.notHere', 'The branch this task builds on isn’t on that computer. Nothing was sent.')
    : name === undefined ? text('plugins.triage.tasks.give.base.noneUnnamed', 'The task before this one has no branch to build on. Nothing was sent.')
      : sentence(name);
  const [before = '', after = ''] = name === undefined ? [] : sentence(NAME_PLACE).split(NAME_PLACE);
  const open = async () => {
    const opened = await openTriageLinkedEntry(host, entryRef);
    if (opened.kind === 'refused' && opened.reason === 'unavailable') await presentTriageMountedUiActionFailure(host, opened.error, text);
  };
  return <Banner tone="warning" title={title} actionPlacement="below"
    {...(name === undefined ? {} : { titleContent: <HappierText variant="label" style={{ color: theme.colors.text }}>
      {before}
      <HappierTextLinkButton presentation="prose" label={name} Text={TitleWords} onPress={open}
        labelStyle={{ lineHeight: theme.typography.label.lineHeight, color: theme.colors.text }}
        hoverColor={theme.colors.text} focusColor={theme.colors.focus} />
      {after}
    </HappierText> })}
    {...(recovery === undefined ? {} : { action: <Row gap="small" align="center" wrap>
      <Button size="small" variant="secondary" title={text('plugins.triage.tasks.give.base.useProject', 'Start from the project’s branch')} onPress={recovery.useProject} />
      <Button size="small" variant="plain" title={text('plugins.triage.tasks.give.base.choose', 'Choose a branch…')} onPress={recovery.chooseBranch} />
    </Row> })} />;
}

/** The link in the title's own size and the app's font. */
function TitleWords(props: Pick<React.ComponentProps<typeof HappierText>, 'children' | 'style'>) {
  return <HappierText variant="label" {...props} />;
}

export function readTaskGiveRefusalV1(result: TriageStartEntrySessionResultV1 | undefined): string | null {
  if (result?.type === 'linkPending') return result.takeRefusal ?? null;
  if (result?.type === 'creationFailed' && (result.failureCode === 'task_not_ready' || result.failureCode === 'task_review_pending' || result.failureCode === 'on_hold')) {
    return result.failureCode;
  }
  return null;
}

/** The claim a press made, once its Session has the request; a delivery still to be repeated keeps its own notice. */
export function readTaskGiveClaimV1(result: TriageStartEntrySessionResultV1 | undefined) {
  if (result === undefined || !('taskClaim' in result) || result.taskClaim === undefined
    || ('retryDelivery' in result && result.retryDelivery === true)) return null;
  return result.taskClaim;
}

/**
 * What a press did to a Happier Task, under the row that was pressed: who has it now, with one way back, or why it
 * was not given. A handed-over Task has no Undo: its earlier worker's claim ended, and it can be handed over again.
 */
export function TaskGiveNotice(props: Readonly<{
  result: TriageStartEntrySessionResultV1;
  /** Another worker's attempt was replaced by this press. */
  handedOver: boolean;
  /** The person sent it to a Session that already existed. */
  existing: boolean;
  sessionName: string;
  entry: Readonly<{ entryRef: TriageEntryRefV1; sourceInstanceId: string; lastKnownLocator?: TriageEntryLocatorV1 }>;
  onUndone(): void;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const opener = useLinkedSessionOpen();
  const [undo, setUndo] = React.useState<'ready' | 'busy' | 'undone' | 'refused' | 'failed'>('ready');
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const refusal = readTaskGiveRefusalV1(props.result);
  if (refusal !== null) {
    const words = readTaskTakeRefusalCopyV1(refusal) ?? {
      labelKey: 'plugins.triage.tasks.give.refused.other', label: 'This task could not be given. Nothing was sent.',
    };
    const { result } = props;
    return (
      <Stack gap="small">
        <Banner tone="warning" title={text(words.labelKey, words.label)} />
        {props.existing || result.type !== 'linkPending' ? null : (
          <Row gap="small" align="center" wrap>
            <Button size="small" variant="secondary" busy={opener.busySessionId !== null}
              title={text('plugins.triage.tasks.give.openUnused', 'Open the unused Session')}
              onPress={() => { void opener.open(result.sessionId, result.sessionAddress?.serverId); }} />
            {opener.failedSessionId === null ? null : <Status tone="danger"
              labelKey="plugins.triage.surface.detail.sessionOpenFailed" label="This Session could not be opened." />}
          </Row>
        )}
      </Stack>
    );
  }
  const claim = readTaskGiveClaimV1(props.result);
  if (claim === null) return null;
  if (undo === 'undone') return <Status tone="muted" label={text('plugins.triage.tasks.give.undone', 'Taken back. The task is free again.')} />;
  const release = async () => {
    setUndo('busy');
    try {
      const result = TriageTaskWriteResultV1Schema.parse(await host.executeAction(TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1, {
        v: 1, ...props.entry, transitionId: 'unstarted', expectedVersion: claim.version,
        claim: { kind: 'release', attemptBinding: claim.attempt },
      }));
      if (!mounted.current) return;
      setUndo(result.kind === 'applied' ? 'undone' : result.kind === 'refused' ? 'refused' : 'failed');
      if (result.kind === 'applied') props.onUndone();
    } catch {
      if (mounted.current) setUndo('failed');
    }
  };
  const given = props.handedOver
    ? text('plugins.triage.tasks.give.handedOver', 'Handed over to {session}.', { session: props.sessionName })
    : props.existing ? text('plugins.triage.tasks.give.given', 'Given to {session}.', { session: props.sessionName })
      : text('plugins.triage.tasks.give.started', '{session} started on it.', { session: props.sessionName });
  return (
    <Stack gap="xsmall">
      <Row gap="small" align="center" wrap>
        <Status tone="muted" label={given} />
        {props.handedOver || undo === 'refused' ? null : <Button size="small" variant="plain" busy={undo === 'busy'} disabled={undo === 'busy'}
          title={text('plugins.triage.tasks.give.undo', 'Undo')} onPress={() => { void release(); }} />}
      </Row>
      {undo === 'refused' ? <Status tone="warning" label={text('plugins.triage.tasks.give.undoTooLate', 'It moved on, so this can’t be undone any more.')} />
        : undo === 'failed' ? <Status tone="warning" label={text('plugins.triage.tasks.give.undoFailed', 'This could not be confirmed as undone. Try again.')} /> : null}
    </Stack>
  );
}
