import { describe, expect, it } from 'vitest';

import { listWaysOfWorking, putWayRequest } from './composerStarters';

const [first, second] = listWaysOfWorking().map((way) => way.request);

describe('putWayRequest', () => {
    it('keeps what is already typed above the request', () => {
        expect(putWayRequest('', first!)).toBe(first);
        expect(putWayRequest('Login breaks @issue:42\n', first!)).toBe(`Login breaks @issue:42\n\n${first}`);
    });

    it('swaps a request that was left as it was, and keeps one that was edited', () => {
        expect(putWayRequest(putWayRequest('Login breaks', first!), second!)).toBe(`Login breaks\n\n${second}`);
        expect(putWayRequest(putWayRequest('Login breaks', first!), first!)).toBe(`Login breaks\n\n${first}`);
        expect(putWayRequest(`${first} My words`, second!)).toBe(`${first} My words\n\n${second}`);
    });
});
