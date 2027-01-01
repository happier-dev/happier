import { expect, it } from 'vitest';

import { readSessionTranscriptSelection } from './readSessionTranscriptSelection';

it('opens selected transcript rows and rejects a neighboring row when a sequence is missing', async () => {
    const makeRow = (seq: number) => ({
        id: `message-${seq}`,
        seq,
        createdAt: seq,
        localId: null,
        messageRole: 'user',
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `Prompt ${seq}` } } },
    });
    const found = await readSessionTranscriptSelection({
        sessionId: 's1',
        seqs: [4, 8],
        encryptionMode: 'plain',
        request: async path => {
            const query = new URL(path, 'https://test.invalid').searchParams;
            expect(query.get('limit')).toBe('1');
            return Response.json({ messages: [makeRow(query.get('beforeSeq') === '5' ? 4 : 7)] });
        },
        getSessionEncryption: () => null,
        shouldContinue: () => true,
    });
    expect(found).toMatchObject([{ seq: 4, kind: 'user-text', text: 'Prompt 4' }]);
});
