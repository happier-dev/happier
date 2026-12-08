import * as React from 'react';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { createServerFetchForActiveServer } from '@/sync/http/client';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import {
    ACCOUNT_MACHINE_DRIVE_REACH_PATH_V1,
    bindMachineDriveReachPathV1,
    MachineDriveReachMachineReadV1Schema,
    MachineDriveReachReadV1Schema,
    type MachineReachV1,
} from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';

type Reach = Readonly<{ rule: MachineReachV1; override: MachineReachV1 | null; accountDefault?: MachineReachV1 }>;
type ReachView = Readonly<{ data: Reach | null; busy: boolean; failed: boolean }>;
const loading: ReachView = { data: null, busy: true, failed: false };

export function useMachineDriveReach(machineId?: string) {
    const { serverId, generation } = useActiveServerSnapshot();
    const account = useActiveServerAccountScopeLifetime();
    const path = machineId === undefined ? ACCOUNT_MACHINE_DRIVE_REACH_PATH_V1 : bindMachineDriveReachPathV1(machineId);
    const schema = machineId === undefined ? MachineDriveReachReadV1Schema : MachineDriveReachMachineReadV1Schema;
    const request = React.useMemo(() => createServerFetchForActiveServer({ serverId, generation }), [serverId, generation]);
    const [view, setView] = React.useState<ReachView>(loading);
    const lifetime = React.useRef<AbortController | null>(null);

    const change = React.useCallback(async (signal: AbortSignal, rule?: MachineReachV1 | null) => {
        setView(previous => ({ ...previous, busy: true, failed: false }));
        try {
            const response = await request(path, rule === undefined ? { signal } : {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ rule }), signal,
            });
            if (!response.ok) throw new Error('Machine reach request failed');
            const data = schema.parse(await response.json());
            if (!signal.aborted) setView({ data, busy: false, failed: false });
        } catch {
            if (!signal.aborted) setView(previous => ({ ...previous, busy: false, failed: true }));
        }
    }, [path, request, schema]);

    React.useEffect(() => {
        if (!account) return;
        const controller = new AbortController();
        const retirement = account.onRetire(() => controller.abort());
        lifetime.current = controller;
        setView(loading);
        void change(controller.signal);
        return () => {
            retirement.dispose();
            controller.abort();
            lifetime.current = null;
        };
    }, [account, change]);

    const retry = React.useCallback(() => {
        if (lifetime.current) void change(lifetime.current.signal);
    }, [change]);
    const update = React.useCallback((rule: MachineReachV1 | null) => {
        if (!view.data || view.busy || !lifetime.current) return;
        void change(lifetime.current.signal, rule);
    }, [view.data, view.busy, change]);
    return { ...(account ? view : loading), retry, update };
}
