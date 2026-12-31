import { expect, it } from 'vitest';
import { answerReader } from '../../json/storedReadSchema.js';
import { buildSessionMessagesPath, SessionMessagesPageV1Schema } from './sessionMessagesPageV1.js';

it('encodes an exact message selector on the existing scoped path without paging operands', () => {
  const input = { sessionId: 'session/1', scope: 'sidechain' as const, sidechainId: 'child',
    roles: ['agent'] as const, messageId: 'message/3', limit: 20 };
  const url = new URL(buildSessionMessagesPath(input), 'https://home.test');
  expect(url.pathname).toBe('/v1/sessions/session%2F1/messages');
  expect(Object.fromEntries(url.searchParams)).toEqual({ scope: 'sidechain', sidechainId: 'child',
    roles: 'agent', messageId: 'message/3' });
  const external = { ...input, projection: 'externalShareableV1' as const };
  expect(() => buildSessionMessagesPath(external)).toThrow();
});

it('rejects invalid row identities and cursors at the shared wire owner', () => {
  const row = { id: 'm1', seq: 1, content: { t: 'plain', v: {} }, createdAt: 1 };
  expect(SessionMessagesPageV1Schema.safeParse({ messages: [{ ...row, seq: 1.5 }] }).success).toBe(false);
  expect(SessionMessagesPageV1Schema.safeParse({ messages: [{ ...row, id: '' }] }).success).toBe(false);
  expect(SessionMessagesPageV1Schema.safeParse({ messages: [row], nextAfterSeq: -1 }).success).toBe(false);
  expect(SessionMessagesPageV1Schema.safeParse({ messages: [{ ...row, createdAt: Infinity }] }).success).toBe(false);
});

it('leaves unfamiliar reaction entries out of an answer and retains known reactions', () => {
  const known = {
    targetKind: 'session_message', targetId: 'm1', actorId: 'account', equalityToken: 'A'.repeat(43),
    encryptedPayload: { t: 'plain', v: { kind: 'unicode', emoji: '👍' } },
  };
  const future = { ...known, encryptedPayload: { t: 'plain', v: { kind: 'future_reaction' } } };
  const row = {
    id: 'm1', seq: 1, content: { t: 'plain', v: {} }, createdAt: 1,
    reactions: [future, { ...known, futureHint: true }],
  };
  const answer = { messages: [row] };
  expect(SessionMessagesPageV1Schema.safeParse(answer).success).toBe(false);
  expect(answerReader(SessionMessagesPageV1Schema).parse(answer).messages[0]?.reactions).toEqual([known]);
});

it('requests detached output for unprojected pages and both exact selectors', () => {
  const input = { sessionId: 's1', scope: 'all', includeToolOutput: true } as const;
  for (const selection of [{ beforeSeq: 3 }, { messageSeq: 2 }, { messageId: 'm1' }]) {
    const url = new URL(buildSessionMessagesPath({ ...input, ...selection }), 'https://home.test');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      scope: 'all', includeToolOutput: 'true',
      ...Object.fromEntries(Object.entries(selection).map(([name, value]) => [name, String(value)])),
    });
  }
  expect(() => buildSessionMessagesPath({ ...input, projection: 'externalShareableV1' })).toThrow();
});
