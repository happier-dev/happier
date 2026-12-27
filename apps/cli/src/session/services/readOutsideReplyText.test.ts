import { expect, it } from 'vitest';
import { selectOutsideReplyText } from './readOutsideReplyText';

const user = (text: string, createdAtMs?: number) => ({ createdAtMs, raw: { role: 'user', content: { type: 'text', text } } });
const agent = (message: string) => ({ raw: { role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'message', message } } } });

it('reads the last answer to the asked message, across pages and past a later message', async () => {
  const conversation = [user('earlier'), agent('earlier answer'), user('request_local_id="asked-1"\nWhat is it?'),
    agent('Looking'), agent('It is blue.'), user('request_local_id="asked-2"\nThanks'), agent('You are welcome.')];
  // Newest first, two at a time, as the running Session hands them out.
  const page = async (cursor: string | null) => {
    const end = cursor === null ? conversation.length : Number(cursor);
    const start = Math.max(0, end - 2);
    return { items: conversation.slice(start, end), nextCursor: String(start), hasMore: start > 0 };
  };
  expect(await selectOutsideReplyText('asked-1', page)).toBe('It is blue.');
  expect(await selectOutsideReplyText('asked-2', page)).toBe('You are welcome.');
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
    user('request_local_id="asked-1"\nWhat is it?'),
    ...(ownAnswer ? [agent(ownAnswer)] : []),
    peer,
  ];

  await expect(selectOutsideReplyText('asked-1', async () => ({ items }))).resolves.toBe(ownAnswer);
});
