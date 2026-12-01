import { useEffect, useRef, type ReactNode } from 'react';

import { showLocalHistoryKeepSheet } from '@/components/machines/storage/LocalHistoryKeepSheet';
import { readLocalHistoryStatus, useMachineLocalHistory, useLocalHistoryDue } from '@/sync/domains/machines/storage/useMachineLocalHistory';
import { useMachineField } from '@/sync/store/hooks';
import { fireAndForget } from '@/utils/system/fireAndForget';

export default function MachineLeavingFoot(props: Readonly<{
    machineId: string;
    serverId: string;
    render: (count: number | null, machineName: string | null, onReview?: () => void) => ReactNode;
}>) {
    const target = useMachineLocalHistory(props);
    const dueAt = useMachineField(props.machineId, 'daemonState', 'keptDueAtMs', { serverId: props.serverId });
    const machineName = useMachineField(props.machineId, 'metadata', 'displayName', { serverId: props.serverId });
    const due = useLocalHistoryDue(target, dueAt ?? null);
    const rows = due.value?.rows;
    const review = useRef<AbortController | null>(null);
    useEffect(() => () => {
        review.current?.abort();
        review.current = null;
    }, [target.key]);
    if (!rows?.length) {
        return target.offline && typeof dueAt === 'number' && dueAt <= Date.now()
            ? props.render(null, machineName) : null;
    }
    return props.render(rows.length, machineName, () => {
        if (review.current) return;
        const controller = new AbortController();
        review.current = controller;
        fireAndForget(readLocalHistoryStatus({ ...target.key, signal: controller.signal }, {}).then(status => {
            if (controller.signal.aborted) return;
            showLocalHistoryKeepSheet({ rows, target, sources: status.ok ? status.value.sources : undefined, onChanged: due.retry });
        }).finally(() => { if (review.current === controller) review.current = null; }), { tag: 'LeavingFoot.localHistory' });
    });
}
