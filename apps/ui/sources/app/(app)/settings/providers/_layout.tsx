import { ProviderSettingsLayout } from '@/components/settings/providers/ProviderSettingsLayout';
import { SettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';

export default function ProviderSettingsLayoutRoute() {
    return <SettingsLayoutRoute Body={ProviderSettingsLayout} navigator="providers" />;
}
