import * as React from 'react';
import type { ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { View } from 'react-native';
import type { WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { HappierPressable, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useWorkRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { useReturnedRunName } from '@/components/results/returnedRunName';
import { useConversationName } from '@/components/sessions/presentation/useConversationName';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useActiveServerAccountScope, useStorage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { ResultPicture, type ResultPictureEntry, type ResultPictureSize } from './ResultPicture';
import { describeResultChecks } from './ResultChecks';
import { presentReturnedResult } from './returnedResult';

export type WhatCameBackItem = Readonly<{
    key: string;
    testID: string;
    reference: WorkerDeliverableReferenceV1;
    /** When it came back, and to which conversation where several can be meant: they tell results of one name apart. */
    cameBack?: Readonly<{ at: number; by?: ArtifactReturnedV1['by']; to?: Readonly<{ serverId: string; sessionId: string | null }> }>;
    /** Opens it where it lives. False or a failure: it could not be opened. Absent: this place can't open anything. */
    onOpen?: () => Promise<boolean> | boolean;
}>;

const MARK_SIZE = 18;

/** `sheet`: the results of one answer, on one sheet (a conversation). `cards`: things that came back by themselves (an Overview). */
export type WhatCameBackLayout = 'sheet' | 'cards';

/**
 * What came back, small: each returned thing with its small picture, what it is and the press that opens it (lab
 * agents-at-work, stories 2 and 6). It draws only what the report says and has no empty places. A
 * lead's conversation uses it first; every other place that shows a result small uses this same part.
 */
export const WhatCameBack = React.memo(function WhatCameBack(props: Readonly<{
    items: readonly WhatCameBackItem[];
    /** The Home these results are kept at. Without one they have no pictures. */
    serverId: string | null | undefined;
    layout?: WhatCameBackLayout;
    /** The narrow pane beside a conversation takes the phone's smaller picture. */
    pictures?: ResultPictureSize;
    /** One quiet line under the sheet that is about these results together. */
    footer?: React.ReactNode;
    testID?: string;
}>) {
    const layout = props.layout ?? 'sheet';
    // What can be opened comes first; what was checked stands below it.
    const checks = props.items.filter(item => item.reference.kind === 'check_outcome');
    const results = props.items.filter(item => item.reference.kind !== 'check_outcome');
    const row = (item: WhatCameBackItem, index: number) => {
        const shared = { item, serverId: props.serverId, layout, pictures: props.pictures, divided: layout === 'sheet' && index > 0 };
        return item.cameBack ? <DatedResultRow key={item.key} {...shared} cameBack={item.cameBack} /> : <ReturnedResultRow key={item.key} {...shared} />;
    };
    if (layout === 'cards' && checks.length === 0) {
        return <View testID={props.testID} style={styles.cards}>{results.map((item, index) => <ResultSheet key={item.key}>{row(item, index)}</ResultSheet>)}</View>;
    }
    const sheet = <ResultSheet testID={props.testID} spaced>
        {results.map(row)}
        {checks.length ? <View style={[styles.checks, results.length ? styles.divided : null]}>
            {checks.map(item => <CheckLine key={item.key} item={item} />)}
        </View> : null}
    </ResultSheet>;
    return props.footer ? <View style={styles.withFooter}>{sheet}{props.footer}</View> : sheet;
});

/** What was checked: a quiet line; one that failed says so in the tone of a failure. */
function CheckLine({ item }: Readonly<{ item: WhatCameBackItem }>) {
    const { theme } = useUnistyles();
    const { icon, title, fact } = presentReturnedResult(item.reference);
    const failed = item.reference.kind === 'check_outcome' && item.reference.outcome === 'failed';
    const color = failed ? theme.colors.state.danger.textForeground : theme.colors.text.secondary;
    return <View testID={item.testID} style={styles.check}>
        <View style={styles.mark}><Icon name={icon} size={15} color={color} /></View>
        <Text variant="body" style={[styles.words, styles.fact]}>
            {title}{fact ? <Text variant="body" emphasis={failed ? 'medium' : undefined} style={{ color }}>{` · ${fact}`}</Text> : null}
        </Text>
    </View>;
}

type ReturnedRowProps = Readonly<{ item: WhatCameBackItem; serverId: string | null | undefined; divided: boolean; layout: WhatCameBackLayout; pictures?: ResultPictureSize }>;

function DatedResultRow({ cameBack, ...row }: ReturnedRowProps & Readonly<{ cameBack: NonNullable<WhatCameBackItem['cameBack']> }>) {
    const conversation = useConversationName(cameBack.to?.serverId ?? '', cameBack.to?.sessionId);
    const run = useReturnedRunName(cameBack.by ? { by: cameBack.by } : null);
    const age = useWorkRelativeTime(cameBack.at);
    return <ReturnedResultRow {...row} origin={joinHappierFacts(run ?? conversation, age)} />;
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
    const [unavailable, setUnavailable] = React.useState(false);
    const { reference, onOpen } = item;
    const { icon, title, fact, open, problem, kept } = presentReturnedResult(reference);
    const press = onOpen && open ? async () => {
        setUnavailable(false);
        const opened = await Promise.resolve().then(onOpen).catch(() => false);
        if (!opened) setUnavailable(true);
    } : undefined;
    const artifactId = kept?.artifactId;
    const version = kept?.bodyVersion;
    const entry = React.useMemo(() => artifactId && serverId ? { serverId, artifactId, bodyVersion: version } : null, [artifactId, serverId, version]);
    // In a conversation the line says who can see it, once that is known: what it is shows in its picture.
    const audience = useReturnedResultAudience(layout === 'sheet' ? entry : null);
    // Things that came back on their own are first versions, until a newer one came back.
    const versionInLine = layout === 'cards' && version !== undefined && version > 1 ? t('artifacts.browser.history.version', { n: version }) : null;
    // What its maker checked says more than what kind of thing it is.
    const checked = unavailable || problem ? null : describeResultChecks('checks' in reference ? reference.checks : undefined);
    return <ResultRow testID={item.testID} icon={icon} entry={entry} plain={!kept && reference.kind !== 'workspace_file'} pictures={pictures} title={title} divided={divided} problem={Boolean(problem)}
        version={layout === 'sheet' ? version : undefined}
        checked={checked}
        fact={unavailable ? t('common.unavailable') : problem ?? joinHappierFacts(versionInLine, checked ? null : audience ?? fact, origin)} open={press && open ? { label: open, onPress: press } : undefined} />;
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
    livePage?: React.ComponentProps<typeof ResultPicture>['livePage'];
    /** It has no sheet of its own (a link, a live page): its mark stands alone. */
    plain?: boolean;
    pictures?: ResultPictureSize;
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
    open?: Readonly<{ label: string; onPress: () => void }>;
    /** What can be done when it can't be opened. */
    trailing?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const { testID, title, fact, checked, problem, open } = props;
    const version = props.version === undefined ? null : t('artifacts.browser.history.version', { n: props.version });
    const versionWords = version ? <Text testID={`${testID}:version`} variant="meta" style={[styles.fact, styles.version]}>{version}</Text> : null;
    const content = <>
        <ResultPicture icon={problem ? 'warning-circle' : props.icon} entry={props.entry} livePage={props.livePage}
            size={props.pictures ?? 'regular'} sheet={(!props.plain || Boolean(props.livePage)) && !problem} print={props.print} problem={problem} />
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
    return <HappierPressable testID={testID} accessibilityRole="link"
        accessibilityLabel={[title, ...(checked ?? []).map(({ words }) => words), fact, version, open.label].filter(Boolean).join('. ')} onPress={open.onPress}
        style={({ hovered, pressed }) => [styles.row, rule, pressed ? styles.pressed : hovered ? styles.hovered : null]}>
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
    checks: { gap: theme.space.s6, paddingVertical: theme.space.s10, paddingHorizontal: theme.space.s14 },
    check: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    hovered: { backgroundColor: theme.colors.surface.pressed },
    pressed: { backgroundColor: theme.colors.surface.selected },
    mark: { width: MARK_SIZE, flexShrink: 0, alignItems: 'center' },
    words: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    fact: { color: theme.colors.text.secondary },
    failed: { color: theme.colors.state.danger.textForeground },
    version: { flexShrink: 0, fontVariant: ['tabular-nums'] },
}));
