import * as React from 'react';
import type { View } from 'react-native';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import type { WorkflowPressedStartRequest } from './WorkflowPressedStart';

const LazyWorkflowPressedStart = retryableLazy(async () => ({
    default: (await import('./WorkflowPressedStart')).WorkflowPressedStart,
}));

/** The pressed control, as the start sheet's anchor. */
export function readPressedStartAnchor(event: unknown): React.RefObject<View | null> | undefined {
    const anchor = resolvePressTriggerAnchor(event);
    return anchor?.kind === 'view' ? anchor.ref as React.RefObject<View | null> : undefined;
}

/**
 * Run now beside a Workflow's name: the start sheet opens at the pressed control and the page stays. `start`
 * settles when the sheet stands or its Workflow can't be read; the page draws `startSheet` once.
 */
export function useWorkflowPressedStart() {
    const [pressed, setPressed] = React.useState<Readonly<{ press: number; request: WorkflowPressedStartRequest; onSettled: () => void }> | null>(null);
    const settle = React.useRef<(() => void) | null>(null);
    React.useEffect(() => () => settle.current?.(), []);
    const start = React.useCallback((request: WorkflowPressedStartRequest): Promise<void> => {
        settle.current?.();
        return new Promise(resolve => {
            settle.current = resolve;
            setPressed(previous => ({ press: (previous?.press ?? 0) + 1, request, onSettled: resolve }));
        });
    }, []);
    const startSheet = pressed === null ? null : <React.Suspense fallback={null}>
        <LazyWorkflowPressedStart key={pressed.press} request={pressed.request} onSettled={pressed.onSettled} />
    </React.Suspense>;
    return { start, startSheet };
}
