import { RemoteHostsSettingsLayout } from '@/components/settings/remoteHosts/RemoteHostsSettingsLayout';
import { SettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';

export default function RemoteHostsSettingsLayoutRoute() {
    return <SettingsLayoutRoute Body={RemoteHostsSettingsLayout} navigator="remote-hosts" />;
}
