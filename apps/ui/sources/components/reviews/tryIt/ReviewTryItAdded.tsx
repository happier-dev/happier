import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { KeyHint } from '@/components/ui/keyboard/KeyHint';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { useHardwareKeyboard } from '@/components/ui/selectionList/useHardwareKeyboard';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { TryItVerdictGlyph } from './tryItVerdict';
import type { AddedTryItExpectation, AddedTryItExpectations } from './useAddedTryItExpectations';

/** Lab `rt-ring` and `rt-addx`. */
const GLYPH_COLUMN = 18;
const RING = 13;
const PLUS = 14;
/** Lab `rt-el`: one line every 30. */
const ROW_PADDING = 5;

/** What people added while the testers work, and the line that takes one more (QA lab `live`). */
export function ReviewTryItAdded(props: Readonly<{ added: AddedTryItExpectations }>) {
  const { added } = props;
  const waiting = added.expectations.filter(item => !item.missed);
  const missed = added.expectations.filter(item => item.missed);
  if (added.expectations.length === 0 && !added.canAdd) return null;
  return <SurfaceCard padding="none" testID="review-try-it:added" style={styles.card}>
    {waiting.length > 0 ? <Group title={t('reviewWalkthrough.detail.tryIt.groupWaiting', { count: waiting.length })} rows={waiting} /> : null}
    {missed.length > 0 ? <View testID="review-try-it:added-missed">
      <Group title={t('reviewWalkthrough.detail.tryIt.groupNotRun', { count: missed.length })} rows={missed} />
      <Text variant="meta" style={styles.note}>{t('reviewWalkthrough.detail.tryIt.addedNotTried')}</Text>
    </View> : null}
    {added.canAdd ? <AddLine added={added} /> : null}
  </SurfaceCard>;
}

function Group(props: Readonly<{ title: string; rows: readonly AddedTryItExpectation[] }>) {
  return <View>
    <Text variant="meta" emphasis="medium" accessibilityRole="header" style={styles.groupTitle}>{props.title}</Text>
    {props.rows.map(row => <View key={row.scenarioId} testID={`review-try-it:added:${row.scenarioId}`} style={styles.row}>
      <View style={styles.glyph}>{row.missed ? <TryItVerdictGlyph verdict="not_run" /> : <View style={styles.ring} />}</View>
      <Text variant="body" selectable={row.missed} style={[styles.title, row.missed ? null : styles.quiet]}>{row.title}</Text>
      {row.mine ? <Text variant="meta" style={styles.aside}>{t('reviewWalkthrough.detail.tryIt.addedByYou')}</Text> : null}
    </View>)}
  </View>;
}

function AddLine({ added }: Readonly<{ added: AddedTryItExpectations }>) {
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(added.draft.current.text !== '');
  const [text, setText] = React.useState(added.draft.current.text);
  const [error, setError] = React.useState<string | null>(null);
  const sending = React.useRef(false);
  /** Escape left the field: the line that takes its place takes the keyboard too. */
  const left = React.useRef(false);
  const hasKeyboard = useHardwareKeyboard();
  const label = t('reviewWalkthrough.detail.tryIt.addExpectation');
  const change = (next: string) => { added.draft.current.text = next; setText(next); setError(null); };
  const submit = async () => {
    const title = text.trim();
    if (!title || sending.current) return;
    sending.current = true;
    const refusal = await added.add(title).catch(() => t('common.requestFailed'));
    sending.current = false;
    // A sentence typed on meanwhile is another one.
    if (refusal === null && added.draft.current.text === text) change('');
    else setError(refusal);
  };
  if (!open) return <HappierPressable testID="review-try-it:add" onPress={() => setOpen(true)}
    controlRef={line => { if (line && left.current) { left.current = false; line.focus(); } }}
    style={state => [styles.add, state.hovered || state.pressed ? styles.hovered : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
    <View style={styles.glyph}><Icon name="plus" size={PLUS} color={theme.colors.text.secondary} /></View>
    <Text variant="body" style={styles.quiet}>{label}</Text>
  </HappierPressable>;
  return <View style={styles.adding}>
    <View style={styles.glyphField}><View style={styles.ring} /></View>
    <FieldTextInput testID="review-try-it:add-input" autoFocus value={text} onChangeText={change} accessibilityLabel={label} placeholder={label} error={error}
      returnKeyType="done" onSubmitEditing={() => { void submit(); }} style={styles.field}
      onKeyPress={event => { if (event.nativeEvent.key === 'Escape') { left.current = true; change(''); setOpen(false); } }} />
    {hasKeyboard ? <View style={styles.hint}><KeyHint label="↵" /></View> : null}
  </View>;
}

const styles = StyleSheet.create(theme => ({
  card: { width: 'auto', marginHorizontal: resolveItemGroupContentHorizontalInsetPx(), padding: theme.space.s10, gap: theme.space.s2 },
  groupTitle: { color: theme.colors.text.secondary, paddingHorizontal: theme.space.s10, paddingTop: theme.space.s8, paddingBottom: theme.space.s4 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10, paddingHorizontal: theme.space.s10, paddingVertical: ROW_PADDING },
  glyph: { width: GLYPH_COLUMN, height: 20, alignItems: 'center', justifyContent: 'center' },
  ring: { width: RING, height: RING, borderRadius: RING / 2, borderWidth: 1.5, borderColor: theme.colors.text.tertiary },
  title: { flex: 1, minWidth: 0, lineHeight: 20, color: theme.colors.text.primary },
  quiet: { color: theme.colors.text.secondary },
  aside: { color: theme.colors.text.tertiary, lineHeight: 20 },
  note: { color: theme.colors.text.secondary, paddingLeft: GLYPH_COLUMN + theme.space.s20, paddingRight: theme.space.s10, paddingBottom: theme.space.s8 },
  add: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, paddingHorizontal: theme.space.s10, paddingVertical: theme.space.s4, borderRadius: theme.borderRadius.md },
  hovered: { backgroundColor: theme.colors.surface.hover },
  adding: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10, paddingHorizontal: theme.space.s10, paddingVertical: theme.space.s4 },
  field: { flex: 1, minWidth: 0 },
  glyphField: { width: GLYPH_COLUMN, height: PAGE_LIST_METRICS.controlHeightPx, alignItems: 'center', justifyContent: 'center' },
  hint: { height: PAGE_LIST_METRICS.controlHeightPx, justifyContent: 'center' },
}));
