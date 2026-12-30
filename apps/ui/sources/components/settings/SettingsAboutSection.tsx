import * as React from 'react';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { requestOpenExternalUrl as openExternalUrl } from '@/utils/url/requestOpenExternalUrl';

import type { SettingsBelowFoldSectionsProps } from '@/components/settings/settingsBelowFoldSectionTypes';
import { OVERVIEW_SETTINGS } from '@/components/settings/overview/overviewSettings';
import { SettingRow, SettingSection } from '@/components/settings/shell/SettingRow';
import { settingRendersOnHost } from '@/components/settings/catalog/settingDeclarations';
import { APPLE_STANDARD_EULA_URL, HAPPIER_PRIVACY_POLICY_URL, HAPPIER_TERMS_URL } from '@/constants/legalUrls';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { openExternalUrlWithFeedback } from '@/hooks/ui/useOpenExternalUrl';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { useOnboardingTourLauncher } from '@/onboarding/showcase/openOnboardingTour';
import { t } from '@/text';
import { trackWhatsNewClicked } from '@/track';
import { useReleaseNotesLauncher } from '@/changelog/releaseNotes';
import { canRequestReview, requestReview } from '@/utils/system/requestReview';
import { HAPPIER_CLOUD_STATUS_URL } from '@/utils/url/happierCloudStatusUrl';

type SettingsAboutSectionProps = Readonly<Pick<SettingsBelowFoldSectionsProps,
    | 'appVersion'
    | 'handleGitHub'
    | 'handleVersionClick'
    | 'router'
    | 'showChangelog'
>>;

const ABOUT = OVERVIEW_SETTINGS.settings;

export const SettingsAboutSection = React.memo(function SettingsAboutSection({
    appVersion,
    handleGitHub,
    handleVersionClick,
    showChangelog,
}: SettingsAboutSectionProps) {
    const [openingTour, takeTour] = useHappyAction(useOnboardingTourLauncher());
    const { openWhatsNew } = useReleaseNotesLauncher();
    const [showRateUs, setShowRateUs] = React.useState(false);
    const onHappierCloud = isHappierCloudServerUrl(useActiveServerSnapshot().serverUrl);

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
                loading={openingTour}
                onPress={() => takeTour()}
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
            <SettingRow
                setting={ABOUT.github}
                icon={<Icon name="github-logo" />}
                subtitle="happier-dev/happier"
                onPress={handleGitHub}
            />
            <SettingRow
                setting={ABOUT.privacyPolicy}
                icon={<Icon name="shield-check" />}
                onPress={() => openExternalUrlWithFeedback(HAPPIER_PRIVACY_POLICY_URL)}
            />
            <SettingRow
                setting={ABOUT.termsOfService}
                icon={<Icon name="file-text" />}
                onPress={() => openExternalUrlWithFeedback(HAPPIER_TERMS_URL)}
            />
            {settingRendersOnHost(ABOUT.eula) ? (
                <SettingRow
                    setting={ABOUT.eula}
                    icon={<Icon name="file-text" />}
                    onPress={() => openExternalUrlWithFeedback(APPLE_STANDARD_EULA_URL)}
                />
            ) : null}
            {onHappierCloud ? (
                <SettingRow
                    setting={ABOUT.cloudStatus}
                    icon={<Icon name="pulse" />}
                    onPress={() => openExternalUrl(HAPPIER_CLOUD_STATUS_URL)}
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
