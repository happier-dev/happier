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
const LEADING_COMMA = /^,/u;
const FIELD_HEIGHT_PX = 38;
/** The controls keep clear of the lines above and below them. */
const LINE_HEIGHT_PX = 44;
/** Words up to this length fit one line of the narrowest phone in the title's size, so they are kept whole. */
const WHOLE_CHARACTERS = 22;
export const keepWhole = (words: string) => words.length <= WHOLE_CHARACTERS ? words.replaceAll(' ', '\u00a0') : words;

/** "Tell me when sign-ups is [below] [50], two days in a row": the window's title, with its two answers inside the sentence. */
export function CheckSentence(props: Readonly<{
    testID: string;
    name: string;
    side: CheckSide;
    limit: number | null;
    /** How often in a row, in words; null for the first time. */
    row: string | null;
    onSideChange: (side: CheckSide) => void;
    onLimitChange: (limit: number | null) => void;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { side, limit, onLimitChange } = props;
    // What is typed stays as typed until the field is left; a pulled limit replaces it.
    const [draft, setDraft] = React.useState<Readonly<{ text: string; limit: number | null }> | null>(null);
    const [focused, setFocused] = React.useState(false);
    const typed = draft && draft.limit === limit ? draft.text : null;
    const text = typed ?? (limit === null ? '' : focused ? String(limit) : formatCheckNumber(limit));
    const box = resolveFieldBoxColors(theme, limit === null && typed ? 'invalid' : 'idle');
    const parts = t('viewChecks.sentence', { name: keepWhole(props.name), side: SIDE_MARK, limit: LIMIT_MARK,
        row: props.row === null ? null : keepWhole(props.row) }).split(/([\u0001\u0002])/u);
    return <Text style={styles.sentence}>{parts.map((part, index) => {
        if (part === SIDE_MARK) return <CheckSentenceChoice key="side" testID={`${props.testID}.side`} label={t('viewChecks.side')} selectedId={side}
            items={(['below', 'above'] as const).map(id => ({ id, title: t(`viewChecks.${id}`) }))} onSelect={props.onSideChange} />;
        // A comma after the field stays with it: alone at the start of the next line it would lead the words.
        if (index > 0 && parts[index - 1] === LIMIT_MARK) return part.replace(LEADING_COMMA, '');
        if (part === LIMIT_MARK) return <View key="limit" style={[styles.inline, styles.limit, LEADING_COMMA.test(parts[index + 1] ?? '') ? styles.beforeWords : null]}><View style={[styles.box, { borderColor: box.borderColor, backgroundColor: box.backgroundColor }]}>
            <TextInput testID={`${props.testID}.limit-field`} accessibilityLabel={t('viewChecks.limit')} value={text}
                onChangeText={next => {
                    const read = next.trim() === '' ? null : readTypedLimit(next);
                    setDraft({ text: next, limit: read });
                    onLimitChange(read);
                }}
                onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); setDraft(null); }} inputMode="decimal" keyboardType="numbers-and-punctuation" autoCorrect={false} selectTextOnFocus
                style={[styles.field, { width: Math.max(76, 34 + Math.max(2, text.length) * 16) }]} />
        </View>{LEADING_COMMA.test(parts[index + 1] ?? '') ? <Text style={styles.word}>,</Text> : null}</View>;
        return part;
    })}</Text>;
}

/** One answer inside the window's title, chosen from a menu. */
export function CheckSentenceChoice<Id extends string>(props: Readonly<{
    testID: string;
    label: string;
    items: readonly Readonly<{ id: Id; title: string; subtitle?: string }>[];
    selectedId: Id;
    onSelect: (id: Id) => void;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { testID, items, selectedId } = props;
    const [open, setOpen] = React.useState(false);
    const word = items.find(({ id }) => id === selectedId)?.title;
    return <View style={styles.inline}>
        <DropdownMenu testID={testID} open={open} onOpenChange={setOpen} matchTriggerWidth={false} items={items} selectedId={selectedId}
            onSelect={chosen => {
                setOpen(false);
                const item = items.find(({ id }) => id === chosen);
                if (item) props.onSelect(item.id);
            }}
            trigger={({ toggle }) => <Pressable testID={testID} accessibilityRole="button" aria-expanded={open}
                accessibilityLabel={`${props.label}: ${word}`} onPress={toggle}
                style={state => [styles.choice, (state as { hovered?: boolean }).hovered || open ? { backgroundColor: theme.colors.surface.pressedOverlay } : null]}>
                <Text style={styles.word}>{word}</Text>
                <Icon name="caret-down" size={14} color={theme.colors.text.secondary} />
            </Pressable>} />
    </View>;
}

/** The sentence as words, where a plain title is needed. */
export function checkSentenceText(name: string, side: CheckSide, limit: number): string {
    return t('viewChecks.defaultTitle', { name, side, limit: formatCheckNumber(limit) });
}

const stylesheet = StyleSheet.create(theme => ({
    sentence: { ...Typography.variant('display'), lineHeight: LINE_HEIGHT_PX, color: theme.colors.text.primary },
    // Middle alignment follows the small letters, so the controls move up to share the words' line.
    inline: { height: FIELD_HEIGHT_PX, verticalAlign: 'middle', top: -2, marginHorizontal: theme.space.s4 } as object,
    limit: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s2 },
    beforeWords: { marginRight: 0 },
    choice: { height: FIELD_HEIGHT_PX, flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, paddingLeft: theme.space.s10, paddingRight: theme.space.s8,
        borderRadius: 10, backgroundColor: theme.colors.surface.inset },
    word: { ...Typography.variant('display'), color: theme.colors.text.primary },
    // The box around the field carries its fill: inside a raised window a text input's own fill turns grey.
    box: { borderRadius: 10, borderWidth: 1 },
    field: { ...Typography.variant('display'), height: FIELD_HEIGHT_PX - 2, paddingVertical: 0, paddingHorizontal: theme.space.s8, borderWidth: 0, backgroundColor: 'transparent',
        color: theme.colors.text.primary, textAlign: 'center' },
}));

/** A title that carries its answers. */
export const checkSentenceStyle = stylesheet.sentence;
