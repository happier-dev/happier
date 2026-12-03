import type { SettingsBelowFoldSectionsProps } from '@/components/settings/settingsBelowFoldSectionTypes';
import { SettingsCatalogOverviewGroup } from '@/components/settings/SettingsCatalogOverviewGroup';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { useEventCallback } from '@/hooks/ui/useEventCallback';

type SettingsSystemSectionProps = Readonly<Pick<SettingsBelowFoldSectionsProps,
    | 'handleReportIssue'
    | 'onNavigate'
    | 'router'
>>;

export function SettingsSystemSection({ handleReportIssue, onNavigate, router }: SettingsSystemSectionProps) {
    const navigate = useEventCallback((route: string) => {
        if (route === SETTINGS_ROUTES.reportIssue) {
            void handleReportIssue();
            return;
        }
        if (onNavigate) {
            void onNavigate(route);
            return;
        }
        router.push(route as never);
    });
    return (
        <SettingsCatalogOverviewGroup
            groupId="groupSystem"
            router={router}
            onNavigate={navigate}
        />
    );
}
