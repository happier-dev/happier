import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { WorkCheck } from '@/components/work/WorkCheck';
import { useHoverCapablePrimaryPointer } from '@/utils/platform/webMobileHeuristics';

import { useOptionalWorkSelection } from './workSelection';

/**
 * One row of Work that can be chosen with others. Its check shows while the pointer or the keyboard is on the row and
 * for as long as it is chosen; where nothing can hover, all along in a job with pieces, else while others are chosen.
 * The check chooses; a press on the row opens it, except while "Choose several" is on.
 */
export function WorkRowChoice(props: Readonly<{
    itemKey: string;
    name: string;
    canChoose: boolean;
    /** How far in the check stands. */
    inset: number;
    /** The height of the row's own line, where more stands under it. */
    line?: number;
    /** `choose`: what a press on the row does instead of opening it, while "Choose several" is on. */
    children: (row: Readonly<{ shown: boolean; chosen: boolean; hovered: boolean; choose: (() => void) | undefined }>) => React.ReactNode;
}>) {
    const { itemKey } = props;
    const selection = useOptionalWorkSelection();
    const hovers = useHoverCapablePrimaryPointer();
    const [hovered, setHovered] = React.useState(false);
    const [focused, setFocused] = React.useState(false);
    const chosen = selection?.keys.has(itemKey) === true;
    const able = selection !== null && (chosen || props.canChoose);
    const shown = able && (chosen || hovered || focused || selection.several || (!hovers && (selection.checksAtRest || selection.selecting)));
    // Where nothing can hover, a check nobody sees would take the press meant for the row.
    const check = able && (hovers || shown) ? (
        <View style={[styles.inRow, { left: props.inset }, props.line === undefined ? styles.whole : { height: props.line }, shown ? null : styles.unseen]}>
            <WorkCheck size={18} checked={chosen} name={props.name} testID={`session-work-choose:${itemKey}`} onFocusChange={setFocused} onPress={() => selection.toggle(itemKey)} />
        </View>
    ) : null;
    return (
        <View onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}>
            {props.children({ shown, chosen, hovered, choose: able && selection.several ? () => selection.toggle(itemKey) : undefined })}
            {check}
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    inRow: { position: 'absolute', top: 0, justifyContent: 'center', pointerEvents: 'box-none' },
    whole: { bottom: 0 },
    // It keeps its place for the keyboard.
    unseen: { opacity: 0 },
}));
