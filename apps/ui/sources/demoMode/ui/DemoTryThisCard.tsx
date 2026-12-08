import * as React from 'react';
import { View, useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierDisclosureToggle } from '@happier-dev/plugin-ui/presentation';
import { QA_BED_DEMO_STORY } from '@happier-dev/protocol/demo/story';

import { useOptionalUniversalSearchRuntime } from '@/components/appShell/search/UniversalSearchRuntimeContext';
import { useOpenAppSection } from '@/components/appShell/workspace/destinationRoute';
import { useWorkspaceShellEnabled } from '@/components/appShell/workspace/useWorkspaceShellEnabled';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import {
  ActionListSection,
  type ActionListItem,
} from '@/components/ui/lists/ActionListSection';
import { useCoreDisclosureToggleBinding } from '@/components/ui/lists/DisclosureCaret';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { SCREEN_OVERLAY_Z_INDEX } from '@/components/ui/overlays/overlayLayers';
import { SelectionListOptionPresentationContext } from '@/components/ui/selectionList/SelectionListOptionPresentationContext';
import { SelectionListSectionHeader } from '@/components/ui/selectionList/SelectionListSectionHeader';
import { openGetHappier } from '@/components/ui/surfaces/demoUnavailablePresentation';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
  deriveDemoTryThisGoals,
  dismissDemoTryThis,
  recordDemoTryThisSignal,
  setDemoTryThisFolded,
  useDemoTryThisState,
  type DemoTryThisGoalId,
  type DemoTryThisState,
} from './tryThisProgress';

const FEATURED_SESSION_ID = QA_BED_DEMO_STORY.sessions.find(
  (session) => session.featured,
)!.id;
/** Where each open goal's row leads; the goal itself still completes only from the outcome there. */
const GOAL_HREFS: Readonly<
  Record<Exclude<DemoTryThisGoalId, 'palette'>, string>
> = {
  approve: `/session/${FEATURED_SESSION_ID}`,
  inspect: `/session/${FEATURED_SESSION_ID}/files`,
  collaborate: '/discussions',
};
const selectDone = (state: DemoTryThisState) => state.done;
const selectFolded = (state: DemoTryThisState) => state.folded;
const selectUnfolded = () => false;
const selectDismissed = (state: DemoTryThisState) => state.dismissed;

/**
 * Where the checklist stands, decided once for the card and the Demo menu: it floats in the page's bottom-right
 * corner while the desktop shell stands (`shellPresent`, the shell's own decision) and the visitor keeps it.
 * Everywhere else (a phone, a hidden card) the Demo menu carries it, so the list is always one press away.
 */
export function useDemoTryThisFloats(shellPresent: boolean): boolean {
  const dismissed = useDemoTryThisState(selectDismissed);
  return shellPresent && !dismissed;
}

const foldDemoTryThis = () => setDemoTryThisFolded(true);

/**
 * The floating card in the page's bottom-right corner, outside the Sessions column. It starts as a pill and
 * folds back after a goal row opens its place, so it never rests over the composer where that goal happens.
 */
export function DemoTryThisFloating(): React.ReactElement | null {
  const floats = useDemoTryThisFloats(useWorkspaceShellEnabled());
  if (!floats) return null;
  return (
    <View style={styles.corner}>
      <DemoTryThisCard presentation="floating" onNavigate={foldDemoTryThis} />
    </View>
  );
}

/**
 * The demo's four "Try this" goals as menu rows: open goals are shortcuts to where they happen, completed goals
 * are dimmed ticks that complete only from the visitor's real outcomes. `floating` is the corner card that folds
 * and hides; `menu` is the same rows as a section of the Demo menu, on the menu's own surface.
 */
