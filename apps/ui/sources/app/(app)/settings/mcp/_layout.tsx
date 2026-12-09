import { McpSettingsLayout } from '@/components/settings/mcpServers/McpSettingsLayout';
import { SettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';

export default function McpSettingsLayoutRoute() {
    return <SettingsLayoutRoute Body={McpSettingsLayout} navigator="mcp" />;
}
