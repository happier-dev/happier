import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { WorkBoardV1, WorkBoardIntentV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { WidgetInputBindingsV1, WidgetLayoutGroupV1, WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useWidgetGroupInputsEditor } from '@/components/widgets/group/useWidgetGroupInputsEditor';
import { readWidgetBindingFieldTitle } from '@/components/widgets/surface/widgetBindingValueLabel';
import type { WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { Typography } from '@/constants/Typography';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import type { WorkBoardSaveOutcome } from '../model/workBoardSaveQueue';

const EMPTY_CONTEXT = Object.freeze({});

/** The Board's filters are the same inputs its widgets can follow, edited by the Board writer. */
export function BoardWidgetFilters(props: Readonly<{
    board: WorkBoardV1;
    /** The viewer reads the filters' values without a control. */
    readOnly?: boolean;
    scope: WidgetSurfaceRefV1 | null;
    audience?: 'personal' | 'shared';
    candidates: readonly (WidgetCandidate | null)[];
    dispatch: (intent: WorkBoardIntentV1) => Promise<WorkBoardSaveOutcome>;
}>) {
    const { theme } = useUnistyles();
    const group = React.useMemo<WidgetLayoutGroupV1>(() => ({
        kind: 'group', id: props.board.id,
        children: (props.board.widgets ?? []).map(placement => ({ kind: 'widget', instance: placement.instance })),
        width: 'full', frameStyle: 'card', dividers: 'hairline',
        ...(props.board.context ? { context: props.board.context } : {}),
    }), [props.board.id, props.board.widgets, props.board.context]);
    const setInputs = React.useCallback(async (bindings: WidgetInputBindingsV1) => {
        const outcome = await props.dispatch({ kind: 'board_inputs', boardId: props.board.id, bindings });
        if (outcome.status === 'pending') return { ok: true as const, approvalPending: true as const };
        return outcome.status === 'applied' ? { ok: true as const }
            : { ok: false as const, message: resolveActionExecutionErrorMessage(outcome, t('widgetAdd.saveFailed')) };
    }, [props.board.id, props.dispatch]);
    const editor = useWidgetGroupInputsEditor({
        group, candidates: props.candidates, title: props.board.name, scope: props.scope, audience: props.audience,
        context: EMPTY_CONTEXT, setInputs, testID: `board-filters:${props.board.id}`,
    });
    const { editInputs, readings } = editor;
    if (!editInputs) return null;
    const eligibleBySlot = new Map(editInputs.fields.map(field => [field.path, field.title]));
    const slots = new Set([
        ...readings.fields.map(field => field.slot),
        ...Object.keys(props.board.context ?? {}),
    ]);
    // A value one widget keeps for itself can become the Board's. An input nobody filled in is no fact to filter by:
    // it is set at its widget first, so a new Board shows no row of empty chips.
    for (const { path } of editInputs.fields) {
        if (!readings.fields.some(({ field }) => field.path === path)
            && props.board.widgets?.some(({ instance }) => instance.bindings[path] !== undefined)) slots.add(path);
    }
    const named = [...slots].map(slot => {
        const title = readWidgetBindingFieldTitle(eligibleBySlot.get(slot) ?? slot, readings.fields.filter(field => field.slot === slot));
        const label = readings.labels[slot];
        return { slot, set: Boolean(label), text: label ? `${title}: ${label}` : title };
    });
    // Each chip opens the same editor, so inputs without a value need no chip each: one stands for them all.
    // Somebody who may only look reads the filters that are set; an empty one says nothing.
    const unset = props.readOnly ? [] : named.filter(pin => !pin.set);
    const pins = [...named.filter(pin => pin.set),
        ...(unset.length > 1 ? [{ slot: 'more', text: t('files.reviewComments.durable.filtersTitle') }] : unset)];
    if (pins.length === 0) return null;
    return <View testID={`board-filters:${props.board.id}`} style={styles.bar}>
        <View ref={editor.anchorRef} collapsable={false} style={styles.pins}>
            {pins.map(pin => props.readOnly ? <View key={pin.slot} style={styles.pin}><Text style={styles.label}>{pin.text}</Text></View> : <Pressable key={pin.slot} testID={`board-filters:${props.board.id}.${pin.slot}`}
                accessibilityRole="button" accessibilityLabel={pin.text} onPress={editInputs.onPress} style={styles.pin}>
                <Text style={styles.label}>{pin.text}</Text>
                <Icon name="caret-down" size={12} color={theme.colors.text.secondary} />
            </Pressable>)}
        </View>
        {editor.popover}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    bar: { paddingHorizontal: theme.space.s24, paddingBottom: theme.space.s8 },
    pins: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s6 },
    pin: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, paddingHorizontal: theme.space.s8,
        borderWidth: 1, borderColor: theme.colors.border.default, borderRadius: theme.borderRadius.md },
    label: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
}));
