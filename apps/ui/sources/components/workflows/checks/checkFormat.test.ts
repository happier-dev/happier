import { expect, it } from 'vitest';

import { t } from '@/text';
import { sayWithComputer } from './checkFormat';

it('a computer whose name is not known has its capital only at the start of a sentence', () => {
    const unnamed = t('viewChecks.thisComputer');
    const starts = (computer: string) => sayWithComputer(computer, name => t('viewChecks.startsWhenOn', { computer: name }));
    const looks = (computer: string) => sayWithComputer(computer, name => t('viewChecks.computerLooks', { computer: name }));
    expect(starts(unnamed)).toBe('Starts when your computer is on');
    expect(looks(unnamed)).toBe('Your computer looks, while it is on');
    expect(looks('mac-mini')).toBe('mac-mini looks, while it is on');
});
