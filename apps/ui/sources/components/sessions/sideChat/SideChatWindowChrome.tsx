import * as React from 'react';
import { PanResponder, Platform, Pressable, View, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { projectSessionObservedControlsV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { readCurrentUiContextLabel } from '@/components/appShell/currentUiContext/currentUiContextLabel';
import { readClaimedSideChatRenderer, readSideChatRendererBinding, readSideChatRendererId, subscribeSideChatRendererId } from '@/components/appShell/currentUiContext/sideChatCurrentUiRoute';
import { useOptionalCurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import type { CurrentUiContextRecordRef } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { useCurrentRoutePathnameSelector } from '@/components/appShell/workspace/currentRouteLocation';
import { isSessionBot } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon } from '@/components/ui/icons/Icon';
import { FLOATING_OVERLAY_METRICS } from '@/components/ui/overlays/floatingOverlayMetrics';
import { SurfaceRim } from '@/components/ui/surfaces/SurfaceRim';
import { Text } from '@/components/ui/text/Text';
import { SheetGrabberMark } from '@/modal/components/card/sheetDragDismiss';
import { shadowLevelStyle } from '@/shadowElevation';
import { resolveSessionModelLabel } from '@/sync/domains/models/modelOptions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { findSessionListLookupSession } from '@/sync/domains/session/listing/sessionListLookupState';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readSessionListRenderableSharedMetadata } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { useSessionListRowAndDetailSelector, useSessionListRowSelector, useSessionSelector } from '@/sync/store/hooks';
import type { StorageState } from '@/sync/store/types';
import { t } from '@/text';
import { isSessionWriteKnownDenied } from '@/utils/sessions/deriveTranscriptInteraction';
import { getSessionName, getSessionWorkContextParts, useSessionStatus } from '@/utils/sessions/sessionUtils';

import {
  resolveSideChatSheetDetent,
  type SideChatSheetDetentChange,
} from './sideChatSheetDetent';

const RADIUS = FLOATING_OVERLAY_METRICS.radiusPx;
const SHEET_CORNERS = Object.freeze({ borderTopLeftRadius: RADIUS, borderTopRightRadius: RADIUS });
const BOX_CORNERS = Object.freeze({ borderRadius: RADIUS });
const SHEET_RIM_OFFSET = Object.freeze({ bottom: -2 * RADIUS });
// Without this a phone browser takes the same finger for its own scroll and cancels the drag.
const GRABBER_DRAG_STYLE = (Platform.OS === 'web' ? { touchAction: 'none', userSelect: 'none' } : {}) as ViewStyle;
const EMPTY_ADDRESS = Object.freeze({ serverId: '', sessionId: '' });
const noContextLabel = () => null;
const noContextSubscription = () => () => {};
const isHomePath = (pathname: string) => pathname === '/';

export type SideChatDraftIdentity = Readonly<{
  agentId: string | null;
  label: string | null;
  machineId: string | null;
}>;

type SideChatHeaderFacts = Readonly<{
  title: string | null;
  agentId: string | null;
  machineId: string | null;
  subtitle: string | null;
}>;

const EMPTY_HEADER_FACTS: SideChatHeaderFacts = Object.freeze({
  title: null,
  agentId: null,
  machineId: null,
  subtitle: null,
});

function equalSideChatHeaderFacts(left: SideChatHeaderFacts, right: SideChatHeaderFacts): boolean {
  return (
    left.title === right.title &&
    left.agentId === right.agentId &&
    left.machineId === right.machineId &&
    left.subtitle === right.subtitle
  );
}

function selectSideChatHeaderFacts(
  state: StorageState,
  sessionId: string,
  serverId: string,
  includeTitle: boolean,
): SideChatHeaderFacts {
  if (!sessionId) return EMPTY_HEADER_FACTS;
  const direct = state.sessions[sessionId];
  const qualifiedDirect =
    direct && (!serverId || areServerProfileIdentifiersEquivalent(direct.serverId, serverId))
      ? direct
      : undefined;
  const listed = serverId
    ? (readSessionListRowForServerId(state.sessionListRowsByServerId, serverId, sessionId) ?? undefined)
    : findSessionListLookupSession(state, sessionId)?.session;
  const displayRow = listed ?? qualifiedDirect;
  const session = qualifiedDirect ?? listed;
  if (!displayRow && !session) return EMPTY_HEADER_FACTS;
  const displaySource = displayRow
    ? {
        id: displayRow.id,
        archivedAt: displayRow.archivedAt,
        serverId: serverId || qualifiedDirect?.serverId,
        encryptionMode: displayRow.encryptionMode,
        encryptedContentAvailability: displayRow.encryptedContentAvailability,
        lockedDisplayTitle: displayRow.lockedDisplayTitle,
        access: displayRow.access,
        accessLevel: displayRow.accessLevel,
        metadata:
          displayRow === qualifiedDirect
            ? qualifiedDirect.metadata
            : readSessionListRenderableSharedMetadata(displayRow),
        metadataLayoutVersion: displayRow.metadataLayoutVersion,
        ownerMetadataView:
          displayRow === qualifiedDirect
            ? qualifiedDirect.ownerMetadataView
            : 'ownerMetadataView' in displayRow
              ? displayRow.ownerMetadataView
              : qualifiedDirect?.ownerMetadataView,
      }
    : null;
  const identitySource = qualifiedDirect ?? displaySource;
  const work = identitySource ? getSessionWorkContextParts(identitySource, serverId) : null;
  const agentId = session ? readSessionRowPresentationAgentId(session) : null;
  const ownerMetadata = qualifiedDirect ? readSessionOwnerMetadataView(qualifiedDirect) : null;
  const modelId = projectSessionObservedControlsV1(ownerMetadata)?.model?.id ?? qualifiedDirect?.modelMode;
  const model = agentId && modelId ? resolveSessionModelLabel(agentId, qualifiedDirect?.composerOptionsInput, modelId) : null;
  return {
    title: includeTitle && displaySource
      ? getSessionName(displaySource, serverId, { snapshotOnly: true })
      : null,
    agentId,
    machineId: work?.machineId ?? null,
    subtitle: [work?.agentLabel, model, work?.locationLabel].filter(Boolean).join(' · ') || null,
  };
}

/**
 * The expanded window uses solid floating paper and the large panel's elevation so it stays legible over
 * the Home hero. The sheet is anchored to the bottom edge, so its rim and corners show only at the top.
 */
export const SideChatWindowSurface = React.memo(function SideChatWindowSurface(
  props: Readonly<{
    shape: 'window' | 'sheet' | 'bar';
    focused: boolean;
    testID?: string;
    children: React.ReactNode;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const sheet = props.shape === 'sheet';
  const corners = sheet ? SHEET_CORNERS : BOX_CORNERS;
  const shadow = shadowLevelStyle(
    theme.colors.shadowLevels[props.shape === 'window' ? (props.focused ? 6 : 5) : (props.focused ? 4 : 2)],
  );
  return (
    <View
      testID={props.testID}
      style={[props.shape === 'bar' ? null : styles.fill, corners, shadow]}
    >
      <GlassSurface
        enabled={props.shape !== 'window'}
        surfaceGroup="floating"
        floatingRole="panel"
        finishRole="floating"
        style={[
          props.shape === 'bar' ? null : styles.fill,
          styles.clip,
          corners,
        ]}
      >
        {props.children}
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, styles.clip, corners]}
        >
          <View
            pointerEvents="none"
            style={[styles.rim, sheet ? SHEET_RIM_OFFSET : null]}
          >
            <SurfaceRim role="floating" radius={RADIUS} border="modal" />
          </View>
        </View>
      </GlassSurface>
    </View>
  );
});

function useSideChatHeaderFacts(address: SessionAddress, includeTitle: boolean): SideChatHeaderFacts {
  const { serverId, sessionId } = address;
  const memoRef = React.useRef<{
    sessionId: string;
    serverId: string;
    includeTitle: boolean;
    direct: StorageState['sessions'][string] | undefined;
    directServerId: unknown;
    directMetadata: unknown;
    directOwnerMetadataView: unknown;
    directComposerOptions: unknown;
    directModelMode: unknown;
    directArchivedAt: unknown;
    directLockedTitle: unknown;
    directAccess: unknown;
    directAccessLevel: unknown;
    directEncryptionMode: unknown;
    directEncryptedContentAvailability: unknown;
    directMetadataLayoutVersion: unknown;
    listed: unknown;
    listedMetadata: unknown;
    listedOwnerMetadataView: unknown;
    listedArchivedAt: unknown;
    listedLockedTitle: unknown;
    listedAccess: unknown;
    listedAccessLevel: unknown;
    listedEncryptionMode: unknown;
    listedEncryptedContentAvailability: unknown;
    listedMetadataLayoutVersion: unknown;
    facts: SideChatHeaderFacts;
  } | null>(null);
  const select = React.useCallback(
    (state: StorageState) => {
      if (!sessionId) return EMPTY_HEADER_FACTS;
      const direct = state.sessions[sessionId];
      const listed = serverId
        ? (readSessionListRowForServerId(state.sessionListRowsByServerId, serverId, sessionId) ?? undefined)
        : findSessionListLookupSession(state, sessionId)?.session;
      const prev = memoRef.current;
      const directSame = prev !== null && (
        prev.direct === direct || (
          prev.direct !== undefined && direct !== undefined
          && prev.directServerId === direct.serverId
          && prev.directMetadata === direct.metadata
          && prev.directOwnerMetadataView === direct.ownerMetadataView
          && prev.directComposerOptions === direct.composerOptionsInput
          && prev.directModelMode === direct.modelMode
          && prev.directArchivedAt === direct.archivedAt
          && prev.directLockedTitle === direct.lockedDisplayTitle
          && prev.directAccess === direct.access
          && prev.directAccessLevel === direct.accessLevel
          && prev.directEncryptionMode === direct.encryptionMode
          && prev.directEncryptedContentAvailability === direct.encryptedContentAvailability
          && prev.directMetadataLayoutVersion === direct.metadataLayoutVersion
        )
      );
      const listedSame = prev !== null && (
        prev.listed === listed || (
          prev.listed !== undefined && listed !== undefined
          && prev.listedMetadata === listed.metadata
          && prev.listedOwnerMetadataView === ('ownerMetadataView' in listed ? listed.ownerMetadataView : undefined)
          && prev.listedArchivedAt === listed.archivedAt
          && prev.listedLockedTitle === listed.lockedDisplayTitle
          && prev.listedAccess === listed.access
          && prev.listedAccessLevel === listed.accessLevel
          && prev.listedEncryptionMode === listed.encryptionMode
          && prev.listedEncryptedContentAvailability === listed.encryptedContentAvailability
          && prev.listedMetadataLayoutVersion === listed.metadataLayoutVersion
        )
      );
      if (
        prev &&
        prev.sessionId === sessionId &&
        prev.serverId === serverId &&
        prev.includeTitle === includeTitle &&
        directSame &&
        listedSame
      ) {
        return prev.facts;
      }
      const facts = selectSideChatHeaderFacts(state, sessionId, serverId, includeTitle);
      memoRef.current = {
        sessionId,
        serverId,
        includeTitle,
        direct,
        directServerId: direct?.serverId,
        directMetadata: direct?.metadata,
        directOwnerMetadataView: direct?.ownerMetadataView,
        directComposerOptions: direct?.composerOptionsInput,
        directModelMode: direct?.modelMode,
        directArchivedAt: direct?.archivedAt,
        directLockedTitle: direct?.lockedDisplayTitle,
        directAccess: direct?.access,
        directAccessLevel: direct?.accessLevel,
        directEncryptionMode: direct?.encryptionMode,
        directEncryptedContentAvailability: direct?.encryptedContentAvailability,
        directMetadataLayoutVersion: direct?.metadataLayoutVersion,
        listed,
        listedMetadata: listed?.metadata,
        listedOwnerMetadataView: listed && 'ownerMetadataView' in listed ? listed.ownerMetadataView : undefined,
        listedArchivedAt: listed?.archivedAt,
        listedLockedTitle: listed?.lockedDisplayTitle,
        listedAccess: listed?.access,
        listedAccessLevel: listed?.accessLevel,
        listedEncryptionMode: listed?.encryptionMode,
        listedEncryptedContentAvailability: listed?.encryptedContentAvailability,
        listedMetadataLayoutVersion: listed?.metadataLayoutVersion,
        facts,
      };
      return facts;
    },
    [includeTitle, serverId, sessionId],
  );
  return useSessionListRowAndDetailSelector(serverId, sessionId, select, equalSideChatHeaderFacts);
}

/**
 * Identity, title and place on the left; the header's empty space is where the window is dragged from, so the
 * switcher trigger is the chevron beside the title, never the title itself.
 */
export const SideChatWindowTitle = React.memo(function SideChatWindowTitle(
  props: Readonly<{
    address: SessionAddress | null;
    serverId?: string;
    draftIdentity?: SideChatDraftIdentity;
    compact?: boolean;
    /** What the minimized bar says once the Session's turn is over; it gets the status line to fall back on. */
    renderSettled?: (status: React.ReactNode) => React.ReactNode;
    title?: string;
    note?: string | null;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const facts = useSideChatHeaderFacts(props.address ?? EMPTY_ADDRESS, props.title === undefined);
  const title = props.title ?? facts.title ?? t(props.address ? 'sideChat.title' : 'sideChat.new');
  const detail = props.note ?? (props.compact ? null : props.draftIdentity?.label ?? facts.subtitle);
  const agentId = props.draftIdentity?.agentId ?? facts.agentId;
  return (
    <View style={styles.titleRow}>
      <View style={styles.identity}>
        {agentId ? (
          <SessionAgentCatalogIdentityIcon
            agentId={agentId}
            machineId={props.draftIdentity?.machineId ?? facts.machineId}
            serverId={props.address?.serverId ?? props.serverId ?? null}
            size={18}
          />
        ) : (
          <Icon
            name="chat-circle"
            size={18}
            color={theme.colors.text.secondary}
          />
        )}
      </View>
      <View style={[styles.titleText, props.compact && styles.compactTitleText]}>
        <Text variant="label" emphasis="semiBold" style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        {detail ? (
          <Text variant="meta" style={styles.detail} numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
      {props.compact && props.address ? <SideChatMinimizedStatus address={props.address} renderSettled={props.renderSettled} /> : null}
    </View>
  );
});

const selectMinimizedStatusRow = (row: SessionListRenderableSession | null) => row;

function SideChatMinimizedStatus({ address, renderSettled }: Readonly<{
  address: SessionAddress;
  renderSettled?: (status: React.ReactNode) => React.ReactNode;
}>) {
  const { serverId, sessionId } = address;
  const session = useSessionListRowSelector(serverId, sessionId, selectMinimizedStatusRow);
  const status = useSessionStatus(session, { subscribeToSession: false, subscribeToTranscript: false, subscribeToClock: false });
  const line = status?.shouldShowStatus ? (
    <View style={styles.minimizedStatus} accessibilityLiveRegion="polite">
      {status.isPulsing ? <ActivitySpinner size={12} color={status.statusDotColor} accessible={false} /> : null}
      <Text variant="meta" style={[styles.detail, styles.minimizedStatusText]} numberOfLines={1}>
        {status.statusText}
      </Text>
    </View>
  ) : null;
  // A finished turn is when its edit matters most, and its reply counts as unread while the chat is minimized.
  // Work, requests, mentions, failures and offline keep their own line.
  const settled = !status?.shouldShowStatus || status.bucket === 'finished' || status.state === 'ready'
    || (status.state === 'unread' && status.awareness.operational.primary === 'ready');
  return settled && renderSettled ? renderSettled(line) : line;
}

/** Who may read this screen through the chat: Plan F SEC F1 lets only this person's own turns read it. */
type SideChatScreenReach = 'own' | 'othersTurn' | 'notShared';

function readSideChatScreenReach(session: Session | null): SideChatScreenReach {
  if (!session) return 'own';
  // A viewer sends no turns, so no turn reads this screen (lab across:viewer). Access not read yet is no such fact.
  if (isSessionWriteKnownDenied(session)) return 'notShared';
  // Others' turns reach a Bot or a Session shared with this person; they get the typed refusal (lab across:bot).
  return isSessionBot(session) || isSessionAccessRecipient(session.access, session.accessLevel) ? 'othersTurn' : 'own';
}

/** The pinned record is not mounted on this screen: its edits wait for it, and the label says so (lab across:away). */
const OFF_SCREEN = '\u0000off-screen';

/** A pinned record's own title from when it was on screen; the pin itself carries only its address. */
export type SideChatPinTitle = Readonly<{ pin: CurrentUiContextRecordRef; label: string }>;

export const SideChatSessionContext = React.memo(function SideChatSessionContext(props: Readonly<{
  scope: ServerAccountScope;
  address: SessionAddress;
  pinTitle: React.RefObject<SideChatPinTitle | null>;
  reclaim: () => void | Promise<void>;
}>) {
  const { address, scope, pinTitle, reclaim } = props;
  const claimedBy = useSessionSelector(address.sessionId, address.serverId, readClaimedSideChatRenderer);
  const rendererId = React.useSyncExternalStore(subscribeSideChatRendererId, readSideChatRendererId, noContextLabel);
  if (readSideChatRendererBinding(claimedBy, rendererId)?.status !== 'unavailable') return <SideChatContextChip address={address} scope={scope} pinTitle={pinTitle} />;

  const reclaimLabel = t('sideChat.reclaim');
  return (
    <View style={styles.contextRow}>
      <View style={styles.contextChip} testID="side-chat-context-unavailable" accessibilityRole="text">
        <Text variant="meta" emphasis="medium" style={styles.title}>{t('sideChat.contextUnavailable')}</Text>
      </View>
      {rendererId ? <IconButton iconName="link" variant="plain" accessibilityLabel={reclaimLabel}
        tooltip={reclaimLabel} tooltipPlacement="bottom" onPress={reclaim} /> : null}
    </View>
  );
});

export const SideChatContextChip = React.memo(function SideChatContextChip(props: Readonly<{
  scope: ServerAccountScope;
  address?: SessionAddress;
  recordPin?: CurrentUiContextRecordRef;
  /** Held by the window, which outlives this chip through Minimize, Dock and Float. */
  pinTitle: React.RefObject<SideChatPinTitle | null>;
}>) {
  const { theme } = useUnistyles();
  const reader = useOptionalCurrentUiContextReader();
  const isOnHome = useCurrentRoutePathnameSelector(isHomePath);
  const { address, scope, pinTitle } = props;
  const savedPin = useSessionSelector(address?.sessionId ?? '', address?.serverId ?? scope.serverId, session =>
    session ? readSessionOwnerMetadataView(session)?.sideChatUiRouteV1?.recordPin : undefined,
  );
  const reach = useSessionSelector(address?.sessionId ?? '', address?.serverId ?? scope.serverId, readSideChatScreenReach);
  const recordPin = address ? savedPin : props.recordPin;
  const readLabel = React.useCallback(() => {
    const snapshot = reader?.readCurrentUiContext(recordPin, scope);
    if (!snapshot) return recordPin ? OFF_SCREEN : null;
    return readCurrentUiContextLabel(snapshot);
  }, [reader, recordPin, scope]);
  const contextLabel = React.useSyncExternalStore(reader?.subscribe ?? noContextSubscription, readLabel, noContextLabel);
  const offScreen = contextLabel === OFF_SCREEN;
  React.useEffect(() => {
    if (recordPin && contextLabel && !offScreen) pinTitle.current = { pin: recordPin, label: contextLabel };
  }, [contextLabel, offScreen, pinTitle, recordPin]);
  const rememberedTitle = offScreen && pinTitle.current && recordPin
    && pinTitle.current.pin.kind === recordPin.kind && pinTitle.current.pin.id === recordPin.id ? pinTitle.current.label : null;
  const label = offScreen ? rememberedTitle : contextLabel ?? (!recordPin && isOnHome ? t('common.home') : null);
  const detail = offScreen ? [rememberedTitle, t('sideChat.notOnScreen')].filter(Boolean).join(' · ') : label;

  if (reach === 'notShared') return (
    <View style={styles.contextRow}>
      <View style={styles.contextChip} testID="side-chat-window-context" accessibilityRole="text">
        <Icon name="eye-slash" color={theme.colors.text.secondary} size={13} />
        <Text variant="meta" emphasis="medium" style={styles.title}>{t('sideChat.screenNotShared')}</Text>
      </View>
    </View>
  );
  if (!recordPin && !label) return null;
  return (
    <View style={styles.contextRow}>
      <View style={[styles.contextChip, recordPin ? styles.pinnedChip : null]} testID="side-chat-window-context">
        <Icon name={recordPin ? 'push-pin' : 'eye'} color={recordPin ? theme.colors.state.info.border : theme.colors.text.secondary} size={13} />
        <Text variant="meta" emphasis="medium" style={styles.title}>{t(recordPin ? 'projects.groups.pinned' : 'sideChat.followsScreen')}</Text>
        {detail ? <Text variant="meta" numberOfLines={1} style={styles.contextDetail}>{detail}</Text> : null}
      </View>
      {reach === 'othersTurn'
        ? <Text variant="meta" numberOfLines={1} style={styles.contextNote} testID="side-chat-window-context-note">{t('sideChat.onlyYourTurns')}</Text>
        : null}
    </View>
  );
});

/**
 * The phone sheet's grabber: the app sheet's own grabber, here stepping between the medium and large detents
 * (and down to the bar) on a vertical drag. A tap, Switch Access or a screen reader toggles the detent, since
 * the drawn grabber itself is hidden from assistive technology.
 */
export const SideChatSheetGrabber = React.memo(function SideChatSheetGrabber(
  props: Readonly<{
    large: boolean;
    sheetHeightPx: number;
    onChange: (change: SideChatSheetDetentChange) => void;
  }>,
): React.ReactElement {
  const latest = React.useRef(props);
  latest.current = props;
  const pan = React.useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_event, gesture) =>
          Math.abs(gesture.dy) > Math.abs(gesture.dx),
        onPanResponderRelease: (_event, gesture) => {
          const { large, sheetHeightPx, onChange } = latest.current;
          const change = resolveSideChatSheetDetent({
            large,
            translationY: gesture.dy,
            velocityY: gesture.vy,
            sheetHeightPx,
          });
          if (change) onChange(change);
        },
      }),
    [],
  );
  const toggleDetent = React.useCallback(() => {
    latest.current.onChange(latest.current.large ? 'medium' : 'large');
  }, []);
  return (
    // The drag stands around the button: a pressed button gives a move only to what contains it.
    <View {...pan.panHandlers} style={GRABBER_DRAG_STYLE}>
      <Pressable
        accessibilityRole="button"
        testID="side-chat-sheet-grabber"
        accessibilityLabel={t(props.large ? 'sideChat.shrink' : 'sideChat.expand')}
        aria-expanded={props.large}
        onPress={toggleDetent}
      >
        <SheetGrabberMark />
      </Pressable>
    </View>
  );
});

