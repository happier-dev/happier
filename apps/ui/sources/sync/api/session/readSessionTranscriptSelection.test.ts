import { expect, it } from 'vitest';

import { readSessionTranscriptSelection } from './readSessionTranscriptSelection';

const makeRow = (seq: number) => ({
    id: `message-${seq}`,
    seq,
    createdAt: seq,
    localId: null,
    messageRole: 'user',
    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `Prompt ${seq}` } } },
});

it('opens selected transcript rows and rejects a neighboring row when a sequence is missing', async () => {
    const found = await readSessionTranscriptSelection({
        sessionId: 's1',
        seqs: [4, 8],
        encryptionMode: 'plain',
        request: async path => {
            const query = new URL(path, 'https://test.invalid').searchParams;
            if (query.has('messageSeq')) return Response.json({ messages: [makeRow(99)], hasMore: true });
            expect(query.get('limit')).toBe('1');
            return Response.json({ messages: [makeRow(query.get('beforeSeq') === '5' ? 4 : 7)], hasMore: false });
        },
        getSessionEncryption: () => null,
        shouldContinue: () => true,
    });
    expect(found).toMatchObject([{ seq: 4, kind: 'user-text', text: 'Prompt 4' }]);
});

it('reads exact sequences on a Home that supports selection', async () => {
    const paths: string[] = [];
    const found = await readSessionTranscriptSelection({
        sessionId: 's1',
        seqs: [4],
        encryptionMode: 'plain',
        request: async path => {
            paths.push(path);
            return Response.json({ messages: [makeRow(4)], hasMore: false, selectedMessageSeq: 4 });
        },
        getSessionEncryption: () => null,
        shouldContinue: () => true,
    });
    expect(found).toMatchObject([{ seq: 4, kind: 'user-text', text: 'Prompt 4' }]);
    expect(paths.map(path => new URL(path, 'https://test.invalid').searchParams.get('messageSeq'))).toEqual(['4']);
});
