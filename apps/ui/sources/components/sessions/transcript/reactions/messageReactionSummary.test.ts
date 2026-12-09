import { describe, expect, it } from 'vitest';
import type { OpenedMessageReactionV1 } from '@happier-dev/protocol/expressions/reactionsV1';

import { summarizeMessageReactions } from './messageReactionSummary';

const token = (seed: string) => `${seed.repeat(42).slice(0, 42)}A`;
const thumbsUp = { kind: 'unicode', emoji: '👍' } as const;
const rocket = { kind: 'unicode', emoji: '🚀' } as const;
const ship = {
  kind: 'pack_asset',
  packId: 'pack-a',
  assetId: 'ship',
  version: '3',
  label: 'ship-it',
} as const;
const fact = (
  actorId: string,
  reaction: OpenedMessageReactionV1['reaction'],
  seed: string,
): OpenedMessageReactionV1 => ({
  actorId,
  reaction,
  equalityToken: token(seed),
});

describe('summarizeMessageReactions', () => {
  it('groups one pill per expression in first-seen order with the viewer token and every reactor', () => {
    const summary = summarizeMessageReactions(
      [
        fact('ari', rocket, 'a'),
        fact('me', thumbsUp, 'b'),
        fact('sam', thumbsUp, 'c'),
        // A pack emoji is the same expression across label changes: equality is pack + asset + version.
        fact('mika', ship, 'd'),
        fact('sam', { ...ship, label: 'ship' }, 'e'),
      ],
      'me',
      null,
    );
    expect(
      summary.map((pill) => [
        pill.key,
        pill.count,
        pill.viewerToken,
        pill.actorIds,
      ]),
    ).toEqual([
      ['unicode:🚀', 1, null, ['ari']],
      ['unicode:👍', 2, token('b'), ['me', 'sam']],
      [`pack_asset:${JSON.stringify(['pack-a', 'ship', '3'])}`, 2, null, ['mika', 'sam']],
    ]);
  });

  it('shows an in-flight add before the server answers and hides an in-flight removal', () => {
    const settled = [fact('me', thumbsUp, 'b'), fact('sam', thumbsUp, 'c')];
    const removing = summarizeMessageReactions(settled, 'me', {
      key: 'unicode:👍',
      operation: 'remove',
    });
    expect(
      removing.map((pill) => [pill.key, pill.count, pill.viewerToken]),
    ).toEqual([['unicode:👍', 1, null]]);
    const adding = summarizeMessageReactions(settled, 'me', {
      key: 'unicode:🚀',
      operation: 'add',
      reaction: rocket,
    });
    expect(adding.map((pill) => [pill.key, pill.count, pill.mine])).toEqual([
      ['unicode:👍', 2, true],
      ['unicode:🚀', 1, true],
    ]);
  });

  it('drops a pill whose only reactor is the viewer removing it', () => {
    expect(
      summarizeMessageReactions([fact('me', rocket, 'a')], 'me', {
        key: 'unicode:🚀',
        operation: 'remove',
      }),
    ).toEqual([]);
  });
});
