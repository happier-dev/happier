import { HomesSettingsLayout } from '@/components/settings/server/collection/HomesSettingsLayout';
import { SettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';

export default function HomesSettingsLayoutRoute() {
    return <SettingsLayoutRoute Body={HomesSettingsLayout} navigator="server" />;
}
