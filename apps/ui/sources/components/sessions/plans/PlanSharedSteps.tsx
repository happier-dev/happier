import * as React from 'react';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { AccountAvatar } from '@/components/account/AccountAvatar';
import { RoleEnginePicker } from '@/components/roles/engine/RoleEngineField';
import { useSessionMachineTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Text } from '@/components/ui/text/Text';
import { EntityFlatReorderList, EntityFlatReorderRow } from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';
import { Typography } from '@/constants/Typography';
import { getAvatarUrl } from '@/sync/domains/profiles/profile';
import { useProfile } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useHoverCapablePrimaryPointer } from '@/utils/platform/webMobileHeuristics';

import { PlanSharedStepAdd } from './PlanSharedStepAdd';
import { PlanSharedStepPopover } from './PlanSharedStepPopover';
import { describePlanSharedStepWhen, PlanSharedStepWindow } from './PlanSharedStepWindow';
import type { PlanSharedOnceStep, PlanSharedStep, PlanSharedStepAssignment, PlanSharedWorkflowModel } from './planSharedWorkflow';
import { usePlanSharedStepReorder } from './usePlanSharedStepReorder';
import { usePlanSharedStepWho } from './usePlanSharedStepWho';

type Home = NonNullable<PlanSharedWorkflowModel['home']>;
type Opened = Readonly<{ kind: 'step' | 'add' | 'engine'; id: string }>;
type Said = Readonly<{ text: string; shown?: boolean }>;

/** Narrower than this a step's name breaks inside its words, so the steps stand one under the other. */
const MIN_STEP_WIDTH_PX = 84;
/** From here on the marks are smaller and the names take the quiet size. */
const MANY_STEPS = 7;

/** The steps every part of the plan goes through: one row, each step and each gap a press. What runs once stands at its ends, only to look at. */
type SharedStepsProps = Readonly<{ model: PlanSharedWorkflowModel; testID: string; phone: boolean; viewerStarts: boolean }>;

export function PlanSharedSteps(props: SharedStepsProps) {
    const { rows, before, after } = props.model;
    return rows.length || before.length || after.length || props.model.onOpenRun || props.model.onUseAgain ? <SharedSteps {...props} /> : null;
}

