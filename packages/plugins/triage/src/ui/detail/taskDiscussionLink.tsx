import * as React from 'react';
import { HappierText, HappierTextLinkButton, Row, Text, usePluginHostApi, usePluginTheme, usePluginTranslation, useSurfaceContext, type PropertyChoice, type PropertyChoiceDirectory } from '@happier-dev/plugin-ui';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { TriageTaskFieldsV1 } from '@happier-dev/triage-protocol/v1';
import { presentTriageMountedUiActionFailure } from '../mountedActions.js';

type TaskDiscussion = NonNullable<TriageTaskFieldsV1['discussion']>;

/** The linked Discussion as this viewer can read it on this Home. */
function useTaskDiscussion(discussion: TaskDiscussion | null) {
  const host = usePluginHostApi();
  const homeServerId = useSurfaceContext().accountScope?.serverId;
  const discussionId = discussion !== null && discussion.serverId === homeServerId ? discussion.discussionId : null;
  const [read, setRead] = React.useState<{
    host: typeof host; discussionId: string; title: string | null; canPost: boolean;
  } | null>(null);
  React.useEffect(() => {
    if (discussionId === null) return;
    const controller = new AbortController();
    void host.executeAction('discussion.get', { discussionId }, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted && !isPluginActionApprovalRequestCreated(result)) {
        setRead({ host, discussionId, title: result.discussion.title, canPost: result.discussion.capabilities.postMessages });
      }
    }).catch(() => undefined);
    return () => controller.abort();
  }, [host, discussionId]);
  return read?.host === host && read.discussionId === discussionId ? read : null;
}

/** The Discussions a Happier task can be linked to: the viewer's own list on this Home, read when the picker opens. */
export type TriageTaskDiscussionDirectoryV1 = Readonly<{
  serverId: string;
  title: string | null;
  canPost?: boolean;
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
  const linked = useTaskDiscussion(discussion ?? null);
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
    serverId, title: linked?.title ?? null, canPost: linked?.canPost ?? false, choices: page.choices,
    state: {
      onOpen: () => read(null),
      status: page.status === 'failed' ? 'unavailable' as const : page.status === 'loading' && page.choices.length > 0 ? 'ready' as const : page.status,
      retry: () => read(null),
      ...(page.next === null ? {} : { continuation: { label: text('plugins.triage.surface.loadMore', 'Load more'),
        loading: page.status === 'loading', load: () => read(page.next) } }),
    },
  }, [discussion, linked, page, read, serverId, text]);
}

/** Holds the name's place while the sentence is split around it. */
const NAME_PLACE = '\u0000';
const FIRST_PAGE = Object.freeze({ status: 'loading' as const, choices: Object.freeze([]), next: null });

/**
 * Where a task came from, under its name, and the way back there. The task keeps only its address, so its name is read with this reader's own
 * access; whoever may not read it sees that there is one, and the Discussion's page says the rest.
 */
export function TriageTaskDiscussionLink({ discussion }: Readonly<{ discussion: TaskDiscussion }>) {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const { serverId, discussionId } = discussion;
  const title = useTaskDiscussion(discussion)?.title ?? null;
  const theme = usePluginTheme();
  const name = title ?? text('plugins.triage.tasks.unnamedDiscussion', 'A Discussion');
  // Only the Discussion's name is the link; the words around it stand where the language puts them.
  const [before = '', after = ''] = text('plugins.triage.tasks.fromDiscussion', 'From {discussion}', { discussion: NAME_PLACE }).split(NAME_PLACE);
  return <Row gap="xsmall" align="center">
    {before.trim() === '' ? null : <Text variant="meta" tone="secondary" value={before.trim()} />}
    <HappierTextLinkButton presentation="inline" label={name} Text={HappierText}
      labelStyle={{ fontSize: theme.typography.caption.fontSize, lineHeight: theme.typography.caption.lineHeight, color: theme.colors.secondaryText }}
      hoverColor={theme.colors.text} focusColor={theme.colors.focus}
      onPress={async () => {
        try { await host.openResource({ kind: 'discussion', serverId, discussionId }); }
        catch (error: unknown) { await presentTriageMountedUiActionFailure(host, error, text); }
      }} />
    {after.trim() === '' ? null : <Text variant="meta" tone="secondary" value={after.trim()} />}
  </Row>;
}
