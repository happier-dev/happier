import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { BrowserStreamedTarget } from '@/components/browser/adapters/BrowserStreamedTarget';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { WorkflowStartRefusal } from '@/components/workflows/run/WorkflowStartRefusal';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { fadeThemeColor } from '@/theme/parseThemeColor';
import { t } from '@/text';

import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '../workflowEditorDraftStore';
import { appendRecordedSteps, readRecordingOffer, type RecordedStep, type RecordingObstacle, type RecordingOffer } from './recordFromHere';
import { useStepRecording, type StepRecording } from './useStepRecording';

const RAIL_WIDTH = 352;
/** A step's three lines (lab `.q-card.tall .un`). Held from the start, so the picture the person aims at never moves. */
const PANEL_HEIGHT = 159;
const PILL_ALPHA = 0.72;
type Ready = Extract<RecordingOffer, { kind: 'ready' }>;

function obstacleWords(obstacle: RecordingObstacle | 'noProject'): string {
    switch (obstacle) {
        case 'cleanup': return t('recordFromHere.obstacle.cleanup');
        case 'answers': return t('recordFromHere.obstacle.answers');
        case 'nested': return t('recordFromHere.obstacle.nested');
        case 'ownBrowser': return t('recordFromHere.obstacle.ownBrowser');
        case 'noProject': return t('recordFromHere.obstacle.noProject');
    }
}

function RecordGlyph() {
    const { theme } = useUnistyles();
    return <View style={styles.glyph}><StatusDot color={theme.colors.text.primary} size={5} /></View>;
}

/** What the open step's page needs to offer it. */
export type WorkflowRecordFromHereStart = Readonly<{ hasProject: boolean; onRecord: (blockId: string) => void }>;
type RecordFromHereOffer = RecordingObstacle | 'noProject' | 'ready' | null;

/** `null` where the step has no such action: only a test's step that has a page does. */
export function useRecordFromHereOffer(draftStore: WorkflowEditorDraftStore, blockId: string, start: WorkflowRecordFromHereStart | undefined): RecordFromHereOffer {
    return useWorkflowEditorSelector(draftStore, (draft): RecordFromHereOffer => {
        const read = start === undefined ? null : readRecordingOffer(draft, blockId);
        return read === null ? null : read.kind === 'blocked' ? read.obstacle : start?.hasProject ? 'ready' : 'noProject';
    });
}

/** Beside the step's More, or alone in a phone's bar (lab `steps`). */
export function WorkflowRecordFromHereButton(props: Readonly<{
    offer: Exclude<RecordFromHereOffer, null>; size: 'small' | 'normal'; onPress: () => void; testID: string;
}>) {
    const { offer } = props;
    return <RoundButton testID={props.testID} size={props.size} display="secondary" title={t('recordFromHere.action')} leading={<RecordGlyph />}
        disabled={offer !== 'ready'} {...(offer === 'ready' ? {} : { disabledReason: obstacleWords(offer) })} onPress={props.onPress} />;
}

/**
 * The page is live and what the person does becomes steps (lab `record`). The test's own steps stay as they are until the new
 * ones are kept, and keeping them changes only the open draft: saving is still the editor's.
 */
export function WorkflowRecordFromHere(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    blockId: string;
    project: WorkflowProjectTargetV1;
    lifetime: ServerAccountScopeLifetime;
    compact: boolean;
    topInsetPx: number;
    onChange: (next: WorkflowEditorDraft, label?: string) => void;
    /** Cancelled: back to the step it started from. */
    onCancel: () => void;
    /** The new steps are in the draft. */
    onKept: () => void;
    /** The device's own Back leaves as Cancel does. */
    leaveRef: React.RefObject<(() => void) | null>;
    testID: string;
}>) {
    // The steps that run first are the ones of the press; the draft may go on changing meanwhile.
    const [start] = React.useState(() => {
        const draft = props.draftStore.get();
        const offer = readRecordingOffer(draft, props.blockId);
        return offer?.kind === 'ready' ? { draft, offer } : null;
    });
    const { onCancel } = props;
    React.useEffect(() => { if (start === null) onCancel(); }, [onCancel, start]);
    return start === null ? null : <Recording {...props} draft={start.draft} offer={start.offer} />;
}