function SharedSteps({ model, testID, phone, viewerStarts }: SharedStepsProps) {
    const { rows, pieces, leftOut, before, after, home, onEdit } = model;
    const [opened, setOpened] = React.useState<Opened | null>(null);
    const [said, setLast] = React.useState<Said & { count: number } | null>(null);
    const setSaid = (next: Said) => setLast(last => ({ ...next, count: (last?.count ?? 0) + 1 }));
    const [width, setWidth] = React.useState(0);
    const buttons = React.useRef(new Map<string, { focus?: () => void }>());
    const refocus = React.useRef<string | null>(null);
    const describeWho = usePlanSharedStepWho(home?.scope.serverId);
    const pointer = useHoverCapablePrimaryPointer();
    const count = before.length + rows.length + after.length;
    const vertical = phone || (width > 0 && width / count < MIN_STEP_WIDTH_PX);
    const beneath = phone && model.onUseAgain !== undefined && (model.onOpenRun !== undefined || model.onOpenAsWorkflow !== undefined);
    const many = count >= MANY_STEPS;
    /** The line a cell in the row draws to its neighbours. */
    const lines = (index: number, goesOn: boolean) => vertical ? null : <>
        {index > 0 ? <View pointerEvents="none" style={[styles.line, many ? styles.lineMany : null, styles.lineBefore, many ? styles.lineBeforeMany : null]} /> : null}
        {goesOn ? <View pointerEvents="none" style={[styles.line, many ? styles.lineMany : null, styles.lineAfter, many ? styles.lineAfterMany : null]} /> : null}
    </>;
    const onceCell = (step: PlanSharedOnceStep, index: number) => {
        const person = step.who === 'person' && viewerStarts;
        const who = step.who && step.who !== 'person' ? describeWho(step.who, many || vertical ? 15 : 16) : null;
        const name = person ? t('sessionsList.library.starter.you') : who?.brief;
        const editorTiming = step.when.kind === 'editor';
        const when = editorTiming ? t('session.planOutput.sharedSteps.setInWorkflow')
            : t(index < before.length ? 'session.planOutput.sharedSteps.onceAtStart' : 'session.planOutput.sharedSteps.onceAtEnd');
        // Beside an Agent's name the place in the row says whether a once-only step comes first or last.
        const facts = !who?.brief ? when : joinHappierFacts(vertical || editorTiming ? when : t('session.planOutput.sharedSteps.once'), who.brief);
        const goesOn = index < count - 1;
        return (
            <React.Fragment key={step.id}>
                <View role="listitem" style={vertical ? null : styles.cell}>
                    <StepCell step={step} position={index + 1} facts={facts} spoken={[when, name].filter(Boolean).join(', ')}
                        face={person ? <OwnFace size={many || vertical ? 30 : 34} /> : undefined}
                        mark={who?.icon} vertical={vertical} many={many} open={false} testID={`${testID}-step-${step.id}`} />
                    {lines(index, goesOn)}
                </View>
                {vertical && goesOn ? <View pointerEvents="none" style={styles.gapDown}><View style={styles.lineDown} /></View> : null}
            </React.Fragment>
        );
    };
    const close = () => setOpened(null);

    React.useEffect(() => {
        const id = refocus.current;
        refocus.current = null;
        if (id) buttons.current.get(id)?.focus?.();
    }, [rows]);

    const sayPlace = (name: string, index: number) => setSaid({ text: t('session.planOutput.sharedSteps.moved', { name, position: index + 1, count: rows.length }) });
    const move = (step: PlanSharedStep, by: -1 | 1) => {
        const to = rows.findIndex(({ id }) => id === step.id) + by;
        if (to < 0 || to >= rows.length) return setSaid({ text: t('session.planOutput.sharedSteps.staysHere') });
        onEdit?.({ kind: 'move', blockId: step.id, direction: by < 0 ? 'up' : 'down' });
        sayPlace(step.name, to);
    };
    const place = (blockId: string, index: number) => {
        const from = rows.findIndex(({ id }) => id === blockId);
        const step = rows[from];
        if (!step) return;
        onEdit?.({ kind: 'place', blockId, index });
        sayPlace(step.name, index > from ? index - 1 : index);
    };
    const latestPlace = React.useRef(place);
    latestPlace.current = place;
    const binding = usePlanSharedStepReorder(rows, onEdit && pointer && !phone && rows.length > 1 ? home?.scope ?? null : null, vertical ? 'vertical' : 'horizontal',
        React.useCallback((blockId, index) => latestPlace.current(blockId, index), []));
    const leaveOut = (step: PlanSharedStep) => {
        const index = rows.findIndex(({ id }) => id === step.id);
        refocus.current = (rows[index + 1] ?? rows[index - 1])?.id ?? null;
        onEdit?.({ kind: 'omit', blockId: step.id });
        close();
        setSaid({ text: step.name, shown: true });
    };
    const added = (name: string) => {
        close();
        setSaid({ text: t('session.planOutput.sharedSteps.added', { name }) });
    };
    // What the plan offered can come back; a step the person had written is simply gone.
    const words = said?.shown ? leftOut.some(({ name }) => name === said.text)
        ? t('session.planOutput.sharedSteps.leftOutComesBack', { name: said.text }) : t('session.planOutput.sharedSteps.leftOut', { name: said.text }) : said?.text ?? null;

    return (
        <View testID={testID} style={styles.section}>
            <View style={[styles.header, beneath ? styles.headerPhone : null]}>
                <Text accessibilityRole="header" style={[styles.title, beneath ? styles.titlePhone : null]}>{t('session.planOutput.sharedSteps.title', { count: rows.length ? pieces.length : 0 })}</Text>
                {model.onUseAgain || model.onOpenAsWorkflow || model.onOpenRun ? <View style={[styles.actions, model.onOpenAsWorkflow && !beneath ? styles.actionsEnd : null]}>
                    {model.onOpenRun ? <RoundButton testID={`${testID}-open-run`} size="small" display="secondary" title={t('runs.openRun')} onPress={model.onOpenRun} /> : null}
                    {model.onUseAgain ? <RoundButton testID={`${testID}-use-again`} size="small" display="secondary" title={t('session.planOutput.sharedSteps.useAgain')} onPress={model.onUseAgain} /> : null}
                    {model.onOpenAsWorkflow ? <RoundButton testID={`${testID}-open-workflow`} size="small" display="ghost" title={t('session.planOutput.sharedSteps.openAsWorkflow')} onPress={model.onOpenAsWorkflow} /> : null}
                </View> : null}
            </View>
            <View role="list" onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)} style={vertical ? styles.column : styles.row}>
                <EntityFlatReorderList binding={binding} axis={vertical ? 'vertical' : 'horizontal'} testID={`${testID}-list`}>
                    <View style={vertical ? styles.stepsDown : styles.stepsAcross}>
                        {before.map((step, index) => onceCell(step, index))}
                        {rows.map((step, index) => {
                            const last = index === rows.length - 1;
                            const ends = last && after.length === 0;
                            const who = step.who ? describeWho(step.who, 14) : null;
                            const mark = step.who ? describeWho(step.who, many || vertical ? 15 : 16).icon : null;
                            const own = opened?.id === step.id ? opened.kind : null;
                            const facts = joinHappierFacts(...[pieces.length || step.when.kind === 'editor' ? describePlanSharedStepWhen(step.when) : null, who?.brief].filter((fact): fact is string => Boolean(fact)));
                            return (
                                <React.Fragment key={step.id}>
                                    <View role="listitem" style={vertical ? null : styles.cell}>
                                        <EntityFlatReorderRow id={step.id}>{() => (
                                            <StepCell step={step} position={before.length + index + 1} facts={facts} mark={mark} vertical={vertical} many={many} testID={`${testID}-step-${step.id}`}
                                                open={own === 'step' || own === 'engine'} controlRef={control => { if (control) buttons.current.set(step.id, control); else buttons.current.delete(step.id); }}
                                                onPress={onEdit ? () => setOpened({ kind: 'step', id: step.id }) : undefined}
                                                onMove={by => { refocus.current = step.id; move(step, by); }}>
                                                {anchorRef => own === 'step' && onEdit ? <PlanSharedStepPopover title={step.name} testID={`${testID}-window`} anchorRef={anchorRef} onClose={close}>{sheet => (
                                                    <PlanSharedStepWindow step={step} pieces={pieces} home={home} who={who} sheet={sheet} vertical={vertical} testID={`${testID}-window`} onEdit={onEdit}
                                                        onMoreAgents={() => setOpened({ kind: 'engine', id: step.id })} onOpenAsWorkflow={model.onOpenAsWorkflow}
                                                        onMoveEarlier={index > 0 ? () => move(step, -1) : undefined} onMoveLater={last ? undefined : () => move(step, 1)}
                                                        onLeaveOut={step.required || rows.length === 1 ? undefined : () => leaveOut(step)} />
                                                )}</PlanSharedStepPopover>
                                                : own === 'engine' && onEdit && home && step.who ? <StepEnginePicker who={step.who} home={home} anchorRef={anchorRef} onClose={close}
                                                    onChoose={assignment => onEdit({ kind: 'who', blockId: step.id, assignment })} /> : null}
                                            </StepCell>
                                        )}</EntityFlatReorderRow>
                                        {lines(before.length + index, !ends || onEdit !== undefined)}
                                    </View>
                                    {onEdit || (vertical && !ends) ? <StepGap name={step.name} vertical={vertical} many={many} last={ends} testID={`${testID}-add-${step.id}`} open={own === 'add'}
                                        onPress={onEdit ? () => setOpened({ kind: 'add', id: step.id }) : undefined}>
                                        {anchorRef => own === 'add' && onEdit ? <PlanSharedStepPopover title={t('session.planOutput.sharedSteps.addHere')} testID={`${testID}-new`} anchorRef={anchorRef} onClose={close}>{() => (
                                            <PlanSharedStepAdd leftOut={leftOut} describeWho={describeWho} testID={`${testID}-new`}
                                                onWrite={text => { onEdit({ kind: 'add', afterBlockId: step.id, text }); added(text); }}
                                                onBringBack={({ name, block }) => { onEdit({ kind: 'add', afterBlockId: step.id, block }); added(name); }} />
                                        )}</PlanSharedStepPopover> : null}
                                    </StepGap> : null}
                                </React.Fragment>
                            );
                        })}
                        {after.map((step, index) => onceCell(step, before.length + rows.length + index))}
                    </View>
                </EntityFlatReorderList>
            </View>
            {said?.shown && words ? <Text testID={`${testID}-said`} style={styles.said}>{words}</Text> : null}
            <PoliteAccessibilityStatus announcement={words ?? ''} transitionKey={String(said?.count ?? 0)} statusTestID={`${testID}-status`} />
        </View>
    );
}

