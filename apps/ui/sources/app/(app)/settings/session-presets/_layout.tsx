import { ProfileSettingsLayout } from '@/components/settings/profiles/ProfileSettingsLayout';
import { SettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';

export default function ProfileSettingsLayoutRoute() {
    return <SettingsLayoutRoute Body={ProfileSettingsLayout} navigator="session-presets" />;
}