function Recording(props: React.ComponentProps<typeof WorkflowRecordFromHere> & Readonly<{ draft: WorkflowEditorDraft; offer: Ready }>) {
    const { compact, draft, offer, testID } = props;
    const { theme } = useUnistyles();
    const statusBarInset = useChromeSafeAreaInsets().top;
    const recording = useStepRecording({ draft, blocks: offer.blocks, project: props.project, lifetime: props.lifetime, onLeft: props.onCancel });
    const { recorded } = recording;
    // A finger's control bar stands over the picture's foot, where the label is drawn: there the label stands in the header.
    const labelInHeader = useHappierTouchPrimaryPointer(Platform.OS);
    const [gone, setGone] = React.useState(false);
    const [keeping, setKeeping] = React.useState(false);
    const { leaveRef } = props;
    React.useEffect(() => {
        leaveRef.current = recording.leave;
        return () => { leaveRef.current = null; };
    });
    const keep = useEventCallback(async () => {
        if (!recording.recorder || keeping) return;
        setKeeping(true);
        const steps = await recording.recorder.finish();
        setKeeping(false);
        if (steps === null) return;
        const next = appendRecordedSteps(props.draftStore.get(), offer.place, steps, recording.runtime?.input?.viewport);
        if (next === null) { setGone(true); return; }
        props.onChange(next, t('recordFromHere.history'));
        props.onKept();
    });
    const name = draft.name.trim() || t('workflows.page.untitled');
    // It stays pressable while the steps before it stop: a computer that doesn't answer holds nobody here.
    const cancel = <RoundButton testID={`${testID}-cancel`} size={compact ? 'normal' : 'small'} display="secondary" title={t('common.cancel')}
        onPress={recording.leave} />;
    // A step that is still being typed counts: Keep writes it down first.
    const keepSteps = <RoundButton testID={`${testID}-keep`} size={compact ? 'normal' : 'small'} title={t('recordFromHere.keep')} loading={keeping}
        disabled={recording.phase !== 'live' || !recorded.steps.length && !recorded.typing} onPress={() => { void keep(); }} />;
    const last = recorded.steps.at(-1) ?? null;
    const stage = <View testID={`${testID}-stage`} style={[styles.stage, compact ? styles.stageCompact : null]}>
        <Stage recording={recording} draft={draft} labelled={!labelInHeader} testID={testID} />
    </View>;
    const rail = <View style={compact ? null : styles.rail}><Rail blocks={offer.blocks} steps={recorded.steps} live={recording.phase === 'live'} testID={testID} /></View>;
    const panel = <View style={styles.panel}>
        {gone ? <SurfaceStateCard testID={`${testID}-gone`} size="line" kind="error" accessibilitySemantics="alert"
            title={t('recordFromHere.gone')} reason={t('recordFromHere.goneReason')} /> : null}
        {recorded.missed ? <SurfaceStateCard testID={`${testID}-missed`} size="line" kind="warning" accessibilitySemantics="status" title={t('recordFromHere.missed')} /> : null}
        {last ? <LastStep step={last} recording={recording} testID={testID} /> : null}
    </View>;
    return <View testID={testID} accessibilityViewIsModal style={[styles.layer, { top: props.topInsetPx }, compact ? { paddingTop: statusBarInset } : null]}>
        <View style={[styles.header, compact ? styles.headerCompact : null]}>
            <View style={styles.title}>
                <Text variant="heading" emphasis="semiBold" numberOfLines={1} style={styles.ink}>{name}</Text>
                <View style={styles.facts}>
                    <Text variant="meta" style={styles.quiet}>{t('recordFromHere.notSaved')}</Text>
                    {labelInHeader && recording.phase === 'live' && recording.pageFound ? <RecordingLabel color={theme.colors.text.secondary} testID={testID} /> : null}
                </View>
            </View>
            {compact ? null : <>{cancel}{keepSteps}</>}
        </View>
        {compact ? <ScrollView style={styles.fill} keyboardShouldPersistTaps="handled">
            <View style={styles.pageCompact}>{stage}{panel}{rail}</View>
        </ScrollView> : <View style={styles.page}>
            <SurfaceCard padding="none" fill style={styles.card}><View style={styles.columns}>
                <View style={styles.main}>{stage}<ScrollView style={styles.panelScroll} keyboardShouldPersistTaps="handled">{panel}</ScrollView></View>
                <ScrollView style={[styles.railFrame, { borderLeftColor: theme.colors.border.default }]}>{rail}</ScrollView>
            </View></SurfaceCard>
        </View>}
        {compact ? <PagePinnedBar testID={`${testID}-bar`} style={styles.bar}>{keepSteps}{cancel}</PagePinnedBar> : null}
    </View>;
}

