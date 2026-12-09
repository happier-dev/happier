import { ConnectedServicesSettingsLayout } from '@/components/settings/connectedServices/collection/ConnectedServicesSettingsLayout';
import { SettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';

export default function ConnectedServicesSettingsLayoutRoute() {
    return <SettingsLayoutRoute Body={ConnectedServicesSettingsLayout} navigator="connected-services" />;
}
