import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, type HappierFocusable } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE } from '@happier-dev/plugin-ui/environment';

import { FeaturePicture, describeTryItFeatureReason, type TryItFeaturePages } from '@/components/reviews/tryIt/ReviewTryItFeatures';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Text } from '@/components/ui/text/Text';
import { ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { ReviewLabel } from '../ReviewLabel';
import type { ReviewAppFeaturePage } from './readReviewAppMap';
import type { ReviewStartFeatures } from './useReviewStartFeatures';

const REMOVE_SIZE = 24;
const REMOVE_INSET = 6;

/**
 * What the testers go through (lab `qm-thr`): the chosen features of the app's map, each with its reason, one of them
 * left out with ×, another taken from the rest of the map. Without a map there is nothing to choose and nothing to see.
 */
export const ReviewStartFeaturePicker = React.memo(function ReviewStartFeaturePicker(props: Readonly<{
  testID: string;
  features: ReviewStartFeatures;
  /** The pages' own pictures, by page name; a page without one says when it works. */
  pictures?: TryItFeaturePages;
  disabled?: boolean;
}>) {
  const { disabled, features, pictures, testID } = props;
  const { add, chosen, pages, remove, suggesting } = features;
  const { theme } = useUnistyles();
  const phone = useDeviceType() === 'phone';
  const [adding, setAdding] = React.useState(false);
  const more = React.useRef<HappierFocusable | null>(null);
  const firstRemove = React.useRef<HappierFocusable | null>(null);
  const focusAfter = React.useRef<'remove' | 'add' | null>(null);
  // The pressed control is gone with its feature, so the keyboard goes on from the one beside it.
  React.useEffect(() => {
    const after = focusAfter.current;
    focusAfter.current = null;
    if (after) (after === 'remove' ? firstRemove.current ?? more.current : more.current ?? firstRemove.current)?.focus();
  }, [chosen]);
  // The open list goes first; the next Escape is the sheet's.
  useEscapeLayer({ enabled: adding, priority: ESCAPE_LAYER_PRIORITIES.popover, allowEditableTarget: true, onEscape: () => {
    setAdding(false);
    more.current?.focus();
    return true;
  } });
  if (pages.length === 0) return null;

  const left = pages.filter(page => !chosen.some(feature => feature.name === page.name));
  const faceOf = (page: ReviewAppFeaturePage | undefined) => page
    ? pictures?.get(page.name) ?? (page.worksWhen ? { worksWhen: page.worksWhen } : null) : null;
  const focusRing = (focused: boolean) => focusRingStyle({ focused, color: theme.colors.border.focus });
  const cell = phone ? styles.half : styles.quarter;
  return <View testID={testID} style={styles.section}>
    <View style={styles.head}>
      <ReviewLabel role="header">{t('reviewWalkthrough.start.tryIt.goesThrough')}</ReviewLabel>
      {suggesting ? <ActivitySpinner testID={`${testID}:suggesting`} size={ICON_SIZE.xxs} color={theme.colors.text.secondary}
        accessibilityLabel={t('reviewWalkthrough.start.tryIt.suggestingFeatures')} /> : null}
    </View>
    <View style={[styles.grid, phone ? styles.gridPhone : null]}>
      {chosen.map((feature, index) => <View key={feature.name} testID={`${testID}:chosen:${feature.name}`} style={[styles.cell, cell]}>
        <View>
          <FeaturePicture face={faceOf(pages.find(page => page.name === feature.name))} width={null} small={false} words="small" dimmed={false} />
          <HappierPressable testID={`${testID}:remove:${feature.name}`} accessibilityRole="button" disabled={disabled}
            accessibilityLabel={t('reviewWalkthrough.start.tryIt.leaveOutFeature', { title: feature.title })}
            controlRef={index === 0 ? node => { firstRemove.current = node; } : undefined}
            hitTarget={HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE}
            onPress={() => { focusAfter.current = 'remove'; remove(feature.name); }}
            style={state => [styles.remove, focusRing(state.focused)]}>
            <View style={[StyleSheet.absoluteFill, styles.removeEdge]} />
            <Icon name="x" size={ICON_SIZE.xxs} color={theme.colors.overlay.stageImmersive} />
          </HappierPressable>
        </View>
        <Text variant="body" emphasis="medium" style={styles.title}>{feature.title}</Text>
        <Text variant="meta" style={styles.reason}>{describeTryItFeatureReason(feature.reason)}</Text>
      </View>)}
      {left.length > 0 ? <View style={[styles.cell, cell]}>
        <HappierPressable testID={`${testID}:more`} accessibilityRole="button" expanded={adding} disabled={disabled}
          accessibilityLabel={t('reviewWalkthrough.start.tryIt.somethingElse')}
          controlRef={node => { more.current = node; }} onPress={() => setAdding(value => !value)}
          style={state => [styles.more, state.hovered || state.pressed ? styles.moreHovered : null, focusRing(state.focused)]}>
          <Icon name="plus" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
          <Text variant="body" style={styles.moreText}>{t('reviewWalkthrough.start.tryIt.somethingElse')}</Text>
        </HappierPressable>
      </View> : null}
    </View>
    {adding && left.length > 0 ? <View testID={`${testID}:rest`} style={styles.rest}>
      <View style={styles.restGrid}>
        {left.map(page => <View key={page.name} style={[styles.restCell, phone ? styles.third : styles.quarter]}>
          <HappierPressable testID={`${testID}:add:${page.name}`} accessibilityRole="button" disabled={disabled}
            accessibilityLabel={t('reviewWalkthrough.start.tryIt.addFeature', { title: page.title })}
            onPress={() => { focusAfter.current = 'add'; setAdding(false); add(page.name); }}
            style={state => [styles.restItem, state.pressed ? styles.pressed : null, focusRing(state.focused)]}>
            <FeaturePicture face={faceOf(page)} width={null} small={false} words="small" dimmed={false} />
            <Text variant="meta" emphasis="medium" style={styles.restTitle}>{page.title}</Text>
          </HappierPressable>
        </View>)}
      </View>
    </View> : null}
  </View>;
});

const styles = StyleSheet.create(theme => ({
  section: { gap: 10 },
  head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  // Each cell carries half the gap on both sides, so the columns keep the sheet's own edge.
  grid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: theme.space.s16, marginHorizontal: -7 },
  gridPhone: { marginHorizontal: -theme.space.s8 },
  cell: { minWidth: 0 },
  quarter: { width: '25%', paddingHorizontal: 7 },
  half: { width: '50%', paddingHorizontal: theme.space.s8 },
  third: { width: '33.333%' },
  title: { color: theme.colors.text.primary, marginTop: 7 },
  reason: { color: theme.colors.text.secondary, marginTop: 1 },
  // White on every picture in both themes, as the picture under it is the app's own.
  remove: { position: 'absolute', top: REMOVE_INSET, right: REMOVE_INSET, width: REMOVE_SIZE, height: REMOVE_SIZE, borderRadius: REMOVE_SIZE / 2,
    alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.overlay.mediaPaper },
  removeEdge: { borderWidth: 1, borderRadius: REMOVE_SIZE / 2, borderColor: theme.colors.overlay.stageImmersive, opacity: 0.1 },
  more: { aspectRatio: 1.6, borderRadius: theme.borderRadius.lg, alignItems: 'center', justifyContent: 'center', gap: theme.space.s6, backgroundColor: theme.colors.surface.inset },
  moreHovered: { backgroundColor: theme.colors.surface.hover },
  moreText: { color: theme.colors.text.secondary, textAlign: 'center' },
  rest: { padding: 14, borderRadius: theme.borderRadius.xl, backgroundColor: theme.colors.surface.inset },
  restGrid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: theme.space.s12, marginHorizontal: -theme.space.s6 },
  restCell: { minWidth: 0, paddingHorizontal: theme.space.s6 },
  restItem: { borderRadius: theme.borderRadius.lg },
  restTitle: { color: theme.colors.text.primary, marginTop: theme.space.s6 },
  pressed: { opacity: 0.7 },
}));
