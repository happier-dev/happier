import * as React from 'react';

import {
  Button,
  Label,
  SessionCard,
  Stack,
  Status,
  usePluginTranslation,
  useSurfaceContext,
  useSessionState,
  type SessionStateReadV1,
} from '@happier-dev/plugin-ui';
import { formatTriageTimestampV1, type TriageLinkedSessionProjectionV1 } from '@happier-dev/triage-protocol/v1';

import { useLinkedSessionOpen } from './useLinkedSessionOpen.js';
import { describeTriageAgentStatusV1, readTriageTaskWorkerStopWord } from './agentState.js';

const LinkedSessionRow = React.memo(function LinkedSessionRow(props: Readonly<{
  sessionId: TriageLinkedSessionProjectionV1['sessionId'];
  read?: SessionStateReadV1;
  /** Stands in for a name its neighbours share. */
  lead?: string;
  busy: boolean;
  unavailable: boolean;
  failed: boolean;
  /** Its finished work waits for the reader's look. */
  returned: boolean;
  onSelect?: (sessionId: TriageLinkedSessionProjectionV1['sessionId']) => void;
  open: (sessionId: TriageLinkedSessionProjectionV1['sessionId']) => Promise<unknown>;
}>) {
  const text = usePluginTranslation();
  const fallbackRead = useSessionState(props.read === undefined ? props.sessionId : null, { includeActivity: false });
  const read = props.read ?? fallbackRead;
  // The agent's card (lab c7/t1 "Claude's work"): the shared Session card, in Triage's words for its state.
  const status = read.state === null ? null : describeTriageAgentStatusV1(read.state);
  // A worker somebody stopped says so in the page's own word; it is still what the Task waits on.
  const stoppedWord = read.state === null ? undefined : readTriageTaskWorkerStopWord(read.state);
  const returned = props.returned && status?.kind === 'ready';
  // An archived Session is history: it stays one press away, quieter than the work still in hand.
  const archived = read.state !== null && stoppedWord === undefined && (read.state.lifecycle === 'archived' || read.state.lifecycle === 'cancelled');
  const notice = props.failed
    ? <Status tone="danger" labelKey="plugins.triage.surface.detail.sessionOpenFailed" label="This Session could not be opened." />
    : props.unavailable
      ? <Status tone="muted" labelKey="plugins.triage.surface.detail.sessionUnavailable" label="Another Session is opening." />
      : null;
  const onSelect = props.onSelect;
  return (
    <Stack style={archived ? ARCHIVED_STYLE : undefined}>
    <SessionCard
      sessionId={props.sessionId}
      read={read}
      {...(props.lead === undefined ? {} : { lead: props.lead })}
      status={status === null ? null : { label: stoppedWord ?? (returned
        ? text('plugins.triage.surface.detail.agent.returned', 'Ready for you to look at')
        : text(status.labelKey, status.label, status.labelParams)), tone: status.tone, live: status.live, done: returned && stoppedWord === undefined }}
      onOpen={() => { void props.open(props.sessionId); }}
      openBusy={props.busy}
      openDisabled={props.unavailable}
      {...(onSelect === undefined || props.unavailable ? {} : { onPress: () => onSelect(props.sessionId) })}
      notice={notice}
      testID={`triage-session-card-${props.sessionId}`}
    />
    </Stack>
  );
});

const ARCHIVED_STYLE = Object.freeze({ opacity: 0.62 });

/** The detail reader owns continuation and retry; both linked-Session presentations consume it. */
export function TriageLinkedSessionsContinuation(props: Readonly<{
  hasMore: boolean;
  pageState?: 'idle' | 'loading' | 'failed';
  onLoadMore?: () => void;
}>): React.ReactElement | null {
  return <>
    {props.hasMore ? <Button titleKey={props.pageState === 'failed' ? 'plugins.triage.surface.loadMore.retry' : 'plugins.triage.surface.loadMore'}
      title={props.pageState === 'failed' ? 'Retry' : 'Load more'} variant="secondary"
      busy={props.pageState === 'loading'} disabled={props.onLoadMore === undefined} onPress={() => { props.onLoadMore?.(); }} /> : null}
    {props.pageState === 'failed' ? <Status tone="danger" labelKey="plugins.triage.surface.detail.sessionsLoadFailed"
      label="More linked Sessions could not be loaded." /> : null}
  </>;
}

