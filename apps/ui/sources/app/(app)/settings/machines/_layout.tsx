import { MachineSettingsLayout } from '@/components/settings/machines/MachineSettingsLayout';
import { SettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';

export default function MachineSettingsLayoutRoute() {
    return <SettingsLayoutRoute Body={MachineSettingsLayout} navigator="machines" />;
}
