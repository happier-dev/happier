import * as React from 'react';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import {
    ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1,
    ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
    MACHINE_DRIVE_REACH_GET_ACTION_ID_V1,
    MACHINE_DRIVE_REACH_SET_ACTION_ID_V1,
    MachineDriveReachMachineReadV1Schema,
    MachineDriveReachReadV1Schema,
    type MachineReachV1,
} from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';

type Reach = Readonly<{ rule: MachineReachV1; override: MachineReachV1 | null; accountDefault?: MachineReachV1 }>;
type ReachView = Readonly<{ data: Reach | null; busy: boolean; failed: boolean }>;
const loading: ReachView = { data: null, busy: true, failed: false };

export function useMachineDriveReach(machineId?: string) {
    const account = useActiveServerAccountScopeLifetime();
    const schema = machineId === undefined ? MachineDriveReachReadV1Schema : MachineDriveReachMachineReadV1Schema;
    const [view, setView] = React.useState<ReachView>(loading);
    const lifetime = React.useRef<AbortController | null>(null);

    const change = React.useCallback(async (signal: AbortSignal, rule?: MachineReachV1 | null) => {
        if (!account) return;
        const execute = scopedHomeActionExecutor(account.scope);
        setView(previous => ({ ...previous, busy: true, failed: false }));
        try {
            const context = { surface: 'ui' as const, authority: 'present_user' as const, signal };
            const result = machineId === undefined
                ? (rule === undefined
                    ? await execute(ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, {}, context)
                    : await execute(ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1, { rule }, context))
                : (rule === undefined
                    ? await execute(MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, { machineId }, context)
                    : await execute(MACHINE_DRIVE_REACH_SET_ACTION_ID_V1, { machineId, rule }, context));
            if (signal.aborted || !account.isCurrent()) return;
            if (!result.ok) throw new Error('Machine reach request failed');
            const data = schema.parse(result.result);
            if (!signal.aborted && account.isCurrent()) setView({ data, busy: false, failed: false });
        } catch {
            if (!signal.aborted && account.isCurrent()) setView(previous => ({ ...previous, busy: false, failed: true }));
        }
    }, [account, machineId, schema]);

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
