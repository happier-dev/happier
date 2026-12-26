import { expect, it } from 'vitest';
import { preloadTranslations } from '@/text';
import { localizeBuiltinInputFieldTitle } from '@/text/builtinInputPrompts';

import { describeApprovalRequestFields } from './approvalFieldValues';

it('keeps merge routing metadata in technical details while naming the source branch', () => {
    const rows = describeApprovalRequestFields({
        actionId: 'scm.branch.merge',
        actionArgs: {
            cwd: '.', sourceRef: 'feature/auth',
            backendPreference: { kind: 'prefer', backendId: 'git' },
            outcomeVersion: 1,
        },
    }).rows;
    expect(rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'sourceRef', value: 'feature/auth' }),
        expect.objectContaining({ path: 'backendPreference', technical: true }),
        expect.objectContaining({ path: 'outcomeVersion', technical: true }),
    ]));
    expect(rows.find(row => row.path === 'sourceRef')).not.toHaveProperty('technical', true);
});

it('uses the Git noun for both Commit label spellings in French', async () => {
    await preloadTranslations('fr');
    expect(localizeBuiltinInputFieldTitle('Commit', 'fr')).toBe('Commit');
    expect(localizeBuiltinInputFieldTitle('commit', 'fr')).toBe('Commit');
});
