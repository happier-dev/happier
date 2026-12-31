import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierValueField, type HappierValueFieldColors } from '@happier-dev/plugin-ui/presentation';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ThemeColorPicker } from '@/components/ui/forms/color/ThemeColorPicker';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { PageEditorDevice, PageEditorPart, PageEditorPayload, PageEditorStyleProperty } from '@/sync/domains/browser/pageEdits/types';
import { t } from '@/text';

import { toHex } from './cssColour';
import { colourWords } from './changeWords';
import { partEntries, partKindWords, partSelector, type PageEditorScreen } from './pageEditorScreen';
import { PanelSection } from './PageEditorPanel';
import { PAGE_PART_CUSTOM_COLOUR_START } from './pagePartInk';

const NUMBER_FACE = Typography.default().fontFamily;
const MOST_COLOURS = 7;
type NumberControl = Readonly<{ property: PageEditorStyleProperty; label: string; min: number; max: number; step?: number }>;

/** Everything about the pressed part that can be changed by hand. Each control writes one line of the draft. */
export const PagePartPanel = React.memo(function PagePartPanel({ screen, part }: Readonly<{ screen: PageEditorScreen; part: PageEditorPart }>) {
    const { editor } = screen;
    const entries = partEntries(editor, part);
    const writing = React.useRef(0);
    const put = (payload: PageEditorPayload, gesture?: string) => { screen.put(payload, part, gesture ? { gesture } : undefined); };
    const kept = <Kind extends PageEditorPayload['kind']>(kind: Kind) => entries.find((entry) => entry.payload.kind === kind)?.payload as Extract<PageEditorPayload, { kind: Kind }> | undefined;
    const styleOf = (property: PageEditorStyleProperty) => {
        const changed = entries.find((entry) => entry.payload.kind === 'style' && entry.payload.property === property)?.payload;
        return changed?.kind === 'style' ? changed.value : part.styles[property] ?? '';
    };
    const setStyle = (property: PageEditorStyleProperty, value: string, gesture?: string) => put({ kind: 'style', target: part.target, property, value }, gesture);
    const hidden = kept('hidden')?.hidden === true;
    const boxed = part.kind === 'button' || part.kind === 'box' || part.kind === 'form';
    const numbers: readonly NumberControl[] = part.kind === 'image'
        ? [{ property: 'width', label: t('pageEditor.width'), min: 0, max: 4000 }, { property: 'border-radius', label: t('pageEditor.corners'), min: 0, max: 999 }]
        : [
            { property: 'font-size', label: t('pageEditor.size'), min: 1, max: 400 },
            ...(boxed ? [{ property: 'border-radius' as const, label: t('pageEditor.corners'), min: 0, max: 999 }] : []),
            { property: boxed ? 'padding' : 'margin', label: t('pageEditor.space'), min: 0, max: 400 },
            { property: 'line-height', label: t('pageEditor.lines'), min: 0, max: 400 },
        ];
    const weight = styleOf('font-weight');
    const bold = weight === 'bold' || Number.parseInt(weight, 10) >= 600;
    const allOfThem = part.sameParts > 1 && entries.some((entry) => entry.allMatches);
    const link = part.linkAddress === null ? null : kept('link')?.href ?? part.linkAddress;
    const image = part.imageAddress === null ? null : kept('image') ?? { src: part.imageAddress, alt: '' };
    const move = (relativeTo: PageEditorPart['previous'], position: 'before' | 'after') => relativeTo && put({ kind: 'move', target: part.target, relativeTo: relativeTo.target, position });

    return (
        <View testID="page-editor.part">
            <View style={styles.head}>
                <View style={styles.name}>
                    <Text variant="label" emphasis="semiBold" style={styles.title} numberOfLines={1}>{partKindWords(part.kind)}</Text>
                    <Text variant="meta" style={styles.selector} numberOfLines={1}>{partSelector(part)}</Text>
                </View>
                <IconButton testID="page-editor.part.close" variant="plain" iconName="x" accessibilityLabel={t('pageEditor.letGo')} onPress={editor.clearSelection} />
            </View>
            {part.words === null ? null : (
                <View style={styles.first}>
                    <Text variant="body" emphasis="semiBold" style={styles.title}>{t('pageEditor.words')}</Text>
                    <FieldTextInput testID="page-editor.part.words" multiline minLines={2} growWithText value={kept('text')?.text ?? part.words} accessibilityLabel={t('pageEditor.words')}
                        onFocus={() => { writing.current += 1; }} onChangeText={(text) => put({ kind: 'text', target: part.target, text }, `words-${writing.current}`)} />
                </View>
            )}
            {image ? (
                <PanelSection title={t('pageEditor.picture')}>
                    <FieldTextInput testID="page-editor.part.image" value={image.src} accessibilityLabel={t('pageEditor.pictureAddress')} placeholder={t('pageEditor.pictureAddress')} autoCapitalize="none"
                        onFocus={() => { writing.current += 1; }} onChangeText={(src) => put({ kind: 'image', target: part.target, src, ...(image.alt ? { alt: image.alt } : {}) }, `image-${writing.current}`)} />
                    <FieldTextInput testID="page-editor.part.alt" value={image.alt ?? ''} accessibilityLabel={t('pageEditor.pictureWords')} placeholder={t('pageEditor.pictureWords')}
                        onFocus={() => { writing.current += 1; }} onChangeText={(alt) => put({ kind: 'image', target: part.target, src: image.src, alt }, `image-${writing.current}`)} />
                </PanelSection>
            ) : null}
            <PanelSection title={t('pageEditor.style')}>
                <View style={styles.numbers}>{numbers.flatMap((control) => [
                    <NumberField key={control.property} control={control} value={styleOf(control.property)} onChange={(value, gesture) => setStyle(control.property, value, gesture)} />,
                    // Beside the size, as every other writing tool has it.
                    ...(control.property === 'font-size' && !boxed ? [<BoldField key="bold" on={bold} onChange={(on) => setStyle('font-weight', on ? '600' : '400')} />] : []),
                ])}</View>
                {part.kind === 'image' ? null : <>
                    <Colours testID="page-editor.part.letters" label={t('pageEditor.letters')} colours={part.pageColors} value={styleOf('color')} onChange={(value, gesture) => setStyle('color', value, gesture)} />
                    {boxed ? <Colours testID="page-editor.part.fill" label={t('pageEditor.fill')} colours={part.pageColors} value={styleOf('background-color')} onChange={(value, gesture) => setStyle('background-color', value, gesture)} /> : null}
                </>}
            </PanelSection>
            {link === null ? null : (
                <PanelSection title={t('pageEditor.goesTo')}>
                    <FieldTextInput testID="page-editor.part.link" value={link} accessibilityLabel={t('pageEditor.goesTo')} autoCapitalize="none"
                        onFocus={() => { writing.current += 1; }} onChangeText={(href) => put({ kind: 'link', target: part.target, href }, `link-${writing.current}`)} />
                </PanelSection>
            )}
            {part.sameParts > 1 ? (
                <PanelSection title={t('pageEditor.manyTimes', { count: part.sameParts })}>
                    <SegmentedTabBar testIDPrefix="page-editor.part.same" role="radiogroup" segmentSizing="equal" accessibilityLabel={t('pageEditor.manyTimes', { count: part.sameParts })}
                        tabs={[{ id: 'one', label: t('pageEditor.onlyThis') }, { id: 'all', label: t('pageEditor.allOfThem', { count: part.sameParts }) }]}
                        activeTabId={allOfThem ? 'all' : 'one'} disabled={entries.length === 0} onSelectTab={(id) => editor.change({ kind: 'setAllMatches', partTarget: part.target, all: id === 'all' })} />
                </PanelSection>
            ) : null}
            <PanelSection title={t('pageEditor.place')}>
                {allOfThem ? null : <View style={styles.place}>
                    <RoundButton testID="page-editor.part.up" size="small" display="secondary" title={t('pageEditor.up')} leading={<PlaceIcon name="arrow-up" />} disabled={!part.previous} onPress={() => move(part.previous, 'before')} />
                    <RoundButton testID="page-editor.part.down" size="small" display="secondary" title={t('pageEditor.down')} leading={<PlaceIcon name="arrow-down" />} disabled={!part.next} onPress={() => move(part.next, 'after')} />
                    <View style={styles.grow} />
                    <RoundButton testID="page-editor.part.hide" size="small" display="secondary" title={t(hidden ? 'pageEditor.show' : 'pageEditor.hide')} leading={<PlaceIcon name={hidden ? 'eye' : 'eye-slash'} />}
                        onPress={() => put({ kind: 'hidden', target: part.target, hidden: !hidden })} />
                </View>}
                {entries.length > 0 ? <Choice label={t('pageEditor.changedOn')}>
                    <SegmentedTabBar<PageEditorDevice> testIDPrefix="page-editor.part.device" role="radiogroup" segmentSizing="equal" accessibilityLabel={t('pageEditor.changedOn')}
                        tabs={[{ id: 'both', label: t('pageEditor.both') }, { id: 'computers', label: t('pageEditor.computers') }, { id: 'phones', label: t('pageEditor.phones') }]}
                        activeTabId={entries[0]?.device ?? 'both'} onSelectTab={(device) => editor.change({ kind: 'setDevice', partTarget: part.target, device })} />
                </Choice> : null}
            </PanelSection>
        </View>
    );
});

