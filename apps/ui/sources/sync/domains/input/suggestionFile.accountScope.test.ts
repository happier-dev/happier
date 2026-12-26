import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { FILESYSTEM_BROWSER_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { createDeferred } from '@/dev/testkit';

// The Home's HTTP answers and its Machine are the boundary; composer, cache, credential binding and DTOs stay real.
const listFilesOnMachine = vi.fn<(accountId: string) => unknown>();
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { searchFiles, fileSearchCache } = await import('./suggestionFile');

beforeEach(async () => {
    await harness.reset();
    fileSearchCache.clearCache();
    listFilesOnMachine.mockReset();
});

describe('composer file suggestions addressed to another Home', () => {
    it('uses the addressed credential Account and retires its pending/cache results when that credential changes', async () => {
        await harness.addHome({ name: 'Foreground A', serverUrl: 'https://suggestions-a.test', accountId: 'account-a' });
        const serverId = await harness.addHome({ name: 'Selected B', serverUrl: 'https://suggestions-b.test', serverIdentityId: 'srv_suggestions_b', accountId: 'account-b', active: false, currentAccount: true });
        const scope = { serverId, machineId: 'same-machine', rootPath: '/repo' };
        const answerFileLists = (accountId: string) => answerExternalActionAccountForHome(harness, serverId, {
            actionId: FILESYSTEM_BROWSER_ACTION_IDS_V1.listFiles, machineId: scope.machineId, tokenEpoch: 0,
            execute: () => listFilesOnMachine(accountId),
        });
        await answerFileLists('account-b');
        const entered = createDeferred<void>();
        const release = createDeferred<{ ok: true; paths: string[]; truncated: false }>();
        listFilesOnMachine.mockImplementationOnce(() => {
            entered.resolve();
            return release.promise;
        });
        const pending = searchFiles(scope, '', { limit: 50 });
        // Attach the rejection observer before credential retirement.
        const rejected = expect(pending).rejects.toMatchObject({ code: 'WORKSPACE_FILE_SEARCH_UNAVAILABLE' });
        try {
            await entered.promise;
            await harness.switchAccount(serverId, 'replacement-b', { currentAccount: true });
        } finally {
            release.resolve({ ok: true, paths: ['old-b.ts'], truncated: false });
        }
        await rejected;
        await answerFileLists('replacement-b');
        listFilesOnMachine.mockReturnValue({ ok: true, paths: ['new-b.ts'], truncated: false });
        expect((await searchFiles(scope, '', { limit: 50 })).items.map(item => item.fullPath)).toEqual(['new-b.ts']);
        await searchFiles(scope, '', { limit: 50 });
        expect(listFilesOnMachine.mock.calls).toEqual([['account-b'], ['replacement-b']]);
    });
});
