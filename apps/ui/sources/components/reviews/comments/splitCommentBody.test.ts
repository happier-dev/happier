import { expect, it } from 'vitest';

import { splitCommentBody } from './splitCommentBody';

it('leads with the first paragraph and keeps the rest as it was written', () => {
    expect(splitCommentBody('**Spaces** stay in `code`.\n\nSee [the list](https://example.test).')).toEqual({
        title: 'Spaces stay in code.', rest: 'See [the list](https://example.test).' });
});

it.each(['```ts\nconst a = 1;\n```', '- one\n- two', `${'long '.repeat(60)}`])('keeps a comment whole that opens as a block or a long paragraph', body => {
    expect(splitCommentBody(body)).toEqual({ title: null, rest: body.trim() });
});
