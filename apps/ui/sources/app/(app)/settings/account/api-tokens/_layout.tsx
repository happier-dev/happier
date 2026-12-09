import { ApiTokensSettingsLayout } from '@/components/settings/apiTokens/collection/ApiTokensSettingsLayout';
import { SettingsLayoutRoute } from '@/components/settings/navigation/createSettingsLayoutRoute';

export default function ApiTokensSettingsLayoutRoute() {
    return <SettingsLayoutRoute Body={ApiTokensSettingsLayout} navigator="account/api-tokens" />;
}
