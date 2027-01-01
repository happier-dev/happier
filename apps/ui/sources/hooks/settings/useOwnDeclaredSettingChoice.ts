import * as React from 'react';

import type { DeclaredLeveledSetting } from '@/components/settings/levels/declaredLeveledSettings';
import { readOwnLeveledPluginSettingChoices } from '@/sync/domains/plugins/settings/ownLeveledPluginSettingChoices';
import { resolveScopedPluginSettingsTarget } from '@/sync/domains/plugins/settings/scopedPluginSettingsAdapter';
import { projectScopedPluginSettingsFields, useScopedPluginSettingsProjection } from '@/sync/domains/plugins/settings/scopedPluginSettingsProjection';
import { resolveScopedPluginSettingsServerIdentity, scopedPluginSettingsAdapter } from '@/sync/domains/plugins/settings/scopedPluginSettingsRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { isReleasedFlatPluginSettingKey } from '@/sync/domains/settings/releasedFlatPluginSettings';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { useScopedAccountSettingsValues } from '@/sync/store/settingsReadHooks';

import type { OwnDeclaredSettingChoice } from './useLeveledSetting';

/**
 * What I chose for myself about a setting a plugin or an Agent declares, from that plugin's own settings. Only the
 * Home this app is signed in to keeps those within reach; for another one it says so.
 */
export function useOwnDeclaredSettingChoice(setting: DeclaredLeveledSetting, serverId: string): OwnDeclaredSettingChoice {
    const { id, pluginId, field, target } = setting;
    const lifetime = useActiveServerAccountScopeLifetime(true);
    const here = lifetime !== null && areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, serverId);
    const serverIdentityId = here ? resolveScopedPluginSettingsServerIdentity(serverId) : null;
    const fields = React.useMemo(() => projectScopedPluginSettingsFields([field]), [field]);
    const recordTarget = React.useMemo(() => resolveScopedPluginSettingsTarget({ scope: { kind: 'account' }, serverIdentityId }), [serverIdentityId]);
    const { state } = useScopedPluginSettingsProjection({
        observe: 'values', pluginId, scope: { kind: 'account' }, target: recordTarget, accountLifetime: here ? lifetime : null,
        fields, perActiveServerIdentityId: serverIdentityId, enabled: recordTarget !== null, adapter: scopedPluginSettingsAdapter,
    });
    const releasedKeys = React.useMemo(() => [field.key].filter(isReleasedFlatPluginSettingKey), [field.key]);
    const { settings } = useScopedAccountSettingsValues(here ? lifetime.scope : null, releasedKeys);
    const { ready, settled, values } = state;
    return React.useMemo(() => {
        if (lifetime === null) return { status: 'loading' };
        if (recordTarget === null || settled && !ready) return { status: 'unavailable' };
        if (!ready) return { status: 'loading' };
        const choices = readOwnLeveledPluginSettingChoices({ pluginId, target, fields: [{ qualifiedId: id, field }], values, settings });
        return choices ? { status: 'ready', choices } : { status: 'unavailable' };
    }, [field, id, lifetime, pluginId, ready, recordTarget, settings, settled, target, values]);
}
