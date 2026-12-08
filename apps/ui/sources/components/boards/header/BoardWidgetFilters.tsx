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
import { t } from '@/text';

import type { WorkBoardSaveOutcome } from '../model/workBoardSaveQueue';

const EMPTY_CONTEXT = Object.freeze({});

/** The Board's filters are the same inputs its widgets can follow, edited by the Board writer. */
export function BoardWidgetFilters(props: Readonly<{
    board: WorkBoardV1;
    scope: WidgetSurfaceRefV1 | null;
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
        return outcome.status === 'applied' ? { ok: true as const } : { ok: false as const, message: t('widgetAdd.saveFailed') };
    }, [props.board.id, props.dispatch]);
    const editor = useWidgetGroupInputsEditor({
        group, candidates: props.candidates, title: props.board.name, scope: props.scope,
        context: EMPTY_CONTEXT, setInputs, testID: `board-filters:${props.board.id}`,
    });
    if (!editor.editInputs) return null;
    const pins = Object.entries(props.board.context ?? {}).flatMap(([slot, binding]) => {
        if (binding.kind !== 'value') return [];
        const title = readWidgetBindingFieldTitle(slot, editor.readings.fields.filter(field => field.slot === slot));
        const label = editor.readings.labels[slot];
        return [{ slot, text: label ? `${title}: ${label}` : title }];
    });
    const title = t('widgetFrame.groupInputsTitle', { group: props.board.name });
    return <View testID={`board-filters:${props.board.id}`} style={styles.bar}>
        <View ref={editor.anchorRef} collapsable={false}>
            <Pressable testID={`board-filters:${props.board.id}.edit`} accessibilityRole="button" accessibilityLabel={title}
                onPress={editor.editInputs.onPress} style={styles.button}>
                <Icon name="funnel-simple" size={14} color={theme.colors.text.secondary} />
                <Text style={styles.label}>{title}</Text>
                <Icon name="caret-down" size={12} color={theme.colors.text.secondary} />
            </Pressable>
        </View>
        {pins.map(pin => <Pressable key={pin.slot} testID={`board-filters:${props.board.id}.${pin.slot}`}
            accessibilityRole="button" accessibilityLabel={pin.text} onPress={editor.editInputs?.onPress} style={styles.pin}>
            <Text style={styles.label}>{pin.text}</Text>
        </Pressable>)}
        {editor.popover}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    bar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s6,
        paddingHorizontal: theme.space.s24, paddingBottom: theme.space.s8 },
    button: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    pin: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: theme.space.s8,
        borderWidth: 1, borderColor: theme.colors.border.default, borderRadius: theme.borderRadius.md },
    label: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
}));