/** The Agent with its model, in the picker every other Agent is chosen with. */
function StepEnginePicker({ who, home, anchorRef, onChoose, onClose }: Readonly<{
    who: PlanSharedStepAssignment; home: Home; anchorRef: React.RefObject<View | null>; onChoose: (who: PlanSharedStepAssignment) => void; onClose: () => void;
}>) {
    const { scope: { serverId, accountId }, sessionId } = home;
    const target = useSessionMachineTarget({ serverId, sessionId, accountId });
    return <RoleEnginePicker selection={{ ...who, agentTarget: who.agentTarget ?? undefined }} onChangeSelection={({ agentTarget, modelSelection, sessionConfigOptionOverrides, teamCredentialBindings }) =>
        onChoose({ agentTarget, modelSelection, sessionConfigOptionOverrides, teamCredentialBindings })}
        serverId={serverId} machineId={target?.machineId} directory={target?.basePath} anchorRef={anchorRef}
        roleSelection={{ value: who.roleId ?? null, onChange: roleId => { if (roleId) onChoose({ roleId }); } }} forWorkflowStep onRequestClose={onClose} />;
}

/** The face of the person who starts it, as everywhere else. */
const FACE_PROFILE_KEYS = ['id', 'avatar', 'linkedProviders'] as const;
const selectFace = (profile: ReturnType<typeof useProfile>) => ({ id: profile.id, imageUrl: getAvatarUrl(profile), thumbhash: profile.avatar?.thumbhash });