export function TriageLinkedSessionsAttention(): React.ReactElement {
  return <Status tone="warning" labelKey="plugins.triage.surface.sessionActivity.unreachable"
    label="Some linked Sessions are unavailable." />;
}

/** Common-header rendering for the bounded read-only linked Session projection. */
export function TriageLinkedSessions(props: Readonly<{
  sessions: readonly TriageLinkedSessionProjectionV1[];
  hasMore: boolean;
  attention?: boolean;
  pageState?: 'idle' | 'loading' | 'failed';
  onLoadMore?: () => void;
  onSelect?: (sessionId: TriageLinkedSessionProjectionV1['sessionId']) => void;
  /** Omit the visible label when an enclosing story step already names the group. */
  labelled?: boolean;
  /** The detail's live reads of these Sessions, which place archived ones last. */
  states?: ReadonlyMap<string, SessionStateReadV1>;
  /** The worker of a Task that is ready for review. */
  returnedSessionId?: string;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const { busySessionId, failedSessionId, open: openSession } = useLinkedSessionOpen();
  // Work still in hand leads; archived Sessions follow in their own order.
  const ordered = React.useMemo(() => {
    const states = props.states;
    if (states === undefined) return props.sessions;
    const isArchived = (session: TriageLinkedSessionProjectionV1) => {
      const lifecycle = states.get(session.sessionId)?.state?.lifecycle;
      return lifecycle === 'archived' || lifecycle === 'cancelled';
    };
    return [...props.sessions.filter((session) => !isArchived(session)), ...props.sessions.filter(isArchived)];
  }, [props.sessions, props.states]);
  // Sessions named after the same folder all read alike: the agent and when it worked here lead those cards.
  const { locale } = useSurfaceContext();
  const leads = React.useMemo(() => {
    const titleOf = (session: TriageLinkedSessionProjectionV1) => props.states?.get(session.sessionId)?.state?.title?.trim();
    const nowMs = Date.now();
    return new Map(props.sessions.flatMap((session) => {
      const title = titleOf(session);
      const agent = props.states?.get(session.sessionId)?.state?.agent?.displayName;
      if (!title || session.updatedAtMs === undefined
        || !props.sessions.some((other) => other !== session && titleOf(other) === title)) return [];
      const when = formatTriageTimestampV1(locale, session.updatedAtMs, 'relative', nowMs);
      return [[session.sessionId, agent ? `${agent} · ${when}` : when] as const];
    }));
  }, [locale, props.sessions, props.states]);
  if (props.sessions.length === 0) return null;
  return (
    <Stack gap="small">
      {props.labelled === false ? null : (
        <Label value={text('plugins.triage.surface.detail.sessions', 'Sessions')} />
      )}
      <Stack gap="small">
        {ordered.map((session) => (
          <LinkedSessionRow
            key={session.sessionId}
            sessionId={session.sessionId}
            read={props.states?.get(session.sessionId)}
            lead={leads.get(session.sessionId)}
            busy={busySessionId === session.sessionId}
            unavailable={busySessionId !== null && busySessionId !== session.sessionId}
            failed={failedSessionId === session.sessionId}
            returned={props.returnedSessionId === session.sessionId}
            onSelect={props.onSelect}
            open={openSession}
          />
        ))}
      </Stack>
      <TriageLinkedSessionsContinuation hasMore={props.hasMore} pageState={props.pageState} onLoadMore={props.onLoadMore} />
      {props.attention === true ? <TriageLinkedSessionsAttention /> : null}
    </Stack>
  );
}