function RecordingLabel(props: Readonly<{ color: string; testID: string }>) {
    const { theme } = useUnistyles();
    return <View testID={`${props.testID}-recording`} style={styles.recording}>
        <StatusDot color={theme.colors.state.danger.foreground} size={7} />
        <Text variant="meta" style={{ color: props.color }}>{t('recordFromHere.recording')}</Text>
    </View>;
}

function Stage(props: Readonly<{ recording: StepRecording; draft: WorkflowEditorDraft; labelled: boolean; testID: string }>) {
    const { theme } = useUnistyles();
    const { draft, recording, testID } = props;
    const step = recording.atStep === null ? null : findWorkflowBlock(draft, recording.atStep);
    const label = step ? workflowBlockReferenceLabel(step) : null;
    if (recording.phase === 'starting') {
        const waits = recording.trials.of('prefix')?.waits;
        return <SurfaceStateCard testID={`${testID}-starting`} kind="loading" title={recording.leaving ? t('workflows.run.stopping') : waits?.label ?? t('recordFromHere.starting')} reason={label ?? undefined} />;
    }
    if (recording.phase === 'stopped') {
        const { problem } = recording.trials;
        const reason = recording.trials.of('prefix')?.reason ?? undefined;
        return <View style={styles.stopped}>
            <SurfaceStateCard testID={`${testID}-stopped`} kind="error" accessibilitySemantics="alert"
                title={label ? t('recordFromHere.stoppedAt', { step: label }) : t('recordFromHere.notStarted')} reason={reason}
                action={{ label: t('common.retry'), onPress: recording.restart, testID: `${testID}-again` }} />
            <WorkflowStartRefusal refusal={problem} testID={`${testID}-problem`} />
        </View>;
    }
    const { runtime } = recording;
    if (!recording.pageFound && !runtime?.unavailableReason && !runtime?.discoveryFailure) {
        return <SurfaceStateCard testID={`${testID}-opening`} kind="loading" title={t('recordFromHere.opening')} />;
    }
    return <>
        <BrowserStreamedTarget testID={`${testID}-page`} runtime={runtime} agentName="" agentless onPagePress={recording.onPagePress} />
        {props.labelled && recording.pageFound ? <View pointerEvents="none" style={styles.pill}>
            <RecordingLabel color={theme.colors.overlay.mediaPaper} testID={testID} />
        </View> : null}
    </>;
}

/** The newest step under the picture: its name, what it does, and what could be checked now. */
function LastStep(props: Readonly<{ step: RecordedStep; recording: StepRecording; testID: string }>) {
    const { recording, step, testID } = props;
    const { offers } = recording.recorded;
    return <>
        <Line label={t('recordFromHere.step')}>
            <FieldTextInput testID={`${testID}-name`} value={step.title} accessibilityLabel={t('recordFromHere.step')} onChangeText={title => recording.recorder?.rename(step.id, title)} />
        </Line>
        <Line label={t('recordFromHere.does')}><Text testID={`${testID}-does`} variant="body" style={styles.ink}>{step.does}</Text></Line>
        {step.checks.length || offers.length ? <Line label={t('recordFromHere.checks')}>
            <View style={styles.checks}>
                {step.checks.map(check => <View key={check.title} style={styles.checked}>
                    <Icon name="check" size={ICON_SIZE.xs} color={styles.quiet.color} /><Text variant="body" style={styles.ink}>{check.title}</Text>
                </View>)}
                {offers.map((offer, index) => <RoundButton key={offer.title} testID={`${testID}-check-${index}`} size="small" display="secondary" title={offer.title}
                    leading={<Icon name="plus" size={ICON_SIZE.xs} />} onPress={() => recording.recorder?.addCheck(offer)} />)}
            </View>
        </Line> : null}
    </>;
}

