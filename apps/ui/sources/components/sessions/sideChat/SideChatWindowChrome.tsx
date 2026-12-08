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
import { useSessionSelector } from '@/sync/store/hooks';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';
import { getSessionSubtitle } from '@/utils/sessions/sessionUtils';

import {
  resolveSideChatSheetDetent,
  type SideChatSheetDetentChange,
} from './sideChatSheetDetent';

const RADIUS = FLOATING_OVERLAY_METRICS.radiusPx;

/**
 * The one material for every Side Chat placement that floats over the page: the floating panel material
 * dialogs and overlay panes use (DESIGN.md → "the rim only for what floats"), so a transcript stays legible
 * over a busy canvas. The window in front casts the popover's crisp shadow; one behind it steps back to the
 * quieter level, so z-order reads without a border change. A sheet is anchored to the bottom edge, so its rim
 * and corners show only at the top.
 */
export function SideChatWindowSurface(
  props: Readonly<{
    shape: 'window' | 'sheet' | 'bar';
    focused: boolean;
    testID?: string;
    children: React.ReactNode;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const sheet = props.shape === 'sheet';
  const corners = sheet
    ? { borderTopLeftRadius: RADIUS, borderTopRightRadius: RADIUS }
    : { borderRadius: RADIUS };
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
            style={[styles.rim, sheet ? { bottom: -2 * RADIUS } : null]}
          >
            <SurfaceRim role="floating" radius={RADIUS} border="modal" />
          </View>
        </View>
      </GlassSurface>
    </View>
  );
}

function useSideChatHeaderFacts(address: SessionAddress) {
  const { serverId, sessionId } = address;
  const agentId = useSessionSelector(sessionId, serverId, (session) =>
    session ? readSessionRowPresentationAgentId(session) : null,
  );
  const machineId = useSessionSelector(
    sessionId,
    serverId,
    (session) => session?.metadata?.machineId ?? null,
  );
  const subtitle = useSessionSelector(sessionId, serverId, (session) =>
    session ? getSessionSubtitle(session, serverId) : null,
  );
  return { agentId, machineId, subtitle };
}

/**
 * Identity, title and place on the left; the header's empty space is where the window is dragged from, so the
 * switcher trigger is the chevron beside the title, never the title itself.
 */
export function SideChatWindowTitle(
  props: Readonly<{
    address: SessionAddress;
    title: string;
    note?: string | null;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const { agentId, machineId, subtitle } = useSideChatHeaderFacts(
    props.address,
  );
  const detail = props.note ?? subtitle;
  return (
    <View style={styles.titleRow}>
      <View style={styles.identity}>
        {agentId ? (
          <SessionAgentCatalogIdentityIcon
            agentId={agentId}
            machineId={machineId}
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
          {props.title}
        </Text>
        {detail ? (
          <Text variant="meta" style={styles.detail} numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/**
 * The phone sheet's grabber: the app sheet's own grabber, here stepping between the medium and large detents
 * (and down to the bar) on a vertical drag. A tap, Switch Access or a screen reader toggles the detent, since
 * the drawn grabber itself is hidden from assistive technology.
 */
export function SideChatSheetGrabber(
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
  return (
    <Pressable
      accessibilityRole="button"
      testID="side-chat-sheet-grabber"
      accessibilityLabel={t(props.large ? 'sideChat.shrink' : 'sideChat.expand')}
      aria-expanded={props.large}
      onPress={() => props.onChange(props.large ? 'medium' : 'large')}
    >
      <SheetGrabber panHandlers={pan.panHandlers} />
    </Pressable>
  );
}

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
