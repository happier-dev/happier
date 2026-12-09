import * as React from 'react';

import { useSettingMutable } from '@/sync/domains/state/storage';

type UseContextBarSelectionArgs = Readonly<{
    selectionKey: string;
    defaultMachineId?: string | null;
    machineScope?: Readonly<{
        serverId: string | null;
        machineIds: readonly string[];
        resolveDefault: () => string | null;
    }>;
    defaultWorkspacePath?: string | null;
}>;

type StoredContextSelection = Readonly<{
    machineId?: string | null;
    workspacePath?: string | null;
}>;

function readStoredSelection(
    selectionsByKey: Record<string, StoredContextSelection> | null | undefined,
    selectionKey: string,
): StoredContextSelection | null {
    if (!selectionKey) return null;
    const stored = selectionsByKey?.[selectionKey];
    return stored && typeof stored === 'object' ? stored : null;
}

export function useContextBarSelection(args: UseContextBarSelectionArgs) {
    const [contextSelectionsV1, setContextSelectionsV1] = useSettingMutable('contextSelectionsV1');
    const storedSelection = readStoredSelection(contextSelectionsV1?.selectionsByKey, args.selectionKey);
    const storedMachineId = storedSelection?.machineId ?? null;
    const storedWorkspacePath = storedSelection?.workspacePath ?? null;
    const defaultWorkspacePath = args.defaultWorkspacePath ?? '';

    const [unscopedMachineId, setMachineIdState] = React.useState<string | null>(
        () => storedMachineId ?? args.defaultMachineId ?? null,
    );
    const [workspacePath, setWorkspacePathState] = React.useState<string>(
        () => storedWorkspacePath ?? defaultWorkspacePath,
    );

    const { machineScope, selectionKey } = args;
    const scoped = machineScope !== undefined;
    const scopeServerId = machineScope?.serverId ?? null;
    const [scopedMachine, setScopedMachine] = React.useState<{
        selectionKey: string;
        serverId: string | null;
        storedId: string | null;
        id: string;
    } | null>(null);
    let machineId = unscopedMachineId;
    if (machineScope) {
        const { serverId, machineIds, resolveDefault } = machineScope;
        const stored = storedMachineId && machineIds.includes(storedMachineId) ? storedMachineId : null;
        const current = scopedMachine?.selectionKey === selectionKey && scopedMachine.serverId === serverId
            ? scopedMachine
            : null;
        const retained = current && machineIds.includes(current.id) ? current.id : null;
        // A saved preference arriving in settings can change the choice. A machine
        // returning to the inventory leaves a valid selection and its sign-in in place.
        const updatedPreference = current?.storedId !== storedMachineId ? stored : null;
        machineId = updatedPreference ?? retained ?? stored ?? resolveDefault();
        if (scopedMachine !== current || machineId !== (current?.id ?? null)
            || (current && current.storedId !== storedMachineId)) {
            setScopedMachine(machineId === null ? null : { selectionKey, serverId, storedId: storedMachineId, id: machineId });
        }
    }

    React.useEffect(() => {
        if (!scoped) setMachineIdState(storedMachineId ?? args.defaultMachineId ?? null);
    }, [args.defaultMachineId, scoped, storedMachineId]);

    React.useEffect(() => {
        setWorkspacePathState(storedWorkspacePath ?? defaultWorkspacePath);
    }, [defaultWorkspacePath, storedWorkspacePath]);

    const persistSelection = React.useCallback((nextSelection: StoredContextSelection) => {
        const normalizedSelection = {
            machineId: nextSelection.machineId ?? null,
            workspacePath: nextSelection.workspacePath ?? null,
        };
        const currentSelection = readStoredSelection(contextSelectionsV1?.selectionsByKey, args.selectionKey);
        if (
            (currentSelection?.machineId ?? null) === normalizedSelection.machineId
            && (currentSelection?.workspacePath ?? null) === normalizedSelection.workspacePath
        ) {
            return;
        }
        setContextSelectionsV1({
            v: 1,
            selectionsByKey: {
                ...(contextSelectionsV1?.selectionsByKey ?? {}),
                [args.selectionKey]: normalizedSelection,
            },
        });
    }, [args.selectionKey, contextSelectionsV1?.selectionsByKey, setContextSelectionsV1]);

    const setMachineId = React.useCallback((nextMachineId: string | null) => {
        if (machineId === nextMachineId && (!scoped || storedMachineId === nextMachineId)) {
            return;
        }
        if (scoped) {
            setScopedMachine(nextMachineId === null
                ? null
                : { selectionKey, serverId: scopeServerId, storedId: storedMachineId, id: nextMachineId });
        } else {
            setMachineIdState(nextMachineId);
        }
        persistSelection({
            machineId: nextMachineId,
            workspacePath,
        });
    }, [machineId, persistSelection, scoped, scopeServerId, selectionKey, storedMachineId, workspacePath]);

    const setWorkspacePath = React.useCallback((nextWorkspacePath: string) => {
        if (workspacePath === nextWorkspacePath) {
            return;
        }
        setWorkspacePathState(nextWorkspacePath);
        persistSelection({
            machineId,
            workspacePath: nextWorkspacePath,
        });
    }, [machineId, persistSelection, workspacePath]);

    return {
        machineId,
        setMachineId,
        workspacePath,
        setWorkspacePath,
    };
}
