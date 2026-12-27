import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useNavigationPresentation } from '@/components/navigation/shell/appRail/navigationPresentation';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { Item } from '@/components/ui/lists/Item';
import { NAVIGATION_PRESENTATIONS, type NavigationPresentation } from '@/sync/domains/settings/registry/local/localSettingDefinitions.layout';
import { t } from '@/text';
import { APPEARANCE_SETTINGS } from './appearanceSettings';

const NAVIGATION_PRESENTATION_COPY = {
  rail: ['settingsAppearance.navigationPresentationRail', 'settingsAppearance.navigationPresentationRailCaption'],
  sidebarTop: ['settingsAppearance.navigationPresentationSidebarTop', 'settingsAppearance.navigationPresentationSidebarTopCaption'],
  sidebarBottom: ['settingsAppearance.navigationPresentationSidebarBottom', 'settingsAppearance.navigationPresentationSidebarBottomCaption'],
} as const satisfies Record<NavigationPresentation, readonly [string, string]>;

/** Settings and the toolbar offer the same device-local choice. Only Settings adds explanations. */
export function NavigationPresentationRow({ compact = false }: { compact?: boolean }) {
  const { presentation, setPresentation } = useNavigationPresentation();
  const title = t(APPEARANCE_SETTINGS.settings.navigationPresentation.titleKey);
  return (
    <Item
      title={title}
      subtitle={compact ? undefined : t('settingsAppearance.navigationPresentationDescription')}
      subtitleLines={0}
      accessoryLayout="stacked"
      showChevron={false}
      rightElement={
        <SelectionTiles
          variant="visual"
          tileSizing="fill"
          accessibilityLabel={title}
          testIdPrefix="settings-appearance-navigationPresentation"
          value={presentation}
          onChange={next => { if (next !== null) setPresentation(next); }}
          options={NAVIGATION_PRESENTATIONS.map(id => {
            const [label, caption] = NAVIGATION_PRESENTATION_COPY[id];
            return { id, title: t(label), subtitle: compact ? undefined : t(caption), preview: <NavigationPresentationPreview presentation={id} /> };
          })}
        />
      }
    />
  );
}

const LIST_WIDTHS = [0.8, 0.65, 0.75, 0.55, 0.7] as const;
const DESTINATION_WIDTHS = [0.6, 0.5, 0.55] as const;
const ICON_COUNT = 5;

/**
 * A miniature of the window for each place the destinations can stand (owner 2026-12-10), painted from the theme's
 * roles as `PaneArrangementPreview` paints the panes: the rail's icons along the window's edge, rows at the top of the
 * navigation column, or a row of icons at its foot. Static: no subscriptions.
 */
export const NavigationPresentationPreview = React.memo(
  function NavigationPresentationPreview(
    props: Readonly<{
      presentation: NavigationPresentation;
    }>,
  ) {
    const { presentation } = props;
    const icons = (key: string, style: object) => (
      <View key={key} style={style}>
        {Array.from({ length: ICON_COUNT }, (_, index) => (
          <View
            key={index}
            style={[styles.icon, index === 0 ? styles.iconActive : null]}
          />
        ))}
      </View>
    );
    return (
      <View style={styles.frame}>
        {presentation === 'rail' ? (
          icons('rail', styles.rail)
        ) : (
          <View style={styles.edge} />
        )}
        <View style={styles.navigation}>
          {presentation === 'sidebarTop' ? (
            <View style={styles.destinations}>
              {DESTINATION_WIDTHS.map((width, index) => (
                <View key={index} style={styles.destination}>
                  <View
                    style={[
                      styles.icon,
                      index === 0 ? styles.iconActive : null,
                    ]}
                  />
                  <View style={[styles.line, { width: `${width * 100}%` }]} />
                </View>
              ))}
            </View>
          ) : null}
          <View style={styles.list}>
            {LIST_WIDTHS.map((width, index) => (
              <View
                key={index}
                style={[styles.line, { width: `${width * 100}%` }]}
              />
            ))}
          </View>
          {presentation === 'sidebarBottom' ? icons('foot', styles.foot) : null}
        </View>
        <View style={styles.sheet} />
        <View style={styles.inset} />
      </View>
    );
  },
);

const styles = StyleSheet.create((theme) => ({
  frame: {
    flex: 1,
    flexDirection: 'row',
    overflow: 'hidden',
    backgroundColor: theme.colors.background.canvas,
  },
  rail: { width: 12, paddingTop: 6, alignItems: 'center', gap: 4 },
  edge: { width: 3 },
  navigation: {
    width: '32%',
    paddingVertical: 6,
    paddingHorizontal: 4,
    gap: 5,
  },
  destinations: { gap: 4, paddingBottom: 2 },
  destination: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  list: { flex: 1, gap: 3 },
  foot: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.subtle,
  },
  icon: {
    width: 4,
    height: 4,
    borderRadius: 1,
    backgroundColor: theme.colors.text.tertiary,
    opacity: 0.5,
  },
  iconActive: { backgroundColor: theme.colors.text.primary, opacity: 0.8 },
  line: {
    height: 3,
    borderRadius: 1.5,
    backgroundColor: theme.colors.text.tertiary,
    opacity: 0.4,
  },
  sheet: {
    flex: 1,
    marginTop: 4,
    marginBottom: 3,
    borderRadius: 3,
    backgroundColor: theme.colors.surface.base,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.subtle,
  },
  inset: { width: 3 },
}));
