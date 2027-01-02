import * as React from 'react';
import { HappierText, HappierTextLinkButton, Row, Text, usePluginHostApi, usePluginTheme, usePluginTranslation, useSurfaceContext, type PropertyChoice, type PropertyChoiceDirectory } from '@happier-dev/plugin-ui';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { classifyAccountActorLabelV1 } from '@happier-dev/plugin-sdk/ui';
import type { TriageEntryRefV1, TriageTaskFieldsV1 } from '@happier-dev/triage-protocol/v1';
import { triageEntryRowKey } from '../../projection/listWindow.js';
import { presentTriageMountedUiActionFailure } from '../mountedActions.js';
import { openTriageLinkedEntry } from '../navigation/openLinkedEntry.js';
import { TriageJobIssueScope, useTriageJobIssue } from './job/jobIssues.js';
import type { TriageJobTask } from './job/jobModel.js';
import { formatDiscussionTaskQuoteAuthor } from './formatDiscussionTaskBody.js';
import { readTriageSourceDescriptorV1 } from './sourceSurface.js';

type TaskDiscussion = NonNullable<TriageTaskFieldsV1['discussion']>;

type TaskDiscussionRead = Readonly<{
  title: string | null;
  canPost: boolean;
  quoteAuthorAccounts: ReadonlyMap<string, string>;
}>;

/** A task's origin as one fact of its header's line: "From" and the name, which leads back there. */
export type TriageTaskOriginFactV1 = Readonly<{ key: string; text: string; prefix?: string; onPress: () => void }>;

/** What a Task's detail tells its header's line: the Discussion it came from, and the issue its job has in a tracker. */
export type TriageTaskOriginsV1 = Readonly<{
  discussion: TriageTaskOriginFactV1 | null;
  issue: (Readonly<{ source: TriageEntryRefV1['source'] }> & (TriageTaskOriginFactV1 | Readonly<{ text: string }>)) | null;
}>;

export type TriageLinkedTaskDiscussion = Readonly<{ address: TaskDiscussion; read: TaskDiscussionRead | null }>;

