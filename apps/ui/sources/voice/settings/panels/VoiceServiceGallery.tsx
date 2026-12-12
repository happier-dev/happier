import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { HappierPageSheet, happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SelectionTiles, type SelectionTile } from '@/components/ui/forms/SelectionTiles';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import type { VoiceServiceMark as VoiceServiceMarkIdentity } from '@happier-dev/plugin-sdk/voice';
import { resolvePluginUiIconName } from '@/components/plugins/surfaces/iconToken/resolvePluginUiIconToken';
import { projectPluginUiHostPalette } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import type { VoiceReadinessTone } from '@/voice/settings/pipeline/VoiceReadinessGlyph';

export const VOICE_SERVICE_OFF_ID = '__off__';

/**
 * In the setup card a service tile keeps its name, what it uses and its readiness. Two tiles stand side by
 * side only where each keeps its description to a couple of lines (a wide setup panel, lab SB); a narrower
 * step column (the composer popover, a phone sheet) draws one line per service, its readiness at the end
 * of its name (lab TB), so every step and the footer stay in view. Home's card on a phone is narrower than a
 * name and its readiness together, so there the readiness stands under the name (lab SBp).
 */
const SETUP_TILE_MIN_WIDTH_PX = 240;
const SETUP_TWO_COLUMN_MIN_WIDTH_PX = 2 * SETUP_TILE_MIN_WIDTH_PX;
const SETUP_ONE_LINE_MIN_WIDTH_PX = 340;

/** One renderer for the public identity declaration, independent of plugin origin. */
export function VoiceServiceMark(props: Readonly<{ identity: VoiceServiceMarkIdentity | undefined; size?: number }>): React.ReactElement | null {
  const identity = props.identity;
  const size = props.size ?? 16;
  if (identity?.kind === 'connected_service') return <ConnectedServiceMark legacyServiceId={identity.serviceId} size="inline" />;
  if (identity?.kind === 'agent') return <AgentIcon agentId={identity.agentId} size={size} />;
  if (identity?.kind === 'icon') return <Icon name={resolvePluginUiIconName(identity.name)} size={size} />;
  return null;
}

/** One conversation service as the gallery shows it: who it is, what it is for, and whether it is ready. */
export type VoiceServiceTile = Readonly<{
  id: string;
  title: string;
  subtitle?: string;
  mark?: React.ReactNode;
  /**
   * Readiness in a few words. `detail` is the full prerequisite: assistive tech reads it on the tile;
   * the selected service's card above the gallery explains it on screen.
   */
  status: Readonly<{ tone: VoiceReadinessTone; text: string; detail?: string }> | null;
  selected: boolean;
  disabled: boolean;
  badge?: string;
  testID: string;
}>;

/**
 * The Service gallery of Voice conversations: one tile per conversation service plus Off, each with
 * its readiness. A service is one tile whatever pays for it; billing is chosen beneath the gallery.
 * Selecting a tile never changes another service's setup.
 */
