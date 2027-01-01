import { renderSessionInputContextPromptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { expect, it } from 'vitest';
import { selectOutsideCommittedReply, selectOutsideReplyText } from './readOutsideReplyText';

const user = (text: string, createdAtMs?: number) => ({ createdAtMs, raw: { role: 'user', content: { type: 'text', text } } });
const agent = (message: string) => ({ raw: { role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'message', message } } } });

const request = (localId: string, text: string) => user(renderSessionInputContextPromptV1({
  inputProvenance: { v: 1, kind: 'legacyUnknown' },
  replyObligation: { sessionId: 'requesting-session', requestLocalId: localId, mode: 'wait' },
  transformedUserText: text,
}));

it('reads the last answer to the asked message, across pages and past a later message', async () => {
  const conversation = [user('earlier'), agent('earlier answer'), request('a', 'What is it?'),
    agent('Looking'), agent('It is blue.'), request('ab', 'Thanks'), agent('You are welcome.'),
    user('I saw request_local_id="a" in the log.'), agent('That was a log line.')];
  // Newest first, two at a time, as the running Session hands them out.
  const page = async (cursor: string | null) => {
    const end = cursor === null ? conversation.length : Number(cursor);
    const start = Math.max(0, end - 2);
    return { items: conversation.slice(start, end), nextCursor: String(start), hasMore: start > 0 };
  };
  expect(await selectOutsideReplyText('a', page)).toBe('It is blue.');
  expect(await selectOutsideReplyText('ab', page)).toBe('You are welcome.');
  expect(await selectOutsideReplyText('never-asked', page)).toBeNull();
});

it('stops at the first message from before the asked one when the Agent did not keep the id', async () => {
  const pages: Record<string, { items: (ReturnType<typeof user> | ReturnType<typeof agent>)[]; nextCursor: string; hasMore: boolean }> = {
    newest: { items: [user('earlier', 90), agent('earlier answer'), user('What is it?', 110), agent('It is blue.')], nextCursor: 'old', hasMore: true },
  };
  // Reading any older page fails: there is none.
  const page = async (cursor: string | null) => pages[cursor ?? 'newest']!;
  expect(await selectOutsideReplyText('asked-1', page, 100)).toBeNull();
});

it.each([
  { name: 'keeps the Agent answer before a peer message', ownAnswer: 'It is blue.' },
  { name: 'returns no answer when only a peer spoke', ownAnswer: null },
])('$name', async ({ ownAnswer }) => {
  const peer = { raw: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: {
    type: 'message', message: 'A teammate reported green.', peer: { name: 'teammate', handback: false },
  } } } };
  const items = [
    request('asked-1', 'What is it?'),
    ...(ownAnswer ? [agent(ownAnswer)] : []),
    peer,
  ];

  await expect(selectOutsideReplyText('asked-1', async () => ({ items }))).resolves.toBe(ownAnswer);
});

it('recognizes the exact encoded identifier in the issued reply context', async () => {
  const localId = 'id<"quoted">';
  const items = [request(localId, 'What is it?'), agent('It is blue.')];
  await expect(selectOutsideReplyText(localId, async () => ({ items }))).resolves.toBe('It is blue.');
});

it('reads the final answer in a committed Direct Turn with ordinary initial input and steering', async () => {
  const turn = { startedAt: 100, terminalAt: 150 };
  const earlierAnswer = { ...agent('An earlier answer'), createdAtMs: 99 };
  const firstInput = user('Start work', 110);
  const progress = { ...agent('First thought'), createdAtMs: 120 };
  const steer = user('Actually use blue', 135);
  const answer = { ...agent('It is blue.'), createdAtMs: 140 };
  const laterInput = user('A different Turn', 160);
  const laterAnswer = { ...agent('A different answer'), createdAtMs: 165 };
  const read = (items: (ReturnType<typeof user> | ReturnType<typeof agent>)[]) =>
    selectOutsideCommittedReply(turn, async () => ({ items }));

  await expect(read([earlierAnswer, firstInput, laterInput, laterAnswer])).resolves.toBeNull();
  await expect(read([earlierAnswer, firstInput, progress, steer, answer, laterInput, laterAnswer])).resolves.toBe('It is blue.');
});
