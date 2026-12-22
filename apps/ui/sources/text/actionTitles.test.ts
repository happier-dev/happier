import { describe, expect, it } from 'vitest';
import { getActionSpec, listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/accountLifecycleActionIdsV1';
import { resolveActionTitle } from './actionTitles';
import { getTranslationValue, preloadTranslations, t } from '@/text';
import { SUPPORTED_LANGUAGE_CODES } from './_all';
import { resolveActionTitleKey } from './translations/actionTitleKeys';

describe('resolveActionTitle', () => {
    it.each(SUPPORTED_LANGUAGE_CODES)(
        'resolves every host Action to an authored title in %s',
        async (language) => {
            await preloadTranslations(language);
            const missing = listActionSpecs().flatMap(({ id }) => {
                const key = resolveActionTitleKey(id);
                const title = key ? getTranslationValue(key, language) : undefined;
                return typeof title === 'string' && title.trim() ? [] : [id];
            });
            expect(missing, `Missing Action titles: ${missing.slice(0, 10).join(', ')}`).toHaveLength(0);
        },
    );

    it('derives a title key for every canonical host Action', () => {
        const missing = listActionSpecs().filter(({ titleKey }) => !titleKey).map(({ id }) => id);
        expect(missing).toEqual([]);
    });

    it('capitalizes the product noun Session in host Action spec titles', () => {
        const lowercaseTitles = listActionSpecs()
            .filter(({ title }) => /\bsessions?\b/.test(title))
            .map(({ title }) => title);
        expect(lowercaseTitles).toEqual([]);
    });

    it('names the recovery-key approval with the UI name for the act the Security row starts, not the catalog title (R3-18)', () => {
        const spec = getActionSpec(ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1);
        const title = resolveActionTitle(ACCOUNT_RECOVERY_KEY_ROTATE_ACTION_ID_V1, spec);
        // The catalog title is agent-facing English; the person approving reads the localized UI name.
        expect(title).not.toBe(spec.title);
        expect(title).toBe(t('actionPresentation.titles.account_recoveryKey_rotate'));
    });
});
