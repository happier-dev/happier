import { TeamsSettingsLayout } from '@/components/settings/teams/collection/TeamsSettingsLayout';
import { SettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';

export default function TeamsSettingsLayoutRoute() {
    return <SettingsLayoutRoute Body={TeamsSettingsLayout} navigator="teams" />;
}