/** The linked Discussion as this viewer can read it on this Home. */
export function useTaskDiscussion(discussion: TriageTaskFieldsV1['discussion']): TriageLinkedTaskDiscussion | undefined {
  const host = usePluginHostApi();
  const homeServerId = useSurfaceContext().accountScope?.serverId;
  const discussionId = discussion?.serverId === homeServerId ? discussion?.discussionId ?? null : null;
  const [read, setRead] = React.useState<{
    host: typeof host; discussionId: string; result: TaskDiscussionRead;
  } | null>(null);
  const current = read?.host === host && read.discussionId === discussionId ? read.result : null;
  if (read !== null && current === null) setRead(null);
  React.useEffect(() => {
    if (discussionId === null) return;
    const controller = new AbortController();
    void host.executeAction('discussion.get', { discussionId }, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted && !isPluginActionApprovalRequestCreated(result)) {
        const candidates = new Map<string, string | null>();
        for (const actor of result.discussion.participantAccounts ?? []) {
          const label = classifyAccountActorLabelV1(actor, false);
          if (label.kind !== 'profile') continue;
          const name = formatDiscussionTaskQuoteAuthor(label.label);
          if (!candidates.has(name) || candidates.get(name) === actor.accountId) candidates.set(name, actor.accountId);
          else candidates.set(name, null);
        }
        const quoteAuthorAccounts = new Map<string, string>();
        for (const [name, accountId] of candidates) {
          if (accountId !== null) quoteAuthorAccounts.set(name, accountId);
        }
        setRead({ host, discussionId, result: { title: result.discussion.title,
          canPost: result.discussion.capabilities.postMessages, quoteAuthorAccounts } });
      }
    }).catch(() => undefined);
    return () => controller.abort();
  }, [host, discussionId]);
  return React.useMemo(() => discussion == null ? undefined : { address: discussion, read: current },
    [discussion, current]);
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
  linked: TriageLinkedTaskDiscussion | undefined,
): TriageTaskDiscussionDirectoryV1 | undefined {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const serverId = useSurfaceContext().accountScope?.serverId;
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
    serverId, title: linked?.read?.title ?? null, canPost: linked?.read?.canPost ?? false, choices: page.choices,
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
export function useTriageTaskDiscussionOrigin(discussion: TriageLinkedTaskDiscussion): TriageTaskOriginFactV1 {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const { serverId, discussionId } = discussion.address;
  const name = discussion.read?.title ?? text('plugins.triage.tasks.unnamedDiscussion', 'A Discussion');
  // Only the Discussion's name is the link; the words before it stand outside. A language that puts words after the
  // name makes the whole phrase the link.
  const [before = '', after = ''] = text('plugins.triage.tasks.fromDiscussion', 'From {discussion}', { discussion: NAME_PLACE }).split(NAME_PLACE);
  const prefix = after.trim() === '' ? before.trim() : '';
  const words = after.trim() === '' ? name : `${before}${name}${after}`;
  return React.useMemo(() => ({
    key: `discussion:${serverId}:${discussionId}`, text: words, ...(prefix === '' ? {} : { prefix }),
    onPress: () => {
      void host.openResource({ kind: 'discussion', serverId, discussionId })
        .catch((error: unknown) => presentTriageMountedUiActionFailure(host, error, text));
    },
  }), [discussionId, host, prefix, serverId, text, words]);
}

/** The issue a whole job has in its tracker, once its number is known: what the header's line leads with, and the way there. */
function useTriageJobIssueOrigin(job: TriageJobTask | undefined, place: string | undefined): TriageTaskOriginsV1['issue'] {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const ref = job?.outsideRef;
  const number = useTriageJobIssue(job)?.designation;
  return React.useMemo(() => ref === undefined || number === undefined || !place ? null : {
    key: `issue:${triageEntryRowKey(ref)}`, source: ref.source,
    text: text('plugins.triage.tasks.job.tracker.issueIn', '{number} in {place}', { number, place }),
    onPress: () => { void openTriageLinkedEntry(host, ref); },
  }, [host, number, place, ref, text]);
}

type OriginsProps = Readonly<{
  discussion: TriageLinkedTaskDiscussion | undefined;
  /** The job itself, where its tracker made an issue of it. */
  trackedJob: TriageJobTask | undefined;
  sharedIssue?: TriageEntryRefV1;
  place: string | undefined;
  onChange: (origins: TriageTaskOriginsV1 | null) => void;
}>;

/** Hands the detail's header where its task came from and its job's issue; the header says them in its own line. */
export function TriageTaskOrigins(props: OriginsProps): React.ReactElement | null {
  const { discussion, trackedJob } = props;
  const tasks = React.useMemo(() => trackedJob === undefined ? undefined : [trackedJob], [trackedJob]);
  return discussion === undefined && trackedJob === undefined && props.sharedIssue === undefined ? null
    : <TriageJobIssueScope tasks={tasks}>{discussion === undefined ? <ReportOrigins {...props} from={null} />
      : <ReportDiscussionOrigins {...props} discussion={discussion} />}</TriageJobIssueScope>;
}

function ReportDiscussionOrigins(props: OriginsProps & Readonly<{ discussion: TriageLinkedTaskDiscussion }>) {
  return <ReportOrigins {...props} from={useTriageTaskDiscussionOrigin(props.discussion)} />;
}

function ReportOrigins({ from, trackedJob, sharedIssue, place, onChange }: OriginsProps & Readonly<{ from: TriageTaskOriginFactV1 | null }>): null {
  const linkedIssue = useTriageJobIssueOrigin(trackedJob, place);
  const context = useSurfaceContext();
  const text = usePluginTranslation();
  const trackerName = sharedIssue === undefined ? undefined : readTriageSourceDescriptorV1(context, sharedIssue.source, text)?.displayName;
  const issue = React.useMemo(() => {
    if (linkedIssue !== null || sharedIssue === undefined) return linkedIssue;
    const number = /^\d+$/.test(sharedIssue.entryId) ? `#${sharedIssue.entryId}` : undefined;
    const words = [trackerName, number].filter(Boolean).join(' · ');
    return words === '' ? null : { source: sharedIssue.source, text: words };
  }, [linkedIssue, sharedIssue, trackerName]);
  React.useEffect(() => { onChange(from === null && issue === null ? null : { discussion: from, issue }); }, [from, issue, onChange]);
  React.useEffect(() => () => onChange(null), [onChange]);
  return null;
}

/** The origin where the detail draws its own title: the same words the host's header draws. */
export function TriageTaskOriginText({ origin }: Readonly<{ origin: TriageTaskOriginFactV1 }>) {
  const theme = usePluginTheme();
  return <Row gap="xsmall" align="center">
    {origin.prefix === undefined ? null : <Text variant="micro" tone="secondary" value={origin.prefix} />}
    <HappierTextLinkButton presentation="inline" label={origin.text} Text={OriginWords}
      labelStyle={{ lineHeight: theme.typography.caption.lineHeight, color: theme.colors.secondaryText }}
      hoverColor={theme.colors.text} focusColor={theme.colors.focus} onPress={origin.onPress} />
  </Row>;
}

/** The link in the line's own size and the app's font. */
function OriginWords(props: Pick<React.ComponentProps<typeof HappierText>, 'children' | 'style'>) {
  return <HappierText variant="micro" {...props} />;
}