export const DemoTryThisCard = React.memo(function DemoTryThisCard(
  props: Readonly<{
    presentation: 'floating' | 'menu';
    /** Called before a row navigates: the menu closes, the floating card folds back to its pill. */
    onNavigate?: () => void;
  }>,
) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const openSection = useOpenAppSection();
  const search = useOptionalUniversalSearchRuntime();
  const disclosure = useCoreDisclosureToggleBinding();
  const done = useDemoTryThisState(selectDone);
  const folded = useDemoTryThisState(
    props.presentation === 'floating' ? selectFolded : selectUnfolded,
  );
  const goals = React.useMemo(() => deriveDemoTryThisGoals(done), [done]);
  const doneCount = goals.filter((goal) => goal.done).length;

  const openGoal = useEventCallback((id: DemoTryThisGoalId) => {
    props.onNavigate?.();
    if (id === 'palette') {
      // Opening the palette through its own command is the outcome itself.
      if (search) search.open();
      else router.push('/search' as never);
      recordDemoTryThisSignal('palette');
      return;
    }
    const result = runGuardedNavigation(() => {
      if (id === 'collaborate') openSection(GOAL_HREFS[id]);
      else router.push(GOAL_HREFS[id] as never);
    });
    if (result !== true)
      fireAndForget(result, { tag: 'DemoTryThisCard.openGoal' });
  });
  // One leading column for every row: an open circle, or the success tick once the goal is done.
  const actions = React.useMemo<readonly ActionListItem[]>(
    () =>
      goals.map((goal) => {
        const title = t(goal.title);
        return {
          id: goal.id,
          testID: `demo-try-this-goal-${goal.id}`,
          label: title,
          accessibilityLabel: goal.done
            ? t('common.demo.goalDone', { goal: title })
            : undefined,
          icon: (
            <Icon
              name={goal.done ? 'check-circle' : 'circle'}
              size={ICON_SIZE.sm}
              color={
                goal.done
                  ? theme.colors.state.success.foreground
                  : theme.colors.text.tertiary
              }
            />
          ),
          disabled: goal.done,
          onPress: () => openGoal(goal.id),
        };
      }),
    [goals, openGoal, theme],
  );
  const toggleFolded = useEventCallback(() => setDemoTryThisFolded(!folded));
  const getHappier = useEventCallback(() => {
    props.onNavigate?.();
    void openGetHappier();
  });

  const progress = t('common.demo.tryThisProgress', {
    done: doneCount,
    total: goals.length,
  });

  if (props.presentation === 'menu') {
    return (
      <View testID="demo-try-this">
        <SelectionListOptionPresentationContext.Provider value="menu">
          <SelectionListSectionHeader
            title={t('common.demo.tryThis')}
            rightAccessory={
              <Text testID="demo-try-this-progress" style={styles.progress}>
                {progress}
              </Text>
            }
          />
        </SelectionListOptionPresentationContext.Provider>
        <ActionListSection actions={actions} />
      </View>
    );
  }

  return (
    <View
      testID="demo-try-this"
      style={folded ? styles.pill : styles.card}
    >
      <FloatingCardSurface
        folded={folded}
        header={
          <View style={styles.header}>
            <HappierDisclosureToggle
              testID="demo-try-this-fold"
              label={t('common.demo.tryThis')}
              open={!folded}
              onPress={toggleFolded}
              caret={disclosure.renderCaret(!folded)}
              renderLabel={renderTitle}
              focusColor={disclosure.focusColor}
            />
            <Text
              testID="demo-try-this-progress"
              style={folded ? styles.progress : [styles.progress, styles.progressFill]}
            >
              {progress}
            </Text>
            <IconButton
              testID="demo-try-this-dismiss"
              variant="plain"
              size={24}
              accessibilityLabel={t('common.demo.hideTryThis')}
              tooltip={t('common.demo.hideTryThis')}
              icon={
                <Icon
                  name="x"
                  size={ICON_SIZE.xs}
                  color={theme.colors.text.secondary}
                />
              }
              onPress={dismissDemoTryThis}
            />
          </View>
        }
        footer={
          folded ? null : (
            <View style={styles.footer}>
              <RoundButton
                testID="demo-try-this-get-happier"
                size="small"
                display="secondary"
                title={t('common.demo.getHappier')}
                onPress={getHappier}
              />
            </View>
          )
        }
      >
        {folded ? null : <ActionListSection actions={actions} />}
      </FloatingCardSurface>
    </View>
  );
});

/** The popovers' own floating surface, as tall as the window allows: rows scroll only in a short window. */
function FloatingCardSurface(
  props: Readonly<{
    folded: boolean;
    header: React.ReactNode;
    footer: React.ReactNode;
    children: React.ReactNode;
  }>,
) {
  const windowHeight = useWindowDimensions().height;
  return (
    <FloatingOverlay
      surfaceChrome="theme"
      maxHeight={Math.max(0, windowHeight - FLOATING_CARD_VERTICAL_CLEARANCE_PX)}
      scrollEnabled={!props.folded}
      header={props.header}
      footer={props.footer}
    >
      {props.children}
    </FloatingOverlay>
  );
}

const renderTitle = (label: string) => (
  <Text style={styles.title}>{label}</Text>
);

/** The open card's width: the longest goal on one line beside its mark, compact enough for the corner. */
const FLOATING_CARD_WIDTH_PX = 272;
/** The title strip above and the corner's own margins, which the open card never grows past. */
const FLOATING_CARD_VERTICAL_CLEARANCE_PX = 96;

const styles = StyleSheet.create((theme) => ({
  // The window's bottom-right corner: the one-line pill rests in the band below the composer's edge, and the
  // corner sits under screen overlays, popovers and dialogs.
  corner: {
    position: 'absolute',
    right: theme.space.s8,
    bottom: theme.space.s8,
    alignItems: 'flex-end',
    zIndex: SCREEN_OVERLAY_Z_INDEX - 1,
  },
  // Folded, the card hugs its one line; open, it takes the corner's fixed width.
  pill: {
    alignSelf: 'flex-end',
  },
  card: {
    width: FLOATING_CARD_WIDTH_PX,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    paddingLeft: theme.space.s12,
    paddingRight: theme.space.s4,
    paddingVertical: theme.space.s2,
  },
  title: {
    ...Typography.variant('label', 'semiBold'),
    color: theme.colors.text.primary,
  },
  // The count's figures change in place; in the open card it fills the line and pushes the hide control to the end.
  progress: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  progressFill: {
    flex: 1,
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.divider,
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s10,
  },
}));
