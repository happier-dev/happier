import { HomeConsoleLayout } from '@/components/settings/home/governance/HomeConsoleLayout';
import { SettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';

export default function HomeConsoleLayoutRoute() {
    return <SettingsLayoutRoute Body={HomeConsoleLayout} navigator="home/[serverId]" />;
}
