import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { SessionAwarenessProjectionV1 } from '@happier-dev/protocol/sessions/awareness/projectionV1';
import { buildAgentRequestSemanticSummary, describeAgentRequestSubject } from '@happier-dev/protocol/activity/agentRequestSummary';
import type { SessionPendingRequest } from '@happier-dev/session-core/pending';

import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { readSessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import type { SessionBotRowHoverNextRun } from './SessionBotRowHoverNext';

const LazySessionBotRowHoverNext = React.lazy(() =>
  import('./SessionBotRowHoverNext').then((module) => ({
    default: module.SessionBotRowHoverNext,
  })),
);
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { useHoverPreviewPopover } from '@/components/ui/popover/useHoverPreviewPopover';
import { Text } from '@/components/ui/text/Text';
import { describeWorkStatusBucket } from '@/components/work/status/workStatusBuckets';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import {
  getSessionWorkContextParts,
  presentSessionAwarenessNowLineV1,
} from '@/utils/sessions/sessionUtils';
import { formatShortRelativeTimeAt } from '@/utils/time/formatShortRelativeTime';

const CARD_WIDTH_PX = 320;
const CARD_MAX_HEIGHT_PX = 480;
/** The identity size every Bot header uses (the Work popover's Bot row, lab S2 and this card). */
const FACE_PX = 32;

type HoverCardSession = Session | SessionListRenderableSession;

export type SessionBotRowHoverFacts = Readonly<{
  session: HoverCardSession;
  serverId: string | null;
  name: string;
  /** The row's own projection of what the Bot does now (its awareness), so the card reads what the row reads. */
  awareness: SessionAwarenessProjectionV1;
  /** The request the Bot waits on, as the row's status facts selected it (the oldest); none when nothing waits. */
  request: SessionPendingRequest | undefined;
}>;

/**
 * A Bot row's hover card (lab session-orchestration `list-L1` hover): resting the pointer on a Bot's row in the
 * Sessions list previews who it is and where its work stands, beside the row: its face, name and where it runs,
 * its purpose, what it asks you now, what runs now and what is scheduled next, how many of its sessions need you,
 * and Open. The pointer timing is the shared hover preview owner's (no timer runs while idle); moving onto the
 * card keeps it open. Everything inside is read only while the card shows. Web only: a touch row has no hover.
 */
export function SessionBotRowHoverCard(
  props: Readonly<{
    facts: SessionBotRowHoverFacts;
    onOpen: () => void;
    testID: string;
    children: React.ReactNode;
  }>,
): React.ReactElement {
  const { mode, close, hoverProps, panelHoverProps, popoverLayer } =
    useHoverPreviewPopover({ enabled: true });
  const anchorRef = React.useRef<View>(null);
  const { onOpen } = props;
  const open = React.useCallback(() => {
    close();
    onOpen();
  }, [close, onOpen]);
  return (
    // A press on the row opens the Session itself; the preview gives way to it.
    <View
      ref={anchorRef}
      collapsable={false}
      {...hoverProps}
      onPointerDown={close}
    >
      {props.children}
      {mode !== 'closed' ? (
        <Popover
          open
          anchorRef={anchorRef}
          autoFocusOnOpen={mode !== 'preview'}
          layer={popoverLayer}
          // Beside the row, top-aligned with it, so it never covers the rows above (as the row's request peek).
          placement="right"
          boundaryRef={null}
          gap={8}
          edgePadding={{ horizontal: 8, vertical: 8 }}
          portal={{
            web: true,
            native: true,
            matchAnchorWidth: false,
            anchorAlign: 'start',
            anchorAlignVertical: 'start',
          }}
          maxWidthCap={CARD_WIDTH_PX}
          maxHeightCap={CARD_MAX_HEIGHT_PX}
          accessibilityLabel={props.facts.name}
          onRequestClose={close}
        >
          {({ maxHeight, maxWidth }) => (
            <View testID={`${props.testID}:card`} {...panelHoverProps}>
              <FloatingOverlay
                maxHeight={Math.min(maxHeight, CARD_MAX_HEIGHT_PX)}
                surfaceChrome="theme"
                containerStyle={{ width: Math.min(maxWidth, CARD_WIDTH_PX) }}
              >
                <SessionBotRowHoverBody
                  facts={props.facts}
                  onOpen={open}
                  testID={props.testID}
                />
              </FloatingOverlay>
            </View>
          )}
        </Popover>
      ) : null}
    </View>
  );
}

const SessionBotRowHoverBody = React.memo(function SessionBotRowHoverBody(
  props: Readonly<{
    facts: SessionBotRowHoverFacts;
    onOpen: () => void;
    testID: string;
  }>,
) {
  const { session, serverId, name, awareness, request } = props.facts;
  const face = React.useMemo(
    () => readSessionBotFaceFacts(session, serverId),
    [serverId, session],
  );
  const context = getSessionWorkContextParts(session, serverId);
  const meta = joinHappierFacts(context.locationLabel, context.agentLabel);
  const name_ = name.trim();
  const purpose = readSessionOwnerMetadataView(session)?.summary?.text?.trim();
  const nowLine = presentSessionAwarenessNowLineV1(awareness);
  const reports = session.managedSessions;
  const needYou = reports?.needsYou ?? 0;
  const working = reports?.working ?? 0;
  const homeId = serverId
    ? resolvePortableServerIdentityForRoutingId(serverId)
    : null;
  return (
    <View testID={`${props.testID}:body`} style={styles.body}>
      <View style={styles.header}>
        {face ? (
          <SessionBotFace facts={face} size={FACE_PX} motion={false} />
        ) : null}
        <View style={styles.headerText}>
          <Text
            variant="label"
            emphasis="semiBold"
            numberOfLines={1}
            style={styles.primary}
          >
            {name_}
          </Text>
          {meta ? (
            <Text variant="meta" numberOfLines={1} style={styles.secondary}>
              {meta}
            </Text>
          ) : null}
        </View>
      </View>
      {purpose && purpose !== name_ ? (
        <Text variant="meta" numberOfLines={3} style={styles.purpose}>
          {purpose}
        </Text>
      ) : null}
      {request ? (
        <SessionBotRowHoverRequest request={request} testID={props.testID} />
      ) : null}
      {nowLine || homeId ? (
        <View style={styles.lines}>
          {nowLine ? (
            <HoverLine
              icon="circle"
              label={t('sessionWork.list.botCardNow')}
              text={nowLine}
            />
          ) : null}
          {homeId ? (
            <SessionBotRowHoverNext homeId={homeId} sessionId={session.id} />
          ) : null}
        </View>
      ) : null}
      <View style={styles.footer}>
        <Text variant="meta" numberOfLines={1} style={styles.footerFacts}>
          {needYou > 0 ? (
            <Text
              variant="meta"
              emphasis="semiBold"
              style={styles.attentionInk}
            >
              {t('sessionWork.strip.needsYou', { count: needYou })}
            </Text>
          ) : null}
          {needYou > 0 && working > 0 ? (
            <Text variant="meta" style={styles.secondary}>
              {' · '}
            </Text>
          ) : null}
          {working > 0 ? (
            <Text variant="meta" style={styles.secondary}>
              {t('sessionWork.strip.stillWorking', { count: working })}
            </Text>
          ) : null}
        </Text>
        <RoundButton
          testID={`${props.testID}:open`}
          size="small"
          display="secondary"
          title={t('common.open')}
          onPress={props.onOpen}
        />
      </View>
    </View>
  );
});

/** What the Bot waits on, in the request-summary owner's words: the question's heading and the question, and how long it has waited. */
function SessionBotRowHoverRequest(
  props: Readonly<{ request: SessionPendingRequest; testID: string }>,
) {
  const { request } = props;
  const summary = React.useMemo(
    () =>
      buildAgentRequestSemanticSummary({
        kind: request.kind,
        toolName: request.tool,
        toolInput: request.arguments,
        questionV1: request.questionV1,
      }),
    [request],
  );
  const question = summary.questions[0];
  const heading =
    request.kind === 'permission'
      ? summary.toolLabel
      : question?.header?.trim() || null;
  const body =
    request.kind === 'permission'
      ? (describeAgentRequestSubject(summary) ?? (summary.shellCommandMissing ? t('tools.common.permissionSummary.commandUnstated') : null))
      : summary.firstQuestionText;
  const age =
    typeof request.createdAt === 'number'
      ? formatShortRelativeTimeAt(request.createdAt, Date.now())
      : null;
  return (
    <View testID={`${props.testID}:request`} style={styles.request}>
      <View style={styles.requestHead}>
        <View style={styles.attentionDot} />
        <Text variant="meta" emphasis="semiBold" style={styles.attentionInk}>
          {describeWorkStatusBucket('needs_you')}
        </Text>
        {heading ? (
          <>
            <Text variant="meta" style={styles.secondary}>
              ·
            </Text>
            <Icon
              name={request.kind === 'permission' ? 'shield' : 'question'}
              size={ICON_SIZE.xs}
            />
            <Text
              variant="meta"
              emphasis="medium"
              numberOfLines={1}
              style={[styles.primary, styles.shrink]}
            >
              {heading}
            </Text>
          </>
        ) : null}
        {age ? (
          <Text variant="meta" style={[styles.secondary, styles.requestAge]}>
            {age}
          </Text>
        ) : null}
      </View>
      {body ? (
        <Text
          variant="body"
          emphasis="medium"
          numberOfLines={3}
          style={styles.primary}
        >
          {body}
        </Text>
      ) : null}
    </View>
  );
}

const renderBotNextRunLine = (nextRun: SessionBotRowHoverNextRun) => (
  <HoverLine
    icon="calendar"
    label={t('sessionWork.list.botCardNext')}
    text={nextRun.title}
    meta={nextRun.when}
  />
);

function SessionBotRowHoverNext(
  props: Readonly<{ homeId: string; sessionId: string }>,
) {
  return (
    <React.Suspense fallback={null}>
      <LazySessionBotRowHoverNext
        homeId={props.homeId}
        sessionId={props.sessionId}
        renderNextRun={renderBotNextRunLine}
      />
    </React.Suspense>
  );
}

function HoverLine(
  props: Readonly<{
    icon: React.ComponentProps<typeof Icon>['name'];
    label: string;
    text: string;
    meta?: string;
  }>,
) {
  return (
    <View style={styles.line}>
      <Icon name={props.icon} size={ICON_SIZE.xs} />
      <Text variant="meta" style={[styles.secondary, styles.lineLabel]}>
        {props.label}
      </Text>
      <Text
        variant="meta"
        numberOfLines={1}
        style={[styles.primary, styles.shrink]}
      >
        {props.text}
      </Text>
      {props.meta ? (
        <Text variant="meta" style={[styles.secondary, styles.lineMeta]}>
          {props.meta}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: {
    paddingTop: theme.space.s16,
    paddingBottom: theme.space.s12,
    gap: theme.space.s12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s12,
    paddingHorizontal: theme.space.s16,
  },
  headerText: { flex: 1, minWidth: 0, gap: theme.space.s2 },
  primary: { color: theme.colors.text.primary },
  secondary: { color: theme.colors.text.secondary },
  shrink: { flexShrink: 1, minWidth: 0 },
  attentionInk: { color: theme.colors.state.attention.textForeground },
  purpose: {
    color: theme.colors.text.secondary,
    paddingHorizontal: theme.space.s16,
  },
  // The one tinted block (amber needs you): the request itself, inset from the card's edge.
  request: {
    marginHorizontal: theme.space.s12,
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s10,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.state.attention.background,
    gap: theme.space.s6,
  },
  requestHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    minWidth: 0,
  },
  requestAge: { marginLeft: 'auto', paddingLeft: theme.space.s8 },
  attentionDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: theme.colors.state.attention.foreground,
  },
  lines: { paddingHorizontal: theme.space.s16, gap: theme.space.s8 },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    minWidth: 0,
  },
  lineLabel: { width: 36 },
  lineMeta: { marginLeft: 'auto', paddingLeft: theme.space.s8 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    paddingTop: theme.space.s12,
    paddingHorizontal: theme.space.s16,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
  },
  footerFacts: { flex: 1, minWidth: 0 },
}));
