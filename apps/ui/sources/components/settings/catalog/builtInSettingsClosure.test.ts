import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

import { BUILT_IN_SETTINGS_DECLARATIONS_V1, readBuiltInSettingDeclarationV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import { en } from '@/text/translations/en';
import { flattenTranslationLeaves } from '../../../../tools/i18n/translationAudit';

// Match the app's runtime-first composition, as the other declaration harnesses do. Loading the
// registry is itself the check that no page row is declared without its shared metadata.
await import('./runtime/useResolvedSettingsPageCatalog');
const { SETTINGS_PAGE_DECLARATIONS } = await import('./settingsPageDeclarations');

// A half-landed setting (a row without its declaration or copy) fails every settings.set Action,
// because the catalog projection throws. A shared dirty tree hides the missing lines, so this
// owner test names them where a clean checkout can see them.
describe('built-in settings closure', () => {
    it('declares every settings page row in the shared built-in metadata', () => {
        const undeclared = SETTINGS_PAGE_DECLARATIONS.flatMap(page => Object.values(page.settings)
            .filter(row => readBuiltInSettingDeclarationV1(row.anchor) === null).map(row => row.anchor));
        expect(undeclared).toEqual([]);
    });

    it('has English copy for every label a built-in setting declares', () => {
        const english = new Set(flattenTranslationLeaves(en).map(leaf => leaf.key));
        const missing = BUILT_IN_SETTINGS_DECLARATIONS_V1.flatMap(declaration => [
            declaration.titleKey, declaration.descriptionKey, declaration.sectionTitleKey, ...(declaration.keywordKeys ?? []),
            ...Object.values(declaration.labelVariants ?? {}).flatMap(variant => [variant.titleKey, variant.descriptionKey, ...(variant.keywordKeys ?? [])]),
        ].flatMap(key => key && !english.has(key) ? [`${declaration.anchor}: ${key}`] : []));
        expect(missing).toEqual([]);
    });
});
