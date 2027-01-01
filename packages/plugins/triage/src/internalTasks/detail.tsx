import * as React from 'react';
import type { RenderContext, RenderSurface } from '@happier-dev/plugin-sdk/ui';
import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { isPluginError, readPluginErrorRequestIdV1, type PluginError } from '@happier-dev/plugin-sdk';
import { TriageDetailSurfaceInputV1Schema, type TriageDetailSurfaceInputV1 } from '@happier-dev/triage-protocol/v1';
import { defineUiSurface, ErrorState, Markdown, Stack, Status, Text, usePluginHostApi, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import { sameTriageSourceIdentity } from '../corpus/identity/components.js';
import { INTERNAL_TASK_SOURCE_V1, isInternalTaskReferenceV1, internalTaskOwnerAccountIdV1 } from './identity.js';
import { readInternalTaskDetailDataV1, withInternalTaskDiscussionQuoteAuthors, withInternalTaskQuotesAtTop } from './detailData.js';
import { presentInternalTaskReadFailure } from './readFailure.js';
import { ActionFailureDetails } from '../ui/ActionFailureDetails.js';
import { diagnoseTriageMountedUiActionFailure } from '../ui/mountedActions.js';
import { TriageDiscussionQuote } from '../ui/detail/discussionQuotes.js';
import { readDiscussionTaskBody } from '../ui/detail/formatDiscussionTaskBody.js';
import { InternalTaskLinks } from './taskLinks.js';

type Task = Extract<PluginActionResultById['tasks.internal.list'], { status: 'ok' }>['todos'][number];

/**
 * A Happier Task's notes and links. The Task's own page draws this itself, with what its read already holds: mounted as a
 * surface of its own it arrived after the page and pushed everything under it down, an open picker included.
 */
export function InternalTaskDetail(context: Pick<RenderContext, 'launchInput' | 'signal'>): React.ReactElement {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const input = React.useMemo(() => {
    const parsed = TriageDetailSurfaceInputV1Schema.safeParse(context.launchInput);
    if (!parsed.success) return null;
    const entryRef = parsed.data.observation.entryRef;
    return sameTriageSourceIdentity(parsed.data.instance.instance.source, INTERNAL_TASK_SOURCE_V1)
      && isInternalTaskReferenceV1(entryRef)
      ? parsed.data : null;
  }, [context.launchInput]);
  const { accountEncryptionMode } = useSurfaceContext();
  const taskId = input?.observation.entryRef.entryId ?? null;
  const collisionScope = input?.observation.entryRef.collisionScope ?? null;
  const taskKey = JSON.stringify([collisionScope, taskId]);
  const ownerAccountId = input === null || collisionScope === 'personal' ? undefined
    : internalTaskOwnerAccountIdV1(input.observation.entryRef, '') ?? undefined;
  const detailData = React.useMemo(() => readInternalTaskDetailDataV1(input?.detailData), [input?.detailData]);
  const admittedDetail = detailData?.state === undefined ? null : detailData;
  const sourceUpdatedAtMs = input?.observation.sourceUpdatedAtMs ?? null;
  const snapshotVersion = input?.observation.snapshot.version ?? null;
  const [read, setRead] = React.useState<Readonly<{ host: typeof host; taskKey: string; task: Task | null; failed: boolean; reason?: string; error?: PluginError }> | null>(null);
  const reportReadFailure = React.useEffectEvent((error: unknown) => diagnoseTriageMountedUiActionFailure(host, error));
  React.useEffect(() => {
    if (taskId === null || admittedDetail !== null) return;
    const controller = new AbortController();
    const fail = (error?: unknown) => {
      setRead(previous => ({ host, taskKey, failed: true, ...(isPluginError(error) ? { error } : {}),
        task: previous?.host === host && previous.taskKey === taskKey ? previous.task : null }));
    };
    void host.executeAction('tasks.internal.read', { taskId, ...(ownerAccountId === undefined ? {} : { ownerAccountId }) }, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      if (result.status === 'refused' || result.status === 'present_content_withheld') { setRead({ host, taskKey, task: null, failed: true, reason: result.reason }); return; }
      if (result.status !== 'applied') { fail(); return; }
      setRead({ host, taskKey, task: result.todo, failed: false });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      fail(error);
      reportReadFailure(error);
    });
    return () => controller.abort();
  }, [admittedDetail, host, taskId, taskKey, ownerAccountId, sourceUpdatedAtMs, snapshotVersion]);
  // The Host API is Account-bound. Retained notes never cross a replacement authority.
  const currentRead = read?.host === host && read.taskKey === taskKey ? read : null;
  const unreadable = text('plugins.triage.internal.unavailable', 'This task could not be read');
  const error = currentRead?.error;
  const readFailure = error === undefined ? null : <ActionFailureDetails code={error.code} message={error.message}
    details={error.data} requestId={readPluginErrorRequestIdV1(error)} showReason={false} inline={{ fallback: unreadable }} />;
  if (taskId === null || (admittedDetail === null && currentRead !== null && currentRead.task === null)) {
    // A shared task says which of its two refusals this is; missing and revoked look identical by design.
    const reason = currentRead?.reason === 'task_not_found' && ownerAccountId === undefined ? undefined : currentRead?.reason;
    return readFailure ?? <ErrorState {...presentInternalTaskReadFailure(reason, text, accountEncryptionMode)
      ?? { title: unreadable }} />;
  }
  const detail = admittedDetail ?? currentRead?.task ?? null;
  // Still reading: one quiet reading line where the notes go, the size the chapter settles to when it has none (the
  // snapshot never carries the notes), so nothing under it moves when the read lands. A list placeholder collapsed
  // 219 px on a cold deep link (delta check 37).
  if (!detail) return <Text variant="reading" tone="muted" value={text('plugins.triage.internal.loading', 'Reading task…')} />;
  const access = detail.access;
  const failed = admittedDetail === null && currentRead?.failed === true;
  const notes = detailData?.quotesAtTop === true ? readDiscussionTaskBody(detail.notes ?? '').notes : detail.notes;
  return <Stack gap="medium">
    {/* A recipient learns it is someone else's task and whether their edits land; the owner sees nothing extra. */}
    {access === 'view' ? <Text variant="meta" value={text('plugins.triage.internal.sharedViewOnly', 'Shared with you · View only')} />
      : access === 'edit' || access === 'admin'
        ? <Text variant="meta" value={text('plugins.triage.internal.sharedCanEdit', 'Shared with you · You can edit')} /> : null}
    {/* The last good read stays; a failed refresh over it is one quiet line, not an error card above the notes. */}
    {failed ? readFailure ?? <Status tone="warning" label={unreadable} /> : null}
    {notes?.trim()
      ? <InternalTaskNotes notes={notes} discussionQuoteAuthors={detailData?.discussionQuoteAuthors} />
      // No notes yet: one quiet line where they will go (the Notes pencil writes them), never an empty chapter. A
      // View-only reader cannot add any, so for them the chapter simply holds nothing.
      : access === 'view' ? null
        : <Text variant="reading" tone="muted" value={text('plugins.triage.tasks.notes.empty', 'Add notes…')} />}
    {/* Labels are a typed property: the aggregate's PropertyList draws them once, above the notes. */}
    {detail.links === undefined ? null : <InternalTaskLinks links={detail.links} signal={context.signal} />}
  </Stack>;
}

