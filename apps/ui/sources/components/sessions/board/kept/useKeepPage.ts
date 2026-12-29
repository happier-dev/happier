import * as React from 'react';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildKeptPageInstanceV1, keptPageVisibilityBindingsV1, KEPT_PAGE_VISIBILITY_PATH_V1 } from '@happier-dev/protocol/widgets';

import { keptAreaFailure, useKeptPagesObservation } from './keptPagesObservation';

const noSubscription = () => () => undefined;

export type KeepPage = Readonly<{
    kept: boolean;
    /** Whether it is kept is known (or could not be read). Until then a control waits instead of guessing. */
    settled: boolean;
    keep(): Promise<ActionExecuteResult>;
    takeOut(): Promise<ActionExecuteResult>;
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
    const getKept = React.useCallback(() => observation?.getSnapshot().entries.some(entry => entry.id === instance?.id && entry.kept) ?? false,
        [instance, observation]);
    const kept = React.useSyncExternalStore(input.enabled && binding && observation ? observation.subscribe : noSubscription, getKept, getKept);
    const getSettled = React.useCallback(() => observation?.getSnapshot().settled ?? false, [observation]);
    const settled = React.useSyncExternalStore(input.enabled && binding && observation ? observation.subscribe : noSubscription, getSettled, getSettled);
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const write = React.useRef<{ target: typeof target; promise: Promise<ActionExecuteResult> } | null>(null);
    const [status, setStatus] = React.useState<{ target: typeof target; pending: boolean; failure: ActionExecuteFailure | null } | null>(null);

    const change = React.useCallback((kept: boolean): Promise<ActionExecuteResult> => {
        if (!mounted.current || !target.enabled || !target.observation || !target.binding?.isCurrent() || currentTarget.current !== target) {
            return Promise.resolve(keptAreaFailure('widget_area_scope_retired'));
        }
        if (!target.instance) return Promise.resolve(keptAreaFailure('invalid_input'));
        if (write.current?.target === target) return write.current.promise;
        const { observation, instance } = target;
        setStatus({ target, pending: true, failure: null });
        const promise = (async (): Promise<ActionExecuteResult> => {
            await observation.whenRead();
            if (!mounted.current || currentTarget.current !== target || !target.binding?.isCurrent()) return keptAreaFailure('widget_area_scope_retired');
            const latest = observation.getSnapshot();
            if (latest.failure) return latest.failure;
            const entry = latest.entries.find(candidate => candidate.id === instance.id);
            if ((!entry && !kept) || entry?.kept === kept) return { ok: true, result: null };
            const surface = observation.surface;
            const result = entry
                ? await observation.execute('widgets.item.inputs.set', {
                    ref: { surface, instanceId: instance.id }, bindings: keptPageVisibilityBindingsV1(kept),
                    paths: [KEPT_PAGE_VISIBILITY_PATH_V1],
                })
                : await observation.execute('widgets.item.add', { surface, instance });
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

    const keep = React.useCallback(() => change(true), [change]);
    const takeOut = React.useCallback(() => change(false), [change]);
    return { kept, settled, keep, takeOut, pending: status?.target === target && status.pending, failure: status?.target === target ? status.failure : null };
}
