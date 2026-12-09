import { afterEach, describe, expect, it } from 'vitest';

import {
    publishActiveReviewFile,
    readActiveReviewFile,
    requestActiveReviewFile,
    requestActiveReviewFileForComparison,
    resetActiveReviewFilesForTests,
} from './activeReviewFile';

describe('activeReviewFile all-day state cleanup', () => {
    afterEach(() => resetActiveReviewFilesForTests());

    it('retires closed review entries back to the shared EMPTY snapshot over 1,000 open/close cycles', () => {
        const canonicalEmpty = readActiveReviewFile('__unused_scope__');

        for (let i = 0; i < 1_000; i += 1) {
            const key = `session:home:s-${i}`;
            publishActiveReviewFile(key, { presented: true, activePath: `src/file-${i}.ts`, presenterId: 'review' });
            expect(requestActiveReviewFile(key, `src/next-${i}.ts`)).toBe(true);
            publishActiveReviewFile(key, { presented: false, activePath: null, presenterId: 'review' });

            // After the last presenter closes without a retained comparison request, the entry is deleted
            // and reads return the canonical shared EMPTY reference instead of a per-session retained object.
            expect(readActiveReviewFile(key)).toBe(canonicalEmpty);
        }
    });

    it('drops expired comparison-qualified promotion entries when no presenter remains', () => {
        const canonicalEmpty = readActiveReviewFile('__unused_scope__');
        let current = true;

        requestActiveReviewFileForComparison('workspace:retired', 'src/a.ts', { kind: 'workingTree' }, () => current);
        expect(readActiveReviewFile('workspace:retired').focusRequest?.path).toBe('src/a.ts');

        current = false;
        expect(readActiveReviewFile('workspace:retired')).toBe(canonicalEmpty);
    });
});
