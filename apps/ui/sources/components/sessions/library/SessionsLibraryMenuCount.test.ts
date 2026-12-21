import { expect, it } from 'vitest';

import { t } from '@/text';
import { readSessionsLibraryMenuCountLabel } from './SessionsLibraryMenuCount';

// FO-SCENES row 10 (E5): an empty Account's More listed "Sessions · At least 0".
it('says nothing for a partial read that found no sessions, and a lower bound only above zero', () => {
    expect(readSessionsLibraryMenuCountLabel({ coverage: 'partial', count: 0 })).toBeNull();
    expect(readSessionsLibraryMenuCountLabel({ coverage: 'partial', count: 3 })).toBe(t('sessionsList.library.partialCount', { count: 3 }));
    expect(readSessionsLibraryMenuCountLabel({ coverage: 'complete', count: 0 })).toBe(t('sessionsList.library.count', { count: 0 }));
    expect(readSessionsLibraryMenuCountLabel({ coverage: 'unknown', count: 0 })).toBeNull();
});
