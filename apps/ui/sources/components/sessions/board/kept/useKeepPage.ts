import * as React from 'react';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    buildKeptPageInstanceV1, keptPageArrangementBindingsV1, keptPageVisibilityBindingsV1,
    KEPT_PAGE_ARRANGEMENT_PATH_V1, KEPT_PAGE_VISIBILITY_PATH_V1, type KeptPageArrangementV1,
} from '@happier-dev/protocol/widgets';

import { keptAreaFailure, useKeptPagesObservation } from './keptPagesObservation';

const noSubscription = () => () => undefined;

type Change = { kept: boolean } | { arrangement: KeptPageArrangementV1 | null };

export type KeepPage = Readonly<{
    kept: boolean;
    /** Whether it is kept is known (or could not be read). Until then a control waits instead of guessing. */
    settled: boolean;
    keep(): Promise<ActionExecuteResult>;
    takeOut(): Promise<ActionExecuteResult>;
    arrangement: KeptPageArrangementV1 | null;
    arrange(next: KeptPageArrangementV1 | null): Promise<ActionExecuteResult>;
    pending: boolean;
    failure: ActionExecuteFailure | null;
}>;

export function useKeepPage(input: Readonly<{
    serverId: string;
    sessionId: string;
    itemId: string;
    enabled: boolean;
}>): KeepPage {
    const { observation, binding } = useKeptPagesObservation(input.serverId, input.enabled);
    const instance = React.useMemo(() => buildKeptPageInstanceV1({
        serverId: observation?.surface.serverId ?? input.serverId, sessionId: input.sessionId, itemId: input.itemId,
    }), [input.serverId, input.sessionId, input.itemId, observation]);
    const target = React.useMemo(() => ({ observation, binding, instance, enabled: input.enabled }),
        [observation, binding, instance, input.enabled]);
    const currentTarget = React.useRef(target);
    currentTarget.current = target;
    const getEntry = React.useCallback(() => observation?.getSnapshot().entries.find(entry => entry.id === instance?.id),
        [instance, observation]);
    const subscribe = input.enabled && binding && observation ? observation.subscribe : noSubscription;
    const entry = React.useSyncExternalStore(subscribe, getEntry, getEntry);
    const getSettled = React.useCallback(() => observation?.getSnapshot().settled ?? false, [observation]);
    const settled = React.useSyncExternalStore(subscribe, getSettled, getSettled);
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const write = React.useRef<{ target: typeof target; promise: Promise<ActionExecuteResult> } | null>(null);
    const [status, setStatus] = React.useState<{ target: typeof target; pending: boolean; failure: ActionExecuteFailure | null; change?: Change } | null>(null);

    const change = React.useCallback((next: Change): Promise<ActionExecuteResult> => {
        if (!mounted.current || !target.enabled || !target.observation || !target.binding?.isCurrent() || currentTarget.current !== target) {
            return Promise.resolve(keptAreaFailure('widget_area_scope_retired'));
        }
        if (!target.instance) return Promise.resolve(keptAreaFailure('invalid_input'));
        if (write.current?.target === target) return write.current.promise;
        const { observation, instance } = target;
        setStatus({ target, pending: true, failure: null, change: next });
        const promise = (async (): Promise<ActionExecuteResult> => {
            await observation.whenRead();
            if (!mounted.current || currentTarget.current !== target || !target.binding?.isCurrent()) return keptAreaFailure('widget_area_scope_retired');
            const latest = observation.getSnapshot();
            if (latest.failure) return latest.failure;
            const existing = latest.entries.find(candidate => candidate.id === instance.id);
            const visibility = 'kept' in next;
            if (visibility && ((!existing && !next.kept) || existing?.kept === next.kept)) return { ok: true, result: null };
            if (!visibility && !existing && next.arrangement === null) return { ok: true, result: null };
            const surface = observation.surface;
            const bindings = visibility ? keptPageVisibilityBindingsV1(next.kept) : keptPageArrangementBindingsV1(next.arrangement);
            const update = () => observation.execute('widgets.item.inputs.set', {
                ref: { surface, instanceId: instance.id }, bindings,
                paths: [visibility ? KEPT_PAGE_VISIBILITY_PATH_V1 : KEPT_PAGE_ARRANGEMENT_PATH_V1],
            });
            let result = existing ? await update() : await observation.execute('widgets.item.add', {
                surface,
                instance: { ...instance, bindings: { ...keptPageVisibilityBindingsV1(visibility), ...bindings } },
            });
            // The first Keep and first arrangement can create the same entry on different devices.
            // Apply just the requested input to the winner of that create.
            if (!existing && !result.ok && result.errorCode === 'widget_instance_already_exists'
                && mounted.current && currentTarget.current === target && target.binding?.isCurrent()) {
                result = await update();
            }
            if (result.ok) await observation.refresh();
            return result;
        })().then(result => {
            if (write.current?.target === target) write.current = null;
            if (mounted.current && currentTarget.current === target && target.binding?.isCurrent()) {
                setStatus({ target, pending: false, failure: result.ok ? null : result });
            }
            return result;
        });
        write.current = { target, promise };
        return promise;
    }, [target]);

    const keep = React.useCallback(() => change({ kept: true }), [change]);
    const takeOut = React.useCallback(() => change({ kept: false }), [change]);
    const arrange = React.useCallback((arrangement: KeptPageArrangementV1 | null) => change({ arrangement }), [change]);
    const currentStatus = status?.target === target ? status : null;
    const optimistic = currentStatus?.change;
    const arrangement = optimistic && 'arrangement' in optimistic ? optimistic.arrangement : entry?.arrangement ?? null;
    return {
        kept: entry?.kept ?? false, settled, keep, takeOut, arrangement, arrange,
        pending: currentStatus?.pending ?? false, failure: currentStatus?.failure ?? null,
    };
}
