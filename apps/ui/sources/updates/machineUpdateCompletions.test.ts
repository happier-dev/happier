import { expect, it } from 'vitest';
import { buildThisComputerCliUpdateItem } from './items/buildMachineUpdateItems';

import {
    markUpdateCompletionsSeen,
    readUnseenUpdateCompletions,
    recordUpdateCompleted,
} from './updateCompletions';

it('keeps unseen update completions within the server account that started the update', () => {
    const accountA = { serverId: 'server-a', accountId: 'account-a' } as const;
    const accountB = { serverId: 'server-a', accountId: 'account-b' } as const;
    const item = buildThisComputerCliUpdateItem({
        machineId: 'studio', title: 'Happier CLI', task: { running: false, step: null, errorMessage: null },
        facts: { currentVersion: '0.2.13', latestVersion: '0.2.13', managed: true, updateCommand: null },
    })!;

    recordUpdateCompleted(accountA, item.id);
    markUpdateCompletionsSeen(accountB, [item]);

    expect(readUnseenUpdateCompletions({ ...accountA }).get(item.id)).toBe('done');
    expect(readUnseenUpdateCompletions(accountB).size).toBe(0);
});