/** A task made from a Discussion leads with what was said there, each under who said it; the rest are its notes. */
function InternalTaskNotes({ notes, discussionQuoteAuthors }: Readonly<{
  notes: string;
  discussionQuoteAuthors: NonNullable<ReturnType<typeof readInternalTaskDetailDataV1>>['discussionQuoteAuthors'];
}>): React.ReactElement {
  const body = React.useMemo(() => readDiscussionTaskBody(notes), [notes]);
  const accounts = React.useMemo(() => new Map(discussionQuoteAuthors?.map(({ name, accountId }) => [name, accountId])),
    [discussionQuoteAuthors]);
  if (body.quotes.length === 0) return <Markdown value={notes} />;
  return <Stack gap="medium">
    {body.quotes.map((quote, index) => <TriageDiscussionQuote key={index} author={quote.author} authorAccountId={accounts.get(quote.author)} words={quote.text} />)}
    {body.notes.trim() ? <Markdown value={body.notes} /> : null}
  </Stack>;
}

/** The same on the Task's page, which says whether the words it was made from already stand at the top. */
export function InternalTaskPageDetail({ input, quotesAtTop, quoteAuthors }: Readonly<{
  input: TriageDetailSurfaceInputV1;
  quotesAtTop: boolean;
  quoteAuthors: Parameters<typeof withInternalTaskDiscussionQuoteAuthors>[1];
}>): React.ReactElement {
  const launchInput = React.useMemo(() => quotesAtTop ? withInternalTaskQuotesAtTop(input)
    : withInternalTaskDiscussionQuoteAuthors(input, quoteAuthors), [input, quotesAtTop, quoteAuthors]);
  const [left] = React.useState(() => new AbortController());
  React.useEffect(() => () => left.abort(), [left]);
  return <InternalTaskDetail launchInput={launchInput} signal={left.signal} />;
}

export const renderSurface: RenderSurface = defineUiSurface(InternalTaskDetail);
