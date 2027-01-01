import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioMark } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FlowSelectField } from '@/components/ui/forms/dropdown/FlowSelectField';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SafeExpoImage } from '@/components/ui/media/SafeExpoImage';
import { Slider } from '@/components/ui/forms/Slider';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { SelectableRow } from '@/components/ui/lists/SelectableRow';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { shadowLevelStyle } from '@/shadowElevation';
import type { PageEditor, PageEditorComparison, PageEditorPublishInput, PageEditorWhere } from '@/sync/domains/browser/pageEdits/types';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { AddressUnchecked, isAddressUnchecked, NotPublished, presentPageEditorOperationFailure } from './PageEventPanel';
import { partSelector } from './pageEditorScreen';

const USUAL_SHARE = 20;
/** A flag begins smaller: it is let in step by step. */
const FLAG_SHARE = 10;
const AUDIENCES = [
    { id: 'onlyUs', title: 'pageEditor.onlyUs', subtitle: 'pageEditor.onlyUsBody', icon: 'user-circle' },
    { id: 'share', title: 'pageEditor.some', subtitle: 'pageEditor.someBody', icon: 'users' },
    { id: 'everybody', title: 'pageEditor.everybody', subtitle: 'pageEditor.everybodyBody', icon: 'globe' },
] as const;

type Pictures = Readonly<{ today: string | null; next: string | null }>;
type Props = Readonly<{
    editor: Pick<PageEditor, 'where' | 'whereChoices' | 'setWhere' | 'publishState' | 'draft' | 'preview' | 'change'>;
    /** The page as it stands and as it will be; each arrives when it was taken. */
    pictures: Promise<Pictures>;
    /** The page's own path, for "This page". */
    path: string;
    /** The page's whole address: a refusal names its site. */
    address: string;
    name: string;
    /** Opened from New flag: it stands with the feature flags, not in the history of the page. */
    flag: boolean;
    publish: (input: PageEditorPublishInput) => ReturnType<PageEditor['publish']>;
    /** It is out: its own page shows who gets it, and has everything that comes after. */
    onPublished: (key: string) => void;
    onOpenApproval: (approvalId: string) => void;
    /** Leads to where the Environment checks its addresses. */
    onCheckAddress: () => void;
    /** Comparing starts a test next: which shares, and what decides. */
    onStartTest: (comparison: PageEditorComparison, share: number) => void;
    onClosed: () => void;
}>;

/** Who gets the changed page. Nothing changes for a visitor before Publish. */
export function openPagePublish(props: Omit<Props, 'onClosed'>): Promise<void> {
    return new Promise((resolve) => {
        Modal.show({
            component: PublishSheet,
            props: { ...props, onClosed: resolve },
            closeOnBackdrop: true,
            chrome: { kind: 'card', material: 'overContent', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { width: 600 }, testID: 'page-publish',
                title: t('pageEditor.publishTitle'), subtitle: t('pageEditor.publishBody') },
        });
    });
}

