import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { Text } from '@/components/ui/text/Text';
import { useDeviceType, usePresentationWindowDimensions } from '@/utils/platform/responsive';

export type SentenceSize = 'heading' | 'lead' | 'body';
const SIZES = { heading: { variant: 'title', emphasis: 'medium' }, lead: { variant: 'body', emphasis: 'regular' }, body: { variant: 'body', emphasis: 'regular' } } as const;
const TYPE = { heading: { fontSize: 19, lineHeight: 28 }, lead: { fontSize: 15, lineHeight: 22 }, body: null } as const;
const HEADING_PHONE = { ...TYPE.heading, fontSize: 18 };
const useSentenceType = (size: SentenceSize) => { const phone = useDeviceType() === 'phone'; return phone && size === 'heading' ? HEADING_PHONE : TYPE[size]; };

/** On a phone a longer list stands at the bottom of the screen, a margin from every edge, named by a quiet line; what it is about stays readable above. */
function usePhoneCard(wanted: boolean, label: string, items: readonly DropdownMenuItem[]) {
    const { theme } = useUnistyles();
    const shown = useDeviceType() === 'phone' && wanted;
    const { width, height } = usePresentationWindowDimensions();
    const foot = height - useChromeSafeAreaInsets().bottom - theme.space.s12;
    return React.useMemo(() => shown ? {
        items: items.map((item) => ({
            ...item,
            category: label,
            rowContainerStyle: styles.cardRow,
            ...(item.submenu ? { submenu: { ...item.submenu, items: item.submenu.items.map((choice) => ({ ...choice, rowContainerStyle: styles.cardRow })) } } : {}),
        })),
        showCategoryTitles: true,
        popoverAccessibilityLabel: label,
        popoverAnchor: { kind: 'rect', rect: { left: 0, top: foot, width, height: 0 }, coordinateSpace: 'window' },
        placement: 'top',
        gap: 0,
        // Under half of the screen, so the goal above stays readable: a longer list scrolls in it.
        maxHeightCap: Math.round(height * 0.45),
    } as const : { items }, [foot, height, items, label, shown, width]);
}

/** A word of a sentence that opens its other choices. */
export const SentenceMenu = React.memo(function SentenceMenu({ testID, label, value, items, selectedId, onSelect, search, searchPlaceholder, size = 'heading', raised = false, phoneCard = false, onOpen }: Readonly<{
    testID: string;
    /** What this word decides, for its accessible name. */
    label: string;
    value: string;
    items: readonly DropdownMenuItem[];
    selectedId?: string;
    onSelect: (id: string) => void;
    search?: boolean;
    searchPlaceholder?: string;
    size?: SentenceSize;
    /** It stands on a filled panel. */
    raised?: boolean;
    /** A longer list: on a phone it opens as a card at the bottom, under `label`. */
    phoneCard?: boolean;
    /** Reads what its rows still need. */
    onOpen?: () => void;
}>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const type = useSentenceType(size);
    const list = usePhoneCard(phoneCard, label, items);
    return (
        <DropdownMenu testID={testID} open={open} onOpenChange={(next) => { if (next) onOpen?.(); setOpen(next); }} matchTriggerWidth={false} {...list} selectedId={selectedId} search={search} searchPlaceholder={searchPlaceholder}
            onSelect={onSelect}
            trigger={({ toggle }) => (
                <Pressable testID={testID} accessibilityRole="button" aria-expanded={open} accessibilityLabel={`${label}: ${value}`} onPress={toggle}
                    style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.word, size === 'heading' ? null : styles.wordBody, raised ? styles.wordRaised : null, hovered || open ? styles.wordOpen : null]}>
                    <Text {...SIZES[size]} emphasis="semiBold" style={[styles.value, type]} numberOfLines={1}>{value}</Text>
                    <Icon name="caret-down" size={12} color={theme.colors.text.secondary} />
                </Pressable>
            )} />
    );
});

/** A comma or full stop belongs to the word before it. */
function closingMark(part: string | undefined): string {
    return part?.match(/^[\p{Pe}\p{Pf}\p{Po}]+/u)?.[0] ?? '';
}

/** A translated sentence whose `{slots}` are controls: the words around them wrap like prose. */
export function SentenceLine({ text, slots, size = 'heading', quiet = false }: Readonly<{ text: (marks: Record<string, string>) => string; slots: Readonly<Record<string, React.ReactNode>>; size?: SentenceSize; /** The words only lead to the choice. */ quiet?: boolean }>) {
    const { theme } = useUnistyles();
    const prose = [styles.prose, useSentenceType(size), quiet ? { color: theme.colors.text.secondary } : null];
    const names = Object.keys(slots);
    const marks = Object.fromEntries(names.map((name, index) => [name, String.fromCharCode(index + 1)]));
    const parts = text(marks).split(/([\u0001-\u0008])/u);
    const slotName = (part: string) => part.length === 1 && part.charCodeAt(0) <= names.length ? names[part.charCodeAt(0) - 1] : undefined;
    return (
        <View style={[styles.line, size === 'body' ? styles.lineBody : null]}>
            {parts.flatMap((part, index) => {
                const name = slotName(part);
                if (name) {
                    const closing = closingMark(parts[index + 1]);
                    return [<View key={name} style={styles.slot}>{slots[name]}{closing ? <Text {...SIZES[size]} style={prose}>{closing}</Text> : null}</View>];
                }
                return part.slice(index > 0 && slotName(parts[index - 1]!) ? closingMark(part).length : 0).trim().split(/\s+/).filter(Boolean).map((word, at) => <Text key={`${index}-${at}`} {...SIZES[size]} style={prose}>{word}</Text>);
            })}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s6, rowGap: theme.space.s6 },
    lineBody: { columnGap: theme.space.s4 },
    slot: { maxWidth: '100%', flexDirection: 'row', alignItems: 'center' },
    prose: { color: theme.colors.text.primary },
    word: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, height: 32, paddingHorizontal: theme.space.s8, borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.inset, maxWidth: '100%' },
    wordBody: { height: 28, paddingHorizontal: theme.space.s8 },
    wordRaised: { backgroundColor: theme.colors.surface.base },
    wordOpen: { backgroundColor: theme.colors.surface.selected },
    value: { color: theme.colors.text.primary, flexShrink: 1 },
    // The card's rows mark themselves inside it; their words keep the title's left edge.
    cardRow: { marginHorizontal: theme.space.s4, paddingHorizontal: theme.space.s8, borderRadius: theme.borderRadius.md },
}));
