import React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { resolveLanguageFromDeviceLocales } from '@/text/preferredLanguage';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useSetting } from '@/sync/domains/state/storage';
import {
    t,
    getLanguageEnglishName,
    getLanguageNativeName,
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
import { presentSettingWriteFailure } from '@/components/settings/shell/writeFailure';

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
    const pendingChoice = React.useRef<{ language: LanguageOption; controller: AbortController } | null>(null);

    const detectedLanguageName = getLanguageNativeName(resolveLanguageFromDeviceLocales());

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
        const pending = pendingChoice.current;
        if (pending ? pending.language === newLanguage : newLanguage === currentSelection) return;

        pending?.controller.abort();
        const choice = { language: newLanguage, controller: new AbortController() };
        pendingChoice.current = choice;
        const { signal } = choice.controller;
        const setting = LANGUAGE_SETTINGS.settings.appLanguage;
        const selected = newLanguage === 'auto' ? null : newLanguage;
        try {
            // Load the copy before saving so a failed load keeps the current language.
            try {
                await preloadTranslationsForSettings(selected);
            } catch {
                if (!signal.aborted && writeSetting.isCurrent(setting)) {
                    Modal.alert(t('common.error'), t('settingsLanguage.loadFailed'));
                }
                return;
            }
            if (signal.aborted) return;
            const result = await writeSetting(setting, selected, { signal });
            if (signal.aborted || !writeSetting.isCurrent(setting)) return;
            if (result.ok) await reloadApp();
            else presentSettingWriteFailure(result);
        } finally {
            if (pendingChoice.current === choice) pendingChoice.current = null;
        }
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
