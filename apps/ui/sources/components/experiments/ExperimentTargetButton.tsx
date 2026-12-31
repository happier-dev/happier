import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldErrorText, FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { t } from '@/text';

import { capitalizeExperimentWords } from './experimentCopy';
import { readExperimentNumber, type ExperimentComparator } from './experimentStartDraft';
import type { ExperimentMeasure } from './experimentView';

const PANEL_WIDTH = 320;
const EDGE = 8;

/** What counts as good enough, while it runs: the next try is the first one judged by a new number. */
export type ExperimentTargetChange = Readonly<{
    comparator: ExperimentComparator;
    value: string;
    /** The try that runs, which ends by the number it began with. */
    running: number | null;
    /** Null when it was taken, else why not. */
    onChange: (value: number) => Promise<string | null>;
}>;

/** The words of the toolbar that say where the experiment stands, and open what of it can still be changed. */
export function ExperimentTargetButton(props: Readonly<{ title: string; measure: ExperimentMeasure; target: ExperimentTargetChange }>) {
    const { theme } = useUnistyles();
    const anchor = React.useRef<View>(null);
    const [open, setOpen] = React.useState(false);
    const close = React.useCallback(() => setOpen(false), []);
    return (
        <View ref={anchor} collapsable={false}>
            <RoundButton testID="experiment-target" size="small" display="ghost" title={props.title} textStyle={styles.title} expanded={open} accessibilityHint={t('experiments.changes.target')} onPress={() => setOpen((before) => !before)}
                trailing={<Icon name="caret-down" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />} />
            {open ? (
                <Popover open autoFocusOnOpen anchorRef={anchor} boundaryRef={null} placement="auto-vertical" phonePresentation="sheet" accessibilityLabel={t('experiments.changes.target')}
                    gap={EDGE} edgePadding={{ horizontal: EDGE, vertical: EDGE }} portal={{ web: true, native: true, matchAnchorWidth: false, anchorAlign: 'end' }} maxWidthCap={PANEL_WIDTH + 2 * EDGE} onRequestClose={close}>
                    {({ maxHeight, maxWidth, presentation }) => (
                        <FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme" containerStyle={presentation === 'sheet' ? undefined : { width: Math.min(maxWidth, PANEL_WIDTH) }}>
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
    const now = Number(target.value);
    // Its unit spelled out, as in a sentence.
    const unit = measure.formatSpelled(now).replace(measure.formatBare(now), '').trim();
    const [value, setValue] = React.useState(target.value);
    const [state, setState] = React.useState<Readonly<{ busy: boolean; problem: string | null }>>({ busy: false, problem: null });
    const mounted = useMountedRef();
    const next = readExperimentNumber(value);
    const save = async () => {
        if (next === null || state.busy) return;
        if (next === now) return onClose();
        setState({ busy: true, problem: null });
        const problem = await target.onChange(next);
        if (!mounted.current) return;
        if (problem === null) return onClose();
        setState({ busy: false, problem });
    };
    const size = sheet ? 'normal' : 'small';
    return (
        <View testID="experiment-target-panel" style={styles.panel}>
            {/* A sheet has this over it already. */}
            {sheet ? null : <Text variant="heading" accessibilityRole="header">{t('experiments.changes.target')}</Text>}
            <View style={styles.sentence}>
                <Text variant="label">{capitalizeExperimentWords(t(`experiments.comparators.${target.comparator}`))}</Text>
                <View style={styles.number}>
                    <FieldTextInput testID="experiment-target-value" value={value} onChangeText={setValue} accessibilityLabel={t('experiments.startEnoughLabel')} inputMode="decimal" textAlign="center" selectTextOnFocus
                        invalid={next === null} onSubmitEditing={() => { void save(); }} />
                </View>
                <Text variant="label" style={styles.unit}>{unit}</Text>
            </View>
            <Text variant="body" style={styles.quiet}>{[t('experiments.changes.fromNext'), target.running === null ? null : t('experiments.changes.endsAsBegun', { count: target.running })].filter(Boolean).join(' ')}</Text>
            {state.problem === null ? null : <FieldErrorText testID="experiment-target-problem">{state.problem}</FieldErrorText>}
            <View style={styles.actions}>
                <RoundButton testID="experiment-target-cancel" size={size} display="ghost" title={t('common.cancel')} onPress={onClose} />
                <RoundButton testID="experiment-target-change" size={size} title={t('common.change')} disabled={next === null || state.busy} loading={state.busy} onPress={() => { void save(); }} />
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
    quiet: { color: theme.colors.text.secondary },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space.s8 },
}));
