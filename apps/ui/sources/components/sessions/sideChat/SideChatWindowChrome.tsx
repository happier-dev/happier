import * as React from 'react';
import { PanResponder, Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { Icon } from '@/components/ui/icons/Icon';
import { FLOATING_OVERLAY_METRICS } from '@/components/ui/overlays/floatingOverlayMetrics';
import { SurfaceRim } from '@/components/ui/surfaces/SurfaceRim';
import { Text } from '@/components/ui/text/Text';
import { SheetGrabber } from '@/modal/components/card/sheetDragDismiss';
import { shadowLevelStyle } from '@/shadowElevation';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { findSessionListLookupSession } from '@/sync/domains/session/listing/sessionListLookupState';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { readSessionListRenderableSharedMetadata } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { StorageState } from '@/sync/store/types';
import { t } from '@/text';
import { getSessionName, getSessionSubtitle } from '@/utils/sessions/sessionUtils';

import {
  resolveSideChatSheetDetent,
  type SideChatSheetDetentChange,
} from './sideChatSheetDetent';

const RADIUS = FLOATING_OVERLAY_METRICS.radiusPx;
const SHEET_CORNERS = Object.freeze({ borderTopLeftRadius: RADIUS, borderTopRightRadius: RADIUS });
const BOX_CORNERS = Object.freeze({ borderRadius: RADIUS });
const SHEET_RIM_OFFSET = Object.freeze({ bottom: -2 * RADIUS });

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
  const subtitleSource = qualifiedDirect ?? displaySource;
  return {
    title: includeTitle && displaySource
      ? getSessionName(displaySource, serverId, { snapshotOnly: true })
      : null,
    agentId: session ? readSessionRowPresentationAgentId(session) : null,
    machineId: qualifiedDirect?.metadata?.machineId ?? displaySource?.metadata?.machineId ?? null,
    subtitle: subtitleSource ? getSessionSubtitle(subtitleSource, serverId) : null,
  };
}

/**
 * The one material for every Side Chat placement that floats over the page: the floating panel material
 * dialogs and overlay panes use (DESIGN.md → "the rim only for what floats"), so a transcript stays legible
 * over a busy canvas. The window in front casts the popover's crisp shadow; one behind it steps back to the
 * quieter level, so z-order reads without a border change. A sheet is anchored to the bottom edge, so its rim
 * and corners show only at the top.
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
    theme.colors.shadowLevels[props.focused ? 4 : 2],
  );
  return (
    <View
      testID={props.testID}
      style={[props.shape === 'bar' ? null : styles.fill, corners, shadow]}
    >
      <GlassSurface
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
  const scope = React.useMemo(() => {
    const canonical = serverId ? resolveServerProfileScopeIdForIdentifier(serverId) : null;
    const serverKeys = serverId
      ? canonical && canonical !== serverId
        ? [serverId, canonical]
        : [serverId]
      : [];
    return {
      sessions: sessionId ? [sessionId] : [],
      ...(serverKeys.length > 0 ? { sessionListRowsByServerId: serverKeys } : {}),
    };
  }, [serverId, sessionId]);
  const memoRef = React.useRef<{
    sessionId: string;
    serverId: string;
    includeTitle: boolean;
    direct: StorageState['sessions'][string] | undefined;
    directServerId: unknown;
    directMetadata: unknown;
    directOwnerMetadataView: unknown;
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
  return useStorage(select, scope, equalSideChatHeaderFacts);
}

/**
 * Identity, title and place on the left; the header's empty space is where the window is dragged from, so the
 * switcher trigger is the chevron beside the title, never the title itself.
 */
export const SideChatWindowTitle = React.memo(function SideChatWindowTitle(
  props: Readonly<{
    address: SessionAddress;
    title?: string;
    note?: string | null;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const facts = useSideChatHeaderFacts(props.address, props.title === undefined);
  const title = props.title ?? facts.title ?? t('sideChat.title');
  const detail = props.note ?? facts.subtitle;
  return (
    <View style={styles.titleRow}>
      <View style={styles.identity}>
        {facts.agentId ? (
          <SessionAgentCatalogIdentityIcon
            agentId={facts.agentId}
            machineId={facts.machineId}
            serverId={props.address.serverId}
            size={18}
            color={theme.colors.text.secondary}
          />
        ) : (
          <Icon
            name="chat-circle"
            size={18}
            color={theme.colors.text.secondary}
          />
        )}
      </View>
      <View style={styles.titleText}>
        <Text variant="label" emphasis="semiBold" style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        {detail ? (
          <Text variant="meta" style={styles.detail} numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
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
    <Pressable
      accessibilityRole="button"
      testID="side-chat-sheet-grabber"
      accessibilityLabel={t(props.large ? 'sideChat.shrink' : 'sideChat.expand')}
      aria-expanded={props.large}
      onPress={toggleDetent}
    >
      <SheetGrabber panHandlers={pan.panHandlers} />
    </Pressable>
  );
});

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
  // Text has no default colour: the title takes the theme's ink, or a dark surface shows the browser's black.
  title: { color: theme.colors.text.primary },
  detail: { color: theme.colors.text.secondary },
}));
