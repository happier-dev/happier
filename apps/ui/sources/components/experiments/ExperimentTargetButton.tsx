import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldErrorText, FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Popover } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { t } from '@/text';

import { capitalizeExperimentWords, describeExperimentEndsAt } from './experimentCopy';
import { listExperimentEndsNear, readExperimentNumber, type ExperimentComparator } from './experimentStartDraft';
import type { ExperimentMeasure } from './experimentView';

const PANEL_WIDTH = 320;
/** Two limits beside each other, and three times. */
const LIMITS_PANEL_WIDTH = 400;
const EDGE = 8;

/** Only what the person changed. */
export type ExperimentAgreementChange = Readonly<{ target?: number; tries?: number; endsAtMs?: number }>;

/** What can still be changed while it runs: the next try is the first one that a new number counts for. `typed` is what was asked for and refused. */
export type ExperimentTargetChange = Readonly<{
    /** What counts as good enough. */
    enough?: Readonly<{ comparator: ExperimentComparator; value: string; typed?: string | undefined }>;
    /** How many tries there may be, and until when new ones begin. */
    limits?: Readonly<{ tries: number; done: number; begun: number; endsAtMs: number | null; typed?: Readonly<{ tries: number; endsAtMs: number | null }> | undefined }>;
    /** The try that runs, which ends as it began. */
    running: number | null;
    /** Null when it was taken, else why not. */
    onChange: (change: ExperimentAgreementChange) => Promise<string | null>;
}>;

function nameExperimentChange(target: ExperimentTargetChange): string {
    return t(target.limits === undefined ? 'experiments.changes.target' : target.enough ? 'experiments.changes.targetAndLimits' : 'experiments.changes.limits');
}

/** The words of the toolbar that say where the experiment stands, and open what of it can still be changed. */
export function ExperimentTargetButton(props: Readonly<{ title: string; measure: ExperimentMeasure; target: ExperimentTargetChange }>) {
    const { theme } = useUnistyles();
    const anchor = React.useRef<View>(null);
    const [open, setOpen] = React.useState(false);
    const close = React.useCallback(() => setOpen(false), []);
    const name = nameExperimentChange(props.target);
    const width = props.target.limits ? LIMITS_PANEL_WIDTH : PANEL_WIDTH;
    return (
        <View ref={anchor} collapsable={false}>
            <RoundButton testID="experiment-target" size="small" display="ghost" title={props.title} textStyle={styles.title} expanded={open} accessibilityHint={name} onPress={() => setOpen((before) => !before)}
                trailing={<Icon name="caret-down" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />} />
            {open ? (
                <Popover open autoFocusOnOpen anchorRef={anchor} boundaryRef={null} placement="auto-vertical" phonePresentation="sheet" accessibilityLabel={name}
                    gap={EDGE} edgePadding={{ horizontal: EDGE, vertical: EDGE }} portal={{ web: true, native: true, matchAnchorWidth: false, anchorAlign: 'end' }} maxWidthCap={width + 2 * EDGE} onRequestClose={close}>
                    {({ maxHeight, maxWidth, presentation }) => (
                        <FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme" containerStyle={presentation === 'sheet' ? undefined : { width: Math.min(maxWidth, width) }}>
                            <TargetPanel measure={props.measure} target={props.target} sheet={presentation === 'sheet'} onClose={close} />
                        </FloatingOverlay>
                    )}
                </Popover>
            ) : null}
        </View>
    );
}

