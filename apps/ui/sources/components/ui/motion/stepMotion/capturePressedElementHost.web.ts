import type { FocusReturnTarget } from '@/keyboard/focusReturn';
import type { NativePressEvent, StepAnchor } from './stepMotionTypes';

export function readNativeStepAnchor(event: NativePressEvent, _layer: unknown): StepAnchor {
    const { pageX, pageY } = event.nativeEvent;
    return { rect: { x: pageX, y: pageY, width: 0, height: 0 } };
}

export function findNativeStepAnchor(_root: unknown, _testID: string): FocusReturnTarget {
    return null;
}
