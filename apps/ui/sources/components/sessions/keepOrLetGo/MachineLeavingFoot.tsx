import { useEffect, useRef, type ReactNode } from 'react';

import { showLocalHistoryKeepSheet } from '@/components/machines/storage/LocalHistoryKeepSheet';
import { readLocalHistoryStatus, useMachineLocalHistory, useLocalHistoryDue } from '@/sync/domains/machines/storage/useMachineLocalHistory';
import { useMachineField } from '@/sync/store/hooks';
import { fireAndForget } from '@/utils/system/fireAndForget';

export default function MachineLeavingFoot(props: Readonly<{
    machineId: string;
    serverId: string;
    dueAt: number;
    render: (count: number | null, machineName: string | null, onReview?: () => void, onRetry?: () => void) => ReactNode;
}>) {
    const target = useMachineLocalHistory(props);
    const machineName = useMachineField(props.machineId, 'metadata', 'displayName', { serverId: props.serverId }) ?? null;
    const due = useLocalHistoryDue(target, props.dueAt);
    const rows = due.value?.rows;
    const review = useRef<AbortController | null>(null);
    useEffect(() => () => {
        review.current?.abort();
        review.current = null;
    }, [target.key]);
    if (!rows?.length) {
        if (due.failure || due.value?.incomplete) return props.render(null, machineName, undefined, due.retry);
        return target.offline && props.dueAt <= Date.now()
            ? props.render(null, machineName) : null;
    }
    return props.render(rows.length, machineName, () => {
        if (review.current) return;
        const controller = new AbortController();
        review.current = controller;
        fireAndForget(readLocalHistoryStatus({ ...target.key, signal: controller.signal }, {}).then(status => {
            if (controller.signal.aborted) return;
            showLocalHistoryKeepSheet({ rows, target, sources: status.ok ? status.value.sources : undefined, beginDueReview: due.beginReview, dueOnMachine: machineName });
        }).finally(() => { if (review.current === controller) review.current = null; }), { tag: 'LeavingFoot.localHistory' });
    }, due.value?.incomplete ? due.retry : undefined);
}
