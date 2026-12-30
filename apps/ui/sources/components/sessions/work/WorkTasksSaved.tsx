import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { PlanTaskSave } from '@/components/sessions/plans/PlanTaskSave';
import type { PlanTaskSaveState } from '@/components/sessions/plans/planTaskSaveState';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';

export type WorkTasksCounts = Readonly<{ needsYou: number; review: number; working: number; open: number }>;

/** The line at the foot of Work after "Save as tasks": what was saved, or what still needs an answer. */
export function WorkTasksSaved(props: Readonly<{
    /** Null: everything here is a Task already, and nothing was written. */
    counts: WorkTasksCounts | null;
    /** Who leads: the answer stands under its name, like one from the field below. */
    leadName: string;
    state: PlanTaskSaveState;
    onSave: () => void | Promise<unknown>;
    onCheck: () => void | Promise<void>;
    onOpen?: () => void;
    onSaveAsNew: () => void | Promise<void>;
    onClose: () => void;
}>) {
    const { counts, state } = props;
    const { theme } = useUnistyles();
    const count = counts ? counts.needsYou + counts.review + counts.working + counts.open : 0;
    // While the answer is unknown the line stays: closing it would invite a second save.
    const pending = counts !== null && (state.kind === 'unsaved' || state.kind === 'saving' || state.kind === 'unsure' || state.kind === 'checking');
    const said = counts === null ? t('session.planOutput.workAlreadySaved')
        : state.kind === 'saved' ? t('session.planOutput.workSaved', { count, ...counts }) : null;
    return (
        <View style={styles.foot}>
            <View testID="work-tasks-saved" style={styles.line}>
                {said ? (
                    <View style={styles.said}>
                        <View style={styles.mark}><Icon name="check-circle" size={16} color={theme.colors.state.success.foreground} /></View>
                        <View style={styles.words}>
                            {props.leadName === '' ? null : <Text variant="body" emphasis="semiBold">{props.leadName}</Text>}
                            <Text variant="body" accessibilityLiveRegion="polite" style={styles.sentence}>{said}</Text>
                        </View>
                    </View>
                ) : (
                    <View style={styles.answer}>
                        <PlanTaskSave testID="work-tasks-save" of="work" flat state={state.kind === 'unsaved' ? { kind: 'saving' } : state} count={count}
                            onSave={props.onSave} onCheck={props.onCheck} onOpen={props.onOpen} onSaveAsNew={props.onSaveAsNew} />
                    </View>
                )}
                {pending ? null : (
                    <IconButton testID="work-tasks-saved-close" iconName="x" variant="plain" accessibilityLabel={t('common.close')} onPress={props.onClose} />
                )}
            </View>
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    foot: { paddingHorizontal: theme.space.s8 },
    line: {
        flexDirection: 'row', alignItems: 'center', gap: theme.space.s10,
        width: '100%', maxWidth: 622, alignSelf: 'center',
        marginBottom: theme.space.s8, paddingVertical: theme.space.s10, paddingLeft: theme.space.s14, paddingRight: theme.space.s10,
        borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.edge.floatingFill, ...shadowLevelStyle(theme.colors.shadowLevels[6]),
    },
    said: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 },
    mark: { width: 16, alignItems: 'center' },
    words: { flex: 1, minWidth: 0 },
    sentence: { color: theme.colors.text.secondary },
    answer: { flex: 1, minWidth: 0 },
}));
