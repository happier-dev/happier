import { describe, expect, it } from 'vitest';

import { SessionListPageOneRead } from './sessionListPageOneRead';
import type { SessionListPageCompat } from './sessionHttpCompat';

const scope = { ordinaryScope: 'home', queryKey: 'my-work', queryFreshness: '0' };

describe('the cold Session list read', () => {
    it('does not answer a Retry with the read that already failed', async () => {
        const pageOne = new SessionListPageOneRead();
        const failed = pageOne.start({ ...scope, read: Promise.reject(new Error('503')), takenBy: 'ordinary' });
        await expect(failed).rejects.toThrow('503');

        expect(pageOne.takeQuery('my-work', '0')).toBeNull();
        expect(pageOne.hasOrdinaryReader('home')).toBe(false);
    });

    it('keeps the newer read when an older one fails late', async () => {
        const pageOne = new SessionListPageOneRead();
        let fail!: (error: Error) => void;
        const older = pageOne.start({ ...scope, read: new Promise<SessionListPageCompat>((_, reject) => { fail = reject; }) });
        const newer = pageOne.start({ ...scope, read: new Promise<SessionListPageCompat>(() => {}) });
        fail(new Error('503'));
        await expect(older).rejects.toThrow('503');

        expect(pageOne.takeQuery('my-work', '0')).toBe(newer);
    });
});
