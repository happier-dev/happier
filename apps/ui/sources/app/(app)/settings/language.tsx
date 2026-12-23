import React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { getLocales } from 'expo-localization';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useSetting } from '@/sync/domains/state/storage';
import {
    t,
    getLanguageEnglishName,
    getLanguageNativeName,
    SUPPORTED_LANGUAGES,
    SUPPORTED_LANGUAGE_CODES,
    type SupportedLanguage,
} from '@/text';
import { Modal } from '@/modal';
import { useUpdates } from '@/hooks/inbox/useUpdates';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { LANGUAGE_SETTINGS } from '@/components/settings/language/languageSettings';
import { preloadTranslationsForSettings } from '@/text/i18n';
import { useSettingActionWriter } from '@/components/settings/catalog/useSettingActionWriter';

type LanguageOption = 'auto' | SupportedLanguage;

type LanguageItem = Readonly<{
    key: LanguageOption;
    title: string;
    subtitle?: string;
}>;

export function LanguageSettingsScreen() {
    const { theme } = useUnistyles();
    const preferredLanguage = useSetting('preferredLanguage');
    const writeSetting = useSettingActionWriter();
    const { reloadApp } = useUpdates();

    const deviceLocale = getLocales()?.[0]?.languageTag ?? 'en-US';
    const deviceLanguage = deviceLocale.split('-')[0].toLowerCase();
    const detectedLanguageName = deviceLanguage in SUPPORTED_LANGUAGES
        ? getLanguageNativeName(deviceLanguage as SupportedLanguage)
        : getLanguageNativeName('en');

    const currentSelection: LanguageOption = preferredLanguage === null
        ? 'auto'
        : SUPPORTED_LANGUAGE_CODES.includes(preferredLanguage as SupportedLanguage)
            ? preferredLanguage as SupportedLanguage
            : 'auto';

    // Each language is shown in its own name; the English name follows when it differs, so someone
    // who landed in a language they cannot read can still find theirs.
    const languageOptions: readonly LanguageItem[] = [
        {
            key: 'auto',
            title: t('settingsLanguage.automatic'),
            subtitle: `${t('settingsLanguage.automaticSubtitle')} · ${detectedLanguageName}`,
        },
        ...SUPPORTED_LANGUAGE_CODES.map((code) => {
            const nativeName = getLanguageNativeName(code);
            const englishName = getLanguageEnglishName(code);
            return {
                key: code,
                title: nativeName,
                subtitle: englishName !== nativeName ? englishName : undefined,
            };
        }),
    ];

    const handleLanguageChange = async (newLanguage: LanguageOption) => {
        if (newLanguage === currentSelection) return;

        const selected = newLanguage === 'auto' ? null : newLanguage;
        // The new language's copy must load before the choice is saved, so a file that cannot be fetched leaves the
        // current language and the saved choice as they were.
        try {
            await preloadTranslationsForSettings(selected);
        } catch {
            Modal.alert(t('common.error'), t('settingsLanguage.loadFailed'));
            return;
        }
        const result = await writeSetting(LANGUAGE_SETTINGS.settings.appLanguage, selected);
        if (!result.ok) return;
        if (writeSetting.isCurrent()) await reloadApp();
    };

    return (
        <ItemList style={{ paddingTop: 0 }}>
            <SettingsPageHeader description={t('settingsLanguage.pageDescription')} />
            <SettingAnchor setting={LANGUAGE_SETTINGS.settings.appLanguage}>
                <ItemGroup
                    title={t(LANGUAGE_SETTINGS.settings.appLanguage.titleKey)}
                    description={t('settingsLanguage.listDescription')}
                    accessibilityRole="radiogroup"
                    accessibilityLabel={t(LANGUAGE_SETTINGS.settings.appLanguage.titleKey)}
                >
                    {languageOptions.map((option) => {
                        const selected = currentSelection === option.key;
                        return (
                            <Item
                                key={option.key}
                                testID={`settings-language-option-${option.key}`}
                                title={option.title}
                                subtitle={option.subtitle}
                                accessibilityRole="radio"
                                accessibilityChecked={selected}
                                rightElement={selected
                                    ? <Icon name="check" size={ICON_SIZE.md} color={theme.colors.text.primary} />
                                    : null}
                                onPress={() => handleLanguageChange(option.key)}
                                showChevron={false}
                            />
                        );
                    })}
                </ItemGroup>
            </SettingAnchor>
        </ItemList>
    );
}
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export { LanguageSettingsScreen as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={LanguageSettingsScreen} />; }
