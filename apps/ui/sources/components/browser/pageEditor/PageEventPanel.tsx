import { DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionRefusalsV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { publishPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { PageEditorEntry, PageEditorEventRule, PageEditorOperationResult, PageEditorPart, PageEditorPartReference, PageEditorSelection } from '@/sync/domains/browser/pageEdits/types';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { isLocalishHostname } from '@/sync/domains/server/url/serverUrlClassification';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { FoundPagePart } from './findPagePart';
import { eventTries, partKindWords, partSelector, partWords, type PageEditorScreen } from './pageEditorScreen';
import { PageCountFrame, PanelNote, PanelSection } from './PageEditorPanel';
import { PageEditorVersions } from './PageEditorRow';

type What = PageEditorEventRule['kind'];
/** Where it is counted; `version` is the page that was shown when the person pressed it. */
type Place = Readonly<{ part: PageEditorPartReference; version?: PageEditorSelection }>;

const CODE_ENDING = { press: 'pressed', submitConfirmed: 'sent', visible: 'seen', pageOpen: 'opened' } as const satisfies Record<What, string>;
const LONGEST_CODE_WORDS = 40;
const FOUND_NOTICE_KEY = 'page-event:found';

/** The event as the page's code sends it: the part's own words and what happened to it. It never changes afterwards, whatever the person calls it. */
export function eventCodeName(words: string, what: What): string {
    const spelled = words.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '');
    const short = spelled.length <= LONGEST_CODE_WORDS ? spelled : spelled.slice(0, LONGEST_CODE_WORDS + 1).replace(/_[^_]*$/, '').slice(0, LONGEST_CODE_WORDS);
    return [short, CODE_ENDING[what]].filter(Boolean).join('_');
}

/** Points at a part of the live page and says what visitors do there that counts. Nothing on the page changes. */
export const PageEventPanel = React.memo(function PageEventPanel({ screen, path, address, phone = false, counted, event, onFind = null, onCancel, onCheckAddress, onPublish }: Readonly<{
    screen: PageEditorScreen;
    path: string;
    /** The page's whole address: a refusal names its site. */
    address: string;
    phone?: boolean;
    /** What the pressed part sends already. */
    counted: (part: PageEditorPart) => Readonly<{ name: string; perWeek: number }> | null;
    /** An event that has a `key` is counted already and is only pointed at again. */
    event?: Readonly<{ name?: string; key?: string }>;
    /** Finds what the new event's name describes; null while the page can't be read. */
    onFind?: ((sentence: string, signal: AbortSignal) => Promise<FoundPagePart>) | null;
    onCancel: () => void;
    /** Leads to where the Environment checks its addresses. */
    onCheckAddress: () => void;
    onPublish: (name: string) => Promise<PageEditorOperationResult>;
}>) {
    const { editor } = screen;
    const { theme } = useUnistyles();
    const part = editor.selectedPart;
    const entry = editor.draft.entries.find((candidate) => candidate.payload.kind === 'event');
    // An event opened again starts from what it counts already.
    const [saved] = React.useState(() => savedEvent(entry));
    const [what, setWhat] = React.useState<What | null>(saved?.what ?? null);
    const [name, setName] = React.useState<string | null>(event?.name ?? null);
    const [places, setPlaces] = React.useState<readonly Place[]>(saved?.places ?? []);
    const [confirmation, setConfirmation] = React.useState<PageEditorPartReference | null>(saved?.confirmation ?? null);
    /** The next press adds a place, or shows what the page says after the form was sent. */
    const [pointing, setPointing] = React.useState<'place' | 'confirmation' | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [refused, setRefused] = React.useState<string | null>(null);
    const [unchecked, setUnchecked] = React.useState(false);
    const seen = React.useRef<PageEditorPart | null>(null);
    const version = editor.activeVersionId;
    const sentence = event?.key ? undefined : event?.name?.trim();
    const [finding, setFinding] = React.useState<'looking' | 'notFound' | 'failed' | null>(null);
    const search = React.useRef<{ abort?: AbortController; settled?: true; found?: Extract<FoundPagePart, { kind: 'part' }> }>({});
    const find = useEventCallback(async (abort: AbortController) => {
        const { signal } = abort;
        const found = await (onFind && sentence ? onFind(sentence, signal) : null)?.catch(() => ({ kind: 'failed' as const }));
        // Whoever presses a part meanwhile has chosen it.
        if (!found || signal.aborted) return;
        search.current = found.kind === 'part' ? { settled: true, found } : { settled: true };
        if (found.kind === 'pageOpen') { setWhat('pageOpen'); return; }
        const reached = found.kind === 'part' ? (await editor.pick({ listed: found.listed })).kind === 'picked' : false;
        if (reached) return;
        search.current = { settled: true };
        setFinding(found.kind === 'failed' ? 'failed' : 'notFound');
    });
    const mayFind = Boolean(onFind && sentence);
    React.useEffect(() => {
        if (!mayFind || search.current.settled) return;
        const abort = new AbortController();
        search.current = { abort };
        setFinding('looking');
        void find(abort);
        return () => abort.abort();
    }, [find, mayFind]);
    React.useEffect(() => {
        if (!part || seen.current === part) return;
        seen.current = part;
        const { abort, found } = search.current;
        abort?.abort();
        search.current = { settled: true };
        if (found) publishPresentationNotice({ key: FOUND_NOTICE_KEY, severity: 'info', message: t('pageEditor.foundBy', { agent: found.agent }) });
        else retirePresentationNotice(FOUND_NOTICE_KEY);
        if (pointing === 'confirmation') { setConfirmation(part); setPointing(null); return; }
        const place: Place = { part, version };
        // Pressed once more it is tried, not chosen anew.
        const known = places.findIndex((other) => partSelector(other.part) === partSelector(part));
        if (known >= 0) { setPlaces(places.map((other, at) => at === known ? { ...place, version: other.version ?? version } : other)); setPointing(null); return; }
        if (pointing === 'place') { setPlaces([...places, place]); setPointing(null); return; }
        setPlaces([place]);
        setConfirmation(null);
        setWhat(found?.seen ? 'visible' : part.kind === 'form' ? 'submitConfirmed' : 'press');
    }, [part, places, pointing, version]);
    React.useEffect(() => () => retirePresentationNotice(FOUND_NOTICE_KEY), []);
    const main = places[0]?.part ?? null;
    /** The part as it was pressed; a saved place has only its reference. */
    const pressed = main && 'rect' in main ? main as PageEditorPart : null;
    const already = pressed && pointing === null && !event?.key ? counted(pressed) : null;
    const words = pressed?.words?.trim() || main?.partName || (main ? partKindWords(main.kind) : '');
    const shownName = name ?? (what && (pressed || what === 'pageOpen') ? eventWords(what, partWords(main), path) : saved?.code ?? '');
    const codeName = event?.key && saved ? saved.code : what ? eventCodeName(what === 'pageOpen' ? path : words, what) : '';
    const rule = React.useMemo((): PageEditorEventRule | null => {
        if (!codeName || !what || already) return null;
        if (what === 'pageOpen') return { name: codeName, kind: 'pageOpen' };
        const targets = places.map((place) => place.part.target);
        if (targets.length === 0) return null;
        if (what === 'submitConfirmed') return confirmation ? { name: codeName, kind: 'submitConfirmed', targets, confirmation: confirmation.target } : null;
        return { name: codeName, kind: what, targets };
    }, [codeName, confirmation, places, already !== null, what]);
    const tried = eventTries(editor);
    // The rule on the page is the rule on the screen, so a try counts exactly what will be published.
    const ruleKey = JSON.stringify(rule);
    const entryId = entry?.id;
    const latest = React.useRef({ screen, rule, entryId, main });
    latest.current = { screen, rule, entryId, main };
    React.useEffect(() => {
        const now = latest.current;
        if (now.rule) {
            const id = now.screen.put({ kind: 'event', rule: now.rule }, now.main, { ...(now.entryId ? { id: now.entryId } : {}), gesture: 'event' });
            void now.screen.editor.tryEvent(id);
        } else if (now.entryId) now.screen.editor.change({ kind: 'remove', id: now.entryId });
    }, [ruleKey]);

    const versions = phone && editor.versions.length > 0 ? <View style={styles.versions}><PageEditorVersions editor={editor} fixed /></View> : null;
    if (!what || already) {
        const press = t(finding === 'looking' ? 'pageEditor.lookingFor' : finding === 'notFound' ? 'pageEditor.noneFits' : finding === 'failed' ? 'pageEditor.notDone' : 'pageEditor.countTitle');
        const looking = finding === 'looking' ? <ActivitySpinner size="small" color={theme.colors.text.secondary} /> : null;
        return (
            <PageCountFrame phone={phone} sheet={already !== null}><ScrollView style={phone && !already ? styles.fits : styles.fill}>
                {already ? (
                    <View testID="page-event.counted">{versions}<PanelNote icon="check" title={t('pageEditor.countedAlready')} code={already.name} body={t('pageEditor.countedAs', { name: already.name, count: already.perWeek, times: formatWithCachedNumberFormatter(already.perWeek) })} /></View>
                ) : phone ? <View testID="page-event.point" accessibilityLiveRegion="polite" style={styles.next}>{looking ?? <Icon name="cursor" size={16} color={theme.colors.text.primary} />}<Text variant="body" emphasis="medium" style={styles.title}>{finding && !looking ? t('pageEditor.noneFitsBody') : press}</Text></View>
                    : <View testID="page-event.point" accessibilityLiveRegion="polite">
                        <PanelNote icon={looking ? 'magnifying-glass' : 'cursor'} title={press} body={looking && sentence ? t('pageEditor.lookingForBody', { sentence }) : t(finding ? 'pageEditor.noneFitsBody' : 'pageEditor.countBody')}>{looking ? <View style={styles.looking}>{looking}</View> : null}</PanelNote>
                    </View>}
            </ScrollView></PageCountFrame>
        );
    }
    const publish = async () => {
        setBusy(true);
        setRefused(null);
        setUnchecked(false);
        try {
            const result = await onPublish(shownName.trim());
            if (isAddressUnchecked(result)) setUnchecked(true);
            else if (result.kind !== 'ok') setRefused(presentPageEditorOperationFailure(result));
        } finally { setBusy(false); }
    };
    const point = (next: 'place' | 'confirmation') => { editor.clearSelection(); setPointing(next); };
    const choices: readonly Readonly<{ id: What; title: string; off?: boolean }>[] = [
        { id: 'press', title: t('pageEditor.pressed'), off: !main },
        { id: 'submitConfirmed', title: t('pageEditor.sent'), off: main?.kind !== 'form' },
        { id: 'visible', title: t('pageEditor.seen'), off: !main },
        { id: 'pageOpen', title: t('pageEditor.opened') },
    ];
    return (
        <PageCountFrame phone={phone} sheet><View testID="page-event.new" style={styles.fill}>
            {versions}
            <ScrollView style={styles.fill} keyboardShouldPersistTaps="handled">
                <PanelSection first title={t('pageEditor.whatCounts')}>
                    <View accessibilityRole="radiogroup" accessibilityLabel={t('pageEditor.whatCounts')} style={styles.choices}>
                        {choices.map((choice) => (
                            <Pressable key={choice.id} testID={`page-event.what.${choice.id}`} accessibilityRole="radio" accessibilityState={{ checked: what === choice.id, disabled: choice.off }} disabled={choice.off} onPress={() => setWhat(choice.id)}
                                accessibilityHint={choice.id === 'submitConfirmed' && choice.off ? t('pageEditor.onlyForm') : undefined}
                                style={state => [styles.choice, phone ? styles.choicePhone : styles.choiceWide, 'hovered' in state && state.hovered && what !== choice.id ? styles.choiceHover : null, what === choice.id ? styles.choiceOn : null, choice.off ? styles.choiceOff : null]}>
                                <Text variant="body" emphasis="medium" style={styles.title} numberOfLines={1}>{choice.title}</Text>
                            </Pressable>
                        ))}
                    </View>
                    <Text variant="body" style={[styles.quiet, styles.mean]}>{t(what === 'press' ? 'pageEditor.meanPress' : what === 'submitConfirmed' ? 'pageEditor.meanSent' : what === 'visible' ? 'pageEditor.meanSeen' : 'pageEditor.meanPage')}</Text>
                    {what !== 'submitConfirmed' ? null : confirmation ? <PlaceRow words={partWords(confirmation)} where={t('pageEditor.confirmedBy')} onRemove={() => setConfirmation(null)} />
                        : pointing === 'confirmation' ? <PressNow testID="page-event.back" words={t('pageEditor.confirmBody')} onStop={() => setPointing(null)} />
                        : <View style={styles.start}><RoundButton testID="page-event.confirm" size="small" display="secondary" title={t('pageEditor.confirmTitle')} onPress={() => point('confirmation')} /></View>}
                </PanelSection>
                <PanelSection title={t('pageEditor.name')}>
                    <FieldTextInput testID="page-event.name" value={shownName} accessibilityLabel={t('pageEditor.name')} onChangeText={setName} maxLength={120} />
                    <Text testID="page-event.code" variant="meta" style={styles.code} numberOfLines={1}>{codeName}</Text>
                </PanelSection>
                {rule ? (
                    <PanelSection title={t('pageEditor.tryIt')}>
                        <View testID="page-event.try" accessibilityLiveRegion="polite" style={styles.try}>
                            <Text style={[styles.number, tried > 0 ? styles.done : null]}>{formatWithCachedNumberFormatter(tried)}</Text>
                            <View style={styles.words}>
                                <Text variant="body" emphasis="semiBold" style={[styles.title, tried > 0 ? styles.done : null]}>{tried > 0 ? t('pageEditor.wouldCount', { count: tried }) : tryWords(what)}</Text>
                                <Text variant="body" style={styles.quiet}>{t(tried === 0 ? 'pageEditor.nothingSent' : what === 'press' ? 'pageEditor.tryAgainPress' : what === 'visible' ? 'pageEditor.onScreenNow' : 'pageEditor.tryAgain')}</Text>
                            </View>
                        </View>
                    </PanelSection>
                ) : null}
                <PanelSection title={t('pageEditor.where')}>
                    {what === 'pageOpen' ? <PlaceRow words={path} /> : <>
                        <View>{places.map((place, index) => <PlaceRow key={partSelector(place.part)} words={partWords(place.part)} where={place.version === undefined ? undefined : place.version === 'today' || editor.versions.length === 0 ? t('pageEditor.onTodaysPage') : t('pageEditor.inVersion', { letter: place.version.toUpperCase() })}
                            onRemove={places.length > 1 ? () => setPlaces(places.filter((_, at) => at !== index)) : undefined} />)}</View>
                        {pointing === 'place' ? <PressNow testID="page-event.back" words={t('pageEditor.anotherPlaceTitle')} onStop={() => setPointing(null)} />
                            : <View style={styles.start}><RoundButton testID="page-event.another" size="small" display="secondary" leading={<Icon name="plus" size={14} color={theme.colors.text.primary} />} title={t('pageEditor.anotherPlace')} onPress={() => point('place')} /></View>}
                    </>}
                </PanelSection>
            </ScrollView>
            <View style={[styles.foot, phone ? styles.footPhone : null]}>
                <View style={styles.note}><View style={styles.noteIcon}><Icon name="clock" size={14} color={theme.colors.text.secondary} /></View><Text variant="body" style={[styles.quiet, styles.words]}>{t('pageEditor.eventNote')}</Text></View>
                {unchecked ? <View style={styles.unchecked}><AddressUnchecked testID="page-event.unchecked" address={address} onCheck={onCheckAddress} /></View> : null}
                {refused ? <Text testID="page-event.refused" variant="body" style={styles.refused} accessibilityLiveRegion="polite">{refused}</Text> : null}
                <View style={styles.actions}>
                    <View style={phone ? styles.half : null}><RoundButton testID="page-event.cancel" size={phone ? 'sheet' : 'normal'} display="ghost" title={t('common.cancel')} disabled={busy} onPress={onCancel} /></View>
                    <View style={phone ? styles.half : null}><RoundButton testID="page-event.publish" size={phone ? 'sheet' : 'normal'} title={t('pageEditor.publish')} disabled={!rule || !shownName.trim()} loading={busy} onPress={() => void publish()} /></View>
                </View>
            </View>
        </View></PageCountFrame>
    );
});

function eventWords(what: What, words: string, path: string): string {
    switch (what) {
        case 'press': return t('pageEditor.somebodyPresses', { words });
        case 'submitConfirmed': return t('pageEditor.somebodySends');
        case 'visible': return t('pageEditor.somebodySees', { words });
        case 'pageOpen': return t('pageEditor.somebodyOpens', { path });
    }
}

function savedEvent(entry: PageEditorEntry | undefined): Readonly<{ code: string; what: What; places: readonly Place[]; confirmation: PageEditorPartReference | null }> | null {
    if (entry?.payload.kind !== 'event') return null;
    const { rule } = entry.payload;
    if (rule.kind === 'pageOpen') return { code: rule.name, what: 'pageOpen', places: [], confirmation: null };
    const place = (target: PageEditorPartReference['target'], index: number): Place => ({ part: { kind: rule.kind === 'submitConfirmed' ? 'form' : entry.partKind ?? 'box', tag: '', partName: index === 0 ? entry.partName : null, target } });
    return { code: rule.name, what: rule.kind, places: rule.targets.map(place),
        confirmation: rule.kind === 'submitConfirmed' ? { kind: 'text', tag: '', partName: null, target: rule.confirmation } : null };
}

/** The Home keeps a page as it is while a test on it runs. */
function isTestRunning(result: PageEditorOperationResult): boolean {
    return result.kind === 'changed' && readRecord(result.failure?.details).reason === DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1;
}

export function operationWords(result: Exclude<PageEditorOperationResult, { kind: 'ok' }>): string {
    switch (result.kind) {
        case 'approvalNeeded': return t('pageEditor.waitsForApproval');
        case 'changed': return t(isTestRunning(result) ? 'experimentVisitors.start.problems.test_running' : 'pageEditor.changedMeanwhile');
        case 'refused': return t(result.failure?.errorCode === 'deployment_access_denied' ? 'pageEditor.refused' : 'pageEditor.unavailable');
        case 'unavailable': return t('pageEditor.unavailable');
    }
}

export function isAddressUnchecked(result: PageEditorOperationResult): boolean {
    return result.kind === 'refused' && result.reason === 'addressNotChecked';
}

/** Nothing goes out to an address nobody checked: leads to where it is checked, or says what is needed when that check can never pass. */
export function AddressUnchecked({ testID, address, onCheck }: Readonly<{ testID: string; address: string; onCheck: () => void }>) {
    const site = new URL(address);
    if (site.protocol !== 'https:' || isLocalishHostname(site.hostname)) return <NotPublished testID={testID} words={t('pageEditor.addressNotPublic', { address: site.origin })} />;
    return <NotPublished testID={testID} words={t('pageEditor.addressUnchecked', { address: site.host })} action={{ testID: `${testID}.check`, title: t('pageEditor.checkAddress'), onPress: onCheck }} />;
}

/** Why it isn't out yet, beside the button that was pressed, with the one step that helps. */
export function NotPublished({ testID, words, action }: Readonly<{ testID: string; words: string; action?: Readonly<{ testID: string; title: string; onPress: () => void }> }>) {
    return (
        <View testID={testID} accessibilityLiveRegion="polite" style={styles.notPublished}>
            <Text variant="body" style={styles.title}>{words}</Text>
            {action ? <RoundButton testID={action.testID} size="small" display="secondary" title={action.title} onPress={action.onPress} /> : null}
        </View>
    );
}

export function presentPageEditorOperationFailure(result: Exclude<PageEditorOperationResult, { kind: 'ok' }>): string | null {
    const fallbackMessage = operationWords(result);
    if ((result.kind === 'refused' || result.kind === 'changed') && result.failure
        && result.failure.errorCode !== 'deployment_access_denied' && !isTestRunning(result)) {
        alertActionExecutionFailure(result.failure, { title: t('pageEditor.notDone'), fallbackMessage, closedCodesOnly: true });
        return null;
    }
    return fallbackMessage;
}

function tryWords(what: What): string {
    return t(what === 'press' ? 'pageEditor.tryPress' : what === 'submitConfirmed' ? 'pageEditor.trySend' : what === 'visible' ? 'pageEditor.trySee' : 'pageEditor.tryOpen');
}

/** The page waits for one press; the cross lets it go. */
function PressNow({ testID, words, onStop }: Readonly<{ testID: string; words: string; onStop: () => void }>) {
    const { theme } = useUnistyles();
    return (
        <View style={styles.now}>
            <Icon name="cursor" size={16} color={theme.colors.text.secondary} />
            <Text variant="body" style={[styles.title, styles.words]}>{words}</Text>
            <IconButton testID={testID} variant="plain" size={24} iconName="x" iconSize={14} accessibilityLabel={t('common.cancel')} onPress={onStop} />
        </View>
    );
}

function PlaceRow({ words, where, onRemove }: Readonly<{ words: string; where?: string; onRemove?: () => void }>) {
    const { theme } = useUnistyles();
    return (
        <View style={styles.place}>
            <View style={styles.placeMark}><Icon name="check" size={14} color={theme.colors.state.success.foreground} /></View>
            <View style={styles.words}>
                <Text variant="body" style={styles.title} numberOfLines={2}>{words}</Text>
                {where ? <Text variant="meta" style={styles.quiet} numberOfLines={1}>{where}</Text> : null}
            </View>
            {onRemove ? <IconButton variant="plain" size={24} iconName="x" iconSize={14} accessibilityLabel={t('pageEditor.leavePlaceOut')} onPress={onRemove} /> : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    fill: { flex: 1 },
    // A phone's line is as high as what it says.
    fits: { flexGrow: 0, flexShrink: 1 },
    title: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    mean: { marginBottom: theme.space.s8 },
    unchecked: { marginTop: theme.space.s10 },
    notPublished: { alignItems: 'flex-start', gap: theme.space.s8, flexShrink: 1 },
    refused: { color: theme.colors.state.danger.textForeground },
    next: { height: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.space.s8 },
    looking: { paddingTop: theme.space.s8 },
    versions: { alignItems: 'center', paddingTop: theme.space.s10 },
    choices: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6 },
    choice: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: theme.space.s6, borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.default },
    choiceWide: { height: 34, flexGrow: 1, flexBasis: '40%' },
    choicePhone: { height: 40, minWidth: 76, flexGrow: 1, flexShrink: 1 },
    choiceHover: { backgroundColor: theme.colors.surface.inset },
    choiceOn: { borderColor: theme.colors.text.primary, boxShadow: `inset 0 0 0 0.75px ${theme.colors.text.primary}` },
    choiceOff: { opacity: 0.42 },
    words: { flex: 1, minWidth: 0 },
    code: { ...Typography.mono(), marginBottom: theme.space.s8, color: theme.colors.text.secondary },
    try: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s14, minHeight: 76, paddingHorizontal: theme.space.s14, paddingVertical: theme.space.s10, borderRadius: theme.borderRadius.xl, backgroundColor: theme.colors.surface.inset },
    number: { ...Typography.default('semiBold'), minWidth: 26, textAlign: 'center', fontSize: 34, lineHeight: 40, letterSpacing: -1, fontVariant: ['tabular-nums'], color: theme.colors.text.tertiary },
    done: { color: theme.colors.state.success.foreground },
    start: { flexDirection: 'row' },
    now: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingLeft: theme.space.s10, paddingRight: theme.space.s6, paddingVertical: theme.space.s8, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    place: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, paddingVertical: theme.space.s4 },
    placeMark: { height: 20, justifyContent: 'center' },
    foot: { gap: theme.space.s12, paddingHorizontal: theme.space.s16, paddingTop: theme.space.s12, paddingBottom: theme.space.s14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    footPhone: { paddingHorizontal: theme.space.s14, paddingTop: theme.space.s10 },
    note: { flexDirection: 'row', gap: theme.space.s8 },
    noteIcon: { height: 20, justifyContent: 'center' },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space.s8 },
    half: { flex: 1 },
}));
