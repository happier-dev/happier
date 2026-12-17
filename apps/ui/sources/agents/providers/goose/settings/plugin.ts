import { createNoopProviderSettingsPlugin } from '@/agents/providers/shared/createNoopProviderSettingsPlugin';

export const GOOSE_PROVIDER_SETTINGS_PLUGIN = createNoopProviderSettingsPlugin({
    providerId: 'goose',
    title: { key: 'settingsProviders.plugins.goose.title' },
    icon: { ionName: 'code-slash-outline', color: { kind: 'theme', token: 'green' } },
});
