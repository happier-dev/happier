import * as React from 'react';
import type { WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop';
import { admitWidgetEntityMovement, widgetEntitySourceRef, type WidgetEntityMovementAdmission, type WidgetEntityMovementPort } from '@/sync/ops/actions/widgetEntityMovement';
import type { EntityDropEffectV1 } from '@happier-dev/protocol/plugins/ui';

/** One read-only projection per mounted destination surface; pointer frames never trigger reads. */
export function useWidgetMovementAdmission(surface: WidgetSurfaceRefV1 | null, basis: unknown, port?: WidgetEntityMovementPort) {
    const runtime = useEntityDragDropRuntime();
    const item = React.useSyncExternalStore(runtime.subscribe, () => runtime.getSnapshot().phase === 'carrying' ? runtime.getSnapshot().item : null, () => null);
    const ref = item ? widgetEntitySourceRef(item) : null;
    const key = ref && surface ? JSON.stringify({ ref, surface }) : null;
    const pending = React.useRef<Promise<void> | undefined>(undefined);
    const [current, setCurrent] = React.useState<Readonly<{ key: string; basis: unknown; admission: WidgetEntityMovementAdmission; finish: () => void }> | null>(null);
    React.useEffect(() => {
        if (!key || !ref || !surface) return;
        const abort = new AbortController();
        setCurrent(null);
        let resolveRead: () => void;
        const settled = new Promise<void>(resolve => { resolveRead = resolve; });
        pending.current = settled;
        const finish = () => {
            if (pending.current === settled) pending.current = undefined;
            resolveRead();
        };
        const publish = (admission: WidgetEntityMovementAdmission) => {
            if (!abort.signal.aborted) setCurrent({ key, basis, admission, finish });
        };
        const read = port ? port.readAdmission(ref, surface, abort.signal)
            : import('@/sync/ops/actions/defaultActionExecutor').then(module => module.readDefaultWidgetMovementAdmission(ref, surface, abort.signal));
        void read.then(publish, () => publish({ status: 'refused', code: 'widget_admission_unavailable' }));
        return () => { abort.abort(); finish(); };
    }, [key, basis, port]);
    React.useEffect(() => {
        runtime.refresh();
        current?.finish();
    }, [runtime, current]);
    const admission = current?.key === key && current.basis === basis ? current.admission : null;
    const admit = React.useCallback((effect: EntityDropEffectV1) => admitWidgetEntityMovement(effect, admission), [admission]);
    const waitForAdmission = React.useCallback(() => pending.current, []);
    return { admit, waitForAdmission, sourceRef: admission?.ref ?? null, sourceItem: admission?.sourceItem };
}
