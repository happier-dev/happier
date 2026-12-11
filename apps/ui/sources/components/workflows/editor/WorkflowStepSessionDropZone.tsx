import * as React from 'react';
import { View } from 'react-native';
import { useEntityDragDropRuntime, useEntityDropTargetState,
    TreeDropOutline, useEntityDropDomBinding,
    type WindowBounds } from '@/components/ui/treeDragDrop';
import { useDragSessionWindowBounds } from '@/components/ui/treeDragDrop/registry/useDragSessionWindowBounds';
import type { WorkflowSessionDrop } from './useWorkflowSessionBinding';

export type { WorkflowSessionDrop } from './useWorkflowSessionBinding';

const SESSION_KINDS = Object.freeze(['session'] as const);
const OUTLINE_STYLE = Object.freeze({ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, pointerEvents: 'none' } as const);

/** This leaf alone subscribes to admission; pointer frames never rerender the prompt. */
function WorkflowStepSessionTarget(props: Readonly<{
    sessionDrop: WorkflowSessionDrop;
    targetId: string;
    stepId: string;
    label: string;
    bounds: () => WindowBounds | null;
    measure: () => Promise<void>;
}>): React.ReactElement | null {
    const runtime = useEntityDragDropRuntime();
    const latest = React.useRef(props);
    latest.current = props;
    const scopeServerId = props.sessionDrop.scope.serverId;
    const scopeAccountId = props.sessionDrop.scope.accountId;
    React.useEffect(() => {
        const stableScope = { serverId: scopeServerId, accountId: scopeAccountId };
        return runtime.registerTarget({
            id: props.targetId,
            scope: stableScope,
            acceptedKinds: SESSION_KINDS,
            captureKinds: SESSION_KINDS,
            isCurrent: () => latest.current.sessionDrop.scope.serverId === scopeServerId
                && latest.current.sessionDrop.scope.accountId === scopeAccountId,
            getBounds: () => latest.current.bounds(),
            measureBounds: () => latest.current.measure(),
            resolve: ({ item }) => latest.current.sessionDrop.resolve(latest.current.stepId, item),
            execute: (effect) => latest.current.sessionDrop.execute(effect),
            listDestinations: () => [{ destination: null, label: latest.current.label }],
        });
    }, [props.targetId, runtime, scopeAccountId, scopeServerId]);
    const snapshot = useEntityDropTargetState(runtime, props.targetId);
    // Outcome/reason copy is the realm's E1 preview, never a second wrapper-local hint.
    return snapshot?.admission?.status === 'allowed' && snapshot.phase === 'carrying'
        ? <TreeDropOutline visual={{ kind: 'outline', targetId: props.targetId }}
            style={OUTLINE_STYLE} /> : null;
}

/** Qualified Session binding owns the app drop; child Files remain with the composer. */
export const WorkflowStepSessionDropZone = React.memo(function WorkflowStepSessionDropZone(props: Readonly<{
    stepId: string;
    label: string;
    sessionDrop?: WorkflowSessionDrop;
    /** The list's resting summary row (only where the web reads bounds live): measure only during a carry. */
    restingLayout?: boolean;
    testID: string;
    children: React.ReactNode;
}>): React.ReactElement {
    const runtime = useEntityDragDropRuntime();
    const targetId = React.useId();
    const host = React.useRef<View | null>(null);
    const hostBounds = useDragSessionWindowBounds(runtime, host);
    const hasSessionDrop = props.sessionDrop !== undefined;
    const dropDomOptions = React.useMemo(
        () => (hasSessionDrop ? { captureKinds: SESSION_KINDS, beforeRelease: hostBounds.invalidate } : undefined),
        [hasSessionDrop, hostBounds.invalidate],
    );
    const dropRef = useEntityDropDomBinding(runtime, dropDomOptions);
    const attach = React.useCallback((node: View | null) => {
        host.current = node;
        hostBounds.invalidate();
        dropRef(node);
    }, [dropRef, hostBounds]);
    // A resting summary row (web, precise pointer) skips layout observation until a Session is being
    // carried: the web reads a target's bounds from the live DOM, and observing 500 rows' layout at
    // rest cost one observer per row (PERF-WF3B). Every other zone keeps measuring on layout.
    const carrying = useSessionCarryActive(props.restingLayout === true && hasSessionDrop);
    const measureOnLayout = props.restingLayout !== true || carrying;
    return <View ref={attach} collapsable={false} testID={props.testID} onLayout={measureOnLayout ? hostBounds.onLayout : undefined}>
        {props.children}
        {props.sessionDrop === undefined ? null : <WorkflowStepSessionTarget
            sessionDrop={props.sessionDrop} targetId={targetId} stepId={props.stepId} label={props.label} bounds={hostBounds.getBounds} measure={hostBounds.measure} />}
    </View>;
});

const NOOP_SUBSCRIBE = () => () => {};

/** Whether a carry is in progress in this realm; one boolean per zone, so pointer frames never re-render rows. */
function useSessionCarryActive(enabled: boolean): boolean {
    const runtime = useEntityDragDropRuntime();
    const subscribe = enabled ? (runtime.subscribePhase ?? runtime.subscribe) : NOOP_SUBSCRIBE;
    return React.useSyncExternalStore(subscribe, () => {
        if (!enabled) return false;
        const phase = runtime.getSnapshot().phase;
        return phase === 'carrying' || phase === 'pending';
    }, () => false);
}
