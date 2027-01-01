import * as React from 'react';

import {
  Action,
  ApprovalPrompt,
  BrandMark,
  Button,
  CodeBlock,
  Icon,
  ReviewSeverity,
  Row,
  Stack,
  Status,
  Step,
  Text,
  SessionCard,
  usePluginHostApi,
  usePluginTranslation,
  useReviewCommentProposalsForEntry,
  type ReviewCommentProposalQueryV1,
  type SessionStateReadV1,
} from '@happier-dev/plugin-ui';
import { TRIAGE_SESSION_HANDOFF_ACTION_REF_V1 } from '@happier-dev/triage-sources/runtime';
import type { PluginUiActionControlController, SessionPendingPermissionV1, SessionPermissionAnswerV1, SessionPermissionResponseRequestV1, SessionStateV1 } from '@happier-dev/plugin-sdk/ui';
import type { TriageLinkedSessionProjectionV1 } from '@happier-dev/triage-protocol/v1';

import { TriageStoryLoadingLines, useTriageDetailReviewShown } from '@happier-dev/triage-sources/ui';
import { FINDING_SEVERITY_LABEL, findingSeverityKey } from '../../reviews/findingSeverity.js';
import { useTriagePluralCount } from '../pluralCount.js';

import { describeTriageAgentStatusV1, readTriageSessionWhereV1 } from './agentState.js';
import { TriageLinkedSessions } from './linkedSessions.js';
import { useLinkedSessionOpen } from './useLinkedSessionOpen.js';

/** The entry's agent entry points, published by its action row (one start controller) for the story to offer. */
export type TriageAgentEntryV1 = Readonly<{ start(): void; handOver(): void; disabledReason?: string | undefined; starting?: boolean; sendControl: PluginUiActionControlController }>;

type TriageFindingV1 = ReturnType<typeof useReviewCommentProposalsForEntry>['proposals'][number];

/** Where a finding points, as a reader would type it: `path:line`, `path:start-end`, a path, or nothing. */
function readTriageFindingLocationV1(anchor: TriageFindingV1['anchor']): string | null {
  switch (anchor.kind) {
    case 'line': return `${anchor.filePath}:${anchor.line}`;
    case 'range': return `${anchor.filePath}:${anchor.startLine}-${anchor.endLine}`;
    case 'hunk':
    case 'file': return anchor.filePath;
    case 'folder': return anchor.folderPath;
    default: return null;
  }
}

/** How many of the agent's findings the step lists before counting the rest. */
const SHOWN_FINDINGS = 3;

/**
 * Triage's own step on the Overview story rail (r0.42): ③ the agent's work.
 *
 * The source's overview panel draws ① the ask, ② what changed and the checks
 * state; this step follows it, numbered third in every source's grammar. It
 * reads the most recent linked Session's live state through the host's
 * canonical Session projection, lists the agent's review findings through the
 * canonical Reviews read, and keeps every linked Session one press away
 * through the canonical Session-open path.
 */
