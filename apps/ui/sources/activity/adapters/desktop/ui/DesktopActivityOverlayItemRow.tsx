import * as React from 'react';
import { View } from 'react-native';
import { HappierProgress } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { ActivityItemGlyph } from '@/activity/attention/activityAttentionTypes';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';

import type { DesktopActivityOverlayItemRowModel } from '../presentation/model/desktopActivityOverlayModelTypes';
import { resolveDesktopActivityOverlayPanelInsets } from './desktopActivityOverlayPanelInsets';
import { DesktopActivityOverlayNeedsYouMark } from './DesktopActivityOverlayNeedsYouMark';
import {
  DESKTOP_ACTIVITY_OVERLAY_AGENT_MARK_SIZE,
  DESKTOP_ACTIVITY_OVERLAY_ROW_LEADING_SIZE,
  DesktopActivityOverlaySessionRow,
} from './DesktopActivityOverlaySessionRow';
import type { DesktopActivityOverlayVisualModeForTestID as DesktopActivityOverlayVisualMode } from './shared/desktopActivityOverlaySelectors';
import type { DesktopActivityOverlayActionHandler } from './shared/desktopActivityOverlayUiModel';

/** The glyph each kind of work draws in the row's identity slot: the same glyphs as its own destination. */
const ITEM_GLYPH_ICON: Readonly<Record<ActivityItemGlyph, IconName>> =
  Object.freeze({
    workflow: 'tree-structure',
    review: 'eye',
    triage: 'git-pull-request',
  });

/**
 * A Workflow Run, Review or Triage item on the island, in the Session row's anatomy so the list reads as one:
 * its glyph leads in the identity slot, then the title over the state line. `progress` adds a thin determinate
 * bar under the text when the source owns a total. `needs_you` carries the island's amber mark and one primary
 * action that opens the exact item; nothing is decided in place, so it takes no ask well.
 */
export function DesktopActivityOverlayItemRow(
  props: Readonly<{
    item: DesktopActivityOverlayItemRowModel;
    visualMode: DesktopActivityOverlayVisualMode;
    onAction?: DesktopActivityOverlayActionHandler;
  }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const presentationTheme = usePluginUiTheme(theme);
  const { item, onAction } = props;
  const testID = `desktop-activity-overlay-item-${item.key}`;
  const open = React.useCallback(() => {
    void onAction?.({
      id: `open:${item.key}`,
      label: item.openLabel ?? item.title,
      actionIdentifier: item.interactionTarget,
    });
  }, [item.interactionTarget, item.key, item.openLabel, item.title, onAction]);
  const needsYou = item.workStatus.bucket === 'needs_you';
  // Under status only the title is the state word itself: say it once.
  const statusText =
    item.workStatus.word === item.title ? null : item.workStatus.word;
  const detail = item.progressLabel ?? item.subtitle;
  const progress =
    item.progress && item.progress.total > 0 ? item.progress : null;

  return (
    <View testID={testID} style={styles.container}>
      <DesktopActivityOverlaySessionRow
        testID={`${testID}-row`}
        visualMode={props.visualMode}
        title={item.title}
        subtitle={null}
        statusText={statusText}
        previewText={detail}
        tone={item.workStatus.tone}
        leading={
          <DesktopActivityOverlayNeedsYouMark
            testID={`${testID}-mark`}
            slotSize={DESKTOP_ACTIVITY_OVERLAY_ROW_LEADING_SIZE}
            needsYou={needsYou}
          >
            {/* Primary ink, as the Agent marks in the same column draw (their catalog icon keeps its own ink). */}
            <Icon
              name={ITEM_GLYPH_ICON[item.glyph]}
              size={DESKTOP_ACTIVITY_OVERLAY_AGENT_MARK_SIZE}
              color={theme.colors.text.primary}
            />
          </DesktopActivityOverlayNeedsYouMark>
        }
        onPress={open}
      />
      {progress && item.progressLabel ? (
        <View style={styles.underText}>
          <HappierProgress
            testID={`${testID}-progress`}
            label={item.progressLabel}
            value={progress.completed / progress.total}
            theme={presentationTheme}
            height={theme.space.s2}
            fillColor={theme.colors.text.secondary}
            trackColor={theme.colors.border.default}
          />
        </View>
      ) : null}
      {item.template === 'needs_you' && item.openLabel ? (
        <View style={[styles.underText, styles.action]}>
          <RoundButton
            testID={`${testID}-open`}
            size="small"
            capsuleHeight={PAGE_LIST_METRICS.smallControlHeightPx}
            display="default"
            title={item.openLabel}
            onPress={open}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.space.s2,
  },
  // Under the title's edge: past the content inset, the identity slot and the row's own gap.
  underText: {
    marginLeft:
      resolveDesktopActivityOverlayPanelInsets(theme).content +
      DESKTOP_ACTIVITY_OVERLAY_ROW_LEADING_SIZE +
      theme.space.s10,
    marginRight: resolveDesktopActivityOverlayPanelInsets(theme).content,
    marginBottom: theme.space.s6,
  },
  // The one action belongs to its row: it starts on the title's edge, under the reason it acts on.
  action: {
    flexDirection: 'row',
    justifyContent: 'flex-start',
  },
}));
