import * as React from 'react';

import { listMachineFileBrowserDirectoryEntries } from '@/sync/domains/input/machineFileBrowser';

type MachineFolderListing = Awaited<ReturnType<typeof listMachineFileBrowserDirectoryEntries>>;

/** What a folder on a Machine holds, read once per folder through the path browser's own owner; null until it answers. */
export function useMachineFolderListing(input: Readonly<{
    machineId: string | null;
    serverId: string | null;
    path: string | null;
}>): MachineFolderListing | null {
    const { machineId, serverId, path } = input;
    const [observed, setObserved] = React.useState<Readonly<{ key: string; listing: MachineFolderListing }> | null>(null);
    const key = machineId && serverId && path ? `${serverId}\n${machineId}\n${path}` : null;

    React.useEffect(() => {
        if (!key || !machineId || !path) return;
        const controller = new AbortController();
        void listMachineFileBrowserDirectoryEntries({
            machineId, serverId, directoryPath: path, includeFiles: true, signal: controller.signal,
        }).then((listing) => {
            if (!controller.signal.aborted) setObserved({ key, listing });
        }, () => undefined);
        return () => controller.abort();
    }, [key, machineId, path, serverId]);

    return key && observed?.key === key ? observed.listing : null;
}