export function VoiceServiceGallery(props: Readonly<{
  tiles: readonly VoiceServiceTile[];
  offSelected: boolean;
  onSelect: (id: string) => void;
  onSelectOff: () => void;
  /**
   * `setup`: the Voice setup block's step 1 (lab SB) — who listens, without Off (turning conversations
   * off belongs to settings), one concise line per tile, one tile per line in a narrow card.
   */
  presentation?: 'page' | 'setup';
  /**
   * Where the page is too narrow for tiles side by side, the gallery is one row naming the service in
   * use that pushes this list of services (lab C1p). Without it the tiles always show.
   */
  onOpenServiceList?: () => void;
}>) {
  const { theme } = useUnistyles();
  const setup = props.presentation === 'setup';
  const windowWidth = useWindowWidth();
  // The width the gallery itself gets decides its shape; before layout it assumes the narrow form.
  const [width, setWidth] = React.useState<number | null>(null);
  const onLayout = React.useCallback((event: LayoutChangeEvent) => {
    const next = event.nativeEvent.layout.width;
    if (!Number.isFinite(next) || next <= 0) return;
    setWidth((current) => (current === next ? current : next));
  }, []);
  const narrow = (width ?? windowWidth) < PAGE_LIST_METRICS.rowStackBelowWidthPx;
  const setupRows = setup && (width ?? 0) < SETUP_TWO_COLUMN_MIN_WIDTH_PX;
  const readinessBesideName = (width ?? 0) >= SETUP_ONE_LINE_MIN_WIDTH_PX;
  const options = React.useMemo((): Array<SelectionTile<string>> => [
    ...props.tiles.map((tile) => ({
      id: tile.id,
      title: tile.title,
      // A setup row is the service's name and readiness: every step stays in view in a narrow card, and the
      // chosen service's description returns on step 1's done line.
      subtitle: setupRows ? undefined : tile.subtitle,
      mark: tile.mark,
      disabled: tile.disabled,
      badge: tile.badge,
      note: setupRows && readinessBesideName ? tile.status?.text : undefined,
      status: setupRows && !readinessBesideName ? tile.status?.text : undefined,
      testID: tile.testID,
    })),
    ...(setup ? [] : [{
      id: VOICE_SERVICE_OFF_ID,
      title: t('settingsVoice.mode.off'),
      subtitle: t('settingsVoice.pages.conversations.offDescription'),
      mark: <Icon name="x" size={16} color={theme.colors.text.secondary} />,
      testID: 'settings.voice.provider.off',
    }]),
  ], [props.tiles, readinessBesideName, setup, setupRows, theme.colors.text.secondary]);
  const statusById = React.useMemo(
    () => new Map(props.tiles.map((tile) => [tile.id, tile.status])),
    [props.tiles],
  );
  const selectedId = props.offSelected
    ? VOICE_SERVICE_OFF_ID
    : props.tiles.find((tile) => tile.selected)?.id ?? null;

  if (props.onOpenServiceList && narrow) {
    const selected = props.tiles.find((tile) => tile.selected) ?? null;
    return (
      <View onLayout={onLayout}>
        <HappierPageSheet colors={projectPluginUiHostPalette(theme)}>
        <Item
          testID="settings.voice.service.current"
          icon={props.offSelected ? <Icon name="x" size={20} color={theme.colors.text.secondary} /> : selected?.mark}
          title={props.offSelected || !selected ? t('settingsVoice.mode.off') : selected.title}
          subtitle={props.offSelected || !selected
            ? t('settingsVoice.pages.conversations.offDescription')
            : selected.status?.text ?? selected.subtitle}
          subtitleLines={0}
          accessibilityRole="button"
          onPress={props.onOpenServiceList}
        />
        </HappierPageSheet>
      </View>
    );
  }

  return (
    <View onLayout={props.onOpenServiceList || setup ? onLayout : undefined}>
    <SelectionTiles<string>
      options={options}
      value={selectedId}
      density="compact"
      {...(setupRows
        // One row per service: the chosen row is marked by its ink outline.
        ? { subtitleLines: 0, maximumColumns: 1, selectionMark: 'outline' as const, tileGap: 'tight' as const }
        : setup
          ? { subtitleLines: 0, minimumColumns: 2, maximumColumns: 2, minimumTileWidth: SETUP_TILE_MIN_WIDTH_PX }
          : { subtitleLines: 0, minimumColumns: 3 })}
      accessibilityLabel={t('settingsVoice.pages.conversations.serviceTitle')}
      testIdPrefix="settings.voice.service"
      onChange={(next) => {
        if (next === null) return;
        if (next === VOICE_SERVICE_OFF_ID) props.onSelectOff();
        else props.onSelect(next);
      }}
      renderOptionFooter={setupRows ? undefined : ({ option }) => {
        const status = statusById.get(option.id);
        if (!status) return null;
        return (
          <View style={styles.footer} accessible accessibilityLabel={status.detail ?? status.text}>
            {/* Ready stays quiet (words only); a dot marks only what still needs something. The words stay
                quiet so a gallery of choices never reads as broken. The dot sits on the first line, so a
                readiness that wraps (setup's narrow tiles) still reads as one fact. */}
            {status.tone === 'needs_you' || status.tone === 'needs_setup' ? (
              <View style={styles.footerDot}>
                {/* The readiness owner decides whose it is: amber for the chosen service, quiet ink for the rest. */}
                <StatusDot
                  color={status.tone === 'needs_you' ? theme.colors.state.warning.foreground : theme.colors.text.tertiary}
                  size={6}
                />
              </View>
            ) : null}
            <Text numberOfLines={setup ? undefined : 1} style={styles.footerText}>{status.text}</Text>
          </View>
        );
      }}
    />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  footer: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s6,
  },
  footerDot: {
    height: happierPageTextMetrics('rowDescription').lineHeight,
    justifyContent: 'center',
  },
  footerText: {
    ...Typography.default(),
    ...happierPageTextMetrics('rowDescription'),
    flexShrink: 1,
    color: theme.colors.text.tertiary,
  },
}));