function PlaceIcon({ name }: Readonly<{ name: 'arrow-up' | 'arrow-down' | 'eye' | 'eye-slash' }>) {
    const { theme } = useUnistyles();
    return <Icon name={name} size={16} color={theme.colors.text.primary} />;
}

function Choice({ label, children }: React.PropsWithChildren<Readonly<{ label: string }>>) {
    return <View style={styles.choice}><Text variant="body" style={styles.label}>{label}</Text>{children}</View>;
}

function BoldField({ on, onChange }: Readonly<{ on: boolean; onChange: (on: boolean) => void }>) {
    return (
        <Pressable testID="page-editor.part.bold" accessibilityRole="switch" accessibilityState={{ checked: on }} accessibilityLabel={t('pageEditor.bold')} onPress={() => onChange(!on)} style={[styles.number, styles.toggle, on ? styles.toggleOn : null]}>
            <Text variant="body" emphasis="semiBold" style={styles.title}>{t('pageEditor.bold')}</Text>
        </Pressable>
    );
}

/** Pixels are how people say it; the page keeps its own unit where it is another one. */
function NumberField({ control, value, onChange }: Readonly<{ control: NumberControl; value: string; onChange: (value: string, gesture?: string) => void }>) {
    const { theme } = useUnistyles();
    const colors = React.useMemo((): HappierValueFieldColors => ({ text: theme.colors.text.primary, lead: theme.colors.text.secondary, fill: theme.colors.surface.base, focusFill: theme.colors.surface.base, focusRing: theme.colors.text.primary }), [theme]);
    const pull = React.useRef(0);
    const parts = value.trim().split(/\s+/);
    const shown = parts.every((one) => /^-?[\d.]+px$/.test(one)) ? parts.map((one) => String(Math.round(Number.parseFloat(one) * 100) / 100)).join(' ') : value;
    const kept = (next: string) => next.trim().split(/\s+/).map((one) => /^-?[\d.]+$/.test(one) ? `${one}px` : one).join(' ');
    return (
        <HappierValueField testID={`page-editor.part.${control.property}`} style={styles.number} lead={control.label} label={control.label} value={shown} align="end" heightPx={32} face={NUMBER_FACE} colors={colors}
            number={{ min: control.min, max: control.max, ...(control.step ? { step: control.step } : {}) }}
            onPreview={(next) => onChange(kept(next), `pull-${control.property}-${pull.current}`)}
            onCommit={(next) => { onChange(kept(next), `pull-${control.property}-${pull.current}`); pull.current += 1; }} />
    );
}

