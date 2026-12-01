import * as React from 'react';
import { type GestureResponderEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { ListSelectionMark } from '@/components/ui/selection/SelectionCheckGlyph';
import { t } from '@/text';

import { useOptionalSessionListSelectionRow } from './SessionListSelectionContext';

const stylesheet = StyleSheet.create(() => ({
    // The identity slot's own square (the row passes it); a finger reaches past it via the hit area.
    root: {
        width: 32,
        height: 32,
        alignItems: 'center',
        justifyContent: 'center',
    },
}));

export type SessionListSelectionCheckboxProps = Readonly<{
    sessionId: string;
    occurrenceId?: string;
    selectionKey: string;
    selected?: boolean;
    onPress?: (event?: GestureResponderEvent) => void;
    accessibilityLabel?: string;
    /** The identity slot's square the row gives the checkbox. */
    style?: Readonly<{ width: number; height: number }>;
}>;

export function SessionListSelectionCheckbox(props: SessionListSelectionCheckboxProps): React.ReactElement {
    const styles = stylesheet;
    const rowSelection = useOptionalSessionListSelectionRow(props.selectionKey);
    const selected = props.selected ?? rowSelection.isSelected;
    const handlePress = React.useCallback((event?: unknown) => {
        const maybeEvent = event as unknown as {
            stopPropagation?: () => void;
            preventDefault?: () => void;
        } | undefined;
        maybeEvent?.stopPropagation?.();
        if (props.onPress) {
            props.onPress(event as GestureResponderEvent | undefined);
            return;
        }
        rowSelection.toggle();
    }, [props.onPress, rowSelection]);

    return (
        <HappierPressable
            testID={`session-list-selection-checkbox-${props.occurrenceId ?? props.sessionId}`}
            accessibilityRole="checkbox"
            accessibilityLabel={props.accessibilityLabel ?? t('sessionsList.selectionCheckboxA11yLabel')}
            checked={selected}
            onPress={handlePress}
            style={[styles.root, props.style]}
            {...({
                'data-selected': selected ? 'true' : 'false',
                dataSet: { selected: selected ? 'true' : 'false', state: selected ? 'selected' : 'unselected' },
            } as Record<string, unknown>)}
        >
            <ListSelectionMark selected={selected} />
        </HappierPressable>
    );
}