function Line(props: Readonly<{ label: string; children: React.ReactNode }>) {
    return <View style={styles.line}><Text variant="meta" style={styles.lineLabel}>{props.label}</Text><View style={styles.lineBody}>{props.children}</View></View>;
}

/** The test's own steps first, then the new ones under their own heading. */
function Rail(props: Readonly<{ blocks: Ready['blocks']; steps: readonly RecordedStep[]; live: boolean; testID: string }>) {
    const setup = props.blocks.filter(block => block.kind === 'group' && block.purpose === 'setup');
    const own = props.blocks.filter(block => !setup.includes(block)).flatMap(block => block.kind === 'group' ? block.body : [block]);
    const number = (value: number) => <Text variant="meta" style={styles.quiet}>{value}</Text>;
    return <>
        <ItemGroup testID={`${props.testID}-own`}>
            {setup.map(block => <Item key={block.id} title={t('recordFromHere.start')} subtitle={workflowBlockReferenceLabel(block)}
                icon={<Icon name="play" size={ICON_SIZE.xs} color={styles.quiet.color} />} />)}
            {own.map((block, index) => <Item key={block.id} title={workflowBlockReferenceLabel(block)} icon={number(index + 1)} />)}
        </ItemGroup>
        <ItemGroup testID={`${props.testID}-new`} title={t('recordFromHere.fresh')}>
            {props.steps.map((step, index) => <Item key={step.id} testID={`${props.testID}-step-${step.id}`} title={step.title} icon={number(own.length + index + 1)}
                subtitle={step.checks.map(({ title }) => title).join(' \u00b7 ') || undefined} />)}
            {props.live ? <Item testID={`${props.testID}-hint`} title={t('recordFromHere.hint')} titleStyle={styles.quiet} icon={<RecordGlyph />} /> : null}
        </ItemGroup>
    </>;
}

const styles = StyleSheet.create(theme => ({
    layer: { position: 'absolute', right: 0, bottom: 0, left: 0, zIndex: 10, backgroundColor: theme.colors.surface.base },
    fill: { flex: 1, minHeight: 0 },
    glyph: { width: 12, height: 12, borderRadius: 6, borderWidth: 1.5, borderColor: theme.colors.text.primary, alignItems: 'center', justifyContent: 'center' },
    header: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s24, paddingVertical: theme.space.s16 },
    headerCompact: { paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s12 },
    title: { flex: 1, minWidth: 0 },
    facts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12 },
    ink: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    page: { flex: 1, minHeight: 0, paddingHorizontal: theme.space.s24, paddingBottom: theme.space.s24 },
    pageCompact: { paddingBottom: theme.space.s24 },
    card: { flex: 1, minHeight: 0, overflow: 'hidden' },
    // The card takes the page's height, never its content's: a long rail or panel scrolls inside itself.
    columns: { ...StyleSheet.absoluteFill, flexDirection: 'row' },
    main: { flex: 1, minWidth: 0 },
    stage: { flex: 1, minHeight: 240, justifyContent: 'center' },
    // The picture and what stands under it fit a phone together, the way the lab's card does.
    stageCompact: { flex: undefined, aspectRatio: 16 / 10, minHeight: 0 },
    stopped: { gap: theme.space.s12, padding: theme.space.s16 },
    pill: { position: 'absolute', right: theme.space.s12, bottom: theme.space.s10,
        paddingHorizontal: 9, paddingVertical: 3, borderRadius: 8, backgroundColor: fadeThemeColor(theme.colors.overlay.stageImmersive, PILL_ALPHA) },
    recording: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    panelScroll: { flexGrow: 0, flexShrink: 1, flexBasis: PANEL_HEIGHT, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    panel: { gap: theme.space.s12, padding: theme.space.s16 },
    line: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12 },
    lineLabel: { width: 72, paddingTop: theme.space.s6, color: theme.colors.text.secondary },
    lineBody: { flex: 1, minWidth: 0, minHeight: 30, justifyContent: 'center' },
    checks: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
    checked: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    railFrame: { width: RAIL_WIDTH, flexGrow: 0, flexShrink: 0, borderLeftWidth: StyleSheet.hairlineWidth },
    rail: { paddingVertical: theme.space.s8 },
    bar: { gap: theme.space.s8 },
}));