/** The context chip's own height; a floating window's minimum size adds it to its header, composer and the row's gap. */
export const SIDE_CHAT_CONTEXT_CHIP_MIN_HEIGHT = 26;

const styles = StyleSheet.create((theme) => ({
  fill: { flex: 1, minHeight: 0, minWidth: 0 },
  clip: { overflow: 'hidden' },
  rim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  titleRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
  },
  identity: { flexShrink: 0, alignItems: 'center', justifyContent: 'center' },
  titleText: { flexShrink: 1, minWidth: 0 },
  compactTitleText: { flexGrow: 1, flexBasis: 0 },
  // Text has no default colour: the title takes the theme's ink, or a dark surface shows the browser's black.
  title: { color: theme.colors.text.primary },
  detail: { color: theme.colors.text.secondary },
  minimizedStatus: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 1, minWidth: 0 },
  minimizedStatusText: { flexShrink: 1 },
  contextRow: { flexDirection: 'row', columnGap: theme.space.s8, paddingHorizontal: theme.space.s12, paddingBottom: theme.space.s8 },
  contextChip: {
    flexDirection: 'row', alignItems: 'center', gap: theme.space.s6,
    minWidth: 0, flexShrink: 1, minHeight: SIDE_CHAT_CONTEXT_CHIP_MIN_HEIGHT, borderRadius: 13,
    paddingHorizontal: theme.space.s8, backgroundColor: theme.colors.surface.selected,
  },
  pinnedChip: { backgroundColor: theme.colors.state.info.background },
  contextDetail: { color: theme.colors.text.secondary, flexShrink: 1, minWidth: 0 },
  contextNote: { color: theme.colors.text.secondary, flexShrink: 1, minWidth: 0, alignSelf: 'center', marginLeft: 'auto' },
}));
