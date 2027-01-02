import { useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { DiscussionDetailsResultV1Schema, type DiscussionOpenedMessageV1 } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { projectDesignDiscussionMessage, readDesignCanvasDiscussions, readDesignDiscussionMessages } from '../../actions/designCommentProjection.js';
import { DesignCommentComposer, DesignFeedbackFlowSheet } from '../designFeedback.js';
import { failureText } from '../designMessages.js';
import { say } from '../designText.js';
import { DesignCommentsList, DesignDiscussionDemand, type DesignCommentThread, type DesignReactionChange } from '../editor/designCollaboration.js';
import type { DesignStudioProposal } from '../designStudioRoutes.js';
import type { DesignEditorMountInput } from '../mountDesignEditor.js';

type Props = Pick<ComponentProps<typeof DesignCommentComposer>,
  'presentation' | 'where' | 'target' | 'itemEncryptionMode' | 'executeAction' | 'presentFailure' | 'signal' | 'onClose'> & Readonly<{
    focus?: DesignStudioProposal;
    watchDiscussion?: DesignEditorMountInput['watchDiscussion'];
    watchDiscussions?: DesignEditorMountInput['watchDiscussions'];
  }>;
type ListPage = NonNullable<Awaited<ReturnType<typeof readDesignCanvasDiscussions>>>;
type ThreadSource = Readonly<{
  id: string;
  resolved: boolean;
  canReply: boolean;
  encryptionMode: ListPage['threads'][number]['encryptionMode'];
}>;
type OpenedThread = { source: ThreadSource; messages: readonly DiscussionOpenedMessageV1[] };
type Selection = 'new' | { id: string } | { focus: DesignStudioProposal };

const readError = () => say('plugins.design.ui.thisDiscussionCouldNotBe', 'This discussion could not be opened.');
const noThreadDemand = () => undefined;

export function DesignSystemComments(props: Props) {
  const { executeAction, target, signal, where, presentFailure, watchDiscussion, watchDiscussions } = props;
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
  const savedReactions = useRef(0);
  const shownReads = useRef(0);
  const readAgain = useRef<() => void>(undefined);
  const posting = selection === 'new';
  const showingList = selection === null;

  useEffect(() => {
    if (selection === 'new') return;
    const discussionId = selection && ('focus' in selection ? selection.focus.discussion.discussionId : selection.id);
    const controller = new AbortController();
    const active = AbortSignal.any([signal, controller.signal]);
    setLoading(true);
    setError(undefined);
    let invalidated = false;
    const read = async () => {
      if (!discussionId) {
        const next = await readDesignCanvasDiscussions(executeAction, { serverId, artifactId }, { state, cursor }, active);
        if (!next) throw new Error(readError());
        if (!active.aborted) setPage(previous => cursor && previous ? {
          ...next, locked: previous.locked || next.locked, threads: [...previous.threads, ...next.threads],
        } : next);
        return;
      }
      const { serverId: openedServer, discussion: summary } = DiscussionDetailsResultV1Schema.parse(
        await executeAction('discussion.get', { discussionId }, { signal: active }));
      const ref = summary.anchor?.kind === 'canvas' ? summary.anchor.canvas.ref : null;
      if (openedServer !== serverId || summary.id !== discussionId || ref?.serverId !== serverId || ref.artifactId !== artifactId)
        throw new Error(readError());
      const source = { id: discussionId, resolved: summary.archivedAt !== null, canReply: summary.capabilities.postMessages, encryptionMode: summary.encryptionMode };
      const reactionsBefore = savedReactions.current;
      const result = await readDesignDiscussionMessages(executeAction, serverId, { discussionId }, active);
      if (!active.aborted) {
        if (!result?.messages.some(message => message.seq === 1)) throw new Error(readError());
        if (reactionsBefore !== savedReactions.current) {
          // A reaction saved during this read can be newer than its page: keep what is shown and read once more.
          invalidated = true;
          return;
        }
        shownReads.current += 1;
        setOpened(current => {
          // A local reply acknowledged during this read can be newer than its snapshot.
          const newer = current?.source.id === source.id
            ? current.messages.filter(message => message.seq > result.throughSeq) : [];
          return { source, messages: [...result.messages, ...newer].sort((a, b) => a.seq - b.seq) };
        });
      }
    };
    let reading = false;
    const refresh = () => {
      if (active.aborted) return;
      if (reading) {
        invalidated = true;
        return;
      }
      reading = true;
      void read().then(() => {
        if (!active.aborted) setError(undefined);
      }, async error => {
        const text = await failureText(error, readError(), presentFailure, active);
        if (!active.aborted) setError(text);
      }).finally(() => {
        reading = false;
        if (active.aborted) return;
        setLoading(false);
        if (invalidated) {
          invalidated = false;
          refresh();
        }
      });
    };
    readAgain.current = refresh;
    let subscription: Awaited<ReturnType<NonNullable<Props['watchDiscussion']>>> | undefined;
    const watch = discussionId ? watchDiscussion?.(discussionId, refresh, { signal: active })
      : watchDiscussions?.(artifactId, () => {
        if (active.aborted) return;
        if (cursor) setCursor(undefined);
        else refresh();
      }, { signal: active });
    if (watch) {
      void watch.then(async opened => {
        if (active.aborted) await opened.dispose();
        else subscription = opened;
      }).catch(() => {
        // The thread can still be opened when the host cannot watch it.
      }).then(refresh);
    } else {
      refresh();
    }
    return () => {
      controller.abort();
      void Promise.resolve().then(() => subscription?.dispose()).catch(() => {
        // The abort already retired this sheet's ownership of the watch.
      });
    };
  }, [artifactId, cursor, executeAction, presentFailure, request, selection, serverId, signal, state, watchDiscussion, watchDiscussions]);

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
    parent: first.messageRef, encryptionMode: opened.source.encryptionMode, messageCount: opened.messages.length, startedAt: first.createdAt,
    messages: opened.messages.flatMap(message => projectDesignDiscussionMessage(message, accountId).comment ?? []),
  } : null;
  const mutateReaction = props.presentation.expressionHost.mutateDiscussionReaction;
  const changeReaction = accountId && opened?.source.resolved === false && mutateReaction
    ? async (discussionId: string, messageId: string, change: DesignReactionChange) => {
        const readsBefore = shownReads.current;
        try {
          const result = await mutateReaction({ discussionId, messageId, change }, { signal });
          if (signal.aborted) return;
          if (!result.ok) throw new PluginError({ code: result.errorCode });
          savedReactions.current += 1;
          if (readsBefore !== shownReads.current) {
            // A page shown during this save can be newer than its answer: read which one holds.
            readAgain.current?.();
            return;
          }
          setOpened(current => current?.source.id === discussionId ? {
            ...current, messages: current.messages.map(message => message.id === messageId
              ? { ...message, reactions: result.reactions } : message),
          } : current);
        } catch (error) {
          const text = await failureText(error, say('plugins.design.ui.theReactionCouldNotBe', 'The reaction could not be changed.'), presentFailure, signal);
          if (!signal.aborted) {
            await props.presentation.hostApi.notify(text, { severity: 'error', signal }).catch(() => undefined);
          }
        }
      }
    : undefined;
  const retryRead = () => retry(previous => previous + 1);
  const retryNotice = error ? <div className="dce-empty" role="alert">{error}
    <button type="button" className="dce-btn ghost" onClick={retryRead}>{say('plugins.design.ui.retry', 'Retry')}</button>
  </div> : null;
  return (
    <DesignFeedbackFlowSheet presentation={props.presentation} title={say('plugins.design.ui.commentsOn', 'Comments on {place}', { place: where })} onClose={props.onClose}>
      {!showingList ? <button type="button" className="dce-btn ghost" aria-label={say('plugins.design.ui.back', 'Back')} onClick={showList}>
        {say('plugins.design.ui.back', 'Back')}
      </button> : null}
      {!showingList && (posting || thread) ? retryNotice : null}
      <DesignDiscussionDemand.Provider value={{
        openThread: noThreadDemand, state, loading, error, locked: page?.locked, retry: retryRead,
        viewerAccountId: accountId, changeReaction,
        selectState(next) {
          if (state === next) return;
          selectState(next);
          setPage(undefined);
          setCursor(undefined);
        },
        loadMore: !loading && page?.next ? () => setCursor(page.next!) : undefined,
      }}>
      {showingList ? <>
        <DesignCommentsList threads={threads} touch onOpen={id => select({ id })} />
        {state === 'active' ? <button type="button" className="dce-btn secondary" onClick={() => select('new')}>
          {say('plugins.design.ui.addAComment', 'Add a comment')}
        </button> : null}
      </> : posting || thread ? (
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
                source: { id: discussion.id, resolved: discussion.archivedAt !== null,
                  canReply: discussion.capabilities.postMessages, encryptionMode: discussion.encryptionMode },
                messages: [firstMessage],
              };
            }
          }}
          onThreadCreated={() => {
            if (!created.current) return;
            setOpened(created.current);
            select(created.current.source);
            created.current = undefined;
          }}
          onClose={showList} />
      ) : retryNotice ?? <div className="dce-empty" role="status">{say('plugins.design.ui.loadingDiscussions', 'Loading discussions…')}</div>}
      </DesignDiscussionDemand.Provider>
    </DesignFeedbackFlowSheet>
  );
}
