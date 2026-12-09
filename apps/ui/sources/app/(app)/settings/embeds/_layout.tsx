import { EmbedSettingsLayout } from '@/components/settings/embeds/EmbedSettingsLayout';
import { SettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';

export default function EmbedSettingsLayoutRoute() {
    return <SettingsLayoutRoute Body={EmbedSettingsLayout} navigator="embeds" />;
}
