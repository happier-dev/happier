import { FilesystemListDirectoryInputSchema, FilesystemListDirectoryOutputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';

import { answerExternalActionAccountForHome } from './externalActionAccountHttpBoundary';
import type { HomeGovernanceHarness } from './homeGovernanceHarness';
import { loadSyncSingletonForTests } from './syncSingletonLoader';

export type FolderListingRequestForTests = ReturnType<typeof FilesystemListDirectoryInputSchema.parse>;
export type FolderListingForTests = ReturnType<typeof FilesystemListDirectoryOutputSchema.parse>;

/**
 * A signed-in Home whose Machines answer the folder Action with the test's own daemon listing. The App reads a folder
 * through that Action, so a tree needs the Home's Action HTTP as well as the daemon; admission and decoding stay real.
 */
export async function addFolderListingHomeForTests(homes: HomeGovernanceHarness, params: Readonly<{
    serverIdentityId: string;
    machineIds: readonly [string, ...string[]];
    active?: boolean;
    list: (request: Readonly<{ serverId: string; machineId: string; payload: FolderListingRequestForTests }>) =>
        Promise<FolderListingForTests>;
}>): Promise<string> {
    const { serverIdentityId, machineIds: [machineId, ...others] } = params;
    // The folder Action asks the App's sync owner for its Machine before it reaches the daemon.
    await loadSyncSingletonForTests();
    const serverId = await homes.addHome({ name: serverIdentityId, serverIdentityId, currentAccount: true, accountId: 'folder-reader',
        serverUrl: `https://${serverIdentityId.replaceAll('_', '-')}.test`, active: params.active ?? true });
    await answerExternalActionAccountForHome(homes, serverId, {
        machineId, additionalMachines: others.map(id => ({ machineId: id })),
        actionId: 'daemon.filesystem.listDirectory', tokenEpoch: 0,
        execute: async (input, { target }) => FilesystemListDirectoryOutputSchema.parse(await params.list({
            serverId: serverIdentityId, machineId: target.machineId, payload: FilesystemListDirectoryInputSchema.parse(input) })),
    });
    return serverId;
}
