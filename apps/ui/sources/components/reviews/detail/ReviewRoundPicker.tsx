import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';

/** One round as the choice names it: when it ended, and on one line the code it ran on and what it found. */
export type ReviewRoundChoice = Readonly<{ ordinal: number; at: number | null; line: string }>;

/** The round among the Review's facts (lab `report-rounds`): with more than one, the fact is the way to the others. */
export function ReviewRoundPicker(props: Readonly<{
  choices: readonly ReviewRoundChoice[];
  selectedRound: number;
  onSelectRound: (ordinal: number) => void;
}>) {
  const { choices, onSelectRound, selectedRound } = props;
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(false);
  const items = React.useMemo((): DropdownMenuItem[] => open ? choices.map(choice => {
    const title = t('reviewWalkthrough.detail.round', { round: choice.ordinal });
    const ended = choice.at === null ? undefined : formatMoment(choice.at, Date.now());
    return {
      id: String(choice.ordinal),
      testID: `review-detail:round:${choice.ordinal}`,
      title,
      titleNote: ended,
      ...(choice.line ? { subtitle: choice.line } : {}),
      accessibilityLabel: joinHappierFacts(title, ended, choice.line || null),
      checked: choice.ordinal === selectedRound,
    };
  }) : [], [choices, open, selectedRound]);
  const label = t('reviewWalkthrough.detail.round', { round: selectedRound });
  return <DropdownMenu open={open} onOpenChange={setOpen} items={items} selectedId={String(selectedRound)}
    onSelect={id => onSelectRound(Number(id))} search={false} matchTriggerWidth={false} popoverPhonePresentation="sheet"
    popoverAccessibilityLabel={t('reviewWalkthrough.detail.rounds')} placement="bottom" popoverAnchorAlign="start"
    trigger={({ toggle, open: expanded }) => <HappierPressable testID="review-detail:rounds" accessibilityRole="button" expanded={expanded}
      accessibilityLabel={joinHappierFacts(t('reviewWalkthrough.detail.rounds'), label)} onPress={toggle} hitSlop={4}
      style={state => [styles.trigger, state.pressed ? { opacity: motionTokens.press.opacity } : null,
        focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
      <Text variant="meta" emphasis="medium" style={styles.label}>{label}</Text>
      <Icon name={expanded ? 'caret-up' : 'caret-down'} size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
    </HappierPressable>} />;
}

const styles = StyleSheet.create(theme => ({
  // A finger's room above and below, taken back from the facts line so the line keeps its height.
  trigger: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, paddingVertical: theme.space.s8, marginVertical: -theme.space.s8,
    borderRadius: theme.borderRadius.md },
  label: { color: theme.colors.text.primary },
}));
