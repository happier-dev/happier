import { RoleSettingsLayout } from '@/components/settings/roles/RoleSettingsLayout';
import { SettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';

export default function RoleSettingsLayoutRoute() {
    return <SettingsLayoutRoute Body={RoleSettingsLayout} navigator="roles" />;
}
