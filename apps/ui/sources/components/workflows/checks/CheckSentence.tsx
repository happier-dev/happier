import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { formatCheckNumber, readTypedLimit } from './checkFormat';
import type { CheckSide } from './viewCheck';

const SIDE_MARK = '\u0001';
const LIMIT_MARK = '\u0002';
const FIELD_HEIGHT_PX = 34;
/** A name up to this length fits one line of the narrowest phone in the title's size, so it is kept whole. */
const WHOLE_NAME_CHARACTERS = 22;

/** "Tell me when sign-ups is [below] [50]": the window's title, with its two answers inside the sentence. */
export function CheckSentence(props: Readonly<{
    testID: string;
    name: string;
    side: CheckSide;
    limit: number | null;
    onSideChange: (side: CheckSide) => void;
    onLimitChange: (limit: number | null) => void;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { side, limit, onLimitChange } = props;
    const [open, setOpen] = React.useState(false);
    // What is typed stays as typed until the field is left; a pulled limit replaces it.
    const [draft, setDraft] = React.useState<Readonly<{ text: string; limit: number | null }> | null>(null);
    const [focused, setFocused] = React.useState(false);
    const typed = draft && draft.limit === limit ? draft.text : null;
    const text = typed ?? (limit === null ? '' : focused ? String(limit) : formatCheckNumber(limit));
    const box = resolveFieldBoxColors(theme, limit === null && typed ? 'invalid' : 'idle');
    const name = props.name.length <= WHOLE_NAME_CHARACTERS ? props.name.replaceAll(' ', '\u00a0') : props.name;
    const parts = t('viewChecks.sentence', { name, side: SIDE_MARK, limit: LIMIT_MARK }).split(/([\u0001\u0002])/u);
    return <>{parts.map((part, index) => {
        if (part === SIDE_MARK) return <View key="side" style={styles.inline}>
            <DropdownMenu testID={`${props.testID}.side`} open={open} onOpenChange={setOpen} matchTriggerWidth={false}
                items={(['below', 'above'] as const).map(id => ({ id, title: t(`viewChecks.${id}`) }))} selectedId={side}
                onSelect={id => { setOpen(false); props.onSideChange(id === 'above' ? 'above' : 'below'); }}
                trigger={({ toggle }) => <Pressable testID={`${props.testID}.side`} accessibilityRole="button" aria-expanded={open}
                    accessibilityLabel={`${t('viewChecks.side')}: ${t(`viewChecks.${side}`)}`} onPress={toggle}
                    style={state => [styles.choice, (state as { hovered?: boolean }).hovered || open ? { backgroundColor: theme.colors.surface.pressedOverlay } : null]}>
                    <Text style={styles.word}>{t(`viewChecks.${side}`)}</Text>
                    <Icon name="caret-down" size={14} color={theme.colors.text.secondary} />
                </Pressable>} />
        </View>;
        if (part === LIMIT_MARK) return <View key="limit" style={[styles.inline, styles.box, { borderColor: box.borderColor, backgroundColor: box.backgroundColor }]}>
            <TextInput testID={`${props.testID}.limit-field`} accessibilityLabel={t('viewChecks.limit')} value={text}
                onChangeText={next => {
                    const read = next.trim() === '' ? null : readTypedLimit(next);
                    setDraft({ text: next, limit: read });
                    onLimitChange(read);
                }}
                onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); setDraft(null); }} inputMode="decimal" keyboardType="numbers-and-punctuation" autoCorrect={false} selectTextOnFocus
                style={[styles.field, { width: Math.max(76, 34 + Math.max(2, text.length) * 16) }]} />
        </View>;
        return part;
    })}</>;
}

/** The sentence as words, where a plain title is needed. */
export function checkSentenceText(name: string, side: CheckSide, limit: number): string {
    return t('viewChecks.defaultTitle', { name, side, limit: formatCheckNumber(limit) });
}

const stylesheet = StyleSheet.create(theme => ({
    // Middle alignment follows the small letters, so the controls move up to share the words' line.
    inline: { height: FIELD_HEIGHT_PX, verticalAlign: 'middle', top: -3 } as object,
    choice: { height: FIELD_HEIGHT_PX, flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s10,
        borderRadius: 9, backgroundColor: theme.colors.surface.inset },
    word: { ...Typography.variant('display'), color: theme.colors.text.primary },
    // The box around the field carries its fill: inside a raised window a text input's own fill turns grey.
    box: { borderRadius: 9, borderWidth: 1 },
    field: { ...Typography.variant('display'), height: FIELD_HEIGHT_PX - 2, paddingVertical: 0, paddingHorizontal: theme.space.s8, borderWidth: 0, backgroundColor: 'transparent',
        color: theme.colors.text.primary, textAlign: 'center' },
}));
