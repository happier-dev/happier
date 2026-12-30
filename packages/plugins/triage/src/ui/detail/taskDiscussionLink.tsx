import * as React from 'react';
import { Button, Stack, usePluginHostApi, usePluginTranslation, useSurfaceContext, type PropertyChoice, type PropertyChoiceDirectory } from '@happier-dev/plugin-ui';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { TriageTaskFieldsV1 } from '@happier-dev/triage-protocol/v1';
import { presentTriageMountedUiActionFailure } from '../mountedActions.js';

type TaskDiscussion = NonNullable<TriageTaskFieldsV1['discussion']>;

/** One Discussion's name as this reader may see it; null while it is read, or when they can't open it here. */
function useDiscussionTitle(discussion: TaskDiscussion | null): string | null {
  const host = usePluginHostApi();
  const homeServerId = useSurfaceContext().accountScope?.serverId;
  const discussionId = discussion !== null && discussion.serverId === homeServerId ? discussion.discussionId : null;
  const [title, setTitle] = React.useState<string | null>(null);
  React.useEffect(() => {
    setTitle(null);
    if (discussionId === null) return;
    const controller = new AbortController();
    void host.executeAction('discussion.get', { discussionId }, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted && !isPluginActionApprovalRequestCreated(result)) setTitle(result.discussion.title);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [host, discussionId]);
  return title;
}

/** The Discussions a Happier task can be linked to: the viewer's own list on this Home, read when the picker opens. */
export type TriageTaskDiscussionDirectoryV1 = Readonly<{
  serverId: string;
  title: string | null;
  choices: readonly PropertyChoice[];
  state: PropertyChoiceDirectory;
}>;

/** `undefined` says this task keeps no Discussion link that can be changed here. */
export function useTriageTaskDiscussionDirectory(
  discussion: TriageTaskFieldsV1['discussion'],
): TriageTaskDiscussionDirectoryV1 | undefined {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const serverId = useSurfaceContext().accountScope?.serverId;
  const title = useDiscussionTitle(discussion ?? null);
  const [page, setPage] = React.useState<Readonly<{ status: 'loading' | 'ready' | 'failed'; choices: readonly PropertyChoice[]; next: string | null }>>(FIRST_PAGE);
  const reading = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => reading.current?.abort(), [host, serverId]);
  const read = React.useCallback((cursor: string | null) => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    setPage(current => ({ ...current, status: 'loading' }));
    void host.executeAction('discussion.list', { state: 'active', ...(cursor === null ? {} : { cursor }) }, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted || isPluginActionApprovalRequestCreated(result)) return;
      const choices = result.discussions.map(item => ({ id: item.id, label: item.title ?? text('plugins.triage.tasks.unnamedDiscussion', 'A Discussion') }));
      setPage(current => ({ status: 'ready', next: result.nextCursor, choices: cursor === null ? choices : [...current.choices, ...choices] }));
    }).catch(() => { if (!controller.signal.aborted) setPage(current => ({ ...current, status: 'failed' })); });
  }, [host, text]);
  return React.useMemo(() => discussion === undefined || serverId === undefined ? undefined : {
    serverId, title, choices: page.choices,
    state: {
      onOpen: () => read(null),
      status: page.status === 'failed' ? 'unavailable' as const : page.status === 'loading' && page.choices.length > 0 ? 'ready' as const : page.status,
      retry: () => read(null),
      ...(page.next === null ? {} : { continuation: { label: text('plugins.triage.surface.loadMore', 'Load more'),
        loading: page.status === 'loading', load: () => read(page.next) } }),
    },
  }, [discussion, page, read, serverId, text, title]);
}

const FIRST_PAGE = Object.freeze({ status: 'loading' as const, choices: Object.freeze([]), next: null });

/**
 * Opens the Discussion a task is linked to. The task keeps only its address, so its name is read with this reader's own
 * access; whoever may not read it sees that there is one, and the Discussion's page says the rest.
 */
export function TriageTaskDiscussionLink({ discussion }: Readonly<{ discussion: TaskDiscussion }>) {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const { serverId, discussionId } = discussion;
  const title = useDiscussionTitle(discussion);
  return <Stack align="flex-start"><Button variant="plain" size="small"
    title={title === null ? text('plugins.triage.tasks.openADiscussion', 'Open the Discussion')
      : text('plugins.triage.tasks.openDiscussion', 'Open {discussion}', { discussion: title })}
    onPress={async () => {
      try { await host.openResource({ kind: 'discussion', serverId, discussionId }); }
      catch (error: unknown) { await presentTriageMountedUiActionFailure(host, error, text); }
    }} /></Stack>;
}
