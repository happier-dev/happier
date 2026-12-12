import * as React from 'react';
import { requestOpenExternalUrl as openExternalUrl } from '@/utils/url/requestOpenExternalUrl';

import type { SettingsBelowFoldSectionsProps } from '@/components/settings/settingsBelowFoldSectionTypes';
import { OVERVIEW_SETTINGS } from '@/components/settings/overview/overviewSettings';
import { SettingRow, SettingSection } from '@/components/settings/shell/SettingRow';
import { settingRendersOnHost } from '@/components/settings/catalog/settingDeclarations';
import { APPLE_STANDARD_EULA_URL, HAPPIER_PRIVACY_POLICY_URL, HAPPIER_TERMS_URL } from '@/constants/legalUrls';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { openOnboardingTour } from '@/onboarding/showcase/openOnboardingTour';
import { t } from '@/text';
import { trackWhatsNewClicked } from '@/track';
import { useReleaseNotesLauncher } from '@/changelog/releaseNotes';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { canRequestReview, requestReview } from '@/utils/system/requestReview';

type SettingsAboutSectionProps = Readonly<Pick<SettingsBelowFoldSectionsProps,
    | 'appVersion'
    | 'handleGitHub'
    | 'handleVersionClick'
    | 'router'
    | 'showChangelog'
    | 'supportUs'
>>;

const ABOUT = OVERVIEW_SETTINGS.settings;

export const SettingsAboutSection = React.memo(function SettingsAboutSection({
    appVersion,
    handleGitHub,
    handleVersionClick,
    showChangelog,
    supportUs,
}: SettingsAboutSectionProps) {
    const { openWhatsNew } = useReleaseNotesLauncher();
    const [showRateUs, setShowRateUs] = React.useState(false);

    React.useEffect(() => {
        let cancelled = false;

        const refreshRateUsAvailability = async () => {
            let available = false;
            try {
                available = await canRequestReview();
            } catch {
                available = false;
            }
            if (!cancelled) {
                setShowRateUs(available);
            }
        };

        void refreshRateUsAvailability();

        return () => {
            cancelled = true;
        };
    }, []);

    return (
        <SettingSection section={OVERVIEW_SETTINGS.sectionRefs.about}>
        <ItemGroup title={t('settings.about')} description={t('settingsOverview.aboutDescription')}>
            {showChangelog ? (
                <SettingRow
                    setting={ABOUT.whatsNew}
                    icon={<Icon name="sparkle" />}
                    onPress={() => {
                        trackWhatsNewClicked();
                        openWhatsNew();
                    }}
                />
            ) : null}
            <SettingRow
                setting={ABOUT.takeTour}
                icon={<Icon name="book-open" />}
                onPress={() => fireAndForget(openOnboardingTour(), { tag: 'SettingsAbout.takeTour' })}
            />
            {showRateUs ? (
                <SettingRow
                    setting={ABOUT.rateUs}
                    icon={<Icon name="star" />}
                    onPress={() => {
                        void requestReview();
                    }}
                />
            ) : null}
            {supportUs ? (
                <SettingRow
                    setting={ABOUT.supportUs}
                    subtitle={supportUs.subtitle}
                    showChevron={false}
                    onPress={supportUs.onPress}
                />
            ) : null}
            <SettingRow
                setting={ABOUT.github}
                icon={<Icon name="github-logo" />}
                subtitle="happier-dev/happier"
                onPress={handleGitHub}
            />
            <SettingRow
                setting={ABOUT.privacyPolicy}
                icon={<Icon name="shield-check" />}
                onPress={() => openExternalUrl(HAPPIER_PRIVACY_POLICY_URL)}
            />
            <SettingRow
                setting={ABOUT.termsOfService}
                icon={<Icon name="file-text" />}
                onPress={() => openExternalUrl(HAPPIER_TERMS_URL)}
            />
            {settingRendersOnHost(ABOUT.eula) ? (
                <SettingRow
                    setting={ABOUT.eula}
                    icon={<Icon name="file-text" />}
                    onPress={() => openExternalUrl(APPLE_STANDARD_EULA_URL)}
                />
            ) : null}
            <SettingRow
                setting={ABOUT.version}
                detail={appVersion}
                onPress={handleVersionClick}
                showChevron={false}
            />
        </ItemGroup>
        </SettingSection>
    );
});
