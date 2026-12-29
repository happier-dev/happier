import { useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { DiscussionDetailsResultV1Schema, type DiscussionOpenedMessageV1 } from '@happier-dev/plugin-sdk/actions';

import { projectDesignDiscussionMessage, readDesignCanvasDiscussions, readDesignDiscussionMessages } from '../../actions/designCommentActions.js';
import { DesignCommentComposer, DesignFeedbackFlowSheet } from '../designFeedback.js';
import { failureText } from '../designMessages.js';
import { say } from '../designText.js';
import { DesignCommentsList, DesignDiscussionDemand, type DesignCommentThread } from '../editor/designCollaboration.js';
import type { DesignStudioProposal } from '../designStudioRoutes.js';

type Props = Pick<ComponentProps<typeof DesignCommentComposer>,
  'presentation' | 'where' | 'target' | 'itemEncryptionMode' | 'executeAction' | 'presentFailure' | 'signal' | 'onClose'> & Readonly<{
    focus?: DesignStudioProposal;
  }>;
type ListPage = NonNullable<Awaited<ReturnType<typeof readDesignCanvasDiscussions>>>;
type ThreadSource = Readonly<{
  id: string;
  resolved: boolean;
  canReply: boolean;
}>;
type OpenedThread = { source: ThreadSource; messages: readonly DiscussionOpenedMessageV1[] };
type Selection = 'new' | 'created' | ThreadSource | { focus: DesignStudioProposal };

const readError = () => say('plugins.design.ui.thisDiscussionCouldNotBe', 'This discussion could not be opened.');
const noThreadDemand = () => undefined;

export function DesignSystemComments(props: Props) {
  const { executeAction, target, signal, where, presentFailure } = props;
  const { serverId, artifactId } = target.ref;
  const accountId = props.presentation.surface.accountScope?.accountId;
  const [selection, select] = useState<Selection | null>(() => props.focus ? { focus: props.focus } : null);
  const [state, selectState] = useState<'active' | 'archived'>('active');
  const [page, setPage] = useState<ListPage>();
  const [cursor, setCursor] = useState<string>();
  const [request, retry] = useState(0);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [opened, setOpened] = useState<OpenedThread>();
  const created = useRef<OpenedThread>(undefined);
  const posting = selection === 'new';
  const showingList = selection === null;

  useEffect(() => {
    if (selection === 'new' || selection === 'created') return;
    const controller = new AbortController();
    const active = AbortSignal.any([signal, controller.signal]);
    setLoading(true);
    setError(undefined);
    const read = async () => {
      if (!selection) {
        const next = await readDesignCanvasDiscussions(executeAction, { serverId, artifactId }, { state, cursor }, active);
        if (!next) throw new Error(readError());
        if (!active.aborted) setPage(previous => cursor && previous ? {
          ...next, locked: previous.locked || next.locked, threads: [...previous.threads, ...next.threads],
        } : next);
        return;
      }
      let source: ThreadSource;
      if ('focus' in selection) {
        const discussionId = selection.focus.discussion.discussionId;
        const result = DiscussionDetailsResultV1Schema.parse(await executeAction('discussion.get', { discussionId }, { signal: active }));
        const summary = result.discussion;
        const ref = summary.anchor?.kind === 'canvas' ? summary.anchor.canvas.ref : null;
        if (result.serverId !== serverId || summary.id !== discussionId || ref?.serverId !== serverId || ref.artifactId !== artifactId)
          throw new Error(readError());
        source = { id: discussionId, resolved: summary.archivedAt !== null,
          canReply: summary.capabilities.postMessages };
      } else {
        source = selection;
      }
      const result = await readDesignDiscussionMessages(executeAction, serverId, { discussionId: source.id }, active);
      if (!active.aborted) {
        if (!result?.messages.some(message => message.seq === 1)) throw new Error(readError());
        setOpened({ source, messages: [...result.messages].sort((a, b) => a.seq - b.seq) });
      }
    };
    void read().catch(async error => {
      const text = await failureText(error, readError(), presentFailure, active);
      if (!active.aborted) setError(text);
    }).finally(() => { if (!active.aborted) setLoading(false); });
    return () => controller.abort();
  }, [artifactId, cursor, executeAction, presentFailure, request, selection, serverId, signal, state]);

  const threads = useMemo(() => page?.threads.flatMap(({ first, archived, messageSeq }) => {
    const { comment } = projectDesignDiscussionMessage(first, accountId);
    return comment ? [{
      id: first.discussionId, where, frameId: '', nodeId: '', unpinned: true, resolved: archived,
      parent: first.messageRef, messages: [comment], messageCount: messageSeq, startedAt: first.createdAt,
    } satisfies DesignCommentThread] : [];
  }) ?? [], [accountId, page, where]);

  const showList = () => {
    select(null);
    setOpened(undefined);
    setCursor(undefined);
  };
  const focused = typeof selection === 'object' && selection && 'focus' in selection ? selection.focus : undefined;
  const first = opened?.messages[0];
  const thread: DesignCommentThread | null = opened && first ? {
    id: opened.source.id, where, frameId: '', nodeId: '', unpinned: true, resolved: opened.source.resolved,
    parent: first.messageRef, messageCount: opened.messages.length, startedAt: first.createdAt,
    messages: opened.messages.flatMap(message => projectDesignDiscussionMessage(message, accountId).comment ?? []),
  } : null;
  const retryRead = () => retry(previous => previous + 1);
  return (
    <DesignFeedbackFlowSheet presentation={props.presentation} title={say('plugins.design.ui.commentsOn', 'Comments on {place}', { place: where })} onClose={props.onClose}>
      {!showingList ? <button type="button" className="dce-btn ghost" aria-label={say('plugins.design.ui.back', 'Back')} onClick={showList}>
        {say('plugins.design.ui.back', 'Back')}
      </button> : null}
      {showingList ? <DesignDiscussionDemand.Provider value={{
        openThread: noThreadDemand, state, loading, error, locked: page?.locked, retry: retryRead,
        selectState(next) {
          if (state === next) return;
          selectState(next);
          setPage(undefined);
          setCursor(undefined);
        },
        loadMore: !loading && page?.next ? () => setCursor(page.next!) : undefined,
      }}>
        <DesignCommentsList threads={threads} touch onOpen={id => {
          const summary = page?.threads.find(thread => thread.first.discussionId === id);
          if (summary) select({ id, resolved: summary.archived, canReply: summary.capabilities.postMessages });
        }} />
        {state === 'active' ? <button type="button" className="dce-btn secondary" onClick={() => select('new')}>
          {say('plugins.design.ui.addAComment', 'Add a comment')}
        </button> : null}
      </DesignDiscussionDemand.Provider> : posting || thread ? (
        <DesignCommentComposer key={thread?.id ?? 'new'} {...props} thread={thread}
          canComment={!opened || opened.source.canReply} focusedMessageId={focused?.messageId}
          onCommitted={committed => {
            if (committed.kind === 'reply') {
              const message = committed.post.message;
              setOpened(current => current?.source.id === message.discussionId
                && !current.messages.some(existing => existing.id === message.id)
                ? { ...current, messages: [...current.messages, message] }
                : current);
            } else {
              const { discussion, firstMessage } = committed.created;
              created.current = {
                source: { id: discussion.id, resolved: discussion.archivedAt !== null, canReply: discussion.capabilities.postMessages },
                messages: [firstMessage],
              };
            }
          }}
          onThreadCreated={() => {
            if (!created.current) return;
            setOpened(created.current);
            created.current = undefined;
            select('created');
          }}
          onClose={showList} />
      ) : error ? <div className="dce-empty" role="alert">{error}
        <button type="button" className="dce-btn ghost" onClick={retryRead}>{say('plugins.design.ui.retry', 'Retry')}</button>
      </div> : <div className="dce-empty" role="status">{say('plugins.design.ui.loadingDiscussions', 'Loading discussions…')}</div>}
    </DesignFeedbackFlowSheet>
  );
}
