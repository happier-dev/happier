import { AgentSettingsLayout } from '@/components/settings/agents/AgentSettingsLayout';
import { SettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';

export default function AgentSettingsLayoutRoute() {
    return <SettingsLayoutRoute Body={AgentSettingsLayout} navigator="agents" />;
}
