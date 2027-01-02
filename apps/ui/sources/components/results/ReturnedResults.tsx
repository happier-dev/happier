import * as React from 'react';
import type { ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { View } from 'react-native';
import type { WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { HappierPressable, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useWorkRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { useReturnedRunName } from '@/components/results/returnedRunName';
import { useConversationName } from '@/components/sessions/presentation/useConversationName';
import { useTranscriptRowLayoutMutation } from '@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { ListSelectionMark } from '@/components/ui/selection/SelectionCheckGlyph';
import { Text } from '@/components/ui/text/Text';
import { useActiveServerAccountScope, useStorage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { ResultPicture, type ResultPictureEntry, type ResultPictureSize } from './ResultPicture';
import { describeResultChecks, ResultCheckLine } from './ResultChecks';
import { presentReturnedResult, type ReturnedResultReference, type ReturnedReviewReference, type UnkeptStepFile } from './returnedResult';

export type ReturnedResultsItem = Readonly<{
    key: string;
    testID: string;
    reference: WorkerDeliverableReferenceV1 | ReturnedReviewReference;
    /** Files a Workflow step returned: what is known of one without a kept entry. */
    stepFile?: UnkeptStepFile;
    /** When it came back, and to which conversation where several can be meant: they tell results of one name apart. */
    cameBack?: Readonly<{ at: number; by?: ArtifactReturnedV1['by']; to?: Readonly<{ serverId: string; sessionId: string | null }> }>;
    sourceName?: string;
    /** How its Reviews stand, a line for each. */
    review?: readonly string[];
    /** A refusal may carry the destination's reason. */
    onOpen?: () => Promise<boolean | Readonly<{ reason: string }>> | boolean | Readonly<{ reason: string }>;
}>;

/** `sheet`: the results of one answer, on one sheet (a conversation). `cards`: things that came back by themselves (an Overview). */
export type ReturnedResultsLayout = 'sheet' | 'cards';

/** Opens it, and says why it did not open; null once it did. */
export async function openReturnedResult(onOpen: ReturnedResultsItem['onOpen']): Promise<string | null> {
    const opened = onOpen ? await Promise.resolve().then(onOpen).catch(() => false as const) : false;
    return opened === true ? null : opened === false ? t('common.unavailable') : opened.reason;
}

/** What a conversation shows of many results at first, as Came back does; "Show all" has the rest, never just one more. */
const FOLDED_ROWS = 3;

/**
 * What came back, small: each returned thing with its small picture, what it is and the press that opens it (lab
 * agents-at-work, stories 2 and 6). It draws only what the report says and has no empty places. A
 * lead's conversation uses it first; every other place that shows a result small uses this same part.
 */
export const ReturnedResults = React.memo(function ReturnedResults(props: Readonly<{
    items: readonly ReturnedResultsItem[];
    /** The Home these results are kept at. Without one they have no pictures. */
    serverId: string | null | undefined;
    layout?: ReturnedResultsLayout;
    /** The narrow pane beside a conversation takes the phone's smaller picture. */
    pictures?: ResultPictureSize | false;
    /** One quiet line under the sheet that is about these results together. */
    footer?: React.ReactNode;
    testID?: string;
}>) {
    const layout = props.layout ?? 'sheet';
    const [showsAll, setShowsAll] = React.useState(false);
    const notifyLayoutMutation = useTranscriptRowLayoutMutation();
    const testID = props.testID ?? 'returned-results';
    // What can be opened comes first; what was checked stands below it.
    const checks = props.items.flatMap(({ key, testID, reference }) => reference.kind === 'check_outcome' ? [{ key, testID, check: reference }] : []);
    const results = props.items.flatMap(({ reference, ...item }) => reference.kind === 'check_outcome' ? [] : [{ ...item, reference }]);
    const folded = !showsAll && results.length > FOLDED_ROWS + 1;
    const row = (item: ReturnedItem, index: number) => {
        const shared = { item, serverId: props.serverId, layout, pictures: props.pictures, divided: layout === 'sheet' && index > 0 };
        return item.cameBack ? <DatedResultRow key={item.key} {...shared} cameBack={item.cameBack} /> : <ReturnedResultRow key={item.key} {...shared} />;
    };
    if (layout === 'cards' && checks.length === 0) {
        return <View testID={props.testID} style={styles.cards}>{results.map((item, index) => <ResultSheet key={item.key}>{row(item, index)}</ResultSheet>)}</View>;
    }
    const sheet = <ResultSheet testID={props.testID} spaced>
        {(folded ? foldResults(results) : results).map(row)}
        {folded ? <View style={[styles.all, styles.divided]}>
            <TextLinkButton testID={`${testID}-all`} label={t('sessionCompanion.overview.showAll', { count: results.length })} size="body" onPress={() => {
                notifyLayoutMutation({ reason: 'expand', sourceId: testID });
                setShowsAll(true);
            }} />
        </View> : null}
        {checks.length ? <View style={[styles.checks, results.length ? styles.divided : null]}>
            {checks.map(({ key, testID, check }) => <ResultCheckLine key={key} testID={testID} check={check} />)}
        </View> : null}
    </ResultSheet>;
    return props.footer ? <View style={styles.withFooter}>{sheet}{props.footer}</View> : sheet;
});

/** The first three in their order; one that could not be kept goes before the others, so the fold never hides it alone. */
function foldResults(results: readonly ReturnedItem[]): readonly ReturnedItem[] {
    const problems = results.filter(({ reference, stepFile }) => presentReturnedResult(reference, stepFile).problem !== null);
    const shown = new Set([...new Set([...problems, ...results])].slice(0, FOLDED_ROWS));
    return results.filter(item => shown.has(item));
}

type ReturnedItem = ReturnedResultsItem & Readonly<{ reference: ReturnedResultReference | ReturnedReviewReference }>;
type ReturnedRowProps = Readonly<{ item: ReturnedItem; serverId: string | null | undefined; divided: boolean; layout: ReturnedResultsLayout; pictures?: ResultPictureSize | false }>;

function DatedResultRow({ cameBack, ...row }: ReturnedRowProps & Readonly<{ cameBack: NonNullable<ReturnedResultsItem['cameBack']> }>) {
    const conversation = useConversationName(cameBack.to?.serverId ?? '', cameBack.to?.sessionId);
    const run = useReturnedRunName(cameBack.by ? { by: cameBack.by } : null);
    const age = useWorkRelativeTime(cameBack.at);
    // A narrow line breaks inside the name, never before the age: "now" doesn't stand alone.
    const from = run ?? conversation;
    return <ReturnedResultRow {...row} origin={from && age ? `${from}\u00a0·\u00a0${age}` : joinHappierFacts(from, age)} />;
}

/** Who can see a kept result, as its Home says it on the row this device holds; null while that isn't known. */
function useReturnedResultAudience(entry: ResultPictureEntry | null): string | null {
    const activeScope = useActiveServerAccountScope(entry?.serverId);
    const artifactId = activeScope && entry ? entry.artifactId : null;
    const scope = React.useMemo(() => ({ artifacts: artifactId ? [artifactId] : [] }), [artifactId]);
    const shared = useStorage(state => artifactId ? state.artifacts[artifactId]?.sharedWithOthers : undefined, scope);
    return shared === undefined ? null : t(shared ? 'memoryContext.memory.accessShared' : 'memoryContext.memory.accessPrivate');
}

function ReturnedResultRow({ item, serverId, divided, layout, pictures, origin }: ReturnedRowProps & Readonly<{ origin?: string | null }>) {
    const [unavailable, setUnavailable] = React.useState<string | null>(null);
    const { reference, onOpen } = item;
    const { icon, title, fact, open, problem, kept } = presentReturnedResult(reference, item.stepFile, item.sourceName);
    const press = onOpen && open ? async () => {
        setUnavailable(null);
        setUnavailable(await openReturnedResult(onOpen));
    } : undefined;
    const artifactId = kept?.artifactId;
    const version = kept?.bodyVersion;
    const entry = React.useMemo(() => artifactId && serverId ? { serverId, artifactId, bodyVersion: version } : null, [artifactId, serverId, version]);
    // In a conversation the line says who can see it, once that is known: what it is shows in its picture.
    const audience = useReturnedResultAudience(layout === 'sheet' ? entry : null);
    // Things that came back on their own are first versions, until a newer one came back.
    const versionInLine = layout === 'cards' && version !== undefined && version > 1 ? t('artifacts.browser.history.version', { n: version }) : null;
    // What its maker checked says more than what kind of thing it is.
    const checked = unavailable || problem || reference.kind === 'source_item' ? null : describeResultChecks('checks' in reference ? reference.checks : undefined);
    return <ResultRow testID={item.testID} icon={icon} entry={entry} plain={!kept && reference.kind !== 'workspace_file' && reference.kind !== 'review'} pictures={pictures} title={title} divided={divided} problem={Boolean(problem)}
        version={layout === 'sheet' ? version : undefined}
        checked={checked}
        fact={unavailable ?? problem ?? joinHappierFacts(versionInLine, checked ? null : audience ?? fact, origin)}
        below={item.review?.length ? <View testID={`${item.testID}:review`}>
            {item.review.map(line => <Text key={line} variant="body" numberOfLines={2} style={styles.fact}>{line}</Text>)}
        </View> : undefined}
        open={press && open ? { label: [...item.review ?? [], open].filter(Boolean).join('. '), onPress: press } : undefined} />;
}

/** The bordered sheet rows of results stand on. */
export function ResultSheet(props: React.PropsWithChildren<Readonly<{
    testID?: string;
    /** It follows words of the same message. */
    spaced?: boolean;
}>>) {
    return <View testID={props.testID} style={[styles.sheet, props.spaced ? styles.spaced : null]}>{props.children}</View>;
}

/** One thing somebody made, small: its picture, its name, one fact, its version, and the way to it. */
export function ResultRow(props: Readonly<{
    testID: string;
    icon: IconName;
    /** The kept entry and version its small picture shows. */
    entry?: ResultPictureEntry | null;
    /** The Home gives this reader none of that entry. Said once its picture was asked for. */
    onWithheld?: () => void;
    livePage?: React.ComponentProps<typeof ResultPicture>['livePage'];
    /** It has no sheet of its own (a link, a live page): its mark stands alone. */
    plain?: boolean;
    pictures?: ResultPictureSize | false;
    /** While several are chosen, whether this one is: the mark stands on the corner of the picture. */
    chosen?: boolean;
    /** What choosing it among others adds to its press. */
    press?: Pick<React.ComponentProps<typeof HappierPressable>, 'controlRef' | 'onLongPress' | 'onKeyDown' | 'onFocusChange'>;
    /** Its picture lies there as a print: a snapshot under the page it was taken of. */
    print?: boolean;
    title: string;
    fact?: string | null;
    /** What was checked on it leads its line, which then stays one line. */
    checked?: ReturnType<typeof describeResultChecks>;
    version?: number;
    /** One more line, drawn by the place that shows it. */
    below?: React.ReactNode;
    /** The fact says what stands in the way: the mark warns. */
    problem?: boolean;
    divided?: boolean;
    open?: Readonly<{ label: string; onPress: (event?: unknown) => void }>;
    /** What can be done when it can't be opened. */
    trailing?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const { testID, title, fact, checked, problem, open, chosen } = props;
    const version = props.version === undefined ? null : t('artifacts.browser.history.version', { n: props.version });
    const versionWords = version ? <Text testID={`${testID}:version`} variant="meta" style={[styles.fact, styles.version]}>{version}</Text> : null;
    const content = <>
        {props.pictures === false ? null : <View style={styles.picture}><ResultPicture icon={problem ? 'warning-circle' : props.icon} entry={props.entry} onWithheld={props.onWithheld} livePage={props.livePage}
            size={props.pictures ?? 'regular'} sheet={(!props.plain || Boolean(props.livePage)) && !problem} print={props.print} problem={problem} />
            {chosen === undefined ? null : <View pointerEvents="none" style={styles.mark}><ListSelectionMark selected={chosen} /></View>}</View>}
        <View style={styles.words}>
            <Text variant="label" emphasis="semiBold" style={styles.title}>{title}</Text>
            {checked ? <Text testID={`${testID}:checks`} variant="body" numberOfLines={1} style={styles.fact}>
                {checked.map(({ words, failed }, index) => <React.Fragment key={index}>
                    {index > 0 ? ' · ' : null}{failed ? <Text variant="body" style={styles.failed}>{words}</Text> : words}
                </React.Fragment>)}{fact ? ` · ${fact}` : null}
            </Text> : fact ? <Text testID={problem ? `${testID}:problem` : `${testID}:fact`} variant="body" style={styles.fact}>{fact}</Text> : null}
            {phone ? versionWords : null}
            {props.below}
        </View>
        {phone ? null : versionWords}
        {open ? <Icon name="caret-right" size={15} color={theme.colors.text.primary} /> : props.trailing}
    </>;
    const rule = props.divided ? styles.divided : null;
    if (!open) return <View testID={testID} style={[styles.row, rule]}>{content}</View>;
    return <HappierPressable testID={testID} accessibilityRole={chosen === undefined ? 'link' : 'checkbox'} checked={chosen} {...props.press}
        accessibilityLabel={[title, ...(checked ?? []).map(({ words }) => words), fact, version, open.label].filter(Boolean).join('. ')} onPress={open.onPress}
        style={({ hovered, pressed }) => [styles.row, rule, pressed || chosen ? styles.pressed : hovered ? styles.hovered : null]}>
        {content}
    </HappierPressable>;
}

const styles = StyleSheet.create((theme) => ({
    sheet: {
        alignSelf: 'stretch',
        overflow: 'hidden',
        borderRadius: theme.borderRadius.lg,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.edge.cardFill,
    },
    spaced: { marginTop: theme.space.s12 },
    cards: { gap: theme.space.s8 },
    withFooter: { gap: theme.space.s8 },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s14,
        paddingVertical: theme.space.s12,
        paddingHorizontal: theme.space.s14,
    },
    all: { alignItems: 'flex-start', paddingVertical: theme.space.s10, paddingHorizontal: theme.space.s14 },
    checks: { paddingVertical: theme.space.s4, paddingHorizontal: theme.space.s14 },
    divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    hovered: { backgroundColor: theme.colors.surface.pressed },
    pressed: { backgroundColor: theme.colors.surface.selected },
    picture: { flexShrink: 0 },
    // Its own ground keeps the empty circle visible on every picture.
    mark: { position: 'absolute', top: theme.space.s4, right: theme.space.s4, padding: 1, borderRadius: 999, backgroundColor: theme.colors.surface.base },
    words: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    fact: { color: theme.colors.text.secondary },
    failed: { color: theme.colors.state.danger.textForeground },
    version: { flexShrink: 0, fontVariant: ['tabular-nums'] },
}));