function PublishSheet({ editor, pictures, path, address, name: givenName, flag, publish, onPublished, onOpenApproval, onCheckAddress, onStartTest, onClosed, setChrome, onClose }: Props & CustomModalInjectedProps) {
    const gutter = useFlowSheetGutterPx();
    const { theme } = useUnistyles();
    const markTheme = usePluginUiTheme(theme);
    const live = editor.publishState === 'never' ? null : editor.publishState;
    const [audience, setAudience] = React.useState<PageEditorPublishInput['audience']>(live ? live.audience ?? 'unchanged' : flag ? 'onlyUs' : 'share');
    // A page somebody sees already is published again as it was; only a first one is a comparison by itself.
    const [compare, setCompare] = React.useState(!flag && live === null);
    const [share, setShare] = React.useState(live?.share ?? (flag ? FLAG_SHARE : USUAL_SHARE));
    const [name, setName] = React.useState(givenName);
    const [where, setWhere] = React.useState<PageEditorWhere>(editor.where);
    const [busy, setBusy] = React.useState(false);
    const [unchecked, setUnchecked] = React.useState(false);
    const [note, setNote] = React.useState<Readonly<{ text: string; approvalId?: string }> | null>(null);
    const { entries } = editor.draft;
    const [takenOut, setTakenOut] = React.useState<readonly string[]>([]);
    const lost = entries.filter((entry) => !entry.hidden && !takenOut.includes(entry.id) && editor.preview[entry.id]?.kind === 'partNotFound');
    const scripted = entries.some((entry) => !entry.hidden && entry.payload.kind === 'script');
    const [taken, setTaken] = React.useState<Pictures | null>(null);
    React.useEffect(() => { let current = true; void pictures.then((next) => { if (current) setTaken(next); }); return () => { current = false; }; }, [pictures]);
    React.useEffect(() => () => onClosed(), [onClosed]);
    const goesOn = audience === 'share' && compare;
    const sameAsNow = !goesOn && live !== null && audience === live.audience && (audience !== 'share' || share === live.share);
    const go = async () => {
        setBusy(true);
        setNote(null);
        setUnchecked(false);
        try {
            const sent: PageEditorPublishInput['audience'] = sameAsNow ? 'unchanged' : audience;
            const result = await publish({ audience: sent, name: name.trim() || givenName, compareWithToday: goesOn, share: sent === 'share' ? share : null });
            if (result.kind === 'approvalNeeded') setNote({ text: t('pageEditor.waitsForApproval'), approvalId: result.approvalId });
            else if (isAddressUnchecked(result)) setUnchecked(true);
            else if (result.kind !== 'ok') {
                const text = presentPageEditorOperationFailure(result);
                if (text) setNote({ text });
            }
            else if ('comparison' in result) { onClose(); onStartTest(result.comparison, share); }
            else { onClose(); if (result.key !== undefined) onPublished(result.key); }
        } finally { setBusy(false); }
    };
    const stuck = lost.length > 0;
    const audiences = [...(live?.audience === null ? [{ id: 'unchanged' as const, title: t('pageEditor.sameAsNow'), subtitle: live.named.join(', '), icon: 'users' as const }] : []),
        ...AUDIENCES.map((choice) => ({ ...choice, title: t(choice.title), subtitle: t(choice.subtitle) }))];
    const latest = React.useRef(go);
    latest.current = go;
    // Said beside the button that was pressed: the sheet's own end may be out of view.
    const said = React.useMemo(() => unchecked ? <AddressUnchecked testID="page-publish.unchecked" address={address} onCheck={() => { onClose(); onCheckAddress(); }} />
        : note ? <NotPublished testID="page-publish.note" words={note.text} {...(note.approvalId ? { action: { testID: 'page-publish.approval', title: t('pageEditor.openApproval'), onPress: () => { onClose(); onOpenApproval(note.approvalId!); } } } : {})} />
        : null, [unchecked, note, address, onClose, onCheckAddress, onOpenApproval]);
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'publish', title: t('pageEditor.publishTitle'), subtitle: t('pageEditor.publishBody'),
            footer: <ModalCardFooterActions lead={said ?? <Note icon={flag ? 'toggle-right' : 'clock'} text={t(flag ? 'pageEditor.flagNote' : 'pageEditor.historyNote')} />} phoneCancel cancel={{ onPress: onClose, disabled: busy, testID: 'page-publish.cancel' }}>
                    <RoundButton testID="page-publish.go" title={t(goesOn ? 'pageEditor.goOn' : 'pageEditor.publish')} loading={busy} disabled={stuck} onPress={() => void latest.current()} />
                </ModalCardFooterActions> });
    }, [busy, flag, goesOn, onClose, said, setChrome, stuck]);

    // A page that gave no picture leaves no empty frames behind.
    const pair = taken && !taken.today && !taken.next ? null : <PagePair pictures={taken} />;
    const whereId = (choice: PageEditorWhere) => choice === 'thisPage' ? 'thisPage' : choice.pattern;
    const whereItems = editor.whereChoices.map((choice) => ({ id: whereId(choice.where), title: choice.where === 'thisPage' ? t('pageEditor.thisPage') : t('pageEditor.allLike'),
        subtitle: [choice.where === 'thisPage' ? path : choice.where.pattern, choice.visitorsPerWeek === null ? null : t('pageChanges.peopleAWeek', { count: choice.visitorsPerWeek, people: formatWithCachedNumberFormatter(choice.visitorsPerWeek) })].filter(Boolean).join(' · ') }));
    const chosenWhere = whereItems.find((item) => item.id === whereId(where));
    return (
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            {pair}
            {lost.map((entry) => (
                <View key={entry.id} testID={`page-publish.lost.${entry.id}`} style={styles.lost}>
                    <Icon name="warning-circle" size={16} color={theme.colors.state.warning.textForeground} />
                    <Text variant="body" style={styles.lostWords}><Text emphasis="semiBold" style={styles.lostWords}>{t('pageEditor.lostTitle')}</Text> {t('pageEditor.lostBody', { part: 'target' in entry.payload ? partSelector(entry.payload) : '' })}</Text>
                    <RoundButton testID={`page-publish.take-out.${entry.id}`} size="small" display="secondary" title={t('pageEditor.takeOut')} onPress={() => { editor.change({ kind: 'undo', id: entry.id }); setTakenOut([...takenOut, entry.id]); }} />
                </View>
            ))}
            <View accessibilityRole="radiogroup" accessibilityLabel={t('pageEditor.publishTitle')} style={styles.choices}>
                {audiences.map(({ id, title, subtitle, icon }) => (
                    <SelectableRow key={id} testID={`page-publish.audience.${id}`} variant="default" containerStyle={styles.choice} accessoriesCentered accessibilityRole="radio" selected={audience === id} title={title} subtitle={subtitle} subtitleLines={0} disabled={busy}
                        left={<Icon name={icon} size={18} color={audience === id ? theme.colors.text.primary : theme.colors.text.secondary} />} right={<HappierRadioMark selected={audience === id} theme={markTheme} />} onPress={() => setAudience(id)} />
                ))}
            </View>
            {audience === 'share' ? (
                <View style={styles.share}>
                    <View style={styles.shareRow}>
                        <View style={styles.shareField}><FieldTextInput testID="page-publish.share" strong value={String(share)} accessibilityLabel={t('pageEditor.ofHundred')} keyboardType="number-pad" inputMode="numeric" textAlign="center" maxLength={2} selectTextOnFocus
                            onChangeText={(text) => { const next = Number(text.replace(/\D/g, '')); if (next >= 1 && next <= 99) setShare(next); }} /></View>
                        <Text variant="body" style={styles.title}>{t('pageEditor.ofHundred')}</Text>
                        <View style={styles.slider}><Slider testID="page-publish.slider" value={share} min={1} max={99} step={1} onValueChange={setShare} accessibilityLabel={t('pageEditor.ofHundred')} formatValueText={(value) => `${value}`} /></View>
                    </View>
                        <View style={styles.compare}>
                            <Switch testID="page-publish.compare" value={compare} onValueChange={setCompare} accessibilityLabel={t('pageEditor.compare')} />
                            <View style={styles.compareWords}>
                                <Text variant="label" emphasis="medium" style={styles.title}>{t('pageEditor.compare')}</Text>
                                <Text variant="meta" style={styles.words}>{t(compare ? 'pageEditor.compareBody' : 'pageEditor.compareOff')}</Text>
                            </View>
                        </View>
                </View>
            ) : null}
            {flag ? (
                <View style={styles.field}>
                    <Text variant="label" emphasis="medium" style={styles.title}>{t('pageEditor.name')}</Text>
                    <FieldTextInput testID="page-publish.name" value={name} accessibilityLabel={t('pageEditor.name')} placeholder={givenName} onChangeText={setName} maxLength={80} />
                </View>
            ) : null}
            <FlowSelectField testID="page-publish.where" label={t('pageEditor.addresses')} items={whereItems} selectedId={whereId(where)} value={chosenWhere?.title ?? t('pageEditor.thisPage')} fact={chosenWhere?.subtitle ?? path}
                onSelect={(id) => { const next = editor.whereChoices.find((choice) => whereId(choice.where) === id)?.where; if (next) { setWhere(next); editor.setWhere(next); } }} />
            <View style={styles.facts}>
                <Fact icon="arrow-left" text={t('pageEditor.factFallback')} />
                {scripted ? <Fact icon="lightning" text={t('pageEditor.factScript')} /> : null}
                <Fact icon="stop" text={t('pageEditor.factStop')} />
            </View>
        </View>
    );
}