export function TriageAgentStep(props: Readonly<{
  sessions: readonly TriageLinkedSessionProjectionV1[];
  hasMore: boolean;
  attention?: boolean;
  pageState?: 'idle' | 'loading' | 'failed';
  onLoadMore?: () => void;
  onSelectSession?: (sessionId: TriageLinkedSessionProjectionV1['sessionId']) => void;
  /** The live Session read, owned by the detail so the card and step share one watch. */
  live: SessionStateReadV1;
  /** The designated worker, which may be linked to the fix instead of this issue. */
  liveSessionId?: string;
  /** The detail's live reads of the linked Sessions. */
  sessionStates?: ReadonlyMap<string, SessionStateReadV1>;
  /** This entry, as the Reviews read names it. */
  reviewEntry: ReviewCommentProposalQueryV1['entry'];
  /** The admitted Review is the narrowest findings scope when present. */
  reviewId?: string;
  /**
   * `step`: ③ on the Overview rail. `card`: the live agent card that ends
   * Activity, the same facts without the rail marker.
   */
  variant?: 'step' | 'card';
  /**
   * The step's count in a numbered source story (③ after an ask and its changes). Absent: the step is a calm section
   * of an unordered story (a task's Overview) and draws no marker.
   */
  number?: number;
  /**
   * The entry's own Start and Send to a Session (the action row's primary press), offered here while no Session is
   * linked, where the agent's work will appear (lab t1). Absent: the entry has no agent action to offer.
   */
  entry?: TriageAgentEntryV1 | null;
  /** One quiet sentence under the Session cards: whose work this is, where the source itself says nothing of it. */
  note?: string;
  /** A Happier Task that has a worker or came back from one, and that the reader may edit, can be handed over. */
  canHandOver?: boolean;
  /** The worker of a Task that is ready for review: its card says so. */
  returnedSessionId?: string;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const pluralCount = useTriagePluralCount();
  const linkedSessionIds = React.useMemo(() => props.sessions.map((session) => session.sessionId), [props.sessions]);
  const unlinkedWorker = props.variant !== 'card' && props.liveSessionId !== undefined
    && (props.live.status === 'ready' || props.live.status === 'loading') && !linkedSessionIds.includes(props.liveSessionId)
    ? props.liveSessionId : undefined;
  const sessions = React.useMemo(() => unlinkedWorker === undefined ? props.sessions
    : [{ sessionId: unlinkedWorker }, ...props.sessions], [props.sessions, unlinkedWorker]);
  const marker = props.number === undefined ? {} : { marker: { kind: 'number' as const, value: props.number } };
  const findings = useReviewCommentProposalsForEntry({
    // Only a linked Session's work can display proposals in this step.
    reviewId: linkedSessionIds.length === 0 ? undefined : props.reviewId,
    linkedSessionIds,
    entry: props.reviewEntry,
  });
  // The source's Review card on this Overview already lists these findings: the step keeps to what the agent did.
  const reviewShown = useTriageDetailReviewShown();
  const findingsAbove = props.variant !== 'card' && props.reviewId !== undefined && reviewShown === props.reviewId;
  const opener = useLinkedSessionOpen();
  const agentEntry = props.entry;
  const handOver = props.canHandOver !== true || agentEntry === undefined || agentEntry === null || props.variant === 'card' ? null : (
    <Row gap="small" align="center" wrap>
      <Button title={text('plugins.triage.tasks.handover.press', 'Hand over\u2026')} variant="secondary" size="small"
        disabled={agentEntry.disabledReason !== undefined} disabledReason={agentEntry.disabledReason} onPress={agentEntry.handOver} />
    </Row>
  );
  if (sessions.length === 0) {
    if (props.entry === undefined || props.entry === null || props.variant === 'card') return null;
    const entry = props.entry;
    return (
      <Step
        {...marker}
        title={text('plugins.triage.surface.detail.agent.workUnnamed', 'The agent\u2019s work')}
        testID="triage-story-agent"
      >
        {/* Two equal ways in, both quiet: the header's agent button stays the page's one primary. The host draws an
            Action.Control at the plugin Button's default height, so Start takes that height too and the pair lines up. */}
        {handOver ?? <Row gap="small" align="center" wrap>
          <Button title={text('plugins.triage.surface.detail.agent.start', 'Start a Session')} variant="secondary"
            disabled={entry.starting === true || entry.disabledReason !== undefined} disabledReason={entry.disabledReason} onPress={entry.start} />
          {entry.starting !== true && entry.disabledReason === undefined ? <Action.Control action={TRIAGE_SESSION_HANDOFF_ACTION_REF_V1}
            title={text('plugins.triage.surface.actions.sendToSession', 'Send to a Session…')} variant="secondary"
            controller={entry.sendControl} /> : <Button variant="secondary" disabled disabledReason={entry.disabledReason}
            title={text('plugins.triage.surface.actions.sendToSession', 'Send to a Session…')} onPress={() => {}} />}
        </Row>}
      </Step>
    );
  }
  const status = props.live.state === null ? null : describeTriageAgentStatusV1(props.live.state);
  const whereLabel = readTriageSessionWhereV1(props.live.state);
  const shown = findingsAbove ? [] : findings.proposals.slice(0, SHOWN_FINDINGS);
  // Reviews may be read in Review or linked-Session scope. Scoped rows may omit that optional
  // field; in that case use the story's current linked Session destination.
  const omittedFinding = findings.proposals[SHOWN_FINDINGS];
  const findingsSessionId = omittedFinding?.sessionId ?? props.sessions[0]?.sessionId;
  // The step names whose work it is (lab: "Claude's work"); the Session cards under it name each Session.
  const agentName = props.live.state?.agent?.displayName;
  const stepTitle = agentName === undefined
    ? text('plugins.triage.surface.detail.agent.workUnnamed', 'The agent\u2019s work')
    : text('plugins.triage.surface.detail.agent.work', '{agent}\u2019s work', { agent: agentName });
  const content = (
    <>
      {shown.length === 0 ? null : (
        <Stack gap="xsmall">
          <Text
            variant="label"
            value={pluralCount('surface.detail.agent.findings', findings.proposals.length,
              { one: '{count} finding', other: '{count} findings' })}
          />
          {shown.map((finding) => {
            const location = readTriageFindingLocationV1(finding.anchor);
            const severity = finding.findingSeverity;
            return (
              <Stack key={finding.id} gap="xsmall">
                {severity === undefined && location === null ? null : (
                  <Row gap="xsmall" align="center" wrap>
                    {severity === undefined ? null : (
                      <ReviewSeverity
                        presentation="badge"
                        severity={severity}
                        label={text(findingSeverityKey(severity), FINDING_SEVERITY_LABEL[severity])}
                        testID={`triage-finding-severity-${finding.id}`}
                      />
                    )}
                    {location === null ? null : <Text variant="micro" tone="secondary" value={location} numberOfLines={1} />}
                  </Row>
                )}
                <Text variant="reading" value={finding.body} />
              </Stack>
            );
          })}
          {omittedFinding === undefined || findingsSessionId === undefined ? null : (
            <Button
              titleKey="plugins.triage.surface.detail.agent.seeAll"
              title="See all"
              variant="plain"
              busy={opener.busySessionId !== null}
              onPress={() => { void opener.open(findingsSessionId); }}
            />
          )}
          {opener.failedSessionId === null ? null : (
            <Status tone="danger" labelKey="plugins.triage.surface.detail.sessionOpenFailed"
              label="This Session could not be opened." />
          )}
        </Stack>
      )}
    </>
  );
  if (props.variant === 'card') {
    const sessionId = props.liveSessionId ?? props.sessions[0]?.sessionId;
    if (sessionId === undefined) return null;
    return (
      <SessionCard
        sessionId={sessionId}
        read={props.live}
        status={status === null ? null : {
          label: text(status.labelKey, status.label, status.labelParams), tone: status.tone, live: status.live,
        }}
        onOpen={() => { void opener.open(sessionId); }}
        openBusy={opener.busySessionId === sessionId}
        testID="triage-activity-agent"
      >
        {shown.length === 0 ? null : content}
      </SessionCard>
    );
  }
  // Until the linked Sessions' live reads answer, the step holds its place with the story's own reading lines and
  // offers nothing to press: a "Loading…" card with a live Open is a promise the row cannot keep yet.
  const reading = props.live.status === 'loading'
    || props.sessions.some((session) => props.sessionStates?.get(session.sessionId)?.status === 'loading');
  if (reading) {
    return (
      <Step {...marker} title={stepTitle} testID="triage-story-agent">
        <TriageStoryLoadingLines label={text('plugins.triage.surface.detail.agent.reading', 'Reading the agent\u2019s work')} />
      </Step>
    );
  }
  return (
    <Step
      {...marker}
      title={stepTitle}
      trailing={whereLabel === undefined ? undefined : <Text variant="micro" tone="secondary" value={whereLabel} />}
      testID="triage-story-agent"
    >
      {content}
      <Stack gap="small">
      <TriageLinkedSessions
        {...(props.returnedSessionId === undefined ? {} : { returnedSessionId: props.returnedSessionId })}
        sessions={sessions}
        hasMore={props.hasMore}
        attention={props.attention}
        labelled={false}
        onSelect={unlinkedWorker === undefined ? props.onSelectSession : sessionId => {
          if (sessionId === unlinkedWorker) { void opener.open(sessionId); }
          else props.onSelectSession?.(sessionId);
        }}
        {...(props.sessionStates === undefined ? {} : { states: props.sessionStates })}
        {...(props.pageState === undefined ? {} : { pageState: props.pageState })}
        {...(props.onLoadMore === undefined ? {} : { onLoadMore: props.onLoadMore })}
      />
      {props.note === undefined ? null : <Text variant="meta" tone="secondary" value={props.note} />}
      {handOver}
      </Stack>
    </Step>
  );
}

const ANSWER_COPY: Readonly<Record<SessionPermissionAnswerV1, Readonly<{ key: string; fallback: string }>>> = Object.freeze({
  allowOnce: { key: 'plugins.triage.surface.detail.permission.allowOnce', fallback: 'Allow once' },
  allowForSession: { key: 'plugins.triage.surface.detail.permission.allowForSession', fallback: 'Always for this session' },
  deny: { key: 'plugins.triage.surface.detail.permission.deny', fallback: 'Deny' },
});

/** One answer the card offers, and what a press sends. */
type PermissionChoice = Readonly<{
  id: string;
  title: string;
  refuses: boolean;
  response: Pick<SessionPermissionResponseRequestV1, 'answer' | 'nativeChoice'>;
}>;

/**
 * A waiting agent's permission request, above the story rail (r0.42).
 *
 * It offers exactly the answers the host says this viewer may give, and
 * answers through the host's one Session permission owner — the same decision
 * the Session's own prompt makes. It flips nothing itself: the card leaves
 * when the Session's live state no longer lists the request.
 */
export function TriagePermissionCard(props: Readonly<{
  sessionId: string;
  /** The asking Session's live state: who asks (its Agent) and where it works. */
  state: SessionStateV1;
  request: SessionPendingPermissionV1;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const [pending, setPending] = React.useState<string | null>(null);
  const [refused, setRefused] = React.useState(false);
  const { nativeChoices, nativeChoiceAvailability } = props.request;
  // An Agent that brings its own choices replaces the shared answers. A lasting rule is left to the Session's own
  // prompt, which shows what it covers.
  const choices: readonly PermissionChoice[] = nativeChoices === undefined
    ? props.request.answers.map((choice) => ({
      id: choice, title: text(ANSWER_COPY[choice].key, ANSWER_COPY[choice].fallback), refuses: choice === 'deny', response: { answer: choice },
    }))
    : nativeChoices.choices
      .filter((choice) => choice.scope !== 'localPersistent' && choice.followUp === undefined
        && nativeChoiceAvailability?.find((availability) => availability.choiceId === choice.id)?.allowed !== false)
      .map((choice) => ({
        id: choice.id, title: choice.label, refuses: choice.decision === 'denied' || choice.decision === 'abort',
        response: { nativeChoice: { requirementId: nativeChoices.requirementId, choiceId: choice.id } },
      }));
  const answer = React.useCallback((choice: PermissionChoice) => {
    setPending(choice.id);
    setRefused(false);
    void (async () => {
      try {
        const result = await host.respondToSessionPermission({
          sessionId: props.sessionId,
          requestId: props.request.requestId,
          ...(props.request.createdAtMs === undefined ? {} : { requestCreatedAt: props.request.createdAtMs }),
          ...choice.response,
        });
        if (result.status !== 'answered') setRefused(true);
      } catch {
        setRefused(true);
      } finally {
        setPending(null);
      }
    })();
  }, [host, props.request.createdAtMs, props.request.requestId, props.sessionId]);

  // The Agent asks, never the Session's title ("Fix failing checks on #2476 wants to run…" names no one).
  const agent = props.state.agent;
  const title = agent === undefined
    ? text('plugins.triage.surface.detail.permission.title', 'The agent wants to run {tool}', { tool: props.request.toolName })
    : text('plugins.triage.surface.detail.permission.titleNamed', '{session} wants to run {tool}', {
      session: agent.displayName,
      tool: props.request.toolName,
    });
  const where = readTriageSessionWhereV1(props.state);
  return (
    <ApprovalPrompt
      testID="triage-permission-card"
      tone="attention"
      title={title}
      subtitle={props.request.summary}
      // The asking Agent's own mark when the catalog knows it; it stands alone, no tile.
      icon={agent?.brand === undefined
        ? <Icon name="review" size="small" tone="attention" />
        : <BrandMark pluginId={agent.brand.pluginId} size="small" externallyLabelled />}
      {...(where === undefined ? {} : {
        headerAccessory: <Text variant="micro" tone="secondary" value={where} numberOfLines={1} />,
      })}
      footer={(
        <Stack gap="small">
          {props.request.waiting ? (
            <Status
              tone="success"
              presentation="singleLineNotice"
              labelKey="plugins.triage.surface.detail.permission.answerWaitsForComputer"
              label="The agent gets this once its computer is on"
            />
          ) : choices.length === 0 ? (
            <Text
              variant="micro"
              tone="secondary"
              value={text('plugins.triage.surface.detail.permission.notYours', 'Someone who can approve this Session has to answer.')}
            />
          ) : (
            <Row gap="small" wrap>
              {choices.map((choice, index) => (
                <Button
                  key={choice.id}
                  title={choice.title}
                  variant={index === 0 ? 'primary' : choice.refuses ? 'plain' : 'secondary'}
                  busy={pending === choice.id}
                  disabled={pending !== null && pending !== choice.id}
                  onPress={() => answer(choice)}
                />
              ))}
            </Row>
          )}
          {refused && !props.request.waiting ? (
            <Status
              tone="warning"
              labelKey="plugins.triage.surface.detail.permission.refused"
              label="That answer did not reach the Session. It may already have been answered."
            />
          ) : null}
        </Stack>
      )}
    >
      {props.request.command === undefined ? null : <CodeBlock code={props.request.command} />}
    </ApprovalPrompt>
  );
}
