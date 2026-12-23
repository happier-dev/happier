import { CrewSettingsLayout } from '@/components/settings/crews/CrewSettingsLayout';
import { SettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';

export default function CrewSettingsLayoutRoute() {
    return <SettingsLayoutRoute Body={CrewSettingsLayout} navigator="crews" />;
}