/** The page's own colours first, so a change stays in its look; any other one behind the plus. */
function Colours({ testID, label, colours, value, onChange }: Readonly<{ testID: string; label: string; colours: readonly string[]; value: string; onChange: (value: string, gesture?: string) => void }>) {
    const { theme } = useUnistyles();
    const [own, setOwn] = React.useState(false);
    const shown = React.useMemo(() => colours.slice(0, MOST_COLOURS), [colours]);
    const chosen = toHex(value);
    const strange = chosen !== null && !shown.some((colour) => toHex(colour) === chosen);
    return (
        <View style={styles.choice}>
            <Text variant="body" style={styles.label}>{label}</Text>
            <View style={styles.swatches} accessibilityRole="radiogroup" accessibilityLabel={label}>
                {shown.map((colour) => {
                    const selected = toHex(colour) === chosen;
                    return (
                        <Pressable key={colour} testID={`${testID}.${colour}`} accessibilityRole="radio" accessibilityState={{ checked: selected }} accessibilityLabel={colourWords(colour)} onPress={() => onChange(colour)}
                            style={[styles.ring, selected ? styles.ringChosen : null]}>
                            <View style={[styles.swatch, { backgroundColor: colour }]} />
                        </Pressable>
                    );
                })}
                <Pressable testID={`${testID}.own`} accessibilityRole="button" aria-expanded={own} accessibilityLabel={t('pageEditor.anotherColour')} onPress={() => setOwn(!own)} style={[styles.ring, strange ? styles.ringChosen : null]}>
                    <View style={[styles.swatch, strange ? { backgroundColor: value } : styles.more]}>{strange ? null : <Icon name="plus" size={14} color={theme.colors.text.secondary} />}</View>
                </Pressable>
            </View>
            {own ? <ThemeColorPicker value={chosen ?? PAGE_PART_CUSTOM_COLOUR_START} allowAlpha={false} inline onChange={(next) => onChange(next, `${testID}-own`)} inputTestID={`${testID}.input`} /> : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    head: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, paddingLeft: theme.space.s16, paddingRight: theme.space.s8, paddingTop: theme.space.s14 },
    name: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    title: { color: theme.colors.text.primary },
    selector: { ...Typography.mono(), fontSize: 11, color: theme.colors.text.secondary },
    first: { gap: theme.space.s8, paddingHorizontal: theme.space.s16, paddingTop: theme.space.s12, paddingBottom: theme.space.s14 },
    numbers: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6 },
    number: { flexGrow: 1, flexBasis: '45%', borderWidth: 1, borderColor: theme.colors.border.default },
    toggle: { height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: theme.borderRadius.md },
    toggleOn: { backgroundColor: theme.colors.surface.selected },
    choice: { gap: theme.space.s6, marginTop: theme.space.s4 },
    label: { color: theme.colors.text.secondary },
    swatches: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -4 },
    ring: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: 'transparent' },
    ringChosen: { borderColor: theme.colors.text.primary },
    swatch: { width: 26, height: 26, borderRadius: 13, borderWidth: 1, borderColor: theme.colors.border.default, alignItems: 'center', justifyContent: 'center' },
    more: { backgroundColor: theme.colors.surface.inset, borderColor: 'transparent' },
    place: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    grow: { flex: 1 },
}));
