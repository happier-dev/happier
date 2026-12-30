import * as React from 'react';

import { listMachineFileBrowserDirectoryEntries } from '@/sync/domains/input/machineFileBrowser';

type MachineFolderListing = Awaited<ReturnType<typeof listMachineFileBrowserDirectoryEntries>>;

/** What a folder on a Machine holds, read once per folder through the path browser's own owner; null until it answers. */
export function useMachineFolderListing(input: Readonly<{
    machineId: string | null;
    serverId: string | null;
    path: string | null;
    selection?: object | null;
}>): MachineFolderListing | null {
    const { machineId, serverId, path, selection } = input;
    const [observed, setObserved] = React.useState<Readonly<{ key: string; selection: typeof selection; listing: MachineFolderListing }> | null>(null);
    const key = machineId && serverId && path ? `${serverId}\n${machineId}\n${path}` : null;

    React.useEffect(() => {
        if (!key || !machineId || !path) return;
        const controller = new AbortController();
        void listMachineFileBrowserDirectoryEntries({
            machineId, serverId, directoryPath: path, includeFiles: true, signal: controller.signal,
        }).then((listing) => {
            if (!controller.signal.aborted) setObserved({ key, selection, listing });
        }, () => undefined);
        return () => controller.abort();
    }, [key, machineId, path, selection, serverId]);

    return key && observed?.key === key && observed.selection === selection ? observed.listing : null;
}