function Note({ icon, text }: Readonly<{ icon: IconName; text: string }>) {
    const { theme } = useUnistyles();
    return <View style={styles.footNote}><Icon name={icon} size={14} color={theme.colors.text.secondary} /><Text variant="body" style={styles.footWords} numberOfLines={2}>{text}</Text></View>;
}

function Fact({ icon, text }: Readonly<{ icon: IconName; text: string }>) {
    const { theme } = useUnistyles();
    return <View style={styles.fact}><Icon name={icon} size={16} color={theme.colors.text.secondary} /><Text variant="body" style={styles.footWords}>{text}</Text></View>;
}

/** Today's page smaller behind, the new one in front: what visitors stop seeing and what they get. */
export function PagePair({ pictures }: Readonly<{ pictures: Pictures | null }>) {
    const { theme } = useUnistyles();
    return (
        <View style={styles.pair}>
            <View style={[styles.frame, styles.before]}>{pictures?.today ? <SafeExpoImage source={{ uri: pictures.today }} style={styles.image} contentFit="cover" contentPosition="top left" accessibilityLabel={t('pageEditor.pictureToday')} /> : null}</View>
            <Icon name="arrow-right" size={18} color={theme.colors.text.secondary} />
            <View style={[styles.frame, styles.after]}>{pictures?.next ? <SafeExpoImage source={{ uri: pictures.next }} style={styles.image} contentFit="cover" contentPosition="top left" accessibilityLabel={t('pageEditor.pictureNew')} /> : null}</View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    body: { gap: theme.space.s16, paddingBottom: theme.space.s16 },
    pair: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16 },
    frame: { aspectRatio: 4 / 3, borderRadius: theme.borderRadius.lg, overflow: 'hidden', backgroundColor: theme.colors.surface.inset },
    before: { flex: 1, opacity: 0.75 },
    after: { flex: 1.25, ...shadowLevelStyle(theme.colors.shadowLevels[3]) },
    image: { width: '100%', height: '100%' },
    choices: { gap: theme.space.s2, marginHorizontal: -10 },
    choice: { paddingVertical: theme.space.s6 },
    lost: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s10, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.state.warning.background },
    lostWords: { flex: 1, color: theme.colors.state.warning.textForeground },
    facts: { gap: 9 },
    fact: { flexDirection: 'row', gap: theme.space.s10 },
    footNote: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 1 },
    footWords: { flexShrink: 1, color: theme.colors.text.secondary },
    share: { gap: theme.space.s12, paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s14, borderRadius: 12, backgroundColor: theme.colors.surface.inset },
    shareRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s10 },
    shareField: { width: 60 },
    slider: { flexGrow: 1, flexBasis: 220 },
    compare: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingTop: theme.space.s12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    compareWords: { flex: 1, minWidth: 0 },
    field: { gap: theme.space.s8 },
    title: { color: theme.colors.text.primary },
    words: { color: theme.colors.text.secondary },
}));