function TargetPanel(props: Readonly<{ measure: ExperimentMeasure; target: ExperimentTargetChange; sheet: boolean; onClose: () => void }>) {
    const { measure, target, sheet, onClose } = props;
    const { enough, limits } = target;
    const now = enough ? Number(enough.value) : null;
    // Its unit spelled out, as in a sentence.
    const unit = now === null ? '' : measure.formatSpelled(now).replace(measure.formatBare(now), '').trim();
    const [value, setValue] = React.useState(enough?.typed ?? enough?.value ?? '');
    const [tries, setTries] = React.useState(String(limits?.typed?.tries ?? limits?.tries ?? ''));
    const [endsAtMs, setEndsAtMs] = React.useState(limits?.typed?.endsAtMs ?? limits?.endsAtMs ?? null);
    // The times to choose from stay as they were when this opened.
    const [openedMs] = React.useState(Date.now);
    const [ends] = React.useState(() => endsAtMs === null ? [] : listExperimentEndsNear(endsAtMs, openedMs));
    const [state, setState] = React.useState<Readonly<{ busy: boolean; problem: string | null }>>({ busy: false, problem: null });
    const mounted = useMountedRef();
    const next = readExperimentNumber(value);
    const most = readExperimentNumber(tries);
    // What was begun can't be taken back, so there are never fewer.
    const wrongTries = limits !== undefined && (most === null || !Number.isInteger(most) || most < Math.max(1, limits.begun));
    const wrong = (enough !== undefined && next === null) || wrongTries;
    const save = async () => {
        if (wrong || state.busy) return;
        const change = {
            ...(enough && next !== null && next !== now ? { target: next } : {}),
            ...(limits && most !== null && most !== limits.tries ? { tries: most } : {}),
            ...(limits && endsAtMs !== null && endsAtMs !== limits.endsAtMs ? { endsAtMs } : {}),
        };
        if (Object.keys(change).length === 0) return onClose();
        setState({ busy: true, problem: null });
        const problem = await target.onChange(change);
        if (!mounted.current) return;
        if (problem === null) return onClose();
        setState({ busy: false, problem });
    };
    const size = sheet ? 'normal' : 'small';
    return (
        <View testID="experiment-target-panel" style={styles.panel}>
            {/* A sheet has this over it already. */}
            {sheet ? null : <Text variant="heading" accessibilityRole="header">{nameExperimentChange(target)}</Text>}
            {enough ? <View style={styles.sentence}>
                <Text variant="label">{capitalizeExperimentWords(t(`experiments.comparators.${enough.comparator}`))}</Text>
                <View style={styles.number}>
                    <FieldTextInput testID="experiment-target-value" value={value} onChangeText={setValue} accessibilityLabel={t('experiments.startEnoughLabel')} inputMode="decimal" textAlign="center" selectTextOnFocus
                        invalid={next === null} onSubmitEditing={() => { void save(); }} />
                </View>
                <Text variant="label" style={styles.unit}>{unit}</Text>
            </View> : null}
            {limits ? (
                <View style={styles.tries}>
                    <Text variant="label">{t('experiments.triesLabel')}</Text>
                    <FieldTextInput testID="experiment-tries-value" value={tries} onChangeText={setTries} accessibilityLabel={t('experiments.triesTitle')} inputMode="numeric" selectTextOnFocus
                        invalid={wrongTries} onSubmitEditing={() => { void save(); }} />
                    <Text variant="body" style={styles.quiet}>{t('experiments.changes.done', { count: limits.done })}</Text>
                </View>
            ) : null}
            {endsAtMs === null ? null : (
                <View style={styles.ends}>
                    <Text variant="label" style={styles.endsLabel}>{t('experiments.endsByTitle')}</Text>
                    <SegmentedTabBar role="radiogroup" segmentSizing="content" accessibilityLabel={t('experiments.endsByTitle')} testIDPrefix="experiment-ends" activeTabId={String(endsAtMs)}
                        onSelectTab={(id) => setEndsAtMs(Number(id))} tabs={ends.map((atMs) => ({ id: String(atMs), label: describeExperimentEndsAt(atMs, openedMs) }))} />
                </View>
            )}
            <Text variant="body" style={styles.quiet}>{[t('experiments.changes.fromNext'), target.running === null ? null : t('experiments.changes.endsAsBegun', { count: target.running })].filter(Boolean).join(' ')}</Text>
            {state.problem === null ? null : <FieldErrorText testID="experiment-target-problem">{state.problem}</FieldErrorText>}
            <View style={styles.actions}>
                <RoundButton testID="experiment-target-cancel" size={size} display="ghost" title={t('common.cancel')} onPress={onClose} />
                <RoundButton testID="experiment-target-change" size={size} title={t('common.change')} disabled={wrong || state.busy} loading={state.busy} onPress={() => { void save(); }} />
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    title: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    panel: { paddingVertical: theme.space.s12, paddingHorizontal: theme.space.s16, gap: theme.space.s12 },
    sentence: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    number: { width: 72 },
    unit: { flexShrink: 1 },
    /** Half of it, as where it was started: a number needs no more. */
    tries: { width: '50%', paddingRight: theme.space.s4, gap: theme.space.s4 },
    ends: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: theme.space.s12, rowGap: theme.space.s4 },
    endsLabel: { flexShrink: 1 },
    quiet: { color: theme.colors.text.secondary },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space.s8 },
}));