function OwnFace({ size }: Readonly<{ size: number }>) {
    return <AccountAvatar {...useProfile(selectFace, FACE_PROFILE_KEYS)} size={size} />;
}

function StepCell(props: Readonly<{
    step: Pick<PlanSharedStep, 'name' | 'glyph' | 'required'>;
    position: number;
    facts: string;
    /** In full, where the row shows less: a face instead of a name, or a place instead of words. */
    spoken?: string;
    /** A person's own face, in the circle's place. */
    face?: React.ReactNode;
    mark: React.ReactNode;
    vertical: boolean;
    many: boolean;
    open: boolean;
    testID: string;
    controlRef?: (control: { focus?: () => void } | null) => void;
    onPress?: () => void;
    onMove?: (by: -1 | 1) => void;
    children?: (anchorRef: React.RefObject<View | null>) => React.ReactNode;
}>) {
    const { step, vertical, many, open } = props;
    const { theme } = useUnistyles();
    const anchorRef = React.useRef<View>(null);
    const small = vertical || many;
    const quiet = many && !vertical;
    const label = t('session.planOutput.sharedSteps.step', { position: props.position, facts: [step.name, props.spoken ?? props.facts, step.required?.reason].filter(Boolean).join(', ') });
    const lock = step.required ? <Icon name="lock" size={12} color={theme.colors.text.secondary} /> : null;
    const content = <>
        <View style={[styles.base, small ? styles.circleSmall : styles.circle]}>
            {props.face ?? <View style={[styles.face, small ? styles.circleSmall : styles.circle, open ? styles.faceOpen : null]}>
                {props.mark ?? <Icon name={step.glyph} size={small ? 15 : 16} color={theme.colors.text.secondary} />}
            </View>}
        </View>
        <View style={vertical ? styles.wordsDown : styles.words}>
            <Text numberOfLines={vertical ? 2 : 3} style={[styles.name, quiet ? styles.nameMany : null, vertical ? null : styles.centred]}>{step.name}</Text>
            {props.facts ? <Text style={[styles.facts, vertical ? null : styles.centred]}>{props.facts}</Text> : null}
        </View>
        {lock ? vertical ? lock : <View style={[styles.lock, many ? styles.lockMany : null]}>{lock}</View> : null}
    </>;
    const frame = [styles.step, vertical ? styles.stepDown : null];
    return (
        <View ref={anchorRef} collapsable={false}>
            {props.onPress ? <HappierPressable testID={props.testID} controlRef={props.controlRef} accessibilityRole="button" accessibilityLabel={label} expanded={open} hasPopup="dialog"
                dataSet={{ entityDragBody: 'true' }} onPress={props.onPress}
                onKeyDown={(key, event) => {
                    const by = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : key === 'ArrowRight' || key === 'ArrowDown' ? 1 : null;
                    if (by === null || !(event as Readonly<{ altKey?: boolean }>).altKey) return false;
                    props.onMove?.(by);
                    return true;
                }}
                style={state => [frame, state.hovered || open ? styles.stepActive : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>{content}</HappierPressable>
                : <View testID={props.testID} accessible accessibilityLabel={label} style={frame}>{content}</View>}
            {props.children?.(anchorRef)}
        </View>
    );
}

/** What leads from one step to the next, with the plus on it. */
function StepGap(props: Readonly<{ name: string; vertical: boolean; many: boolean; last: boolean; open: boolean; testID: string; onPress?: () => void; children: (anchorRef: React.RefObject<View | null>) => React.ReactNode }>) {
    const { vertical, open } = props;
    const { theme } = useUnistyles();
    const anchorRef = React.useRef<View>(null);
    return (
        <View style={vertical ? styles.gapDown : [styles.gap, props.many ? styles.gapMany : null, props.last ? styles.gapLast : null]}>
            {vertical ? <View pointerEvents="none" style={styles.lineDown} /> : null}
            {props.onPress ? <View ref={anchorRef} collapsable={false} style={vertical ? styles.plusDown : null}>
                <HappierPressable testID={props.testID} accessibilityRole="button" accessibilityLabel={t('session.planOutput.sharedSteps.addAfter', { name: props.name })}
                    expanded={open} hasPopup="dialog" onPress={props.onPress} style={styles.plus}>
                    {state => {
                        const active = state.hovered || state.focused || open;
                        return (
                            <View style={[styles.plusBase, active ? styles.plusBaseActive : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
                                <View style={[styles.plusFace, active ? styles.plusFaceActive : styles.plusFaceRest]}>
                                    <Icon name="plus" size={9} color={active ? theme.colors.surface.base : theme.colors.text.secondary} />
                                </View>
                            </View>
                        );
                    }}
                </HappierPressable>
            </View> : null}
            {props.children(anchorRef)}
        </View>
    );
}

const balanced = Platform.OS === 'web' ? { textWrap: 'balance' } as object : null;
const styles = StyleSheet.create(theme => ({
    section: { marginTop: theme.space.s2, marginBottom: theme.space.s4 },
    header: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 32 },
    headerPhone: { flexDirection: 'column', alignItems: 'flex-start', gap: theme.space.s6 },
    titlePhone: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto' },
    actions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    actionsEnd: { marginRight: -theme.space.s10 },
    title: { flex: 1, minWidth: 0, color: theme.colors.text.primary, ...Typography.variant('body', 'medium') },
    row: { marginTop: theme.space.s4, marginHorizontal: -theme.space.s8 },
    column: { marginTop: theme.space.s2, marginHorizontal: -theme.space.s8 },
    stepsAcross: { flex: 1, flexDirection: 'row' },
    stepsDown: {},
    cell: { flex: 1, minWidth: 0 },
    step: { alignItems: 'center', gap: 7, paddingTop: 7, paddingHorizontal: 3, paddingBottom: theme.space.s8, borderRadius: theme.borderRadius.md },
    stepDown: { flexDirection: 'row', gap: theme.space.s12, minHeight: 44, paddingVertical: theme.space.s6, paddingHorizontal: theme.space.s8 },
    stepActive: { backgroundColor: theme.colors.surface.selected },
    circle: { width: 34, height: 34, borderRadius: 17 },
    circleSmall: { width: 30, height: 30, borderRadius: 15 },
    // The card's fill may be translucent: its own ground keeps the line from showing through.
    base: { backgroundColor: theme.colors.surface.base },
    face: { alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.edge.cardFill, borderWidth: 1, borderColor: theme.colors.edge.default },
    faceOpen: { borderWidth: 1.5, borderColor: theme.colors.text.primary },
    words: { alignSelf: 'stretch' },
    wordsDown: { flex: 1, minWidth: 0 },
    centred: { textAlign: 'center', ...balanced },
    name: { color: theme.colors.text.primary, ...Typography.variant('body', 'medium'), lineHeight: 17 },
    nameMany: { ...Typography.variant('meta', 'medium'), lineHeight: 15 },
    facts: { marginTop: 1, color: theme.colors.text.secondary, ...Typography.variant('meta'), lineHeight: 15 },
    lock: { position: 'absolute', left: '50%', top: 28, marginLeft: 9, width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.base, borderWidth: 1, borderColor: theme.colors.edge.default },
    lockMany: { top: 25, marginLeft: 6 },
    line: { position: 'absolute', top: 24, height: 1.5, backgroundColor: theme.colors.edge.default },
    lineMany: { top: 22 },
    lineBefore: { left: 0, right: '50%', marginRight: 21 },
    lineBeforeMany: { marginRight: 18 },
    lineAfter: { left: '50%', right: 0, marginLeft: 21 },
    lineAfterMany: { marginLeft: 18 },
    gap: { zIndex: 2, width: 28, marginHorizontal: -14, marginTop: 11 },
    gapMany: { marginTop: 9 },
    gapLast: { marginRight: 0 },
    gapDown: { zIndex: 2, height: 22 },
    lineDown: { position: 'absolute', left: 22, top: 0, width: 1.5, height: 22, backgroundColor: theme.colors.edge.default },
    plusDown: { position: 'absolute', left: 9, top: -3 },
    plus: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
    plusBase: { width: 20, height: 20, borderRadius: 10, backgroundColor: theme.colors.surface.base },
    plusBaseActive: { transform: [{ scale: 1.1 }] },
    plusFace: { width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.edge.cardFill, borderWidth: 1, borderColor: theme.colors.edge.default },
    plusFaceRest: { opacity: 0.75 },
    plusFaceActive: { backgroundColor: theme.colors.text.primary, borderColor: theme.colors.text.primary },
    said: { marginTop: theme.space.s4, color: theme.colors.text.secondary, ...Typography.variant('body') },
}));
