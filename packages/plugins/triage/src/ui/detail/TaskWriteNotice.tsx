import * as React from 'react';
import { Banner, Button, Row, Stack, Status, usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { TaskWriteResult } from './taskWrite.js';
import { ActionFailureDetails } from '../ActionFailureDetails.js';
import { failedTaskWriteSentence, isTaskVersionConflict, taskRefusalSentence, taskWriteMessage, taskSourceLinkLabel, type TaskWriteMessageContext, type TaskWritePresentationResult } from '../taskWriteMessage.js';

export function TaskWriteFailureDetails({ result, reasonBannerFallback, showReason }: Readonly<{
  result: Exclude<TaskWritePresentationResult, { kind: 'applied' }> | null;
  reasonBannerFallback?: string;
  showReason?: boolean;
}>) {
  if (result === null) return null;
  const code = result.kind === 'refused' ? result.reason : result.failure?.code;
  const requestId = result.requestId ?? (result.kind === 'refused' ? undefined : result.failure?.requestId);
  return <ActionFailureDetails code={code} requestId={requestId} message={result.message} phase={result.phase} effectAttempted={result.effectAttempted}
    details={result.kind === 'refused' ? result.details : undefined}
    detail={result.kind === 'refused' ? undefined : result.failure?.detail} reasonBannerFallback={reasonBannerFallback} showReason={showReason} />;
}

export function TaskWriteNotice({ result, checking, onCheckAgain, sourceUrl, sessionLink, sessionLinkFailure, context }: Readonly<{
  result: TaskWriteResult | null; checking?: boolean; onCheckAgain?(): Promise<unknown>; sourceUrl?: string;
  sessionLink?: 'linked' | 'failed' | 'unknown' | null;
  sessionLinkFailure?: React.ComponentProps<typeof TaskWriteFailureDetails>['result'];
  context?: TaskWriteMessageContext;
}>) {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  if (result === null) return null;
  if (result.kind === 'applied' && (sessionLink === 'failed' || sessionLink === 'unknown')) return <Stack gap="small">
    <Banner tone="warning" title={sessionLink === 'failed' ? text('plugins.triage.tasks.write.createdNotLinked', 'The task was created, but this Session could not be linked.')
      : text('plugins.triage.tasks.write.createdLinkUnknown', 'The task was created. Its Session link is not yet confirmed.')} />
    <TaskWriteFailureDetails result={sessionLinkFailure ?? null} />
  </Stack>;
  // A write that landed is confirmed by the change itself (the value, the row, the draft becoming the task); it is
  // said in one quiet line, never a card. Only a write that needs the reader takes the warning banner.
  if (result.kind === 'applied') return <Status tone="muted" label={taskWriteMessage(text, result, context)} />;
  const { assignment } = result;
  const message = taskWriteMessage(text, { ...result, message: undefined }, context);
  if (result.kind === 'failed' && !assignment?.grantApplied) {
    return <TaskWriteFailureDetails result={{ ...result, message: failedTaskWriteSentence(text, result, context) }} reasonBannerFallback={message} />;
  }
  const conflict = isTaskVersionConflict(result);
  let heading: string | undefined;
  if (assignment !== undefined) {
    const { label: name, grantApplied } = assignment;
    if (result.kind === 'refused') {
      heading = grantApplied
        ? text('plugins.triage.tasks.assignment.grantedNotAssigned', "{name} can now edit this task, but isn't on it yet.", { name })
        : text('plugins.triage.tasks.assignment.notAssigned', "{name} wasn't put on this task.", { name });
    } else if (grantApplied) {
      heading = text('plugins.triage.tasks.assignment.granted', '{name} can now edit this task.', { name });
    }
  }
  const needsAccess = assignment !== undefined && result.kind === 'refused' && result.reason === 'task_share_required';
  const shareFailure = assignment?.shareFailure;
  const reason = !needsAccess ? message : shareFailure != null ? undefined
    : assignment.accessNote ?? (assignment.grantApplied
      ? text('plugins.triage.tasks.assignment.cannotOpen', 'This person can’t open the task yet.') : message);
  return <Stack gap="small">
    <Banner tone="warning" title={heading ?? message} description={heading === undefined || result.kind === 'failed' ? undefined : reason} />
    {conflict ? null : <TaskWriteFailureDetails result={shareFailure ?? result}
      showReason={shareFailure != null || (!needsAccess && taskRefusalSentence(text, result) === undefined)}
      reasonBannerFallback={result.kind === 'failed' ? message : undefined} />}
    {result.kind !== 'uncertain' && !conflict ? null : <Row gap="small" wrap>
      {onCheckAgain === undefined ? null : <Button variant="secondary" size="small" busy={checking} disabled={checking}
        title={text('plugins.triage.tasks.write.checkAgain', 'Check again')} onPress={() => { void onCheckAgain(); }} />}
      {conflict || sourceUrl === undefined ? null : <Button variant="secondary" size="small"
        title={taskSourceLinkLabel(text, context?.sourceName)} onPress={() => host.openExternalLink(sourceUrl)} />}
    </Row>}
  </Stack>;
}
