import { afterEach, expect, it } from 'vitest';

import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';

import { expressionRecentsState, readExpressionRecents, recordExpressionRecent } from './expressionRecents';

const alice = { serverId: 'home-a', accountId: 'alice' } as const;
const bob = { serverId: 'home-a', accountId: 'bob' } as const;
const privateEmoji = {
  kind: 'pack_asset',
  packId: 'alice-private-pack',
  assetId: 'secret',
  version: '1',
  label: 'project-codename',
} as const;

afterEach(() => {
  // Leave no device history behind for the next test.
  for (const scope of [alice, bob]) expressionRecentsState.remove(serverAccountScopeKeySuffix(scope));
});

it('keeps a private pack pick in the picking Account history only', () => {
  recordExpressionRecent(alice, privateEmoji);
  recordExpressionRecent(alice, { kind: 'unicode', emoji: '🎉' });
  expect(readExpressionRecents(alice)).toEqual([{ kind: 'unicode', emoji: '🎉' }, privateEmoji]);
  expect(readExpressionRecents(bob)).toEqual([]);
  expect(readExpressionRecents({ ...alice, serverId: 'home-b' })).toEqual([]);
});
