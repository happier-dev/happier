import { presentActionFailure, type PluginUiActionFailureV1, type PluginUiHeldAction, type PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import type { PluginTranslate } from '@happier-dev/plugin-ui';
import type { TriageSourceFailureV1, TriageTaskWriteResultV1 } from '@happier-dev/triage-protocol/v1';

export type TaskWriteMessageContext = Readonly<{ sourceName?: string; operation: 'create' | 'edit'; target?: string | null; transitionObserved?: boolean }>;

/** UI-only metadata already supplied by a write's producer; never inferred from its code. */
export type TaskWritePresentationResult = TriageTaskWriteResultV1 & Readonly<{
  message?: string;
  requestId?: string;
  phase?: string;
  effectAttempted?: boolean;
}>;

export function taskTransitionFieldsUnconfirmed(text: PluginTranslate): string {
  return text('plugins.triage.tasks.write.transitionFieldsUnconfirmed', 'The status is confirmed. The submitted fields are unconfirmed.');
}

export function isTaskVersionConflict(result: TriageTaskWriteResultV1 | null): boolean {
  return result?.kind === 'refused' && result.reason === 'task_version_conflict';
}

/** A refusal this page can say in one sentence of its own; nothing more general belongs beside it. */
export function taskRefusalSentence(text: PluginTranslate, result: TaskWritePresentationResult): string | undefined {
  if (result.kind !== 'refused') return undefined;
  switch (result.reason) {
    case 'task_share_required': return text('plugins.triage.tasks.write.shareFirst', 'This person can’t edit the Task yet. Share it as “Can edit” first.');
    case 'task_graph_changed': return text('plugins.triage.tasks.write.graphChanged', 'Something about it changed in the meantime. Look at it again first.');
    case 'task_content_unavailable': return text('plugins.triage.tasks.write.contentUnavailable', 'One of the Tasks involved can\u2019t be read on this device.');
    case 'task_version_conflict': return text('plugins.triage.tasks.write.versionConflict', 'This task changed while you were editing.');
    case 'task_dependency_cycle': return text('plugins.triage.tasks.write.dependencyCycle', 'These Tasks would wait for each other, and none of them could start.');
    case 'task_blocker_added_after_start': return text('plugins.triage.tasks.write.blockerAfterStart', 'Work on it has begun, and it goes on. Only what hasn\u2019t begun can wait for something new.');
    case 'task_parent_cycle': return text('plugins.triage.tasks.write.parentCycle', 'A task can\u2019t go inside itself or one of its own sub-tasks.');
    case 'jira/descriptionRequiresJira': return text('plugins.triage.tasks.write.jiraRichNotes', 'Edit these Notes in Jira to preserve their formatting.');
    default: return undefined;
  }
}

/** One presentation for task writes, including releases outside a React translation scope. */
export function taskWriteMessage(text: PluginTranslate, result: TaskWritePresentationResult,
  context?: TaskWriteMessageContext): string {
  let headline: string;
  const refusal = taskRefusalSentence(text, result);
  if (refusal !== undefined) {
    headline = refusal;
  } else if (result.kind === 'uncertain' && context?.transitionObserved === true) {
    headline = taskTransitionFieldsUnconfirmed(text);
  } else if (result.kind === 'uncertain' && context?.sourceName !== undefined) {
    if (context.target != null) headline = text('plugins.triage.tasks.write.uncertainMove',
      '{source} may have moved this task to {target}. Check it before moving it again.', { source: context.sourceName, target: context.target });
    else headline = context.operation === 'create' ? text('plugins.triage.tasks.write.uncertainCreate',
      '{source} may have created this task. Check it before creating another.', { source: context.sourceName })
      : text('plugins.triage.tasks.write.uncertainEdit',
        '{source} may have saved your changes. Check it before saving again.', { source: context.sourceName });
  } else if (result.kind === 'failed' && context?.sourceName !== undefined) {
    headline = sourceWriteFailureSentence(text, result.failure.class, context.sourceName);
  } else {
    headline = text(`plugins.triage.tasks.write.${result.kind}`, result.kind === 'applied' ? 'Saved at the source'
      : result.kind === 'uncertain' ? 'The source may have saved this. Check it before creating or saving again.'
        : result.kind === 'refused' ? 'This change is not available for this task.' : 'The source could not save this change.');
  }
  return result.kind === 'applied' || result.message === undefined ? headline : `${headline} ${result.message}`;
}

/** A source's own answer to a write, by the class it gave. */
export function sourceWriteFailureSentence(text: PluginTranslate, failureClass: TriageSourceFailureV1['class'], source: string): string {
  switch (failureClass) {
    case 'permission': return text('plugins.triage.tasks.write.failedPermission',
      '{source} refused this. The account you signed in with isn’t allowed to change it.', { source });
    case 'authentication': return text('plugins.triage.tasks.write.failedSignIn',
      '{source} refused this. Your sign-in there no longer works, so sign in again.', { source });
    case 'rateLimit': return text('plugins.triage.tasks.write.failedWait', '{source} asks us to wait. Try again in a moment.', { source });
    default: return text('plugins.triage.tasks.write.failedAt', '{source} could not save this change.', { source });
  }
}

/** What the App says when it has no words of its own for the code; a Home that did not answer has them. */
export function failedTaskWriteSentence(text: PluginTranslate, result: Extract<TaskWritePresentationResult, { kind: 'failed' }>,
  context?: TaskWriteMessageContext): string | undefined {
  return result.message ?? (isHomeUnreachable(result) ? undefined : taskWriteMessage(text, result, context));
}

/** The Home did not answer: nothing was sent, and nothing about it needs details. */
export function isHomeUnreachable(result: Exclude<TaskWritePresentationResult, { kind: 'applied' }>): boolean {
  return result.kind === 'failed' && (result.failure?.code === 'server_unreachable' || result.failure?.code === 'home_unreachable');
}

/** Use the same host failure presentation as the Task page and pause form. */
export async function taskWriteNoticeMessage(host: PluginUiHostApi | Pick<PluginUiHeldAction, 'presentActionFailure'>, text: PluginTranslate,
  result: Exclude<TaskWritePresentationResult, { kind: 'applied' }>, context: TaskWriteMessageContext): Promise<string> {
  const fallback = taskWriteMessage(text, result, context);
  if (result.kind !== 'failed' || result.failure?.code === undefined) return fallback;
  const { code, requestId } = result.failure;
  const message = failedTaskWriteSentence(text, result, context);
  const failure: PluginUiActionFailureV1 = { ok: false, errorCode: code,
    ...(message === undefined ? {} : { message }),
    ...((result.requestId ?? requestId) === undefined ? {} : { requestId: result.requestId ?? requestId }),
  };
  return await presentedFailureWords(host, failure) ?? fallback;
}

/** The host's sentence for a failure and what to do about it; null when it has only a code. */
export async function presentedFailureWords(host: PluginUiHostApi | Pick<PluginUiHeldAction, 'presentActionFailure'>,
  failure: PluginUiActionFailureV1): Promise<string | null> {
  const presentation = await ('version' in host ? presentActionFailure(host, failure) : host.presentActionFailure(failure)).catch(() => null);
  if (presentation?.reason == null || presentation.reason === failure.errorCode) return null;
  return [presentation.reason, presentation.nextStep].filter(line => line != null).join(' ');
}

export function taskSourceLinkLabel(text: PluginTranslate, sourceName?: string): string {
  return sourceName === undefined ? text('plugins.triage.tasks.write.openSource', 'Open source')
    : text('plugins.triage.tasks.write.openInSource', 'Open in {source}', { source: sourceName });
}
