import { readBuiltInSettingsOperationPolicyV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarations';

import { defineSettingsPage, type SettingDeclaration } from '@/components/settings/catalog/settingDeclarations';

function localModelPackOperation(operation: 'install' | 'remove'): NonNullable<SettingDeclaration['operation']> {
    const policy = readBuiltInSettingsOperationPolicyV1('localModelPackOperation', [operation]);
    if (policy?.kind !== 'invoke') throw new Error(`Undeclared Local models settings operation: ${operation}`);
    return {
        ...policy,
        kind: 'invoke',
        invoke: async context => {
            const { invokeLocalModelPackSetting } = await import('./invokeLocalModelPackSetting');
            return invokeLocalModelPackSetting(operation, context);
        },
    };
}

export const LOCAL_MODELS_SETTINGS = defineSettingsPage({
    pageId: 'localModels',
    sections: {
        models: {
            titleKey: 'localModels.title',
            settings: {
                installModel: { operation: localModelPackOperation('install') },
                removeModel: { operation: localModelPackOperation('remove') },
            },
        },
    },
});
