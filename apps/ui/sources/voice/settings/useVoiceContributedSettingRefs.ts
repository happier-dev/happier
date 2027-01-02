import * as React from 'react';
import { usePathname } from '@/components/appShell/workspace/destinationRoute';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import type { SettingRef, SettingsPageDeclaration } from '@/components/settings/catalog/settingDeclarations';
import { getVoiceContributedSettingsDeclarations, voiceSettingsDeclarationRegistry } from './voiceContributedSettingsDeclarations';

export function getVoiceContributedSettingRefs(declarations: readonly SettingsPageDeclaration[], providerId: string): readonly SettingRef[] {
    const declaration = declarations.find((page) => page.sections[`provider.${providerId}`]);
    return declaration ? Object.values(declaration.settings) : [];
}

export function getVoiceSpeechStageSettingRefs(
    declarations: readonly SettingsPageDeclaration[],
    providerId: string,
    selectedProviderId: string,
    otherSelectedProviderId?: string,
): readonly SettingRef[] {
    return providerId === otherSelectedProviderId && providerId !== selectedProviderId
        ? []
        : getVoiceContributedSettingRefs(declarations, providerId);
}

export function useVoiceContributedSettingsDeclarations(pageId: 'voiceDictation' | 'voiceConversations') {
    const localize = useProjectedPluginLocalizedTextResolver();
    const revision = React.useSyncExternalStore(
        voiceSettingsDeclarationRegistry.subscribe ?? (() => () => {}),
        voiceSettingsDeclarationRegistry.getRevision ?? (() => 0),
        voiceSettingsDeclarationRegistry.getRevision ?? (() => 0),
    );
    return React.useMemo(() => getVoiceContributedSettingsDeclarations(voiceSettingsDeclarationRegistry, localize)
        .filter((page) => page.pageId === pageId), [localize, pageId, revision]);
}

/** The renderer consumes the same admitted fields and route identities as search and Actions. */
export function useVoiceContributedSettingRefs(providerId: string): (path: string) => SettingRef | undefined {
    const pathname = usePathname();
    const declarations = useVoiceContributedSettingsDeclarations(pathname === SETTINGS_ROUTES.voiceDictation ? 'voiceDictation' : 'voiceConversations');
    return React.useCallback((path) => readVoiceContributedSettingRef(declarations, providerId, path), [declarations, providerId]);
}

export function readVoiceContributedSettingRef(declarations: readonly SettingsPageDeclaration[], providerId: string, path: string): SettingRef | undefined {
    const declaration = declarations.find((page) => page.sections[`provider.${providerId}`]);
    return declaration?.settings[`provider.${providerId}.${path}`];
}
